import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start } from './helpers.js';
import { createSettings, passwordProblem, validTrustProxy, validateSetting, SETTINGS } from '../src/core/settings.js';

const def = (key) => SETTINGS.find((s) => s.key === key);

test('settings are checked by type before they are saved', () => {
  assert.deepEqual(validateSetting(def('SCAN_INTERVAL_HOURS'), '24'), { value: '24' });
  assert.ok(validateSetting(def('SCAN_INTERVAL_HOURS'), '-1').error);
  assert.ok(validateSetting(def('SCAN_INTERVAL_HOURS'), '1.5').error);
  assert.deepEqual(validateSetting(def('UPDATE_CHECK'), false), { value: 'false' });
  assert.ok(validateSetting(def('UPDATE_CHECK'), 'yes').error);
  assert.ok(validateSetting(def('NOTIFY_WEBHOOK_URL'), 'file:///etc/passwd').error);
  assert.deepEqual(validateSetting(def('NOTIFY_WEBHOOK_URL'), 'https://hooks.example/x'), { value: 'https://hooks.example/x' });
  assert.ok(validateSetting(def('CAPTAIN_ADMIN_TOKEN'), 'short').error);
  assert.ok(validateSetting(def('TRIVY_DB_REPOSITORY'), 'a\nb').error);
  assert.ok(validateSetting(def('COPA_BUILDKIT_ADDR'), 'http://x').error);
  assert.deepEqual(validateSetting(def('COPA_BUILDKIT_ADDR'), 'docker-container://buildkitd'), { value: 'docker-container://buildkitd' });
  assert.ok(validTrustProxy('1') && validTrustProxy('loopback, 10.0.0.0/8') && !validTrustProxy('evil host'));
  assert.ok(passwordProblem('short') && passwordProblem('change-me') && !passwordProblem('long enough'));
});

test('saved settings replace the .env value, go into the environment, and can be reset', () => {
  const env = { SCAN_INTERVAL_HOURS: '6', CAPTAIN_ADMIN_TOKEN: 'from-env-token-123456' };
  const s = createSettings({ dataDir: null, env });
  const seen = [];
  s.onChange((keys) => seen.push(keys));
  s.applyToEnv();
  const item = (key) => s.list().find((i) => i.key === key);
  assert.deepEqual([item('SCAN_INTERVAL_HOURS').value, item('SCAN_INTERVAL_HOURS').source], ['6', 'env']);
  assert.equal(item('PATCH_MAX_AGE_DAYS').source, 'default');
  // Secrets are never sent back, only whether they are set.
  assert.equal(item('CAPTAIN_ADMIN_TOKEN').value, undefined);
  assert.deepEqual([item('CAPTAIN_ADMIN_TOKEN').set, item('CAPTAIN_ADMIN_TOKEN').envSet], [true, true]);

  assert.deepEqual(s.update({ SCAN_INTERVAL_HOURS: 24, UPDATE_CHECK: false }), ['SCAN_INTERVAL_HOURS', 'UPDATE_CHECK']);
  assert.deepEqual([env.SCAN_INTERVAL_HOURS, env.UPDATE_CHECK], ['24', 'false']);
  assert.equal(item('SCAN_INTERVAL_HOURS').source, 'captain');
  assert.deepEqual(seen, [['SCAN_INTERVAL_HOURS', 'UPDATE_CHECK']]);
  // Nothing changed: nothing reported.
  assert.deepEqual(s.update({ SCAN_INTERVAL_HOURS: '24' }), []);

  // Every problem at once, and nothing saved.
  assert.throws(() => s.update({ SCAN_INTERVAL_HOURS: 'x', READ_ONLY: 'false', PATCH_MAX_AGE_DAYS: 5 }), (e) => e.status === 400 && /READ_ONLY/.test(e.message) && /whole number/.test(e.message));
  assert.equal(env.PATCH_MAX_AGE_DAYS, undefined);

  s.update({ SCAN_INTERVAL_HOURS: null, CAPTAIN_ADMIN_TOKEN: '' });
  assert.equal(env.SCAN_INTERVAL_HOURS, '6');
  assert.equal(env.CAPTAIN_ADMIN_TOKEN, '');
  assert.equal(item('CAPTAIN_ADMIN_TOKEN').set, false);
});

