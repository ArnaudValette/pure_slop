// The Deck: holds Claude's loops (one Strudel pattern per phase) and schedules
// them onto the audio engine. 1 Strudel cycle = 1 bar.

import { guessKey, shiftKey, type Key } from './key.ts';
import { Engine, SR } from '../audio/engine.ts';
import { makeVoice } from '../audio/synth.ts';
import { DRUMS, FOCUS_SOUNDS } from '../audio/catalog.ts';
import type { Mood } from '../settings.ts';
import { soundOf } from '../audio/mixer.ts';
import { Evolver, BLOCK_BARS, category, transposeValue, hash01, fillHaps, type Section } from './evolve.ts';

// Strudel logs to console on import; silence that so the TUI stays clean.
const origLog = console.log;
console.log = () => {};
const core: any = await import('@strudel/core');
const mini: any = await import('@strudel/mini');
const tonal: any = await import('@strudel/tonal');
const { transpiler }: any = await import('@strudel/transpiler');
core.registerControl('hz'); // beat rate of the binaural instrument
await core.evalScope(core, mini, tonal);
console.log = origLog;

// Strudel's voicing dictionary speaks iReal ("C^7", "Dm9", "E7sus"). People (and Claude) write
// "Cmaj7", "E7sus4", "Bdim7"... Teach it the common spellings so they don't come out as silence.
{
  const spellings: [RegExp, string][] = [
    [/\^/g, 'maj'], [/\^/g, 'M'], [/sus$/, 'sus4'], [/^-/, 'min'], [/-/g, 'm'],
    [/^o7$/, 'dim7'], [/^o$/, 'dim'], [/^h7$/, 'm7b5'], [/^h$/, 'hdim'], [/^\+$/, 'aug'],
  ];
  for (const dict of [tonal.simple, tonal.complex]) {
    for (const sym of Object.keys(dict)) {
      for (const [from, to] of spellings) {
        const alias = sym.replace(from, to);
        if (alias !== sym && !(alias in dict)) dict[alias] = dict[sym];
      }
    }
    if (!('maj' in dict)) dict.maj = dict[''];
    if (!('m' in dict)) dict.m = dict['-'];
  }
}

/** Run fn while capturing strudel's logger output (it prints via console.log). */
function captureStrudelLog<T>(fn: () => T): { result: T; messages: string[] } {
  const messages: string[] = [];
  const prev = console.log;
  console.log = (...a: unknown[]) => { messages.push(String(a[0] ?? '').replace(/^%c/, '')); };
  try { return { result: fn(), messages }; } finally { console.log = prev; }
}

export interface Loop {
  phase: string;
  code: string;
  bpm?: number;
  pattern: any;
  /** pattern + its variations; the arrangement picks one per 8-bar block */
  patterns: any[];
  /** source of each entry in `patterns` (codes[0] === code) */
  codes: string[];
  /** how many of `patterns` were written by the agent; the rest were dug live */
  written: number;
  /** total variations dug for this loop so far */
  dug: number;
  note?: string; // what the agent meant by it (free text)
  drive?: number; // distortion 0..1 while this loop plays
  /** how much the arrangement may mess with it: 0 = plays as written, 1 = wild. Default 0.5 */
  evolve?: number;
  /** who wrote it: the house band never replaces a loop the agent wrote */
  author?: Author;
}

export type Author = 'agent' | 'house' | 'built-in';

export interface LoopSpec {
  phase: string;
  code: string;
  bpm?: number;
  note?: string;
  drive?: number;
  variations?: string[];
  evolve?: number;
  author?: Author;
  /** let a house loop replace one the agent wrote (the human asked for it) */
  force?: boolean;
}

