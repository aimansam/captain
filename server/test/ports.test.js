import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindOf, bindingsToRaw, exposedToRaw, summarizeInternal, summarizePorts } from '../src/containers/ports.js';
import { start } from './helpers.js';

const raw = (IP, PublicPort, PrivatePort, Type = 'tcp') => ({ IP, PublicPort, PrivatePort, Type });
const one = (host, container, proto = 'tcp', bind = 'all', hostEnd = host, containerEnd = container) =>
  ({ host, hostEnd, container, containerEnd, proto, bind });

test('IPv4 and IPv6 copies of a port become one entry', () => {
  assert.deepEqual(summarizePorts([raw('0.0.0.0', 8899, 80), raw('::', 8899, 80)]), [one(8899, 80)]);
});

test('unpublished (exposed-only) ports are left out', () => {
  assert.deepEqual(summarizePorts([{ PrivatePort: 8000, Type: 'tcp' }, raw('0.0.0.0', 3101, 3001)]), [one(3101, 3001)]);
});

test('consecutive ports collapse into a range, per protocol and address', () => {
  const ports = [];
  for (let p = 25500; p <= 25600; p++) ports.push(raw('0.0.0.0', p, p), raw('::', p, p));
  ports.push(raw('0.0.0.0', 19132, 19132, 'udp'), raw('0.0.0.0', 8123, 8123), raw('0.0.0.0', 8443, 8443));
  assert.deepEqual(summarizePorts(ports), [
    one(8123, 8123), one(8443, 8443), one(19132, 19132, 'udp'), one(25500, 25500, 'tcp', 'all', 25600, 25600),
  ]);
});

test('a run is only a range when both sides step together', () => {
  // 7001->8080 and 7002->8080: consecutive host ports, same container port: separate services.
  assert.deepEqual(summarizePorts([raw('0.0.0.0', 7001, 8080), raw('0.0.0.0', 7002, 8080)]), [one(7001, 8080), one(7002, 8080)]);
  assert.deepEqual(summarizePorts([raw('0.0.0.0', 80, 80), raw('0.0.0.0', 81, 81)]), [one(80, 80, 'tcp', 'all', 81, 81)]);
});

test('tcp and udp on the same number stay separate', () => {
  assert.deepEqual(summarizePorts([raw('0.0.0.0', 53, 53, 'udp'), raw('0.0.0.0', 53, 53)]), [one(53, 53), one(53, 53, 'udp')]);
});

test('bind address: all interfaces, loopback, or a specific address', () => {
  assert.equal(bindOf(''), 'all');
  assert.equal(bindOf('0.0.0.0'), 'all');
  assert.equal(bindOf('::'), 'all');
  assert.equal(bindOf('127.0.0.1'), 'local');
  assert.equal(bindOf('::1'), 'local');
  assert.equal(bindOf('192.168.1.10'), '192.168.1.10');
  assert.deepEqual(summarizePorts([raw('127.0.0.1', 5432, 5432), raw('::1', 5432, 5432)]), [one(5432, 5432, 'tcp', 'local')]);
});

test('configured bindings of a stopped container read like live ports; random host ports are skipped', () => {
  const bindings = {
    '80/tcp': [{ HostIp: '', HostPort: '8080' }],
    '53/udp': [{ HostIp: '127.0.0.1', HostPort: '5353' }],
    '9000/tcp': [{ HostIp: '', HostPort: '' }],
  };
  assert.deepEqual(summarizePorts(bindingsToRaw(bindings)), [one(5353, 53, 'udp', 'local'), one(8080, 80)]);
  assert.deepEqual(bindingsToRaw(null), []);
});

const inner = (port, published, proto = 'tcp', portEnd = port) => ({ port, portEnd, proto, published });

test('internal ports: the container side of each mapping plus ports that are not published', () => {
  // shinsoku-api style: listens on 8000 but publishes nothing; word-viewer: 3000 internal only, 3001 published as 3101
  assert.deepEqual(summarizeInternal([{ PrivatePort: 8000, Type: 'tcp' }]), [inner(8000, false)]);
  assert.deepEqual(summarizeInternal([
    { PrivatePort: 3000, Type: 'tcp' }, raw('0.0.0.0', 3101, 3001), raw('::', 3101, 3001),
  ]), [inner(3000, false), inner(3001, true)]);
});

test('internal ports collapse into ranges only with the same protocol and published state', () => {
  const ports = [];
  for (let p = 5520; p <= 5550; p++) ports.push({ PrivatePort: p, Type: 'tcp' });
  ports.push(raw('0.0.0.0', 5551, 5551), { PrivatePort: 19132, Type: 'tcp' }, raw('0.0.0.0', 19132, 19132, 'udp'));
  assert.deepEqual(summarizeInternal(ports), [
    inner(5520, false, 'tcp', 5550), inner(5551, true), inner(19132, false), inner(19132, true, 'udp'),
  ]);
});

test('a stopped container\'s internal ports come from EXPOSE and its bindings', () => {
  const rawPorts = [
    ...exposedToRaw({ '80/tcp': {}, '9000/tcp': {} }),
    ...bindingsToRaw({ '80/tcp': [{ HostIp: '', HostPort: '8080' }] }),
  ];
  assert.deepEqual(summarizeInternal(rawPorts), [inner(80, true), inner(9000, false)]);
  assert.deepEqual(exposedToRaw(null), []);
});

test('the containers API returns structured ports and the host-network flag', async () => {
  const t = await start();
  await t.login();
  const list = (await t.call('/api/containers')).json;
  const by = (name) => list.find((c) => c.name === name);
  assert.deepEqual(by('nginx-proxy').ports, [one(80, 80, 'tcp', 'all', 81, 81), one(443, 443)]);
  assert.deepEqual(by('grafana').ports, [one(3001, 3000, 'tcp', 'local')]);
  assert.ok(by('jellyfin').ports.some((p) => p.proto === 'udp'));
  assert.deepEqual(by('test-nginx').ports, [one(8080, 80)], 'stopped containers show what they would publish');
  assert.equal(by('pihole').hostNetwork, true);
  assert.deepEqual(by('shop-redis').ports, [], 'nothing open on the host');
  assert.deepEqual(by('shop-redis').internal, [inner(6379, false)]);
  assert.deepEqual(by('grafana').internal, [inner(3000, true)]);
  assert.equal(by('sonarr').hostNetwork, false);
  await t.close();
});