test('a password set in Captain is stored hashed and replaces the .env one', () => {
  const s = createSettings({ dataDir: null, env: {} });
  assert.equal(s.password.isSet(), false);
  assert.throws(() => s.password.set('short'), /at least 8/);
  s.password.set('a new password');
  assert.ok(s.password.verify('a new password'));
  assert.ok(!s.password.verify('a new passwordX'));
  const first = s.password.stamp();
  s.password.set('another password');
  assert.notEqual(s.password.stamp(), first);
  assert.equal(s.password.info().changedHere, true);
  s.password.clear();
  assert.equal(s.password.isSet(), false);
});

async function startWith(opts = {}) {
  const settings = createSettings({ dataDir: null, env: {} });
  const t = await start({ settings, ...opts });
  await t.login();
  return { ...t, settings };
}

test('GET and PUT /api/settings save live settings, and refuse what isn’t allowed', async () => {
  const t = await startWith();
  try {
    const r = await t.call('/api/settings');
    assert.equal(r.status, 200);
    assert.ok(r.json.items.some((i) => i.key === 'SCAN_INTERVAL_HOURS'));
    assert.ok(r.json.host.some((i) => i.key === 'READ_ONLY'));
    assert.equal(r.json.onboarding.show, false, 'the demo isn’t a new install');

    const bad = await t.call('/api/settings', { method: 'PUT', body: { changes: { SCAN_INTERVAL_HOURS: 'often' } } });
    assert.equal(bad.status, 400);
    // Over plain HTTP the secure cookie would lock everyone out.
    const secure = await t.call('/api/settings', { method: 'PUT', body: { changes: { SECURE_COOKIE: true } } });
    assert.equal(secure.status, 400);
    assert.match(secure.json.error, /HTTPS/);

    const ok = await t.call('/api/settings', { method: 'PUT', body: { changes: { ACTION_HISTORY_MAX: 300 } } });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json.changed, ['ACTION_HISTORY_MAX']);
    const log = await t.call('/api/security/actions');
    assert.match(JSON.stringify(log.json), /Settings changed: Actions kept/);

    const setup = await t.call('/api/settings/onboarding', { method: 'PUT', body: { done: true } });
    assert.equal(setup.json.onboarding.done, true);
  } finally {
    t.settings.update({ ACTION_HISTORY_MAX: null });
    await t.close();
  }
});

test('settings are for admins only, and blocked in read-only mode', async () => {
  process.env.CAPTAIN_OPERATOR_TOKEN = 'operator-token-for-tests';
  const t = await startWith();
  const ro = await startWith({ readOnly: true });
  try {
    const res = await fetch(`${t.base}/api/settings`, { headers: { Authorization: 'Bearer operator-token-for-tests' } });
    assert.equal(res.status, 403);
    const blocked = await ro.call('/api/settings', { method: 'PUT', body: { changes: { ACTION_HISTORY_MAX: 300 } } });
    assert.equal(blocked.status, 403);
    assert.equal((await ro.call('/api/settings')).json.onboarding.show, false);
  } finally {
    delete process.env.CAPTAIN_OPERATOR_TOKEN;
    await t.close();
    await ro.close();
  }
});

test('changing the password needs the current one and signs other sessions out', async () => {
  const t = await startWith({ demo: false });
  const other = await start({ settings: t.settings, demo: false });
  try {
    await other.login();
    const wrong = await t.call('/api/settings/password', { method: 'POST', body: { current: 'nope', next: 'brand new pass' } });
    assert.equal(wrong.status, 403);
    const short = await t.call('/api/settings/password', { method: 'POST', body: { current: 'correct-horse', next: 'short' } });
    assert.equal(short.status, 400);
    const ok = await t.call('/api/settings/password', { method: 'POST', body: { current: 'correct-horse', next: 'brand new pass' } });
    assert.equal(ok.status, 200);
    // The other session was signed with the old password.
    assert.equal((await other.call('/api/containers')).status, 401);
    assert.equal((await other.login('correct-horse')).status, 401);
    assert.equal((await other.login('brand new pass')).status, 200);
  } finally {
    await other.close();
    await t.close();
  }
});

