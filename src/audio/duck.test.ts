import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ducker, STUDY_MIX } from './duck.ts';
import { Engine, type Voice } from './engine.ts';

const RATE = 1000;
const run = (d: Ducker, seconds: number, study: boolean, speaking: boolean) => {
  for (let i = 0; i < seconds * RATE; i++) d.next(study, speaking);
  return d.gain;
};
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not near ${b}`);

test('outside study mode the music is left alone, voice or not', () => {
  const d = new Ducker(RATE);
  assert.equal(run(d, 1, false, true), 1);
});

test('the music ducks under the voice and comes back up, more slowly', () => {
  const d = new Ducker(RATE);
  near(run(d, 2, true, false), STUDY_MIX.quiet);
  near(run(d, 1, true, true), STUDY_MIX.speaking);
  assert.ok(run(d, 0.12, true, false) < (STUDY_MIX.speaking + STUDY_MIX.quiet) / 2, 'still low shortly after the voice stops');
  near(run(d, 4, true, false), STUDY_MIX.quiet);
  near(run(d, 5, false, false), 1);
});

test('the engine ducks while a voice is on the vocal bus', () => {
  const engine = new Engine();
  engine.study = true;
  const talk: Voice = { start: 0, bus: 'vocal', render: () => true };
  engine.add(talk);
  engine.renderToWav('/dev/null', 1);
  near(engine.ducking, STUDY_MIX.speaking);
  engine.cut('vocal');
  engine.renderToWav('/dev/null', 4);
  near(engine.ducking, STUDY_MIX.quiet);
});
