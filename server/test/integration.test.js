import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (t, path) => {
  const r = await t.call(path);
  return { status: r.status, json: r.json };
};

test('integration: patch+apply, revert, and action history endpoints work together', async () => {
  const t = await start();
  await t.login();
  const imgs = (await get(t, '/api/security/images')).json;
  const img = imgs.find((i) => i.status === 'done' && i.patch?.plan?.ok);
  assert.ok(img, 'demo has a scanned patchable image');
  try {
    const started = await t.call('/api/security/patch', {
      method: 'POST', body: { imageId: img.imageId, apply: true },
    });
    assert.equal(started.status, 202);

    let detail;
    for (let i = 0; i < 40; i += 1) {
      detail = (await get(t, `/api/security/images/${encodeURIComponent(img.imageId)}`)).json;
      if (detail.patch?.result?.status === 'done' && detail.patch?.result?.applyDone) break;
      await sleep(250);
    }
    assert.equal(detail.patch.result.status, 'done');
    assert.equal(detail.patch.result.applyDone, true);
    assert.equal(detail.applied?.source, detail.patch.result.appPatch?.status === 'done' ? 'app' : 'os');
    assert.ok(detail.applied?.patchedId);

    const reverted = await t.call('/api/security/revert', { method: 'POST', body: { imageId: img.imageId } });
    assert.equal(reverted.status, 202);
    detail = (await get(t, `/api/security/images/${encodeURIComponent(img.imageId)}`)).json;
    assert.equal(detail.applied, null);

    const actions = await get(t, '/api/security/actions');
    assert.equal(actions.status, 200);
    assert.ok(Array.isArray(actions.json.items));
    assert.ok(actions.json.retention.max >= 1);
  } finally {
    await t.close();
  }
});