test('the demo keeps its password', async () => {
  const t = await startWith();
  try {
    const r = await t.call('/api/settings/password', { method: 'POST', body: { current: 'correct-horse', next: 'brand new pass' } });
    assert.equal(r.status, 403);
  } finally {
    await t.close();
  }
});

test('container settings: preview, apply, confirm a new address, or go back', async () => {
  const t = await startWith();
  try {
    const info = await t.call('/api/settings/container');
    assert.equal(info.json.available, true);
    assert.equal(info.json.config.port, 8787);

    const bad = await t.call('/api/settings/container/preview', { method: 'POST', body: { port: 70000 } });
    assert.equal(bad.status, 400);

    const p = await t.call('/api/settings/container/preview', { method: 'POST', body: { port: 9000 } });
    assert.equal(p.status, 200);
    assert.equal(p.json.addressChanged, true);
    assert.deepEqual(p.json.changes, [{ key: 'PORT', from: '8787', to: '9000' }]);
    assert.doesNotMatch(JSON.stringify(p.json), /ADMIN_PASSWORD='/, 'the .env text isn’t sent');

    const stale = await t.call('/api/settings/container', { method: 'POST', body: { port: 9000, hash: { compose: 'x', env: 'y' } } });
    assert.equal(stale.status, 409);
    const applied = await t.call('/api/settings/container', { method: 'POST', body: { port: 9000, hash: p.json.hash } });
    assert.equal(applied.status, 202);
    const waiting = await t.call('/api/settings');
    assert.ok(waiting.json.container.confirm.secondsLeft > 0);

    const undo = await t.call('/api/settings/container/undo', { method: 'POST' });
    assert.equal(undo.status, 202);
    assert.equal((await t.call('/api/settings/container')).json.config.port, 8787);

    const p2 = await t.call('/api/settings/container/preview', { method: 'POST', body: { port: 9001 } });
    await t.call('/api/settings/container', { method: 'POST', body: { port: 9001, hash: p2.json.hash } });
    const c = await t.call('/api/settings/container/confirm', { method: 'POST' });
    assert.equal(c.status, 200);
    assert.equal(c.json.confirm, null);
    // Put it back for the other tests.
    const p3 = await t.call('/api/settings/container/preview', { method: 'POST', body: { port: 8787 } });
    await t.call('/api/settings/container', { method: 'POST', body: { port: 8787, hash: p3.json.hash } });
    await t.call('/api/settings/container/confirm', { method: 'POST' });
  } finally {
    await t.close();
  }
});

test('a new install shows the setup once, until it is done or skipped', async () => {
  const demo = await import('../src/demo.js');
  const t = await startWith({ backend: { ...demo, freshInstall: () => true } });
  try {
    assert.equal((await t.call('/api/settings')).json.onboarding.show, true);
    await t.call('/api/settings/onboarding', { method: 'PUT', body: { done: true } });
    assert.equal((await t.call('/api/settings')).json.onboarding.show, false);
    assert.equal((await t.call('/api/settings/onboarding', { method: 'PUT', body: { done: 'yes' } })).status, 400);
  } finally {
    await t.close();
  }
});

test('without a password, the setup code picks one once, and sessions survive with a kept key', async () => {
  const { createFirstRun, newSetupCode, normalCode } = await import('../src/core/first-run.js');
  assert.match(newSetupCode(), /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(normalCode(' abcd-efgh jkmn '), 'ABCDEFGHJKMN');
  const firstRun = createFirstRun({ dataDir: null, env: {} });
  assert.equal(firstRun.sessionSecret(), firstRun.sessionSecret(), 'made once, then kept');
  assert.equal(createFirstRun({ env: { SESSION_SECRET: 'x'.repeat(40) } }).sessionSecret(), 'x'.repeat(40));
  const code = firstRun.setupCode();

  const settings = createSettings({ dataDir: null, env: {} });
  const t = await start({ password: '', settings, firstRun, demo: false });
  try {
    const me = await t.call('/api/me');
    assert.deepEqual([me.json.authed, me.json.setup], [false, true]);
    assert.equal((await t.login('')).status, 409, 'nobody signs in before the setup');
    const wrong = await t.call('/api/setup', { method: 'POST', body: { code: 'AAAA-BBBB-CCCC', password: 'my own password' } });
    assert.deepEqual([wrong.status, wrong.json.left, wrong.json.renewed], [403, 4, false]);
    const short = await t.call('/api/setup', { method: 'POST', body: { code, password: 'short' } });
    assert.equal(short.status, 400);
    const ok = await fetch(`${t.base}/api/setup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code.toLowerCase().replace(/-/g, ' '), password: 'my own password' }),
    });
    assert.equal(ok.status, 200);
    const cookie = ok.headers.get('set-cookie').split(';')[0];
    const after = await fetch(`${t.base}/api/me`, { headers: { Cookie: cookie } }).then((r) => r.json());
    assert.deepEqual([after.authed, after.setup], [true, false]);
    // Used once: the code is gone, and setting up again is refused.
    const again = await t.call('/api/setup', { method: 'POST', body: { code, password: 'another password' } });
    assert.equal(again.status, 409);
    assert.notEqual(firstRun.setupCode(), code);
    assert.equal((await t.login('my own password')).status, 200);
  } finally {
    await t.close();
  }
});

test('five wrong setup codes make a new one, logged, and the count survives a restart', async () => {
  const { createFirstRun, MAX_WRONG } = await import('../src/core/first-run.js');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-firstrun-'));
  const logged = [];
  const log = (line) => logged.push(line);
  try {
    const firstRun = createFirstRun({ dataDir, env: {}, log });
    const code = firstRun.setupCode();
    for (let i = 1; i < MAX_WRONG - 1; i++) assert.deepEqual(firstRun.tryCode('AAAA-BBBB-CCCC'), { ok: false, left: MAX_WRONG - i, renewed: false });
    // A restart keeps both the code and how many wrong tries it has had.
    const restarted = createFirstRun({ dataDir, env: {}, log });
    assert.equal(restarted.setupCode(), code);
    assert.deepEqual(restarted.tryCode('nope'), { ok: false, left: 1, renewed: false });
    assert.deepEqual(logged, []);
    assert.deepEqual(restarted.tryCode('nope'), { ok: false, left: MAX_WRONG, renewed: true });
    const fresh = restarted.setupCode();
    assert.notEqual(fresh, code);
    assert.ok(logged.some((l) => l.includes(`Setup code: ${fresh}`)), 'the new code is in the log');
    assert.equal(restarted.tryCode(code).ok, false, 'the old code no longer works');
    assert.equal(restarted.tryCode(fresh).ok, true);
    assert.equal(createFirstRun({ dataDir, env: {}, log }).setupCode(), fresh, 'the new one is kept');

    // Over HTTP: the last wrong try says a new code was made; no lockout per address after it.
    const settings = createSettings({ dataDir: null, env: {} });
    const viaHttp = createFirstRun({ dataDir: null, env: {}, log });
    const first = viaHttp.setupCode();
    const t = await start({ password: '', settings, firstRun: viaHttp, demo: false });
    try {
      let r;
      for (let i = 0; i < MAX_WRONG; i++) r = await t.call('/api/setup', { method: 'POST', body: { code: 'AAAA-BBBB-CCCC', password: 'my own password' } });
      assert.deepEqual([r.status, r.json.renewed], [403, true]);
      assert.match(r.json.error, /new one/);
      assert.notEqual(viaHttp.setupCode(), first);
      const ok = await t.call('/api/setup', { method: 'POST', body: { code: viaHttp.setupCode(), password: 'my own password' } });
      assert.equal(ok.status, 200);
    } finally {
      await t.close();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
