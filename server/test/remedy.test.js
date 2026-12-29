import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appUpgrade, compareVersions, configFix, diffScans, memLimitFor, packageFixes, vulnKey } from '../src/security/remedy.js';

const MB = 1024 ** 2;
const compose = (service, extra = {}) => ({
  'com.docker.compose.project': 'shop',
  'com.docker.compose.service': service,
  'com.docker.compose.project.config_files': '/srv/shop/docker-compose.yml',
  ...extra,
});
const container = ({ labels = {}, ...o } = {}) => ({
  Name: '/shop-db',
  Config: { Image: 'postgres:16', Labels: labels, Env: [], ExposedPorts: {}, ...o.Config },
  HostConfig: { PortBindings: {}, ...o.HostConfig },
  Mounts: o.Mounts || [],
});

test('database ports move to localhost, IPv4 and IPv6 bindings counted once, udp kept', () => {
  const c = container({
    labels: compose('db'),
    HostConfig: { PortBindings: {
      '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: '5432' }, { HostIp: '::', HostPort: '5432' }],
      '6379/udp': [{ HostIp: '', HostPort: '16379' }],
      '8080/tcp': [{ HostIp: '127.0.0.1', HostPort: '8080' }],
    } },
  });
  const f = configFix('db-port-exposed', c);
  assert.deepEqual(f.compose, { project: 'shop', service: 'db', files: ['/srv/shop/docker-compose.yml'] });
  assert.deepEqual(f.changes, [{
    key: 'ports', list: true,
    remove: ['"5432:5432"', '"16379:6379/udp"'],
    add: ['"127.0.0.1:5432:5432"', '"127.0.0.1:16379:6379/udp"'],
  }]);
  assert.deepEqual(f.run.add, ['-p 127.0.0.1:5432:5432', '-p 127.0.0.1:16379:6379/udp']);
  // Non-database ports are the other check's business.
  assert.deepEqual(configFix('port-all-interfaces', c).changes, []);
});

test('containers started with docker run get flags and no compose block', () => {
  const f = configFix('privileged', container());
  assert.equal(f.compose, null);
  assert.deepEqual(f.changes, [{ remove: ['privileged: true'], add: [] }]);
  assert.deepEqual(f.run, { remove: ['--privileged'], add: [] });
});

test('accepting a risk keeps labels already there', () => {
  const f = configFix('host-pid', container({ labels: { 'captain.security.ignore': 'root-user' } }));
  assert.deepEqual(f.accept.change.remove, ['captain.security.ignore=root-user']);
  assert.deepEqual(f.accept.change.add, ['captain.security.ignore=root-user,host-pid']);
  assert.equal(configFix('host-pid', container()).accept.run, '--label captain.security.ignore=host-pid');
});

test('sensitive mounts become read-only; the docker socket gets a proxy, not :ro', () => {
  const c = container({ Mounts: [
    { Type: 'bind', Source: '/etc', Destination: '/host/etc', RW: true },
    { Type: 'bind', Source: '/srv/data', Destination: '/data', RW: true },
    { Type: 'bind', Source: '/var/run/docker.sock', Destination: '/var/run/docker.sock', RW: true },
  ] });
  assert.deepEqual(configFix('sensitive-mount', c).changes[0], {
    key: 'volumes', list: true, remove: ['/etc:/host/etc'], add: ['/etc:/host/etc:ro'],
  });
  assert.match(configFix('sensitive-mount', c).note, /still read any keys/);
  const sock = configFix('docker-sock', c);
  assert.deepEqual(sock.changes[0].remove, ['/var/run/docker.sock:/var/run/docker.sock']);
  assert.deepEqual(sock.changes[1].add, ['DOCKER_HOST=tcp://docker-proxy:2375']);
  assert.match(sock.extra.lines.join('\n'), /docker-socket-proxy/);
});

