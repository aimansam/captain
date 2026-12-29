import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, search } from '../src/search.js';

const port = (host, proto = 'tcp') => ({ host, hostEnd: host, container: host, containerEnd: host, proto, bind: 'all' });
const index = buildIndex({
  containers: [
    { name: 'grafana', state: 'running', image: 'grafana/grafana:11', project: 'monitoring', ports: [port(3001)] },
    { name: 'shop-postgres', state: 'running', image: 'postgres:16', project: 'shop', ports: [port(5432)] },
    { name: 'pihole', state: 'running', image: 'pihole/pihole', ports: [port(53, 'udp')] },
  ],
  projects: [{ name: 'shop', state: 'running', running: 5, total: 5 }],
  images: [
    { imageId: 'sha256:aaa', ref: 'postgres:16', containers: ['shop-postgres'], counts: { critical: 0, high: 1 } },
    { imageId: 'sha256:bbb', ref: 'x:1-original', backup: true },
  ],
});
const labels = (r) => r.map((i) => `${i.kind}:${i.label}`);

test('no query lists the pages', () => {
  assert.ok(search(index, '').every((i) => i.kind === 'page'));
});

test('exact and prefix matches come first, containers before projects on a tie', () => {
  assert.deepEqual(labels(search(index, 'shop')).slice(0, 2), ['project:shop', 'container:shop-postgres']);
  assert.equal(labels(search(index, 'graf'))[0], 'container:grafana');
});

test('a word inside a name matches, and the image or project of a container does too', () => {
  assert.ok(labels(search(index, 'postgres')).includes('container:shop-postgres'));
  assert.ok(labels(search(index, 'postgres')).includes('image:postgres:16'));
  assert.ok(labels(search(index, 'monitoring')).includes('container:grafana'));
});

test('a port number finds the container that publishes it', () => {
  assert.equal(labels(search(index, '5432'))[0], 'container:shop-postgres');
  assert.equal(labels(search(index, '53/udp'))[0], 'container:pihole');
});

test('pages match by name and keywords; backups are not listed', () => {
  assert.equal(labels(search(index, 'backup'))[0], 'page:Captain version and backup');
  assert.ok(!labels(search(index, 'original')).length);
});

test('someone who isn’t an admin doesn’t find compose files or settings', () => {
  const pages = (admin) => search(buildIndex({ admin }), '').map((i) => i.label);
  const gone = pages(true).filter((l) => !pages(false).includes(l));
  assert.deepEqual(gone, ['Compose projects', 'New compose project', 'Settings', 'Users']);
});
