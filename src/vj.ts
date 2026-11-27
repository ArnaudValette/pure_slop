import { oneShot, SMALL_MODEL } from './oneshot.ts';
import { extractCode } from './music/digger.ts';
import { FONTS, MOTIONS, PALETTES } from './fonts.ts';
import { toRgb, type Scenes, type RGB } from './visuals.ts';

export interface Cue {
  text?: string;
  art?: string;
  font: string;
  motion: string;
  colors: RGB[];
}

const WORD_RULES = `You are the VJ of a live techno set that plays in a terminal while a coding agent works.
You flash strange, stylish things on the screen: fragments, puns, tiny poetry, fake warnings, shouted words, emoticons, little ASCII creatures.
Be weird and surprising, never generic. Some cues nod at the task, most are pure mood. Never claim a result (tests passing, bug fixed).

Write one cue per line:  font | motion | colors | TEXT
  font:   ${FONTS.join(' ')}
          (block shadow fade slant bricks dots self wire are huge: 1 or 2 short words, max 12 letters.
           mini: up to 22 letters. The others are one small line: up to 30 characters.)
  motion: ${Object.keys(MOTIONS).join(' ')}
  colors: one of ${Object.keys(PALETTES).join(' ')}, or two or three hex colours like #ff0088,#00ffcc
  TEXT:   plain latin letters, digits and basic punctuation. " / " breaks the line.
Also write ONE ascii drawing (a creature, an object, a glyph storm; at most 9 rows, 40 columns), like this:
ART | motion | colors
<rows>
END
Give 6 cue lines and the one drawing, all with different fonts and motions. Output nothing else.`;

const SCENE_RULES = `You breed visual loops for a terminal: a tiny per-cell shader in JavaScript, run for every cell about 20 times a second.
It is the BODY of a function with these in scope:
  x, y (cell column/row), t (seconds), Math functions bare (sin cos tan abs floor round hypot atan2 PI min max sign sqrt pow),
  s = { w, h, cx, cy (size and centre), beat (0..1, jumps on kicks), lvl (0..1 loudness), bar,
        rnd(x,y) (random, changes 8x/sec), hash(a,b,c) (stable random 0..1), noise(x,y,z) (smooth 0..1) }
Return '' for an empty cell, or [char, color]: color is a hue 0..360, '#rrggbb' or [r,g,b].
Cells are twice as tall as wide: halve dx for round shapes. One single-width character per cell (box drawing, blocks, braille, ascii).
Example:
const dx = (x - s.cx) / 2, dy = y - s.cy, a = atan2(dy, dx), r = hypot(dx, dy);
return sin(a * 5 + r * .6 - t * 3) > .8 - s.beat * .5 ? ['✶', r * 12 + t * 40] : '';

You get a parent loop and a mutation to apply. Invent a child that looks CLEARLY different from the parent:
new shapes, new characters, new colour logic. React to s.beat. Fill the whole screen with structure: between a third
and two thirds of the cells drawn at any moment, never just a few dots or one small shape.
Rules: no loops (no for / while), no arrays longer than a few items, nothing outside the names above.
Output ONLY the code. No prose, no markdown fences, no comments.`;

const MUTATIONS = [
  'Fold it into a kaleidoscope around the centre.', 'Turn it into a landscape with a horizon: sky and ground behave differently.',
  'Make it creatures: a few shapes that wander and blink.', 'Make it typographic: the characters spell something as they flow.',
  'Op art: hard-edged interference of two moving circle or line systems.', 'Make it organic, like cells, coral or smoke, built on noise.',
  'Make it architecture: grids, corridors, a city seen in perspective.', 'Make it a machine: oscilloscope, radar, circuit traces.',
  'Make it weather: lightning, aurora, snow, driven by the beat.', 'Reduce to a few huge geometric forms that punch on each kick.',
];

const FORBIDDEN = /\b(for|while|do|process|require|import|export|globalThis|global|window|document|eval|Function|constructor|prototype|__proto__|fetch|this|new|class|function|async|await|yield|Promise|setTimeout|setInterval|setImmediate|queueMicrotask|Reflect|Proxy|module|console|delete|Buffer|repeat|padStart|padEnd|Array|fill)\b/;

