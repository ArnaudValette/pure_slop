import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readCode, validate, type Draft } from '../lesson.ts';
import { layout } from './diagram.ts';
import { draw } from './draw.ts';
import { LIT } from './ink.ts';
import { tidy } from './listing.ts';
import { counts, pipeline } from './machine.example.ts';
import { apply, checkAction, checkScene, start, type Scene, type Thing } from './scene.ts';

const only = (thing: Thing): Scene => ({ objects: [thing] });
const drawn = (scene: Scene, lit: string[] = [], hide: string[] = []) => draw(scene, apply(start(scene), { lit, hide }), 800, 450);

test('boxes follow their arrows, loops closing back included', () => {
  const flow = pipeline.objects[1] as Extract<Thing, { kind: 'diagram' }>;
  const cells = layout(flow.nodes, flow.arrows!);
  assert.deepEqual(['claude', 'player', 'voice', 'board', 'you'].map((id) => cells.get(id)),
    [[0, 0.5], [1, 0.5], [2, 0], [2, 1], [3, 0.5]]);
  assert.deepEqual(layout(flow.nodes, flow.arrows!, true).get('voice'), [0, 2]);
  assert.deepEqual(layout([{ id: 'a', label: 'a', at: [3, 4] }], []).get('a'), [3, 4]);
});

test('every new object draws, in every shape of page', () => {
  for (const scene of [pipeline, counts]) {
    checkScene(scene);
    for (const [w, h] of [[1600, 400], [500, 900], [200, 120]]) {
      assert.doesNotMatch(draw(scene, start(scene), w, h), /NaN|Infinity|undefined/);
    }
  }
});

test('lighting shows, and hidden things do not', () => {
  for (const [scene, ref] of [[pipeline, 'code.43'], [pipeline, 'code.41-43'], [pipeline, 'show'], [pipeline, 'voice'],
    [counts, 'sums.2'], [counts, 'sums.1.3'], [counts, 'chain']] as const) {
    checkAction(scene, { lit: [ref] });
    assert.ok(!drawn(scene).includes(LIT));
    assert.ok(drawn(scene, [ref]).includes(LIT), ref);
  }
  assert.ok(!drawn(pipeline, ['show'], ['board']).includes(LIT), 'an arrow goes with its box');
});

test('only what exists can be lit', () => {
  for (const ref of ['code.39', 'code.47', 'code.45-44', 'code.x', 'flow.1', 'nobody']) {
    assert.throws(() => checkAction(pipeline, { lit: [ref] }), ref);
  }
  for (const ref of ['sums.0', 'sums.3', 'sums.1.4', 'sums.1.1.1', 'note.1']) {
    assert.throws(() => checkAction(counts, { lit: [ref] }), ref);
  }
});

test('broken diagrams, tables and code are refused', () => {
  const box = { id: 'a', label: 'a' };
  assert.throws(() => checkScene(only({ kind: 'diagram', id: 'd', nodes: [box], arrows: [{ id: 'x', from: 'a', to: 'b' }] })), /not one of its boxes/);
  assert.throws(() => checkScene(only({ kind: 'diagram', id: 'd', nodes: [box], arrows: [{ id: 'x', from: 'a', to: 'a' }] })), /same box/);
  assert.throws(() => checkScene(only({ kind: 'diagram', id: 'd', nodes: [box, { id: 'a', label: 'b' }] })), /two things/);
  assert.throws(() => checkScene(only({ kind: 'table', id: 't', rows: [['a', 'b'], ['c']] })), /same number/);
  assert.throws(() => checkScene(only({ kind: 'code', id: 'c', file: 'x' })), /no lines/);
});

test('code loses the indentation its lines share', () => {
  assert.deepEqual(tidy(['\t\tif (a) {', '', '\t\t\tb();', '\t\t}']), ['if (a) {', '', '  b();', '}']);
  assert.equal(tidy(['x'.repeat(200)])[0].length, 80);
});

test('the code of a picture is read from the project, and long ranges are refused', async () => {
  const draft: Draft[] = [{ say: [{ text: 'a' }], picture: { title: 'p', scene: only({ kind: 'code', id: 'c', file: 'a.ts', from: 5 }) } }];
  const read = (n: number) => async () => ({ file: 'src/a.ts', from: 5, lines: Array<string>(n).fill('x') });
  const [step] = await readCode(draft, read(3));
  assert.deepEqual(step.picture!.scene!.objects[0], { kind: 'code', id: 'c', file: 'src/a.ts', from: 5, first: 5, lines: ['x', 'x', 'x'] });
  await validate([step as any], { locate: async () => {} });
  await assert.rejects(readCode(draft, read(31)), /step 1: 31 lines/);
  assert.ok(!('lines' in draft[0].picture!.scene!.objects[0]), 'what was sent is left alone');
});
