// The settings page (ctrl+o): the mixing desk, the voice pool and the show's switches.
// Everything is clickable, and everything works from the keyboard too. Each tab is a list of rows;
// a row has at most one control (fader, switch, picker, button) plus small buttons.
import { Strip, type Zones } from './mouse.ts';
import type { Key } from './editor.ts';
import { GROUPS, soundId } from './audio/mixer.ts';
import { MOODS, ROLES, PLAIN_VOICE, defaults, type Role, type Settings, type Store, type VoiceTweak } from './settings.ts';

const ESC = '\x1b[';
const reset = `${ESC}0m`, dim = `${ESC}2m`, bold = `${ESC}1m`, inv = `${ESC}7m`;
const rgb = (r: number, g: number, b: number) => `${ESC}38;2;${r};${g};${b}m`;
const ON = rgb(110, 230, 150), OFF = rgb(130, 130, 130), HOT = rgb(255, 90, 90), HEAD = rgb(255, 200, 80);

/** What the page needs from the rest of the app. */
export interface Desk {
  store: Store;
  /** every voice of the model; empty until it has loaded */
  voices(): string[];
  preview(voice: string): void;
  audition(sound: string): void;
}

export interface Fader { value: number; min: number; max: number; step: number; home: number; show: string; set(v: number): void }
export interface Row {
  id: string;
  label: string;
  /** a section title: not selectable */
  head?: boolean;
  indent?: number;
  /** can be unfolded to show more rows */
  fold?: { open: boolean; toggle(): void };
  fader?: Fader;
  check?: { on: boolean; toggle(): void };
  pick?: { value: string; step(d: -1 | 1): void };
  action?: () => void;
  mute?: { on: boolean; toggle(): void };
  play?: () => void;
  hint?: string;
}

export const TABS = ['mixer', 'voices', 'show'] as const;
export type Tab = (typeof TABS)[number];

/** Which settings each tab owns (for "reset this tab"). */
const OWNS: Record<Tab, (keyof Settings)[]> = {
  mixer: ['master', 'music', 'vocals', 'echo', 'drive', 'faders', 'mutes'],
  voices: ['roles', 'pool', 'tweaks'],
  show: ['mood', 'lullaby', 'hype', 'vj', 'band', 'digger', 'morph', 'mouse', 'evolve', 'hypeBars', 'hypeSing', 'vjBars', 'diggerSec'],
};

const percent = (v: number) => `${Math.round(v * 100)}%`;
const EVOLVE: [number, string][] = [[0, 'off'], [0.5, 'low'], [1, 'on'], [2, 'wild']];

const ACCENTS: Record<string, string> = { a: 'American', b: 'British', e: 'Spanish', f: 'French', h: 'Hindi', i: 'Italian', j: 'Japanese', p: 'Portuguese', z: 'Chinese' };
export function voiceHint(id: string): string {
  const m = /^([a-z])([fm])_/.exec(id);
  return m ? `${ACCENTS[m[1]] ?? ''} ${m[2] === 'f' ? 'female' : 'male'}`.trim() : '';
}

export class SettingsPage {
  open = false;
  tab: Tab = 'mixer';
  private desk: Desk;
  /** unfolded rows, by id */
  private unfolded = new Set<string>();
  /** the selected row of each tab, by id */
  private cursor: Partial<Record<Tab, string>> = {};
  private top = 0;
  /** keep the selected row on screen (off while the wheel scrolls away from it) */
  private follow = true;
  private bodyRows = 10;

  constructor(desk: Desk) { this.desk = desk; }

  show(tab?: Tab) {
    if (tab && tab !== this.tab) this.switch(tab);
    this.open = true;
  }

  private switch(tab: Tab) { this.tab = tab; this.top = 0; this.follow = true; }

  // ── the rows ─────────────────────────────────────────────────────────────

  rows(): Row[] {
    const rows = this.tab === 'mixer' ? this.mixerRows() : this.tab === 'voices' ? this.voiceRows() : this.showRows();
    return [...rows,
      { id: 'sep', label: '', head: true },
      { id: 'reset', label: `reset the ${this.tab} tab to defaults`, action: () => this.reset() }];
  }

