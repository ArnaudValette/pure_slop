import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from './expr.ts';
import { integral } from './integral.example.ts';
import { apply, between, checkAction, checkScene, fill, mark, start, type Scene } from './scene.ts';

test('expressions follow the usual order of operations', () => {
  const value = (s: string, x = 0) => compile(s, ['x'])({ x });
  assert.equal(value('1+2*3'), 7);
  assert.equal(value('-x^2', 3), -9);
  assert.equal(value('2^-1'), 0.5);
  assert.equal(value('2^3^2'), 512);
  assert.equal(value('(x+1)/(2*x)', 4), 0.625);
  assert.equal(value('sin(pi/2)'), 1);
});

test('expressions refuse what they do not know, code included', () => {
  for (const bad of ['y', '2x', 'process', 'constructor(1)', 'x;1', '(x', '', 'a.b']) {
    assert.throws(() => compile(bad, ['x']), bad);
  }
});

test('actions change what is hidden, lit and valued', () => {
  const after = apply(start(integral), { show: ['boxes'], lit: ['boxes.1'], set: { n: 8 } });
  assert.deepEqual(after, { vars: { n: 8 }, hidden: ['sum', 'limit'], lit: ['boxes.1'] });
  assert.deepEqual(apply(after, { hide: ['line'] }).lit, ['boxes.1'], 'what is lit stays until told otherwise');
});

test('a moving whole variable stays whole and ends where it should', () => {
  const action = { set: { n: 100 } };
  const values = [0, 0.25, 0.5, 0.75, 1].map((t) => between(integral, start(integral), action, t).vars.n);
  assert.deepEqual(values, [...values].sort((a, b) => a - b));
  assert.ok(values.every(Number.isInteger));
  assert.equal(values[0], 4);
  assert.equal(values.at(-1), 100);
});

test('values are written into text', () => {
  assert.equal(fill('n=\\val{n}, S=\\val[3]{(n+1)/(2*n)}', { n: 4 }), 'n=4, S=0.625');
  assert.equal(fill('\\frac{{a}}{b}', {}), '\\frac{{a}}{b}');
});

test('a marked part is coloured only when lit, braces inside included', () => {
  const tex = 'a+\\mark{h}{\\frac{1}{2}}';
  assert.equal(mark(tex, () => false, 'red'), 'a+{\\frac{1}{2}}');
  assert.equal(mark(tex, (n) => n === 'h', 'red'), 'a+{\\color{red}{\\frac{1}{2}}}');
  assert.throws(() => mark('\\mark{h}{x', () => false, 'red'), /not closed/);
});

test('mistakes in a picture are named', () => {
  checkScene(integral);
  checkAction(integral, { lit: ['boxes.3', 'limit.half', 'graph'], set: { n: 5 } });
  assert.throws(() => checkAction(integral, { show: ['box'] }), /"box"/);
  assert.throws(() => checkAction(integral, { lit: ['limit.third'] }), /limit\.third/);
  assert.throws(() => checkAction(integral, { lit: ['line.2'] }), /line\.2/);
  assert.throws(() => checkAction(integral, { set: { m: 1 } }), /not a variable/);
  const twice: Scene = { objects: [{ id: 'a', kind: 'text', text: 'x' }, { id: 'a', kind: 'text', text: 'y' }] };
  assert.throws(() => checkScene(twice), /two things/);
});
