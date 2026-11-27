// Runs Kokoro TTS off the main thread so the audio loop never stalls.
// Two jobs: speak a line (one TTS call), or sing a line (one TTS call per word, re-pitched with PSOLA).
import { parentPort } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { singWord, trim } from './sing.ts';
import { FRAME, frames, wordStarts } from './words.ts';

const origWarn = console.warn;
console.warn = () => {};
const { KokoroTTS } = await import('kokoro-js');
const { env } = await import('@huggingface/transformers');
env.cacheDir = fileURLToPath(new URL('../../.cache/hf', import.meta.url));

// the "timestamped" export also says how long each symbol lasts: that is where word times come from
const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX-timestamped', { dtype: 'fp32', device: 'cpu' });
console.warn = origWarn;

// kokoro-js returns the sound only: listen in on what goes into the model and what comes out of it
const tokenizer: any = tts.tokenizer, model: any = tts.model;
const SPACE = Number(tokenizer(' ').input_ids.data[1]);
const PROBED = new Error('probed');
let probing = false;
let ids: number[] = [];
let durations: Float32Array | undefined;
(tts as any).tokenizer = (text: string, o: unknown) => {
  const encoded = tokenizer(text, o);
  ids = Array.from(encoded.input_ids.data as ArrayLike<bigint>, Number);
  if (probing) throw PROBED; // only the symbols were wanted: don't make any sound
  return encoded;
};
(tts as any).model = async (inputs: unknown) => {
  const out = await model(inputs);
  durations = out.durations?.data;
  return out;
};
parentPort!.postMessage({ type: 'ready', voices: Object.keys(tts.voices) });

/** How many symbols a word takes when said alone. */
const sizes = new Map<string, number>();
async function sizeOf(word: string, voice: string): Promise<number> {
  const key = `${voice[0]}|${word}`; // the first letter of a voice picks the accent
  let size = sizes.get(key);
  if (size === undefined) {
    probing = true;
    try { await tts.generate(word, { voice: voice as any }); }
    catch (e) { if (e !== PROBED) throw e; }
    finally { probing = false; }
    sizes.set(key, (size = ids.slice(1, -1).filter((id) => id !== SPACE).length));
    if (sizes.size > 2000) sizes.delete(sizes.keys().next().value!);
  }
  return size;
}

export interface SungWord {
  text: string;
  /** midi notes (empty = spoken, natural pitch) */
  notes: number[];
  /** second voice: same word re-pitched to these notes */
  harmony?: number[];
  /** offset from the line start and length, seconds */
  at: number;
  dur: number;
}
type Req =
  | { id: number; kind?: 'speak'; text: string; voice: string; speed: number; timed?: boolean }
  | { id: number; kind: 'sing'; words: SungWord[]; voice: string; speed: number; length: number };

async function say(text: string, voice: string, speed: number) {
  const a = await tts.generate(text, { voice: voice as any, speed });
  return { audio: a.audio as Float32Array, rate: a.sampling_rate as number };
}

/** A sentence, with the second where each of its written words starts (none if that can't be told). */
async function sayTimed(text: string, voice: string, speed: number) {
  const r = await say(text, voice, speed);
  const heard = { ids, durations };
  const total = Array.from(heard.durations ?? [], frames).reduce((a, b) => a + b, 0);
  // the times are only good if they add up to the sound itself
  if (!heard.durations || total * FRAME !== r.audio.length) return r;
  const each: number[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) each.push(await sizeOf(word, voice));
  return { ...r, words: wordStarts(heard.ids, heard.durations, SPACE, each).map((sample) => sample / r.rate) };
}

// Spoken words for singing, kept across lines: a chorus comes back for free.
// (Each Kokoro call costs ~0.45 s whatever its length, so words are the expensive part.)
const words = new Map<string, Float32Array>();
const WORD_CACHE = 600;
let rate = 24000;

async function sing(m: Extract<Req, { kind: 'sing' }>) {
  const parts: { w: SungWord; x: Float32Array }[] = [];
  for (const w of m.words) {
    const key = `${m.voice}|${m.speed}|${w.text.toLowerCase()}`;
    let x = words.get(key);
    if (!x) {
      const r = await say(w.text, m.voice, m.speed);
      rate = r.rate; x = r.audio;
      words.set(key, x);
      if (words.size > WORD_CACHE) words.delete(words.keys().next().value!);
    }
    parts.push({ w, x });
  }
  const n = Math.ceil(m.length * rate);
  const main = new Float32Array(n);
  const harm = m.words.some((w) => w.harmony?.length) ? new Float32Array(n) : undefined;
  const mix = (dst: Float32Array, src: Float32Array, at: number) => {
    const o = Math.round(at * rate);
    for (let i = 0; i < src.length && o + i < n; i++) dst[o + i] += src[i];
  };
  for (const { w, x } of parts) {
    if (!w.notes.length) { mix(main, trim(x).slice(0, Math.round(w.dur * rate * 1.3)), w.at); continue; }
    mix(main, singWord(x, rate, { notes: w.notes, dur: w.dur }), w.at);
    if (harm && w.harmony?.length) mix(harm, singWord(x, rate, { notes: w.harmony, dur: w.dur }, { vibrato: 0.25 }), w.at);
  }
  return { audio: main, harmony: harm, rate };
}

// Process requests sequentially (ONNX is already multi-threaded).
let chain = Promise.resolve();
parentPort!.on('message', (m: Req) => {
  chain = chain.then(async () => {
    try {
      if (m.kind === 'sing') {
        const r = await sing(m);
        const transfer = [r.audio.buffer as ArrayBuffer, ...(r.harmony ? [r.harmony.buffer as ArrayBuffer] : [])];
        parentPort!.postMessage({ type: 'audio', id: m.id, audio: r.audio, harmony: r.harmony, rate: r.rate }, transfer);
      } else {
        const r: { audio: Float32Array; rate: number; words?: number[] } = await (m.timed ? sayTimed : say)(m.text, m.voice, m.speed);
        parentPort!.postMessage({ type: 'audio', id: m.id, audio: r.audio, rate: r.rate, words: r.words }, [r.audio.buffer as ArrayBuffer]);
      }
    } catch (e: any) {
      parentPort!.postMessage({ type: 'error', id: m.id, error: String(e?.message ?? e) });
    }
  });
});