  reset() {
    const d = defaults();
    for (const key of OWNS[this.tab]) this.desk.store.set(key, d[key] as never);
  }

  private fold(id: string) {
    const open = this.unfolded.has(id);
    return { open, toggle: () => { if (open) this.unfolded.delete(id); else this.unfolded.add(id); } };
  }

  /** A fader bound to a numeric setting. */
  private setting(key: 'master' | 'music' | 'vocals' | 'echo' | 'hypeBars' | 'hypeSing' | 'vjBars' | 'diggerSec',
    label: string, min: number, max: number, step: number, show: (v: number) => string, hint?: string): Row {
    const { store } = this.desk;
    return { id: key, label, hint,
      fader: { value: store.now[key], min, max, step, home: defaults()[key], show: show(store.now[key]), set: (v) => store.set(key, v) } };
  }

  private mixerRows(): Row[] {
    const { store } = this.desk;
    const s = store.now;
    const channel = (id: string, label: string, extra: Partial<Row>): Row => {
      const value = s.faders[id] ?? 1;
      const muted = s.mutes.includes(id);
      return { id, label, ...extra,
        fader: { value, min: 0, max: 1.5, step: 0.05, home: 1, show: percent(value), set: (v) => store.set('faders', { ...store.now.faders, [id]: v }) },
        mute: { on: muted, toggle: () => store.set('mutes', muted ? store.now.mutes.filter((m) => m !== id) : [...store.now.mutes, id]) } };
    };
    const rows: Row[] = [
      { id: 'h-desk', label: 'desk', head: true },
      this.setting('master', 'master', 0, 1.5, 0.05, percent),
      this.setting('music', 'music', 0, 1.5, 0.05, percent),
      this.setting('vocals', 'voices', 0, 1.5, 0.05, percent),
      this.setting('echo', 'voice echo', 0, 2, 0.1, percent),
      { id: 'drive', label: 'distortion', hint: 'all the way left: each loop keeps its own',
        fader: { value: s.drive < 0 ? -0.05 : s.drive, min: -0.05, max: 1, step: 0.05, home: -0.05, show: s.drive < 0 ? 'loop' : percent(s.drive),
          set: (v) => store.set('drive', v < 0 ? -1 : v) } },
      { id: 'h-inst', label: 'instruments', head: true },
    ];
    for (const g of GROUPS) {
      const fold = this.fold(g.id);
      rows.push(channel(g.id, g.label, { fold }));
      if (!fold.open) continue;
      for (const [sound, what] of Object.entries(g.sounds)) {
        rows.push(channel(soundId(sound), sound, { indent: 1, hint: what, play: () => this.desk.audition(sound) }));
      }
    }
    return rows;
  }

