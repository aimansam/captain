import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createCaptainConfig, CONFIRM_SEC } from '../src/deploy/captain-config.js';
import { CONTEXTS_SCRIPT, INSTALL_HEADER, WRITE_SCRIPT, installCompose } from '../src/core/captain-config.js';
import { createActionLog } from '../src/core/actions.js';

const httpError = (status, message) => Object.assign(new Error(message), { status });
const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const ENV = "ADMIN_PASSWORD='secret pw'\nPORT='8787'\nBIND=''\nSTACKS='auto'\nCOMPOSE_ROOT=''\nCOMPOSE_EDIT='true'\n";

// Captain's install folder as files in memory, and a kit that runs the helper scripts against them.
function setup({ compose = installCompose({ mounts: ['/srv/blog'] }), marker = 'x', files = ['/opt/captain/docker-compose.yml'], containers = null, contexts = '', env = {} } = {}) {
  const fsys = new Map([['/opt/captain/docker-compose.yml', compose], ['/opt/captain/.env', ENV], ['/opt/captain/.captain-install', marker]]);
  const launched = [];
  const runs = [];
  let listener;
  let t = 1_000_000;
  const kit = {
    self: async () => ({
      id: 'self', name: 'captain', imageId: `sha256:${'a'.repeat(64)}`, socket: '/var/run/docker.sock',
      compose: { project: 'captain', dir: '/opt/captain', files, service: 'captain' },
      binds: [{ source: '/var/run/docker.sock', target: '/var/run/docker.sock', rw: true }, { source: '/srv/blog', target: '/srv/blog', rw: true }],
    }),
    readFiles: async (_me, paths) => new Map(paths.map((p) => [p, fsys.get(p) ?? null])),
    runOnce: async (_me, cmd, opts) => {
      runs.push({ cmd, opts });
      if (cmd[2] === WRITE_SCRIPT) {
        const args = cmd.slice(4);
        for (let i = 0; i < args.length; i += 4) if (sha(fsys.get(args[i])) !== args[i + 1]) return { code: 3, out: '', err: 'changed' };
        for (let i = 0; i < args.length; i += 4) {
          fsys.set(args[i + 3], fsys.get(args[i]));
          fsys.set(args[i], Buffer.from(args[i + 2], 'base64').toString('utf8'));
        }
        return { code: 0, out: '', err: '' };
      }
      if (cmd[2] === CONTEXTS_SCRIPT) return { code: 0, out: contexts, err: '' };
      // DIRS_SCRIPT: these folders exist.
      return { code: 0, out: cmd.slice(4).filter((d) => d !== '/srv/gone').join('\n'), err: '' };
    },
    launch: async (o) => { launched.push(o); return { started: true, actionId: `a${launched.length}` }; },
    helpers: async () => [],
    onSettingsResult: (fn) => { listener = fn; },
    assertWritable: () => {},
  };
  const docker = { listContainers: async () => containers || [{ Labels: { 'com.docker.compose.project.working_dir': '/srv/blog' } }, { Labels: { 'com.docker.compose.project.working_dir': '/opt/captain' } }] };
  const actionLog = createActionLog({ dataDir: null });
  const cc = createCaptainConfig({ docker, dataDir: null, kit, actionLog, httpError, env, now: () => t });
  return { cc, fsys, launched, runs, actionLog, finish: (status) => listener({ status, detail: '', log: '' }, `a${launched.length}`), advance: (ms) => { t += ms; } };
}

test('an install not made by install.sh is left alone', async () => {
  const { cc } = setup({ compose: 'services: {}\n' });
  const info = await cc.info();
  assert.equal(info.available, false);
  assert.match(info.reason, /install\.sh/);
  const other = setup({ files: ['/opt/captain/compose.yml', '/opt/captain/override.yml'] });
  assert.equal((await other.cc.info()).available, false);
  await assert.rejects(other.cc.preview({ port: 9000 }), /install\.sh/);
});

test('in read-only mode no helper container is started to look', async () => {
  const { cc, runs } = setup({ env: { READ_ONLY: 'true' } });
  const info = await cc.info();
  assert.deepEqual([info.available, info.readOnly, runs.length], [false, true, 0]);
  assert.match(info.reason, /read-only mode/);
});

test('info shows the settings, the detected projects and the mounted folders, never the .env', async () => {
  const { cc } = setup();
  const info = await cc.info();
  assert.equal(info.available, true);
  assert.deepEqual(info.config, { port: 8787, bind: '', stacks: 'auto', composeRoot: '', composeEdit: true, https: false, readOnly: false });
  assert.deepEqual(info.detected, ['/srv/blog']);
  assert.deepEqual(info.mounted, [{ path: '/srv/blog', rw: true }]);
  assert.doesNotMatch(JSON.stringify(info), /secret pw/);
});

