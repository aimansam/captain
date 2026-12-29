import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDeployHealth, settleHealth } from '../src/deploy/deploy.js';
import { createApply } from '../src/patching/apply.js';
import { createPatchState } from '../src/patching/patch-state.js';
import { isBackupTag } from '../src/patching/refs.js';
import { createImageTargets } from '../src/security/targets.js';
import { createCleanup } from '../src/containers/cleanup.js';

const ORIG = `sha256:${'a'.repeat(64)}`;
const PATCHED = `sha256:${'b'.repeat(64)}`;
const PROJECT_LABEL = 'com.docker.compose.project';

// Captain's waits use unref'd timers; keep the event loop alive while they run here.
let keepAlive;
before(() => { keepAlive = setInterval(() => {}, 1000); });
after(() => clearInterval(keepAlive));

test('a recreated container that already restarted is in a crash loop', () => {
  const since = Date.parse('2026-12-25T10:00:00Z');
  const c = (created, restarts) => ({ Name: '/app-web-1', Created: created, RestartCount: restarts, State: { Status: 'running' } });
  assert.match(evaluateDeployHealth([c('2026-12-25T10:00:05Z', 3)], { since }).reason, /app-web-1 restarted 3 times/);
  assert.equal(evaluateDeployHealth([c('2026-12-25T10:00:05Z', 0)], { since }).status, 'healthy');
  assert.equal(evaluateDeployHealth([c('2026-12-24T10:00:00Z', 7)], { since }).status, 'healthy', 'a container the deploy left alone');
  assert.equal(evaluateDeployHealth([c('2026-12-25T10:00:05Z', 3)]).status, 'healthy', 'no since: restart counts are not judged');
});

// A clock that only moves when the waiter sleeps.
const clock = () => {
  let t = 0;
  return { now: () => t, sleep: async (ms) => { t += ms; } };
};

test('settleHealth waits for the containers to stay up, and fails fast on a crash', async () => {
  const running = [{ Name: '/web', State: { Status: 'running' } }];
  let calls = 0;
  const ok = await settleHealth({ inspect: async () => { calls += 1; return running; }, settleMs: 20_000, pollMs: 2000, ...clock() });
  assert.equal(ok.status, 'healthy');
  assert.equal(calls, 11, 'healthy only after 20s of polling');

  const states = ['running', 'running', 'restarting'];
  const crash = await settleHealth({ inspect: async () => [{ Name: '/web', State: { Status: states.shift() || 'restarting' } }], ...clock() });
  assert.deepEqual([crash.status, crash.reason], ['unhealthy', 'web is restarting']);

  const starting = await settleHealth({
    inspect: async () => [{ Name: '/web', State: { Status: 'running', Health: { Status: 'starting' } } }], timeoutMs: 10_000, ...clock(),
  });
  assert.match(starting.reason, /still starting after 10s/);
  assert.equal((await settleHealth({ inspect: async () => [], empty: 'nothing runs', ...clock() })).reason, 'nothing runs');
});

test('declined patched copies are remembered until switched to on purpose', () => {
  const s = createPatchState({ dataDir: null });
  s.decline(ORIG, PATCHED);
  assert.equal(s.isDeclined(ORIG, PATCHED), true);
  assert.equal(s.isDeclined(ORIG, `sha256:${'c'.repeat(64)}`), false, 'a newer build is a new offer');
  s.undecline(ORIG);
  assert.equal(s.isDeclined(ORIG, PATCHED), false);
});

