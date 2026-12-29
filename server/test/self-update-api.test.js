import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start } from './helpers.js';
import { createSelfUpdate, demux } from '../src/deploy/self-update.js';
import { createActionLog } from '../src/core/actions.js';
import { closeDb, createStateDoc } from '../src/core/db.js';

const httpError = (status, message) => Object.assign(new Error(message), { status });
const OLD = `sha256:${'a'.repeat(64)}`;
const frame = (stream, text) => {
  const body = Buffer.from(text);
  const head = Buffer.alloc(8);
  head[0] = stream;
  head.writeUInt32BE(body.length, 4);
  return Buffer.concat([head, body]);
};

// A Docker with Captain's own container, its image, the registry's digest and the helpers created.
function fakeDocker({ ref = 'ghcr.io/aimansam/captain:latest', remote = 'sha256:remote', local = ['ghcr.io/aimansam/captain@sha256:remote'], helperOut = '' } = {}) {
  const created = [];
  const containers = new Map();
  const docker = {
    created,
    containers,
    getContainer: (id) => {
      if (id === 'self') {
        return {
          inspect: async () => ({
            Id: 'self', Name: '/captain', Image: OLD,
            Config: {
              Image: ref,
              Labels: {
                'com.docker.compose.project': 'captain', 'com.docker.compose.service': 'captain',
                'com.docker.compose.project.working_dir': '/opt/captain',
                'com.docker.compose.project.config_files': '/opt/captain/docker-compose.yml',
              },
            },
            Mounts: [{ Type: 'bind', Source: '/run/docker.sock', Destination: '/var/run/docker.sock' }],
          }),
        };
      }
      const c = containers.get(id);
      return {
        inspect: async () => ({ State: { ExitCode: c.exit } }),
        logs: async () => frame(1, c.out),
        remove: async () => { containers.delete(id); },
      };
    },
    getImage: (name) => ({
      inspect: async () => ({ RepoDigests: local }),
      distribution: async () => { assert.equal(name, ref); return { Descriptor: { digest: remote } }; },
    }),
    createContainer: async (spec) => {
      const id = `h${created.length}`;
      created.push(spec);
      const entry = { spec, state: 'running', exit: 0, out: helperOut };
      containers.set(id, entry);
      return {
        start: async () => {},
        wait: async () => { entry.state = 'exited'; return { StatusCode: 0 }; },
        logs: async () => frame(1, entry.out),
        remove: async () => { containers.delete(id); },
      };
    },
    listContainers: async ({ filters }) => {
      const want = filters.label[0];
      return [...containers].filter(([, c]) => {
        const v = c.spec.Labels['captain.self-update'];
        return want === 'captain.self-update' || want === `captain.self-update=${v}`;
      }).map(([Id, c]) => ({ Id, State: c.state, Labels: c.spec.Labels, Created: 1 }));
    },
  };
  return docker;
}

const release = (...tags) => async () => ({
  ok: true, json: async () => tags.map((tag) => ({ tag_name: tag, html_url: `https://github.com/aimansam/captain/releases/tag/${tag}`, body: `- **What ${tag} is about**` })),
});

function setup({ env = {}, docker = fakeDocker(), fetchImpl = release('v0.8.4'), notes = [], now = Date.now } = {}) {
  const actionLog = createActionLog({ dataDir: null, now });
  const su = createSelfUpdate({
    docker, dataDir: null, selfId: 'self', actionLog, httpError,
    notify: (e) => notes.push(e),
    env: { CAPTAIN_VERSION: '0.8.3', ...env },
    fetchImpl, now,
  });
  return { su, docker, actionLog, notes };
}

test('demux splits stdout from stderr', () => {
  const r = demux(Buffer.concat([frame(1, 'a'), frame(2, 'b'), frame(1, 'c')]));
  assert.deepEqual(r, { out: 'ac', err: 'b' });
});