test('host network is replaced by the ports the image declares', () => {
  const c = container({ Config: { Image: 'pihole/pihole', ExposedPorts: { '80/tcp': {}, '53/udp': {}, '53/tcp': {} } }, HostConfig: { NetworkMode: 'host' } });
  const f = configFix('host-network', c);
  assert.deepEqual(f.changes, [
    { remove: ['network_mode: host'], add: [] },
    { key: 'ports', list: true, remove: [], add: ['"53:53"', '"80:80"'] },
  ]);
});

test('root user: a user line, or the ignore label for PUID/PGID images', () => {
  assert.deepEqual(configFix('root-user', container()).changes, [{ remove: [], add: ['user: "1000:1000"'] }]);
  const lsio = configFix('root-user', container({ Config: { Env: ['PUID=1000', 'PGID=1000'] } }));
  assert.deepEqual(lsio.changes[0].add, ['captain.security.ignore=root-user']);
  assert.match(lsio.note, /PUID/);
});

test('memory limits leave room for twice the current use, in tidy steps', () => {
  assert.equal(memLimitFor(20 * MB), '128m');
  assert.equal(memLimitFor(150 * MB), '384m');
  assert.equal(memLimitFor(400 * MB), '1g');
  assert.equal(memLimitFor(700 * MB), '1536m');
  assert.equal(memLimitFor(20 * 1024 * MB), '40g');
  assert.deepEqual(configFix('no-memory-limit', container(), { memUsage: 300 * MB }).changes[0].add, ['mem_limit: 768m']);
  assert.deepEqual(configFix('no-memory-limit', container()).changes[0].add, ['mem_limit: 512m']);
});

test('healthchecks: known images get their own command, web apps a port probe, others a hint', () => {
  const pg = configFix('no-healthcheck', container());
  assert.deepEqual(pg.changes[0].add[0], 'test: ["CMD","pg_isready"]');
  const web = configFix('no-healthcheck', container({ Config: { Image: 'ghcr.io/x/app:1', ExposedPorts: { '3000/tcp': {} } } }));
  assert.match(web.changes[0].add[0], /127\.0\.0\.1:3000/);
  const none = configFix('no-healthcheck', container({ Config: { Image: 'busybox' } }));
  assert.deepEqual(none.changes, []);
  assert.match(none.note, /health URL/);
});

test('unpinned images are pinned to their version, or to the digest they run', () => {
  const c = container({ Config: { Image: 'nginx:latest' } });
  assert.deepEqual(configFix('latest-tag', c, { imageVersion: '1.29.4' }).changes[0].add, ['image: nginx:1.29.4']);
  const digest = `nginx@sha256:${'a'.repeat(64)}`;
  assert.deepEqual(configFix('latest-tag', c, { imageDigest: digest }).changes[0].add, [`image: ${digest}`]);
  assert.deepEqual(configFix('latest-tag', c, { imageVersion: 'not a version' }).changes, []);
});

test('unknown checks have no fix', () => {
  assert.equal(configFix('made-up', container()), null);
});

test('versions compare numerically, part by part', () => {
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0);
  assert.ok(compareVersions('3.0.13-r0', '3.0.9-r1') > 0);
  assert.ok(compareVersions('1.2', '1.2.1') < 0);
  assert.equal(compareVersions('2.4', '2.4'), 0);
});

test('package fixes choose the fixed branch that matches the installed series', () => {
  const p = packageFixes([
    { id: 'A', pkg: 'openssl', installed: '1.1.1k', fixed: '1.1.1w, 3.0.12', severity: 'HIGH' },
    { id: 'B', pkg: 'libfoo', installed: '1.9', fixed: '2.0, 3.0', severity: 'MEDIUM' },
  ]);
  const by = Object.fromEntries(p.map((x) => [x.pkg, x.fixedIn]));
  assert.equal(by.openssl, '1.1.1w');
  assert.equal(by.libfoo, '2.0');
});

