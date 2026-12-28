import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, fmtBytes, ago, UnauthorizedError } from '../src/api.js';

test('fmtBytes formats sizes across units', () => {
  assert.equal(fmtBytes(0), '0 B');
  assert.equal(fmtBytes(512), '512 B');
  assert.equal(fmtBytes(1024), '1.0 KB');
  assert.equal(fmtBytes(1536), '1.5 KB');
  assert.equal(fmtBytes(1024 ** 2), '1.0 MB');
  assert.equal(fmtBytes(1024 ** 3), '1.0 GB');
  assert.equal(fmtBytes(1024 ** 4), '1.0 TB');
});

test('ago formats elapsed time', () => {
  assert.equal(ago(0), 'never');
  assert.equal(ago(null), 'never');
  assert.equal(ago(Date.now() - 30_000), 'just now');
  assert.equal(ago(Date.now() - 5 * 60_000), '5 min ago');
  assert.equal(ago(Date.now() - 3 * 3_600_000), '3 h ago');
  assert.equal(ago(Date.now() - 2 * 86_400_000), '2 d ago');
});

const stubFetch = (t, impl) => {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  t.after(() => { globalThis.fetch = original; });
};

test('api parses JSON responses', async (t) => {
  stubFetch(t, async () => new Response(JSON.stringify({ authed: true }), { status: 200 }));
  assert.deepEqual(await api.me(), { authed: true });
});

test('api throws UnauthorizedError on a 401', async (t) => {
  stubFetch(t, async () => new Response('{}', { status: 401 }));
  await assert.rejects(api.me(), UnauthorizedError);
});

test('api surfaces server error messages', async (t) => {
  stubFetch(t, async () => new Response(JSON.stringify({ error: 'boom' }), { status: 500 }));
  await assert.rejects(api.me(), /boom/);
});

test('api posts login with a JSON body', async (t) => {
  const calls = [];
  stubFetch(t, async (url, opts) => {
    calls.push([url, opts]);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  await api.login('sam', 'secret');
  assert.equal(calls[0][0], '/api/login');
  assert.equal(calls[0][1].method, 'POST');
  assert.deepEqual(JSON.parse(calls[0][1].body), { name: 'sam', password: 'secret' });
});
