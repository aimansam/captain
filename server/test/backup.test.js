import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBackupStore } from '../src/core/backup.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'captain-backup-'));

test('backup exports allowlisted state and restore writes it atomically', () => {
  const src = tmp();
  fs.writeFileSync(path.join(src, 'patches.json'), JSON.stringify({ a: { status: 'done' } }));
  fs.writeFileSync(path.join(src, 'login-attempts.json'), JSON.stringify({ secret: true }));
  const store = createBackupStore({ dataDir: src });
  const backup = store.exportState();
  assert.equal(backup.format, 'captain-backup');
  assert.equal(backup.version, 1);
  assert.deepEqual(backup.files['patches.json'], { a: { status: 'done' } });
  assert.equal(backup.files['login-attempts.json'], undefined, 'credentials/attempt logs are not exported');

  const dst = tmp();
  const restored = createBackupStore({ dataDir: dst }).restoreState(backup);
  assert.deepEqual(restored.restored, ['patches.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dst, 'patches.json'), 'utf8')), { a: { status: 'done' } });
  assert.equal(restored.restartRequired, true);
});

test('restore rejects malformed or unsupported backups', () => {
  const store = createBackupStore({ dataDir: tmp() });
  assert.throws(() => store.restoreState(null), /not a Captain backup/);
  assert.throws(() => store.restoreState({ format: 'captain-backup', version: 99, files: {} }), /unsupported/);
  assert.throws(() => store.restoreState({ format: 'captain-backup', version: 1, files: { 'evil.json': {} } }), /no recognised/);
});
