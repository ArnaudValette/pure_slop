// The Singer: turns a spoken word into a sung note.
//
// Kokoro can only speak. To make it sing, a sung line is spoken once and cut into its words,
// then each word is re-pitched and re-timed with TD-PSOLA (time-domain pitch-synchronous overlap-add):
//   1. pitch analysis: normalized autocorrelation every 5 ms → voiced/unvoiced + period;
//   2. pitch marks: one per glottal period in voiced runs (on the waveform peak), every 5 ms elsewhere;
//   3. synthesis: grains (two periods, Hann-windowed) taken around the input marks and overlap-added
//      at the *target* period, so the pitch follows the melody while formants (the voice) stay put.
// Timing: consonants keep their length, vowels stretch to fill the note. A little glide between
// notes and a delayed vibrato make it sound sung rather than tuned.
// Pure DSP, no deps: runs in the TTS worker so the audio thread never waits.

export interface SungNote {
  /** midi notes for this word (several = melisma, split evenly) */
  notes: number[];
  /** target length in seconds */
  dur: number;
}

const HOP_S = 0.005;

/** Trim leading/trailing silence. */
export function trim(x: Float32Array, thresh = 0.01): Float32Array {
  let a = 0, b = x.length;
  while (a < b && Math.abs(x[a]) < thresh) a++;
  while (b > a && Math.abs(x[b - 1]) < thresh) b--;
  a = Math.max(0, a - 48); b = Math.min(x.length, b + 48);
  return x.subarray(a, b);
}

/** Per-hop period in samples (0 = unvoiced). */
export function analyze(x: Float32Array, sr: number): { hop: number; period: Int32Array } {
  const hop = Math.round(HOP_S * sr);
  const win = Math.round(0.03 * sr);
  const minLag = Math.floor(sr / 450), maxLag = Math.ceil(sr / 70);
  const frames = Math.max(1, Math.ceil(x.length / hop));
  const period = new Int32Array(frames);
  let peak = 0;
  for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
  for (let f = 0; f < frames; f++) {
    const c = f * hop, s = c - (win >> 1);
    if (s < 0 || s + win + maxLag > x.length) continue;
    let e0 = 0;
    for (let i = 0; i < win; i++) e0 += x[s + i] * x[s + i];
    if (Math.sqrt(e0 / win) < peak * 0.04) continue;
    let best = 0, bestLag = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let num = 0, e1 = 0;
      for (let i = 0; i < win; i++) { const y = x[s + i + lag]; num += x[s + i] * y; e1 += y * y; }
      const r = num / Math.sqrt(e0 * e1 + 1e-12);
      if (r > best) { best = r; bestLag = lag; }
    }
    // prefer the shortest lag that is nearly as good (avoid octave-down errors)
    if (best > 0.5) {
      for (const div of [3, 2]) {
        const l = Math.round(bestLag / div);
        if (l < minLag) continue;
        let num = 0, e1 = 0;
        for (let i = 0; i < win; i++) { const y = x[s + i + l]; num += x[s + i] * y; e1 += y * y; }
        if (num / Math.sqrt(e0 * e1 + 1e-12) > best * 0.9) { bestLag = l; break; }
      }
      period[f] = bestLag;
    }
  }
  // median-ish cleanup: drop single-frame voicing blips and fill single-frame holes
  for (let f = 1; f < frames - 1; f++) {
    if (period[f] && !period[f - 1] && !period[f + 1]) period[f] = 0;
    else if (!period[f] && period[f - 1] && period[f + 1]) period[f] = (period[f - 1] + period[f + 1]) >> 1;
  }
  return { hop, period };
}

interface Mark { at: number; period: number; voiced: boolean }

/** Pitch marks: one per period on voiced stretches (snapped to the local peak), every hop elsewhere. */
export function marks(x: Float32Array, hop: number, period: Int32Array): Mark[] {
  const out: Mark[] = [];
  let t = 0;
  while (t < x.length) {
    const p = period[Math.min(period.length - 1, Math.floor(t / hop))];
    if (p) {
      // snap to the biggest peak within ±p/3
      let best = t, bv = -Infinity;
      const r = Math.floor(p / 3);
      for (let i = Math.max(0, t - r); i <= Math.min(x.length - 1, t + r); i++) if (x[i] > bv) { bv = x[i]; best = i; }
      if (out.length && best <= out[out.length - 1].at) best = out[out.length - 1].at + 1;
      out.push({ at: best, period: p, voiced: true });
      t = best + p;
    } else {
      out.push({ at: t, period: hop, voiced: false });
      t += hop;
    }
  }
  return out;
}

const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

/**
 * Sing one word: `x` is the spoken word at `sr`, `note` the target notes and length.
 * Returns a new buffer of exactly note.dur seconds (short fade at the end).
 */
