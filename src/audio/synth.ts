// The synth. Everything is synthesized (no sample packs needed); the list of sounds is in
// catalog.ts. Drums and the plain oscillator family live here, the rest in instruments.ts.

import { SR, type Voice } from './engine.ts';
import { SVF, env, blep, rnd } from './dsp.ts';
import { DRUMS } from './catalog.ts';
import { INSTRUMENTS, type Gen } from './instruments.ts';
import { FOCUS_INSTRUMENTS } from './focus-instruments.ts';

export { KNOWN_SOUNDS } from './catalog.ts';

export type Hap = Record<string, any>;

const NOTE: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

export function noteToMidi(n: unknown): number {
  if (typeof n === 'number') return n;
  if (typeof n !== 'string') return 48;
  const m = /^([a-gA-G])([#sbf]*)(-?\d+)?$/.exec(n.trim());
  if (!m) return Number(n) || 48;
  let v = NOTE[m[1].toLowerCase()];
  for (const acc of m[2]) v += acc === '#' || acc === 's' ? 1 : -1;
  const oct = m[3] !== undefined ? Number(m[3]) : 3;
  return v + (oct + 1) * 12;
}

const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

function hapFreq(h: Hap): number {
  if (typeof h.freq === 'number') return h.freq;
  if (h.note !== undefined) return mtof(noteToMidi(h.note));
  if (typeof h.n === 'number' && !DRUMS.has(h.s)) return mtof(h.n + 48);
  return mtof(36);
}

/** Build a voice from a Strudel hap value scheduled at `start` lasting `durSec` (note length). */
export function makeVoice(h: Hap, start: number, durSec: number): Voice | null {
  const s: string = String(h.s ?? (h.note !== undefined ? 'triangle' : 'bd')).split(':')[0];
  const gain = (h.gain ?? 1) * (h.velocity ?? 1) * 0.6;
  const pan = h.pan ?? 0.5;
  const gL = Math.cos(pan * Math.PI / 2) * gain * 1.414;
  const gR = Math.sin(pan * Math.PI / 2) * gain * 1.414;
  const crush = h.crush as number | undefined;
  const shape = h.shape as number | undefined;
  const hcut = h.hcutoff as number | undefined;
  const speed = h.speed ?? 1;

  let gen: (i: number) => number; // returns sample at local frame i, NaN to end
  let length: number; // frames

  if (DRUMS.has(s)) {
    ({ gen, length } = drum(s, h, speed));
  } else if (Object.hasOwn(FOCUS_INSTRUMENTS, s)) {
    const made: Gen = FOCUS_INSTRUMENTS[s](hapFreq(h), h, durSec, start);
    if (made.right) return stereoVoice(made.gen, made.right, made.length, start, gain);
    ({ gen, length } = made);
  } else {
    ({ gen, length } = Object.hasOwn(INSTRUMENTS, s) ? INSTRUMENTS[s](hapFreq(h), h, durSec, start) : tonal(s, h, durSec));
  }

  const filt = new SVF();
  const hfilt = new SVF();
  const cutoff = (h.cutoff as number | undefined) ?? ({ pad: 2200, supersaw: 6000, strings: 3200 } as Record<string, number>)[s];
  const reso = h.resonance ?? 1;
  let i = 0;
  let held = 0;
  return {
    start,
    render(L, R, off, n) {
      for (let k = 0; k < n; k++, i++) {
        if (i >= length) return false;
        let x = gen(i);
        if (cutoff !== undefined) x = filt.lp(x, cutoff, reso).low;
        if (hcut !== undefined) x = hfilt.lp(x, hcut, 0.7).high;
        if (shape) x = Math.tanh(x * (1 + shape * 10)) / Math.tanh(1 + shape * 10);
        if (crush) {
          const steps = Math.pow(2, crush - 1);
          x = Math.round(x * steps) / steps;
        }
        if (h.coarse && i % h.coarse !== 0) x = held; else held = x;
        L[off + k] += x * gL;
        R[off + k] += x * gR;
      }
      return i < length;
    },
  };
}

/** Each ear gets its own signal, untouched: a binaural beat dies if the two sides mix. */
function stereoVoice(left: (i: number) => number, right: (i: number) => number, length: number, start: number, gain: number): Voice {
  let i = 0;
  return {
    start,
    render(L, R, off, n) {
      for (let k = 0; k < n; k++, i++) {
        if (i >= length) return false;
        L[off + k] += left(i) * gain;
        R[off + k] += right(i) * gain;
      }
      return i < length;
    },
  };
}

function tonal(s: string, h: Hap, durSec: number) {
  const f0 = hapFreq(h);
  const a = h.attack ?? (s === 'pad' ? 0.3 : 0.003);
  const d = h.decay ?? (s === 'pluck' ? 0.15 : s === 'fm' ? 0.6 : 0.1);
  const sus = h.sustain ?? (s === 'pluck' || s === 'stab' ? 0 : s === 'acid' ? 0.4 : s === 'fm' ? 0.15 : 0.8);
  const r = h.release ?? (s === 'pad' ? 0.6 : 0.05);
  const hold = Math.floor(Math.max(durSec, a + 0.01) * SR);
  const length = hold + Math.floor(r * SR) + 1;
  const det = s === 'supersaw' || s === 'pad' ? [0.993, 0.997, 1, 1.004, 1.008] : s === 'reese' ? [0.991, 1.009] : [1];
  const ph = det.map(() => Math.random());
  let mph = 0; // fm modulator phase
  const fmIndex = h.fmi ?? 3;
  const fmRatio = h.fmh ?? 3.5;
  const reeseF = new SVF();
  const acidF = new SVF();
  const acidCut = h.cutoff ?? 800;
  const acidRes = h.resonance ?? 8;
  const gen = (i: number) => {
    const e = env(i, a, d, sus, r, hold);
    let x = 0;
    for (let k = 0; k < det.length; k++) {
      ph[k] += (f0 * det[k]) / SR; ph[k] -= Math.floor(ph[k]);
      const p = ph[k];
      switch (s) {
        case 'sine': x += Math.sin(2 * Math.PI * p); break;
        case 'square': {
          const dt = (f0 * det[k]) / SR;
          x += 0.6 * ((p < 0.5 ? 1 : -1) + blep(p, dt) - blep((p + 0.5) % 1, dt));
          break;
        }
        case 'triangle': case 'tri': x += 4 * Math.abs(p - 0.5) - 1; break;
        case 'noise': x += rnd() * 0.5; break;
        case 'bass': x += Math.sin(2 * Math.PI * p) + 0.3 * Math.sin(4 * Math.PI * p); break;
        case 'fm': {
          // 2-op FM bell: modulator index decays faster than the note
          mph += (f0 * fmRatio) / SR; mph -= Math.floor(mph);
          const idx = fmIndex * Math.exp(-(i / SR) / 0.25);
          x += Math.sin(2 * Math.PI * p + idx * Math.sin(2 * Math.PI * mph));
          break;
        }
        case 'organ': // drawbars 8' 4' 2 2/3' 2'
          x += 0.6 * (Math.sin(2 * Math.PI * p) + 0.5 * Math.sin(4 * Math.PI * p) + 0.3 * Math.sin(6 * Math.PI * p) + 0.25 * Math.sin(8 * Math.PI * p));
          break;
        case 'chip': { // 25% pulse, NES-ish
          const dt = (f0 * det[k]) / SR;
          x += 0.5 * ((p < 0.25 ? 1 : -1) + blep(p, dt) - blep((p + 0.75) % 1, dt));
          break;
        }
        default: x += (2 * p - 1 - blep(p, (f0 * det[k]) / SR)) * 0.6; // saw family: sawtooth, saw, acid, pluck, stab, pad, supersaw
      }
    }
    x /= Math.sqrt(det.length);
    if (s === 'reese') x = reeseF.lp(x, h.cutoff ?? 900, 1.2).low * 1.3; // dark, phasey detuned saws
    if (s === 'acid') {
      // 303-ish: envelope-swept resonant lowpass
      const fe = Math.exp(-(i / SR) / (h.decay ?? 0.18));
      x = acidF.lp(x, acidCut * (0.3 + 2.5 * fe), acidRes).low * 0.8;
    }
    return x * e;
  };
  return { gen, length };
}

function drum(s: string, h: Hap, speed: number) {
  const variant = Number(String(h.s).split(':')[1] ?? h.n ?? 0) || 0;
  const dec = h.decay;
  const svf = new SVF();
  let ph = 0;
  let length = SR;
  let gen: (i: number) => number;
  switch (s) {
    case 'bd': {
      const f1 = (48 + variant * 6) * speed, f2 = 160 * speed;
      const d = dec ?? 0.45;
      length = Math.floor(d * 1.5 * SR);
      gen = (i) => {
        const t = i / SR;
        const f = f1 + (f2 - f1) * Math.exp(-t * 35);
        ph += f / SR;
        const click = i < 60 ? rnd() * 0.3 : 0;
        return Math.tanh(1.6 * Math.sin(2 * Math.PI * ph)) * Math.exp(-t / (d * 0.45)) + click;
      };
      break;
    }
    case 'sd': {
      const d = dec ?? 0.18; length = Math.floor(d * 2.5 * SR);
      gen = (i) => {
        const t = i / SR; ph += (190 * speed) / SR;
        const n = svf.lp(rnd(), 5000, 0.8).high;
        return 0.5 * Math.sin(2 * Math.PI * ph) * Math.exp(-t / 0.05) + 0.8 * n * Math.exp(-t / d);
      };
      break;
    }
    case 'hh': case 'oh': case 'cr': {
      const d = dec ?? (s === 'hh' ? 0.04 : s === 'oh' ? 0.25 : 0.9);
      length = Math.floor(d * 4 * SR);
      gen = (i) => svf.lp(rnd(), 7000 * speed, 1.2).high * 0.6 * Math.exp(-(i / SR) / d);
      break;
    }
    case 'cp': {
      const d = dec ?? 0.15; length = Math.floor(0.4 * SR);
      gen = (i) => {
        const t = i / SR;
        const bursts = t < 0.03 ? Math.exp(-((t % 0.01) / 0.003)) : Math.exp(-(t - 0.03) / d);
        return svf.lp(rnd(), 1500 * speed, 3).low * 1.5 * bursts + 0 * t;
      };
      break;
    }
    case 'rim': case 'cb': case 'perc': {
      const f = (s === 'rim' ? 1700 : s === 'cb' ? 560 : 900 + variant * 150) * speed;
      length = Math.floor(0.12 * SR);
      gen = (i) => { ph += f / SR; return (ph % 1 < 0.5 ? 0.5 : -0.5) * Math.exp(-(i / SR) / 0.025); };
      break;
    }
    case 'boom': { // 808: soft attack click, long sine tail
      const f1 = (44 + variant * 5) * speed, d = dec ?? 0.55;
      length = Math.floor(d * 3 * SR);
      gen = (i) => {
        const t = i / SR;
        ph += (f1 * (1 + 1.8 * Math.exp(-t * 22))) / SR;
        return Math.tanh(1.3 * Math.sin(2 * Math.PI * ph)) * Math.min(1, t / 0.003) * Math.exp(-t / d);
      };
      break;
    }
    case 'sh': { // shaker: the grains swell in, then stop
      const d = dec ?? 0.05; length = Math.floor((0.02 + d * 5) * SR);
      gen = (i) => {
        const t = i / SR;
        return svf.lp(rnd(), 5500 * speed, 0.9).high * 0.45 * (t < 0.02 ? t / 0.02 : Math.exp(-(t - 0.02) / d));
      };
      break;
    }
    case 'rd': case 'tb': { // metal: inharmonic squares (ride), or noise plus jingles (tambourine)
      const ride = s === 'rd';
      const d = dec ?? (ride ? 0.45 : 0.1); length = Math.floor(d * 4 * SR);
      const freqs = (ride ? [642, 966, 1338, 1737, 2174, 2627] : [4300, 5870, 7410]).map((f) => f * speed);
      gen = (i) => {
        const t = i / SR;
        let m = 0;
        for (const f of freqs) m += (f * t) % 1 < 0.5 ? 1 : -1;
        m /= freqs.length;
        const x = ride ? m : 0.6 * m + 0.5 * rnd();
        const shimmer = ride ? 1 : 0.75 + 0.25 * Math.cos(2 * Math.PI * 38 * t);
        const ping = ride ? 0.12 * Math.sin(2 * Math.PI * 3200 * speed * t) * Math.exp(-t / 0.08) : 0;
        return (svf.lp(x, 6000, 0.9).high * (ride ? 1.1 : 0.7) * shimmer + ping) * Math.exp(-t / d);
      };
      break;
    }
    case 'snap': {
      const d = dec ?? 0.035; length = Math.floor(d * 6 * SR);
      gen = (i) => {
        const t = i / SR;
        return svf.lp(rnd(), 2300 * speed, 4).band * 0.55 * Math.exp(-t / (t < 0.004 ? 0.002 : d));
      };
      break;
    }
    case 'clave': {
      const f = (2450 + variant * 220) * speed, d = dec ?? 0.028; length = Math.floor(d * 6 * SR);
      gen = (i) => { const t = i / SR; return 0.65 * Math.sin(2 * Math.PI * f * t) * Math.exp(-t / d); };
      break;
    }
    case 'conga': {
      const f = (175 + variant * 45) * speed, d = dec ?? 0.12; length = Math.floor(d * 5 * SR);
      gen = (i) => {
        const t = i / SR;
        ph += (f * (1 + 0.35 * Math.exp(-t * 60))) / SR;
        const slap = t < 0.008 ? rnd() * 0.35 * (1 - t / 0.008) : 0;
        return 0.8 * Math.sin(2 * Math.PI * ph) * Math.min(1, t / 0.001) * Math.exp(-t / d) + slap;
      };
      break;
    }
    default: { // toms
      const base = { lt: 90, mt: 130, ht: 180 }[s] ?? 120;
      length = Math.floor(0.5 * SR);
      gen = (i) => {
        const t = i / SR; ph += (base * speed * (1 + Math.exp(-t * 20))) / SR;
        return Math.sin(2 * Math.PI * ph) * Math.exp(-t / 0.15);
      };
    }
  }
  return { gen, length };
}

/** Plays a mono Float32Array (any sample rate) as a voice, with lo-fi treatment. */
export function makeSampleVoice(
  data: Float32Array, srcRate: number, start: number,
  opts: { gain?: number; pan?: number; lofi?: number; bus?: 'music' | 'vocal'; rate?: number } = {},
): Voice & { length: number } {
  const step = (srcRate / SR) * (opts.rate ?? 1);
  const length = Math.floor(data.length / step);
  const g = opts.gain ?? 1;
  const pan = opts.pan ?? 0.5;
  const gL = Math.cos(pan * Math.PI / 2) * g * 1.414, gR = Math.sin(pan * Math.PI / 2) * g * 1.414;
  const lofi = opts.lofi ?? 0.3;
  const steps = Math.pow(2, 14 - lofi * 4);
  const hold = Math.max(1, Math.round(1 + lofi * 4)); // sample-rate reduction: 48k / hold
  const hp = new SVF(); const lp = new SVF();
  let i = 0, held = 0;
  return {
    start, length, bus: opts.bus ?? 'vocal',
    render(L, R, off, n) {
      for (let k = 0; k < n; k++, i++) {
        if (i >= length) return false;
        const p = i * step, j = Math.floor(p), fr = p - j;
        let x = (data[j] ?? 0) * (1 - fr) + (data[j + 1] ?? 0) * fr;
        // telephone-ish band + light crush + saturation = lo-fi
        x = hp.lp(x, 180, 0.7).high;
        x = lp.lp(x, 7000 - lofi * 3500, 0.9).low;
        x = Math.tanh(x * (1 + lofi * 2));
        if (i % hold === 0) held = Math.round(x * steps) / steps;
        x = held;
        L[off + k] += x * gL; R[off + k] += x * gR;
      }
      return i < length;
    },
  };
}
