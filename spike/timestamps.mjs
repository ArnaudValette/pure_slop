// Spike: does the timestamped Kokoro model tell us when each word starts?
//   node spike/timestamps.mjs
import { fileURLToPath } from 'node:url';
import { KokoroTTS } from 'kokoro-js';
import { env } from '@huggingface/transformers';

env.cacheDir = fileURLToPath(new URL('../.cache/hf', import.meta.url));
const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX-timestamped', { dtype: 'fp32', device: 'cpu' });

// listen in on what goes into the model and what comes out
let phonemes, out;
const tokenizer = tts.tokenizer, model = tts.model;
tts.tokenizer = (text, o) => { phonemes = text; return tokenizer(text, o); };
tts.model = async (inputs) => (out = await model(inputs));

for (const [text, speed] of [
  ['The lesson voice is slower than the singing voice.', 0.92],
  ['All 74 tests pass, and src/main.ts calls speak() twice; e.g. at line 306.', 0.92],
  ['The picture is computed from that position.', 0.8],
]) {
  const started = performance.now();
  const audio = await tts.generate(text, { voice: 'am_onyx', speed });
  console.log(`\n${text}  (speed ${speed}, ${Math.round(performance.now() - started)} ms)`);
  console.log('outputs :', Object.keys(out));
  console.log('phonemes:', JSON.stringify(phonemes));
  if (!out.durations) continue;
  const d = Array.from(out.durations.data, Number);
  const total = d.reduce((a, b) => a + b, 0);
  console.log('symbols :', [...phonemes].length, ' durations:', d.length, out.durations.type, out.durations.dims);
  console.log('samples :', audio.audio.length, ' sum:', total, ' samples per unit:', (audio.audio.length / total).toFixed(2));
  console.log('first   :', d.slice(0, 16).join(' '));
  console.log('words   : written', text.split(/\s+/).length, ' spoken', phonemes.trim().split(/\s+/).length);
}
