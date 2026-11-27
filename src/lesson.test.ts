import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Lesson, completeSketches, validate, type Classroom, type Step } from './lesson.ts';

const step = (name: string, extra: Partial<Step> = {}): Step => ({ say: [{ text: name }], ...extra });
const check = { question: 'two plus two?', choices: ['four', 'five'], answer: 'four' };

/** A classroom that answers from a script and writes down what happens. */
function room(answers: (string | null)[]) {
  const said: string[] = [], shown: (string | undefined)[] = [], offered: string[][] = [];
  const classroom: Classroom = {
    locate: async (slide) => { if ('file' in slide && slide.file === 'missing') throw new Error('no such file'); },
    show: async (slide) => { shown.push(slide && ('file' in slide ? slide.file : `${slide.title} ${'reveal' in slide ? slide.reveal : undefined}`)); },
    act: () => {},
    pose: () => {},
    script: () => {},
    speak: async (lines) => { said.push(lines.map((l) => l.text).join(' / ')); },
    hush: () => {},
    ask: async (_q, choices) => {
      offered.push(choices);
      assert.ok(answers.length, 'the player asked more than the script expected');
      return answers.shift()!;
    },
  };
  return { classroom, said, shown, offered };
}

test('next walks through the steps to the end', async () => {
  const r = room(['next', 'next']);
  assert.deepEqual(await new Lesson('t', [step('a'), step('b')]).play(r.classroom), { why: 'finished' });
  assert.deepEqual(r.said, ['a', 'b']);
});

test('back and again move around without leaving the player', async () => {
  const r = room(['next', 'back', 'again', 'back', 'stop']);
  assert.deepEqual(await new Lesson('t', [step('a'), step('b')]).play(r.classroom), { why: 'stop' });
  assert.deepEqual(r.said, ['a', 'b', 'a', 'a', 'a']);
});

test('the board keeps the latest code, also when going back', async () => {
  const r = room(['next', 'next', 'next', 'back', 'back', 'back', 'stop']);
  const steps = [step('intro'), step('a', { code: { file: 'a' } }), step('still a'), step('b', { code: { file: 'b' } })];
  await new Lesson('t', steps).play(r.classroom);
  assert.deepEqual(r.shown, [undefined, 'a', 'a', 'b', 'a', 'a', undefined]);
});

test('a right answer moves on, a wrong one goes back to Claude', async () => {
  const right = room(['four', 'next']);
  assert.deepEqual(await new Lesson('t', [step('a', { check }), step('b')]).play(right.classroom), { why: 'finished' });
  assert.deepEqual(right.said, ['a / two plus two?', 'Yes, that is right.', 'b']);

  const wrong = room(['five']);
  const lesson = new Lesson('t', [step('a', { check }), step('b')]);
  assert.deepEqual(await lesson.play(wrong.classroom), { why: 'wrong', answer: 'five' });
  assert.equal(lesson.at, 0);
});

test('a check can be skipped, and offers no plain next', async () => {
  const r = room(['skip']);
  assert.deepEqual(await new Lesson('t', [step('a', { check })]).play(r.classroom), { why: 'finished' });
  assert.ok(!r.offered[0].includes('next'));
});

test('simpler replaces the current step, then the lesson resumes', async () => {
  const r = room(['simpler', 'next', 'next']);
  const lesson = new Lesson('t', [step('hard'), step('end')]);
  assert.deepEqual(await lesson.play(r.classroom), { why: 'simpler' });
  lesson.replace([step('easy')]);
  await lesson.play(r.classroom);
  assert.deepEqual(r.said, ['hard', 'easy', 'end']);
});

test('a replacement without code keeps the code of the step it replaces', () => {
  const lesson = new Lesson('t', [step('hard', { code: { file: 'a' } })]);
  lesson.replace([step('easy')]);
  assert.equal(lesson.steps[0].code?.file, 'a');
});

test('a typed question gets inserted steps, then the rest follows', async () => {
  const r = room(['why though?', 'next', 'next']);
  const lesson = new Lesson('t', [step('a'), step('end')]);
  assert.deepEqual(await lesson.play(r.classroom), { why: 'question', answer: 'why though?' });
  lesson.insertAfter([step('because')]);
  assert.deepEqual(await lesson.play(r.classroom), { why: 'finished' });
  assert.deepEqual(r.said, ['a', 'because', 'end']);
});

