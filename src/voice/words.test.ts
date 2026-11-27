import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FRAME, wordStarts } from './words.ts';

const SPACE = 16;
/** Spoken words given as symbol counts; every symbol lasts 2 frames, pads and spaces 1. */
function spoken(...counts: number[]) {
  const ids = [0];
  const durations = [1];
  counts.forEach((n, i) => {
    if (i) { ids.push(SPACE); durations.push(1); }
    for (let k = 0; k < n; k++) { ids.push(50); durations.push(2); }
  });
  ids.push(0); durations.push(1);
  return { ids, durations };
}
const starts = (counts: number[], sizes: number[]) => {
  const { ids, durations } = spoken(...counts);
  return wordStarts(ids, durations, SPACE, sizes).map((s) => s / FRAME);
};

test('one spoken word per written word', () => {
  assert.deepEqual(starts([3, 4, 2], [3, 4, 2]), [1, 8, 17]);
});

test('a number said as two words stays one written word', () => {
  // "all 74 tests": "all", "seventy", "four", "tests"
  assert.deepEqual(starts([3, 7, 3, 5], [3, 10, 5]), [1, 8, 30]);
});

test('two written words said in one breath each get their own start', () => {
  const [first, second, third] = starts([5, 4], [2, 3, 4]);
  assert.equal(first, 1);
  assert.equal(second, 5, 'inside the first spoken word');
  assert.equal(third, 12);
});

test('a word that sounds a little different in the sentence still starts on its space', () => {
  assert.deepEqual(starts([2, 5, 3], [3, 5, 3]), [1, 6, 17]);
});

test('durations are rounded as the model rounds them, never to nothing', () => {
  assert.deepEqual(wordStarts([0, 50, SPACE, 50, 0], [13.3, 1.6, 0.2, 2, 1], SPACE, [1, 1]), [13 * FRAME, 16 * FRAME]);
});

test('nothing to say, nothing to time', () => {
  assert.deepEqual(wordStarts([0, 0], [1, 1], SPACE, [0]), []);
});
