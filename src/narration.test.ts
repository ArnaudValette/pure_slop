import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Narration, scriptRows, type Reciter, type Script } from './narration.ts';

/** A room where the test says when each line starts to sound, and when the voice is done. */
function room() {
  const log: string[] = [];
  const tellings: { texts: string[]; start: (i: number) => void; done: () => void; fail: () => void }[] = [];
  let script!: Script;
  const reciter: Reciter = {
    speak: (lines, start) => new Promise<void>((done, fail) => {
      tellings.push({ texts: lines.map((l) => l.text), start, done, fail: () => fail(new Error('no voice')) });
    }),
    hush: () => log.push('hush'),
    rewind: (i) => log.push(`rewind ${i}`),
    act: (i) => log.push(`act ${i}`),
    show: (s) => { script = s; },
  };
  const narration = new Narration([{ text: 'one' }, { text: 'two' }, { text: 'three' }], reciter);
  return { narration, log, tellings, script: () => script, last: () => tellings.at(-1)! };
}
const settled = () => new Promise((r) => setImmediate(r));

test('the first telling cuts nothing, and the text follows the voice', async () => {
  const r = room();
  r.narration.play();
  assert.deepEqual(r.log, ['rewind 0']);
  r.last().start(0);
  r.last().start(1);
  assert.equal(r.script().at, 1);
  assert.equal(r.script().state, 'speaking');
  r.last().done();
  await settled();
  assert.equal(r.script().state, 'done');
});

test('back, again and skip restart from a sentence, with the picture put back', () => {
  const r = room();
  r.narration.play();
  r.last().start(1);
  r.narration.control('previous');
  assert.deepEqual(r.last().texts, ['one', 'two', 'three']);
  r.last().start(1);
  r.narration.control('repeat');
  assert.deepEqual(r.last().texts, ['two', 'three']);
  r.narration.control('next');
  assert.deepEqual(r.last().texts, ['three']);
  assert.deepEqual(r.log.slice(-2), ['hush', 'rewind 2']);
  r.last().start(0);
  assert.equal(r.log.at(-1), 'act 2');
});

test('the ends hold: nothing before the first sentence or after the last', () => {
  const r = room();
  r.narration.play();
  r.narration.control('previous');
  assert.equal(r.narration.at, 0);
  r.narration.control({ to: 2 });
  const told = r.tellings.length;
  r.narration.control('next');
  assert.equal(r.tellings.length, told);
});

test('pause stops the voice, and play starts the sentence over', async () => {
  const r = room();
  r.narration.play();
  r.last().start(1);
  const cut = r.last();
  r.narration.control('toggle');
  assert.equal(r.script().state, 'paused');
  // what the cut voice still reports changes nothing
  cut.start(2);
  cut.done();
  await settled();
  assert.equal(r.script().at, 1);
  assert.equal(r.script().state, 'paused');
  r.narration.control('toggle');
  assert.deepEqual(r.last().texts, ['two', 'three']);
});

test('pause on a voice that has finished does nothing', async () => {
  const r = room();
  r.narration.play();
  r.last().done();
  await settled();
  r.narration.control('pause');
  assert.equal(r.script().state, 'done');
});

test('without a voice the picture still ends where the step leaves it', async () => {
  const r = room();
  r.narration.play();
  r.last().fail();
  await settled();
  assert.equal(r.log.at(-1), 'rewind 3');
});

test('once closed the text stays, without controls', () => {
  const r = room();
  r.narration.play();
  const { control } = r.script();
  r.narration.close();
  assert.equal(r.script().control, undefined);
  assert.deepEqual(r.script().sentences, ['one', 'two', 'three']);
  control!('repeat');
  assert.equal(r.tellings.length, 1);
});

const sentences = ['alpha beta gamma delta', 'epsilon zeta eta theta', 'iota kappa lambda mu'];

test('the whole text is shown, sentences apart, when there is room', () => {
  const { rows, above, below } = scriptRows({ sentences, at: 0 }, 40, 10);
  assert.deepEqual(rows.map((r) => r.sentence), [0, undefined, 1, undefined, 2]);
  assert.equal(above || below, false);
});

test('a short panel keeps the current sentence in sight', () => {
  for (let at = 0; at < sentences.length; at++) {
    for (const height of [2, 3, 4]) {
      const { rows } = scriptRows({ sentences, at }, 14, height);
      assert.equal(rows.length, height);
      assert.equal(rows.filter((r) => r.sentence === at).length, Math.min(2, height), `sentence ${at}, ${height} rows`);
    }
  }
});
