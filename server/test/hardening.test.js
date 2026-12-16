import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start } from './helpers.js';
import { parseCookies, parseTrustProxy } from '../src/http/auth.js';
import { validName } from '../src/http/routes.js';
import { detectSelfId } from '../src/docker.js';
import { configureJobs, getJob, startJob } from '../src/deploy/rebuild.js';

const GRAFANA = Buffer.from('grafana').toString('hex').padEnd(64, '0');

async function session(t, password) {
  const r = await t.login(password);
  return r.headers.get('set-cookie').split(';')[0];
}

const post = (t, url, headers) => fetch(t.base + url, { method: 'POST', headers });

// ---- cross-origin writes -------------------------------------------------------

test('writes from another site or another app on the same host are refused', async () => {
  const t = await start();
  const Cookie = await session(t);
  const stop = `/api/containers/${GRAFANA}/stop`;

  for (const site of ['cross-site', 'same-site']) {
    assert.equal((await post(t, stop, { Cookie, 'Sec-Fetch-Site': site })).status, 403, site);
  }
  // Older browsers without Sec-Fetch-Site: judged by Origin.
  const form = { Cookie, Origin: 'http://127.0.0.1:9999', 'Content-Type': 'application/x-www-form-urlencoded' };
  assert.equal((await post(t, stop, form)).status, 403);
  assert.equal((await post(t, stop, { Cookie, Origin: 'null' })).status, 403);

  const containers = await (await fetch(`${t.base}/api/containers`, { headers: { Cookie } })).json();
  assert.equal(containers.find((c) => c.id === GRAFANA).state, 'running', 'nothing was stopped');
  await t.close();
});