// A Docker with tags, one compose service app/web and the jobs Captain starts.
function setup({ restarts = 0, state = 'running', lockedRollbacks = 0 } = {}) {
  const tags = new Map([['app:1', ORIG], ['app:1-patched', PATCHED]]);
  const ids = new Set([ORIG, PATCHED]);
  const image = (name) => ({
    inspect: async () => {
      const id = ids.has(name) ? name : tags.get(name);
      if (!id) throw Object.assign(new Error('no such image'), { statusCode: 404 });
      return { Id: id, RepoTags: [...tags].filter(([, v]) => v === id).map(([k]) => k) };
    },
    tag: async ({ repo, tag }) => { tags.set(`${repo}:${tag}`, ids.has(name) ? name : tags.get(name)); },
    remove: async () => { tags.delete(name); },
  });
  const container = () => ({
    Name: '/app-web-1', Created: new Date().toISOString(), RestartCount: restarts, State: { Status: state },
  });
  const docker = {
    getImage: image,
    listContainers: async ({ filters }) => (filters.label[0] === `${PROJECT_LABEL}=app`
      ? [{ Id: 'c1', Labels: { [PROJECT_LABEL]: 'app', 'com.docker.compose.service': 'web' } }] : []),
    getContainer: () => ({ inspect: async () => container() }),
  };
  const jobs = new Map();
  const started = [];
  const updates = [];
  const notes = [];
  let refused = lockedRollbacks;
  const target = {
    imageId: ORIG, refs: ['app:1'], tags: ['app:1'], containers: ['app-web-1'],
    users: [{ name: 'app-web-1', project: 'app', service: 'web', self: false }],
  };
  const patchState = createPatchState({ dataDir: null });
  const ctx = {
    docker, PROJECT_LABEL, patchState,
    httpError: (status, message) => Object.assign(new Error(message), { status }),
    timing: { pollMs: 2, settleMs: 30 },
    targets: {
      imageTargets: async () => [target],
      applyPlan: () => ({
        projects: [{ project: 'app', services: ['web'], containers: ['app-web-1'], self: false, rebuildable: true, dir: '/stacks/app', files: ['/stacks/app/compose.yaml'] }],
        standalone: [],
      }),
    },
    patches: { patcher: { forget: () => {}, get: () => null }, appPatcher: { forget: () => {}, get: () => null } },
    scanner: { info: async () => ({ available: false }), summary: () => ({ status: 'never' }) },
    actionLog: { add: () => ({ id: 'a' }), update: (id, patch) => updates.push({ id, ...patch }) },
    notify: (n) => notes.push(n),
    jobs: {
      healthTimeoutMs: () => 500,
      jobStatus: (id) => jobs.get(id),
      trackedJob: (name, cmds, opts) => {
        if (opts.kind === 'rollback' && refused > 0) {
          refused -= 1;
          throw Object.assign(new Error('Project "app" already has a apply running'), { status: 409 });
        }
        const jobId = `j${jobs.size + 1}`;
        jobs.set(jobId, { status: 'done', startedAt: Date.now() });
        started.push({ name, cmds, ...opts });
        return { jobId, actionId: `act-${jobId}` };
      },
    },
  };
  ctx.apply = createApply(ctx);
  return { ctx, tags, started, updates, notes, patchState };
}

test('a patched copy that crash-loops after the switch is rolled back and not switched in again', async () => {
  const { ctx, tags, started, updates, notes, patchState } = setup({ restarts: 2, lockedRollbacks: 2 });
  const r = await ctx.apply.applyPatchNow({ imageId: ORIG, source: 'app' });
  assert.deepEqual(r.tagged, ['app:1']);
  assert.equal(tags.get('app:1'), PATCHED);
  const outcome = await ctx.apply.awaitSwitch(ORIG);
  assert.equal(outcome.ok, false);
  assert.match(outcome.reason, /restarted 2 times/);
  assert.equal(tags.get('app:1'), ORIG, 'the original image is back on the tag');
  assert.equal(tags.has('app:1-original'), false, 'the backup tag is cleaned up');
  assert.deepEqual(Object.keys(patchState.applied), []);
  assert.equal(patchState.isDeclined(ORIG, PATCHED), true);
  const rollback = started.find((s) => s.kind === 'rollback');
  assert.deepEqual(rollback.locks, ['app'], 'the rollback holds the project lock, retried while busy');
  assert.match(rollback.detail, /health check failed/);
  assert.ok(updates.some((u) => u.id === 'act-j1' && u.status === 'rolled-back'));
  assert.equal(notes[0].type, 'rollback');
});

test('a healthy switch stays, and its check is cleared', async () => {
  const { ctx, tags, started, patchState } = setup();
  await ctx.apply.applyPatchNow({ imageId: ORIG, source: 'app' });
  assert.deepEqual(await ctx.apply.awaitSwitch(ORIG), { ok: true });
  assert.equal(tags.get('app:1'), PATCHED);
  assert.equal(tags.get('app:1-original'), ORIG);
  assert.equal(patchState.applied[ORIG].check, undefined);
  assert.equal(started.filter((s) => s.kind === 'rollback').length, 0);
});

test('a reverted copy is declined, and switching to it on purpose clears that', async () => {
  const { ctx, tags, patchState } = setup();
  await ctx.apply.applyPatchNow({ imageId: ORIG, source: 'app' });
  await ctx.apply.awaitSwitch(ORIG);
  await ctx.apply.revertNow({ imageId: ORIG });
  assert.equal(tags.get('app:1'), ORIG);
  assert.equal(patchState.isDeclined(ORIG, PATCHED), true);
  await ctx.apply.applyPatchNow({ imageId: ORIG, source: 'app' });
  assert.equal(patchState.isDeclined(ORIG, PATCHED), false);
  await ctx.apply.awaitSwitch(ORIG);
});

