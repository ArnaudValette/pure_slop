// The MC: turns lines of lyrics into vocals locked to the bar grid.
// Each line is synthesized ahead of time (pipelined), then dropped on a bar line.
// A line that is longer than a bar gets sped up a little, or spans two bars.

import { Worker } from 'node:worker_threads';
import { SR, type Voice } from '../audio/engine.ts';
import { PLAIN_VOICE, type VoiceTweak } from '../settings.ts';
import { makeSampleVoice } from '../audio/synth.ts';
import type { Deck } from '../music/deck.ts';
import { parseMelody, harmonize, words } from './sing.ts';
import type { SungWord } from './tts-worker.ts';

export interface Line {
  text: string;
  voice?: string;
  /** 'rap' (default): one voice, tight. 'hook': doubled voices, wider — for questions and refrains.
   *  'croon': soft female voice, clean (barely any lo-fi), for lullabies. */
  style?: 'rap' | 'hook' | 'whisper' | 'croon';
  /** croon only: add a second, quieter female voice (chorus lines). */
  harmony?: boolean;
  /** Sing it on pitch: one token per word, "note[,note][:beats]", e.g. "e4 g4 a4,g4:2 c5:3".
   *  "-" leaves a word spoken. Without a melody the line is spoken/rapped. */
  melody?: string;
  /** key of the melody ("C major", "A minor"): harmony lines move in diatonic thirds */
  key?: string;
}

export type MCEvent =
  | { type: 'line'; text: string; index: number; total: number; bars: number }
  | { type: 'done' };

/** Where the voice is in a lesson sentence that has started to sound. */
export interface Timing {
  /** the second where each written word starts; empty: unknown */
  words: number[];
  /** seconds the whole sentence lasts */
  length: number;
  /** seconds into the sentence, by the clock of the sound itself */
  heard(): number;
}

/** `words`: when asked for, the second where each word starts. */
type Clip = { audio: Float32Array; rate: number; harmony?: Float32Array; words?: number[] };
/** Sound kept before the word we start from, and the fade that hides the cut, seconds. */
const LEAD_SEC = 0.03, FADE_SEC = 0.01;
const semitones = (n: number) => Math.pow(2, n / 12);

/** Speaking speed of lessons: a bit under normal. */
export const LESSON_SPEED = 0.92;
/** Silence after each sentence of a lesson, seconds. */
export const BREATH_SEC = 1;
/** Lesson sentences kept after synthesis, so hearing one again is instant. */
const RECITED = 80;

export class MC {
  private worker: Worker;
  private nextId = 1;
  private waiting = new Map<number, { res: (c: Clip) => void; rej: (e: Error) => void }>();
  ready: Promise<string[]>;
  defaultVoice = 'am_michael';
  hookVoice = 'af_heart';
  croonVoice = 'af_heart';
  harmonyVoice = 'af_bella';
  /** The one voice of the focus mood: every line is spoken by it, slow and low. */
  focusVoice = 'am_onyx';
  /** Every voice the model offers, known once it has loaded. */
  voices: string[] = [];
  /** May a line ask for this voice by name? (the settings page's voice pool) */
  allows: (voice: string) => boolean = () => true;
  /** How the human bent a voice: volume, speed, pitch, lo-fi. */
  tweakOf: (voice: string) => VoiceTweak = () => PLAIN_VOICE;
  listeners: ((e: MCEvent) => void)[] = [];
  /** Cuts the current performance (user hit stop / skip). */
  private abortGen = 0;

  private deck: Deck;
  constructor(deck: Deck) {
    this.deck = deck;
    // Capture the worker's stdout/stderr (model loading chatter) instead of letting it scribble over the TUI.
    // The build rewrites .ts imports to .js, but not paths inside URLs: follow our own extension.
    const entry = import.meta.url.endsWith('.ts') ? './tts-worker.ts' : './tts-worker.js';
    this.worker = new Worker(new URL(entry, import.meta.url), { stdout: true, stderr: true });
    this.worker.stdout.resume();
    this.worker.stderr.resume();
    this.ready = new Promise((res, rej) => {
      this.worker.once('error', rej);
      this.worker.on('message', (m) => {
        if (m.type === 'ready') res((this.voices = m.voices));
        else if (m.type === 'audio') this.waiting.get(m.id)?.res({ audio: m.audio, rate: m.rate, harmony: m.harmony, words: m.words });
        else if (m.type === 'error') this.waiting.get(m.id)?.rej(new Error(m.error));
        if (m.id) this.waiting.delete(m.id);
      });
    });
  }

