import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';

const get = async (t, path) => (await t.call(path)).json;
const idOf = async (t, name) => (await get(t, '/api/containers')).find((c) => c.name === name).id;
const imageOf = async (t, tag) => (await get(t, '/api/security/images')).find((i) => i.tags[0] === tag);

test('remediation endpoints require login', async () => {
  const t = await start();
  assert.equal((await t.call('/api/security/fix/abc/privileged')).status, 401);
  for (const p of ['/api/security/review', '/api/security/updates', '/api/security/compare']) {
    assert.equal((await t.call(p, { method: 'POST', body: {} })).status, 401, p);
  }
  await t.close();
});

test('a finding has an exact compose change for its service', async () => {
  const t = await start();
  await t.login();
  const fix = await get(t, `/api/security/fix/${await idOf(t, 'shop-postgres')}/db-port-exposed`);
  assert.deepEqual(fix.compose, { project: 'shop', service: 'postgres', files: ['/srv/stacks/shop/docker-compose.yml'] });
  assert.deepEqual(fix.changes[0].add, ['"127.0.0.1:5432:5432"']);
  assert.ok(fix.accept.change.add[0].startsWith('captain.security.ignore='));
  const mem = await get(t, `/api/security/fix/${await idOf(t, 'nginx-proxy')}/no-memory-limit`);
  assert.deepEqual(mem.changes[0].add, ['mem_limit: 128m'], 'sized from its memory use');
  assert.equal((await t.call(`/api/security/fix/${await idOf(t, 'pihole')}/not-a-check`)).status, 400);
  assert.equal((await t.call('/api/security/fix/..%2Fetc/privileged')).status, 400);
  await t.close();
});

test('image detail lists packages to upgrade, the update and how to apply it', async () => {
  const t = await start();
  await t.login();
  const img = await imageOf(t, 'linuxserver/sonarr:4');
  assert.equal(img.update.newerBuild, true);
  const d = await get(t, `/api/security/images/${encodeURIComponent(img.imageId)}`);
  assert.ok(d.packages.length > 0);
  assert.ok(d.packages.every((p) => p.fixedIn && p.count > 0));
  assert.deepEqual(d.update.compares.map((c) => [c.tag, c.status]), [['4', 'never']]);
  assert.deepEqual(d.apply.projects.map((p) => [p.project, p.rebuildable]), [['media', true]]);
  assert.equal(d.keys, undefined, 'scan keys stay on the server');

  const local = await imageOf(t, 'acme/shop-api:2.4.1');
  assert.equal(local.update.inRegistry, false);
  await t.close();
});

test('comparing an update scans it and says what it would fix', async () => {
  const t = await start();
  await t.login();
  const img = await imageOf(t, 'nginx:1.27-alpine');
  const compare = (tag) => t.call('/api/security/compare', { method: 'POST', body: { imageId: img.imageId, tag } });
  assert.equal((await compare('--help')).status, 400);
  assert.equal((await compare('9.9')).status, 400, 'only tags the update check found');
  const r = await compare('1.29-alpine');
  assert.equal(r.status, 202);
  assert.equal(r.json.ref, 'nginx:1.29-alpine');
  await new Promise((res) => setTimeout(res, 3000));
  const d = await get(t, `/api/security/images/${encodeURIComponent(img.imageId)}`);
  const c = d.update.compares.find((x) => x.tag === '1.29-alpine');
  assert.equal(c.status, 'done');
  assert.ok(c.fixed.total > 0);
  assert.equal(c.remaining + c.added.total, c.total);
  await t.close();
});

test('update checks and scans show progress', async () => {
  const t = await start();
  await t.login();
  assert.equal((await t.call('/api/security/updates', { method: 'POST', body: { all: true } })).status, 202);
  assert.equal((await get(t, '/api/security/status')).checkingUpdates, true);
  assert.equal((await imageOf(t, 'postgres:16')).update.status, 'checking');
  assert.equal((await t.call('/api/security/updates', { method: 'POST', body: { imageId: 'nope' } })).status, 400);
  await t.close();
});

