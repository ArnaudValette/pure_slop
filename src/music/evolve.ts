// The Evolver: cheap arrangement on top of any loop.
//
// A loop is one bar of Strudel. Played as-is for minutes it gets old, so the deck runs it
// through an arrangement: the set is cut into blocks of 8 bars and every block gets a
// *section* (full groove, breakdown, build-up, dub, key lift, ...). Sections act on the
// loop's haps generically, without knowing how the loop was written:
//   - mute categories of sounds (kick, hats, other drums, bass, lead)
//   - thin out events, transpose melodic notes
//   - sweep the master highpass / lowpass on the engine
//   - add drum fills on the last bar of a block, a crash on the drop
//   - pick which of the loop's variations plays
// Randomness is drawn once per block, so a section is stable while it plays.

import { noteToMidi } from '../audio/synth.ts';
import { DRUM_KITS } from '../audio/catalog.ts';

export const BLOCK_BARS = 8;

export type Category = 'kick' | 'hats' | 'drums' | 'bass' | 'lead';

export interface Section {
  name: string;
  mute?: Category[];
  thin?: number; // 0..1, fraction of non-kick events dropped
  transpose?: number; // semitones on melodic events
  hpf?: [number, number]; // master highpass Hz, from block start to block end
  lpf?: [number, number]; // master lowpass Hz
  fill?: 'roll' | 'toms' | 'gap' | 'none'; // what happens on the last bar
  crash?: boolean; // crash cymbal on the first beat of the block
  variation: number; // index into the loop's variations
}

const KICKS = new Set(Object.keys(DRUM_KITS.kick));
const HATS = new Set(Object.keys(DRUM_KITS.hats));
const DRUMS = new Set(Object.keys(DRUM_KITS.drums));

/** Which mixer channel a hap belongs to (s = sound name, v = hap value). */
export function category(v: Record<string, any>): Category {
  const s = String(v.s ?? '').split(':')[0];
  if (KICKS.has(s)) return 'kick';
  if (HATS.has(s)) return 'hats';
  if (DRUMS.has(s)) return 'drums';
  return midiOf(v) < 52 ? 'bass' : 'lead';
}

function midiOf(v: Record<string, any>): number {
  if (v.note !== undefined) return noteToMidi(v.note);
  if (typeof v.n === 'number') return v.n + 48;
  return 48;
}

/** Shift a hap value's pitch by `semi` semitones (returns a new object). */
export function transposeValue(v: Record<string, any>, semi: number): Record<string, any> {
  if (!semi) return v;
  if (v.note !== undefined) return { ...v, note: noteToMidi(v.note) + semi };
  if (typeof v.n === 'number') return { ...v, n: v.n + semi };
  return v;
}

type Template = Omit<Section, 'variation'> & { weight: number };

/** The section palette. Weights are scaled by the loop's evolve amount (except "full"). */
const SECTIONS: Template[] = [
  { name: 'groove', weight: 4 },
  { name: 'strip', weight: 1.2, mute: ['lead'], fill: 'roll' },
  { name: 'breakdown', weight: 1, mute: ['kick', 'bass'], lpf: [900, 2500], fill: 'gap' },
  { name: 'build', weight: 1, mute: ['bass'], hpf: [60, 1800], fill: 'roll' },
  { name: 'dub', weight: 1, mute: ['hats'], thin: 0.35, lpf: [3000, 3000], fill: 'toms' },
  { name: 'minimal', weight: 0.8, mute: ['lead', 'drums'], thin: 0.2 },
  { name: 'lift', weight: 0.9, transpose: 5, fill: 'toms' },
  { name: 'drift', weight: 0.6, transpose: -2, thin: 0.15 },
];

export class Evolver {
  /** Global multiplier set by the human (/evolve): 0 off, 1 normal, 2 wild. */
  scale = 1;
  private blocks = new Map<number, Section>();
  private amount = 0.5;
  private variations = 1;
  private forced?: string;

  /** Names the human / agent can force for the next block. */
  static get names() { return [...SECTIONS.map((t) => t.name), 'drop']; }

  /** Make the next block a given section (e.g. "build" → then the drop). */
  force(name: string) {
    if (!Evolver.names.includes(name)) throw new Error(`unknown section "${name}" (try: ${Evolver.names.join(', ')})`);
    this.forced = name;
  }

  /** New run of a loop (phase change / loop swap): forget the arrangement. */
  reset(amount: number, variations: number) {
    this.blocks.clear();
    this.amount = amount;
    this.variations = Math.max(1, variations);
    this.queued = undefined;
    this.splice = undefined;
  }