// A host where a switch retagged app:1 but couldn't recreate the container (its compose folder
// isn't mounted), and the patched copy was then deleted: the container still runs the original,
// which only its backup tag names.
function lostSwitch({ applied = true } = {}) {
  const tags = new Map([['app:1-original', ORIG]]);
  const ids = new Set([ORIG]);
  const removed = [];
  const image = (name) => ({
    inspect: async () => {
      const id = ids.has(name) ? name : tags.get(name);
      if (!id) throw Object.assign(new Error('no such image'), { statusCode: 404 });
      return { Id: id, RepoTags: [...tags].filter(([, v]) => v === id).map(([k]) => k) };
    },
    tag: async ({ repo, tag }) => { tags.set(`${repo}:${tag}`, ids.has(name) ? name : tags.get(name)); },
    remove: async () => { removed.push(name); tags.delete(name); },
  });
  const docker = {
    getImage: image,
    listContainers: async () => [{
      Id: 'c1', Names: ['/app-web-1'], Image: ORIG, ImageID: ORIG, State: 'running',
      Labels: { [PROJECT_LABEL]: 'app', 'com.docker.compose.service': 'web' },
    }],
    listImages: async () => [...ids].map((id) => ({ Id: id, RepoTags: [...tags].filter(([, v]) => v === id).map(([k]) => k), RepoDigests: [] })),
  };
  const patchState = createPatchState({ dataDir: null });
  if (applied) patchState.applied[ORIG] = { source: 'app', patchedId: PATCHED, tags: { 'app:1': ORIG }, projects: ['app'], at: Date.now() };
  const forgotten = [];
  const ctx = {
    docker, PROJECT_LABEL, patchState, isSelf: () => false,
    httpError: (status, message) => Object.assign(new Error(message), { status }),
    patches: { patcher: { forget: (k) => forgotten.push(k), get: () => null }, appPatcher: { forget: () => {}, get: () => null } },
  };
  ctx.apply = createApply(ctx);
  ctx.targets = createImageTargets(ctx);
  return { ctx, tags, removed, patchState, forgotten };
}

test('backup tags are never an image name, even with no switch to say so', async () => {
  assert.equal(isBackupTag('app:1-original'), true);
  assert.equal(isBackupTag('registry:5000/app:1-original-original'), true);
  assert.equal(isBackupTag('app:1'), false);
  assert.equal(isBackupTag('original/app:1'), false);
  const { ctx } = lostSwitch({ applied: false });
  const [t] = await ctx.targets.imageTargets(true);
  assert.deepEqual(t.refs, [], 'app:1-original is not a name to patch or update by');
});

test('a lost switch puts the original back on its tag instead of leaving only the backup', async () => {
  const { ctx, tags, patchState, forgotten } = lostSwitch();
  const [t] = await ctx.targets.imageTargets(true);
  assert.deepEqual(Object.keys(patchState.applied), [], 'the switch is forgotten');
  assert.deepEqual(forgotten, [ORIG]);
  assert.equal(tags.get('app:1'), ORIG, 'app:1 names the running image again');
  assert.equal(tags.has('app:1-original'), false, 'the backup tag is gone');
  assert.deepEqual(t.refs, ['app:1'], 'the next patch is named app:1-patched, not app:1-original-patched');
});

test('cleanup never offers or removes an image a patch switch still needs', async () => {
  const OTHER = `sha256:${'c'.repeat(64)}`;
  const patchState = createPatchState({ dataDir: null });
  patchState.applied[ORIG] = { source: 'os', patchedId: PATCHED, tags: { 'app:1': ORIG }, at: Date.now() };
  const images = [ORIG, PATCHED, OTHER].map((Id) => ({ Id, RepoTags: [], RepoDigests: [], Size: 1 }));
  const removed = [];
  const docker = {
    listContainers: async () => [],
    listImages: async ({ filters } = {}) => (filters ? [] : images),
    listNetworks: async () => [],
    df: async () => ({}),
    getImage: (id) => ({ inspect: async () => ({ Id: id, RepoTags: [], Size: 1 }), remove: async () => { removed.push(id); } }),
  };
  const cleanup = createCleanup({
    docker, patchState, isSelf: () => false, formatBytes: String, PROJECT_LABEL, actionLog: { add: () => {} },
    httpError: (status, message) => Object.assign(new Error(message), { status }),
  });
  const preview = await cleanup.cleanupPreview();
  assert.deepEqual(preview.unusedImages.map((i) => i.id), [OTHER], 'not the patched copy nobody runs yet, nor the original');
  const r = await cleanup.cleanupRun({ unusedImages: [PATCHED, OTHER] });
  assert.deepEqual(removed, [OTHER]);
  assert.match(r.failed[0], /patch switch still needs it/);
});

test('starting in read-only mode adds no backup tags and rolls nothing back', async () => {
  for (const readOnly of [true, false]) {
    const t = setup({ restarts: 3 });
    const apply = createApply(t.ctx, { readOnly: () => readOnly });
    t.tags.set('app:1', PATCHED);
    t.ctx.patchState.applied[ORIG] = {
      patchedId: PATCHED, tags: { 'app:1': ORIG },
      check: { since: Date.now() - 60_000, target: 'app:1', projects: ['app'], targets: [{ project: 'app', services: ['web'] }], cmds: [['docker', 'compose', 'up', '-d']] },
    };
    const before = [...t.tags];
    await apply.backfillBackups();
    assert.equal(t.tags.has('app:1-original'), !readOnly);
    apply.resumeChecks();
    await apply.awaitSwitch(ORIG);
    assert.equal(t.started.length, readOnly ? 0 : 1, 'the rollback recreates containers');
    assert.equal(t.tags.get('app:1'), readOnly ? PATCHED : ORIG);
    if (readOnly) assert.deepEqual([[...t.tags], Boolean(t.ctx.patchState.applied[ORIG].check)], [before, true]);
  }
});