  private voiceRows(): Row[] {
    const { store } = this.desk;
    const s = store.now;
    const all = this.desk.voices();
    const known = all.length ? all : [...new Set(Object.values(s.roles))];
    const inPool = (v: string) => !s.pool.length || s.pool.includes(v);
    const pool = known.filter(inPool);
    const rows: Row[] = [{ id: 'h-cast', label: 'cast: who sings what', head: true }];
    for (const role of Object.keys(ROLES) as Role[]) {
      const voice = s.roles[role];
      rows.push({ id: `role-${role}`, label: ROLES[role].label, hint: voiceHint(voice), play: () => this.desk.preview(voice),
        pick: { value: voice, step: (d) => {
          const choices = pool.length ? pool : known;
          const at = choices.indexOf(store.now.roles[role]);
          const next = choices[at < 0 ? 0 : (at + d + choices.length) % choices.length];
          if (next) store.set('roles', { ...store.now.roles, [role]: next });
        } } });
    }
    rows.push({ id: 'h-pool', label: all.length ? 'voice pool: ✓ the DJ may call it by name · unfold to tune' : 'voice pool: loading the voice model…', head: true });
    for (const voice of all) {
      const fold = this.fold(voice);
      const cast = (Object.keys(ROLES) as Role[]).filter((r) => s.roles[r] === voice).map((r) => ROLES[r].label);
      const tuned = !!s.tweaks[voice];
      rows.push({ id: voice, label: voice, fold, play: () => this.desk.preview(voice),
        hint: [voiceHint(voice), tuned && 'tuned', cast.length && `cast: ${cast.join(', ')}`].filter(Boolean).join(' · '),
        check: { on: inPool(voice), toggle: () => {
          const next = inPool(voice) ? pool.filter((v) => v !== voice) : [...pool, voice];
          // an empty list means "any voice": the last one can't be unticked
          if (next.length) store.set('pool', next.length === all.length ? [] : next);
        } } });
      if (!fold.open) continue;
      const t = s.tweaks[voice] ?? PLAIN_VOICE;
      const tune = (key: keyof VoiceTweak, label: string, min: number, max: number, step: number, show: string, hint?: string): Row => ({
        id: `${voice}.${key}`, label, indent: 1, hint, play: () => this.desk.preview(voice),
        fader: { value: t[key], min, max, step, home: PLAIN_VOICE[key], show, set: (v) => {
          const next = { ...PLAIN_VOICE, ...store.now.tweaks[voice], [key]: v };
          const tweaks = { ...store.now.tweaks, [voice]: next };
          if (Object.entries(PLAIN_VOICE).every(([k, d]) => next[k as keyof VoiceTweak] === d)) delete tweaks[voice];
          store.set('tweaks', tweaks);
        } },
      });
      rows.push(
        tune('level', 'volume', 0, 2, 0.05, percent(t.level)),
        tune('speed', 'speed', 0.6, 1.6, 0.05, percent(t.speed)),
        tune('pitch', 'pitch', -7, 7, 1, `${t.pitch > 0 ? '+' : ''}${t.pitch} st`, 'rap and speech only'),
        tune('grit', 'lo-fi grit', 0, 2, 0.1, percent(t.grit)),
      );
    }
    return rows;
  }

  private showRows(): Row[] {
    const { store } = this.desk;
    const s = store.now;
    const sw = (key: 'lullaby' | 'study' | 'hype' | 'vj' | 'band' | 'digger' | 'morph' | 'mouse', label: string, hint: string): Row =>
      ({ id: key, label, hint, check: { on: s[key], toggle: () => store.set(key, !store.now[key]) } });
    const at = EVOLVE.findIndex(([v]) => v >= s.evolve);
    return [
      { id: 'h-modes', label: 'modes', head: true },
      { id: 'mood', label: 'mood', hint: 'focus: binaural beats, noise, a deep voice (ctrl+t)',
        pick: { value: s.mood, step: (d) => store.set('mood', MOODS[(MOODS.indexOf(store.now.mood) + d + MOODS.length) % MOODS.length]) } },
      sw('lullaby', 'lullaby', 'long wrap-ups get sung softly (ctrl+l)'),
      sw('study', 'study mode', 'during lessons: quiet music, calm screen, captions'),
      sw('hype', 'hype man', 'ad-libs over long busy stretches; in focus, quiet spoken cues'),
      { id: 'h-crew', label: 'crew (small models)', head: true },
      sw('band', 'house band', 'writes the loop of every phase'),
      sw('digger', 'crate digger', 'digs variations of the playing loop'),
      sw('vj', 'VJ', 'strange words, drawings and new scenes'),
      sw('morph', 'scene morphing', 'folds and dissolves between scenes'),
      { id: 'h-pace', label: 'pace', head: true },
      { id: 'evolve', label: 'arrangement', hint: 'how much the loops get reshaped',
        pick: { value: EVOLVE[at < 0 ? EVOLVE.length - 1 : at][1], step: (d) => {
          const next = EVOLVE[Math.max(0, Math.min(EVOLVE.length - 1, (at < 0 ? EVOLVE.length - 1 : at) + d))];
          store.set('evolve', next[0]);
        } } },
      this.setting('hypeBars', 'hype after', 2, 16, 1, (v) => `${v} bars`, 'quiet bars before an ad-lib'),
      this.setting('hypeSing', 'hype sings', 0, 1, 0.05, percent, 'share of ad-libs sung, the rest rapped'),
      this.setting('vjBars', 'VJ every', 2, 32, 1, (v) => `${v} bars`),
      this.setting('diggerSec', 'dig every', 10, 120, 5, (v) => `${v} s`),
      { id: 'h-input', label: 'input', head: true },
      sw('mouse', 'mouse', 'off gives text selection back to the terminal (/mouse on)'),
    ];
  }