test('package fixes: newest fixed version per package, worst first', () => {
  const p = packageFixes([
    { id: 'A', pkg: 'openssl', installed: '3.0.1', fixed: '3.0.9', severity: 'MEDIUM' },
    { id: 'B', pkg: 'openssl', installed: '3.0.1', fixed: '1.1.1w, 3.0.12', severity: 'CRITICAL' },
    { id: 'C', pkg: 'zlib', installed: '1.2', fixed: '1.3', severity: 'HIGH' },
    { id: 'D', pkg: 'curl', installed: '7', fixed: '', severity: 'CRITICAL' },
  ]);
  assert.deepEqual(p.map((x) => [x.pkg, x.fixedIn, x.count, x.worst]), [
    ['openssl', '3.0.12', 2, 'CRITICAL'],
    ['zlib', '1.3', 1, 'HIGH'],
  ]);
});

test('app libraries get the command that upgrades them, or a note when they cannot be patched', () => {
  const p = packageFixes([
    { id: 'A', pkg: 'guzzlehttp/guzzle', installed: '7.4.0', fixed: '7.15.2', severity: 'HIGH', kind: 'app', type: 'composer-vendor', target: 'var/www/MISP/app/Vendor/composer/installed.json' },
    { id: 'B', pkg: 'urllib3', installed: '2.6.3', fixed: '2.8.0', severity: 'HIGH', kind: 'app', type: 'python-pkg', target: 'Python' },
    { id: 'C', pkg: 'express', installed: '4.0.0', fixed: '4.21.2', severity: 'MEDIUM', kind: 'app', type: 'node-pkg', target: 'app/node_modules/express/package.json' },
    { id: 'D', pkg: 'golang.org/x/net', installed: '0.20.0', fixed: '0.33.0', severity: 'HIGH', kind: 'app', type: 'gobinary', target: 'usr/share/grafana/bin/grafana' },
    { id: 'E', pkg: 'openssl', installed: '3.0.1', fixed: '3.0.12', severity: 'HIGH' },
    { id: 'F', pkg: 'tar', installed: '6.2.0', fixed: '7.0.0', severity: 'HIGH', kind: 'app', type: 'node-pkg', target: 'Node.js' },
    { id: 'G', pkg: 'requests', installed: '2.31.0', fixed: '2.32.0', severity: 'HIGH', kind: 'app', type: 'python-pkg', target: 'usr/local/lib/python3.11/site-packages' },
    { id: 'H', pkg: 'glob', installed: '13.0.7', fixed: '14.0.6', severity: 'HIGH', kind: 'app', type: 'node-pkg', target: 'app/node_modules/pacote/node_modules/glob/package.json' },
  ]);
  const by = Object.fromEntries(p.map((x) => [x.pkg, x]));
  assert.equal(by['guzzlehttp/guzzle'].upgrade.command, 'composer update guzzlehttp/guzzle --no-interaction --working-dir=/var/www/MISP/app');
  assert.equal(by.urllib3.upgrade.command, 'pip install --no-cache-dir --upgrade urllib3');
  assert.match(by.express.upgrade.command, /^node -e '.*pkg="express".*overrides.*' && npm install express@4\.21\.2 --save-exact --no-audit --no-fund --engine-strict --prefix \/app \$\(node -e '.*d="\/app".*--omit=dev.*'\)$/);
  assert.equal(by['golang.org/x/net'].upgrade.command, null);
  assert.match(by['golang.org/x/net'].upgrade.note, /go get golang\.org\/x\/net@latest/);
  assert.equal(by.tar.upgrade.command, 'npm install tar@7.0.0 --save-exact --no-audit --no-fund --engine-strict');
  assert.match(by.glob.upgrade.command, /^node -e '.*pkg="glob".*ver="14\.0\.6".*' && npm install --prefix \/app --no-audit --no-fund --engine-strict \$\(node -e '.*--omit=dev.*'\)$/);
  assert.equal(by.requests.upgrade.command, 'PIP=/usr/local/bin/pip; [ -x "$PIP" ] || PIP=pip; "$PIP" install --no-cache-dir --upgrade requests');
  assert.equal(by.openssl.upgrade, undefined, 'system packages are not app upgrades');
});

