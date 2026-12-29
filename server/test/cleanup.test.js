import { test } from 'node:test';
import assert from 'node:assert/strict';
import { danglingImages, judgeContainer, unusedImages, describeVolume, DATA_WARN_BYTES, STALE_DAYS } from '../src/containers/cleanup-rules.js';
import { start } from './helpers.js';

const MB = 1024 ** 2;
const hex = (c) => c.repeat(64);

test('only stale compose containers without their own data are pre-selected', () => {
  assert.equal(judgeContainer({ ageDays: 30, project: 'wiki', size: MB }).preselect, true);
  // Too fresh.
  assert.equal(judgeContainer({ ageDays: STALE_DAYS - 1, project: 'wiki', size: 0 }).preselect, false);
  // Never ran: no age, so not stale.
  assert.equal(judgeContainer({ ageDays: null, project: 'wiki' }).stale, false);
  // Started by hand: compose can't bring it back.
  const manual = judgeContainer({ ageDays: 30, project: null, size: 0 });
  assert.equal(manual.recreatable, false);
  assert.equal(manual.preselect, false);
  // Holds data outside a volume.
  const data = judgeContainer({ ageDays: 30, project: 'wiki', size: DATA_WARN_BYTES });
  assert.equal(data.hasData, true);
  assert.equal(data.preselect, false);
});

test('unused images skip used and dangling ones and sort biggest first', () => {
  const images = [
    { Id: 'sha256:a', RepoTags: ['nginx:1'], RepoDigests: ['nginx@sha256:x'], Size: 10, Created: 100 },
    { Id: 'sha256:b', RepoTags: ['app:dev', 'app:latest'], RepoDigests: [], Size: 50, Created: 200 },
    { Id: 'sha256:c', RepoTags: ['used:1'], RepoDigests: ['used@sha256:y'], Size: 99 },
    { Id: 'sha256:d', RepoTags: ['<none>:<none>'], Size: 70 },
  ];
  const out = unusedImages(images, [{ ImageID: 'sha256:c' }], new Set(['sha256:d']));
  assert.deepEqual(out.map((i) => i.id), ['sha256:b', 'sha256:a']);
  assert.deepEqual(out[0].tags, ['app:dev', 'app:latest']);
  assert.equal(out[0].local, true, 'no registry digest means it was built here');
  assert.equal(out[1].local, false);
  assert.equal(out[1].created, 100_000);
  const withBackup = unusedImages(images, [{ ImageID: 'sha256:c' }], new Set(['sha256:d']), new Set(['sha256:b']));
  assert.deepEqual(withBackup.map((i) => i.id), ['sha256:a'], 'patch backups kept for revert are not offered');
});

test('dangling images a container uses are listed with it, and tagged ones are not dangling', () => {
  const dangling = [
    { Id: 'sha256:free', Size: 5 },
    { Id: 'sha256:held', Size: 70 },
    { Id: 'sha256:live', Size: 90 },
    { Id: 'sha256:tagged', Size: 40 }, // containerd's untagged record of an image that has a tag
  ];
  const images = [...dangling.slice(0, 3).map((i) => ({ ...i, RepoTags: [] })), { Id: 'sha256:tagged', RepoTags: ['postgres:16-alpine-patched'], Size: 40 }];
  const containers = [
    { Id: 'c1', Names: ['/flag-1'], ImageID: 'sha256:held', State: 'exited' },
    { Id: 'c2', Names: ['/flag-2'], ImageID: 'sha256:held', State: 'created' },
    { Id: 'c3', Names: ['/web'], ImageID: 'sha256:live', State: 'running' },
  ];
  const d = danglingImages(dangling, images, containers);
  assert.deepEqual([d.count, d.size], [1, 5], 'only what Docker can delete');
  assert.deepEqual(d.inUse, [
    { id: 'sha256:live', size: 90, containers: [{ id: 'c3', name: 'web', running: true }] },
    { id: 'sha256:held', size: 70, containers: [{ id: 'c1', name: 'flag-1', running: false }, { id: 'c2', name: 'flag-2', running: false }] },
  ]);
  assert.deepEqual(unusedImages(images, containers, d.ids).map((i) => i.id), ['sha256:tagged'], 'offered by its tag once nothing uses it');
});