export function vetScene(code: string): string | undefined {
  const bad = FORBIDDEN.exec(code);
  if (bad) return `"${bad[1]}" is not allowed in a scene`;
  if (/\\[ux]/.test(code)) return 'escape sequences are not allowed';
  if (/\[\s*['"`][^'"`\]]*['"`]\s*\+/.test(code)) return 'computed property names are not allowed';
  if (code.length > 1600) return 'too long';
}

const MIN_COVER = 0.15;

const clean = (s: string) => s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');

function colorsOf(spec: string): RGB[] {
  const named = PALETTES[spec.trim().toLowerCase()];
  if (named) return named;
  const list = spec.split(/[,\s]+/).map((c) => toRgb(c)).filter((c): c is RGB => !!c);
  return list.length ? (list.length === 1 ? [list[0], [255, 255, 255]] : list) : PALETTES.rainbow;
}

export function parseCues(text: string): Cue[] {
  const out: Cue[] = [];
  const lines = clean(text.replace(/\t/g, ' ')).split('\n');
  const known = (v: string, all: string[]) => (all.includes(v.toLowerCase()) ? v.toLowerCase() : all[Math.floor(Math.random() * all.length)]);
  const motions = Object.keys(MOTIONS);
  for (let n = 0; n < lines.length; n++) {
    const parts = lines[n].split('|').map((p) => p.trim());
    const head = parts[0].replace(/^[-*•`\d.)\s]+/, '');
    if (/^art$/i.test(head)) {
      const rows: string[] = [];
      while (++n < lines.length && lines[n].trim() !== 'END') if (!lines[n].startsWith('```')) rows.push(lines[n].slice(0, 60));
      while (rows.length && !rows[0].trim()) rows.shift();
      while (rows.length && !rows.at(-1)!.trim()) rows.pop();
      if (rows.length) out.push({ art: rows.slice(0, 12).join('\n'), font: 'plain', motion: known(parts[1] ?? '', motions), colors: colorsOf(parts[2] ?? '') });
    } else if (parts.length >= 4 && FONTS.includes(head.toLowerCase())) {
      const words = parts.slice(3).join('|').replace(/^["“]|["”]$/g, '').trim();
      if (words) out.push({ text: words.slice(0, 40), font: head.toLowerCase(), motion: known(parts[1], motions), colors: colorsOf(parts[2]) });
    }
  }
  return out;
}

export interface VJOpts {
  scenes: Scenes;
  show: (cue: Cue, bars: number) => void;
  reveal: (name: string) => void;
  visible: () => boolean;
  current: () => string;
  model?: string; cwd?: string;
}

export class VJ {
  enabled = true;
  model: string;
  every = 4;
  sceneEvery = 2;
  maxScenes = 8;
  minCallSec = 20;
  idleSec = 240;
  calls = 0;
  shown = 0;
  bred = 0;
  failed = 0;
  costUsd = 0;
  onStatus: (m: string) => void = () => {};

  private opts: VJOpts;
  private queue: Cue[] = [];
  private stash: Cue[] = [];
  private children: string[] = [];
  private batches = 0;
  private born = 0;
  private inFlight = false;
  private lastCallAt = 0;
  private touchedAt = Date.now();
  private nextBar = 0;
  private context = '';

  constructor(opts: VJOpts) {
    this.opts = opts;
    this.model = opts.model ?? SMALL_MODEL;
  }

  touch(context?: string) {
    this.touchedAt = Date.now();
    if (context) this.context = context.slice(0, 300);
  }

  onBar(bar: number, phase: string, working = false) {
    if (working) this.touchedAt = Date.now();
    if (!this.enabled || phase === 'lullaby' || !this.opts.visible()) return;
    const away = Date.now() - this.touchedAt > this.idleSec * 1000;
    if (!away && this.queue.length < 2) void this.write(phase);
    // the bar counter restarts with some loops: never wait longer than one period
    if (bar < this.nextBar && this.nextBar - bar <= this.every) return;
    const cue = this.queue.shift() ?? this.remix();
    if (!cue) return;
    this.nextBar = bar + this.every;
    this.shown++;
    this.opts.show(cue, Math.max(1, this.every - 1));
  }