export async function compile(code: string): Promise<any> {
  const res = await core.evaluate(code, transpiler);
  const pat = res.pattern;
  if (!pat || typeof pat.queryArc !== 'function') throw new Error('Code did not evaluate to a Strudel pattern');
  // dry-run a few cycles so runtime errors surface now, not mid-set. Strudel only *logs*
  // some errors and warnings (unknown chords → silence, `.add(12)` on a control pattern → no-op,
  // logged on every query); turn those into compile errors with a hint on how to fix them.
  const { messages } = captureStrudelLog(() => pat.queryArc(0, 16));
  const problems = [...new Set(messages.filter((m) => /unknown|error|warn/i.test(m)))].map((m) =>
    /arithmetic on control pattern/i.test(m)
      ? `${m} Plain numbers can't be added to n()/note() patterns: use .transpose(12), .add(note(12)), .add(n(7)), or n("0 3".add(7)).`
      : m);
  if (problems.length) throw new Error(problems.join('; '));
  return pat;
}

export type DeckEvent =
  | { type: 'phase'; phase: string; loop?: Loop }
  | { type: 'bar'; bar: number }
  | { type: 'section'; section: Section; block: number }
  | { type: 'hit'; s: string };

export class Deck {
  loops = new Map<string, Loop>();
  phase = 'silence';
  current?: Loop;
  pending?: { phase: string; loop?: Loop };
  bpm = 126;
  /** absolute frame at which current cycle-count origin sits */
  private cycleOrigin = 0;
  private cycleOffset = 0; // cycles elapsed before origin
  private scheduledUntil = 0; // cycles
  listeners: ((e: DeckEvent) => void)[] = [];

  engine: Engine;
  constructor(engine: Engine) {
    this.engine = engine;
    engine.onBlock.push((frame, frames) => this.schedule(frame, frames));
  }

  get cps() { return this.bpm / 60 / 4; }
  emit(e: DeckEvent) { for (const l of this.listeners) l(e); }

  /** Current position in cycles (bars). */
  cycleAt(frame: number) {
    return this.cycleOffset + ((frame - this.cycleOrigin) / SR) * this.cps;
  }
  frameAtCycle(c: number) {
    return this.cycleOrigin + ((c - this.cycleOffset) / this.cps) * SR;
  }

  /** Absolute frame of the next bar line (optionally a subdivision of the bar). */
  nextBarFrame(div = 1) {
    const c = this.cycleAt(this.engine.frame);
    const next = Math.ceil(c * div + 1e-6) / div;
    return Math.round(this.frameAtCycle(next));
  }
  barSeconds() { return 1 / this.cps; }

  /** Drive used by loops that don't set their own. */
  defaultDrive = 0.35;
  /** Set on the settings page: this drive for every loop, whatever it asks for. */
  driveOverride?: number;

  /** Put the right distortion on the mixer for what is playing. */
  applyDrive() {
    // distortion would add tones of its own to a focus bed: always clean there
    const drive = this.focused ? 0 : this.driveOverride ?? this.current?.drive ?? this.defaultDrive;
    this.engine.drive = this.softening ? Math.min(drive, 0.12) : drive;
  }

  /** The human's fader for one sound (settings page): 1 as written, 0 muted. */
  gainOf: (sound: string) => number = () => 1;

  /** Play one note of a sound right now, to hear where its fader sits. */
  audition(sound: string) {
    const pitched = !DRUMS.has(sound);
    const low = ['bass', 'sub', 'reese', 'acid', 'moog', 'wobble', 'om'].includes(sound);
    const gain = this.gainOf(sound);
    const voice = makeVoice({ s: sound, gain, ...(pitched ? { note: low ? 'e2' : 'e4' } : {}) }, this.engine.frame, 0.5);
    if (voice && gain > 0) this.engine.add(voice);
  }

  /** Arrangement engine: sections, fills, variations, master filter moves. */
  evolver = new Evolver();
  section?: Section;
  /** bar number (absolute) where the current loop started; arrangement bars count from here */
  private runStartBar = 0;
  private lastBlock = -1;

