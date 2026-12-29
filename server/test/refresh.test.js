import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRefresh, scanDue, updateCheckDue } from '../src/security/refresh.js';

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;

function setup(env, { scans = {}, updates = {}, available = true } = {}) {
  const calls = { scan: [], check: [] };
  const targets = ['a', 'b', 'c'].map((id) => ({ imageId: id, refs: [`${id}:1`], digests: [], containers: [id] }));
  const ctx = {
    targets: { imageTargets: async () => [...targets, { imageId: 'untagged', refs: [], digests: [], containers: ['u'] }] },
    scanner: {
      info: async () => ({ available }),
      summary: (id) => scans[id] || { status: 'never' },
      scan: (id, o) => { calls.scan.push([id, o.lineage]); return true; },
    },
    updates: { get: (id) => updates[id] || null, check: (id, t) => { calls.check.push([id, t.ref]); return true; } },
  };
  return { calls, refresh: createRefresh(ctx, { env, now: () => NOW }) };
}

test('images are due by the age of their own scan, not by how long Captain has run', () => {
  assert.equal(scanDue({ status: 'never' }, HOUR, NOW), true);
  assert.equal(scanDue({ status: 'done', scannedAt: NOW - 25 * HOUR }, 24 * HOUR, NOW), true);
  assert.equal(scanDue({ status: 'done', scannedAt: NOW - 23 * HOUR }, 24 * HOUR, NOW), false);
  assert.equal(scanDue({ status: 'scanning', scannedAt: 1 }, HOUR, NOW), false);
  assert.equal(scanDue({ status: 'error', scannedAt: 1, triedAt: NOW - HOUR / 2 }, HOUR, NOW), false, 'a failing image is not tried at every tick');
  assert.equal(updateCheckDue({ status: 'done', ref: 'a:1', checkedAt: NOW - HOUR }, 'a:1', 24 * HOUR, NOW), false);
  assert.equal(updateCheckDue({ status: 'done', ref: 'a:1', checkedAt: NOW - HOUR }, 'a:2', 24 * HOUR, NOW), true);
  assert.equal(updateCheckDue({ status: 'checking' }, 'a:1', HOUR, NOW), false);
});

test('a scheduled scan does scan again what was scanned before', async () => {
  const { calls, refresh } = setup({ SCAN_INTERVAL_HOURS: '24', IMAGE_UPDATE_CHECK_HOURS: '0' }, {
    scans: { a: { status: 'done', scannedAt: NOW - 48 * HOUR }, b: { status: 'done', scannedAt: NOW - HOUR } },
  });
  assert.deepEqual(await refresh.tick(), { scans: 3, checks: 0 });
  assert.deepEqual(calls.scan, [['a', ['a']], ['c', ['c']], ['untagged', ['u']]]);
});

test('by default images are scanned and checked for updates once a day', async () => {
  const { calls, refresh } = setup({}, { scans: { a: { status: 'done', scannedAt: NOW - HOUR }, b: { status: 'done', scannedAt: NOW - 25 * HOUR } }, updates: { a: { status: 'done', ref: 'a:1', checkedAt: NOW - HOUR }, b: { status: 'error', ref: 'b:1', checkedAt: NOW - 25 * HOUR } } });
  await refresh.tick();
  assert.deepEqual([calls.scan.map(([id]) => id), calls.check], [['b', 'c', 'untagged'], [['b', 'b:1'], ['c', 'c:1']]]);
});

test('0 turns both off, and without the scanner only updates are checked', async () => {
  const off = setup({ SCAN_INTERVAL_HOURS: '0', IMAGE_UPDATE_CHECK_HOURS: '0' });
  assert.deepEqual(await off.refresh.tick(), { scans: 0, checks: 0 });
  const noTrivy = setup({ SCAN_INTERVAL_HOURS: '1' }, { available: false });
  assert.deepEqual(await noTrivy.refresh.tick(), { scans: 0, checks: 3 });
});
