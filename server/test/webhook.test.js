import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';

test('CI webhook requires configured token and rejects bad input', async () => {
  delete process.env.CAPTAIN_WEBHOOK_TOKEN;
  const t = await start();
  let r = await fetch(`${t.base}/api/webhooks/ci`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 404, 'disabled when no token configured');

  process.env.CAPTAIN_WEBHOOK_TOKEN = 'ci-secret';
  r = await fetch(`${t.base}/api/webhooks/ci`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-captain-token': 'wrong' }, body: '{}',
  });
  assert.equal(r.status, 403);
  r = await fetch(`${t.base}/api/webhooks/ci`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-captain-token': 'ci-secret' },
    body: JSON.stringify({ action: 'bogus' }),
  });
  assert.equal(r.status, 400);
  r = await fetch(`${t.base}/api/webhooks/ci`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-captain-token': 'ci-secret' },
    body: JSON.stringify({ action: 'check' }),
  });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).ok, true);
  delete process.env.CAPTAIN_WEBHOOK_TOKEN;
  await t.close();
});
