import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptEntries, buildReport, CHECKS, daemonReport, evaluate, riskOf } from '../src/security/security.js';

// A well-configured container: non-root, limited, healthchecked, pinned, no published ports.
const clean = (over = {}) => ({
  Id: 'abc',
  Config: { User: '1000', Image: 'app:1.2', Healthcheck: { Test: ['CMD', 'true'] }, Labels: {}, ...over.Config },
  HostConfig: { Memory: 1 << 28, NetworkMode: 'bridge', PortBindings: {}, ...over.HostConfig },
  Mounts: over.Mounts || [],
});
const ids = (findings) => findings.map((f) => f.check).sort();

test('a well-configured container has no findings', () => {
  assert.deepEqual(evaluate(clean()), []);
});

test('privileged, host namespaces and dangerous capabilities are high', () => {
  const f = evaluate(clean({ HostConfig: { Privileged: true, PidMode: 'host', IpcMode: 'host', CapAdd: ['CAP_SYS_ADMIN', 'CHOWN'] } }));
  assert.deepEqual(ids(f), ['dangerous-cap', 'host-ipc', 'host-pid', 'privileged']);
  assert.ok(f.every((x) => x.severity === 'high'));
  assert.equal(f.find((x) => x.check === 'dangerous-cap').detail, 'SYS_ADMIN');
});

test('docker.sock mount is flagged, and accepted for Captain itself', () => {
  const mounts = [{ Type: 'bind', Source: '/var/run/docker.sock', RW: true }];
  assert.equal(evaluate(clean({ Mounts: mounts })).find((x) => x.check === 'docker-sock').ignored, false);
  assert.equal(evaluate(clean({ Mounts: mounts }), { self: true }).find((x) => x.check === 'docker-sock').ignored, true);
});

test('only writable bind mounts of system paths count as sensitive', () => {
  const f = (m) => ids(evaluate(clean({ Mounts: [m] })));
  assert.deepEqual(f({ Type: 'bind', Source: '/etc', RW: true }), ['sensitive-mount']);
  assert.deepEqual(f({ Type: 'bind', Source: '/etc', RW: false }), []);
  assert.deepEqual(f({ Type: 'bind', Source: '/srv/data', RW: true }), []);
  assert.deepEqual(f({ Type: 'volume', Source: '/var/lib/docker', RW: true }), []);
});

test('published ports: database ports are high, others medium, loopback is fine', () => {
  const ports = (HostIp, port) => ({ [`${port}/tcp`]: [{ HostIp, HostPort: String(port) }] });
  const f = (PortBindings) => evaluate(clean({ HostConfig: { PortBindings } }));
  assert.deepEqual(ids(f(ports('0.0.0.0', 5432))), ['db-port-exposed']);
  assert.deepEqual(ids(f(ports('', 8080))), ['port-all-interfaces']);
  assert.deepEqual(ids(f(ports('::', 8080))), ['port-all-interfaces']);
  assert.deepEqual(ids(f(ports('127.0.0.1', 5432))), []);
  assert.deepEqual(ids(f({ ...ports('0.0.0.0', 5432), ...ports('0.0.0.0', 80) })), ['db-port-exposed', 'port-all-interfaces']);
});

test('host network is medium and skips port checks', () => {
  const f = evaluate(clean({ HostConfig: { NetworkMode: 'host', PortBindings: { '80/tcp': [{ HostIp: '0.0.0.0' }] } } }));
  assert.deepEqual(ids(f), ['host-network']);
  assert.equal(f[0].severity, 'medium');
});

test('unconfined security profiles are flagged', () => {
  assert.deepEqual(ids(evaluate(clean({ HostConfig: { SecurityOpt: ['seccomp=unconfined'] } }))), ['unconfined']);
  assert.deepEqual(ids(evaluate(clean({ HostConfig: { SecurityOpt: ['no-new-privileges'] } }))), []);
});

