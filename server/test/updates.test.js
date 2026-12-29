import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUpdateChecker, listTags, parseRef, parseVersion, pickCandidates } from '../src/security/updates.js';

test('image references are split into registry, repository, tag and digest', () => {
  assert.deepEqual(parseRef('nginx'), { registry: 'registry-1.docker.io', repo: 'library/nginx', name: 'nginx', tag: 'latest', digest: null });
  assert.deepEqual(parseRef('grafana/grafana:11'), { registry: 'registry-1.docker.io', repo: 'grafana/grafana', name: 'grafana/grafana', tag: '11', digest: null });
  assert.equal(parseRef('ghcr.io/aimansam/captain:0.3.0').registry, 'ghcr.io');
  assert.equal(parseRef('ghcr.io/aimansam/captain:0.3.0').repo, 'aimansam/captain');
  const local = parseRef('localhost:5000/app:dev');
  assert.deepEqual([local.registry, local.repo, local.tag], ['localhost:5000', 'app', 'dev']);
  const pinned = parseRef(`redis@sha256:${'a'.repeat(64)}`);
  assert.deepEqual([pinned.tag, pinned.digest.slice(0, 7)], [null, 'sha256:']);
});

test('version tags: only comparable families', () => {
  assert.deepEqual(parseVersion('1.27.3').nums, [1, 27, 3]);
  assert.equal(parseVersion('latest'), null);
  assert.equal(parseVersion('bookworm'), null);
  assert.equal(parseVersion('1abc'), null);
  assert.equal(parseVersion('16-alpine').family, parseVersion('17-alpine').family);
  assert.notEqual(parseVersion('16-alpine').family, parseVersion('16').family);
  assert.notEqual(parseVersion('1.25').family, parseVersion('1.25.3').family);
  assert.equal(parseVersion('1.25.3-alpine3.18').family, parseVersion('1.25.5-alpine3.20').family);
});

test('candidates: newest patch, minor and major of the same family', () => {
  const tags = ['1.25.3', '1.25.4', '1.25.5', '1.26.0', '1.27.3', '2.0.1', '2.0.1-rc1', '1.25', 'latest', '1.25.5-alpine', '1.24.9'];
  assert.deepEqual(pickCandidates('1.25.3', tags), { latest: 'latest', patch: '1.25.5', minor: '1.27.3', major: '2.0.1' });
  assert.deepEqual(pickCandidates('2.0.1', tags), { latest: 'latest' });
  assert.deepEqual(pickCandidates('latest', tags), {});
  assert.deepEqual(pickCandidates('1.25.3', ['1.25.4']), { patch: '1.25.4' }, 'no latest candidate when that tag does not exist');
  assert.deepEqual(pickCandidates('16', ['15', '16', '17', '18', '17-alpine']), { major: '18' });
  assert.deepEqual(pickCandidates('1.27-alpine', ['1.27-alpine', '1.29-alpine', '1.29', '2.0-alpine']), { minor: '1.29-alpine', major: '2.0-alpine' });
  // Build suffixes that count up (linuxserver) are newer builds of the same version.
  assert.deepEqual(pickCandidates('4.0.10.2544-ls255', ['4.0.10.2544-ls260', '4.0.11.2680-ls270', 'develop-5.0']), { patch: '4.0.11.2680-ls270' });
  assert.deepEqual(pickCandidates('v2.54.1', ['v2.54.2', 'v3.0.0', '2.55.0']), { patch: 'v2.54.2', major: 'v3.0.0' });
});

// A fake registry: anonymous token flow, two pages, a Link header.
function fakeRegistry({ needsToken = true, pages = [['1.0', '1.1'], ['1.2']], tokenStatus = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push(url);
    const u = new URL(url);
    const res = (status, body, headers = {}) => ({
      status, ok: status < 300, json: async () => body, headers: { get: (h) => headers[h.toLowerCase()] ?? null },
    });
    if (u.hostname === 'auth.example.com') return res(tokenStatus, { token: 'tok' });
    if (needsToken && opts.headers?.Authorization !== 'Bearer tok') {
      return res(401, {}, { 'www-authenticate': 'Bearer realm="https://auth.example.com/token",service="reg.example.com"' });
    }
    const page = u.searchParams.get('last') ? 1 : 0;
    const link = page === 0 && pages.length > 1 ? '</v2/acme/app/tags/list?last=1.1&n=1000>; rel="next"' : undefined;
    return res(200, { tags: pages[page] }, link ? { link } : {});
  };
  return { fetchImpl, calls };
}

