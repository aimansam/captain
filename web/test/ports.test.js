import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  withProto,
  portEntries,
  clashCount,
  hostLabel,
  internalLabel,
  insideLabel,
  sameInside,
  bindLabel,
  portUrl,
  portTitle,
  internalTitle,
  portMatches,
  clash,
} from '../src/ports.js';

test('ranges single and consecutive ports', () => {
  assert.equal(hostLabel({ host: 80, hostEnd: 80 }), '80');
  assert.equal(hostLabel({ host: 80, hostEnd: 81 }), '80–81');
  assert.equal(internalLabel({ port: 9090, portEnd: 9090 }), '9090');
  assert.equal(insideLabel({ container: 3000, containerEnd: 3001 }), '3000–3001');
});

test('detects when the host and container ports match', () => {
  assert.equal(sameInside({ host: 80, hostEnd: 80, container: 80, containerEnd: 80 }), true);
  assert.equal(sameInside({ host: 8080, hostEnd: 8080, container: 80, containerEnd: 80 }), false);
});

test('labels the bind address', () => {
  assert.equal(bindLabel({ bind: 'all' }), 'All networks');
  assert.equal(bindLabel({ bind: 'local' }), 'This machine only');
  assert.equal(bindLabel({ bind: '192.168.1.10' }), 'Only on 192.168.1.10');
});

test('portMatches matches host and container port numbers', () => {
  const ports = [{ host: 8080, hostEnd: 8080, container: 80, containerEnd: 80, proto: 'tcp', bind: 'all' }];
  assert.equal(portMatches(ports, '8080'), true);
  assert.equal(portMatches(ports, '80'), true);
  assert.equal(portMatches(ports, 'nginx'), false);
  assert.equal(portMatches(ports, ''), false);
});

test('portMatches matches a port inside a range', () => {
  const ranged = [{ host: 8000, hostEnd: 8100, container: 80, containerEnd: 180, proto: 'tcp', bind: 'all' }];
  assert.equal(portMatches(ranged, '8050'), true);
});

test('portMatches honours the protocol', () => {
  const ports = [{ host: 8080, hostEnd: 8080, container: 80, containerEnd: 80, proto: 'tcp', bind: 'all' }];
  assert.equal(portMatches(ports, '8080/tcp'), true);
  assert.equal(portMatches(ports, '8080/udp'), false);
});

test('portMatches matches internal, unpublished ports', () => {
  const internal = [{ port: 6379, portEnd: 6379, proto: 'tcp', published: false }];
  assert.equal(portMatches([], '6379', internal), true);
  assert.equal(portMatches([], '6379/udp', internal), false);
});

test('clash flags two bindings on the same host port', () => {
  const p = (host, proto = 'tcp', bind = 'all') =>
    ({ host, hostEnd: host, container: 80, containerEnd: 80, proto, bind });
  assert.equal(clash(p(8080), p(8080)), true);
  assert.equal(clash(p(8080), p(8080, 'udp')), false);
  assert.equal(clash(p(8080), p(9090)), false);
  assert.equal(clash(p(8080, 'tcp', '192.168.1.1'), p(8080, 'tcp', '192.168.1.2')), false);
});

test('clash flags overlapping ranges', () => {
  const a = { host: 8000, hostEnd: 8100, container: 80, containerEnd: 180, proto: 'tcp', bind: 'all' };
  const b = { host: 8050, hostEnd: 8150, container: 80, containerEnd: 180, proto: 'tcp', bind: 'all' };
  assert.equal(clash(a, b), true);
});

const setWindow = (t, hostname) => {
  const original = globalThis.window;
  globalThis.window = { location: { hostname } };
  t.after(() => { globalThis.window = original; });
};

test('portUrl links an all-interfaces TCP port', (t) => {
  setWindow(t, '192.168.1.10');
  assert.equal(
    portUrl({ host: 8080, hostEnd: 8080, container: 80, containerEnd: 80, proto: 'tcp', bind: 'all' }),
    'http://192.168.1.10:8080/',
  );
});

test('portUrl uses https and omits the default port', (t) => {
  setWindow(t, 'example.com');
  assert.equal(
    portUrl({ host: 443, hostEnd: 443, container: 443, containerEnd: 443, proto: 'tcp', bind: 'all' }),
    'https://example.com/',
  );
  assert.equal(
    portUrl({ host: 80, hostEnd: 80, container: 80, containerEnd: 80, proto: 'tcp', bind: 'all' }),
    'http://example.com/',
  );
});

test('portUrl only links local bindings from a local browser', (t) => {
  setWindow(t, '192.168.1.10');
  assert.equal(
    portUrl({ host: 8989, hostEnd: 8989, container: 8989, containerEnd: 8989, proto: 'tcp', bind: 'local' }),
    null,
  );
  setWindow(t, 'localhost');
  assert.equal(
    portUrl({ host: 8989, hostEnd: 8989, container: 8989, containerEnd: 8989, proto: 'tcp', bind: 'local' }),
    'http://localhost:8989/',
  );
});

test('portUrl links a specific bind address', (t) => {
  setWindow(t, 'localhost');
  assert.equal(
    portUrl({ host: 8080, hostEnd: 8080, container: 80, containerEnd: 80, proto: 'tcp', bind: '192.168.5.5' }),
    'http://192.168.5.5:8080/',
  );
});

test('portUrl returns null for UDP and ranges', (t) => {
  setWindow(t, 'localhost');
  assert.equal(
    portUrl({ host: 53, hostEnd: 53, container: 53, containerEnd: 53, proto: 'udp', bind: 'all' }),
    null,
  );
  assert.equal(
    portUrl({ host: 80, hostEnd: 81, container: 80, containerEnd: 81, proto: 'tcp', bind: 'all' }),
    null,
  );
});

test('portTitle describes an open port', () => {
  const t = portTitle({ host: 8080, hostEnd: 8080, container: 80, containerEnd: 80, proto: 'tcp', bind: 'all' });
  assert.match(t, /Open port 8080/);
  assert.match(t, /reachable from all networks/);
});

test('internalTitle describes an internal port', () => {
  const i = { port: 3000, portEnd: 3000, proto: 'tcp', published: false };
  assert.match(internalTitle(i, []), /Not open on the host/);
});

test('withProto shows the protocol only when it is not TCP', () => {
  assert.equal(withProto('8080', 'tcp'), '8080');
  assert.equal(withProto('53', 'udp'), '53/udp');
});

test('portEntries sorts by port and finds containers wanting the same host port', () => {
  const p = (host, bind = 'all', proto = 'tcp') => ({ host, hostEnd: host, container: host, containerEnd: host, proto, bind });
  const entries = portEntries([
    { id: 'a', name: 'a', state: 'running', ports: [p(8080), p(53, 'all', 'udp')] },
    { id: 'b', name: 'b', state: 'exited', ports: [p(8080, 'local')] },
    { id: 'c', name: 'c', state: 'running', ports: [p(53, 'all', 'tcp')] },
  ]);
  assert.deepEqual(entries.map((e) => `${e.c.name}:${e.p.host}/${e.p.proto}`), ['c:53/tcp', 'a:53/udp', 'a:8080/tcp', 'b:8080/tcp']);
  assert.deepEqual(entries.find((e) => e.c.name === 'b').clashes.map((c) => c.name), ['a']);
  assert.equal(entries.find((e) => e.c.name === 'c').clashes.length, 0, 'udp and tcp do not clash');
  assert.equal(clashCount(entries), 1);
});