test('root user, memory limit, healthcheck and image pinning are low', () => {
  for (const user of ['', '0', 'root', '0:0', 'root:root']) {
    assert.ok(ids(evaluate(clean({ Config: { User: user } }))).includes('root-user'), `user "${user}"`);
  }
  assert.ok(!ids(evaluate(clean({ Config: { User: 'app:app' } }))).includes('root-user'));
  assert.deepEqual(ids(evaluate(clean({ HostConfig: { Memory: 0 } }))), ['no-memory-limit']);
  assert.deepEqual(ids(evaluate(clean({ Config: { Healthcheck: undefined } }))), ['no-healthcheck']);
  assert.deepEqual(ids(evaluate(clean({ Config: { Healthcheck: { Test: ['NONE'] } } }))), ['no-healthcheck']);
  for (const image of ['nginx', 'nginx:latest', 'ghcr.io/x/y']) {
    assert.deepEqual(ids(evaluate(clean({ Config: { Image: image } }))), ['latest-tag'], image);
  }
  for (const image of ['nginx:1.27', 'registry:5000/x/y:2', 'x@sha256:abc', 'sha256:abc']) {
    assert.deepEqual(ids(evaluate(clean({ Config: { Image: image } }))), [], image);
  }
});

test('the ignore label accepts findings without hiding them', () => {
  const f = evaluate(clean({
    Config: { User: '', Labels: { 'captain.security.ignore': 'root-user, host-pid' } },
    HostConfig: { PidMode: 'host' },
  }));
  assert.ok(f.every((x) => x.ignored));
  assert.equal(riskOf(f), null);
});

test('risk is the highest unaccepted severity', () => {
  assert.equal(riskOf([]), null);
  assert.equal(riskOf([{ severity: 'low' }, { severity: 'high', ignored: true }]), 'low');
  assert.equal(riskOf([{ severity: 'low' }, { severity: 'medium' }, { severity: 'high' }]), 'high');
});

test('every check in the catalog has severity, title and a fix', () => {
  for (const [id, c] of Object.entries(CHECKS)) {
    assert.ok(['high', 'medium', 'low'].includes(c.severity), id);
    assert.ok(c.title && c.why && c.fix, id);
  }
});

test('report counts open findings and sorts by severity then affected containers', () => {
  const a = { id: '1', name: 'a', project: null, findings: evaluate(clean({ HostConfig: { Privileged: true, Memory: 0 } })) };
  const b = { id: '2', name: 'b', project: 'p', findings: evaluate(clean({ HostConfig: { Memory: 0 } })) };
  const c = { id: '3', name: 'c', project: 'p', findings: evaluate(clean({ Config: { Labels: { 'captain.security.ignore': 'no-memory-limit' } }, HostConfig: { Memory: 0 } })) };
  const r = buildReport([b, c, a]);
  assert.deepEqual(r.summary, { high: 1, medium: 0, low: 2 });
  assert.equal(r.checks[0].check, 'privileged');
  const mem = r.checks.find((x) => x.check === 'no-memory-limit');
  assert.equal(mem.containers.length, 3);
  assert.equal(mem.open, 2);
  assert.deepEqual(r.containers.map((x) => x.name), ['a', 'b', 'c']);
  assert.equal(r.containers[0].risk, 'high');
});

test('daemon report flags a missing seccomp profile', () => {
  const ok = daemonReport({ SecurityOptions: ['name=seccomp,profile=builtin', 'name=rootless'], ServerVersion: '27', CgroupVersion: '2' });
  assert.deepEqual(ok.findings, []);
  assert.equal(ok.rootless, true);
  assert.equal(ok.cgroup, 'v2');
  assert.equal(daemonReport({ SecurityOptions: [] }).findings.length, 1);
});

const bind = (Source, RW = true) => ({ Type: 'bind', Source, Destination: '/m', RW });
const found = (over) => ids(evaluate(clean(over)));

