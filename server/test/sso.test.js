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
