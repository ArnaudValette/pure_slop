import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { autoUpdate } from './update.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

function commit(repo: string, file: string) {
  writeFileSync(join(repo, file), file);
  git(repo, 'add', file);
  git(repo, 'commit', '-qm', file);
}

function repos() {
  const dir = mkdtempSync(join(tmpdir(), 'dj-update-'));
  const remote = join(dir, 'remote');
  const local = join(dir, 'local');
  git(dir, 'init', '-qb', 'main', remote);
  commit(remote, 'one');
  git(dir, 'clone', '-q', remote, local);
  return { remote, local, head: () => git(local, 'rev-parse', 'HEAD') };
}

test('fast-forwards once, then stays quiet', () => {
  const { remote, local, head } = repos();
  commit(remote, 'two');
  assert.equal(autoUpdate(local, remote, () => {}).updated, true);
  assert.equal(head(), git(remote, 'rev-parse', 'HEAD'));
  assert.deepEqual(autoUpdate(local, remote, () => {}), { updated: false });
});

test('leaves uncommitted and diverged work alone', () => {
  const { remote, local, head } = repos();
  commit(remote, 'two');
  const before = head();
  writeFileSync(join(local, 'one'), 'edited');
  assert.match(autoUpdate(local, remote, () => {}).message!, /uncommitted/);
  assert.equal(head(), before);
  git(local, 'checkout', '-q', 'one');
  commit(local, 'mine');
  assert.match(autoUpdate(local, remote, () => {}).message!, /diverged/);
});

test('rolls back when the build fails, and survives an unreachable remote', () => {
  const { remote, local, head } = repos();
  commit(remote, 'two');
  const before = head();
  const broken = () => {
    throw new Error('boom');
  };
  assert.match(autoUpdate(local, remote, broken).message!, /failed to build/);
  assert.equal(head(), before);
  assert.match(autoUpdate(local, remote + '-gone', broken).message!, /reach/);
});
