import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createActionLog } from '../src/core/actions.js';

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