  emit(e: MCEvent) { for (const l of this.listeners) l(e); }

  synth(text: string, voice: string, speed: number, timed = false): Promise<Clip> {
    const id = this.nextId++;
    return new Promise((res, rej) => {
      this.waiting.set(id, { res, rej });
      this.worker.postMessage({ id, text, voice, speed, timed });
    });
  }

  /** Cut everything on the mic. Aborted runs wind down on their own; whatever comes next doesn't wait for them. */
  /** Sing a line: per-word notes and beat positions → one rendered buffer (+ optional harmony). */
  singLine(line: Line, voice: string, beatSec: number): { clip: Promise<Clip>; bars: number } {
    const ws = words(line.text);
    const mel = parseMelody(line.melody ?? '');
    const sung: SungWord[] = [];
    let beat = 0;
    let last = mel.find((m) => m.notes.length)?.notes ?? [64];
    for (let i = 0; i < ws.length; i++) {
      const m = mel[i] ?? { notes: last, beats: 1 };
      if (m.notes.length) last = m.notes;
      const dur = m.beats * beatSec * 0.94;
      sung.push({ text: ws[i], notes: m.notes, at: beat * beatSec, dur,
        harmony: line.harmony && m.notes.length ? harmonize(m.notes, line.key) : undefined });
      beat += m.beats;
    }
    const bars = Math.max(1, Math.ceil(beat / 4 - 1e-6));
    const id = this.nextId++;
    const clip = new Promise<Clip>((res, rej) => {
      this.waiting.set(id, { res, rej });
      this.worker.postMessage({ id, kind: 'sing', words: sung, voice, speed: this.tweakOf(voice).speed, length: bars * 4 * beatSec + 0.5 });
    });
    return { clip, bars };
  }

  stop() { this.abortGen++; this.deck.engine.cut('vocal'); this.queue = Promise.resolve(); }

  private audition?: Voice;
  private auditions = 0;
  /** Hear a voice as it is set now: right away, outside the performance queue (one at a time). */
  async preview(voice: string, text = 'Check, one two, this is how I sound.'): Promise<void> {
    const mine = ++this.auditions;
    await this.ready;
    const t = this.tweakOf(voice);
    const clip = await this.synth(text, voice, (1.1 * t.speed) / semitones(t.pitch));
    if (mine !== this.auditions) return; // another one was asked for meanwhile
    const engine = this.deck.engine;
    engine.voices = engine.voices.filter((v) => v !== this.audition);
    this.audition = makeSampleVoice(clip.audio, clip.rate, engine.frame, { rate: semitones(t.pitch), lofi: Math.min(1, 0.3 * t.grit), gain: t.level });
    engine.add(this.audition);
  }

  private queue: Promise<void> = Promise.resolve();
  /** performances queued or sounding */
  private pending = 0;
  /** the only thing on the mic is filler (hype man): any real performance cuts it */
  private fillerOnly = false;
  /** when the mic last went quiet (ms epoch) */
  quietSince = Date.now();
  get idle() { return this.pending === 0; }

  /** Perform lines on the beat, after anything already queued. Resolves once the last line has finished sounding.
   *  `filler`: background ad-libs; dropped the moment a real performance arrives.
   *  `lesson`: no beat to keep: one clear voice at an easy pace, with a breath after each sentence.
   *  `next` (lessons): what will probably be said after this, synthesized early so it starts at once.
   *  `from` (lessons): the word of the first line to start at.
   *  `started`: a line begins to sound; lessons also say where the voice is in it. */
  perform(lines: Line[], opts: { speed?: number; filler?: boolean; lesson?: boolean; next?: Line[]; from?: number; started?: (index: number, timing?: Timing) => void } = {}): Promise<void> {
    if (!opts.filler && this.fillerOnly && this.pending) this.stop();
    this.fillerOnly = !!opts.filler && (this.pending === 0 || this.fillerOnly);
    const gen = this.abortGen;
    this.pending++;
    const now = () => (opts.lesson ? this.reciteNow(lines, opts, gen) : this.performNow(lines, opts, gen));
    const run = this.queue.then(() => (gen === this.abortGen ? now() : undefined));
    const settle = () => { if (--this.pending === 0) { this.fillerOnly = false; this.quietSince = Date.now(); } };
    run.then(settle, settle);
    this.queue = run.catch(() => {});
    return run;
  }