test('config changes since the last review, and marking reviewed', async () => {
  const t = await start();
  await t.login();
  const before = (await get(t, '/api/security/checks')).changes;
  assert.deepEqual(before.added.map((x) => x.name), ['shop-postgres']);
  assert.deepEqual(before.fixed.map((x) => x.name).sort(), ['grafana', 'sonarr']);
  assert.equal((await t.call('/api/security/review', { method: 'POST' })).status, 200);
  const after = (await get(t, '/api/security/checks')).changes;
  assert.deepEqual([after.added, after.fixed], [[], []]);
  assert.ok(after.since > before.since);
  await t.close();
});

test('read-only mode allows update checks, comparisons and reviews, but not applying', async () => {
  const t = await start({ readOnly: true });
  await t.login();
  const img = await imageOf(t, 'redis:7-alpine');
  assert.equal((await t.call('/api/security/updates', { method: 'POST', body: { imageId: img.imageId } })).status, 202);
  await new Promise((res) => setTimeout(res, 1900));
  assert.equal((await t.call('/api/security/compare', { method: 'POST', body: { imageId: img.imageId, tag: '8-alpine' } })).status, 202);
  assert.equal((await t.call('/api/security/review', { method: 'POST' })).status, 200);
  assert.equal((await t.call('/api/projects/shop/rebuild', { method: 'POST', body: { pull: true } })).status, 403);
  assert.equal((await t.call('/api/security/patch', { method: 'POST', body: { imageId: img.imageId } })).status, 403);
  assert.equal((await t.call('/api/security/patch', { method: 'POST', body: { all: true } })).status, 403);
  assert.equal((await t.call('/api/security/score')).status, 200, 'the score is read-only');
  assert.equal((await t.call('/api/security/update-all', { method: 'POST' })).status, 403, 'read-only blocks writes');
  assert.equal((await t.call('/api/security/auto-update', { method: 'GET' })).status, 404, 'auto-update was removed');
  await t.close();
});

test('score, exposure and finding kinds', async () => {
  const t = await start();
  await t.login();
  const s = await get(t, '/api/security/score');
  assert.ok(s.score >= 0 && s.score <= 100);
  assert.match(s.grade, /^[A-F]$/);
  assert.deepEqual(s.parts.map((p) => p.key), ['config', 'vulns', 'upkeep', 'daemon']);
  assert.ok(s.fixFirst.length > 0 && s.fixFirst.every((i) => Array.isArray(i.to)));
  assert.ok(s.history.length > 1 && s.change);

  const imgs = await get(t, '/api/security/images');
  const jelly = imgs.find((i) => i.tags[0] === 'jellyfin/jellyfin:10.9');
  assert.equal(jelly.exposure.level, 'public');
  assert.ok(jelly.priority > 0);
  assert.equal(imgs.find((i) => i.tags[0] === 'redis:7-alpine').exposure.level, 'internal');

  const graf = imgs.find((i) => i.tags[0] === 'grafana/grafana:11');
  const d = await get(t, `/api/security/images/${encodeURIComponent(graf.imageId)}`);
  assert.ok(d.vulns.some((v) => v.kind === 'app' && v.type === 'gobinary' && v.target));
  assert.ok(d.packages.some((p) => p.kind === 'os') && d.packages.some((p) => p.kind === 'app'));
  await t.close();
});

