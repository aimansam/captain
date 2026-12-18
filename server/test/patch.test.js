import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appPatchBlockedReason, appPatchOffer, copaArgs, createPatcher, patchPlan, patchedRef, patchedTag, tmpdirFix } from '../src/patching/patch.js';
import { canonicalRef } from '../src/patching/refs.js';
import { readState } from '../src/core/db.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'captain-patch-'));

const scan = (extra = {}) => ({
  status: 'done', os: { family: 'alpine', name: '3.20.3' },
  byKind: { os: { total: 10, fixable: 6 }, app: { total: 2, fixable: 1 } }, ...extra,
});

test('patchPlan: names the copy <tag>-patched and refuses what copa cannot do', () => {
  assert.deepEqual(patchPlan({ ref: 'redis:7-alpine', scan: scan() }),
    { ok: true, input: 'redis:7-alpine', tag: '7-alpine-patched', output: 'redis:7-alpine-patched', fixable: 6 });
  assert.deepEqual(patchPlan({ ref: 'simple-app-app', scan: scan() }),
    { ok: true, input: 'simple-app-app:latest', tag: 'latest-patched', output: 'simple-app-app:latest-patched', fixable: 6 },
    'untagged local images get an explicit latest tag for copa');
  assert.equal(patchPlan({ ref: 'ghcr.io/org/app:1.2-patched', scan: scan() }).output, 'ghcr.io/org/app:1.2-patched', 'patching again keeps the name');
  const no = (ref, s) => patchPlan({ ref, scan: s });
  assert.match(no(null, scan()).reason, /no tag/);
  assert.match(no(`redis@sha256:${'a'.repeat(64)}`, scan()).reason, /by tag/);
  assert.match(no('redis:7', { status: 'never' }).reason, /Scan the image first/);
  assert.match(no('distroless:1', scan({ os: null })).reason, /base system/);
  assert.match(no('x:1', scan({ os: { family: 'windows' } })).reason, /can't patch windows/);
  assert.match(no('x:1', scan({ byKind: { os: { fixable: 0 }, app: { fixable: 3 } } })).reason, /app libraries/);
  assert.match(no('x:1', scan({ byKind: { os: { fixable: 0 }, app: { fixable: 0 } } })).reason, /No system package/);
  assert.match(no('bad ref:tag', scan()).reason, /cannot be patched safely/);
  assert.equal(patchPlan({ ref: 'localhost:5000/app', scan: scan() }).output, 'localhost:5000/app:latest-patched');
});

test('patched refs and long tags keep a valid -patched suffix', () => {
  const tag = patchedTag('a'.repeat(128));
  assert.equal(tag.length, 128);
  assert.ok(tag.endsWith('-patched'));
  assert.equal(patchedTag('latest-patched'), 'latest-patched');
  assert.equal(patchedRef('redis:7-alpine'), 'redis:7-alpine-patched');
  assert.equal(patchedRef('localhost:5000/app'), 'localhost:5000/app:latest-patched');
  assert.equal(patchedRef(`repo/app@sha256:${'a'.repeat(64)}`), 'repo/app:latest-patched');
});

test('copaArgs passes a BuildKit address only when set', () => {
  const plan = patchPlan({ ref: 'nginx:1.27-alpine', scan: scan() });
  assert.deepEqual(copaArgs(plan), ['patch', '-i', 'nginx:1.27-alpine', '-t', '1.27-alpine-patched', '--timeout', '15m']);
  assert.deepEqual(copaArgs({ ...plan, copaInput: 'nginx:prep' })[2], 'nginx:prep', 'a prepared base image is patched instead');
  assert.deepEqual(copaArgs(plan, { addr: 'tcp://buildkit:1234' }).slice(-2), ['--addr', 'tcp://buildkit:1234']);
});

test('canonicalRef adds the implicit latest tag so applied tags match Docker RepoTags', () => {
  assert.equal(canonicalRef('dividectf-bluebox'), 'dividectf-bluebox:latest');
  assert.equal(canonicalRef('dividectf-bluebox:latest'), 'dividectf-bluebox:latest');
  assert.equal(canonicalRef('localhost:5000/app'), 'localhost:5000/app:latest');
  assert.equal(canonicalRef('redis:7-alpine'), 'redis:7-alpine');
  assert.equal(canonicalRef(`repo/app@sha256:${'a'.repeat(64)}`), `repo/app@sha256:${'a'.repeat(64)}`);
});

test('appPatchOffer names the app-patched copy and rejects what cannot be built', () => {
  const detail = { vulns: [
    { id: 'CVE-1', pkg: 'express', kind: 'app', type: 'node-pkg', target: 'app/node_modules/express/package.json', installed: '4.17.0', fixed: '4.19.2', severity: 'HIGH' },
    { id: 'CVE-2', pkg: 'openssl', kind: 'os', type: 'debian', installed: '1.1.1', fixed: '1.1.1w', severity: 'HIGH' },
    { id: 'CVE-3', pkg: 'stdlib', kind: 'app', type: 'gobinary', target: 'bin/app', installed: '1.21', fixed: '1.22', severity: 'HIGH' },
  ] };
  assert.deepEqual(appPatchOffer('acme/app:1.2', detail), {
    ok: true, output: 'acme/app:1.2-patched', fixable: 1, packages: 1,
  });
  assert.equal(appPatchOffer('acme/app:1.2', { vulns: [detail.vulns[1]] }), null, 'os-only findings have no app patch');
  assert.equal(appPatchOffer('acme/app:1.2', { vulns: [detail.vulns[2]] }), null, 'compiled go libs have no command');
  assert.equal(appPatchOffer(`acme/app@sha256:${'a'.repeat(64)}`, detail), null, 'digest refs cannot be retagged');
  assert.match(appPatchBlockedReason({ ...detail, nodeVersion: '16.13.1' }), /Node 16\.13\.1.*Node 20 or newer/);
  assert.equal(appPatchOffer('acme/app:1.2', { ...detail, nodeVersion: '16.13.1' }), null, 'old Node runtimes cannot run fixed app releases');
  assert.ok(appPatchOffer('acme/app:1.2', { ...detail, nodeVersion: '22.23.5' }), 'modern Node images stay patchable');
  const scanned = {
    ...detail,
    packages: [{
      kind: 'app', pkg: 'express', target: 'app/node_modules/express/package.json', actionable: false, upgrade: { command: 'npm install express@4.19.2' },
    }],
  };
  assert.equal(appPatchOffer('acme/app:1.2', scanned), null, 'scanner-marked non-actionable app fixes are not offered');
});

test('tmpdirFix detects custom image TMPDIR paths that package scripts need', () => {
  assert.equal(tmpdirFix(['PATH=/bin', 'TMPDIR=/run/plex-temp']), '/run/plex-temp');
  assert.equal(tmpdirFix(['TMPDIR=/opt/app/tmp']), '/opt/app/tmp');
  assert.equal(tmpdirFix(['TMPDIR=/tmp']), null);
  assert.equal(tmpdirFix(['TMPDIR=/var/tmp']), null);
  assert.equal(tmpdirFix(['TMPDIR=/']), null);
  assert.equal(tmpdirFix(['TMPDIR=relative/path']), null);
  assert.equal(tmpdirFix(['TMPDIR=/run/a b']), null);
  assert.equal(tmpdirFix([]), null);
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

  const withOutput = createPatcher({
    start: async () => 'j2',
    jobStatus: () => ({ status: 'failed', output: 'time="x" level=error msg="failed to solve: object required"\n' }),
    resolve: async () => 'x', scan: () => assert.fail('no scan'), pollMs: 2,
  });
  await withOutput.start('sha256:src2', patchPlan({ ref: 'redis:7', scan: scan() }));
  for (let i = 0; i < 100 && withOutput.get('sha256:src2').status === 'running'; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.match(withOutput.get('sha256:src2').error, /failed to solve: object required/);

  const full = createPatcher({
    start: async () => 'j3',
    jobStatus: () => ({ status: 'failed', output: 'failed to solve: write /tmp/x: no space left on device\n' }),
    resolve: async () => 'x', scan: () => assert.fail('no scan'), pollMs: 2,
  });
  await full.start('sha256:src3', patchPlan({ ref: 'redis:7', scan: scan() }));
  for (let i = 0; i < 100 && full.get('sha256:src3').status === 'running'; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.match(full.get('sha256:src3').error, /Docker storage is full/);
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
  const kept = readState(dir, 'patches.json');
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

test('patcher: startAll queues patches one at a time and skips images already patching', async () => {
  const jobs = new Map();
  const started = [];
  const scanned = [];
  const p = createPatcher({
    start: async (plan) => {
      const id = `j${started.length + 1}`;
      started.push(plan.input);
      jobs.set(id, { status: 'running' });
      return id;
    },
    jobStatus: (id) => jobs.get(id),
    resolve: async (ref) => `sha256:${ref.length}`,
    scan: (id) => scanned.push(id),
    pollMs: 2,
  });
  const plan = (ref) => patchPlan({ ref, scan: scan() });
  const items = [
    { imageId: 'sha256:one', plan: plan('redis:7-alpine') },
    { imageId: 'sha256:two', plan: plan('nginx:1.27-alpine') },
  ];
  assert.equal(p.startAll(items), 2);
  assert.equal(p.get('sha256:one').status, 'queued');
  assert.equal(p.get('sha256:two').status, 'queued');
  assert.equal(p.startAll(items), 0, 'already queued or running images are skipped');

  for (let i = 0; i < 100 && p.get('sha256:one').status !== 'running'; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal(p.get('sha256:one').status, 'running');
  assert.equal(p.get('sha256:two').status, 'queued');
  assert.deepEqual(started, ['redis:7-alpine'], 'only the first patch runs at a time');
  assert.equal(p.progress()['sha256:one'].status, 'running');

  jobs.get('j1').status = 'done';
  for (let i = 0; i < 100 && p.get('sha256:two').status !== 'running'; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal(p.get('sha256:one').status, 'done');
  assert.equal(p.get('sha256:two').status, 'running');
  assert.deepEqual(started, ['redis:7-alpine', 'nginx:1.27-alpine']);

  jobs.get('j2').status = 'done';
  for (let i = 0; i < 100 && p.get('sha256:two').status !== 'done'; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal(p.get('sha256:two').status, 'done');
  assert.deepEqual(scanned, ['sha256:22', 'sha256:25']);
});

test('patcher: runs onDone after a patch marked to apply, and records apply errors', async () => {
  const jobs = new Map();
  const applied = [];
  const cleaned = [];
  const p = createPatcher({
    start: async () => { const id = `j${jobs.size + 1}`; jobs.set(id, { status: 'done' }); return id; },
    jobStatus: (id) => jobs.get(id),
    resolve: async (ref) => `sha256:${ref.length}`,
    scan: () => {},
    onDone: async (imageId) => { applied.push(imageId); },
    cleanup: async (plan) => { cleaned.push(plan.input); },
    pollMs: 2,
  });
  await p.start('sha256:src', patchPlan({ ref: 'redis:7-alpine', scan: scan() }), { apply: true });
  for (let i = 0; i < 100 && p.get('sha256:src').status !== 'done'; i += 1) await new Promise((r) => setTimeout(r, 5));
  const entry = p.get('sha256:src');
  assert.deepEqual(applied, ['sha256:src']);
  assert.deepEqual(cleaned, ['redis:7-alpine']);
  assert.equal(entry.apply, true);
  assert.equal(entry.applyDone, true);
  assert.equal(entry.applyError, null);

  const failed = createPatcher({
    start: async () => 'j', jobStatus: () => ({ status: 'done' }), resolve: async () => 'sha256:x', scan: () => {},
    onDone: async () => { throw new Error('no compose files'); }, pollMs: 2,
  });
  await failed.start('sha256:src2', patchPlan({ ref: 'nginx:1.27-alpine', scan: scan() }), { apply: true });
  for (let i = 0; i < 100 && failed.get('sha256:src2').status !== 'done'; i += 1) await new Promise((r) => setTimeout(r, 5));
  const bad = failed.get('sha256:src2');
  assert.equal(bad.status, 'done');
  assert.equal(bad.applyDone, false);
  assert.match(bad.applyError, /no compose files/);
});

test('patcher: runs onDone even without apply, without marking it applied', async () => {
  const calls = [];
  const p = createPatcher({
    start: async () => 'j', jobStatus: () => ({ status: 'done' }),
    resolve: async () => `sha256:${'b'.repeat(64)}`, scan: () => {},
    onDone: async (imageId, entry) => { calls.push([imageId, entry.apply]); },
    pollMs: 2,
  });
  await p.start('sha256:src', patchPlan({ ref: 'redis:7-alpine', scan: scan() }), { apply: false });
  for (let i = 0; i < 100 && p.get('sha256:src').status !== 'done'; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(calls, [['sha256:src', false]]);
  assert.equal(p.get('sha256:src').applyDone, false);
  assert.equal(p.get('sha256:src').applyError, null);
});

test('patcher: a queued patch interrupted by restart is marked failed', async () => {
  const dir = tmp();
  const jobs = new Map();
  const p = createPatcher({
    start: async () => { const id = `j${jobs.size + 1}`; jobs.set(id, { status: 'running' }); return id; },
    jobStatus: (id) => jobs.get(id), resolve: async () => 'x', scan: () => {}, pollMs: 20, dataDir: dir,
  });
  const plan = (ref) => patchPlan({ ref, scan: scan() });
  p.startAll([
    { imageId: 'sha256:one', plan: plan('redis:7-alpine') },
    { imageId: 'sha256:two', plan: plan('nginx:1.27-alpine') },
  ]);
  assert.equal(p.get('sha256:two').status, 'queued');
  const again = createPatcher({
    start: async () => 'x', jobStatus: () => ({}), resolve: async () => 'x', scan: () => {}, dataDir: dir,
  });
  assert.equal(again.get('sha256:one').status, 'failed');
  assert.equal(again.get('sha256:two').status, 'failed');
  assert.match(again.get('sha256:two').error, /before the patch started/);
  for (const job of jobs.values()) job.status = 'done';
});