test('a new release is found, announced once and installed through the helper', async () => {
  const { su, docker, actionLog, notes } = setup();
  let s = await su.check();
  assert.equal(s.newVersion, '0.8.4');
  assert.equal(s.mode, 'pull');
  assert.equal(s.newerBuild, false);
  await su.check();
  assert.equal(notes.filter((n) => n.type === 'captain_update').length, 1);

  const r = await su.start();
  assert.equal(r.to, '0.8.4');
  const spec = docker.created[0];
  assert.equal(spec.name, 'captain-self-update');
  assert.equal(spec.Image, OLD);
  assert.equal(spec.HostConfig.NetworkMode, 'none');
  assert.deepEqual(spec.HostConfig.Binds, ['/run/docker.sock:/var/run/docker.sock', '/opt/captain:/opt/captain:ro']);
  assert.deepEqual(spec.Cmd.slice(2), ['captain-update', 'captain', '/opt/captain', 'captain', OLD, '/opt/captain/docker-compose.yml']);
  await assert.rejects(su.start(), /already running/);
  s = await su.status();
  assert.ok(s.running);

  // The helper finishes; the next Captain reads its result.
  const [, helper] = [...docker.containers][0];
  helper.state = 'exited';
  helper.out = '[captain-update] pulling captain\n[captain-update] result=updated\n';
  await su.reconcile();
  s = await su.status();
  assert.equal(s.running, null);
  assert.equal(s.lastResult.status, 'updated');
  assert.equal(docker.containers.size, 0);
  assert.equal(actionLog.list()[0].status, 'done');
  assert.equal(notes.at(-1).type, 'captain_updated');
});

test('a finished helper that cannot be removed is read once, and removed when it can be', async () => {
  const { su, docker, actionLog, notes } = setup();
  await su.check();
  await su.start();
  Object.assign([...docker.containers.values()][0], { state: 'exited', out: '[captain-update] result=updated\n' });
  const get = docker.getContainer;
  docker.getContainer = (id) => ({ ...get(id), ...(id === 'self' ? {} : { remove: async () => { throw new Error('Captain is in read-only mode'); } }) });
  for (let i = 0; i < 3; i += 1) await su.reconcile();
  assert.equal(notes.filter((n) => n.type === 'captain_updated').length, 1);
  assert.equal(actionLog.list()[0].status, 'done');
  assert.equal((await su.status()).running, null);
  docker.getContainer = get;
  await su.reconcile();
  assert.equal(docker.containers.size, 0);
  assert.equal(notes.filter((n) => n.type === 'captain_updated').length, 1);
});

test('in read-only mode no helper container is made to read files', async () => {
  const { su, docker } = setup({ env: { READ_ONLY: 'true' }, docker: fakeDocker({ ref: 'ghcr.io/aimansam/captain:0.8.3' }), fetchImpl: release('v0.9.0') });
  await su.check();
  await assert.rejects(su.previewEdit(), { status: 403 });
  assert.equal(docker.created.length, 0);
});

test('the status says what an update is about, skipped versions included, and what the last one brought', async () => {
  const docker = fakeDocker();
  const { su } = setup({ docker, fetchImpl: release('v0.8.2', 'v0.9.1', 'v0.8.4', 'v0.8.3') });
  assert.deepEqual((await su.status()).notes, [], 'not asked yet');
  let s = await su.check();
  assert.equal(s.latest, '0.9.1', 'the highest version, whatever the order');
  assert.deepEqual(s.notes.map((n) => [n.version, n.text]), [['0.9.1', '- **What v0.9.1 is about**'], ['0.8.4', '- **What v0.8.4 is about**']]);
  assert.match(s.notes[1].url, /\/tag\/v0\.8\.4$/);
  assert.equal(s.releases, undefined, 'only the ones that matter are sent');

  const none = setup({ fetchImpl: release('v0.8.3') });
  s = await none.su.check();
  assert.deepEqual([s.newVersion, s.notes], [null, []]);
});

test('after updating from a version that kept no notes, they are asked for at once, once', async () => {
  let t = Date.UTC(2026, 11, 29);
  let asked = 0;
  const { su } = setup({ now: () => t, fetchImpl: async () => { asked += 1; return { ok: false, status: 500 }; } });
  await su.tick();
  t += 60 * 60_000;
  await su.tick();
  assert.equal(asked, 1, 'a failure waits for the next regular check');
  t += 12 * 3_600_000;
  await su.tick();
  assert.equal(asked, 2);
});