  async setLoop(spec: LoopSpec) {
    const { phase, code, bpm, note, drive, evolve, author } = spec;
    const pattern = await compile(code);
    const patterns = [pattern];
    for (const [i, v] of (spec.variations ?? []).entries()) {
      try { patterns.push(await compile(v)); }
      catch (e: any) { throw new Error(`variation ${i + 1}: ${e?.message ?? e}`); }
    }
    const codes = [code, ...(spec.variations ?? [])];
    // checked after compiling: the agent may have composed this phase in the meantime
    const prior = this.loops.get(phase);
    if (author === 'house' && !spec.force && prior?.author === 'agent') return prior;
    const loop: Loop = { phase, code, bpm, pattern, patterns, codes, written: patterns.length, dug: 0, note, drive, evolve, author };
    this.loops.set(phase, loop);
    // hot-swap on next bar when this is what the playing phase resolves to (mood included)
    if (this.phase !== 'silence' && this.resolve(this.phase) === loop) this.pending = { phase: this.phase, loop };
    return loop;
  }

  /**
   * Session mood, set by the human. "soft" prefers each phase's "<phase>_soft" loop; a phase
   * without one still plays, softened by the deck (no kick, thinner drums, quieter, darker, clean).
   * "focus" only ever plays "<phase>_focus" loops, and of those only the focus sounds.
   */
  mood: Mood = 'energetic';
  static SOFT_SUFFIX = '_soft';
  static FOCUS_SUFFIX = '_focus';

  /** The loop a phase plays in the current mood. */
  resolve(phase: string): Loop | undefined {
    if (this.mood === 'focus' && !phase.endsWith(Deck.FOCUS_SUFFIX)) {
      // a phase without a focus bed of its own borrows the waiting one; no loop at all stays silent
      return this.loops.get(phase + Deck.FOCUS_SUFFIX) ?? (this.loops.has(phase) ? this.loops.get('waiting' + Deck.FOCUS_SUFFIX) : undefined);
    }
    if (this.mood === 'soft' && !phase.endsWith(Deck.SOFT_SUFFIX)) return this.loops.get(phase + Deck.SOFT_SUFFIX) ?? this.loops.get(phase);
    return this.loops.get(phase);
  }

  /** Phases (busy, waiting, ...) that have no soft version yet. */
  missingSoft(phases: string[]) { return phases.filter((p) => this.loops.has(p) && !this.loops.has(p + Deck.SOFT_SUFFIX)); }

  /** Switch mood: the playing phase re-resolves on the next bar. */
  setMood(mood: Mood) {
    this.mood = mood;
    const phase = this.pending?.phase ?? this.phase;
    if (phase !== 'silence') this.pending = { phase, loop: this.resolve(phase) };
  }

  /** The loop playing is a focus bed: no arrangement, no distortion, focus sounds only. */
  get focused() { return !!this.current?.phase.endsWith(Deck.FOCUS_SUFFIX); }

  /** The arrangement's say on relative bar `rel`: a focus bed only ever changes variation. */
  private sectionAt(rel: number): Section {
    const sec = this.evolver.at(rel);
    return this.focused ? { name: 'groove', variation: sec.variation } : sec;
  }

  private keys = new WeakMap<object, Key | undefined>();
  /** Key of the variation playing now, guessed from its notes (cached per pattern). */
  key(): Key | undefined {
    const l = this.current;
    if (!l) return undefined;
    const pat = l.patterns[this.section?.variation ?? 0] ?? l.pattern;
    if (!this.keys.has(pat)) this.keys.set(pat, guessKey(pat) ?? (pat === l.pattern ? undefined : guessKey(l.pattern)));
    const k = this.keys.get(pat);
    const t = this.section?.transpose ?? 0; // a key lift moves the song
    return k && t ? shiftKey(k, t) : k;
  }

  /** Soft mood but the loop playing is an energetic one: the deck tones it down itself. */
  get softening() {
    const l = this.current;
    return this.mood === 'soft' && !!l && !l.phase.endsWith(Deck.SOFT_SUFFIX) && l.phase !== 'lullaby';
  }