test('a folder that holds the Docker socket counts like the socket, read-only or not', () => {
  const root = { User: '' };
  for (const p of ['/run', '/var/run', '/var/run/', '/', '/run/containerd']) {
    assert.ok(found({ Config: root, Mounts: [bind(p, false)] }).includes('docker-sock'), p);
  }
  // Only a user who could open the socket: node-exporter reads / as nobody.
  assert.deepEqual(found({ Config: { User: 'nobody' }, Mounts: [bind('/', false)] }), []);
  assert.deepEqual(found({ Config: { User: 'nobody' }, HostConfig: { GroupAdd: ['999'] }, Mounts: [bind('/', false)] }), ['docker-sock']);
  // The socket itself always counts.
  for (const p of ['/run/docker.sock', '/run/user/1000/docker.sock', '/run/containerd/containerd.sock']) {
    assert.deepEqual(found({ Mounts: [bind(p, false)] }), ['docker-sock'], p);
  }
  assert.deepEqual(found({ Config: root, Mounts: [bind('/run/app')] }), ['root-user']);
});

test('sensitive folders count below the top level too, but not an app’s own files', () => {
  for (const p of ['/etc/cron.d', '/etc/crontab', '/etc/shadow', '/etc/ssh/sshd_config', '/root/.ssh', '/home/me/.ssh', '/var', '/usr', '/usr/bin',
    '/var/lib/docker', '/var/lib/docker/volumes', '/var/lib/docker/containers', '/lib/modules', '/proc/sys', '/etc/']) {
    assert.deepEqual(found({ Mounts: [bind(p)] }), ['sensitive-mount'], p);
    assert.deepEqual(found({ Mounts: [bind(p, false)] }), [], `${p} read-only`);
  }
  for (const p of ['/etc/localtime', '/etc/timezone', '/etc/nginx', '/etc/letsencrypt', '/root/apps', '/var/lib/docker/volumes/db/_data',
    '/var/lib/plex', '/var/log', '/usr/share/zoneinfo', '/srv/etc', '/dev/dri', '/sys/fs/cgroup', '/libs']) {
    assert.deepEqual(found({ Mounts: [bind(p)] }), [], p);
  }
});

test('raw devices, risky capabilities and unmasked system paths', () => {
  const dev = (PathOnHost) => found({ HostConfig: { Devices: [{ PathOnHost }] } });
  for (const p of ['/dev/sda', '/dev/sda1', '/dev/nvme0n1', '/dev/mapper/vg-root', '/dev/disk/by-id/x', '/dev/mem', '/dev']) assert.deepEqual(dev(p), ['raw-device'], p);
  for (const p of ['/dev/dri', '/dev/ttyUSB0', '/dev/snd', '/dev/net/tun', '/dev/sr0', '/dev/fuse', '/dev/kvm']) assert.deepEqual(dev(p), [], p);
  assert.deepEqual(found({ HostConfig: { DeviceCgroupRules: ['a *:* rwm'] } }), ['raw-device']);
  assert.deepEqual(found({ HostConfig: { DeviceCgroupRules: ['c 188:* rmw'] } }), []);
  assert.deepEqual(found({ HostConfig: { CapAdd: ['CAP_SYS_RAWIO', 'BPF'] } }), ['dangerous-cap']);
  assert.deepEqual(found({ HostConfig: { MaskedPaths: [] } }), ['unconfined']);
  assert.deepEqual(found({ HostConfig: { MaskedPaths: ['/proc/kcore'] } }), []);
  assert.deepEqual(found({ HostConfig: { MaskedPaths: [], Privileged: true } }), ['privileged']);
});

test('publish-all and the Docker API port', () => {
  const all = evaluate(clean({ Config: { ExposedPorts: { '80/tcp': {}, '5432/tcp': {} } }, HostConfig: { PublishAllPorts: true } }));
  assert.deepEqual(all.map((f) => [f.check, f.detail]), [['db-port-exposed', '5432'], ['port-all-interfaces', '80']]);
  const api = evaluate(clean({ HostConfig: { PortBindings: { '2375/tcp': [{ HostIp: '', HostPort: '2375' }] } } }));
  assert.deepEqual(api.map((f) => [f.check, f.severity]), [['docker-api-port', 'high']]);
});

