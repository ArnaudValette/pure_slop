// The focus instruments: steady beds meant to stay out of the way. Two of them are stereo.
//
// A loop re-triggers every bar, and a bed must not pulse on the bar line. So each note fades in
// while the previous one fades out, over the same time, and the tones take their phase from the
// engine's clock: two notes of the same pitch add up to one unbroken sound.

import { SR } from './engine.ts';
import type { Gen, Instrument } from './instruments.ts';

const TAU = 2 * Math.PI;
/** Seconds of crossfade between a note and the next. */
const FADE = 0.4;

/** Linear fades for tones (they are in phase), equal power for noise (it isn't). */
function bed(h: Record<string, any>, durSec: number, equalPower = false) {
  const a = h.attack ?? FADE, r = h.release ?? a;
  const hold = Math.max(durSec, a);
  return {
    length: Math.ceil((hold + r) * SR),
    level: (i: number) => {
      const t = i / SR;
      const x = Math.max(0, Math.min(1, t / a, t > hold ? 1 - (t - hold) / r : 1));
      return equalPower ? Math.sqrt(x) : x;
    },
  };
}

/** One independent noise source per ear. Math.random: a bed plays long enough to expose a short period. */
function noise(color: () => (white: number) => number): Instrument {
  return (_f0, h, durSec) => {
    const { length, level } = bed(h, durSec, true);
    const left = color(), right = color();
    const side = (f: (white: number) => number) => (i: number) => f(Math.random() * 2 - 1) * level(i);
    return { length, gen: side(left), right: side(right) };
  };
}

const brown = noise(() => {
  let y = 0;
  return (w) => { y = (y + 0.02 * w) / 1.02; return y * 3.5; };
});

/** Paul Kellet's economy filter: white tilted by about -3 dB per octave. */
const pink = noise(() => {
  let a = 0, b = 0, c = 0;
  return (w) => {
    a = 0.99765 * a + w * 0.099046;
    b = 0.963 * b + w * 0.2965164;
    c = 0.57 * c + w * 1.0526913;
    return (a + b + c + w * 0.1848) * 0.2;
  };
});

/** Left ear gets the carrier minus half the beat rate, right ear plus half: the beat only exists in the head. */
const binaural: Instrument = (f0, h, durSec, start): Gen => {
  const beat = Math.max(0.5, Math.min(40, Number(h.hz ?? 10)));
  const { length, level } = bed(h, durSec);
  const ear = (f: number) => (i: number) => Math.sin(TAU * ((f * ((start + i) / SR)) % 1)) * level(i);
  return { length, gen: ear(f0 - beat / 2), right: ear(f0 + beat / 2) };
};

/** A chanting voice: harmonics shaped by two vowel resonances that drift between "mm" and "oh". */
const om: Instrument = (f0, h, durSec, start) => {
  const { length, level } = bed(h, durSec);
  const count = Math.max(1, Math.min(32, Math.floor(1800 / f0)));
  const amp = new Float64Array(count);
  const peak = (f: number, at: number, width: number) => 1 / (1 + ((f - at) / width) ** 2);
  const shape = (T: number) => {
    const open = 0.5 - 0.5 * Math.cos((TAU * T) / 14);
    let power = 0;
    for (let k = 0; k < count; k++) {
      const f = f0 * (k + 1);
      amp[k] = (peak(f, 260 + 240 * open, 90) + (0.1 + 0.45 * open) * peak(f, 780 + 80 * open, 120) + 0.25 / (k + 1)) / Math.sqrt(k + 1);
      power += amp[k] * amp[k];
    }
    const norm = 0.5 / Math.sqrt(power);
    for (let k = 0; k < count; k++) amp[k] *= norm;
  };
  /** sum of the harmonics, by the recurrence sin(kθ) = 2cosθ·sin((k-1)θ) − sin((k-2)θ) */
  const voice = (phase: number) => {
    const c = 2 * Math.cos(phase);
    let before = 0, now = Math.sin(phase), x = 0;
    for (let k = 0; k < count; k++) {
      x += amp[k] * now;
      const next = c * now - before;
      before = now; now = next;
    }
    return x;
  };
  return {
    length,
    gen: (i) => {
      const T = (start + i) / SR;
      if (i % 256 === 0) shape(T);
      const wobble = 0.35 * Math.sin(TAU * 4.2 * T);
      // two throats a fraction of a hertz apart: a slow, warm beating
      return 0.7 * (voice(TAU * ((f0 * T) % 1) + wobble) + voice(TAU * (((f0 + 0.35) * T) % 1))) * level(i);
    },
  };
};

export const FOCUS_INSTRUMENTS: Record<string, Instrument> = { binaural, brown, pink, om };