test('the notes kept from before an update say what it brought', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-upd-'));
  const t = Date.UTC(2026, 11, 29);
  // As 0.16.1 left it: checked an hour ago, updated since, no notes kept.
  createStateDoc(dir, 'self-update', { migrate: false }).write({
    lastCheckAt: t - 3_600_000, latest: '0.8.4', lastResult: { status: 'updated', from: '0.8.2', to: '0.8.3', version: '0.8.4', at: t - 60_000 },
  });
  try {
    const make = (fetchImpl) => createSelfUpdate({
      docker: fakeDocker(), dataDir: dir, selfId: 'self', actionLog: createActionLog({}), httpError, env: { CAPTAIN_VERSION: '0.8.4' }, fetchImpl, now: () => t,
    });
    const su = make(release('v0.8.4', 'v0.8.3', 'v0.8.2'));
    await su.tick();
    const s = await su.status();
    assert.deepEqual(s.lastResult.notes.map((n) => n.version), ['0.8.4', '0.8.3'], 'up to the version that runs now');
    assert.deepEqual(s.notes, []);
    const later = make(async () => { throw new Error('not asked again'); });
    assert.equal((await later.status()).lastResult.notes.length, 2, 'kept across a restart');
  } finally { closeDb(dir); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an update made outside Captain replaces the last one it knew of', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-upd-'));
  const t = Date.UTC(2026, 11, 30);
  const all = release('v0.20.0', 'v0.19.0', 'v0.18.0', 'v0.17.1');
  let asked = 0;
  const run = (version, docker = fakeDocker()) => createSelfUpdate({
    docker, dataDir: dir, selfId: 'self', actionLog: createActionLog({}), httpError, env: { CAPTAIN_VERSION: version }, now: () => t,
    fetchImpl: async () => { asked += 1; return all(); },
  });
  const doc = createStateDoc(dir, 'self-update', { migrate: false });
  try {
    // As an older Captain left it: its own last update, then two made with compose on the host.
    doc.write({ lastCheckAt: t - 3_600_000, releases: [], lastResult: { status: 'updated', from: '0.17.1', to: 'the newest build', version: '0.17.1', at: t - 7 * 3_600_000 } });
    let su = run('0.18.0');
    await su.tick();
    let { lastResult: r } = await su.status();
    assert.deepEqual([r.outside, r.from, r.to, r.notes.length], [true, null, '0.18.0', 0], 'which version ran before is not known');
    assert.equal(asked, 1, 'the release notes of the version that runs are asked for at once');

    su = run('0.20.0');
    await su.reconcile();
    r = (await su.status()).lastResult;
    assert.deepEqual([r.outside, r.from, r.to, r.at], [true, '0.18.0', '0.20.0', t]);
    assert.deepEqual(r.notes.map((n) => n.version), ['0.20.0', '0.19.0']);

    // A restart records nothing new.
    doc.write({ ...doc.read(), lastResult: { ...doc.read().lastResult, at: 1 } });
    su = run('0.20.0');
    await su.reconcile();
    assert.equal((await su.status()).lastResult.at, 1);
  } finally { closeDb(dir); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a new install has no last update, and a new version that may still be rolled back is not recorded', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-upd-'));
  const docker = fakeDocker();
  const run = (version) => createSelfUpdate({
    docker, dataDir: dir, selfId: 'self', actionLog: createActionLog({}), httpError, env: { CAPTAIN_VERSION: version }, fetchImpl: release('v0.8.4'),
  });
  try {
    const old = run('0.8.3');
    await old.reconcile();
    assert.equal((await old.status()).lastResult, null);
    await old.check();
    await old.start();
    const next = run('0.8.4'); // started by the helper, which still waits for it to be healthy
    await next.reconcile();
    assert.equal((await next.status()).lastResult, null);
    const [, helper] = [...docker.containers][0];
    Object.assign(helper, { state: 'exited', out: '[captain-update] result=updated\n' });
    await next.reconcile();
    const r = (await next.status()).lastResult;
    assert.deepEqual([r.outside, r.from, r.to], [undefined, '0.8.3', '0.8.4'], 'Captain’s own update, not one made outside');
  } finally { closeDb(dir); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a rolled-back update is recorded as failed', async () => {
  const { su, docker, actionLog, notes } = setup();
  await su.check();
  await su.start();
  const [, helper] = [...docker.containers][0];
  Object.assign(helper, { state: 'exited', exit: 1, out: '[captain-update] result=rolled-back unhealthy\n' });
  await su.reconcile();
  assert.equal((await su.status()).lastResult.status, 'rolled-back');
  assert.equal(actionLog.list()[0].status, 'failed');
  assert.match(actionLog.list()[0].error, /healthy/);
  assert.equal(notes.at(-1).type, 'captain_update_failed');
});

