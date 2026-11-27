import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Engine, SR } from '../audio/engine.ts';
import { makeVoice } from '../audio/synth.ts';
import { FOCUS_SOUNDS } from '../audio/catalog.ts';
import { Deck } from './deck.ts';
import { installFocus } from './focus.ts';

/** Render voices into a stereo buffer of `seconds`. */
function render(voices: ReturnType<typeof makeVoice>[], seconds: number) {
  const n = Math.round(seconds * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  for (const v of voices) v!.render(L, R, v!.start, n - v!.start, 0);
  return { L, R };
}

/** Frequency of a pure tone, from its upward zero crossings. */
function pitch(x: Float32Array) {
  const ups: number[] = [];
  for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) ups.push(i - 1 + x[i - 1] / (x[i - 1] - x[i]));
  return ((ups.length - 1) * SR) / (ups.at(-1)! - ups[0]);
}

test('the two ears of a binaural tone differ by the beat rate, whatever the pan', () => {
  const { L, R } = render([makeVoice({ s: 'binaural', note: 57, hz: 15, pan: 0 }, 0, 3)], 3);
  const steady = (x: Float32Array) => x.subarray(SR, 2 * SR);
  assert.ok(Math.abs(pitch(steady(L)) - 212.5) < 0.1);
  assert.ok(Math.abs(pitch(steady(R)) - 227.5) < 0.1);
});

test('a bed repeated every bar has no dip or bump on the bar line', () => {
  const bar = 2;
  const hap = { s: 'binaural', note: 57, hz: 10 };
  const joined = render([makeVoice(hap, 0, bar), makeVoice(hap, bar * SR, bar)], 2 * bar);
  const whole = render([makeVoice(hap, 0, 2 * bar)], 2 * bar);
  for (let i = SR; i < 3 * SR; i += 7) assert.ok(Math.abs(joined.L[i] - whole.L[i]) < 1e-3, `differs at ${i / SR}s`);
});

test('every focus sound makes sound without clipping', () => {
  for (const s of FOCUS_SOUNDS) {
    const { L, R } = render([makeVoice({ s, note: 41, gain: 1 }, 0, 1)], 2);
    for (const x of [L, R]) {
      const peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      assert.ok(peak > 0.02 && peak < 1, `${s}: peak ${peak}`);
    }
  }
});

test('the focus mood only plays focus beds, clean, and only their sounds', async () => {
  const engine = new Engine();
  const deck = new Deck(engine);
  await deck.setLoop({ phase: 'busy', code: 's("bd*4")', drive: 0.7 });
  await deck.setLoop({ phase: 'drop', code: 's("bd*4")' });
  await installFocus(deck);
  await deck.setLoop({ phase: 'question_focus', code: 'stack(s("bd*4"), s("brown"))', drive: 0.7, evolve: 1 });
  deck.setMood('focus');
  assert.equal(deck.resolve('busy')?.phase, 'busy_focus');
  assert.equal(deck.resolve('drop')?.phase, 'waiting_focus');
  assert.equal(deck.resolve('nothing'), undefined);

  const heard = new Set<string>();
  deck.listeners.push((e) => { if (e.type === 'hit') heard.add(e.s); });
  deck.play('question');
  for (let i = 0; i < 400; i++) engine.renderToWav('/dev/null', 512 / SR);
  assert.deepEqual([...heard], ['brown']);
  assert.equal(engine.drive, 0);

  deck.setMood('energetic');
  assert.equal(deck.resolve('busy')?.phase, 'busy');
});
