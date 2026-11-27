import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { CodeBoard, findFile } from './board.ts';

// a small project of its own: one long file, two with similar names, one secret, one way out
const dir = mkdtempSync(join(tmpdir(), 'board-'));
const outside = mkdtempSync(join(tmpdir(), 'board-outside-'));
const numbered = Array.from({ length: 100 }, (_, i) => `line number ${i + 1}`).join('\n') + '\n';
writeFileSync(join(dir, 'long.txt'), numbered);
writeFileSync(join(dir, 'alpha.ts'), 'a\n');
writeFileSync(join(dir, 'alpha.test.ts'), 'a\n');
writeFileSync(join(dir, '.gitignore'), '.env\n');
writeFileSync(join(dir, '.env'), 'SECRET=1\n');
writeFileSync(join(outside, 'private.txt'), 'private\n');
symlinkSync(join(outside, 'private.txt'), join(dir, 'way-out'));
execFileSync('git', ['init', '-q'], { cwd: dir });
after(() => { rmSync(dir, { recursive: true }); rmSync(outside, { recursive: true }); });

const plain = (rows: string[]) => rows.map((r) => r.replace(/\x1b\[[0-9;]*m/g, ''));

test('finds a file by exact or partial path', async () => {
  assert.equal(await findFile(dir, './alpha.ts'), 'alpha.ts');
  assert.equal(await findFile(dir, 'long'), 'long.txt');
});

test('refuses ambiguous, ignored and unknown names', async () => {
  await assert.rejects(findFile(dir, 'alpha'), /matches 2 files/);
  await assert.rejects(findFile(dir, '.env'), /no project file/);
  await assert.rejects(findFile(dir, '../private.txt'), /no project file/);
});

test('refuses a link that leaves the project', async () => {
  await assert.rejects(new CodeBoard(dir).show('way-out'), /outside the project/);
});

test('spotlights a range and scrolls to it', async () => {
  const board = new CodeBoard(dir);
  const shown = await board.show('long.txt', { from: 60, to: 62 }, 'look here');
  assert.deepEqual(shown, { path: 'long.txt', from: 60, to: 62, total: 100 });
  const screen = plain(board.render(100, 12, ''));
  assert.match(screen[0], /CODE\s+look here/);
  assert.deepEqual(screen.filter((r) => r.includes('▶ ') && r.includes('line number')).length, 3);
  assert.ok(screen.some((r) => r.includes('line number 58')), 'a little context above');
});

test('spotlights by text, and clamps the end of a range', async () => {
  const board = new CodeBoard(dir);
  assert.equal((await board.show('long.txt', { search: 'number 42' })).from, 42);
  assert.equal((await board.show('long.txt', { from: 99, to: 500 })).to, 100);
});

test('a refused request leaves the board as it was', async () => {
  const board = new CodeBoard(dir);
  await board.show('long.txt', { from: 3 });
  await assert.rejects(board.show('long.txt', { from: 101 }), /only 100 lines/);
  await assert.rejects(board.show('long.txt', { search: 'nowhere' }), /is not in/);
  assert.equal(board.current?.path, 'long.txt');
  assert.equal(board.files.length, 1);
});

const drawing = { title: 'slope', lines: ['f(x)  = x²', "f'(x) = 2x", '┌───┐ ──▶ ┌───┐'] };

test('shows a drawing, revealing and spotlighting its lines', async () => {
  const board = new CodeBoard(dir);
  assert.deepEqual(board.showSketch({ ...drawing, reveal: 2, search: "f'" }, 'derive'), { path: '~ slope', from: 2, to: 2, total: 3 });
  const screen = plain(board.render(100, 12, ''));
  assert.match(screen[0], /BOARD\s+derive/);
  assert.ok(screen.some((r) => r.includes('▶') && r.includes("f'(x) = 2x")));
  assert.ok(!screen.some((r) => r.includes('──▶')), 'hidden until revealed');
  assert.ok(!screen.some((r) => /\d\s+f\(x\)/.test(r)), 'no line numbers');
  board.showSketch(drawing);
  await board.refresh();
  assert.equal(board.files.length, 1);
  assert.equal(board.current?.rows.length, 3);
});

test('refuses a drawing that would not line up, or a spot on a hidden line', () => {
  const board = new CodeBoard(dir);
  const bad = (lines: string[]) => () => board.locateSketch({ title: 't', lines });
  assert.throws(bad(['ok 🎉']), /not one cell wide \(U\+1F389\)/);
  assert.throws(bad(['x\ty']), /not one cell wide/);
  assert.throws(bad(['漢']), /not one cell wide/);
  assert.throws(bad(['x'.repeat(71)]), /71 columns/);
  assert.throws(bad(['a\nb']), /line break/);
  assert.throws(bad([]), /no lines/);
  assert.throws(() => board.locateSketch({ ...drawing, reveal: 1, from: 2 }), /only 1 lines/);
  assert.doesNotThrow(bad(['∑ ∫ √ π ≤ → ↔ ⇒ α β x₁ x² ½ ├─┤']));
});

test('keeps every file shown, and re-reads them on refresh', async () => {
  const board = new CodeBoard(dir);
  await board.show('long.txt');
  await board.show('alpha.ts');
  await board.show('long.txt', { from: 2 });
  assert.deepEqual(board.files.map((f) => f.path), ['long.txt', 'alpha.ts']);
  writeFileSync(join(dir, 'alpha.ts'), 'a\nb\n');
  await board.refresh();
  assert.equal(board.files[1].rows.length, 2);
});