test('an update whose helper went away is recorded as failed, so the next one can start', async () => {
  let t = Date.parse('2026-12-28T15:17:00Z');
  const { su, docker, actionLog, notes } = setup({ now: () => t });
  await su.check();
  await su.start();
  await assert.rejects(su.start(), /already running/);
  docker.containers.clear(); // removed outside Captain, before it reported anything

  t += 30_000;
  await su.reconcile();
  assert.equal(actionLog.list()[0].status, 'running', 'a slow Docker gets a minute');

  t += 60_000;
  await su.reconcile();
  const s = await su.status();
  assert.equal(s.running, null);
  assert.equal(s.lastResult.status, 'failed');
  assert.match(s.lastResult.detail, /went away.*Captain runs 0\.8\.3/);
  assert.equal(actionLog.list()[0].status, 'failed');
  assert.match(actionLog.list()[0].error, /went away/);
  assert.equal(notes.at(-1).type, 'captain_update_failed');

  const again = await su.start();
  assert.equal(again.to, '0.8.4', 'Update works again');
  assert.equal(docker.created.length, 2);
});

test('a running helper is never taken for a lost one', async () => {
  let t = Date.parse('2026-12-28T15:17:00Z');
  const { su, actionLog } = setup({ now: () => t });
  await su.check();
  await su.start();
  t += 10 * 60_000;
  await su.reconcile();
  assert.equal(actionLog.list()[0].status, 'running');
  assert.ok((await su.status()).running);
});

test('a newer build of the same version is offered without a release', async () => {
  const { su } = setup({ docker: fakeDocker({ remote: 'sha256:newer' }), fetchImpl: release('v0.8.3') });
  const s = await su.check();
  assert.equal(s.newVersion, null);
  assert.equal(s.newerBuild, true);
  assert.equal(s.mode, 'pull');
  assert.equal((await su.start()).to, 'the newest build');
});

test('a pinned version is changed only after review, then updated with the edit to roll back', async () => {
  const docker = fakeDocker({ ref: 'ghcr.io/aimansam/captain:0.8.3' });
  const { su, actionLog } = setup({ docker, fetchImpl: release('v0.9.0') });
  const s = await su.check();
  assert.equal(s.mode, 'edit');
  await assert.rejects(su.start(), /pinned version/);

  const compose = 'services:\n  captain:\n    image: ghcr.io/aimansam/captain:${CAPTAIN_VERSION:-latest}\n';
  const env = "ADMIN_PASSWORD='hunter2'\nCAPTAIN_VERSION=0.8.3\n";
  const b64 = (t) => Buffer.from(t).toString('base64');
  docker.containers.clear();
  const realCreate = docker.createContainer;
  docker.createContainer = async (spec) => {
    const c = await realCreate(spec);
    const entry = [...docker.containers.values()].at(-1);
    if (spec.Labels['captain.self-update'] === 'read') {
      entry.out = `/opt/captain/docker-compose.yml ${b64(compose)}\n/opt/captain/.env ${b64(env)}\n`;
    }
    return c;
  };
  const p = await su.previewEdit();
  assert.deepEqual([p.file, p.before, p.after, p.summary], ['/opt/captain/.env', 'CAPTAIN_VERSION=0.8.3', 'CAPTAIN_VERSION=0.9.0', 'CAPTAIN_VERSION=0.9.0']);
  assert.ok(!JSON.stringify(p).includes('hunter2'), 'the preview never carries the rest of .env');
  assert.ok(docker.created.every((c) => c.HostConfig.NetworkMode === 'none'));
  assert.ok(docker.created[0].HostConfig.Binds.every((b) => b.endsWith(':ro')));

  await assert.rejects(su.applyEdit({ file: p.file, hash: 'f'.repeat(64) }), /changed since you reviewed/);
  const r = await su.applyEdit({ file: p.file, hash: p.hash });
  assert.equal(r.to, 'ghcr.io/aimansam/captain:0.9.0');
  const edit = docker.created.find((c) => c.Labels['captain.self-update'] === 'edit');
  assert.deepEqual(edit.HostConfig.Binds, ['/opt/captain:/opt/captain']);
  assert.equal(Buffer.from(edit.Cmd.at(-2), 'base64').toString(), "ADMIN_PASSWORD='hunter2'\nCAPTAIN_VERSION=0.9.0\n");
  const helper = docker.created.find((c) => c.Labels['captain.self-update'] === 'update');
  assert.deepEqual(helper.HostConfig.Binds, ['/run/docker.sock:/var/run/docker.sock', '/opt/captain:/opt/captain:rw']);
  assert.equal(helper.Env[0], 'CAPTAIN_RESTORE_FILE=/opt/captain/.env');
  assert.match(helper.Env[1], /^CAPTAIN_RESTORE_FROM=\/opt\/captain\/\.env\.captain-\d{14}\.bak$/);
  assert.deepEqual(actionLog.list().map((a) => a.kind), ['self-update', 'self-update-edit']);
});