test('a typed control word works like the key', async () => {
  const r = room(['Okay, next', 'back please', 'OK then, stop.']);
  assert.deepEqual(await new Lesson('t', [step('a'), step('b')]).play(r.classroom), { why: 'stop' });
  assert.deepEqual(r.said, ['a', 'b', 'a']);
});

test('a sentence that merely contains a control word stays a question', async () => {
  for (const reply of ['what comes next?', 'next what', 'okay']) {
    const r = room([reply]);
    assert.deepEqual(await new Lesson('t', [step('a')]).play(r.classroom), { why: 'question', answer: reply });
  }
});

test('detours do not stack, and the planned path keeps its count', async () => {
  const lesson = new Lesson('t', [step('a'), step('end')]);
  lesson.insertAfter([step('first 1'), step('first 2'), step('first 3')]);
  assert.equal(lesson.progress, '1/2 · detour 1/3');
  lesson.insertAfter([step('second')]);
  assert.deepEqual(lesson.steps.map((s) => s.say[0].text), ['a', 'first 1', 'second', 'end']);
  assert.equal(lesson.progress, '1/2 · detour 2/2');
  assert.equal(lesson.length, 2);
});

test('extra steps of a replacement count as a detour', () => {
  const lesson = new Lesson('t', [step('hard'), step('end')]);
  lesson.replace([step('easy 1'), step('easy 2')]);
  assert.equal(lesson.progress, '1/2');
  assert.equal(lesson.length, 2);
});

test('after a detour the board returns to the planned code', async () => {
  const r = room(['next', 'next']);
  const lesson = new Lesson('t', [step('a', { code: { file: 'a' } }), step('still a')]);
  lesson.insertAfter([step('aside', { code: { file: 'x' } })]);
  await lesson.play(r.classroom);
  assert.deepEqual(r.shown, ['x', 'a']);
});

test('drawings and code take turns on the board', async () => {
  const r = room(['next', 'next', 'next', 'back', 'stop']);
  const steps = completeSketches([
    step('draw', { sketch: { title: 'd', lines: ['a', 'b'], reveal: 1 } }),
    step('more', { sketch: { title: 'd', reveal: 2 } as any }),
    step('still'),
    step('code', { code: { file: 'c' } }),
  ]);
  assert.deepEqual(steps[1].sketch?.lines, ['a', 'b']);
  await new Lesson('t', steps).play(r.classroom);
  assert.deepEqual(r.shown, ['d 1', 'd 2', 'd 2', 'c', 'd 2']);
});

test('added steps reuse a drawing of the lesson, an unknown one is refused', () => {
  const earlier = [step('draw', { sketch: { title: 'd', lines: ['a'] } })];
  assert.deepEqual(completeSketches([{ say: [], sketch: { title: 'd' } }], earlier)[0].sketch?.lines, ['a']);
  assert.throws(() => completeSketches([{ say: [], sketch: { title: 'other' } }], earlier), /step 1: no lines yet/);
});

test('a replacement keeps the drawing, unless it shows something else', () => {
  const sketch = { title: 'd', lines: ['a'] };
  const kept = new Lesson('t', [step('hard', { sketch })]);
  kept.replace([step('easy')]);
  assert.equal(kept.steps[0].sketch, sketch);
  const swapped = new Lesson('t', [step('hard', { sketch })]);
  swapped.replace([step('easy', { code: { file: 'a' } })]);
  assert.equal(swapped.steps[0].sketch, undefined);
});

test('a step cannot show both code and a drawing', async () => {
  const both = step('a', { code: { file: 'a' }, sketch: { title: 'd', lines: ['a'] } });
  await assert.rejects(validate([both], room([]).classroom), /only one/);
});

test('interrupting cancels', async () => {
  assert.deepEqual(await new Lesson('t', [step('a')]).play(room([null]).classroom), { why: 'cancelled' });
});

test('a broken lesson is refused before it starts', async () => {
  const { classroom } = room([]);
  await assert.rejects(validate([step('a'), step('b', { code: { file: 'missing' } })], classroom), /step 2: no such file/);
  await assert.rejects(validate([step('a', { check: { ...check, answer: 'six' } })], classroom), /one of the choices/);
  await assert.rejects(validate([step('a', { check: { ...check, choices: ['four', 'next'] } })], classroom), /player control/);
});