test('writes from Captain itself and from non-browser clients still work', async () => {
  const t = await start();
  const Cookie = await session(t);
  const stop = `/api/containers/${GRAFANA}/restart`;
  assert.equal((await post(t, stop, { Cookie, 'Sec-Fetch-Site': 'same-origin' })).status, 200);
  assert.equal((await post(t, stop, { Cookie, Origin: t.base })).status, 200);
  assert.equal((await post(t, stop, { Cookie })).status, 200);
  // Reads are never blocked: cross-site GETs can't see the response anyway.
  const r = await fetch(`${t.base}/api/containers`, { headers: { Cookie, 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(r.status, 200);
  await t.close();
});

test('X-Forwarded-Host is only believed when the proxy is trusted', async () => {
  const headers = (Cookie) => ({ Cookie, Origin: 'https://captain.example.com', 'X-Forwarded-Host': 'captain.example.com' });
  const stop = `/api/containers/${GRAFANA}/restart`;

  const direct = await start();
  assert.equal((await post(direct, stop, headers(await session(direct)))).status, 403);
  await direct.close();

  const proxied = await start({ trustProxy: 'loopback' });
  assert.equal((await post(proxied, stop, headers(await session(proxied)))).status, 200);
  await proxied.close();
});

test('login itself is protected from cross-site posts', async () => {
  const t = await start();
  const r = await fetch(`${t.base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
    body: JSON.stringify({ password: 'correct-horse' }),
  });
  assert.equal(r.status, 403);
  await t.close();
});

// ---- headers -------------------------------------------------------------------

test('pages cannot be framed by other sites', async () => {
  const t = await start();
  const r = await t.call('/healthz', { auth: false });
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  await t.close();
});

// ---- cookies and sessions ------------------------------------------------------

test('an undecodable cookie from another app does not break Captain', async () => {
  const t = await start();
  const Cookie = await session(t);
  const r = await fetch(`${t.base}/api/containers`, { headers: { Cookie: `other_app=50%; ${Cookie}; x=%E0%A4%A` } });
  assert.equal(r.status, 200);
  const me = await fetch(`${t.base}/api/me`, { headers: { Cookie: 'other_app=50%' } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).authed, false);
  assert.deepEqual(parseCookies('a=1; bad=%zz; b=x%3Dy'), { a: '1', b: 'x=y' });
  await t.close();
});

test('changing the password ends existing sessions', async () => {
  const before = await start({ password: 'first-password' });
  const Cookie = await session(before, 'first-password');
  assert.equal((await fetch(`${before.base}/api/containers`, { headers: { Cookie } })).status, 200);
  await before.close();

  const sameSecretNewPassword = await start({ password: 'second-password' });
  assert.equal((await fetch(`${sameSecretNewPassword.base}/api/containers`, { headers: { Cookie } })).status, 401);
  await sameSecretNewPassword.close();
});

// ---- rate limit behind a proxy -------------------------------------------------

test('behind a trusted proxy, failed logins are counted per client, not per proxy', async () => {
  const t = await start({ trustProxy: 'loopback' });
  const attempt = (ip, password) => fetch(`${t.base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
    body: JSON.stringify({ password }),
  });
  for (let i = 0; i < 6; i++) await attempt('203.0.113.7', 'wrong');
  assert.equal((await attempt('203.0.113.7', 'correct-horse')).status, 429);
  assert.equal((await attempt('198.51.100.20', 'correct-horse')).status, 200, 'another client is not locked out');
  await t.close();
});

test('TRUST_PROXY values map to Express settings', () => {
  assert.equal(parseTrustProxy(''), false);
  assert.equal(parseTrustProxy(undefined), false);
  assert.equal(parseTrustProxy('false'), false);
  assert.equal(parseTrustProxy('true'), true);
  assert.equal(parseTrustProxy('1'), 1);
  assert.equal(parseTrustProxy('loopback, 10.0.0.0/8'), 'loopback, 10.0.0.0/8');
});

// ---- input validation ----------------------------------------------------------

test('container ids that could escape the Docker API path are refused', async () => {
  const t = await start();
  await t.login();
  for (const bad of ['..%2F..%2Finfo%3F', '.hidden', 'a%3Fb%3Dc', 'a%23b']) {
    assert.equal((await t.call(`/api/containers/${bad}/stop`, { method: 'POST' })).status, 400, bad);
    assert.equal((await t.call(`/api/containers/${bad}/logs`)).status, 400, bad);
  }
  for (const ok of ['grafana', 'my_app.web-1', GRAFANA]) assert.ok(validName(ok), ok);
  await t.close();
});

test('cleanup refuses malformed lists', async () => {
  const t = await start();
  await t.login();
  for (const body of [{ containers: ['../x'] }, { volumes: 'data' }, { networks: [{}] }]) {
    assert.equal((await t.call('/api/cleanup', { method: 'POST', body })).status, 400, JSON.stringify(body));
  }
  await t.close();
});

// ---- self detection ------------------------------------------------------------

test('Captain finds its own container ID even when the hostname is not the ID', () => {
  const id = '883c1678ce25ff624d75554378311f25026df8452db412315696793c6c9c38ae';
  const mountinfo = [
    '1650 1600 0:50 / / rw,relatime - overlay overlay rw',
    `1661 1651 7:0 /var/lib/docker/containers/${id}/hostname /etc/hostname rw,relatime - ext4 /dev/loop0 rw`,
  ].join('\n');
  assert.equal(detectSelfId(mountinfo, 'my-nas'), id, 'custom hostname or host network');
  assert.equal(detectSelfId('', '883c1678ce25'), '883c1678ce25', 'falls back to the default hostname');
  assert.equal(detectSelfId('', 'my-nas'), null, 'outside Docker: nothing is "self"');
});

// ---- rebuild job history -------------------------------------------------------

test('rebuild results survive a restart, and an unfinished one shows as interrupted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-jobs-'));
  try {
    fs.writeFileSync(path.join(dir, 'rebuild-jobs.json'), JSON.stringify([
      { id: 'old-1', project: 'shop', status: 'running', output: '$ docker compose up\n', step: 1, steps: 1, startedAt: 1 },
    ]));
    configureJobs({ dataDir: dir });
    const old = getJob('old-1');
    assert.equal(old.status, 'interrupted');
    assert.match(old.output, /interrupted/);

    const { jobId } = startJob('media', [['-e', 'console.log("built")']], { bin: process.execPath });
    const deadline = Date.now() + 5000;
    while (getJob(jobId).status === 'running' && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    assert.equal(getJob(jobId).status, 'done');

    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'rebuild-jobs.json'), 'utf8'));
    const job = saved.find((j) => j.id === jobId);
    assert.equal(job.status, 'done');
    assert.match(job.output, /built/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
