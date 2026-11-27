// Zero-dependency terminal UI. Full redraw at ~20fps on the alternate screen.
//
//  ┌ header: phase · bpm · bar · usage ┐
//  │ visuals (random or agent-chosen)  │
//  │ lyrics (karaoke)                  │
//  │ transcript                        │
//  └ input / choices / permission      ┘

import { Editor, KeyReader, cw, type Key } from './editor.ts';
import { Scenes, STUDY_SCENE, makeCtx, hsl, toRgb, type RGB, type Scene, type SceneCtx } from './visuals.ts';
import { render, artSprite, stackSprites, gradient, MOTIONS,type Sprite, type Move, type Paint } from './fonts.ts';
import { FILTERS, pickFilter, dissolved } from './stagecraft.ts';
import type { Cue } from './vj.ts';
import { matchCommands, type Command } from './commands.ts';
import type { DiffView } from './diff.ts';
import type { PermissionMode } from '@anthropic-ai/claude-agent-sdk';
import { MODES } from './permissions.ts';
import { until, type Usage, type Window } from './usage.ts';
import { Zones, Strip, type Zone } from './mouse.ts';
import type { SettingsPage } from './settings-page.ts';
import { Transcript } from './transcript.ts';
import { copyToClipboard } from './clipboard.ts';
import type { PictureBoard, Region } from './picture/board.ts';
import { trailRows, type Trail } from './trail.ts';
import { scriptRows, type Control, type Script } from './narration.ts';
import { LessonText, colOf, wordOf } from './lesson-text.ts';
import type { Mood } from './settings.ts';

const ESC = '\x1b[';
const W = () => process.stdout.columns || 100;
const H = () => process.stdout.rows || 30;

const fg = ([r, g, b]: [number, number, number]) => `${ESC}38;2;${r};${g};${b}m`;
const bold = `${ESC}1m`, dim = `${ESC}2m`, reset = `${ESC}0m`, inv = `${ESC}7m`;

function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      if ((line + ' ' + word).trim().length > width) { if (line) out.push(line); line = word.slice(0, width); }
      else line = (line ? line + ' ' : '') + word;
    }
    out.push(line);
  }
  return out;
}
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/y;
const visLen = (s: string) => fit(s, Infinity).cols;
/** Cut a string (ANSI-aware) so it never takes more than `max` terminal columns. */
function fit(s: string, max: number): { out: string; cols: number } {
  let out = '', cols = 0, i = 0;
  while (i < s.length) {
    ANSI.lastIndex = i;
    const m = ANSI.exec(s);
    if (m) { out += m[0]; i += m[0].length; continue; }
    const cp = s.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    i += ch.length;
    if (cp < 0x20 || cp === 0x7f) continue; // tabs/control chars would move the cursor
    const wdt = cw(cp);
    if (cols + wdt > max) break;
    out += ch; cols += wdt;
  }
  return { out, cols };
}
const center = (s: string, w: number) => ' '.repeat(Math.max(0, Math.floor((w - visLen(s)) / 2))) + s;

/** One frame of the visual area, row after row: [character, colour] or nothing. */
type Grid = ([string, RGB] | undefined)[];
const shade = ([r, g, b]: RGB, f: number): RGB => [Math.round(r * f), Math.round(g * f), Math.round(b * f)];

/** Long text to read before answering (a plan, option descriptions): takes the visuals' place. */
export interface Reader { title: string; text: string; top?: number }
export type Verdict = 'yes' | 'always' | 'no';

export type Dialog =
  | { kind: 'choice'; question: string; choices: string[]; read?: Reader; resolve: (a: string | null) => void }
  | { kind: 'permission'; what: string; always: boolean; covered?: (m: PermissionMode) => boolean; read?: undefined; resolve: (v: Verdict | null) => void };
export type InputMode = { kind: 'prompt' } | Dialog;

/** A button of the bar under the header. `on` lights it up in its colour. */
export interface Button { label: string; on?: boolean; color?: RGB; press(): void }

export class TUI {
  phase = 'silence';
  bpm = 126;
  bar = 0;
  level = () => 0;
  /** context, plan windows and cost of the session, shown in the header */
  usage = (): Usage => ({});
  /** USD spent by the small DJ models (band, VJ, hype man, digger) */
  sideCost = () => 0;
  busy = false;
  muted = false;
  mood: Mood = 'energetic';
  lullaby = false;
  /** a lesson in study mode: calm backdrop, and the spoken lines as captions in the transcript */
  study = false;
  /** the map of the lesson in progress: it stays above whatever is shown */
  trail?: Trail;
  /** the text of the lesson step: it stays under whatever is shown */
  script?: Script;
  /** that text as a window: the vim cursor on it, and whether it has the keyboard */
  lessonText = new LessonText();
  /** ctrl+w pressed during a lesson: the next key says which window */
  private chord = false;
  /** the buttons of the bar under the header */
  buttons: () => Button[] = () => [];
  /** the settings page (ctrl+o): replaces everything between the buttons and the prompt */
  settings?: SettingsPage;
  /** what can be clicked on the frame on screen */
  private zones = new Zones();
  /** mouse reporting; off hands text selection back to the terminal */
  private mouse = true;
  private running = false;
  lyric = { prev: '', cur: '', at: 0 };
  transcript = new Transcript();
  /** where a mouse selection goes */
  copy: (text: string) => void = copyToClipboard;
  /** "copied", shown for a moment on the line above the transcript */
  private copied = { chars: 0, at: 0 };
  editor = new Editor();
  private keys = new KeyReader();
  mode: InputMode = { kind: 'prompt' };
  /** dialogs waiting behind the one on screen */
  private queue: Dialog[] = [];
  permissionMode: PermissionMode = 'default';
  private readerRows = 1;
  private readerLines = 0;
  visual: { text?: string; art?: string; mode?: string; scene?: string; color?: string; font?: string; until: number; since?: number } | null = null;
  /** the VJ's current words or drawing; the agent's own `visual` text goes first */
  cue: (Cue & { until: number; since: number }) | null = null;
  /** how the rotating scene is bent on its way to the screen (see stagecraft.ts) */
  filter = 'clean';
  /** let scenes be folded, warped and dissolved into each other */
  morph = true;
  private onStage = { name: '', prev: '', since: 0 };
  private memories = new Map<string, Record<string, unknown>>();
  private afterglow: Grid = [];
  hits = 0; // decays, bumped by drum hits
  /** arrangement section name, shown in the header */
  section = '';
  /** visual loops; one is picked every 8 bars (or bound to the phase) */
  scenes = new Scenes();
  sceneName = this.scenes.pick('silence');
  private sceneCtx = makeCtx(80, 10);
  /** slash commands offered by the "/" palette */
  commands: Command[] = [];
  /** the code pane, replacing the visuals while open: the diff (ctrl+g) or the code board */
  diff?: DiffView;
  /** real graphics (kitty, Ghostty), replacing the visuals while open */
  picture?: PictureBoard;
  private palIdx = 0;
  private palQuery = '';
  private t0 = Date.now();
  private timer?: NodeJS.Timeout;

