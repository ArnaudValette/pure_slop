// Instruments with a character of their own (the plain oscillator family lives in synth.ts).
// Each one takes a pitch, the hap's controls and the note length, and returns a mono generator.

import { SR } from './engine.ts';
import { SVF, env, blep, rnd } from './dsp.ts';

/** `right` makes the sound stereo: `gen` is then the left ear (pan and effects don't apply). */
export interface Gen { gen: (i: number) => number; length: number; right?: (i: number) => number }
type Controls = Record<string, any>;
/** `start`: the engine frame the note begins on, for tones that must stay in phase across notes. */
export type Instrument = (f0: number, h: Controls, durSec: number, start: number) => Gen;

const TAU = 2 * Math.PI;

/** Wrap an oscillator (called once per frame, in order) in an ADSR envelope. */
function shaped(h: Controls, durSec: number, def: { a: number; d?: number; s?: number; r: number }, osc: (t: number) => number): Gen {
  const a = h.attack ?? def.a, d = h.decay ?? def.d ?? 0.1, s = h.sustain ?? def.s ?? 0.85, r = h.release ?? def.r;
  const hold = Math.floor(Math.max(durSec, a + 0.01) * SR);
  return { gen: (i) => osc(i / SR) * env(i, a, d, s, r, hold), length: hold + Math.floor(r * SR) + 1 };
}

/** Struck or plucked: dies away by itself (`decay` = ring time), damped when the note ends. */
function struck(h: Controls, durSec: number, ring: number, release: number, osc: (t: number, ring: number) => number): Gen {
  const a = h.attack ?? 0.002, r = h.release ?? release;
  const rg = h.decay ?? ring;
  const hold = Math.floor(Math.max(durSec, a + 0.01) * SR);
  const length = Math.min(hold + Math.floor(r * SR) + 1, Math.floor(rg * 6 * SR) + 1); // silent past that
  return { gen: (i) => osc(i / SR, rg) * Math.exp(-(i / SR) / rg) * env(i, a, 0.1, 1, r, hold), length };
}

/** Additive mallet / bar: [frequency ratio, amplitude, decay relative to the ring time]. */
function partials(table: [number, number, number][], ring: number, release: number, tremolo = 0): Instrument {
  return (f0, h, durSec) => {
    const live = table.filter(([ratio]) => f0 * ratio < SR * 0.45);
    return struck(h, durSec, ring, release, (t, rg) => {
      let x = 0;
      for (const [ratio, amp, dec] of live) x += amp * Math.sin(TAU * f0 * ratio * t) * (dec === 1 ? 1 : Math.exp(-t / rg * (1 / dec - 1)));
      return tremolo ? x * (0.75 + 0.25 * Math.sin(TAU * tremolo * t)) : x;
    });
  };
}

/** Bank of band-limited saws; returns a function giving their normalised sum at frequency f. */
function saws(detune: number[]) {
  const ph = detune.map(() => Math.random());
  const norm = 0.6 / Math.sqrt(detune.length);
  return (f: number) => {
    let x = 0;
    for (let k = 0; k < detune.length; k++) {
      const dt = (f * detune[k]) / SR;
      ph[k] += dt; ph[k] -= Math.floor(ph[k]);
      x += 2 * ph[k] - 1 - blep(ph[k], dt);
    }
    return x * norm;
  };
}

const vibrato = (t: number, rate: number, depth: number, onset: number) =>
  1 + depth * Math.min(1, t / onset) * Math.sin(TAU * rate * t);