  // ── keys ─────────────────────────────────────────────────────────────────

  private selected(rows: Row[]): Row {
    const usable = rows.filter((r) => !r.head);
    return usable.find((r) => r.id === this.cursor[this.tab]) ?? usable[0];
  }

  private move(rows: Row[], by: number) {
    const usable = rows.filter((r) => !r.head);
    const at = usable.indexOf(this.selected(rows));
    this.cursor[this.tab] = usable[Math.max(0, Math.min(usable.length - 1, at + by))].id;
    this.follow = true;
  }

  /** Snap to the fader's grid, so 0.1 + 0.2 stays tidy. */
  private nudge(f: Fader, v: number) {
    const snapped = f.min + Math.round((v - f.min) / f.step) * f.step;
    f.set(Math.round(Math.max(f.min, Math.min(f.max, snapped)) * 1000) / 1000);
  }

  private activate(r: Row) {
    if (r.check) r.check.toggle();
    else if (r.action) r.action();
    else if (r.fold) r.fold.toggle();
    else if (r.pick) r.pick.step(1);
  }

  /** One key while the page is open. Esc (close) belongs to the TUI. */
  key(k: Key) {
    const rows = this.rows();
    const r = this.selected(rows);
    const ch = k.t === 'char' ? k.s : '';
    if (ch === '[' || ch === ']') return this.switch(TABS[(TABS.indexOf(this.tab) + (ch === ']' ? 1 : TABS.length - 1)) % TABS.length]);
    if (/^[1-3]$/.test(ch)) return this.switch(TABS[Number(ch) - 1]);
    if (k.t === 'up' || ch === 'k') return this.move(rows, -1);
    if (k.t === 'down' || ch === 'j') return this.move(rows, 1);
    if (k.t === 'pageUp') return this.move(rows, -this.bodyRows);
    if (k.t === 'pageDown') return this.move(rows, this.bodyRows);
    if (k.t === 'home') return this.move(rows, -rows.length);
    if (k.t === 'end') return this.move(rows, rows.length);
    const dir = k.t === 'left' || ch === 'h' ? -1 : k.t === 'right' || ch === 'l' ? 1 : 0;
    if (dir) {
      this.follow = true;
      if (r.fader) this.nudge(r.fader, r.fader.value + dir * r.fader.step);
      else if (r.pick) r.pick.step(dir);
      else if (r.fold && r.fold.open !== dir > 0) r.fold.toggle();
      return;
    }
    if (k.t === 'enter' || ch === ' ') return this.activate(r);
    if (ch === 'f') r.fold?.toggle();
    else if (ch === 'm') r.mute?.toggle();
    else if (ch === 'p') r.play?.();
    else if (ch === 'r') r.fader?.set(r.fader.home);
  }

  // ── drawing ──────────────────────────────────────────────────────────────

