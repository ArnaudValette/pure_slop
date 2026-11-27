// Small DSP building blocks shared by the instruments.
import { SR } from './engine.ts';

// cheap deterministic-ish noise
let seed = 1234567;
export const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff) - 1;

/** Simple TPT state-variable filter (lowpass / bandpass / highpass). */
export class SVF {
  ic1 = 0; ic2 = 0;
  lp(x: number, fc: number, q: number) {
    const g = Math.tan(Math.PI * Math.min(fc, SR * 0.45) / SR);
    const k = 1 / Math.max(q, 0.5);
    const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
    const v3 = x - this.ic2;
    const v1 = a1 * this.ic1 + a2 * v3;
    const v2 = this.ic2 + a2 * this.ic1 + a3 * v3;
    this.ic1 = 2 * v1 - this.ic1; this.ic2 = 2 * v2 - this.ic2;
    return { low: v2, band: v1, high: x - k * v1 - v2 };
  }
}

/** ADSR value at local frame i, releasing after `holdFrames`. */
export function env(i: number, a: number, d: number, s: number, r: number, holdFrames: number) {
  const t = i / SR;
  let v: number;
  if (t < a) v = t / a;
  else if (t < a + d) v = 1 - (1 - s) * ((t - a) / d);
  else v = s;
  const held = holdFrames / SR;
  if (t > held) v *= Math.max(0, 1 - (t - held) / r);
  return v;
}

/** PolyBLEP residual: removes most aliasing from saw/square discontinuities. */
export function blep(p: number, dt: number) {
  if (p < dt) { const t = p / dt; return t + t - t * t - 1; }
  if (p > 1 - dt) { const t = (p - 1) / dt; return t * t + t + t + 1; }
  return 0;
}