test('a dangling image goes once its container goes in the same cleanup', async () => {
  const t = await start();
  await t.login();
  const p = (await t.call('/api/cleanup/preview')).json;
  const [held] = p.images.inUse;
  assert.equal(held.containers[0].name, 'test-nginx');
  const r = (await t.call('/api/cleanup', { method: 'POST', body: { containers: [held.containers[0].id], images: true } })).json;
  assert.equal(r.removed.images, p.images.count + 1);
  assert.deepEqual((await t.call('/api/cleanup/preview')).json.images, { count: 0, size: 0, inUse: [] });
  await t.close();
});

test('volumes are grouped by compose label, then by name prefix; anonymous ones stand alone', () => {
  const labelled = describeVolume({ Name: 'data', Labels: { 'com.docker.compose.project': 'shop' }, UsageData: { Size: 5 } });
  assert.equal(labelled.project, 'shop');
  assert.equal(labelled.size, 5);
  assert.equal(describeVolume({ Name: 'wiki_db' }).project, 'wiki');
  assert.equal(describeVolume({ Name: 'scratch' }).project, null);
  const anon = describeVolume({ Name: hex('a'), UsageData: { Size: -1 } });
  assert.equal(anon.anonymous, true);
  assert.equal(anon.project, null);
  assert.equal(anon.size, 0, 'unknown size (-1) counts as 0');
});

test('preview carries the cleanup rules, unused images and grouped volumes', async () => {
  const t = await start();
  await t.login();
  const p = (await t.call('/api/cleanup/preview')).json;
  assert.equal(p.staleDays, STALE_DAYS);
  assert.equal(p.dataWarnBytes, DATA_WARN_BYTES);
  const wiki = p.containers.find((c) => c.name === 'wiki-app');
  assert.equal(wiki.preselect, true);
  assert.equal(wiki.volumes, 1);
  const old = p.containers.find((c) => c.name === 'old-experiment');
  assert.equal(old.recreatable, false);
  assert.equal(old.hasData, true);
  assert.equal(old.preselect, false);
  assert.ok(p.unusedImages.length > 0);
  assert.ok(p.unusedImages.every((im, i, a) => i === 0 || a[i - 1].size >= im.size));
  assert.ok(p.volumes.some((v) => v.anonymous));
  assert.ok(p.volumes.some((v) => v.project === 'testdb'));
  await t.close();
});

test('removes the chosen unused images and reports what was freed', async () => {
  const t = await start();
  await t.login();
  const before = (await t.call('/api/cleanup/preview')).json;
  const target = before.unusedImages[0];
  const r = await t.call('/api/cleanup', { method: 'POST', body: { unusedImages: [target.id] } });
  assert.equal(r.status, 200);
  assert.equal(r.json.removed.unusedImages, 1);
  assert.equal(r.json.freed.images, target.size);
  assert.equal(r.json.reclaimed, target.size);
  const after = (await t.call('/api/cleanup/preview')).json;
  assert.ok(!after.unusedImages.some((im) => im.id === target.id));
  assert.equal(after.unusedImages.length, before.unusedImages.length - 1);
  await t.close();
});

test('rejects a malformed unused image list', async () => {
  const t = await start();
  await t.login();
  for (const unusedImages of ['sha256:' + hex('a'), ['nginx:latest'], ['sha256:abc'], [hex('a')]]) {
    const r = await t.call('/api/cleanup', { method: 'POST', body: { unusedImages } });
    assert.equal(r.status, 400, JSON.stringify(unusedImages));
  }
  await t.close();
});