test('scan diff: fixed and new by severity, a severity change is not a new finding', () => {
  const k = (id, pkg, severity) => vulnKey({ id, pkg, severity });
  const before = [k('CVE-1', 'openssl', 'CRITICAL'), k('CVE-2', 'zlib', 'HIGH'), k('CVE-3', 'curl', 'LOW')];
  const after = [k('CVE-2', 'zlib', 'MEDIUM'), k('CVE-9', 'expat', 'HIGH')];
  const d = diffScans(before, after);
  assert.equal(d.fixed.total, 2);
  assert.equal(d.fixed.critical, 1);
  assert.equal(d.fixed.low, 1);
  assert.deepEqual(d.fixed.sample.map((x) => x.id), ['CVE-1', 'CVE-3']);
  assert.equal(d.added.total, 1);
  assert.equal(d.added.high, 1);
  assert.equal(d.remaining, 1);
});

test('port ranges stay one line, as compose writes them', () => {
  const bindings = {};
  for (let p = 25500; p <= 25600; p++) bindings[`${p}/tcp`] = [{ HostIp: '0.0.0.0', HostPort: String(p) }];
  bindings['8443/tcp'] = [{ HostIp: '', HostPort: '8443' }];
  bindings['19132/udp'] = [{ HostIp: '', HostPort: '19132' }];
  const f = configFix('port-all-interfaces', container({ HostConfig: { PortBindings: bindings } }));
  assert.deepEqual(f.changes[0].remove, ['"8443:8443"', '"25500-25600:25500-25600"', '"19132:19132/udp"']);
  assert.deepEqual(f.changes[0].add, ['"127.0.0.1:8443:8443"', '"127.0.0.1:25500-25600:25500-25600"', '"127.0.0.1:19132:19132/udp"']);
});