test('patch: copies the image as <tag>-patched and reports what it fixed', async () => {
  const t = await start();
  await t.login();
  const img = await imageOf(t, 'nginx:1.27-alpine');
  const before = await get(t, `/api/security/images/${encodeURIComponent(img.imageId)}`);
  assert.equal(before.patch.plan.output, 'nginx:1.27-alpine-patched');
  const r = await t.call('/api/security/patch', { method: 'POST', body: { imageId: img.imageId } });
  assert.equal(r.status, 202);
  assert.equal(r.json.output, 'nginx:1.27-alpine-patched');
  assert.equal((await t.call('/api/security/patch', { method: 'POST', body: { imageId: img.imageId } })).status, 409);
  let after;
  for (let i = 0; i < 40; i += 1) {
    after = await get(t, `/api/security/images/${encodeURIComponent(img.imageId)}`);
    if (after.patch.result.status !== 'running') break;
    await new Promise((res) => setTimeout(res, 250));
  }
  assert.equal(after.patch.result.status, 'done');
  assert.equal(after.patch.result.fixed.total, before.vulns.filter((v) => v.kind === 'os' && v.fixed).length);
  assert.ok(after.patch.result.fixed.total > 0);
  await t.close();
});

test('patch: a single patch includes both system and app fixes', async () => {
  const t = await start();
  await t.login();
  const img = await imageOf(t, 'acme/shop-api:2.4.1');
  const before = await get(t, `/api/security/images/${encodeURIComponent(img.imageId)}`);
  assert.ok(before.patch.plan.ok, 'system packages are patchable');
  assert.ok(before.patch.appPlan?.ok, 'app libraries are patchable');
  const r = await t.call('/api/security/patch', { method: 'POST', body: { imageId: img.imageId } });
  assert.equal(r.status, 202);
  let after;
  for (let i = 0; i < 40; i += 1) {
    after = await get(t, `/api/security/images/${encodeURIComponent(img.imageId)}`);
    const res = after.patch.result;
    if (res?.status === 'done' && (!res.appPatch || res.appPatch.status !== 'running')) break;
    await new Promise((res) => setTimeout(res, 250));
  }
  assert.equal(after.patch.result.status, 'done');
  assert.equal(after.patch.result.appPatch?.status, 'done');
  assert.equal(after.patch.result.applyDone, false, 'auto-switch was off');
  const expected = before.vulns.filter((v) => v.fixed && ((v.kind === 'os' && before.patch.plan.ok) || (v.kind === 'app' && before.patch.appPlan?.ok))).length;
  assert.equal(after.patch.result.fixed.total, expected);
  assert.ok(after.patch.result.fixed.total > before.patch.plan.fixable, 'app findings were fixed too');
  await t.close();
});

test('patch all queues every scanned image with fixable system packages', async () => {
  const t = await start();
  await t.login();
  const images = await get(t, '/api/security/images');
  const eligible = images.filter((i) => i.patch?.plan?.ok && !['queued', 'running', 'done'].includes(i.patch?.result?.status));
  assert.ok(eligible.length > 0, 'demo has images with fixable system packages');
  assert.ok(images.every((i) => i.patch && typeof i.patch.available === 'boolean'));

  const r = await t.call('/api/security/patch', { method: 'POST', body: { all: true, apply: true } });
  assert.equal(r.status, 202);
  assert.equal(r.json.queued, eligible.length);

  const after = await get(t, '/api/security/images');
  for (const img of eligible) {
    const p = after.find((i) => i.imageId === img.imageId);
    assert.ok(['queued', 'running', 'done'].includes(p.patch.result.status), p.tags[0]);
    assert.equal(p.patch.result.autoApply, true);
  }
  const second = await t.call('/api/security/patch', { method: 'POST', body: { all: true } });
  assert.equal(second.status, 202);
  assert.equal(second.json.queued, 0, 'queued, running and already patched images are skipped');

  let progress;
  for (let i = 0; i < 20; i += 1) {
    progress = await get(t, '/api/security/progress');
    if (eligible.some((img) => progress.images[img.imageId]?.patch?.status === 'running')) break;
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.ok(eligible.some((img) => progress.images[img.imageId]?.patch?.status === 'running'));
  const running = eligible.filter((img) => progress.images[img.imageId]?.patch?.status === 'running');
  assert.equal(running.length, 1, 'batch patches run one at a time');
  assert.ok(progress.images[running[0].imageId].patch.output.endsWith('-patched'));
  assert.equal(progress.images[running[0].imageId].patch.autoApply, true);
  await t.close();
});
