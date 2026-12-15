import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';

test('API tokens enforce viewer/operator/admin roles', async () => {
  process.env.CAPTAIN_VIEWER_TOKEN = 'viewer-token';
  process.env.CAPTAIN_OPERATOR_TOKEN = 'operator-token';
  process.env.CAPTAIN_ADMIN_TOKEN = 'admin-token';
  const t = await start();
  const call = async (path, { method = 'GET', token, body } = {}) => {
    const res = await fetch(t.base + path, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  };

  assert.equal((await call('/api/containers')).status, 401);
  assert.equal((await call('/api/containers', { token: 'bad' })).status, 401);
  const me = await call('/api/me', { token: 'viewer-token' });
  assert.deepEqual([me.status, me.json.authed, me.json.role], [200, true, 'viewer']);
  assert.equal((await call('/api/containers', { token: 'viewer-token' })).status, 200);
  assert.equal((await call('/api/cleanup', { method: 'POST', token: 'viewer-token', body: {} })).status, 403);
  assert.equal((await call('/api/cleanup', { method: 'POST', token: 'operator-token', body: {} })).status, 200);
  assert.equal((await call('/api/system/restore', { method: 'POST', token: 'operator-token', body: {} })).status, 403);
  assert.equal((await call('/api/system/restore', { method: 'POST', token: 'admin-token', body: {} })).status, 400);
  delete process.env.CAPTAIN_VIEWER_TOKEN;
  delete process.env.CAPTAIN_OPERATOR_TOKEN;
  delete process.env.CAPTAIN_ADMIN_TOKEN;
  await t.close();
});