test('the folders a project builds from are found too, as install.sh finds them', async () => {
  const labels = (project, dir, files) => ({ Labels: {
    'com.docker.compose.project': project, 'com.docker.compose.project.working_dir': dir, 'com.docker.compose.project.config_files': files,
  } });
  const { cc, runs, advance } = setup({
    containers: [
      labels('drill', '/srv/drill/deploy', '/srv/drill/deploy/compose.yml'), labels('drill', '/srv/drill/deploy', '/srv/drill/deploy/compose.yml'),
      labels('captain', '/opt/captain', '/opt/captain/docker-compose.yml'),
    ],
    contexts: '/srv/drill\nnot-a-path\n',
  });
  const info = await cc.info();
  assert.deepEqual(info.detected, ['/srv/drill', '/srv/drill/deploy']);
  const run = runs.find((r) => r.cmd[2] === CONTEXTS_SCRIPT);
  assert.deepEqual(run.cmd.slice(3), ['captain-contexts', '/host', 'drill', '/srv/drill/deploy', '/srv/drill/deploy/compose.yml'], "once a project, never Captain's own");
  assert.deepEqual(run.opts.binds, ['/:/host:ro']);
  const preview = await cc.preview({ port: 9000 });
  assert.deepEqual(preview.mounts.filter((m) => m.startsWith('/srv/')), ['/srv/drill'], 'the project folder is inside the one it builds from');
  // Asked again only after a while.
  advance(60_000);
  await cc.info();
  assert.equal(runs.filter((r) => r.cmd[2] === CONTEXTS_SCRIPT).length, 1);
});

test('applying writes both files with copies, starts the helper, and a new address waits for a confirm', async () => {
  const { cc, fsys, launched, finish, advance } = setup();
  const p = await cc.preview({ port: 9000, stacks: ['/srv/blog', '/srv/gone'] });
  assert.deepEqual(p.missing, ['/srv/gone']);
  assert.ok(p.after.startsWith(INSTALL_HEADER));
  assert.doesNotMatch(JSON.stringify(p), /secret pw/);
  await assert.rejects(cc.apply({ port: 9000, hash: { compose: 'x', env: 'y' } }), (e) => e.status === 409);

  const r = await cc.apply({ port: 9000, stacks: ['/srv/blog'], hash: p.hash });
  assert.equal(r.addressChanged, true);
  assert.match(fsys.get('/opt/captain/.env'), /PORT='9000'/);
  assert.match(fsys.get('/opt/captain/.env'), /ADMIN_PASSWORD='secret pw'/);
  assert.equal(launched.length, 1);
  assert.deepEqual(launched[0].restore.map((x) => x.file), ['/opt/captain/docker-compose.yml', '/opt/captain/.env']);
  assert.ok(launched[0].settings);
  assert.equal((await cc.info()).applying, true);
  await assert.rejects(cc.apply({ port: 9001, hash: p.hash }), /already/);

  // The new Captain reads the helper's result.
  finish('applied');
  const waiting = cc.pending();
  assert.equal(waiting.applying, false);
  assert.equal(waiting.confirm.secondsLeft, CONFIRM_SEC);

  // Nobody confirmed: it goes back by itself.
  advance(CONFIRM_SEC * 1000 + 1);
  await cc.tick();
  assert.equal(launched.length, 2);
  assert.equal(launched[1].settings.detail.startsWith('Nobody confirmed'), true);
  assert.match(fsys.get('/opt/captain/.env'), /PORT='8787'/);
  finish('applied');
  assert.equal(cc.pending().confirm, null, 'going back needs no confirm');
  assert.equal(cc.pending().lastResult.undo, true);
});

test('a confirmed address stays, and a change that keeps the address needs no confirm', async () => {
  const { cc, finish, launched } = setup();
  const p = await cc.preview({ port: 9000 });
  await cc.apply({ port: 9000, hash: p.hash });
  finish('applied');
  cc.confirm();
  assert.equal(cc.pending().confirm, null);
  assert.throws(() => cc.confirm(), /nothing|no change/i);

  const p2 = await cc.preview({ composeEdit: false });
  assert.equal(p2.addressChanged, false);
  await cc.apply({ composeEdit: false, hash: p2.hash });
  finish('applied');
  assert.equal(cc.pending().confirm, null);
  assert.equal(launched.length, 2);
});

test('a failed change is recorded and nothing waits for a confirm', async () => {
  const { cc, finish } = setup();
  const p = await cc.preview({ port: 9000 });
  await cc.apply({ port: 9000, hash: p.hash });
  finish('rolled-back');
  const v = cc.pending();
  assert.equal(v.confirm, null);
  assert.equal(v.lastResult.status, 'rolled-back');
});

test('nothing to change is refused', async () => {
  const { cc } = setup();
  const p = await cc.preview({});
  assert.equal(p.nothing, true);
  await assert.rejects(cc.apply({ hash: p.hash }), /Nothing would change/);
});
