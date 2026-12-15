import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAutoUpdater, projectsOf } from '../src/autoupdate.js';

const user = (name, project, extra = {}) => ({ name, project, rebuildable: true, self: false, ...extra });
const TARGETS = [
  { imageId: 'a', tags: ['grafana/grafana:11'], users: [user('grafana', 'monitoring')] },
  { imageId: 'b', tags: ['redis:7'], users: [user('cache', 'shop'), user('cache2', 'shop')] },
  { imageId: 'c', tags: ['postgres:16'], users: [user('db', 'shop')] },
  { imageId: 'd', tags: ['nginx:1'], users: [user('proxy', null)] },
  { imageId: 'e', tags: ['app:1'], users: [user('app', 'far', { rebuildable: false })] },
  { imageId: 'f', tags: ['captain:latest'], users: [user('captain', 'captain', { self: true })] },
];
const UPDATES = {
  a: { status: 'done', ref: 'grafana/grafana:11', newerBuild: true },
  b: { status: 'done', ref: 'redis:7', newerBuild: true },
  c: { status: 'done', ref: 'postgres:16', newerBuild: false, candidates: { major: '17' } },
  d: { status: 'done', ref: 'nginx:1', newerBuild: true },
  e: { status: 'done', ref: 'app:1', newerBuild: true },
  f: { status: 'done', ref: 'captain:latest', newerBuild: true },
};

function fakes({ jobsFail = [] } = {}) {
  const calls = [];
  let checks = 0;
  const jobs = new Map();
  return {
    calls,
    checks: () => checks,
    deps: {
      listTargets: async () => TARGETS,
      updateOf: (id) => UPDATES[id] || null,
      checkAll: async () => { checks += 1; },
      rebuild: async (project) => {
        calls.push(project);
        const id = `job-${calls.length}`;
        jobs.set(id, { status: 'running', project });
        setTimeout(() => { jobs.get(id).status = jobsFail.includes(project) ? 'failed' : 'done'; }, 5);
        return id;
      },
      jobStatus: (id) => jobs.get(id),
      pollMs: 2,
    },
  };
}

const until = async (fn) => {
  for (let i = 0; i < 200; i += 1) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('timed out');
};

test('projectsOf: newer builds per compose project, and which Captain may recreate', () => {
  const p = projectsOf(TARGETS, (id) => UPDATES[id]);
  assert.deepEqual(p.map((x) => x.project), ['captain', 'far', 'monitoring', 'shop']);
  const shop = p.find((x) => x.project === 'shop');
  assert.deepEqual(shop.updates, ['redis:7']); // postgres only has a major version: not a newer build
  assert.deepEqual(shop.containers, ['cache', 'cache2', 'db']);
  assert.equal(shop.eligible, true);
  assert.equal(p.find((x) => x.project === 'far').eligible, false);
  assert.equal(p.find((x) => x.project === 'captain').eligible, false);
});

test('updateAll recreates eligible projects one at a time and records the run', async () => {
  const f = fakes({ jobsFail: ['shop'] });
  const a = createAutoUpdater({ dataDir: null, ...f.deps });
  const r = await a.updateAll();
  assert.deepEqual(r, { started: true, projects: ['monitoring', 'shop'] });
  await assert.rejects(a.updateAll(), /already running/);
  await until(() => !a.running());
  assert.deepEqual(f.calls, ['monitoring', 'shop']);
  const o = await a.overview();
  assert.equal(o.history.length, 1);
  assert.deepEqual(o.history[0].items.map((i) => [i.project, i.status]), [['monitoring', 'done'], ['shop', 'failed']]);
  assert.equal(o.history[0].source, 'manual');
});

test('read-only: updateAll is refused and the schedule never runs', async () => {
  const f = fakes();
  const a = createAutoUpdater({ dataDir: null, ...f.deps, allowed: false });
  await assert.rejects(a.updateAll(), (e) => e.status === 403);
  a.configure({ project: 'shop', auto: true });
  assert.equal(await a.autoRun(), null);
  assert.equal((await a.overview()).nextRun, null);
  assert.deepEqual(f.calls, []);
});

test('auto: opt-in only, waits a full interval, checks first, then updates', async () => {
  let t = 1_000_000;
  const f = fakes();
  const a = createAutoUpdater({ dataDir: null, ...f.deps, now: () => t });
  await a.tick();
  assert.equal(f.checks(), 0, 'nothing opted in: no registry calls');

  a.configure({ project: 'shop', auto: true });
  a.configure({ project: 'far', auto: true }); // not recreatable: skipped
  await a.tick();
  assert.equal(f.checks(), 0, 'switching on does not run straight away');

  t += 24 * 3_600_000;
  await a.tick();
  assert.equal(f.checks(), 1);
  assert.deepEqual(f.calls, ['shop'], 'monitoring has an update but is not opted in');
  const o = await a.overview();
  assert.equal(o.history[0].source, 'auto');
  assert.equal(o.nextRun, t + 24 * 3_600_000);
  assert.equal(o.projects.find((p) => p.project === 'shop').auto, true);
});

test('settings persist; bad input is refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-au-'));
  const a = createAutoUpdater({ dataDir: dir, ...fakes().deps });
  a.configure({ project: 'shop', auto: true });
  a.configure({ intervalHours: 6 });
  assert.throws(() => a.configure({ intervalHours: 1 }), /interval/);
  assert.throws(() => a.configure({ project: '../etc', auto: true }), /project/);
  const b = createAutoUpdater({ dataDir: dir, ...fakes().deps });
  const s = b.configure({});
  assert.deepEqual(s.projects, ['shop']);
  assert.equal(s.intervalHours, 6);
  b.configure({ project: 'shop', auto: false });
  assert.equal(b.configure({}).nextRun, null, 'last project off: schedule stops');
  fs.rmSync(dir, { recursive: true });
});
