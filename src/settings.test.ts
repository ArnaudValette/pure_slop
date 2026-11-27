import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Store, sanitize } from './settings.ts';

const dir = mkdtempSync(join(tmpdir(), 'settings-'));
after(() => rmSync(dir, { recursive: true }));

test('the permission mode survives a restart', () => {
  const file = join(dir, 'settings.json');
  const first = new Store(file);
  assert.equal(first.now.permissionMode, 'default');
  first.set('permissionMode', 'acceptEdits');
  first.flush();
  assert.equal(new Store(file).now.permissionMode, 'acceptEdits');
});

test('the old soft switch becomes the soft mood', () => {
  assert.equal(sanitize({ soft: true }).mood, 'soft');
  assert.equal(sanitize({ soft: true, mood: 'focus' }).mood, 'focus');
  assert.equal(sanitize({ mood: 'sleepy' }).mood, 'energetic');
});

test('bypass and unknown modes are never read back from the file', () => {
  for (const permissionMode of ['bypassPermissions', 'yolo', 3]) {
    assert.equal(sanitize({ permissionMode }).permissionMode, 'default');
  }
});