  private remix(): Cue | undefined {
    if (!this.stash.length) return;
    const any = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)];
    const c = any(this.stash);
    return { ...c, font: c.art ? c.font : any(FONTS), motion: any(Object.keys(MOTIONS)), colors: any(Object.values(PALETTES)) };
  }

  async write(phase: string, opts: { force?: 'words' | 'scene' } = {}): Promise<void> {
    if (this.inFlight || (!opts.force && Date.now() - this.lastCallAt < this.minCallSec * 1000)) return;
    this.inFlight = true;
    this.lastCallAt = Date.now();
    const scene = opts.force ? opts.force === 'scene' : this.batches >= this.sceneEvery;
    try {
      if (scene) { this.batches = 0; await this.breed(); }
      else { this.batches++; await this.words(phase); }
    } catch (e: any) {
      this.failed++;
      this.onStatus(`✺ VJ failed: ${e?.message ?? e}`);
    } finally {
      this.inFlight = false;
    }
  }

  private async ask(prompt: string, system: string) {
    this.calls++;
    const r = await oneShot(prompt, { system, model: this.model, cwd: this.opts.cwd });
    this.costUsd += r.costUsd;
    return r.text;
  }

  private async words(phase: string) {
    const recent = this.stash.slice(-12).map((c) => c.text).filter(Boolean).join(' · ');
    const prompt = [
      `Moment: ${phase}.`,
      this.context ? `The task (inspiration only): ${this.context}` : '',
      recent ? `Already shown, do not repeat: ${recent}` : '',
      'Write the cue sheet.',
    ].filter(Boolean).join('\n');
    const cues = parseCues(await this.ask(prompt, WORD_RULES));
    if (!cues.length) throw new Error('no usable cue');
    this.queue.push(...cues);
    this.stash = [...this.stash, ...cues].slice(-60);
    this.onStatus(`✺ VJ wrote ${cues.length} cues · $${this.costUsd.toFixed(4)} so far`);
  }

  private async breed() {
    const { scenes } = this.opts;
    const parents = [this.opts.current(), ...this.children, ...scenes.names()].map((n) => scenes.get(n)).filter((s) => !!s);
    const parent = Math.random() < 0.7 ? scenes.get(this.children.at(-1)) ?? parents[0] : parents[Math.floor(Math.random() * parents.length)];
    const mutation = MUTATIONS[Math.floor(Math.random() * MUTATIONS.length)];
    const prompt = `Parent "${parent.name}":\n${parent.code}\n\nMutation: ${mutation}\nWrite the child.`;
    let code = '', error = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const retry = error ? `\n\nYour previous attempt:\n${code}\nfailed with: ${error}\nFix it. Output only the corrected code.` : '';
      code = sceneCode(await this.ask(prompt + retry, SCENE_RULES));
      const name = `vj-${this.born + 1}`;
      try {
        const bad = code ? vetScene(code) : 'empty answer';
        if (bad) throw new Error(bad);
        scenes.define(name, code);
        const cover = scenes.coverage(name);
        if (cover < MIN_COVER) { scenes.remove(name); throw new Error(`only ${Math.round(cover * 100)}% of the cells are drawn, draw far more (a third to two thirds)`); }
        this.born++;
        this.bred++;
        this.children.push(name);
        this.opts.reveal(name);
        while (this.children.length > this.maxScenes) scenes.remove(this.children.shift()!);
        this.onStatus(`✺ VJ bred scene ${name} from ${parent.name} · $${this.costUsd.toFixed(4)} so far`);
        return;
      } catch (e: any) {
        error = String(e?.message ?? e).slice(0, 300);
      }
    }
    this.failed++;
    this.onStatus(`✺ VJ scene did not hatch: ${error}`);
  }
}

export function sceneCode(text: string): string {
  const fenced = text.match(/```(?:\w+)?\s*\n([\s\S]*?)```/);
  const body = (fenced ? fenced[1] : text).trim();
  const lines = body.split('\n');
  const start = lines.findIndex((l) => /^\s*(const|let|var|return|if)\b|^\s*[a-z(]/.test(l));
  return start > 0 ? lines.slice(start).join('\n').trim() : fenced ? body : extractCode(body);
}