test('tags are listed with an anonymous token, across pages', async () => {
  const { fetchImpl, calls } = fakeRegistry();
  const tags = await listTags({ registry: 'reg.example.com', repo: 'acme/app' }, { fetchImpl });
  assert.deepEqual(tags, ['1.0', '1.1', '1.2']);
  const token = new URL(calls.find((c) => c.includes('auth.example.com')));
  assert.equal(token.searchParams.get('scope'), 'repository:acme/app:pull');
  assert.equal(token.searchParams.get('service'), 'reg.example.com');
});

test('private repositories and odd registries fail cleanly', async () => {
  await assert.rejects(
    listTags({ registry: 'reg.example.com', repo: 'acme/app' }, { fetchImpl: fakeRegistry({ tokenStatus: 401 }).fetchImpl }),
    /needs a login/,
  );
  const http = async () => ({ status: 401, ok: false, headers: { get: () => 'Bearer realm="http://evil.example.com/token"' } });
  await assert.rejects(listTags({ registry: 'reg.example.com', repo: 'a' }, { fetchImpl: http }), /needs a login/);
  // A next page on another host is not followed.
  const calls = [];
  const offsite = async (url) => {
    calls.push(url);
    return { status: 200, ok: true, json: async () => ({ tags: ['1'] }), headers: { get: (h) => (h === 'link' ? '<https://other.example.com/v2/x>; rel="next"' : null) } };
  };
  assert.deepEqual(await listTags({ registry: 'reg.example.com', repo: 'a' }, { fetchImpl: offsite }), ['1']);
  assert.equal(calls.length, 1);
});

test('the checker reports newer builds, version candidates and images it cannot look up', async () => {
  const digests = { 'nginx:1.25.3': 'sha256:new', 'postgres:16': 'sha256:same' };
  const checker = createUpdateChecker({
    remoteDigest: async (ref) => {
      if (!digests[ref]) throw Object.assign(new Error('denied'), { statusCode: 403 });
      return digests[ref];
    },
    tagLister: async ({ repo }) => (repo === 'library/nginx' ? ['1.25.3', '1.25.5', '1.27.0'] : ['16', '17']),
  });
  checker.check('a', { ref: 'nginx:1.25.3', localDigests: ['sha256:old'] });
  checker.check('b', { ref: 'postgres:16', localDigests: ['sha256:same'] });
  checker.check('c', { ref: 'my-local-build:latest', localDigests: [] });
  assert.equal(checker.get('a').status, 'checking');
  await checker.idle();
  assert.deepEqual([checker.get('a').newerBuild, checker.get('a').candidates], [true, { patch: '1.25.5', minor: '1.27.0' }]);
  assert.deepEqual([checker.get('b').newerBuild, checker.get('b').candidates], [false, { major: '17' }]);
  assert.deepEqual([checker.get('c').inRegistry, checker.get('c').newerBuild], [false, false]);
  // Fresh results are reused unless forced.
  assert.equal(checker.check('a', { ref: 'nginx:1.25.3', localDigests: [] }), false);
  assert.equal(checker.check('a', { ref: 'nginx:1.25.3', localDigests: [] }, { force: true }), true);
  await checker.idle();
  checker.forget(new Set(['a']));
  assert.equal(checker.get('b'), null);
});

test('registry outages become an error, not a crash', async () => {
  const checker = createUpdateChecker({ remoteDigest: async () => { throw new Error('connect ETIMEDOUT'); } });
  checker.check('x', { ref: 'nginx:1', localDigests: [] });
  await checker.idle();
  assert.deepEqual([checker.get('x').status, checker.get('x').error], ['error', 'connect ETIMEDOUT']);
});

test('results survive a restart, and stand while a check runs again or fails', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-updates-'));
  let remoteDigest = async () => 'sha256:new';
  const make = () => createUpdateChecker({ dataDir: dir, remoteDigest: (r) => remoteDigest(r), tagLister: async () => [] });
  const target = { ref: 'nginx:1', localDigests: ['sha256:old'] };
  const first = make();
  first.check('a', target);
  first.check('b', target);
  await first.idle();

  const again = make();
  assert.deepEqual([again.get('a').status, again.get('a').newerBuild], ['done', true]);
  remoteDigest = async () => { throw new Error('offline'); };
  again.check('a', target, { force: true });
  assert.deepEqual([again.get('a').status, again.get('a').newerBuild], ['checking', true]);
  // Captain stopping in the middle of a check: the last result is what is kept.
  again.forget(new Set(['a']));
  assert.deepEqual([make().get('a').status, make().get('b')], ['done', null]);
  await again.idle();
  assert.deepEqual([again.get('a').status, again.get('a').newerBuild, again.get('a').error], ['error', true, 'offline']);

  // Another tag of the image is another question.
  again.check('a', { ref: 'nginx:2', localDigests: ['sha256:old'] }, { force: true });
  assert.equal(again.get('a').newerBuild, undefined);
  await again.idle();
});
