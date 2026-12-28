import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { start } from './helpers.js';
import * as demo from '../src/demo.js';
import { createUsers } from '../src/core/users.js';
import { closeDb, getDb } from '../src/core/db.js';
import { hashPassword, oldPassword, passwordMatches } from '../src/core/settings.js';
import { createActionLog } from '../src/core/actions.js';
import { asActor, currentActor } from '../src/core/actor.js';
import { createPatcher } from '../src/patching/patch.js';
import { createBackupStore } from '../src/core/backup.js';

const PW = 'a-good-password';

/** A browser: keeps the cookie it's given. */
const browser = (base, ip) => {
  let cookie = '';
  const call = async (route, { method = 'GET', body } = {}) => {
    const res = await fetch(base + route, {
      method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(ip ? { 'X-Forwarded-For': ip } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  return {
    call, login: (name, password) => call('/api/login', { method: 'POST', body: { name, password } }),
    get cookie() { return cookie; }, set cookie(c) { cookie = c; },
  };
};

/** Captain with one account per role, and `admin` signed in. */
async function setup(opts = {}) {
  const users = createUsers({ dataDir: null });
  users.add({ name: 'admin', role: 'admin', password: 'correct-horse' });
  for (const role of ['viewer', 'operator', 'admin']) users.add({ name: `the-${role}`, role, password: PW });
  const t = await start({ users, trustProxy: 'loopback', demo: false, ...opts });
  const main = browser(t.base);
  assert.equal((await main.login('admin', opts.demo ? 'demo' : 'correct-horse')).status, 200);
  const as = async (name, password = PW) => {
    const b = browser(t.base);
    assert.equal((await b.login(name, password)).status, 200, `${name} signs in`);
    return b;
  };
  const id = (name) => users.list().find((u) => u.name === name).id;
  return { ...t, users, main, as, id };
}

test('names, roles and passwords are checked, and hashes never leave', () => {
  const u = createUsers({ dataDir: null });
  const sam = u.add({ name: ' Sam ', role: 'operator', password: PW });
  assert.deepEqual([sam.name, sam.role, sam.off], ['sam', 'operator', false]);
  assert.ok(!JSON.stringify([sam, u.list()]).match(/hash|salt/));
  for (const bad of [
    { name: 'sam', password: PW }, { name: 'SAM', password: PW }, 
    { name: '', password: PW }, { name: 'a b', password: PW }, { name: '-x', password: PW }, { name: 'x.y.', password: PW }, { name: 'x'.repeat(33), password: PW },
    { name: 'kim', role: 'owner', password: PW }, { name: 'kim', password: 'short' }, { name: 'kim' },
  ]) assert.throws(() => u.add(bad), (e) => [400, 409].includes(e.status), JSON.stringify(bad));
  assert.equal(u.list().length, 1);
  assert.equal(u.add({ name: 'kim', password: PW }).role, 'viewer', 'the least by default');
  assert.equal(u.verify('sam', PW).name, 'sam');
  assert.equal(u.verify('sam', 'nope'), null);
  assert.equal(u.verify('nobody', PW), null);
  assert.equal(u.verify('sam', undefined), null);
});

test('accounts are kept hashed, survive a restart, and stay out of backups', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-users-'));
  try {
    createUsers({ dataDir: dir }).add({ name: 'sam', role: 'operator', password: PW });
    closeDb(dir);
    const again = createUsers({ dataDir: dir });
    assert.equal(again.verify('sam', PW).role, 'operator');
    const raw = getDb(dir).prepare("SELECT value FROM state_docs WHERE name = 'users'").get().value;
    assert.ok(!raw.includes(PW));
    assert.ok(!JSON.stringify(createBackupStore({ dataDir: dir }).exportState()).includes('sam'));
  } finally { closeDb(dir); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an account that can’t be saved isn’t made', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-users-'));
  try {
    const u = createUsers({ dataDir: dir });
    getDb(dir).exec('PRAGMA query_only = ON');
    assert.throws(() => u.add({ name: 'sam', password: PW }), (e) => e.status === 500);
    assert.equal(u.list().length, 0);
  } finally { closeDb(dir); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('each role may do what it should, and /api/me says who is signed in', async () => {
  const t = await setup();
  try {
    const viewer = await t.as('the-viewer');
    const operator = await t.as('The-Operator');
    const admin = await t.as('the-admin');
    const me = (await viewer.call('/api/me')).json;
    assert.deepEqual([me.authed, me.role, me.user, me.account], [true, 'viewer', 'the-viewer', true]);
    const main = (await t.main.call('/api/me')).json;
    assert.deepEqual([main.role, main.user, main.account], ['admin', 'admin', true]);

    const cases = [ // route, method, viewer, operator, admin
      ['/api/containers', 'GET', 200, 200, 200],
      ['/api/cleanup', 'POST', 403, 200, 200],
      ['/api/security/scan', 'POST', 403, 202, 202],
      ['/api/projects/shop/compose', 'GET', 403, 403, 200],
      ['/api/compose', 'GET', 403, 403, 200],
      ['/api/settings', 'GET', 403, 403, 200],
      ['/api/settings/users', 'GET', 403, 403, 200],
      ['/api/settings/users', 'POST', 403, 403, 400],
      [`/api/settings/users/${t.id('the-viewer')}`, 'PUT', 403, 403, 200],
      ['/api/settings/users/nobody', 'DELETE', 403, 403, 404],
      ['/api/system/restore', 'POST', 403, 403, 400],
    ];
    for (const [route, method, ...want] of cases) {
      const got = [];
      for (const b of [viewer, operator, admin]) {
        got.push((await b.call(route, { method, body: method === 'GET' ? undefined : route.endsWith('scan') ? { all: true } : {} })).status);
      }
      assert.deepEqual(got, want, `${method} ${route}`);
    }
  } finally { await t.close(); }
});

test('a changed role, an account turned off, a new password and a removed account count at once', async () => {
  const t = await setup();
  try {
    const op = await t.as('the-operator');
    const route = `/api/settings/users/${t.id('the-operator')}`;
    const put = (body) => t.main.call(route, { method: 'PUT', body });
    assert.equal((await op.call('/api/cleanup', { method: 'POST', body: {} })).status, 200);
    await put({ role: 'viewer' });
    assert.equal((await op.call('/api/cleanup', { method: 'POST', body: {} })).status, 403);
    await put({ off: true });
    assert.equal((await op.call('/api/containers')).status, 401);
    assert.equal((await browser(t.base).login('the-operator', PW)).status, 401);
    await put({ off: false, password: 'another-password' });
    assert.equal((await op.call('/api/containers')).status, 401, 'the old session ended');
    const again = await t.as('the-operator', 'another-password');
    assert.equal((await t.main.call('/api/containers')).status, 200, 'nobody else was signed out');
    assert.equal((await t.main.call(route, { method: 'DELETE' })).status, 200);
    assert.equal((await again.call('/api/containers')).status, 401);
    assert.equal((await put({ role: 'admin' })).status, 404);
  } finally { await t.close(); }
});

test('session cookies can’t be made up or swapped', async () => {
  const t = await setup();
  try {
    const viewer = await t.as('the-viewer');
    const [exp, , sig] = decodeURIComponent(viewer.cookie.split('=')[1]).split('.');
    const mainParts = decodeURIComponent(t.main.cookie.split('=')[1]).split('.');
    for (const token of [
      `${exp}.${t.id('the-admin')}.${sig}`, `${exp}.${sig}`, `${exp}..${sig}`, `${Number(exp) + 1000}.${t.id('the-viewer')}.${sig}`,
      `${mainParts[0]}.${t.id('the-admin')}.${mainParts[2]}`, `${mainParts[0]}.${mainParts[2]}`, `${exp}.${t.id('the-viewer')}.${sig}.x`, `${mainParts.join('.')}.x`, '..', 'x', '',
    ]) {
      const b = browser(t.base);
      b.cookie = `captain_session=${encodeURIComponent(token)}`;
      assert.equal((await b.call('/api/containers')).status, 401, token);
    }
  } finally { await t.close(); }
});

test('people change their own password, and only that; admins can’t trip over themselves', async () => {
  const t = await setup();
  try {
    const viewer = await t.as('the-viewer');
    const other = await t.as('the-viewer');
    const change = (b, body) => b.call('/api/account/password', { method: 'POST', body });
    assert.equal((await change(viewer, { current: 'wrong', next: 'my-new-password' })).status, 403);
    assert.equal((await change(viewer, { current: PW, next: 'short' })).status, 400);
    assert.equal((await change(viewer, { current: PW, next: 'my-new-password' })).status, 200);
    assert.equal((await viewer.call('/api/containers')).status, 200, 'this browser stays signed in');
    assert.equal((await other.call('/api/containers')).status, 401, 'other browsers don’t');
    assert.equal((await t.main.call('/api/containers')).status, 200, 'and nobody else was signed out');
    assert.equal((await change(browser(t.base), { current: PW, next: 'my-new-password' })).status, 401);

    const admin = await t.as('the-admin');
    const self = `/api/settings/users/${t.id('the-admin')}`;
    for (const [method, body] of [['PUT', { role: 'viewer' }], ['PUT', { off: true }], ['DELETE', {}]]) {
      assert.equal((await admin.call(self, { method, body })).status, 409, method);
    }
  } finally { await t.close(); }
});

test('wrong names and passwords get one answer, and count towards the limit', async () => {
  const t = await setup();
  try {
    const b = browser(t.base, '10.1.1.1');
    const a = await b.login('nobody', PW);
    const c = await b.login('the-viewer', 'wrong');
    assert.deepEqual([a.status, a.json], [401, { error: 'wrong username or password' }]);
    assert.deepEqual(c, a);
    for (let i = 0; i < 3; i += 1) await b.login('the-viewer', 'wrong');
    assert.equal((await b.login('the-viewer', PW)).status, 429);
    assert.equal((await browser(t.base, '10.1.1.2').login('the-viewer', PW)).status, 200);
    assert.equal((await browser(t.base, '10.1.1.3').login('the-admin', 'correct-horse')).status, 401, 'someone else’s password');
    for (const name of [undefined, '']) {
      assert.deepEqual(await browser(t.base, '10.1.1.4').login(name, 'correct-horse'), a, 'a password alone signs nobody in');
    }
  } finally { await t.close(); }
});

test('read-only mode and the demo leave accounts alone', async () => {
  const ro = await setup({ readOnly: true });
  try {
    assert.equal((await ro.main.call('/api/settings/users', { method: 'POST', body: { name: 'x', password: PW } })).status, 403);
    const v = await ro.as('the-viewer');
    assert.equal((await v.call('/api/account/password', { method: 'POST', body: { current: PW, next: 'my-new-password' } })).status, 403);
  } finally { await ro.close(); }
  const d = await setup({ demo: true, users: createUsers({ seed: demo.DEMO_USERS }) });
  try {
    const v = await d.as('kim', 'demo');
    assert.equal((await v.call('/api/account/password', { method: 'POST', body: { current: 'demo', next: 'my-new-password' } })).status, 403);
  } finally { await d.close(); }
});

test('Activity says who did it', async () => {
  const t = await setup();
  try {
    const op = await t.as('the-operator');
    const { json: list } = await op.call('/api/containers');
    const c = list.find((x) => x.state === 'running' && !x.self);
    assert.equal((await op.call(`/api/containers/${c.id}/restart`, { method: 'POST' })).status, 200);
    await t.main.call(`/api/settings/users/${t.id('the-viewer')}`, { method: 'PUT', body: { role: 'operator' } });
    const { items } = (await op.call('/api/security/actions')).json;
    const restarted = items.find((a) => a.kind === 'container' && a.target === c.name);
    assert.deepEqual([restarted.detail, restarted.by], ['restarted', 'the-operator']);
    const changed = items.find((a) => a.kind === 'user');
    assert.deepEqual([changed.target, changed.detail, changed.by], ['the-viewer', 'role changed from viewer to operator', 'admin']);
  } finally { await t.close(); }
});

test('work is logged for who asked, also from a queue someone else started', async () => {
  assert.equal(currentActor(), null);
  const log = createActionLog({});
  asActor('sam', () => setImmediate(() => log.add({ target: 'later' })));
  asActor('sam', () => asActor(null, () => log.add({ target: 'captain' })));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(log.list().map((a) => [a.target, a.by]).sort(), [['captain', null], ['later', 'sam']]);

  const started = [];
  const p = createPatcher({
    start: async (plan) => { started.push([plan.output, currentActor()]); return `job-${plan.output}`; },
    jobStatus: () => ({ status: 'done' }), resolve: async () => 'sha256:x', scan: () => {}, pollMs: 1,
    onDone: async (id) => { started.push([`done ${id}`, currentActor()]); },
  });
  asActor('sam', () => p.startAll([{ imageId: 'a', plan: { output: 'a' } }]));
  asActor('kim', () => p.startAll([{ imageId: 'b', plan: { output: 'b' } }]));
  for (let i = 0; i < 100 && started.length < 4; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(started, [['a', 'sam'], ['done a', 'sam'], ['b', 'kim'], ['done b', 'kim']]);
});

test('the last admin stays one', () => {
  const u = createUsers();
  const [a, b] = ['ann', 'bob'].map((name) => u.add({ name, role: 'admin', password: PW }));
  u.update(b.id, { role: 'operator' });
  for (const act of [() => u.update(a.id, { role: 'viewer' }), () => u.update(a.id, { off: true }), () => u.remove(a.id)]) {
    assert.throws(act, (e) => e.status === 409 && /last admin/.test(e.message));
  }
  assert.equal(u.hasAdmin(), true);
  u.update(a.id, { password: 'another-password' });
  u.update(b.id, { role: 'admin' });
  u.remove(a.id);
  assert.deepEqual(u.list().map((x) => [x.name, x.role]), [['bob', 'admin']]);
});

test('an install from before accounts: its password and a username of choice make the first admin, once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-users-'));
  try {
    const env = { ADMIN_PASSWORD: 'the-env-password' };
    assert.equal(oldPassword({ dataDir: dir, env: {} }), null);
    assert.equal(oldPassword({ dataDir: dir, env: { ADMIN_PASSWORD: 'short' } }), null);
    assert.equal(passwordMatches('the-env-password', oldPassword({ dataDir: dir, env })), true);
    // One set on the old Settings page took the place of ADMIN_PASSWORD.
    getDb(dir).prepare("INSERT INTO state_docs (name, value, updated_at) VALUES ('auth-password', ?, 1)").run(JSON.stringify({ ...hashPassword('the-page-password'), at: 1 }));

    const t = await start({ users: createUsers({ dataDir: dir }), oldPassword: oldPassword({ dataDir: dir, env }) });
    const choose = (name, password) => t.call('/api/setup', { method: 'POST', body: { name, password } });
    try {
      assert.equal((await t.call('/api/me')).json.setup, 'password');
      const early = await t.login('the-page-password');
      assert.deepEqual([early.status, early.json.setup], [409, 'password'], 'no sign-in before there is a username');
      assert.equal((await choose('sam', 'the-env-password')).status, 403);
      assert.equal((await choose('sam', undefined)).status, 403);
      const bad = await choose('not a name', 'the-page-password');
      assert.equal(bad.status, 400);
      assert.match(bad.json.error, /username/);
      assert.equal((await t.call('/api/me')).json.setup, 'password', 'still to do');

      const made = await choose(' Sam ', 'the-page-password');
      assert.equal(made.status, 200);
      assert.match(made.headers.get('set-cookie'), /captain_session=/, 'signed in straight away');
      assert.equal((await t.call('/api/me')).json.setup, null);
      assert.equal((await choose('eve', 'the-page-password')).status, 409, 'only once');
      assert.equal((await t.login('the-page-password', 'sam')).status, 200);
      assert.deepEqual((await t.call('/api/settings/users')).json.users.map((u) => [u.name, u.role]), [['sam', 'admin']]);
      assert.equal((await t.login('the-page-password', 'admin')).status, 401, 'no built-in name');
    } finally { await t.close(); }
  } finally { closeDb(dir); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('choosing a username locks out after five wrong passwords, like signing in', async () => {
  const t = await start({ users: createUsers(), oldPassword: hashPassword('the-old-password'), trustProxy: true });
  const choose = (password) => fetch(`${t.base}/api/setup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.77' }, body: JSON.stringify({ name: 'sam', password }),
  }).then((r) => r.status);
  try {
    for (let i = 0; i < 5; i += 1) assert.equal(await choose(`wrong-${i}`), 403);
    assert.equal(await choose('the-old-password'), 429);
  } finally { await t.close(); }
});

test('reset-password.js gives a new password from the host', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-users-'));
  const run = (...args) => spawnSync(process.execPath, ['src/reset-password.js', ...args], { encoding: 'utf8', env: { ...process.env, DATA_DIR: dir }, cwd: new URL('..', import.meta.url) });
  try {
    const pw = (r) => /assword: (\S{16})/.exec(r.stdout)?.[1];
    assert.match(run().stdout, /no admin yet/);
    assert.equal(run('not a name').status, 1);
    const first = pw(run('Ann'));
    const users = createUsers({ dataDir: dir });
    assert.equal(users.verify('ann', first).role, 'admin', 'makes the first admin when there is none');
    const kim = users.add({ name: 'kim', role: 'viewer', password: PW });
    users.update(kim.id, { off: true });
    const ann = pw(run());
    const forKim = pw(run('Kim'));
    const after = createUsers({ dataDir: dir });
    assert.equal(after.verify('ann', ann).name, 'ann', 'the only admin without a name given');
    assert.equal(after.verify('kim', forKim).role, 'viewer', 'and it is on again');
    const bad = run('nobody');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /ann \(admin\), kim \(viewer\)/);
  } finally { closeDb(dir); fs.rmSync(dir, { recursive: true, force: true }); }
});