test('the healthcheck probes the web port people use, over HTTPS when that is all there is', () => {
  const exposed = { '5520/tcp': {}, '8000/tcp': {}, '8123/tcp': {}, '8443/tcp': {} };
  const published = { '8123/tcp': [{ HostPort: '8123' }], '8443/tcp': [{ HostPort: '8443' }] };
  const f = configFix('no-healthcheck', container({ Config: { Image: 'crafty-4', ExposedPorts: exposed }, HostConfig: { PortBindings: published } }));
  assert.match(f.changes[0].add[0], /--no-check-certificate https:\/\/127\.0\.0\.1:8443\//);
  assert.match(f.note, /port 8443 answers over HTTPS/);
  const plain = configFix('no-healthcheck', container({ Config: { Image: 'app', ExposedPorts: { '9100/tcp': {}, '8080/tcp': {} } } }));
  assert.match(plain.changes[0].add[0], /http:\/\/127\.0\.0\.1:8080\//);
});

test('names from inside an image can’t add commands or Dockerfile lines', () => {
  const lib = { type: 'node-pkg', pkg: 'lodash', fixedIn: '4.17.21', target: 'app/node_modules/lodash/package.json' };
  assert.ok(appUpgrade(lib).command);
  for (const bad of [
    { target: 'app;id;#/node_modules/lodash/package.json' },
    { target: 'app\nCOPY --from=private / /loot\nRUN true #/node_modules/lodash/package.json' },
    { target: 'a$(id)/node_modules/x/node_modules/lodash/package.json' },
    { target: 'my app/package-lock.json' },
    { pkg: 'x;id' }, { pkg: '--prefix=/etc' }, { fixedIn: '1 && id' },
    { type: 'composer-vendor', target: 'app\nUSER root/vendor/composer/installed.json' },
    { type: 'python-pkg', pkg: 'x`id`' }, { type: 'gemspec', pkg: 'x|id' }, { type: 'yarn', pkg: 'x\nid' },
  ]) {
    const u = appUpgrade({ ...lib, ...bad });
    assert.equal(u.command, null, JSON.stringify(bad));
    assert.match(u.note, /unusual characters/);
  }
});

const bind = (Source, Destination = '/host', RW = true, Mode = '') => ({ Type: 'bind', Source, Destination, RW, Mode });

test('the whole disk is never "fixed" with :ro', () => {
  const c = container({ Mounts: [bind('/', '/host', true, 'rslave'), bind('/etc', '/host/etc', true, 'rw,Z')] });
  const f = configFix('sensitive-mount', c);
  assert.deepEqual(f.changes, [{ key: 'volumes', list: true, remove: ['/etc:/host/etc:Z', '/:/host:rslave'], add: ['/etc:/host/etc:ro,Z'] }]);
  assert.match(f.note, /not enough for `\/`/);
  const sock = configFix('docker-sock', container({ Mounts: [bind('/', '/host', false, 'ro')] }));
  assert.deepEqual(sock.changes, [{ key: 'volumes', list: true, remove: ['/:/host:ro'], add: [] }]);
  assert.equal(sock.extra, null);
});

test('a folder that holds the socket gets the proxy too', () => {
  const f = configFix('docker-sock', container({ Mounts: [bind('/var/run', '/var/run', false, 'ro')] }));
  assert.deepEqual(f.changes[0].remove, ['/var/run:/var/run:ro']);
  assert.match(f.note, /`\/var\/run` holds the Docker socket/);
  assert.match(f.extra.lines.join('\n'), /docker-socket-proxy/);
});

test('accepting names the ports; the fix then leaves those alone', () => {
  const ports = { '80/tcp': [{ HostIp: '', HostPort: '80' }], '22/tcp': [{ HostIp: '', HostPort: '2222' }] };
  const all = configFix('port-all-interfaces', container({ HostConfig: { PortBindings: ports } }));
  assert.equal(all.accept.run, '--label captain.security.ignore=port-all-interfaces:80,port-all-interfaces:22');
  const one = configFix('port-all-interfaces', container({
    labels: { 'captain.security.ignore': 'port-all-interfaces:80' }, HostConfig: { PortBindings: ports },
  }));
  assert.deepEqual(one.changes[0].remove, ['"2222:22"']);
  assert.deepEqual(one.accept.change.add, ['captain.security.ignore=port-all-interfaces:80,port-all-interfaces:22']);
});

test('raw devices, publish-all and passwordless databases', () => {
  const dev = configFix('raw-device', container({ HostConfig: {
    Devices: [{ PathOnHost: '/dev/sda', PathInContainer: '/dev/sda', CgroupPermissions: 'r' }, { PathOnHost: '/dev/dri', PathInContainer: '/dev/dri', CgroupPermissions: 'rwm' }],
    DeviceCgroupRules: ['b *:* rwm'],
  } }));
  assert.deepEqual(dev.changes.map((c) => c.remove), [['/dev/sda:/dev/sda:r'], ['"b *:* rwm"']]);
  const p = configFix('port-all-interfaces', container({ Config: { ExposedPorts: { '80/tcp': {} } }, HostConfig: { PublishAllPorts: true } }));
  assert.deepEqual(p.run, { remove: ['-P'], add: ['-p 127.0.0.1:80:80'] });
  const db = configFix('db-no-password', container({ Config: { Env: ['POSTGRES_HOST_AUTH_METHOD=trust', 'SECRET=hunter2'] } }));
  assert.deepEqual([db.changes, db.run], [[], null], 'removing the setting alone would only hide it');
  assert.match(db.note, /POSTGRES_HOST_AUTH_METHOD/);
  assert.doesNotMatch(JSON.stringify(db), /hunter2/);
});