  /** Most variations a loop may hold; dug ones beyond that recycle their slots. */
  static MAX_VARIATIONS = 8;

  /**
   * Add a variation to a loop without restarting it (the crate digger's way in).
   * Compiles first (throws on bad code). Returns false if the loop was replaced meanwhile.
   * When the loop is playing, the new variation is queued for the next 8-bar block.
   */
  async addVariation(loop: Loop, code: string) {
    const pat = await compile(code);
    if (this.loops.get(loop.phase) !== loop) return false;
    let slot: number;
    if (loop.patterns.length < Deck.MAX_VARIATIONS) slot = loop.patterns.length;
    else {
      // recycle dug slots round-robin, never the agent's own loops, never the one playing now
      const ring = Deck.MAX_VARIATIONS - loop.written;
      if (ring <= 0) return false;
      slot = loop.written + (loop.dug % ring);
      if (this.current === loop && slot === this.section?.variation) slot = loop.written + ((loop.dug + 1) % ring);
    }
    loop.patterns[slot] = pat;
    loop.codes[slot] = code;
    loop.dug++;
    if (this.current === loop) {
      this.evolver.setVariations(loop.patterns.length);
      // land it on the next 4-bar boundary: you hear new material within seconds, still on the phrase
      const rel = Math.floor(this.cycleAt(this.engine.frame)) - this.runStartBar;
      this.evolver.queueVariation(slot, Math.ceil((rel + 1) / 4) * 4);
    }
    return true;
  }

  /** Switch to a phase at the next bar. Returns false when there's no loop for it (=> silence). */
  play(phase: string) {
    const loop = this.resolve(phase);
    if (phase === this.phase && !this.pending && loop === this.current) return !!loop;
    this.pending = { phase, loop };
    return !!loop;
  }

  private lastBar = -1;

  private schedule(frame: number, frames: number) {
    const cNow = this.cycleAt(frame);
    if (Math.floor(cNow) !== this.lastBar) {
      this.lastBar = Math.floor(cNow);
      this.emit({ type: 'bar', bar: this.lastBar });
      this.arrange(this.lastBar);
    }
    // schedule one block of lookahead beyond this block
    let from = Math.max(this.scheduledUntil, cNow);
    const to = this.cycleAt(frame + frames * 2);
    if (to <= from) return;

    if (this.pending) {
      // first time anything plays: start right away on a fresh bar origin
      const b = this.current || this.phase !== 'silence' ? Math.ceil(from - 1e-9) : from;
      if (b < to) {
        if (b > from) this.query(from, b);
        const { phase, loop } = this.pending;
        this.pending = undefined;
        if (loop?.bpm && loop.bpm !== this.bpm) {
          this.cycleOrigin = Math.round(this.frameAtCycle(b));
          this.cycleOffset = b;
          this.bpm = loop.bpm;
        }
        this.phase = phase; this.current = loop;
        this.applyDrive();
        this.runStartBar = Math.ceil(b - 1e-9);
        this.lastBlock = -1;
        this.evolver.reset(loop?.evolve ?? (phase === 'lullaby' ? 0 : 0.5), loop?.patterns.length ?? 1);
        this.arrange(Math.floor(b + 1e-9));
        this.emit({ type: 'phase', phase, loop });
        from = b;
        const to2 = this.cycleAt(frame + frames * 2);
        this.query(from, to2);
        this.scheduledUntil = to2;
        return;
      }
    }
    this.query(from, to);
    this.scheduledUntil = to;
  }

  private relBar(c: number) { return Math.floor(c + 1e-9) - this.runStartBar; }