export const INSTRUMENTS: Record<string, Instrument> = {
  // ---- bass
  sub: (f0, h, durSec) => {
    let p = 0;
    return shaped(h, durSec, { a: 0.004, d: 0.6, s: 0.7, r: 0.08 }, (t) => {
      p += (f0 * (1 + 0.5 * Math.exp(-t * 40))) / SR;
      return Math.tanh(1.5 * Math.sin(TAU * p));
    });
  },
  moog: (f0, h, durSec) => {
    const osc = saws([0.996, 1.004]);
    const f = new SVF();
    const cut = h.cutoff ?? 500;
    let p = 0;
    return shaped(h, durSec, { a: 0.004, d: 0.25, s: 0.75, r: 0.07 }, (t) => {
      p += f0 / 2 / SR; p -= Math.floor(p);
      const x = osc(f0) + (p < 0.5 ? 0.3 : -0.3);
      return f.lp(x, cut * (1 + 3 * Math.exp(-t / 0.09)), h.resonance ?? 2.5).low * 0.8;
    });
  },
  wobble: (f0, h, durSec) => {
    const osc = saws([0.99, 1, 1.01]);
    const f = new SVF();
    const rate = 4 * (h.speed ?? 1), top = h.cutoff ?? 2200;
    return shaped(h, durSec, { a: 0.008, s: 0.9, r: 0.06 }, (t) => {
      const lfo = 0.5 - 0.5 * Math.cos(TAU * rate * t);
      return f.lp(osc(f0), 120 + (top - 120) * lfo * lfo, 4).low * 0.8 + 0.4 * Math.sin(TAU * f0 * t);
    });
  },

  // ---- keys and mallets
  piano: (f0, h, durSec) => partials(
    [[1, 0.55, 1], [1.003, 0.2, 1], [2, 0.28, 0.6], [3.01, 0.14, 0.4], [4.02, 0.08, 0.28], [5.04, 0.05, 0.2]],
    Math.min(2, 1.1 * Math.pow(262 / f0, 0.4)), 0.15,
  )(f0, h, durSec, 0),
  rhodes: (f0, h, durSec) => {
    const index = h.fmi ?? 1.6;
    return struck(h, durSec, 1.6, 0.14, (t) => {
      const w = TAU * f0 * t;
      const body = Math.sin(w + index * Math.exp(-t / 0.4) * Math.sin(w));
      const tine = f0 * 14 < SR * 0.45 ? 0.14 * Math.exp(-t / 0.03) * Math.sin(14 * w) : 0;
      return 0.8 * body + tine;
    });
  },
  marimba: partials([[1, 0.9, 1], [3.93, 0.3, 0.2], [9.2, 0.08, 0.08]], 0.35, 0.3),
  kalimba: partials([[1, 0.85, 1], [2, 0.07, 0.5], [5.4, 0.25, 0.1]], 0.6, 0.35),
  vibes: partials([[1, 0.75, 1], [4, 0.2, 0.3], [10, 0.04, 0.1]], 1.3, 0.3, 5.5),
  bell: partials([[1, 0.45, 1], [2.76, 0.3, 0.6], [5.4, 0.18, 0.35], [8.93, 0.1, 0.2]], 1.1, 0.6),

  // ---- sustained
  strings: (f0, h, durSec) => {
    const osc = saws([0.992, 0.998, 1.003, 1.009]);
    return shaped(h, durSec, { a: 0.22, s: 0.9, r: 0.45 }, (t) => osc(f0 * vibrato(t, 5.3, 0.004, 0.5)));
  },
  choir: (f0, h, durSec) => {
    const osc = saws([0.994, 1, 1.007]);
    const f1 = new SVF(), f2 = new SVF();
    return shaped(h, durSec, { a: 0.25, s: 0.9, r: 0.5 }, (t) => {
      const x = osc(f0 * vibrato(t, 4.8, 0.007, 0.4));
      // two formants of an open "aah" (band output peaks at q, so scale it back)
      return f1.lp(x, 750, 6).band * 0.4 + f2.lp(x, 1180, 8).band * 0.22 + (f0 < 400 ? 0.25 * Math.sin(TAU * f0 * t) : 0);
    });
  },
  flute: (f0, h, durSec) => {
    const breath = new SVF();
    let p = 0;
    return shaped(h, durSec, { a: 0.07, s: 0.85, r: 0.12 }, (t) => {
      p += (f0 * vibrato(t, 5.2, 0.008, 0.35)) / SR; p -= Math.floor(p);
      const air = breath.lp(rnd(), f0 * 2, 3).band * (0.04 + 0.08 * Math.exp(-t / 0.08));
      return 0.75 * Math.sin(TAU * p) + 0.14 * Math.sin(2 * TAU * p) + air;
    });
  },
  brass: (f0, h, durSec) => {
    const osc = saws([0.996, 1.004]);
    const f = new SVF();
    const top = h.cutoff ?? 2800;
    return shaped(h, durSec, { a: 0.045, d: 0.2, s: 0.75, r: 0.1 }, (t) => {
      const open = Math.min(1, t / 0.09) * (0.65 + 0.35 * Math.exp(-t / 0.3));
      return f.lp(osc(f0 * vibrato(t, 5, 0.004, 0.5)), 300 + top * open, 1.4).low * 1.2;
    });
  },

  // ---- plucks and leads
  guitar: (f0, h, durSec) => {
    // Karplus-Strong: a burst of noise circulating in a damped delay line one period long
    const period = Math.max(2, SR / f0 - 0.5); // the averaging filter adds half a sample
    const size = Math.ceil(period) + 2;
    const buf = new Float32Array(size);
    let smooth = 0;
    for (let k = 0; k < size; k++) buf[k] = smooth = 0.5 * smooth + 0.5 * rnd();
    const ring = h.decay ?? 0.9;
    const loss = Math.exp(-1 / (f0 * ring));
    let w = 0, prev = 0;
    const at = (k: number) => buf[((k % size) + size) % size];
    const r = h.release ?? 0.12;
    const hold = Math.floor(Math.max(durSec, 0.02) * SR);
    return {
      length: Math.min(hold + Math.floor(r * SR) + 1, Math.floor(ring * 6 * SR) + 1),
      gen: (i) => {
        const pos = w - period, j = Math.floor(pos), fr = pos - j;
        const y = at(j) * (1 - fr) + at(j + 1) * fr;
        buf[w] = loss * 0.5 * (y + prev);
        prev = y; w = (w + 1) % size;
        return y * 1.3 * env(i, h.attack ?? 0.001, 0.1, 1, r, hold);
      },
    };
  },
  hoover: (f0, h, durSec) => {
    const osc = saws([0.5, 0.985, 1, 1.017]);
    const f = new SVF();
    let p = 0;
    return shaped(h, durSec, { a: 0.02, s: 0.9, r: 0.12 }, (t) => {
      const freq = f0 * (1 - 0.16 * Math.exp(-t / 0.07)) * vibrato(t, 6, 0.012, 0.3); // scoop up into the note
      p += freq / SR; p -= Math.floor(p);
      const pwm = p < 0.5 + 0.35 * Math.sin(TAU * 1.7 * t) ? 0.22 : -0.22;
      return f.lp(osc(freq) + pwm, h.cutoff ?? 3500, 1.5).low;
    });
  },
};
