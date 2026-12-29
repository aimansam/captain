import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb } from '../src/core/db.js';
import { createUsers } from '../src/core/users.js';
import * as demo from '../src/demo.js';
import { start } from './helpers.js';

test('api requires login', async () => {
  const t = await start();
  assert.equal((await t.call('/api/containers', { auth: false })).status, 401);
  await t.close();
});

test('wrong password is rejected, right one grants access', async () => {
  const t = await start();
  assert.equal((await t.login('nope')).status, 401);
  assert.equal((await t.login()).status, 200);
  assert.equal((await t.call('/api/containers')).status, 200);
  await t.close();
});

test('session cookie is httpOnly and SameSite=Strict', async () => {
  const t = await start();
  const r = await t.login();
  const cookie = r.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  await t.close();
});

test('forged or tampered cookie is rejected', async () => {
  const t = await start();
  const forged = `captain_session=${Date.now() + 1e9}.deadbeef`;
  const r = await fetch(`${t.base}/api/containers`, { headers: { Cookie: forged } });
  assert.equal(r.status, 401);
  await t.close();
});

test('login is rate limited after repeated failures', async () => {
  const t = await start();
  let last;
  for (let i = 0; i < 6; i++) last = await t.login('wrong');
  assert.equal(last.status, 429);
  assert.equal((await t.login()).status, 429);
  await t.close();
});

test('logout clears the session', async () => {
  const t = await start();
  await t.login();
  const r = await t.call('/api/logout', { method: 'POST' });
  assert.match(r.headers.get('set-cookie'), /Max-Age=0/);
  await t.close();
});

test('healthz is public and reports status', async () => {
  const t = await start();
  const r = await t.call('/healthz', { auth: false });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  await t.close();
});

test('healthz says whether Captain works, not which versions it runs', async () => {
  const backend = { ...demo, health: async () => ({ ok: true, docker: true, dockerVersion: '29.1', scanner: { available: true, version: '0.77.0' } }) };
  const t = await start({ backend });
  assert.deepEqual((await t.call('/healthz', { auth: false })).json, { ok: true, docker: true, scanner: { available: true } });
  await t.close();
});

test('signing in to your own account doesn’t clear the wrong passwords for someone else’s', async () => {
  const users = createUsers({ seed: [
    { name: 'admin', role: 'admin', password: 'correct-horse' }, { name: 'kim', role: 'viewer', password: 'kims-password' },
  ] });
  const t = await start({ users });
  const answers = [];
  for (let i = 0; i < 8; i += 1) {
    answers.push((await t.login(`guess-${i}`)).status);
    if (i < 4) assert.equal((await t.login('kims-password', 'KIM ')).status, 200);
  }
  assert.deepEqual(answers, [401, 401, 401, 401, 401, 429, 429, 429]);
  await t.close();
});

test('signing in clears your own wrong passwords', async () => {
  const t = await start();
  for (let round = 0; round < 3; round += 1) {
    for (let i = 0; i < 4; i += 1) assert.equal((await t.login('typo')).status, 401);
    assert.equal((await t.login()).status, 200);
  }
  await t.close();
});

test('after signing out, a copy of the cookie is no use, also after a restart; other sessions stay', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-signout-'));
  const users = createUsers({ seed: [{ name: 'admin', role: 'admin', password: 'correct-horse' }] });
  const cookieOf = (r) => r.headers.get('set-cookie').split(';')[0];
  const status = async (t, Cookie) => (await fetch(`${t.base}/api/containers`, { headers: { Cookie } })).status;
  try {
    const t = await start({ users, dataDir });
    const other = cookieOf(await t.login());
    await new Promise((r) => setTimeout(r, 5));
    const mine = cookieOf(await t.login());
    assert.equal(await status(t, mine), 200);
    await t.call('/api/logout', { method: 'POST' });
    assert.equal(await status(t, mine), 401);
    assert.equal(await status(t, other), 200);
    await t.close();
    const again = await start({ users, dataDir });
    assert.equal(await status(again, mine), 401);
    assert.equal(await status(again, other), 200);
    await again.close();
  } finally {
    closeDb(dataDir);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