test('read-only mode refuses updates and settings; UPDATE_CHECK=false skips the daily check', async () => {
  let asked = 0;
  const { su } = setup({ env: { READ_ONLY: 'true', UPDATE_CHECK: 'false' }, fetchImpl: async () => { asked += 1; return release('v0.8.4')(); } });
  await su.tick();
  assert.equal(asked, 0);
  // "Check now" still asks.
  assert.equal((await su.check()).newVersion, '0.8.4');
  await assert.rejects(su.start(), /read-only/);
  await assert.rejects(su.setSettings({ auto: true }), /read-only/);
});

test('the automatic update runs in its hour, once a day', async () => {
  let t = new Date(2026, 11, 25, 3, 0).getTime();
  const docker = fakeDocker();
  const actionLog = createActionLog({ dataDir: null });
  const su = createSelfUpdate({ docker, dataDir: null, selfId: 'self', actionLog, httpError, env: { CAPTAIN_VERSION: '0.8.3' }, fetchImpl: release('v0.8.4'), now: () => t });
  await su.setSettings({ auto: true, hour: 4 });
  await su.tick();
  assert.equal(docker.created.length, 0);
  t = new Date(2026, 11, 25, 4, 5).getTime();
  await su.tick();
  assert.equal(docker.created.length, 1);
  assert.match(actionLog.list()[0].detail, /^Automatic update: 0\.8\.3 → 0\.8\.4/);
  t += 10 * 60_000;
  await su.tick();
  assert.equal(docker.created.length, 1);
  await assert.rejects(su.setSettings({ hour: 30 }), /hour/);
});

test('GitHub failures are reported, not thrown', async () => {
  const { su } = setup({ fetchImpl: async () => ({ ok: false, status: 403 }) });
  const s = await su.check();
  assert.equal(s.checkError, 'GitHub answered 403');
  assert.equal(s.available, false);
});

test('the API: status for everyone, updates for admins, refused in read-only mode', async () => {
  process.env.CAPTAIN_OPERATOR_TOKEN = 'operator-token';
  const t = await start();
  try {
    const token = (path, method = 'GET', body) => fetch(t.base + path, {
      method, headers: { Authorization: 'Bearer operator-token', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.equal((await token('/api/system/update')).status, 200);
    assert.equal((await token('/api/system/update', 'POST')).status, 403);
    assert.equal((await token('/api/system/update/edit')).status, 403);
    assert.equal((await token('/api/system/update/settings', 'PUT', { auto: true })).status, 403);

    await t.login();
    const s = (await t.call('/api/system/update')).json;
    assert.equal(s.available, true);
    assert.equal(s.mode, 'pull');
    assert.equal(s.settings.auto, false);
    assert.equal((await t.call('/api/system/update/settings', { method: 'PUT', body: { hour: 99 } })).status, 400);
    const set = await t.call('/api/system/update/settings', { method: 'PUT', body: { auto: true, hour: 5 } });
    assert.deepEqual(set.json.settings, { auto: true, hour: 5 });
    await t.call('/api/system/update/settings', { method: 'PUT', body: { auto: false } });
    const go = await t.call('/api/system/update', { method: 'POST' });
    assert.equal(go.status, 202);
    assert.equal((await t.call('/api/system/update')).json.running.to, s.newVersion);
    assert.equal((await t.call('/api/system/update', { method: 'POST' })).status, 409);
    const acts = (await t.call('/api/security/actions')).json.items.map((a) => a.kind);
    assert.ok(acts.includes('self-update') && acts.includes('self-update-settings'));
  } finally {
    delete process.env.CAPTAIN_OPERATOR_TOKEN;
    await t.close();
  }

  const ro = await start({ readOnly: true });
  try {
    await ro.login();
    assert.equal((await ro.call('/api/system/update/check', { method: 'POST' })).status, 200);
    assert.equal((await ro.call('/api/system/update', { method: 'POST' })).status, 403);
    assert.equal((await ro.call('/api/system/update/settings', { method: 'PUT', body: { auto: true } })).status, 403);
  } finally {
    await ro.close();
  }
});
