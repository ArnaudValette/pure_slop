import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Lesson, mapStep, type Step } from './lesson.ts';
import { trailRows } from './trail.ts';

const step = (caption: string): Step => ({ caption, say: [{ text: caption }] });

test('the map follows the lesson, and marks detours', () => {
  const steps = [step('one'), step('two')];
  const lesson = new Lesson('t', [mapStep('count', 'in order', steps), ...steps], 'count');
  assert.equal(lesson.trail, undefined, 'the opening map says it all already');
  assert.equal(lesson.progress, 'map');
  lesson.at = 2;
  assert.deepEqual(lesson.trail, { goal: 'count', stops: ['one', 'two'], at: 1, detour: false });
  assert.equal(lesson.progress, '2/2', 'the same number as the map');
  assert.equal(lesson.length, 2);
  lesson.insertAfter([step('why two')]);
  assert.deepEqual(lesson.trail, { goal: 'count', stops: ['one', 'two'], at: 1, detour: true });
});

test('the road keeps the current stop and fits the width', () => {
  const stops = Array.from({ length: 9 }, (_, i) => `a rather long stop number ${i + 1}`);
  for (const width of [20, 50, 80, 120]) {
    for (let at = 0; at < stops.length; at++) {
      const { head, road } = trailRows({ goal: 'follow a long road to the end', stops, at, detour: false }, width);
      assert.ok(head.length <= width);
      assert.ok(road.map((p) => p.text).join('   ').length <= width, `width ${width}, stop ${at}`);
      assert.equal(road.filter((p) => p.mark === 'here').length, 1);
    }
  }
  const all = trailRows({ goal: 'g', stops: ['a', 'b', 'c'], at: 1, detour: false }, 80).road;
  assert.deepEqual(all.map((p) => p.text), ['✓ a', '▶ b', '· c']);
});
