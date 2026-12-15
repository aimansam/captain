import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copaArgs, createPatcher, patchPlan } from '../src/patch.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'captain-patch-'));

const scan = (extra = {}) => ({
  status: 'done', os: { family: 'alpine', name: '3.20.3' },
  byKind: { os: { total: 10, fixable: 6 }, app: { total: 2, fixable: 1 } }, ...extra,
});

test('patchPlan: names the copy <tag>-patched and refuses what copa cannot do', () => {
  assert.deepEqual(patchPlan({ ref: 'redis:7-alpine', scan: scan() }),
    { ok: true, input: 'redis:7-alpine', tag: '7-alpine-patched', output: 'redis:7-alpine-patched', fixable: 6 });
  assert.equal(patchPlan({ ref: 'ghcr.io/org/app:1.2-patched', scan: scan() }).output, 'ghcr.io/org/app:1.2-patched', 'patching again keeps the name');
  const no = (ref, s) => patchPlan({ ref, scan: s });
  assert.match(no(null, scan()).reason, /no tag/);
  assert.match(no(`redis@sha256:${'a'.repeat(64)}`, scan()).reason, /by tag/);
  assert.match(no('redis:7', { status: 'never' }).reason, /Scan the image first/);
  assert.match(no('distroless:1', scan({ os: null })).reason, /base system/);
  assert.match(no('x:1', scan({ os: { family: 'windows' } })).reason, /can't patch windows/);
  assert.match(no('x:1', scan({ byKind: { os: { fixable: 0 }, app: { fixable: 3 } } })).reason, /app libraries/);
  assert.match(no('x:1', scan({ byKind: { os: { fixable: 0 }, app: { fixable: 0 } } })).reason, /No system package/);
});

test('copaArgs passes a BuildKit address only when set', () => {
  const plan = patchPlan({ ref: 'nginx:1.27-alpine', scan: scan() });
  assert.deepEqual(copaArgs(plan), ['patch', '-i', 'nginx:1.27-alpine', '-t', '1.27-alpine-patched', '--timeout', '15m']);
  assert.deepEqual(copaArgs(plan, { addr: 'tcp://buildkit:1234' }).slice(-2), ['--addr', 'tcp://buildkit:1234']);
});

test('patcher: runs the job, finds the patched image and scans it; one at a time per image', async () => {
  const jobs = new Map();
  const scanned = [];
  const p = createPatcher({
    start: async () => { jobs.set('j1', { status: 'running' }); return 'j1'; },
    jobStatus: (id) => jobs.get(id),
    resolve: async (ref) => `sha256:${ref.length}`,
    scan: (id) => scanned.push(id),
    pollMs: 2,
  });
  const plan = patchPlan({ ref: 'redis:7-alpine', scan: scan() });
  assert.deepEqual(await p.start('sha256:src', plan), { jobId: 'j1', output: 'redis:7-alpine-patched' });
  await assert.rejects(p.start('sha256:src', plan), /already being patched/);
  jobs.get('j1').status = 'done';
  for (let i = 0; i < 100 && p.get('sha256:src').status === 'running'; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal(p.get('sha256:src').status, 'done');
  assert.deepEqual(scanned, ['sha256:22']);
  assert.deepEqual([...p.patchedIds()], ['sha256:22']);
});

test('patcher: a failed copa run is reported, not scanned', async () => {
  const p = createPatcher({
    start: async () => 'j', jobStatus: () => ({ status: 'failed' }), resolve: async () => 'x', scan: () => assert.fail('no scan'), pollMs: 2,
  });
  await p.start('sha256:src', patchPlan({ ref: 'redis:7', scan: scan() }));
  for (let i = 0; i < 100 && p.get('sha256:src').status === 'running'; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal(p.get('sha256:src').status, 'failed');
  assert.match(p.get('sha256:src').error, /see the log/);
});

test('patcher: a finished patch and its patched image survive a restart', async () => {
  const dir = tmp();
  const scanned = [];
  const patchedId = `sha256:${'p'.repeat(64)}`;
  const opts = (onScan) => ({
    start: async () => 'j1', jobStatus: () => ({ status: 'done' }),
    resolve: async () => patchedId, scan: onScan, pollMs: 2, dataDir: dir,
  });
  const p = createPatcher(opts((id) => scanned.push(id)));
  await p.start('sha256:src', patchPlan({ ref: 'redis:7-alpine', scan: scan() }));
  for (let i = 0; i < 100 && p.get('sha256:src').status === 'running'; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal(p.get('sha256:src').status, 'done');
  assert.deepEqual(scanned, [patchedId]);

  const again = createPatcher(opts(() => {}));
  assert.equal(again.get('sha256:src').status, 'done');
  assert.equal(again.get('sha256:src').plan.output, 'redis:7-alpine-patched');
  assert.deepEqual([...again.patchedIds()], [patchedId]);
});

test('patcher: loaded patches are capped to the newest entries', () => {
  const dir = tmp();
  const file = path.join(dir, 'patches.json');
  const saved = {};
  for (let i = 0; i < 105; i += 1) {
    saved[`sha256:${String(i).padStart(64, '0')}`] = {
      status: 'done', plan: { ok: true, input: 'redis:7', tag: '7-patched', output: 'redis:7-patched', fixable: 1 },
      jobId: `j${i}`, patchedId: null, startedAt: i, error: null,
    };
  }
  fs.writeFileSync(file, JSON.stringify(saved));
  const p = createPatcher({
    start: async () => 'x', jobStatus: () => ({}), resolve: async () => 'x', scan: () => {}, dataDir: dir,
  });
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(Object.keys(kept).length, 100);
  assert.ok(kept[`sha256:${String(104).padStart(64, '0')}`]);
  assert.equal(p.get(`sha256:${String(0).padStart(64, '0')}`), null);
});

test('patcher: a patch interrupted by a restart is marked failed, not left running', async () => {
  const dir = tmp();
  const job = { status: 'running' };
  const p = createPatcher({
    start: async () => 'j-running', jobStatus: () => job,
    resolve: async () => 'x', scan: () => {}, pollMs: 2, dataDir: dir,
  });
  await p.start('sha256:src', patchPlan({ ref: 'redis:7-alpine', scan: scan() }));
  const again = createPatcher({
    start: async () => 'x', jobStatus: () => ({}), resolve: async () => 'x', scan: () => {}, dataDir: dir,
  });
  assert.equal(again.get('sha256:src').status, 'failed');
  assert.match(again.get('sha256:src').error, /restarted/);
  job.status = 'done'; // let the first patcher's follow loop finish
  for (let i = 0; i < 100 && p.get('sha256:src').status === 'running'; i += 1) await new Promise((r) => setTimeout(r, 5));
});