  private recited = new Map<string, Promise<Clip>>();

  private recall(text: string, voice: string, speed: number): Promise<Clip> {
    const key = `${voice}|${speed}|${text}`;
    let clip = this.recited.get(key);
    if (!clip) {
      clip = this.synth(text, voice, speed, true);
      clip.catch(() => this.recited.delete(key));
      this.recited.set(key, clip);
      if (this.recited.size > RECITED) this.recited.delete(this.recited.keys().next().value!);
    }
    return clip;
  }

  /** A lesson: sentences are never squeezed, bent onto the bar grid or dirtied. */
  private async reciteNow(lines: Line[], opts: { next?: Line[]; from?: number; started?: (index: number, timing?: Timing) => void }, gen: number): Promise<void> {
    await this.ready;
    const engine = this.deck.engine;
    const request = (l: Line) => {
      // in focus the one deep voice speaks, at its natural pitch: lowering it blurs the words
      const voice = this.deck.mood === 'focus' ? this.focusVoice : l.voice && this.allows(l.voice) ? l.voice : this.defaultVoice;
      const tweak = this.tweakOf(voice);
      const pitch = semitones(tweak.pitch);
      return { clip: this.recall(l.text, voice, (LESSON_SPEED * tweak.speed) / pitch), pitch, level: tweak.level };
    };

    let free = 0; // frame from which the next sentence may start
    let end = 0; // frame where the last one stops
    for (let i = 0; i < lines.length; i++) {
      if (gen !== this.abortGen) return;
      const now = request(lines[i]);
      // one sentence ahead, no more: whoever jumps elsewhere doesn't wait behind a whole step
      if (i + 1 < lines.length) request(lines[i + 1]);
      const clip = await now.clip;
      if (gen !== this.abortGen) return;
      const start = Math.max(engine.frame + Math.round(0.1 * SR), free);
      // starting in the middle: cut the sound just before the word, and fade in over the cut
      const word = i === 0 ? clip.words?.[opts.from ?? 0] : undefined;
      const cut = word !== undefined && opts.from ? Math.max(0, Math.round((word - LEAD_SEC) * clip.rate)) : 0;
      let audio = clip.audio;
      if (cut) {
        audio = clip.audio.slice(cut);
        const fade = Math.min(audio.length, Math.round(FADE_SEC * clip.rate));
        for (let k = 0; k < fade; k++) audio[k] *= k / fade;
      }
      const voice = makeSampleVoice(audio, clip.rate, start, { rate: now.pitch, lofi: 0, gain: 0.9 * now.level });
      engine.add(voice);
      end = start + voice.length;
      free = end + Math.round(BREATH_SEC * SR);
      // times as heard: a voice played higher is also played faster
      const skipped = cut / clip.rate / now.pitch;
      const timing: Timing = {
        words: (clip.words ?? []).map((w) => w / now.pitch),
        length: clip.audio.length / clip.rate / now.pitch,
        heard: () => skipped + Math.max(0, engine.frame - start) / SR,
      };
      setTimeout(() => {
        if (gen !== this.abortGen) return;
        opts.started?.(i, timing);
        this.emit({ type: 'line', text: lines[i].text, index: i, total: lines.length, bars: 1 });
      }, Math.max(0, ((start - engine.frame) / SR) * 1000));
    }
    // all of this is synthesized: get ahead on what comes after, while it plays
    void (async () => {
      for (const line of opts.next ?? []) {
        if (gen !== this.abortGen) return;
        await request(line).clip.catch(() => {});
      }
    })();
    await new Promise((r) => setTimeout(r, Math.max(0, ((end - engine.frame) / SR) * 1000)));
    if (gen === this.abortGen) this.emit({ type: 'done' });
  }