  /** The loop gained (or lost) variations while playing, e.g. dug by the crate digger. */
  setVariations(n: number) { this.variations = Math.max(1, n); }

  private queued?: number;
  private splice?: { from: number; variation: number };
  /** Play this variation from the next new block on (it then rotates as usual).
   *  With `fromBar` (relative bar), cut over mid-block on that bar instead of waiting. */
  queueVariation(i: number, fromBar?: number) {
    if (fromBar === undefined) this.queued = i;
    else this.splice = { from: fromBar, variation: i };
  }

  get effective() { return Math.min(1, this.amount * this.scale); }

  /** Section of the block containing relative bar `bar` (bars since the loop started). */
  at(bar: number): Section {
    const b = Math.floor(Math.max(0, bar) / BLOCK_BARS);
    let s = this.blocks.get(b);
    if (!s) {
      s = this.pick(b);
      this.blocks.set(b, s);
      if (this.blocks.size > 64) this.blocks.delete(this.blocks.keys().next().value!);
    }
    if (this.splice && bar >= this.splice.from && this.splice.variation < this.variations) {
      // fresh material: switch the rest of this block over (the next block carries on from it)
      s.variation = this.splice.variation;
      this.splice = undefined;
    }
    return s;
  }

  private pick(b: number): Section {
    const prev = this.blocks.get(b - 1);
    const amt = this.effective;
    let variation = prev?.variation ?? 0;
    // rotate often, and jump anywhere in the crate rather than stepping through it in order
    if (this.variations > 1 && b > 0 && Math.random() < 0.55 + amt * 0.4) {
      const jump = 1 + Math.floor(Math.random() * (this.variations - 1));
      variation = (variation + jump) % this.variations;
    }
    if (this.queued !== undefined && b > 0) {
      if (this.queued < this.variations) variation = this.queued;
      this.queued = undefined;
    }
    if (this.forced) {
      const name = this.forced; this.forced = undefined;
      if (name === 'drop') return { name: 'drop', crash: true, fill: 'none', variation };
      return { ...strip(SECTIONS.find((t) => t.name === name)!), variation };
    }
    // first block plays the loop as written; with evolve off, nothing ever changes but variations
    if (b === 0 || amt <= 0) return { name: 'groove', variation };
    // the drop: a build always resolves into the full groove, with a crash
    if (prev?.name === 'build') return { name: 'drop', crash: true, fill: 'none', variation: (variation + (this.variations > 1 ? 1 : 0)) % this.variations };
    // breakdowns usually lead into a build
    if (prev?.name === 'breakdown' && Math.random() < 0.6) return { ...strip(SECTIONS.find((t) => t.name === 'build')!), variation };
    const pool = SECTIONS.filter((t) => t.name !== prev?.name);
    const w = pool.map((t) => (t.name === 'groove' ? t.weight * (1.4 - amt) : t.weight * amt));
    let r = Math.random() * w.reduce((a, c) => a + c, 0);
    let t = pool[0];
    for (let i = 0; i < pool.length; i++) { r -= w[i]; if (r <= 0) { t = pool[i]; break; } }
    const s: Section = { ...strip(t), variation };
    if (s.name === 'groove' && Math.random() < amt) s.fill = Math.random() < 0.5 ? 'roll' : 'toms';
    if (s.name === 'lift') s.transpose = [5, 7, -5, 3][Math.floor(Math.random() * 4)];
    return s;
  }
}

function strip(t: Template): Omit<Section, 'variation'> {
  const { weight: _w, ...rest } = t;
  return rest;
}

/** Deterministic 0..1 hash of a time point, so thinning doesn't flicker between queries. */
export function hash01(x: number): number {
  const n = Math.sin(x * 12.9898 + 78.233) * 43758.5453;
  return n - Math.floor(n);
}

/** Extra drum haps for the last bar of a block: [cycle offset within bar, hap value]. */
export function fillHaps(kind: Section['fill']): [number, Record<string, any>][] {
  const out: [number, Record<string, any>][] = [];
  if (kind === 'roll') {
    for (let i = 0; i < 8; i++) out.push([0.5 + i / 16, { s: 'sd', gain: 0.35 + i * 0.06 }]);
  } else if (kind === 'toms') {
    const toms = ['ht', 'ht', 'mt', 'mt', 'lt', 'lt'];
    toms.forEach((s, i) => out.push([0.625 + i / 16, { s, gain: 0.55 }]));
  }
  return out;
}
