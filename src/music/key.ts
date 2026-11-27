// Key detection for a playing loop, and tiny melodies that fit it.
//
// Used by voices that sing without the agent writing a melody (the hype man): they ask the
// deck "what key are we in?" and get a tonic + mode from the loop's own notes, so the ad-libs
// land in tune with whatever is playing.
import { noteToMidi } from '../audio/synth.ts';
import { category } from './evolve.ts';

export interface Key { tonic: number; mode: 'major' | 'minor'; name: string }

const NAMES = ['c', 'c#', 'd', 'eb', 'e', 'f', 'f#', 'g', 'ab', 'a', 'bb', 'b'];
// Krumhansl-Kessler key profiles
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
export const SCALE = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };

function corr(a: number[], b: number[]) {
  const ma = a.reduce((s, x) => s + x, 0) / a.length;
  const mb = b.reduce((s, x) => s + x, 0) / b.length;
  let n = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return da && db ? n / Math.sqrt(da * db) : 0;
}

/** Best-fitting key for a pitch-class histogram (weights: duration, bass counts double: it names the root). */
export function keyOfHistogram(hist: number[]): Key | undefined {
  if (!hist.some((x) => x > 0)) return undefined;
  let best: Key | undefined;
  let bestR = -Infinity;
  for (let t = 0; t < 12; t++) {
    for (const [mode, prof] of [['major', MAJOR], ['minor', MINOR]] as const) {
      const rot = hist.map((_, i) => hist[(i + t) % 12]);
      const r = corr(rot, prof);
      if (r > bestR) { bestR = r; best = { tonic: t, mode, name: `${NAMES[t]} ${mode}` }; }
    }
  }
  return best;
}

/** The same key, `semi` semitones up (or down). */
export function shiftKey(k: Key, semi: number): Key {
  const tonic = (((k.tonic + semi) % 12) + 12) % 12;
  return { tonic, mode: k.mode, name: `${NAMES[tonic]} ${k.mode}` };
}

/** Guess the key of a Strudel pattern from its first `cycles` bars of melodic events. */
export function guessKey(pattern: any, cycles = 8): Key | undefined {
  const hist = new Array(12).fill(0);
  let haps: any[] = [];
  try { haps = pattern.queryArc(0, cycles); } catch { return undefined; }
  for (const h of haps) {
    const v = typeof h.value === 'object' ? h.value : { note: h.value };
    if (v.note === undefined) continue;
    const cat = category(v);
    if (cat !== 'bass' && cat !== 'lead') continue;
    const m = noteToMidi(v.note);
    if (!Number.isFinite(m)) continue;
    const dur = h.whole ? h.whole.end.valueOf() - h.whole.begin.valueOf() : 0.25;
    hist[((Math.round(m) % 12) + 12) % 12] += dur * (cat === 'bass' ? 2 : 1);
  }
  return keyOfHistogram(hist);
}

/**
 * A short singable melody for `n` words in `key`: stepwise, chord tones on strong beats,
 * ends on a long tonic or fifth. Returns the melody string format the MC understands
 * ("62 64:.5 65:.5 ..."): one token per word, beats summing to 4 (≤ 6 words) or 8.
 * `low`/`high`: midi range of the voice.
 */
export function makeMelody(n: number, key: Key, low = 57, high = 74, rnd: () => number = Math.random): string {
  if (n <= 0) return '';
  const steps = SCALE[key.mode];
  // scale degrees available in range
  const pool: number[] = [];
  for (let m = low; m <= high; m++) if (steps.includes(((m - key.tonic) % 12 + 12) % 12)) pool.push(m);
  const deg = (m: number) => ((m - key.tonic) % 12 + 12) % 12;
  const chordTone = (m: number) => [0, steps[2], 7].includes(deg(m));
  // durations: fill 4 or 8 beats; short words share beats, the last word holds
  const total = n <= 6 ? 4 : 8;
  const durs = rhythm(n, total, rnd);
  // contour: start on a chord tone in the middle of the range, wander by steps, resolve at the end
  let i = pool.findIndex((m) => chordTone(m) && m >= (low + high) / 2 - 3);
  if (i < 0) i = Math.floor(pool.length / 2);
  let dir = rnd() < 0.5 ? 1 : -1;
  const out: number[] = [];
  for (let w = 0; w < n; w++) {
    if (w === n - 1) {
      // land on the nearest tonic or fifth
      let bestJ = i, bestD = Infinity;
      for (let j = 0; j < pool.length; j++) {
        const d = deg(pool[j]);
        if ((d === 0 || d === 7) && Math.abs(j - i) < bestD) { bestD = Math.abs(j - i); bestJ = j; }
      }
      i = bestJ;
    } else if (w > 0) {
      if (rnd() < 0.25) dir = -dir;
      const leap = rnd() < 0.2 ? 2 : rnd() < 0.15 ? 0 : 1;
      i += dir * leap;
      if (i <= 0 || i >= pool.length - 1) { dir = -dir; i = Math.max(0, Math.min(pool.length - 1, i)); }
    }
    out.push(pool[i]);
  }
  return out.map((m, w) => (durs[w] === 1 ? `${m}` : `${m}:${durs[w]}`)).join(' ');
}

/** n durations (in beats, multiples of 0.5) summing to `total`, the last one the longest. */
function rhythm(n: number, total: number, rnd: () => number): number[] {
  const halves = total * 2;
  const d = new Array(n).fill(1); // in half-beats
  let left = halves - n;
  if (left < 0) return new Array(n).fill(total / n); // more words than half-beats: squeeze evenly
  // the last word gets a long hold, then sprinkle the rest
  const hold = Math.min(left, Math.max(1, Math.round(left * 0.4)));
  d[n - 1] += hold; left -= hold;
  while (left > 0) { d[Math.floor(rnd() * n)]++; left--; }
  return d.map((h) => h / 2);
}
