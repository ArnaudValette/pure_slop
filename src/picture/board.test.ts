import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { completeSketches, Lesson, mapStep, validate, type Classroom } from '../lesson.ts';
import { PictureBoard, WorkerPainter, showsPictures, type Painter } from './board.ts';
import { integral, integralSteps } from './integral.example.ts';
import { apply, start, type State } from './scene.ts';

/** A painter that makes no pixels and records the states it was given. */
function fake() {
  const painted: State[] = [];
  const painter: Painter = {
    paint: async (_s, state, width, height) => { painted.push(state); return { file: '/nonexistent', width, height }; },
    check: async () => {},
  };
  let output = '', time = 0;
  const board = new PictureBoard((s) => { output += s; }, painter, () => time);
  const take = () => { const o = output; output = ''; return o; };
  return { board, painted, take, wait: (s: number) => { time += s * 1000; } };
}
const region = { x: 1, y: 3, w: 80, h: 20 };

test('a picture is sent once per change, and removed when it leaves the screen', async () => {
  const f = fake();
  f.board.show(integral);
  f.board.place(region);
  await f.board.tick();
  assert.match(f.take(), /\x1b\[4;2H\x1b_Ga=T,i=7101,f=32,s=800,v=400,t=t,c=80,r=20/);
  await f.board.tick();
  assert.equal(f.take(), '', 'nothing changed, nothing sent');
  f.board.act({ lit: ['line'] });
  await f.board.tick();
  assert.match(f.take(), /i=7102.*a=d,d=I,i=7101/s, 'the new picture goes up before the old one goes');
  f.board.place(null);
  assert.match(f.take(), /a=d,d=I,i=7102/);
  await f.board.tick();
  assert.equal(f.take(), '');
  f.board.close();
});

test('a variable moves over time, and a new action finishes the movement', async () => {
  const f = fake();
  f.board.show(integral);
  f.board.act({ set: { n: 100 }, seconds: 4 });
  assert.equal(f.board.current().vars.n, 4);
  f.wait(2);
  const middle = f.board.current().vars.n;
  assert.ok(middle > 4 && middle < 100);
  f.board.act({ lit: ['sum'] });
  assert.equal(f.board.current().vars.n, 100);
  f.board.close();
});

test('a movement can run on the clock of the voice: still when it is still, and from any point', () => {
  const f = fake();
  f.board.show(integral);
  let heard = 0;
  f.board.act({ set: { n: 100 }, seconds: 4 }, () => heard);
  f.wait(10);
  assert.equal(f.board.current().vars.n, 4, 'time passes, the voice has not moved');
  heard = 2;
  const middle = f.board.current().vars.n;
  assert.ok(middle > 4 && middle < 100);
  heard = 5;
  assert.equal(f.board.current().vars.n, 100);
  f.board.close();
});

test('a paused sentence shows its movement part-way, and playing takes it up from there', async () => {
  const posed: number[] = [];
  let seen: number | undefined;
  let control!: (c: 'pause' | 'toggle') => void;
  let heard = 2;
  const room: Classroom = {
    locate: async () => {},
    show: async () => {},
    act: (_action, clock) => { seen = clock?.(); },
    pose: (state) => posed.push(state.vars.n),
    script: (s) => { if (s.control) control = s.control; },
    speak: async (lines, started) => lines.forEach((_, i) => started(i, { words: [0, 2], length: 4, heard: () => heard })),
    hush: () => {},
    ask: async () => {
      control('pause');
      const paused = posed.at(-1)!;
      assert.ok(paused > 4 && paused < 100, `part-way: ${paused}`);
      control('toggle');
      assert.equal(seen, 2);
      return 'stop';
    },
  };
  const say = [{ text: 'it grows', do: { set: { n: 100 }, seconds: 4 } }];
  await new Lesson('t', [{ say, picture: { title: 'p', scene: integral } }]).play(room);
  assert.ok(posed.length);
});

test('only graphics terminals outside tmux show pictures', () => {
  assert.ok(showsPictures({ TERM: 'xterm-kitty' }));
  assert.ok(showsPictures({ TERM_PROGRAM: 'ghostty' }));
  assert.ok(!showsPictures({ TERM: 'xterm-256color' }));
  assert.ok(!showsPictures({ TERM: 'xterm-kitty', TMUX: '/tmp/x' }));
});

test('each sentence acts as it starts, and a step begins where the earlier ones ended', async () => {
  const log: string[] = [];
  const answers = ['next', 'next', 'next', 'back', 'stop'];
  const room: Classroom = {
    locate: async () => {},
    show: async (_slide, caption, state) => { log.push(`show ${caption.split(' · ')[0]} n=${state?.vars.n} hidden=${state?.hidden.length}`); },
    act: (action) => log.push(`act ${action.lit?.[0]}`),
    pose: () => {},
    script: () => {},
    speak: async (lines, started) => lines.forEach((l, i) => { log.push(`say ${l.text.split(' ')[0]}`); started(i); }),
    hush: () => {},
    ask: async () => answers.shift()!,
  };
  const steps = completeSketches(integralSteps);
  await validate(steps, room);
  await new Lesson('t', steps).play(room);
  assert.deepEqual(log.slice(0, 5), ['show 1/4 n=4 hidden=3', 'say Here', 'act line', 'say How', 'act graph']);
  assert.deepEqual(log.filter((l) => l.startsWith('show')), [
    'show 1/4 n=4 hidden=3',
    'show 2/4 n=4 hidden=3',
    'show 3/4 n=4 hidden=1',
    'show 4/4 n=100 hidden=1',
    'show 3/4 n=4 hidden=1',
  ]);
});

test('a sentence heard again finds the picture as it stood before it', async () => {
  const posed: string[] = [];
  let control: ((c: 'repeat' | 'previous') => void) | undefined;
  const room: Classroom = {
    locate: async () => {},
    show: async () => {},
    act: () => {},
    pose: (state) => posed.push(state.lit.join()),
    script: (s) => { control = s.control; },
    speak: async (lines, started) => lines.forEach((_, i) => started(i)),
    hush: () => {},
    ask: async () => {
      posed.length = 0;
      control!('repeat');
      control!('previous');
      return 'stop';
    },
  };
  const parts = ['line', 'half', 'graph'];
  const say = parts.map((id) => ({ text: id, do: { lit: [id] } }));
  await new Lesson('t', [{ say, picture: { title: 'p', scene: integral } }]).play(room);
  // "again" on the last sentence, then "back": each time the picture shows what the earlier ones lit
  assert.deepEqual(posed, ['half', 'line']);
});

test('a sentence cannot act without a picture, or on something that is not in it', async () => {
  const room = { locate: async () => {} };
  await assert.rejects(validate([{ say: [{ text: 'a', do: { lit: ['line'] } }] }], room), /name its picture/);
  await assert.rejects(validate([{ say: [{ text: 'a', do: { show: ['nope'] } }], picture: { title: 'p', scene: integral } }], room), /"nope"/);
  assert.throws(() => completeSketches([{ say: [{ text: 'a' }], picture: { title: 'p' } }]), /no scene yet/);
});

test('the map fits the board whatever is written', async () => {
  const map = mapStep('read a very long goal '.repeat(6), 'because 🎉 it helps', completeSketches(integralSteps));
  assert.ok(map.sketch!.lines.every((l) => l.length <= 70));
  assert.ok(map.sketch!.lines.some((l) => l.includes('1. The problem')));
  await validate([map], { locate: async () => {} });
});

test('the drawing thread draws every state of the example, and reports a bad formula', async () => {
  const painter = new WorkerPainter();
  const states = integralSteps.flatMap((s) => s.say.map((l) => l.do!))
    .reduce((all, a) => [...all, apply(all.at(-1)!, a)], [start(integral)]);
  await painter.check(integral, states);
  const picture = await painter.paint(integral, states.at(-1)!, 640, 360);
  assert.ok(existsSync(picture.file));
  assert.equal(statSync(picture.file).size, 640 * 360 * 4);
  assert.ok(new Set(readFileSync(picture.file)).size > 10, 'something was drawn');
  rmSync(picture.file);
  const broken = { objects: [{ id: 'f', kind: 'formula' as const, tex: '\\frac{1}{' }] };
  await assert.rejects(painter.check(broken, [start(broken)]), /formula/);
});