  onSubmit: (text: string) => void = () => {};
  onInterrupt: () => void = () => {};
  onQuit: () => void = () => {};
  onToggleMute: () => void = () => {};
  onSkipVocals: () => void = () => {};
  onToggleLullaby: () => void = () => {};
  onToggleMood: () => void = () => {};
  onToggleDiff: () => void = () => {};
  onCycleMode: () => void = () => {};
  onToggleSettings: () => void = () => {};

  private lastFrame = '';
  private origConsole?: Pick<Console, 'log' | 'info' | 'warn' | 'error' | 'debug'>;
  private onResize = () => {
    this.lastFrame = '';
    // wiping the screen takes pictures with it, and a new font size changes the size of a cell
    process.stdout.write(`${ESC}2J${this.picture ? `${ESC}16t` : ''}`);
    this.picture?.invalidate();
  };

  start() {
    // alt screen, hide cursor, autowrap OFF (an overlong row can never push the screen down)
    // + bracketed paste (pasted newlines don't submit) + kitty keyboard "disambiguate" flag (shift+enter = newline)
    process.stdout.write(`${ESC}?1049h${ESC}?25l${ESC}?7l${ESC}?2004h${ESC}>1u${ESC}2J`);
    // Anything printed behind our back (strudel, libs) would scroll the screen: route it to the transcript.
    const c = console;
    this.origConsole = { log: c.log, info: c.info, warn: c.warn, error: c.error, debug: c.debug };
    const toLog = (...a: unknown[]) => this.log(`${dim}${a.map(String).join(' ')}${reset}`);
    c.log = c.info = c.warn = c.error = c.debug = toLog;
    process.stdout.on('resize', this.onResize);
    process.stdin.setRawMode?.(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d: string) => this.key(d));
    this.timer = setInterval(() => this.draw(), 50);
    this.running = true;
    this.setMouse(this.mouse);
    if (this.picture) process.stdout.write(`${ESC}16t`); // how many pixels is a cell?
    // even after a crash, don't leave the shell receiving mouse reports
    process.once('exit', () => this.setMouse(false));
  }

  /** Button events with drags (1002), reported in the SGR encoding (1006). */
  setMouse(on: boolean) {
    this.mouse = on;
    if (this.running) process.stdout.write(on ? `${ESC}?1002h${ESC}?1006h` : `${ESC}?1006l${ESC}?1002l`);
  }

  stop() {
    this.picture?.close();
    this.setMouse(false);
    this.running = false;
    clearInterval(this.timer);
    if (this.origConsole) Object.assign(console, this.origConsole);
    process.stdout.off('resize', this.onResize);
    process.stdout.write(`${reset}${ESC}<u${ESC}?2004l${ESC}?7h${ESC}?25h${ESC}?1049l`);
    process.stdin.setRawMode?.(false);
  }

  log(line: string) { this.transcript.push(line); }

  newBar(bar: number) {
    this.bar = bar;
    if (bar % 8 === 0) this.sceneName = this.scenes.pick(this.phase, this.sceneName);
    // half-way between scene changes, the filter changes: something new every four bars
    if (bar % 8 === 4) this.filter = pickFilter(this.filter, this.mood !== 'energetic' || this.lullaby);
    if (this.visual && bar >= this.visual.until) this.visual = null;
    if (this.cue && (bar >= this.cue.until || this.cue.until - bar > 64)) this.cue = null;
  }

  showCue(cue: Cue, bars: number) { this.cue = { ...cue, until: this.bar + bars, since: Date.now() }; }

  /** Is the visual area on screen, and free of the agent's own words and drawings? */
  get visualsFree(): boolean { return !this.study && !this.settings?.open &&!this.diff?.open && !this.picture?.open && !this.reading() && !this.visual?.art && !this.visual?.text; }

  setPhase(phase: string) {
    if (phase === this.phase) return;
    this.phase = phase;
    // a phase with its own scenes switches visuals right away
    if ([...this.scenes.map.values()].some((s) => s.phases?.includes(phase))) this.sceneName = this.scenes.pick(phase, this.sceneName);
  }

  /** Commands matching the input, when the input is a bare "/word" being typed. */
  palette(): Command[] {
    if (this.mode.kind !== 'prompt') return [];
    const m = /^\/(\S*)$/.exec(this.editor.text);
    if (!m) return [];
    if (m[1] !== this.palQuery) { this.palQuery = m[1]; this.palIdx = 0; }
    return matchCommands(this.commands, m[1]);
  }

  sing(text: string) { this.lyric = { prev: this.lyric.cur, cur: text, at: Date.now() }; }

  /** Multiple choice or typed answer. Resolves null if cancelled. */
  ask(question: string, choices: string[], opts: { signal?: AbortSignal; read?: Reader } = {}): Promise<string | null> {
    return new Promise((resolve) => this.open({ kind: 'choice', question, choices, read: opts.read, resolve }, opts.signal));
  }

  confirm(what: string, opts: { signal?: AbortSignal; always?: boolean; covered?: (m: PermissionMode) => boolean } = {}): Promise<Verdict | null> {
    return new Promise((resolve) => this.open({ kind: 'permission', what, always: !!opts.always, covered: opts.covered, resolve }, opts.signal));
  }

  /** The permission mode changed: let through the waiting requests the new mode covers. */
  settle(mode: PermissionMode) {
    const covered = (d: InputMode) => d.kind === 'permission' && !!d.covered?.(mode);
    const hits = [this.mode, ...this.queue].filter(covered) as Extract<Dialog, { kind: 'permission' }>[];
    if (!hits.length) return;
    this.queue = this.queue.filter((d) => !covered(d));
    if (covered(this.mode)) this.next();
    for (const d of hits) {
      this.log(`  ↳ ${MODES[mode].label}: allowed ${d.what.split('\n')[0]}`);
      d.resolve('yes');
    }
  }

  /** Dialogs never clobber each other: parallel tool calls wait in line. */
  private open(d: Dialog, signal?: AbortSignal) {
    if (signal?.aborted) return d.resolve(null);
    signal?.addEventListener('abort', () => {
      if (this.mode === d) this.next();
      else if (this.queue.includes(d)) this.queue.splice(this.queue.indexOf(d), 1);
      else return;
      d.resolve(null);
    }, { once: true });
    if (this.mode.kind === 'prompt') this.mode = d;
    else this.queue.push(d);
  }

  private next() { this.mode = this.queue.shift() ?? { kind: 'prompt' }; }

  /** Cancel everything pending (interrupt). */
  dismiss() {
    const all = [...(this.mode.kind === 'prompt' ? [] : [this.mode]), ...this.queue];
    this.queue = [];
    this.mode = { kind: 'prompt' };
    for (const d of all) d.resolve(null);
  }

  private key(d: string) {
    for (const k of this.keys.feed(d)) this.handleKey(k);
  }

  private handleKey(k: Key) {
    if (k.t === 'mouse') return this.zones.handle(k);
    if (k.t === 'cellSize') { if (this.picture) this.picture.cell = { w: k.w, h: k.h }; return; }
    if (k.t !== 'ignore') this.transcript.unselect(); // the highlight lasts until the next key
    // quit, stopping the agent (ctrl+x), silence (ctrl+s, tab), ctrl+g and ctrl+o work from every window
    if (k.t === 'ctrl') {
      if (k.c === 'c') return this.onQuit();
      if (k.c === 'x') return this.onInterrupt();
      if (k.c === 's') return this.onSkipVocals();
      if (k.c === 'g') return this.onToggleDiff();
      if (k.c === 'o') return this.onToggleSettings();
    }
    // the open settings page owns the keyboard; a question waiting behind it can still be clicked
    // (a paste closes it: it was meant for the prompt)
    if (k.t === 'paste' && this.settings) this.settings.open = false;
    const page = this.settings?.open ? this.settings : undefined;
    if (page) {
      if (k.t === 'esc') { page.open = false; return; }
      if (k.t === 'tab') return this.onToggleMute();
      if (k.t === 'ctrl' && k.c === 'l') return this.onToggleLullaby();
      if (k.t === 'ctrl' && k.c === 't') return this.onToggleMood();
      if (k.t === 'shiftTab') return this.onCycleMode();
      return page.key(k);
    }
    // mode toggles belong to the prompt: never from the files or diff window, nor right after ctrl+w
    if (!this.windowHasKeys()) {
      if (k.t === 'ctrl' && k.c === 'l') return this.onToggleLullaby();
      if (k.t === 'ctrl' && k.c === 't') return this.onToggleMood();
      if (k.t === 'shiftTab') return this.onCycleMode();
    }
    if (this.readerKey(k)) return;
    if (this.textKey(k)) return;
    if (this.diffKey(k)) return;
    const pal = this.palette();
    if (pal.length) {
      const sel = pal[Math.min(this.palIdx, pal.length - 1)];
      if (k.t === 'up') { this.palIdx = (this.palIdx - 1 + pal.length) % pal.length; return; }
      if (k.t === 'down') { this.palIdx = (this.palIdx + 1) % pal.length; return; }
      if (k.t === 'esc') { this.editor.clear(); return; }
      if (k.t === 'tab') { this.editor.clear(); this.editor.insert(`/${sel.name} `); return; }
      if (k.t === 'enter') {
        // run what's highlighted (Claude Code style): "/mo" + enter runs /model
        return this.runCommand(sel.name);
      }
    }
    if (k.t === 'tab') return this.onToggleMute();
    if (this.scriptKey(k)) return;
    const m = this.mode;
    if (m.kind === 'permission') {
      if (k.t !== 'char') return;
      const v: Verdict | undefined = /^[yY]$/.test(k.s) ? 'yes' : /^[nN]$/.test(k.s) ? 'no' : /^[aA]$/.test(k.s) && m.always ? 'always' : undefined;
      if (v) this.verdict(m, v);
      return;
    }
    if (m.kind === 'choice' && this.editor.empty && k.t === 'char' && /^[1-9]$/.test(k.s)) {
      const c = m.choices[Number(k.s) - 1];
      if (c) this.choose(m, c);
      return;
    }
    if (k.t === 'enter') {
      if (!this.editor.enter()) return; // "\" + enter → newline
      if (!this.editor.text.trim()) return;
      const text = this.editor.take().trim();
      this.transcript.follow(); // whatever was said, show what comes next
      // slash commands stay commands while a question is open
      if (m.kind === 'choice' && !/^\/[^\s/]+(\s|$)/.test(text)) { this.next(); this.log(`  ↳ you: ${text}`); m.resolve(text); }
      else this.onSubmit(text);
      return;
    }
    this.editor.handle(k);
  }

  /** During a lesson step: esc pauses; with nothing typed, enter plays and space and the arrows move through its sentences. */
  private scriptKey(k: Key): boolean {
    const control = this.script?.control;
    if (!control || this.mode.kind !== 'choice' || this.mode.read) return false;
    if (k.t === 'esc') { control('pause'); return true; }
    if (!this.editor.empty) return false;
    const c: Control | undefined = k.t === 'char' && k.s === ' ' ? 'toggle'
      : k.t === 'enter' ? (this.script!.state === 'speaking' ? undefined : 'toggle')
      : k.t === 'left' ? 'previous' : k.t === 'down' ? 'repeat' : k.t === 'right' ? 'next' : undefined;
    if (c) control(c);
    return !!c;
  }

  /** Is the lesson text window the one with the keyboard? Only while its step can be played. */
  private textActive(): boolean {
    return this.lessonText.focused && !!this.script?.control && this.mode.kind === 'choice' && !this.mode.read && !this.settings?.open;
  }

  /** The lesson text window, above the prompt: ctrl+w k goes up to it, then vim keys move its cursor. */
  private textKey(k: Key): boolean {
    const script = this.script, text = this.lessonText, d = this.diff;
    if (!script?.control || this.mode.kind !== 'choice' || this.mode.read || k.t === 'tab') { this.chord = false; return false; }
    if (this.chord) {
      this.chord = false;
      const to = k.t === 'char' ? k.s : k.t === 'ctrl' ? k.c
        : ({ up: 'k', down: 'j', left: 'h', right: 'l', newline: 'j', backspace: 'h' } as Record<string, string>)[k.t] ?? '';
      if (!text.focused && to === 'k') { text.focus(script); return true; }
      if (text.focused) {
        if (!to || !'hjklw'.includes(to)) return true;
        text.blur();
        if (to === 'j' || to === 'w' || (to === 'k' && !d?.open)) return true;
      }
      // the other windows (code board, files) are not ours: hand them the chord
      d?.key({ t: 'ctrl', c: 'w' });
      d?.key(k);
      return true;
    }
    if (k.t === 'ctrl' && k.c === 'w' && d?.pending !== '^W' && (text.focused || !this.paneFocused())) { this.chord = true; return true; }
    if (!text.focused) return false;
    // a paste was meant for the prompt
    if (k.t === 'paste' && !text.typing) { text.blur(); return false; }
    const request = text.key(k);
    if (request === 'leave') text.blur();
    else if (request) script.control(request.control);
    return true;
  }

  /** The step's sentences, the spoken word lit, under a row of controls. All of it can be clicked. */
  private drawScript(script: Script, y: number, w: number, hgt: number, accent: string): string[] {
    const { control, state, at, sentences } = script;
    const text = this.lessonText;
    text.load(sentences);
    const focused = this.textActive();
    if (focused) text.sync(script);
    const view = focused ? text.view(w - 6, hgt - 1) : scriptRows(script, w - 6, hgt - 1);
    const cursor = 'cursor' in view ? view.cursor : undefined;

    const bar = new Strip(this.zones, y).put(' ').put(' TEXT ', focused ? `${accent}${inv}${bold}` : `${bold}${accent}`).put('  ');
    bar.put(`${w < 90 ? '' : 'sentence '}${(focused ? text.cursor.sentence : at) + 1}/${sentences.length}`, dim);
    if (state === 'paused') bar.put('  paused', `${bold}${fg([255, 200, 60])}`);
    if (focused && (text.typing || text.note)) bar.put(`  ${text.typing || text.note}`, bold);
    if (control) {
      const button = (key: string, label: string, press: () => void) => {
        bar.put('   ').put(` ${key} `, inv, { click: press }).put(` ${label}`, '', { click: press });
      };
      const send = (c: Control) => () => { text.following = true; control(c); };
      if (focused) {
        button('esc', 'pause', () => control('pause'));
        button('enter', 'play here', send({ to: text.cursor.sentence, word: text.cursor.word }));
        button('^W j', 'prompt', () => text.blur());
      } else {
        if (state === 'speaking') button('esc', 'pause', send('pause'));
        else button('enter', 'play', send('toggle'));
        button('^W k', 'cursor', () => text.focus(script));
        button('←', 'back', send('previous'));
        button('↓', 'again', send('repeat'));
        button('→', 'skip', send('next'));
      }
    }

    // the word the voice is on: underlined until the step has been said
    const said = sentences[at] ?? '';
    const from = colOf(said, script.word());
    const to = from + (said.slice(from).split(' ')[0]?.length ?? 0);
    const rows = [bar.out];
    view.rows.forEach((row, i) => {
      const { sentence } = row;
      const here = sentence === at;
      const edge = (i === 0 && view.above) || (i === view.rows.length - 1 && view.below);
      const sign = here ? `${bold}${accent}▌${reset}` : edge ? `${dim}${i ? '↓' : '↑'}${reset}` : ' ';
      // said: plain; still to come: dim, but there to be read
      const style = here ? `${bold}${fg([255, 255, 255])}` : sentence !== undefined && sentence < at ? fg([200, 200, 210]) : fg([130, 130, 145]);
      let line = '';
      let last = '';
      [...row.text].forEach((ch, col) => {
        const letter = row.start + col;
        const lit = here && state !== 'done' && letter >= from && letter < to;
        const under = cursor?.row === i && cursor.col === col;
        const paint = `${style}${lit ? `${accent}${ESC}4m` : ''}${under ? inv : ''}`;
        if (paint !== last) line += `${reset}${paint}`;
        line += ch;
        last = paint;
      });
      if (control && sentence !== undefined) {
        this.zones.add({ x: 0, y: y + rows.length, w, h: 1, click: ({ x }) => {
          // a click plays from the word under the pointer
          const col = Math.max(0, Math.min(row.text.length - 1, x - 4));
          text.following = true;
          control({ to: sentence, word: wordOf(sentences[sentence], row.start + col) });
        } });
      }
      rows.push(` ${sign}  ${line}${reset}`);
    });
    while (rows.length < hgt) rows.push('');
    return rows;
  }


  /** Answer a question, from the keyboard or a click (a click on a stale frame does nothing). */
  private choose(d: Extract<Dialog, { kind: 'choice' }>, answer: string) {
    if (this.mode !== d) return;
    this.next(); this.log(`  ↳ you: ${answer}`); d.resolve(answer);
  }

  private verdict(d: Extract<Dialog, { kind: 'permission' }>, v: Verdict) {
    if (this.mode !== d) return;
    this.next(); d.resolve(v);
  }

  /** Run the highlighted (or clicked) palette command. */
  private runCommand(name: string) {
    this.editor.clear(); this.editor.insert(`/${name}`);
    this.transcript.follow();
    this.onSubmit(this.editor.take());
  }

  private scrollReader(r: Reader, by: number) {
    r.top = Math.max(0, Math.min(this.readerLines - this.readerRows, (r.top ?? 0) + by));
  }

  /** Scroll the text being read (plan, options). Same keys as the diff pane. */
  private readerKey(k: Key): boolean {
    const r = this.mode.kind === 'choice' ? this.mode.read : undefined;
    if (!r) return false;
    const step = k.t === 'pageUp' ? -this.readerRows : k.t === 'pageDown' ? this.readerRows
      : this.editor.empty && k.t === 'up' ? -1 : this.editor.empty && k.t === 'down' ? 1 : 0;
    if (!step) return false;
    this.scrollReader(r, step);
    return true;
  }

  private drawReader(r: Reader, w: number, hgt: number, accent: string): string[] {
    const lines = wrap(r.text, w - 4);
    this.readerRows = Math.max(1, hgt - 1);
    this.readerLines = lines.length;
    const top = Math.max(0, Math.min(r.top ?? 0, lines.length - this.readerRows));
    r.top = top;
    const more = lines.length > this.readerRows ? `  ${dim}${top + 1}-${Math.min(lines.length, top + this.readerRows)} of ${lines.length} · ↑↓ pgup/pgdn${reset}` : '';
    const rows = [` ${bold}${accent}${fit(r.title, w - 40).out}${reset}${more}`, ...lines.slice(top, top + this.readerRows).map((l) => `  ${l}`)];
    while (rows.length < hgt) rows.push('');
    return rows;
  }

  /** A long text (plan, options) is covering the diff: the prompt is then the only window. */
  private reading(): boolean { return this.mode.kind === 'choice' && !!this.mode.read; }

  /** True when the keyboard belongs to the files or diff window, or to the settings page, rather than the prompt. */
  private paneFocused(): boolean {
    if (this.settings?.open || this.textActive()) return true;
    const d = this.diff;
    return !!d?.open && d.pane !== 'prompt' && !this.reading();
  }

  /** True when the next key goes to the diff pane: one of its windows is focused, or ctrl+w is pending. */
  private windowHasKeys(): boolean {
    return !this.reading() && (this.chord || this.diff?.pending === '^W' || this.paneFocused());
  }

  /**
   * Windows, vim style: files, diff and prompt. The focused window owns the keyboard (digits included),
   * and ctrl+w moves between them from any of them, whatever is typed in the prompt.
   */
  private diffKey(k: Key): boolean {
    const d = this.diff;
    if (!d || this.reading() || k.t === 'tab') return false; // mute stays global
    if (this.windowHasKeys()) {
      if (k.t === 'paste' && !d.typing) { d.pending = ''; d.setPane('prompt'); return false; }
      d.key(k);
      return true;
    }
    if (k.t === 'ctrl' && k.c === 'w') { d.key(k); return true; }
    if (d.open && k.t === 'pageUp') { d.page(-1); return true; }
    if (d.open && k.t === 'pageDown') { d.page(1); return true; }
    return false;
  }

  private draw() {
    const w = W(), h = H();
    const t = (Date.now() - this.t0) / 1000;
    const lvl = Math.min(1, this.level() * 1.4);
    this.hits *= 0.85;
    const rows: string[] = [];

    // header
    const hue = (t * 40) % 360;
    const meter = '▮'.repeat(Math.round(lvl * 12)).padEnd(12, '▯');
    const head = ` ${bold}${fg(hsl(hue))}DJ CLAUDE CODE${reset}  ${dim}phase${reset} ${bold}${this.phase}${reset}  ${dim}bpm${reset} ${this.bpm}  ${dim}bar${reset} ${this.bar}${this.section ? `  ${dim}§${reset} ${this.section}` : ''}  ${dim}◐ ${this.visual?.scene ?? this.sceneName}${reset}  ${fg(hsl(hue + 120))}${meter}${reset}${this.busy ? `  ${fg([255, 200, 60])}● working${reset}` : ''}`;
    this.zones.clear();
    // the lesson text gives the keyboard up when the lesson ends, or when another window takes it
    if (!this.script || (this.diff?.open && this.diff.pane !== 'prompt')) this.lessonText.blur();
    // usage sits at the right end of the header, or takes a row of its own when there is no room
    const usage = this.drawUsage();
    const gap = w - visLen(head) - visLen(usage) - 1;
    if (!usage) rows.push(head);
    else if (gap >= 2) rows.push(`${head}${' '.repeat(gap)}${usage}`);
    else rows.push(head, ` ${usage}`);
    rows.push(...this.drawButtons(rows.length, w));

    // the footer's clickable pieces are placed once we know where it starts
    const hits: Zone[] = [];
    const footer = this.drawFooter(w, h, t, hue, { add: (z) => hits.push(z) });
    const footerH = footer.length;
    const lyricH = 4;
    const page = this.settings?.open ? this.settings : undefined;
    /** where the picture goes in this frame, if it is on screen at all */
    let canvas: Region | null = null;
    if (page) {
      const room = Math.max(3, h - rows.length - footerH);
      rows.push(...page.render(this.zones, rows.length, w, room, fg(hsl(hue))).slice(0, room));
    } else {
      // in study mode the lines are captions in the transcript: it takes the lyrics' rows and grows
      const read = this.mode.kind === 'choice' ? this.mode.read : undefined;
      if (this.trail && !read) rows.push(...this.drawTrail(this.trail, w, fg(hsl(hue))));
      // a lesson step's own text takes the lyrics' rows too
      const script = read ? undefined : this.script;
      const lyrics = !this.study && !script;
      const avail = h - rows.length - footerH - (lyrics ? lyricH : 0);
      const picture = this.picture?.open && !read && !this.diff?.open ? this.picture : undefined;
      const diffOpen = !!this.diff?.open || !!read || !!picture;
      const logRows = this.study ? Math.max(6, Math.round(avail * 0.3)) : 4;
      let visH = diffOpen ? Math.max(5, avail - logRows) : Math.max(3, Math.floor(avail * 0.5));
      let scriptH = 0;
      if (script) {
        // all of the text if it can be had: the board keeps a good share, the transcript a few rows
        const board = diffOpen ? Math.max(5, Math.floor(avail * 0.4)) : 3;
        const wanted = scriptRows(script, w - 6, Infinity).total + 1;
        scriptH = Math.max(4, Math.min(wanted, avail - board - 3));
        visH = Math.max(diffOpen ? 5 : 3, avail - scriptH - 3);
      }
      const logH = Math.max(1, avail - visH - scriptH);

      if (read) {
        this.zones.add({ x: 0, y: rows.length, w, h: visH, wheel: (d) => this.scrollReader(read, d * 3) });
        rows.push(...this.drawReader(read, w, visH, fg(hsl(hue))));
      } else if (picture) {
        // a title row, then blank rows for the picture to sit on
        canvas = { x: 1, y: rows.length + 1, w: w - 2, h: visH - 1 };
        const problem = picture.error ? `  ${fg([255, 100, 100])}${picture.error}${reset}` : `   ${dim}/board close${reset}`;
        rows.push(` ${bold}${fg(hsl(hue))}BOARD${reset}  ${bold}${picture.caption}${reset}${problem}`, ...Array<string>(visH - 1).fill(''));
      } else if (diffOpen) {
        this.diff!.zones(this.zones, rows.length, w, visH);
        rows.push(...this.diff!.render(w, visH, fg(hsl(hue))).slice(0, visH));
      } else rows.push(...this.drawVisual(w, visH, t, lvl));

      if (script) rows.push(...this.drawScript(script, rows.length, w, scriptH, fg(hsl(hue))));

      // lyrics
      if (lyrics) {
        const age = (Date.now() - this.lyric.at) / 1000;
        const glow = Math.max(0, 1 - age / 6);
        rows.push('');
        rows.push(center(`${dim}${this.lyric.prev}${reset}`, w));
        rows.push(center(`${bold}${fg(hsl(hue + 200, 1, 0.45 + glow * 0.3))}${this.lyric.cur ? `♪ ${this.lyric.cur} ♪` : ''}${reset}`, w));
      }
      // transcript: the wheel scrolls it, a drag selects and copies
      this.transcript.tick();
      const lines = this.transcript.render(w - 2, logH);
      rows.push(this.drawDivider(rows.length, w));
      const chat = this.transcript;
      this.zones.add({ x: 0, y: rows.length, w, h: logH,
        wheel: (d) => chat.scroll(d * 3),
        click: ({ x, y }) => chat.press(x - 1, y),
        drag: ({ x, y }) => chat.drag(x - 1, y),
        release: () => this.copySelection() });
      rows.push(...lines.map((l) => ` ${l}`));
    }

    for (const z of hits) this.zones.add({ ...z, y: z.y + rows.length });
    rows.push(...footer);

    // Absolute-position every row, clamp it to the width, clear the rest of the line.
    // Wrapped in a synchronized update (DEC 2026) so the terminal paints whole frames, no tearing.
    let out = '';
    for (let y = 0; y < h; y++) out += `${ESC}${y + 1};1H${fit(rows[y] ?? '', w).out}${reset}${ESC}K`;
    if (out !== this.lastFrame) {
      this.lastFrame = out;
      process.stdout.write(`${ESC}?2026h${out}${ESC}?2026l`);
    }
    this.picture?.place(canvas);
  }

  private copySelection() {
    const text = this.transcript.release();
    if (!text.trim()) return;
    this.copy(text);
    this.copied = { chars: [...text].length, at: Date.now() };
  }

  /** Two rows: where the lesson leads, and the stops around the one we are at. */
  private drawTrail(trail: Trail, w: number, accent: string): string[] {
    const { head, road } = trailRows(trail, w - 7);
    const style = { done: fg([120, 220, 150]), here: `${bold}${accent}${inv}`, ahead: dim, more: dim };
    return [
      ` ${bold}${accent}MAP${reset}   ${head}`,
      `       ${road.map((p) => `${style[p.mark]}${p.text}${reset}`).join('   ')}`,
    ];
  }

  /** The line above the transcript, which also says what was copied and what is out of sight below. */
  private drawDivider(y: number, w: number): string {
    const line = new Strip(this.zones, y);
    const note = Date.now() - this.copied.at < 2500 ? ` ✓ copied ${this.copied.chars} characters ` : '';
    const below = this.transcript.below;
    const back = below ? ` ↓ ${below} more below · click for the latest ` : '';
    const rule = (n: number) => '─'.repeat(Math.max(0, n));
    line.put(rule(2), dim).put(note, fg([120, 220, 150]));
    line.put(rule(w - 2 - line.col - back.length), dim).put(back, inv, { click: () => this.transcript.follow() });
    return line.put(rule(w - line.col), dim).out;
  }

  /** The button bar, wrapped onto as many rows as the width asks for. */
  private drawButtons(y: number, w: number): string[] {
    const rows: Strip[] = [];
    for (const b of this.buttons()) {
      const label = ` ${b.label} `;
      let line = rows.at(-1);
      if (!line || line.col + label.length + 1 > w) rows.push((line = new Strip(this.zones, y + rows.length)));
      // lit: black on its colour; unlit: grey on dark grey, still plainly a button
      const [r, g, bl] = b.color ?? [200, 200, 200];
      const style = b.on ? `${ESC}48;2;${r};${g};${bl}m${ESC}38;2;0;0;0m${bold}` : `${ESC}48;2;45;45;55m${fg([180, 180, 190])}`;
      line.put(' ').put(label, style, { click: () => b.press() });
    }
    return rows.map((l) => l.out);
  }

  /** "ctx 23%  5h 41% ↻2h10  week 12% ↻3d  $0.84 +dj $0.02", only what is known. */
  private drawUsage(): string {
    const { context, fiveHour, week, cost } = this.usage();
    const dj = this.sideCost();
    const level = (pct: number) => `${fg(pct >= 85 ? [255, 80, 80] : pct >= 60 ? [255, 200, 60] : [120, 220, 150])}${Math.round(pct)}%${reset}`;
    const plan = (name: string, win?: Window) => win
      && `${dim}${name}${reset} ${level(win.pct)}${win.resetsAt ? ` ${dim}↻${until(win.resetsAt)}${reset}` : ''}`;
    const money = (cost !== undefined || dj > 0)
      && `$${(cost ?? 0).toFixed(2)}${dj > 0 ? ` ${dim}+dj $${dj.toFixed(2)}${reset}` : ''}`;
    return [context !== undefined && `${dim}ctx${reset} ${level(context)}`, plan('5h', fiveHour), plan('week', week), money]
      .filter(Boolean).join('  ');
  }

  /** Separator + input area. The prompt box grows with its content (up to ~1/3 of the screen), like Claude Code's. */
  private drawFooter(w: number, h: number, t: number, hue: number, zones: Pick<Zones, 'add'>): string[] {
    const away = this.paneFocused();
    // the prompt wears the same badge as the FILES and DIFF windows: lit when it has the keyboard
    const label = ' PROMPT ';
    const chord = this.chord ? ' ^W… k up · j prompt · h files · l diff '
      : this.diff?.pending === '^W' ? ' ^W… h files · l diff · k up · j prompt ' : '';
    const badge = `${away ? dim : `${fg(hsl(hue))}${inv}${bold}`}${label}${reset}`;
    const rows = [`${badge}${bold}${chord}${reset}${dim}${'─'.repeat(Math.max(0, w - label.length - chord.length))}${reset}`];
    const m = this.mode;
    const pm = MODES[this.permissionMode];
    const modeTag = `${fg(pm.color)}${pm.label}${reset} ${dim}(shift+tab to cycle)${reset}`;
    /** the mode tag is the last thing pushed: clicking it cycles */
    const pushMode = (extra = '') => {
      zones.add({ x: 1, y: rows.length, w: visLen(modeTag), click: () => this.onCycleMode() });
      rows.push(` ${modeTag}${extra}`);
    };
    // while the pane or the settings page has the keyboard, clicking the prompt takes it back
    const takeBack = () => { if (this.settings) this.settings.open = false; this.lessonText.blur(); this.diff?.setPane('prompt'); };
    if (m.kind === 'permission') {
      // show the whole command: nobody should approve what they cannot read
      const what = wrap(m.what, w - 10);
      const room = Math.max(1, Math.floor(h / 3));
      what.slice(0, room).forEach((l, i) => rows.push(` ${i === 0 ? `${fg([255, 120, 60])}${bold}allow?${reset}` : '      '} ${l}`));
      if (what.length > room) rows.push(`        ${fg([255, 120, 60])}… ${what.length - room} more lines not shown${reset}`);
      // always clickable; the keys only work from the prompt
      const line = new Strip(zones, rows.length).put(' ');
      const answer = (key: string, label: string, v: Verdict) => {
        const click = () => this.verdict(m, v);
        line.put(` ${key} `, away ? dim : inv, { click }).put(` ${label}`, '', { click }).put('   ');
      };
      answer('y', 'yes', 'yes');
      if (m.always) answer('a', 'yes, don\'t ask again', 'always');
      answer('n', 'no', 'no');
      if (away) line.put(`${this.settings?.open ? 'in settings: click, or esc' : `in the ${this.textActive() ? 'lesson text' : `${this.diff!.pane} window`}: click, or ctrl+w j`} to answer with a key`, dim);
      rows.push(line.out);
      pushMode();
      return rows;
    }
    const maxRows = Math.max(1, Math.min(12, Math.floor(h / 3)));
    const on = t % 1.2 < 0.8; // slow blink, mostly on
    const cursor = (ch: string) => (on && !away ? `${inv}${ch}${reset}` : ch);
    const back = this.settings?.open ? 'esc' : 'i or ctrl+w j';
    const placeholder = away ? (m.kind === 'choice' ? `${back}, then a number or type to answer` : `${back} to type`)
      : m.kind === 'choice' ? 'type an answer…' : 'talk to the DJ…  (/ for commands)';
    const box = this.editor.render(w - 5, maxRows, cursor, `${dim} ${placeholder}${reset}`);
    const pal = this.palette();
    if (pal.length) {
      // the command palette sits between the separator and the input, like Claude Code's
      const shown = Math.min(pal.length, 8, Math.max(1, h - 12));
      const sel = Math.min(this.palIdx, pal.length - 1);
      const top = Math.max(0, Math.min(sel - Math.floor(shown / 2), pal.length - shown));
      const nameW = Math.min(28, Math.max(...pal.map((c) => c.name.length + (c.argumentHint ? c.argumentHint.length + 1 : 0))) + 2);
      for (let i = top; i < top + shown; i++) {
        const c = pal[i];
        const label = `/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ''}`.padEnd(nameW + 1);
        const tag = c.source === 'dj' ? `${fg([255, 60, 220])}♫${reset}` : `${dim}·${reset}`;
        const desc = c.description.replace(/\s+/g, ' ');
        zones.add({ x: 0, y: rows.length, w, click: () => this.runCommand(c.name),
          wheel: (d) => { this.palIdx = (this.palIdx + d + pal.length) % pal.length; } });
        rows.push(i === sel
          ? ` ${tag} ${inv}${bold}${label}${reset} ${desc}`
          : ` ${tag} ${fg(hsl(hue + 180, 0.8, 0.7))}${label}${reset} ${dim}${desc}${reset}`);
      }
      if (pal.length > shown) rows.push(`   ${dim}${pal.length - shown} more · ↑↓ select · tab complete · enter run · esc close${reset}`);
      else rows.push(`   ${dim}↑↓ select · tab complete · enter run · esc close${reset}`);
    }
    if (m.kind === 'choice') {
      rows.push(...wrap(m.question, w - 2).slice(0, 3).map((l) => ` ${bold}${l}${reset}`));
      // choices wrap onto more rows rather than falling off the screen
      let line = new Strip(zones, rows.length).put(' ').put('?', fg([255, 230, 60])).put(' ');
      m.choices.forEach((c, i) => {
        const key = ` ${i + 1} `, label = ` ${c}`;
        if (line.col > 3 && line.col + key.length + label.length > w) { rows.push(line.out); line = new Strip(zones, rows.length).to(3); }
        const click = () => this.choose(m, c);
        line.put(key, inv, { click }).put(label, '', { click }).put('  ');
      });
      rows.push(line.out);
      box.forEach((l, i) => { zones.add({ x: 0, y: rows.length, w, click: takeBack }); rows.push(` ${i === 0 ? `${dim}›${reset}` : ' '} ${l}`); });
      pushMode();
    } else {
      box.forEach((l, i) => { zones.add({ x: 0, y: rows.length, w, click: takeBack }); rows.push(` ${i === 0 ? `${fg(hsl(hue))}❯${reset}` : ' '} ${l}`); });
      pushMode(` ${dim}· enter send · shift/alt+enter or \\⏎ newline · ctrl+x stop · tab mute · ctrl+s skip vocals · ctrl+o settings · ctrl+l lullaby · ctrl+t mood · ctrl+g diff · ctrl+w hjkl windows · ctrl+c quit${reset}`);
    }
    return rows;
  }

  /** The visual area: the scene (folded, dissolving), then words and drawings stamped over it. */
  private drawVisual(w: number, hgt: number, t: number, lvl: number): string[] {
    const grid = this.drawScene(w, hgt, t, lvl);
    const v = this.visual;
    if (v?.art || v?.text) this.stampVisual(grid, w, hgt, t, v);
    else if (this.cue && !this.study) {
      const c = this.cue;
      const sprite = c.art ? artSprite(c.art) : render(c.text ?? '', c.font, w - 4, hgt - 1);
      this.stamp(grid, w, hgt, t, sprite, MOTIONS[c.motion] ?? MOTIONS.still, gradient(c.colors), (Date.now() - c.since) / 1000);
    }
    const out: string[] = [];
    for (let y = 0; y < hgt; y++) {
      let row = '', last = '';
      for (let x = 0; x < w; x++) {
        const cell = grid[y * w + x];
        if (!cell) { row += ' '; continue; }
        const code = fg(cell[1]);
        row += (code === last ? '' : code) + cell[0];
        last = code;
      }
      out.push(row + reset);
    }
    return out;
  }

  private drawScene(w: number, hgt: number, t: number, lvl: number): Grid {
    const v = this.visual;
    const col = toRgb(v?.color);
    const forced = [v?.scene, v?.mode].find((n) => n && this.scenes.get(n));
    const want = forced ?? (this.scenes.get(this.sceneName) ? this.sceneName : 'rain');
    if (want !== this.onStage.name) this.onStage = { name: want, prev: this.onStage.name, since: t };
    // study mode holds one quiet backdrop: no rotation, folds, dissolves or beat
    const sc = this.study ? STUDY_SCENE : this.scenes.get(want)!;
    const progress = (t - this.onStage.since) / 1.5;
    const old = this.morph && !this.study && progress < 1 ? this.scenes.get(this.onStage.prev) : undefined;
    // a scene the agent asked for is shown as written
    const filter = this.morph && !this.study && !forced ? FILTERS[this.filter] ?? {} : {};
    const ctx = this.sceneCtx;
    Object.assign(ctx, { w, h: hgt, cx: w / 2, cy: hgt / 2, beat: this.study ? 0 : this.hits, lvl: this.study ? 0 : lvl, bar: this.bar, phase: this.phase, section: this.section, t });
    const grid: Grid = new Array(w * hgt);
    const trail = this.afterglow.length === grid.length ? this.afterglow : [];
    let src: Scene = sc;
    try {
      for (let y = 0; y < hgt; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          src = old && !dissolved(x, y, progress) ? old : sc;
          const [sx, sy] = filter.warp ? filter.warp(x, y, t, w, hgt, this.hits) : [x, y];
          ctx.mem = this.memoryOf(src);
          const cell = src.fn(sx, sy, t, ctx);
          let ch = !cell ? ' ' : typeof cell === 'string' ? cell : String(cell[0] ?? '');
          const cp = ch.codePointAt(0) ?? 32;
          // one terminal column per cell, no control characters
          ch = cp < 0x20 || (cp >= 0x7f && cp < 0xa0) ? ' ' : cw(cp) !== 1 ? '*' : String.fromCodePoint(cp);
          if (ch !== ' ') {
            grid[i] = [ch, (Array.isArray(cell) ? toRgb(cell[1]) : undefined) ?? col ?? hsl((x * 3 + y * 7 + t * 60) % 360, 0.9, 0.35 + lvl * 0.3)];
          } else if (filter.trails && trail[i]) {
            const faded = shade(trail[i]![1], filter.trails);
            if (Math.max(...faded) > 25) grid[i] = [trail[i]![0], faded];
          }
        }
      }
    } catch (e: any) {
      // a broken scene is dropped (built-ins can't break), the show goes on
      this.log(`${dim}◐ scene "${src.name}" crashed: ${String(e?.message ?? e).slice(0, 120)} (removed)${reset}`);
      if (!src.builtin) this.scenes.remove(src.name);
      if (v?.scene === src.name) v.scene = undefined;
      this.sceneName = this.scenes.pick(this.phase, src.name);
    }
    this.afterglow = filter.trails ? grid.slice() : [];
    return grid;
  }

  /** Each scene keeps its own memory between frames, forgotten when the scene leaves the deck. */
  private memoryOf(sc: Scene): SceneCtx['mem'] {
    let m = this.memories.get(sc.name);
    if (!m) {
      for (const name of this.memories.keys()) if (!this.scenes.get(name)) this.memories.delete(name);
      this.memories.set(sc.name, (m = {}));
    }
    return m;
  }

  /** The agent's `visual`: drawing and/or words, in a big font when every character has a glyph. */
  private stampVisual(grid: Grid, w: number, hgt: number, t: number, v: NonNullable<TUI['visual']>) {
    const art = v.art ? artSprite(v.art) : undefined;
    const words = v.text ? render(v.text, v.font ?? 'block', w - 4, Math.max(1, hgt - (art ? art.h + 1 : 0))) : undefined;
    const sprite = art && words ? stackSprites([art, words], 1) : (art ?? words)!;
    const col = toRgb(v.color);
    const base: Paint = col ? () => col : gradient([[255, 255, 255], [170, 200, 255], [255, 190, 240]]);
    const paint: Paint = v.mode === 'flash' && this.hits < 0.2 ? (k, at) => shade(base(k, at), 0.5) : base;
    const move = v.mode === 'glitch' ? MOTIONS.glitch : art && !words ? MOTIONS.still : MOTIONS.assemble;
    this.stamp(grid, w, hgt, t, sprite, move, paint, (Date.now() - (v.since ?? 0)) / 1000);
  }

  /** Centre a sprite on the scene, dim what is behind it, then move and paint every cell of it. */
  private stamp(grid: Grid, w: number, hgt: number, t: number, sp: Sprite, move: Move, paint: Paint, age: number) {
    const ox = Math.floor((w - sp.w) / 2), oy = Math.max(0, Math.floor((hgt - sp.h) / 2));
    for (let y = Math.max(0, oy - 1); y < Math.min(hgt, oy + sp.h + 1); y++) {
      for (let x = Math.max(0, ox - 2); x < Math.min(w, ox + sp.w + 2); x++) {
        const cell = grid[y * w + x];
        if (cell) grid[y * w + x] = [cell[0], shade(cell[1], 0.28)];
      }
    }
    const m = { t, age, beat: this.hits, w };
    // shadows first, so the letters sit on top of them whatever the motion does
    for (const k of [...sp.ink.filter((k) => k.shade), ...sp.ink.filter((k) => !k.shade)]) {
      const at = move(k, m);
      if (!at) continue;
      const x = ox + k.x + at.dx, y = oy + k.y + at.dy;
      const ch = at.ch ?? k.ch;
      const wide = cw(ch.codePointAt(0)!) === 2;
      if (x < 0 || y < 0 || x >= w || y >= hgt || (wide && x + 1 >= w) || ch === ' ') continue;
      const c = paint(k, t);
      grid[y * w + x] = [ch, k.shade ? shade(c, 0.4) : c];
      if (wide) grid[y * w + x + 1] = ['', c];
    }
  }
}
