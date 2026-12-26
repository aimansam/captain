import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';

// The demo backend keeps compose files in memory; these tests run in order and share them.

test('compose files, a Show fix proposal, save and restore through the API', async () => {
  const app = await start();
  try {
    await app.login();
    const v = await app.call('/api/projects/shop/compose');
    assert.equal(v.status, 200);
    assert.equal(v.json.editable, true);
    assert.equal(v.json.git, true);
    const file = v.json.files[0];
    assert.match(file.content, /- "5432:5432"/);

    const pg = (await app.call('/api/containers')).json.find((c) => c.name === 'shop-postgres');
    const p = await app.call(`/api/projects/shop/compose?container=${pg.id}&check=db-port-exposed`);
    assert.equal(p.json.proposal.ok, true);
    assert.match(p.json.proposal.content, /- "127\.0\.0\.1:5432:5432"/);

    const img = await app.call('/api/projects/shop/compose?from=redis:7-alpine&to=redis:8-alpine');
    assert.match(img.json.proposal.content, /image: redis:8-alpine/);

    // A broken file is refused with the line to look at, and nothing is written.
    const bad = await app.call('/api/projects/shop/compose', {
      method: 'PUT', body: { file: file.path, content: `${file.content}\tbroken: "\n`, baseHash: file.hash },
    });
    assert.equal(bad.status, 422);
    assert.ok(bad.json.line > 0);

    // Bodies above the 10 KB default limit are accepted here.
    const padded = `${p.json.proposal.content}${'# padding\n'.repeat(2000)}`;
    const saved = await app.call('/api/projects/shop/compose', {
      method: 'PUT', body: { file: file.path, content: padded, baseHash: file.hash },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.saved.kind, 'save');

    const stale = await app.call('/api/projects/shop/compose', {
      method: 'PUT', body: { file: file.path, content: file.content, baseHash: file.hash },
    });
    assert.equal(stale.status, 409);

    const version = await app.call(`/api/projects/shop/compose/versions/${saved.json.saved.id}`);
    assert.equal(version.json.content, file.content);

    const restored = await app.call('/api/projects/shop/compose/restore', { method: 'POST', body: { id: saved.json.saved.id } });
    assert.equal(restored.status, 200);
    assert.equal((await app.call('/api/projects/shop/compose')).json.files[0].content, file.content);

    const actions = (await app.call('/api/security/actions')).json.items.map((a) => a.kind);
    assert.deepEqual(actions.slice(0, 2), ['compose-restore', 'compose-edit']);

    assert.equal((await app.call('/api/projects/nope/compose')).status, 404);
    assert.equal((await app.call('/api/projects/..%2Fetc/compose')).status, 400);
  } finally {
    await app.close();
  }
});

test('read-only mode shows the files but refuses to save', async () => {
  const app = await start({ readOnly: true });
  try {
    await app.login();
    const v = await app.call('/api/projects/shop/compose');
    assert.equal(v.status, 200);
    const f = v.json.files[0];
    const put = await app.call('/api/projects/shop/compose', { method: 'PUT', body: { file: f.path, content: `${f.content}#\n`, baseHash: f.hash } });
    assert.equal(put.status, 403);
  } finally {
    await app.close();
  }
});

test('compose files are for admins only, reading included', async () => {
  process.env.CAPTAIN_VIEWER_TOKEN = 'viewer-token';
  process.env.CAPTAIN_OPERATOR_TOKEN = 'operator-token';
  process.env.CAPTAIN_ADMIN_TOKEN = 'admin-token';
  const app = await start();
  try {
    const get = (token, path = '/api/projects/shop/compose') =>
      fetch(app.base + path, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.status);
    assert.equal(await get('viewer-token'), 403);
    assert.equal(await get('operator-token'), 403);
    assert.equal(await get('operator-token', '/api/projects/shop/compose/versions/x'), 403);
    assert.equal(await get('operator-token', '/api/compose'), 403, 'the Compose tab too');
    assert.equal(await get('viewer-token', '/api/compose/projects/shop/delete'), 403);
    assert.equal(await get('admin-token'), 200);
    assert.equal(await get('operator-token', '/api/containers'), 200, 'other reads are unchanged');
  } finally {
    delete process.env.CAPTAIN_VIEWER_TOKEN;
    delete process.env.CAPTAIN_OPERATOR_TOKEN;
    delete process.env.CAPTAIN_ADMIN_TOKEN;
    await app.close();
  }
});

test('the Compose tab: list, create, deploy, .env, delete through the API', async () => {
  const app = await start();
  try {
    await app.login();
    const list = await app.call('/api/compose');
    assert.equal(list.status, 200);
    assert.equal(list.json.root, '/srv/stacks');
    assert.equal(list.json.canCreate, true);
    const shop = list.json.projects.find((p) => p.name === 'shop');
    assert.equal(shop.editable, true);
    assert.equal(shop.canDelete, true);
    assert.equal(list.json.projects.find((p) => p.name === 'wiki').reachable, false);

    const content = 'services:\n  web:\n    image: nginx:1.27-alpine\n    ports:\n      - "127.0.0.1:8090:80"\n';
    const bad = await app.call('/api/compose/projects', { method: 'POST', body: { name: 'blog', content: 'services:\n\tweb: {}\n' } });
    assert.equal(bad.status, 422);
    assert.equal(bad.json.line, 2);
    const made = await app.call('/api/compose/projects', { method: 'POST', body: { name: 'blog', content, env: 'TAG=1\n', deploy: true } });
    assert.equal(made.status, 200);
    assert.ok(made.json.jobId);
    assert.equal((await app.call('/api/compose/projects', { method: 'POST', body: { name: 'blog', content } })).status, 409);

    const after = (await app.call('/api/compose')).json.projects.find((p) => p.name === 'blog');
    assert.equal(after.state, 'running');
    assert.equal(after.env, true);
    assert.equal(after.lastEdit.kind, 'create');
    const files = (await app.call('/api/projects/blog/compose')).json.files;
    assert.deepEqual(files.map((f) => f.name), ['compose.yaml', '.env']);

    const preview = await app.call('/api/compose/projects/blog/delete');
    assert.deepEqual(preview.json.containers.map((c) => c.name), ['blog-web']);
    assert.equal((await app.call('/api/compose/projects/blog/delete', { method: 'POST', body: { confirm: 'x' } })).status, 400);
    const gone = await app.call('/api/compose/projects/blog/delete', { method: 'POST', body: { confirm: 'blog' } });
    assert.equal(gone.status, 200);
    assert.match(gone.json.output, /Container blog-web {2}Removed/);
    assert.equal((await app.call('/api/compose')).json.projects.some((p) => p.name === 'blog'), false);
    assert.equal((await app.call('/api/containers')).json.some((c) => c.project === 'blog'), false);
  } finally {
    await app.close();
  }
});

test('adopt into compose: preview and adopt a project whose folder is gone, for admins only', async () => {
  process.env.CAPTAIN_OPERATOR_TOKEN = 'operator-token';
  const app = await start();
  try {
    const op = await fetch(`${app.base}/api/compose/projects/monitoring/adopt`, { headers: { Authorization: 'Bearer operator-token' } });
    assert.equal(op.status, 403, 'an adopted file can hold secrets: admins only');
    await app.login();
    const listed = Object.fromEntries((await app.call('/api/compose')).json.projects.map((p) => [p.name, p]));
    assert.deepEqual([listed.monitoring.fileState, listed.monitoring.canAdopt], ['gone', true]);
    assert.deepEqual([listed.wiki.fileState, listed.wiki.canAdopt], ['unmounted', false], 'its files are still on the host: mount them');
    assert.match(listed.wiki.reason, /on the host in \/home\/demo\/wiki, but that folder isn't mounted/);
    assert.equal((await app.call('/api/compose/projects/wiki/adopt')).status, 409, 'no adopting a project whose files are just not mounted');

    const preview = await app.call('/api/compose/projects/monitoring/adopt');
    assert.equal(preview.status, 200);
    assert.equal(preview.json.canAdopt, true);
    assert.match(preview.json.compose, /grafana:\n {4}image: grafana\/grafana:11\n/);
    const check = await app.call('/api/compose/projects/monitoring/adopt', { method: 'POST', body: { content: preview.json.compose, dryRun: true } });
    assert.deepEqual([check.status, check.json.valid], [200, true]);
    assert.equal((await app.call('/api/compose')).json.projects.find((p) => p.name === 'monitoring').reachable, false, 'a check writes nothing');
    const bad = await app.call('/api/compose/projects/monitoring/adopt', { method: 'POST', body: { content: 'services:\n\tbroken: "\n' } });
    assert.equal(bad.status, 422, 'a broken file is refused like a new project');
    const done = await app.call('/api/compose/projects/monitoring/adopt', { method: 'POST', body: { content: preview.json.compose, env: preview.json.env } });
    assert.equal(done.status, 200);
    assert.ok(done.json.jobId, 'deployed after writing');
    const after = (await app.call('/api/compose')).json.projects.find((p) => p.name === 'monitoring');
    assert.deepEqual([after.reachable, after.canAdopt, after.editable, after.fileState], [true, false, true, 'ok']);
    assert.equal((await app.call('/api/compose/projects/monitoring/adopt')).status, 409, 'its files are there now');
    assert.equal((await app.call('/api/compose/projects/shop/adopt')).status, 409);
  } finally {
    delete process.env.CAPTAIN_OPERATOR_TOKEN;
    await app.close();
  }
});
