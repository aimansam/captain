import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Docker from 'dockerode';
import { withReadOnlyGuard } from '../src/core/docker-guard.js';

test('in read-only mode only reads reach Docker', async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url.split('?')[0]}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(req.url.startsWith('/containers/create') ? '{"Id":"new"}' : '[]');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  try {
    let readOnly = true;
    const docker = withReadOnlyGuard(new Docker({ host: '127.0.0.1', port: server.address().port, protocol: 'http' }), () => readOnly);
    await docker.listContainers({ all: true });
    await docker.getImage('nginx:1').inspect();
    await docker.getImage('nginx:1').distribution();
    const reads = seen.splice(0);
    assert.equal(reads.length, 3);
    assert.ok(reads.every((s) => s.startsWith('GET ')));

    const refused = { status: 403, statusCode: 403, message: /read-only mode/ };
    const c = docker.getContainer('abc');
    for (const write of [
      () => docker.createContainer({ Image: 'nginx:1' }), () => c.start(), () => c.stop(), () => c.restart(), () => c.update({}),
      () => c.remove({ force: true }), () => docker.getImage('nginx:1').tag({ repo: 'nginx', tag: '1-original' }),
      () => docker.getImage('nginx:1').remove(), () => docker.pruneImages(), () => docker.pull('nginx:1'),
      () => docker.getVolume('v').remove(), () => docker.getNetwork('n').remove(),
      () => new Promise((res, rej) => { docker.modem.dial({ path: '/build/prune', method: 'POST', statusCodes: { 200: true } }, (e, r) => (e ? rej(e) : res(r))); }),
    ]) await assert.rejects(write(), refused, String(write));
    assert.deepEqual(seen, [], 'nothing was sent');

    readOnly = false;
    await docker.createContainer({ Image: 'nginx:1' });
    assert.deepEqual(seen, ['POST /containers/create']);
  } finally { server.closeAllConnections(); server.close(); }
});