  private async performNow(lines: Line[], opts: { speed?: number; started?: (index: number) => void }, gen: number): Promise<void> {
    await this.ready;
    const calm = this.deck.mood === 'focus';
    const speed = calm ? 0.9 : opts.speed ?? 1.1;
    const bar = this.deck.barSeconds();

    // kick off synthesis for every line right away (worker processes them in order)
    const clips = lines.map((l) => {
      if (calm) {
        const t = this.tweakOf(this.focusVoice);
        const tweak = { ...t, pitch: t.pitch - 3 };
        const main = this.synth(l.text, this.focusVoice, (speed * tweak.speed) / semitones(tweak.pitch));
        return { main, dbl: undefined, style: 'calm' as const, sungBars: 0, tweak, dblTweak: tweak };
      }
      const style = l.style ?? 'rap';
      const cast = style === 'hook' ? this.hookVoice : style === 'croon' ? this.croonVoice : this.defaultVoice;
      const v = l.voice && this.allows(l.voice) ? l.voice : cast;
      const tweak = this.tweakOf(v);
      if (l.melody?.trim()) {
        const s = this.singLine(l, v, bar / 4);
        return { main: s.clip, dbl: undefined, style, sungBars: s.bars, tweak, dblTweak: tweak };
      }
      // a pitched voice is spoken slower by as much as it will be played faster: same length
      const spoken = (voice: string) => {
        const t = this.tweakOf(voice);
        return this.synth(l.text, voice, (speed * t.speed) / semitones(t.pitch));
      };
      const second = style === 'hook' ? (v === this.hookVoice ? this.defaultVoice : this.hookVoice)
        : style === 'croon' && l.harmony ? (v === this.harmonyVoice ? this.croonVoice : this.harmonyVoice)
        : undefined;
      return { main: spoken(v), dbl: second ? spoken(second) : undefined, style, sungBars: 0, tweak, dblTweak: this.tweakOf(second ?? v) };
    });

    let cursor = 0; // frame where the previous line ends
    for (let i = 0; i < lines.length; i++) {
      const { main, dbl, style, sungBars, tweak, dblTweak } = clips[i];
      const clip = await main;
      if (gen !== this.abortGen) return;
      const pitch = sungBars ? 1 : semitones(tweak.pitch);
      // fit to bars: speed up to 25% to squeeze into fewer bars (sung lines are already on the grid)
      let dur = clip.audio.length / clip.rate / pitch;
      let bars = sungBars || Math.max(1, Math.ceil(dur / bar - 0.05));
      let rate = 1;
      const tight = Math.ceil(dur / 1.25 / bar - 0.05);
      if (!sungBars && tight < bars) { bars = Math.max(1, tight); rate = Math.min(1.25, dur / (bars * bar * 0.97)); }
      if (rate < 1) rate = 1;

      // land on the next bar line after both "now" and the previous line
      let start = this.deck.nextBarFrame();
      while (start < cursor) start += Math.round(bar * SR);
      const croon = style === 'croon';
      const lofi = style === 'whisper' ? 0.6 : croon || style === 'calm' ? 0.08 : 0.3;
      const gain = style === 'whisper' ? 0.6 : croon ? 0.9 : style === 'calm' ? 0.85 : 1;
      const pan = style === 'hook' || (croon && dbl) || clip.harmony ? 0.38 : 0.5;
      const grit = (x: number, t: VoiceTweak) => Math.min(1, x * t.grit);
      const v = makeSampleVoice(clip.audio, clip.rate, start, { rate: rate * pitch, lofi: grit(lofi, tweak), gain: gain * tweak.level, pan });
      this.deck.engine.add(v);
      if (clip.harmony) {
        this.deck.engine.add(makeSampleVoice(clip.harmony, clip.rate, start + 240, { lofi: grit(lofi + 0.05, tweak), gain: gain * 0.55 * tweak.level, pan: 0.66 }));
      }
      if (dbl) {
        const c2 = await dbl;
        const second = { rate: rate * semitones(dblTweak.pitch), lofi: grit(croon ? 0.12 : 0.5, dblTweak), gain: (croon ? 0.5 : 0.7) * dblTweak.level, pan: croon ? 0.64 : 0.68 };
        this.deck.engine.add(makeSampleVoice(c2.audio, c2.rate, start + (croon ? 480 : 240), second));
      }
      cursor = start + Math.round(bars * bar * SR);
      // announce the line when it actually starts sounding
      const delayMs = Math.max(0, ((start - this.deck.engine.frame) / SR) * 1000);
      setTimeout(() => {
        if (gen !== this.abortGen) return;
        opts.started?.(i);
        this.emit({ type: 'line', text: lines[i].text, index: i, total: lines.length, bars });
      }, delayMs);
    }
    const endMs = Math.max(0, ((cursor - this.deck.engine.frame) / SR) * 1000);
    await new Promise((r) => setTimeout(r, endMs));
    if (gen === this.abortGen) this.emit({ type: 'done' });
  }
}