  /** The page, `h` rows tall, drawn from screen row `y0`. */
  render(zones: Zones, y0: number, w: number, h: number, accent: string): string[] {
    const rows = this.rows();
    const sel = this.selected(rows);
    const out: string[] = [];

    const title = new Strip(zones, y0).put(' ').put(' SETTINGS ', `${accent}${inv}${bold}`).put('  ');
    TABS.forEach((t, i) => title.put(` ${i + 1} ${t} `, t === this.tab ? `${inv}${bold}` : dim, { click: () => this.switch(t) }).put(' '));
    title.put('  ').put(' ✕ close ', inv, { click: () => { this.open = false; } });
    out.push(title.out);
    const keys = ['↑↓ select', '←→ change', 'enter switch', ...(this.tab === 'mixer' ? ['m mute', 'f unfold'] : this.tab === 'voices' ? ['f tune'] : []),
      ...(this.tab === 'show' ? [] : ['p play']), 'r reset', '[ ] tabs', 'esc close'];
    out.push(` ${dim}${keys.join(' · ')}${reset}${this.desk.store.problem ? `  ${HOT}${this.desk.store.problem}${reset}` : ''}`);

    const body = this.bodyRows = Math.max(1, h - out.length);
    const at = rows.indexOf(sel);
    if (this.follow) {
      // the section title above the first rows comes along
      if (at - 1 < this.top) this.top = Math.max(0, at - 1);
      if (at >= this.top + body) this.top = at - body + 1;
    }
    const maxTop = Math.max(0, rows.length - body);
    this.top = Math.max(0, Math.min(this.top, maxTop));
    // under the rows' own zones, so it only matters for the wheel
    zones.add({ x: 0, y: y0 + 2, w, h: body, wheel: (d) => { this.follow = false; this.top = Math.max(0, Math.min(maxTop, this.top + d * 3)); } });

    const barW = Math.max(8, Math.min(30, w - 58));
    for (let i = 0; i < body; i++) {
      const r = rows[this.top + i];
      if (!r) { out.push(''); continue; }
      const line = new Strip(zones, y0 + out.length);
      if (r.head) { out.push(line.put(r.label ? `  ${r.label}` : '', `${HEAD}${bold}`).out); continue; }
      const here = r === sel;
      const pickRow = () => { this.cursor[this.tab] = r.id; this.follow = false; };
      const on = (fn: () => void) => ({ click: () => { pickRow(); fn(); } });
      line.put(here ? ' › ' : '   ', `${accent}${bold}`).put('  '.repeat(r.indent ?? 0));
      if (r.fold) line.put(r.fold.open ? '▾ ' : '▸ ', accent, on(r.fold.toggle));
      else if (this.tab !== 'show' && !r.action) line.put('  ');
      if (r.check) line.put(r.check.on ? '[✓] ' : '[ ] ', r.check.on ? `${ON}${bold}` : OFF, on(r.check.toggle));
      if (r.action) line.put(` ${r.label} `, here ? `${accent}${inv}${bold}` : inv, on(r.action));
      else {
        const labelEnd = 30;
        line.put(r.label.slice(0, labelEnd - line.col), here ? bold : r.check && !r.check.on ? dim : '', on(r.check ? r.check.toggle : r.fold ? r.fold.toggle : () => {})).to(labelEnd);
      }
      if (r.fader) {
        const f = r.fader;
        // a slash command can set a value past the end of its bar
        const fill = Math.max(0, Math.min(barW, Math.round(((f.value - f.min) / (f.max - f.min)) * barW)));
        const seek = (x: number) => { pickRow(); this.nudge(f, f.min + (Math.max(0, Math.min(barW - 1, x)) / (barW - 1)) * (f.max - f.min)); };
        const color = r.mute?.on ? OFF : here ? accent : ON;
        line.put(' ◀ ', dim, on(() => this.nudge(f, f.value - f.step)));
        // one zone over the whole bar: the pointer's column is the value
        zones.add({ x: line.col, y: y0 + out.length, w: barW, click: (p) => seek(p.x), drag: (p) => seek(p.x) });
        line.put('█'.repeat(fill), color).put('░'.repeat(barW - fill), OFF)
          .put(' ▶ ', dim, on(() => this.nudge(f, f.value + f.step)))
          .put(f.show.padStart(7), f.value === f.home ? dim : bold);
      }
      if (r.pick) {
        const p = r.pick;
        line.put(' ◀ ', dim, on(() => p.step(-1))).put(p.value.padEnd(16), here ? `${accent}${bold}` : bold, on(() => p.step(1))).put(' ▶ ', dim, on(() => p.step(1)));
      }
      if (r.mute) line.put('  ').put(' M ', r.mute.on ? `${HOT}${inv}${bold}` : dim, on(r.mute.toggle));
      if (r.play) line.put('  ').put(' ▶ play ', here ? inv : dim, on(r.play));
      if (r.hint) line.put(`  ${r.hint}`, dim);
      out.push(line.out);
    }
    if (rows.length > body) out[1] += `  ${dim}${this.top + 1}-${Math.min(rows.length, this.top + body)} of ${rows.length}${reset}`;
    return out;
  }
}
