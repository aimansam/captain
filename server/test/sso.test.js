import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';

test('trusted proxy SSO header auth requires explicit trust and enforces role', async () => {
  process.env.CAPTAIN_SSO_HEADER = 'X-Forwarded-User';
  process.env.CAPTAIN_SSO_TRUST_PROXY = 'true';
  process.env.CAPTAIN_SSO_ROLE = 'operator';
  const untrusted = await start();
  let r = await fetch(`${untrusted.base}/api/containers`, { headers: { 'x-forwarded-user': 'alice' } });
  assert.equal(r.status, 401, 'header ignored without trustProxy/trust env');
  await untrusted.close();

  const trusted = await start({ trustProxy: 'loopback' });
  r = await fetch(`${trusted.base}/api/me`, { headers: { 'x-forwarded-user': 'alice' } });
  const me = await r.json();
  assert.deepEqual([r.status, me.authed, me.role, me.user], [200, true, 'operator', 'alice']);
  r = await fetch(`${trusted.base}/api/cleanup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-user': 'alice' }, body: '{}' });
  assert.equal(r.status, 200);
  r = await fetch(`${trusted.base}/api/system/restore`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-user': 'alice' }, body: '{}' });
  assert.equal(r.status, 403, 'operator SSO cannot restore');

  delete process.env.CAPTAIN_SSO_HEADER;
  delete process.env.CAPTAIN_SSO_TRUST_PROXY;
  delete process.env.CAPTAIN_SSO_ROLE;
  await trusted.close();
});

const withSso = async (opts, fn) => {
  Object.assign(process.env, { CAPTAIN_SSO_HEADER: 'X-Forwarded-User', CAPTAIN_SSO_TRUST_PROXY: 'true', CAPTAIN_SSO_ROLE: 'admin' });
  const warnings = [];
  const { warn } = console;
  console.warn = (m) => warnings.push(m);
  const s = await start(opts);
  try {
    const ask = (path) => fetch(`${s.base}${path}`, { headers: { 'x-forwarded-user': 'mallory' } });
    await fn(ask, warnings, s);
  } finally {
    console.warn = warn;
    for (const k of ['CAPTAIN_SSO_HEADER', 'CAPTAIN_SSO_TRUST_PROXY', 'CAPTAIN_SSO_ROLE']) delete process.env[k];
    await s.close();
  }
};

test('the SSO header is ignored from an address that is not the proxy', () =>
  withSso({ trustProxy: '10.9.9.9' }, async (ask, warnings, s) => {
    assert.equal((await ask('/api/containers')).status, 401);
    const me = await (await ask('/api/me')).json();
    assert.deepEqual([me.authed, me.role, me.user], [false, null, null]);
    // X-Forwarded-For can't pretend to be the proxy.
    const r = await fetch(`${s.base}/api/containers`, { headers: { 'x-forwarded-user': 'mallory', 'x-forwarded-for': '10.9.9.9' } });
    assert.equal(r.status, 401);
    assert.equal(warnings.length, 1, 'warned once, not for every request');
    assert.match(warnings[0], /X-Forwarded-User header: it came from 127\.0\.0\.1, which isn't in TRUST_PROXY/);
    assert.doesNotMatch(warnings[0], /mallory/);
  }));

for (const trustProxy of [1, true]) {
  test(`SSO needs the proxy's address: TRUST_PROXY=${trustProxy} is refused`, () =>
    withSso({ trustProxy }, async (ask, warnings, s) => {
      assert.equal((await ask('/api/containers')).status, 401);
      assert.equal((await ask('/api/me').then((r) => r.json())).authed, false);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /set TRUST_PROXY to the proxy's address or subnet/);
      await s.login();
      assert.equal((await s.call('/api/containers')).status, 200, 'the password still works');
    }));
}

test('SSO accepts the proxy by address and by subnet', async () => {
  for (const trustProxy of ['127.0.0.1', '10.9.9.9, 127.0.0.0/8']) {
    await withSso({ trustProxy }, async (ask, warnings) => {
      assert.equal((await ask('/api/containers')).status, 200, trustProxy);
      assert.deepEqual(warnings, []);
    });
  }
});