test('databases set to allow no password; the values of variables never show', () => {
  const env = (...Env) => evaluate(clean({ Config: { Env } })).map((f) => [f.check, f.detail]);
  assert.deepEqual(env('POSTGRES_HOST_AUTH_METHOD=trust', 'POSTGRES_PASSWORD=x'), [['db-no-password', 'POSTGRES_HOST_AUTH_METHOD']]);
  assert.deepEqual(env('MYSQL_ALLOW_EMPTY_PASSWORD=1'), [['db-no-password', 'MYSQL_ALLOW_EMPTY_PASSWORD']]);
  assert.deepEqual(env('MYSQL_ALLOW_EMPTY_PASSWORD=1', 'MYSQL_ROOT_PASSWORD=x'), []);
  assert.deepEqual(env('ALLOW_EMPTY_PASSWORD=no'), []);
  assert.deepEqual(env('POSTGRES_HOST_AUTH_METHOD=scram-sha-256'), []);
});

test('accepting one port or folder does not accept the next', () => {
  const at = (ports, label) => evaluate(clean({
    Config: { Labels: { 'captain.security.ignore': label } },
    HostConfig: { PortBindings: Object.fromEntries(ports.map((p) => [`${p}/tcp`, [{ HostIp: '' }]])) },
  }))[0];
  assert.equal(at([80], 'port-all-interfaces:80').ignored, true);
  const more = at([80, 22], 'port-all-interfaces:80');
  assert.deepEqual([more.ignored, more.detail, more.items, more.accepted], [false, '22', ['22'], ['80']]);
  assert.equal(at([80, 22], 'port-all-interfaces').ignored, true, 'labels from before accept the whole check');

  // Whatever is in a path, its entry survives the comma-separated label and accepts just that path.
  const odd = '/etc/cron.d/a,b $x #é';
  const [entry] = acceptEntries('sensitive-mount', [odd]);
  assert.doesNotMatch(entry, /[\s,$#]/);
  assert.equal(evaluate(clean({ Config: { Labels: { 'captain.security.ignore': entry } }, Mounts: [bind(odd)] }))[0].ignored, true);
  assert.equal(evaluate(clean({ Config: { Labels: { 'captain.security.ignore': entry } }, Mounts: [bind('/etc/cron.d/a')] }))[0].ignored, false);
});

test('stopped containers are listed but not counted', () => {
  const f = evaluate(clean({ HostConfig: { Privileged: true } }));
  const r = buildReport([{ id: '1', name: 'up', running: true, findings: f }, { id: '2', name: 'down', running: false, findings: f }]);
  assert.deepEqual(r.summary, { high: 1, medium: 0, low: 0 });
  assert.equal(r.checks[0].open, 1);
  assert.deepEqual(r.checks[0].containers.map((c) => [c.name, c.stopped]), [['up', false], ['down', true]]);
});

test('an unencrypted Docker API is a daemon finding, worse when it is on the network', () => {
  const at = (w) => daemonReport({ SecurityOptions: ['name=seccomp'], Warnings: [w, 'WARNING: No swap limit support'] }).findings;
  const net = at('WARNING: API is accessible on http://0.0.0.0:2375 without encryption.\n         Access to the remote API is equivalent to root access on the host.');
  assert.deepEqual(net.map((x) => x.severity), ['high']);
  assert.match(net[0].title, /http:\/\/0\.0\.0\.0:2375 without/);
  assert.equal(at('WARNING: API is accessible on http://127.0.0.1:2375 without encryption.')[0].severity, 'medium');
  assert.equal(at('[DEPRECATION NOTICE]: API is accessible on https://0.0.0.0:2376 without TLS client verification.').length, 1);
});