  /** On each bar line: move the master filters and announce new sections. */
  private arrange(bar: number) {
    if (!this.current) { this.engine.hpf = 20; this.engine.lpf = 20000; return; }
    const rel = this.relBar(bar);
    const sec = this.sectionAt(rel);
    const pos = (Math.max(0, rel) % BLOCK_BARS) / (BLOCK_BARS - 1);
    const sweep = (r?: [number, number], dflt = 0) => (r ? r[0] * Math.pow(r[1] / r[0], pos) : dflt);
    this.engine.hpf = sweep(sec.hpf, 20);
    this.engine.lpf = sweep(sec.lpf, 20000);
    if (this.softening) this.engine.lpf = Math.min(this.engine.lpf, 2800);
    const block = Math.floor(Math.max(0, rel) / BLOCK_BARS);
    if (block !== this.lastBlock) {
      this.lastBlock = block;
      this.section = sec;
      this.emit({ type: 'section', section: sec, block });
    }
  }

  private query(from: number, to: number) {
    const loop = this.current;
    if (!loop || to <= from) return;
    // the arrangement may switch variation per block: query bar by bar
    for (let c = from; c < to; ) {
      const end = Math.min(to, Math.floor(c + 1e-9) + 1);
      this.queryBar(loop, c, end);
      c = end;
    }
  }

  private queryBar(loop: Loop, from: number, to: number) {
    const rel = this.relBar(from);
    const sec = this.sectionAt(rel);
    const pat = loop.patterns[sec.variation] ?? loop.pattern;
    const bar = Math.floor(from + 1e-9);
    const lastBar = rel >= 0 && rel % BLOCK_BARS === BLOCK_BARS - 1;
    const firstBar = rel >= 0 && rel % BLOCK_BARS === 0;
    let haps: any[] = [];
    // keep Strudel's per-query warnings out of the TUI (compile() already surfaced them)
    try { haps = captureStrudelLog(() => pat.queryArc(from, to)).result; } catch { return; }
    const mute = new Set(sec.mute ?? []);
    const soft = this.softening;
    if (soft) mute.add('kick');
    for (const h of haps) {
      if (!h.hasOnset || !h.hasOnset()) continue;
      const begin = h.whole.begin.valueOf();
      const dur = (h.whole.end.valueOf() - begin) / this.cps;
      let v = typeof h.value === 'object' ? h.value : { note: h.value };
      if (this.focused && !FOCUS_SOUNDS.has(soundOf(v))) continue;
      if (soft) {
        const cat = category(v);
        if ((cat === 'hats' || cat === 'drums') && hash01(begin * 3.17) < 0.5) continue;
        v = { ...v, gain: (v.gain ?? 1) * (cat === 'bass' ? 0.8 : 0.7) };
      }
      if (mute.size || sec.thin || sec.transpose || (lastBar && sec.fill === 'gap')) {
        const cat = category(v);
        if (mute.has(cat)) continue;
        if (sec.thin && cat !== 'kick' && hash01(begin * 7.31) < sec.thin) continue;
        if (lastBar && sec.fill === 'gap' && begin - bar >= 0.75) continue; // the silence before the drop
        if (sec.transpose && (cat === 'bass' || cat === 'lead')) v = transposeValue(v, sec.transpose);
      }
      this.play1(v, begin, dur * (v.legato ?? 1));
    }
    // arrangement extras: fills on the last bar of a block, crash on the first beat of a drop
    const extras: [number, Record<string, any>][] = [];
    if (lastBar && sec.fill) extras.push(...fillHaps(sec.fill));
    if (firstBar && sec.crash) extras.push([0, { s: 'cr', gain: 0.5 }]);
    for (const [off, v] of extras) {
      const at = bar + off;
      if (at >= from && at < to) this.play1(v, at, 0.1);
    }
  }

  private play1(v: Record<string, any>, begin: number, durSec: number) {
    const fader = this.gainOf(soundOf(v));
    if (fader <= 0) return;
    if (fader !== 1) v = { ...v, gain: (v.gain ?? 1) * fader };
    const voice = makeVoice(v, Math.round(this.frameAtCycle(begin)), durSec);
    if (voice) { this.engine.add(voice); this.emit({ type: 'hit', s: String(v.s ?? 'note') }); }
  }
}
