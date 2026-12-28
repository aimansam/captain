import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start } from './helpers.js';
import * as demo from '../src/demo.js';
import { getDb } from '../src/core/db.js';
import { createRoutes } from '../src/http/routes.js';
import { createSettingsRoutes } from '../src/http/settings-routes.js';
import { canonicalPath, createGuessLimit, refusal, roleOf } from '../src/http/roles.js';

const VIEWER = 'viewer-token-for-tests';
const OPERATOR = 'operator-token-for-tests';
const ADMIN = 'admin-token-for-tests';
const KEYS = { CAPTAIN_VIEWER_TOKEN: VIEWER, CAPTAIN_OPERATOR_TOKEN: OPERATOR, CAPTAIN_ADMIN_TOKEN: ADMIN };

async function withEnv(env, fn) {
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

const request = (base, route, { method = 'GET', headers = {} } = {}) => fetch(base + route, {
  method,
  headers: { ...headers, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
  body: method === 'GET' ? undefined : '{}',
});

// Every route of the API, with something in place of its parameters.
const routes = [createRoutes(demo), createSettingsRoutes({ backend: demo })]
  .flatMap((r) => r.stack).filter((l) => l.route)
  .flatMap((l) => Object.keys(l.route.methods).map((m) => ({
    method: m.toUpperCase(), path: l.route.path.replace(/:\w+/g, 'shop'),
  })));

const spellings = (p) => [
  `${p}/`, `${p}//`, `/${p}`, p.toUpperCase(),
  p.replace(/\/([a-z])/g, (_m, c) => `/${c.toUpperCase()}`),
  p.replace(/([a-z])(?=\/?$)/, (c) => `%${c.charCodeAt(0).toString(16)}`),
];

test('the role rules hold for every spelling of a path', () => {
  assert.equal(canonicalPath('/System//Update/'), '/system/update');
  assert.equal(canonicalPath('/'), '/');
  for (const p of ['/settings', '/Settings/', '/projects/shop/Compose', '/compose/projects', '/system/update/edit/']) {
    assert.equal(refusal('viewer', 'GET', p), 'admin', p);
    assert.equal(refusal('operator', 'GET', p), 'admin', p);
    assert.equal(refusal('admin', 'GET', p), null, p);
  }
  for (const p of ['/system/restore/', '/System/Restore', '/system/update', '/system/update/settings/']) {
    assert.equal(refusal('operator', 'POST', p), 'admin', p);
  }
  assert.equal(refusal('operator', 'GET', '/system/update'), null);
  assert.equal(refusal('operator', 'POST', '/cleanup'), null);
  assert.equal(refusal('viewer', 'POST', '/cleanup'), 'read-only');
  assert.equal(refusal('someone', 'POST', '/cleanup'), 'read-only', 'an unknown role gets the least');
});

test('no route answers under another spelling of its path, whatever the role', async () => {
  assert.ok(routes.length > 45 && routes.some((r) => r.path === '/settings'), 'the routes were found');
  await withEnv(KEYS, async () => {
    const t = await start();
    try {
      const bad = [];
      await Promise.all([VIEWER, OPERATOR, ADMIN].flatMap((token) => routes.flatMap((r) => spellings(r.path).map(async (p) => {
        const res = await request(t.base, `/api${p}`, { method: r.method, headers: { Authorization: `Bearer ${token}` } });
        await res.arrayBuffer();
        // An encoded last word can be a parameter's value (/projects/:name/:action), refused as a bad one.
        const refused = p.includes('%') ? [400, 403, 404] : [403, 404];
        if (!refused.includes(res.status)) bad.push(`${token} ${r.method} ${p} -> ${res.status}`);
      }))));
      assert.deepEqual(bad, []);
    } finally { await t.close(); }
  });
});

test('an operator can’t set tokens and a viewer can’t read compose files', async () => {
  await withEnv(KEYS, async () => {
    const t = await start();
    try {
      for (const p of ['/api/settings', '/api/Settings', '/api/settings/', '/API/SETTINGS']) {
        const res = await fetch(t.base + p, {
          method: 'PUT', headers: { Authorization: `Bearer ${OPERATOR}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ changes: { CAPTAIN_ADMIN_TOKEN: 'chosen-by-the-operator' } }),
        });
        assert.equal(res.status, 403, p);
      }
      assert.equal(process.env.CAPTAIN_ADMIN_TOKEN, ADMIN);
      for (const p of ['/api/projects/shop/compose', '/api/projects/shop/Compose', '/api/Projects/shop/compose/']) {
        assert.equal((await request(t.base, p, { headers: { Authorization: `Bearer ${VIEWER}` } })).status, 403, p);
      }
      assert.equal((await request(t.base, '/api/projects/shop/compose', { headers: { Authorization: `Bearer ${ADMIN}` } })).status, 200);
    } finally { await t.close(); }
  });
});

test('single sign-on roles follow the same rules', async () => {
  await withEnv({ CAPTAIN_SSO_HEADER: 'X-User', CAPTAIN_SSO_TRUST_PROXY: 'true', CAPTAIN_SSO_ROLE: 'operator' }, async () => {
    const t = await start({ trustProxy: 'loopback' });
    try {
      const status = async (p, method) => (await request(t.base, p, { method, headers: { 'X-User': 'sam' } })).status;
      assert.equal(await status('/api/containers'), 200);
      assert.equal(await status('/api/Settings'), 403);
      assert.equal(await status('/api/system/restore/', 'POST'), 403);
    } finally { await t.close(); }
  });
});

test('the guess limit counts different wrong tokens, per address, for a while', () => {
  let t = 1_000_000;
  const g = createGuessLimit({ max: 3, windowMs: 60_000, maxTracked: 2, now: () => t });
  for (let i = 0; i < 50; i += 1) g.wrong('a', 'an-old-token');
  assert.equal(g.blockedFor('a'), 0, 'one stale token never blocks');
  g.wrong('a', 'x'); g.wrong('a', 'y');
  assert.equal(g.blockedFor('a'), 60);
  assert.equal(g.blockedFor('b'), 0);
  t += 60_000;
  assert.equal(g.blockedFor('a'), 0, 'over after the window');
  for (const ip of ['1', '2', '3']) for (const x of 'pqr') g.wrong(ip, x);
  assert.equal(g.blockedFor('1'), 0, 'the oldest address is dropped');
  assert.ok(g.blockedFor('3') > 0);
});

test('guessing tokens is blocked on every endpoint that takes one', async () => {
  const ways = {
    api: (base, x) => request(base, '/api/containers', { headers: { Authorization: `Bearer ${x}` } }),
    me: (base, x) => request(base, '/api/me', { headers: { Authorization: `Bearer ${x}` } }),
    webhook: (base, x) => request(base, '/api/webhooks/ci', { method: 'POST', headers: { 'X-Captain-Token': x } }),
  };
  await withEnv({ ...KEYS, CAPTAIN_WEBHOOK_TOKEN: 'webhook-token-for-tests' }, async () => {
    for (const [name, send] of Object.entries(ways)) {
      const t = await start();
      try {
        for (let i = 0; i < 10; i += 1) assert.notEqual((await send(t.base, `wrong-${i}`)).status, 429, name);
        const res = await send(t.base, 'wrong-again');
        assert.equal(res.status, 429, name);
        assert.ok(Number(res.headers.get('retry-after')) > 0);
        assert.equal((await ways.api(t.base, ADMIN)).status, 429, 'a right guess isn’t told apart while blocked');
        assert.equal((await t.login()).status, 200, 'the password still signs in');
        assert.equal((await t.call('/api/containers')).status, 200, 'and its session works');
      } finally { await t.close(); }
    }
  });
});

test('with no token set, a bearer header is refused and not counted', async () => {
  assert.equal(roleOf('', { CAPTAIN_ADMIN_TOKEN: '' }), null);
  const t = await start();
  try {
    for (let i = 0; i < 12; i += 1) {
      assert.equal((await request(t.base, '/api/containers', { headers: { Authorization: `Bearer x${i}` } })).status, 401);
    }
  } finally { await t.close(); }
});

test('the database, which holds saved tokens, is readable by its owner only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-db-mode-'));
  const file = path.join(dir, 'captain.db');
  fs.writeFileSync(file, '', { mode: 0o644 }); // as older versions left it
  const db = getDb(dir);
  db.exec("INSERT INTO state_docs VALUES ('x', '1', 1)");
  for (const f of fs.readdirSync(dir)) assert.equal(fs.statSync(path.join(dir, f)).mode & 0o777, 0o600, f);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