export function singWord(x: Float32Array, sr: number, note: SungNote, opts: { vibrato?: number; glide?: number } = {}): Float32Array {
  x = trim(x);
  const nOut = Math.max(1, Math.round(note.dur * sr));
  const out = new Float32Array(nOut);
  if (x.length < 64) return out;
  const { hop, period } = analyze(x, sr);
  const mk = marks(x, hop, period);

  // time map: unvoiced parts keep their length (squeezed if the note is too short), voiced parts stretch
  let unv = 0, voi = 0;
  for (let i = 0; i < mk.length; i++) {
    const len = (mk[i + 1]?.at ?? x.length) - mk[i].at;
    if (mk[i].voiced) voi += len; else unv += len;
  }
  let su = 1, sv = 1;
  if (voi > 0 && nOut > unv) sv = (nOut - unv) / voi;
  else { su = sv = nOut / x.length; }
  // input position → output position, as a list of breakpoints
  const inPts: number[] = [0], outPts: number[] = [0];
  for (let i = 0; i < mk.length; i++) {
    const a = mk[i].at, b = mk[i + 1]?.at ?? x.length;
    inPts.push(b); outPts.push(outPts[outPts.length - 1] + (b - a) * (mk[i].voiced ? sv : su));
  }
  const toIn = (o: number) => {
    let k = 1;
    while (k < outPts.length - 1 && outPts[k] < o) k++;
    const o0 = outPts[k - 1], o1 = outPts[k];
    return inPts[k - 1] + (o1 > o0 ? ((o - o0) / (o1 - o0)) * (inPts[k] - inPts[k - 1]) : 0);
  };

  // target f0 along the output: notes split evenly, glide between them, vibrato after a while
  const notes = note.notes.length ? note.notes : [60];
  const seg = nOut / notes.length;
  const glide = (opts.glide ?? 0.04) * sr;
  const vib = opts.vibrato ?? 0.35; // semitones
  const f0At = (o: number) => {
    const k = Math.min(notes.length - 1, Math.floor(o / seg));
    let m = notes[k];
    const into = o - k * seg;
    if (k > 0 && into < glide) m = notes[k - 1] + (m - notes[k - 1]) * (0.5 - 0.5 * Math.cos(Math.PI * into / glide));
    const t = o / sr;
    if (t > 0.18) m += vib * Math.min(1, (t - 0.18) / 0.25) * Math.sin(2 * Math.PI * 5.4 * t);
    return mtof(m);
  };

  // overlap-add
  let mi = 0;
  for (let o = 0; o < nOut; ) {
    const tin = toIn(o);
    while (mi < mk.length - 1 && Math.abs(mk[mi + 1].at - tin) <= Math.abs(mk[mi].at - tin)) mi++;
    while (mi > 0 && Math.abs(mk[mi - 1].at - tin) < Math.abs(mk[mi].at - tin)) mi--;
    const m = mk[mi];
    const pIn = m.period;
    const step = m.voiced ? Math.max(8, Math.round(sr / f0At(o))) : hop;
    const half = pIn; // grain = two input periods
    const g = m.voiced ? Math.min(1, step / pIn) : 1;
    for (let i = -half; i < half; i++) {
      const src = m.at + i, dst = o + i;
      if (src < 0 || src >= x.length || dst < 0 || dst >= nOut) continue;
      const w = 0.5 + 0.5 * Math.cos(Math.PI * i / half);
      out[dst] += x[src] * w * g;
    }
    o += step;
  }
  // gentle release so words don't click into each other
  const fade = Math.min(nOut >> 2, Math.round(0.03 * sr));
  for (let i = 0; i < fade; i++) out[nOut - 1 - i] *= i / fade;
  return out;
}

/** Estimate the median f0 of a buffer (for tests / sanity checks). */
export function medianF0(x: Float32Array, sr: number): number {
  const { period } = analyze(x, sr);
  const ps = [...period].filter((p) => p > 0).sort((a, b) => a - b);
  return ps.length ? sr / ps[ps.length >> 1] : 0;
}

/**
 * Parse a melody string: one token per word, "note[,note...][:beats]", e.g. "e4 g4 a4,g4:2 -".
 * "-" or "~" = spoken (keeps its natural pitch... we still give it a beat). Returns per-word notes and beats.
 */
export function parseMelody(s: string): { notes: number[]; beats: number }[] {
  return s.trim().split(/\s+/).filter(Boolean).map((tok) => {
    const [ns, b] = tok.split(':');
    const beats = b !== undefined && Number(b) > 0 ? Math.min(8, Number(b)) : 1;
    const notes = ns.split(',').map(noteMidi).filter((n): n is number => n !== undefined);
    return { notes, beats };
  });
}

const NOTE: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
function noteMidi(n: string): number | undefined {
  if (/^\d+$/.test(n)) return Number(n);
  const m = /^([a-g])([#sb]*)(\d)$/i.exec(n);
  if (!m) return undefined;
  let v = NOTE[m[1].toLowerCase()];
  for (const c of m[2]) v += c === 'b' ? -1 : 1;
  return v + (Number(m[3]) + 1) * 12;
}

/** Words of a lyric line, as the TTS should say them one by one. */
export function words(text: string): string[] {
  return text.split(/\s+/).map((w) => w.replace(/^[^\w']+|[^\w']+$/g, '')).filter(Boolean);
}

const SCALES: Record<string, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10], dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10], lydian: [0, 2, 4, 6, 7, 9, 11], phrygian: [0, 1, 3, 5, 7, 8, 10],
};

/** A harmony line: each note moved a diatonic third below in `key` ("C major", "A:minor", "f# dorian").
 *  Without a usable key: a fourth below, which never clashes badly. */
export function harmonize(notes: number[], key?: string): number[] {
  const m = key && /^\s*([a-g])([#b]?)[\s:_-]*(\w+)?/i.exec(key);
  const scale = m ? SCALES[(m[3] ?? 'major').toLowerCase()] ?? SCALES.major : undefined;
  if (!m || !scale) return notes.map((n) => n - 5);
  const root = (NOTE[m[1].toLowerCase()] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 12) % 12;
  return notes.map((n) => {
    const pc = (((n - root) % 12) + 12) % 12;
    // nearest scale degree at or below the note, then two degrees down
    let deg = scale.length - 1;
    while (deg > 0 && scale[deg] > pc) deg--;
    const target = deg - 2;
    const octave = Math.floor(target / scale.length);
    const pcT = scale[((target % scale.length) + scale.length) % scale.length] + octave * 12;
    return n - pc + pcT;
  });
}
