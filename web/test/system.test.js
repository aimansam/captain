import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actionLabel, activityCounts, backupSummary, diskParts, filterActivity } from '../src/system.js';

const items = [
  { kind: 'patch', status: 'done' },
  { kind: 'apply', status: 'failed' },
  { kind: 'compose-edit', status: 'done' },
  { kind: 'update', status: 'running' },
  { kind: 'cleanup', status: 'done' },
];

test('activity: groups and the failed filter', () => {
  assert.deepEqual(activityCounts(items), { all: 5, deploy: 1, patch: 2, compose: 1, containers: 0, cleanup: 1, settings: 0, failed: 1 });
  assert.deepEqual(filterActivity(items, 'failed').map((a) => a.kind), ['apply']);
  assert.equal(filterActivity(items, 'nope').length, 5, 'an unknown filter shows everything');
  const settings = [{ kind: 'settings' }, { kind: 'captain-settings' }, { kind: 'user' }, { kind: 'container' }, { kind: 'self-update-settings' }];
  const n = activityCounts(settings);
  assert.deepEqual([n.settings, n.containers, n.deploy], [3, 1, 1]);
});

test('an action’s kind in words', () => {
  assert.equal(actionLabel('compose-create'), 'New project');
  assert.equal(actionLabel('patch'), 'Patch');
  assert.equal(actionLabel('some-new-kind'), 'Some new kind');
  assert.equal(actionLabel(undefined), 'Action');
});

test('disk parts: largest first, empty ones left out, shares add up', () => {
  const parts = diskParts({ images: 6, volumes: 3, containers: 0, buildCache: 1 });
  assert.deepEqual(parts.map((p) => p.key), ['images', 'volumes', 'buildCache']);
  assert.ok(Math.abs(parts.reduce((n, p) => n + p.share, 0) - 1) < 1e-9);
  assert.deepEqual(diskParts(null), []);
});

test('backup summary: what a backup holds, and files it would ignore', () => {
  const s = backupSummary(JSON.stringify({
    format: 'captain-backup', version: 1, createdAt: '2026-12-01T10:00:00Z',
    files: { 'action-history.json': [1, 2, 3], 'deploys.json': { a: 1 }, 'secrets.json': {} },
  }));
  assert.equal(s.ok, true);
  assert.deepEqual(s.files.map((f) => [f.name, f.items]), [['action-history.json', 3], ['deploys.json', 1]]);
  assert.deepEqual(s.ignored, ['secrets.json']);
});

test('backup summary: refuses what is not a version 1 Captain backup', () => {
  assert.match(backupSummary('{').error, /JSON/);
  assert.match(backupSummary('{"format":"x"}').error, /Captain backup/);
  assert.match(backupSummary('{"format":"captain-backup","version":2}').error, /version 2/);
  assert.match(backupSummary('{"format":"captain-backup","version":1,"files":{"x.json":1}}').error, /no state/);
});
