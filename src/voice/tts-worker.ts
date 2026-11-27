// Runs Kokoro TTS off the main thread so the audio loop never stalls.
// Two jobs: speak a line (one TTS call), or sing a line (one TTS call per word, re-pitched with PSOLA).
import { parentPort } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { singWord, trim } from './sing.ts';

const origWarn = console.warn;
console.warn = () => {};
const { KokoroTTS } = await import('kokoro-js');
const { env } = await import('@huggingface/transformers');
env.cacheDir = fileURLToPath(new URL('../../.cache/hf', import.meta.url));

const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'fp32', device: 'cpu' });
console.warn = origWarn;
parentPort!.postMessage({ type: 'ready', voices: Object.keys(tts.voices) });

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
  | { id: number; kind?: 'speak'; text: string; voice: string; speed: number }
  | { id: number; kind: 'sing'; words: SungWord[]; voice: string; speed: number; length: number };

async function say(text: string, voice: string, speed: number) {
  const a = await tts.generate(text, { voice: voice as any, speed });
  return { audio: a.audio as Float32Array, rate: a.sampling_rate as number };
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
        const r = await say(m.text, m.voice, m.speed);
        parentPort!.postMessage({ type: 'audio', id: m.id, audio: r.audio, rate: r.rate }, [r.audio.buffer as ArrayBuffer]);
      }
    } catch (e: any) {
      parentPort!.postMessage({ type: 'error', id: m.id, error: String(e?.message ?? e) });
    }
  });
});
