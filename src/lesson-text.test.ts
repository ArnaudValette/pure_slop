import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Key } from './editor.ts';
import { LessonText, colOf, wordOf } from './lesson-text.ts';
import type { Script } from './narration.ts';

const sentences = ['The voice reads, from any word.', 'Pictures follow the voice closely.', 'So you stay in step.'];
const script = (at = 0, word = 0): Script => ({ sentences, at, state: 'speaking', word: () => word });

/** A focused window, and a way to type into it: a string is typed letter by letter. */
function window(width = 60, height = 10) {
  const text = new LessonText();
  text.focus(script());
  text.view(width, height);
  const press = (...keys: (string | Key)[]) => keys
    .flatMap((k): Key[] => (typeof k === 'string' ? [...k].map((s) => ({ t: 'char', s })) : [k]))
    .map((k) => { const r = text.key(k); text.view(width, height); return r; }).at(-1);
  /** the rest of the sentence from the cursor, to see where we are */
  const here = () => sentences[text.cursor.sentence].slice(text.cursor.col);
  return { text, press, here };
}
const enter: Key = { t: 'enter' }, esc: Key = { t: 'esc' };
const ctrl = (c: string): Key => ({ t: 'ctrl', c });

test('words and letters belong to each other', () => {
  assert.equal(wordOf(sentences[0], 0), 0);
  assert.equal(wordOf(sentences[0], 3), 0, 'a space goes with the word before it');
  assert.equal(wordOf(sentences[0], 4), 1);
  assert.equal(colOf(sentences[0], 2), 10);
});

test('enter plays from the word under the cursor, whichever letter it is on', () => {
  const w = window();
  w.press('jww', 'l');
  const { sentence, word } = w.text.cursor;
  assert.deepEqual(w.press(enter), { control: { to: sentence, word } });
  assert.equal(sentence, 1);
  assert.ok(w.text.following, 'the cursor goes with the voice again');
});

test('h l 0 $ stay on the row, with counts', () => {
  const w = window();
  w.press('5l');
  assert.equal(w.text.cursor.col, 5);
  w.press('99h');
  assert.equal(w.text.cursor.col, 0);
  w.press('$');
  assert.equal(w.here(), '.');
  w.press('l');
  assert.equal(w.here(), '.');
  w.press('0');
  assert.equal(w.text.cursor.col, 0);
  w.press('7|');
  assert.equal(w.text.cursor.col, 6);
});

test('w b e cross sentences and stop at punctuation, W does not', () => {
  const w = window();
  w.press('3w');
  assert.equal(w.here(), ', from any word.');
  w.press('b');
  assert.equal(w.here(), 'reads, from any word.');
  w.press('e');
  assert.equal(w.here(), 's, from any word.');
  w.press('0', '2W', 'W');
  assert.equal(w.here(), 'from any word.');
  w.press('$', 'w');
  assert.equal(w.text.cursor.sentence, 1);
  w.press('ge');
  assert.equal(w.here(), '.');
  assert.equal(w.text.cursor.sentence, 0);
});

test('f t ; , search along the sentence', () => {
  const w = window();
  w.press('fo');
  assert.equal(w.text.cursor.col, 5);
  w.press(';');
  assert.equal(w.here(), 'om any word.');
  w.press(',');
  assert.equal(w.text.cursor.col, 5);
  w.press('0', 'ta');
  assert.equal(sentences[0][w.text.cursor.col + 1], 'a');
  const first = w.text.cursor.col;
  w.press(';');
  assert.ok(w.text.cursor.col > first, 't moves on when repeated');
  w.press('$', 'Fv');
  assert.equal(w.here(), 'voice reads, from any word.');
});

test('rows, sentences and ends', () => {
  const w = window();
  w.press('G');
  assert.equal(w.text.cursor.sentence, 2);
  w.press('gg');
  assert.equal(w.text.cursor.sentence, 0);
  w.press(')');
  assert.equal(w.text.cursor.sentence, 1);
  w.press('3l', '(');
  assert.deepEqual([w.text.cursor.sentence, w.text.cursor.col], [1, 0]);
  w.press('(');
  assert.equal(w.text.cursor.sentence, 0);
  w.press('2j');
  assert.equal(w.text.cursor.sentence, 2);
});

test('wrapped rows are walked one by one, keeping the column', () => {
  const w = window(14, 4);
  w.press('4l', 'j');
  assert.equal(w.text.cursor.sentence, 0);
  assert.ok(w.text.cursor.col > 4);
  w.press('k');
  assert.equal(w.text.cursor.col, 4);
  w.press('G');
  const view = w.text.view(14, 4);
  assert.equal(view.below, false);
  assert.ok(view.cursor.row >= 0 && view.cursor.row < 4, 'the cursor stays in sight');
  w.press(ctrl('u'), ctrl('u'), ctrl('u'), ctrl('u'), ctrl('u'));
  assert.equal(w.text.view(14, 4).above, false);
});

test('/ and ? search the whole text, n N go on and round the end', () => {
  const w = window();
  w.press('/voice', enter);
  assert.equal(w.here(), 'voice reads, from any word.');
  w.press('n');
  assert.equal(w.text.cursor.sentence, 1);
  w.press('n');
  assert.equal(w.text.cursor.sentence, 0);
  w.press('N');
  assert.equal(w.text.cursor.sentence, 1);
  w.press('?So', enter);
  assert.equal(w.text.cursor.sentence, 2);
  w.press('/nothing', enter);
  assert.match(w.text.note, /not found/);
});

test('esc first drops a half-typed command, then pauses; i and q leave', () => {
  const w = window();
  w.press('3');
  assert.equal(w.press(esc), undefined);
  assert.deepEqual(w.press(esc), { control: 'pause' });
  w.press('/ab');
  assert.equal(w.press(esc), undefined);
  assert.equal(w.press('i'), 'leave');
  assert.equal(w.press('q'), 'leave');
});

test('the cursor follows the voice until moved, and space takes it back', () => {
  const w = window();
  w.text.sync(script(1, 2));
  assert.equal(w.here(), 'the voice closely.');
  w.press('gg');
  w.text.sync(script(1, 3));
  assert.equal(w.text.cursor.sentence, 0);
  assert.deepEqual(w.press(' '), { control: 'toggle' });
  w.text.sync(script(1, 3));
  assert.equal(w.here(), 'voice closely.');
});

test('a new step starts at the top', () => {
  const w = window();
  w.press('G');
  w.text.load(['Another step.']);
  assert.deepEqual([w.text.cursor.sentence, w.text.cursor.col], [0, 0]);
});
