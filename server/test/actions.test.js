import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActionLog } from '../src/core/actions.js';
import { getDb } from '../src/core/db.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'captain-actions-'));

test('action log keeps newest entries, updates status and persists', () => {
  const dir = tmp();
  let t = 1_000;
  const log = createActionLog({ dataDir: dir, max: 3, maxAgeDays: 30, now: () => t });
  const a = log.add({ kind: 'update', target: 'shop', status: 'running' });
  t += 10;
  log.update(a.id, { status: 'done', jobId: 'job-1', endedAt: t });
  log.add({ kind: 'patch', target: 'redis:7-patched', status: 'done' });
  log.add({ kind: 'apply', target: 'redis:7', status: 'done' });
  log.add({ kind: 'cleanup', target: 'host', status: 'done' }); // oldest update drops
  assert.equal(log.list().length, 3);
  assert.equal(log.list()[0].kind, 'cleanup');

  const again = createActionLog({ dataDir: dir, max: 3, maxAgeDays: 30, now: () => t });
  assert.deepEqual(again.list().map((i) => i.kind), ['cleanup', 'apply', 'patch']);
  assert.equal(again.max, 3);
  assert.equal(again.maxAgeDays, 30);
});

test('interrupted running actions are marked interrupted on reload', () => {
  const dir = tmp();
  const log = createActionLog({ dataDir: dir, max: 10, maxAgeDays: 30, now: () => 1000 });
  log.add({ kind: 'patch', target: 'nginx-patched', status: 'running' });
  const again = createActionLog({ dataDir: dir, max: 10, maxAgeDays: 30, now: () => 2000 });
  const item = again.list()[0];
  assert.equal(item.status, 'interrupted');
  assert.match(item.error, /restarted/);
});

test('old actions expire by retention days', () => {
  let t = 0;
  const dir = tmp();
  const log = createActionLog({ dataDir: dir, max: 10, maxAgeDays: 2, now: () => t });
  log.add({ kind: 'cleanup', target: 'host', status: 'done' });
  t = 3 * 86_400_000;
  assert.equal(log.list().length, 0);
});

test('repeatable actions with the same key are deduped while active, and persist in SQLite', () => {
  const dir = tmp();
  let t = 1_000;
  const log = createActionLog({ dataDir: dir, max: 10, maxAgeDays: 30, now: () => t });
  const first = log.add({ kind: 'patch', target: 'redis:7-patched', status: 'running', key: 'patch:redis:7' });
  const second = log.add({ kind: 'patch', target: 'redis:7-patched', status: 'running', key: 'patch:redis:7' });
  assert.equal(second.id, first.id);
  assert.equal(second.deduped, true);
  log.update(first.id, { status: 'done', endedAt: t });
  const third = log.add({ kind: 'patch', target: 'redis:7-patched', status: 'running', key: 'patch:redis:7' });
  assert.notEqual(third.id, first.id, 'a finished action does not block a later repeat');
  assert.equal(log.list().length, 2);
  assert.ok(fs.existsSync(path.join(dir, 'captain.db')));

  const reloaded = createActionLog({ dataDir: dir, max: 10, maxAgeDays: 30, now: () => t });
  assert.equal(reloaded.list().length, 2);
  assert.equal(reloaded.list()[0].status, 'interrupted');
});

test('action loading tolerates corrupt rows instead of dropping the history', () => {
  const dir = tmp();
  const log = createActionLog({ dataDir: dir, max: 10, maxAgeDays: 30, now: () => 5000 });
  log.add({ kind: 'patch', target: 'nginx:latest', status: 'done' });
  const db = getDb(dir);
  db.prepare(`INSERT INTO actions (id, kind, target, status, at, data) VALUES (?, ?, ?, ?, ?, ?)`)
    .run('bad-row', 'patch', '', 'done', 4000, '{not-json');
  const reloaded = createActionLog({ dataDir: dir, max: 10, maxAgeDays: 30, now: () => 6000 });
  assert.deepEqual(reloaded.list().map((i) => i.target), ['nginx:latest']);
});
