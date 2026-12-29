import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyServiceChanges, findService, normalizeRef, replaceImage, splitLines } from '../src/deploy/compose-text.js';
import { configFix } from '../src/security/remedy.js';

const FILE = `# shop stack
services:
  db:
    image: postgres:16   # keep in sync with prod
    restart: unless-stopped
    ports:
      - "5432:5432"
      - "8080:80"
    environment:
      POSTGRES_PASSWORD: example
    privileged: true

  api:
    image: "acme/shop-api:2.4.1"
    labels:
    - traefik.enable=true

volumes:
  data:
`;

const inspect = (o = {}) => ({
  Name: '/shop-db',
  Config: { Image: 'postgres:16', Labels: { 'com.docker.compose.service': 'db' }, Env: [], ExposedPorts: {}, ...o.Config },
  HostConfig: { PortBindings: {}, ...o.HostConfig },
  Mounts: o.Mounts || [],
});

test('finds a service block and the indent of its keys', () => {
  const { lines } = splitLines(FILE);
  const db = findService(lines, 'db');
  assert.equal(lines[db.start], '  db:');
  assert.equal(db.keyIndent, 4);
  assert.equal(lines[db.end - 1], '    privileged: true');
  assert.equal(findService(lines, 'data'), null, 'top-level volumes are not services');
  assert.equal(findService(lines, 'nope'), null);
});

test('a database port moves to localhost in place, keeping the other entries and comments', () => {
  const fix = configFix('db-port-exposed', inspect({
    HostConfig: { PortBindings: { '5432/tcp': [{ HostIp: '', HostPort: '5432' }] } },
  }));
  const r = applyServiceChanges(FILE, 'db', fix.changes);
  assert.equal(r.ok, true);
  assert.match(r.content, / {6}- "127\.0\.0\.1:5432:5432"\n {6}- "8080:80"/);
  assert.doesNotMatch(r.content, /- "5432:5432"/);
  assert.match(r.content, /# keep in sync with prod/);
  assert.equal(r.content.split('\n').length, FILE.split('\n').length);
});

test('plain lines are removed, added or replaced', () => {
  const removed = applyServiceChanges(FILE, 'db', configFix('privileged', inspect()).changes);
  assert.doesNotMatch(removed.content, /privileged/);

  const user = applyServiceChanges(FILE, 'api', [{ remove: [], add: ['user: "1000:1000"'] }]);
  assert.match(user.content, /image: "acme\/shop-api:2\.4\.1"\n {4}labels:\n {4}- traefik\.enable=true\n {4}user: "1000:1000"\n/);

  const mem = applyServiceChanges(`services:\n  a:\n    image: x\n    mem_limit: 1g\n`, 'a', [{ remove: [], add: ['mem_limit: 512m'] }]);
  assert.equal(mem.content, 'services:\n  a:\n    image: x\n    mem_limit: 512m\n', 'an existing value is replaced, not duplicated');

  const pin = applyServiceChanges(`services:\n  a:\n    image: nginx\n`, 'a', [{ remove: ['image: nginx:latest'], add: ['image: nginx:1.29.4'] }]);
  assert.equal(pin.content, 'services:\n  a:\n    image: nginx:1.29.4\n', 'image refs compare with their implicit tag');
});

test('map-style environment and same-indent lists are kept in their style', () => {
  const env = applyServiceChanges(FILE, 'db', [{ key: 'environment', list: true, remove: [], add: ['DOCKER_HOST=tcp://docker-proxy:2375'] }]);
  assert.match(env.content, /POSTGRES_PASSWORD: example\n {6}DOCKER_HOST: tcp:\/\/docker-proxy:2375\n/);

  const accept = configFix('host-pid', inspect());
  const lab = applyServiceChanges(FILE, 'api', [accept.accept.change]);
  assert.match(lab.content, / {4}- traefik\.enable=true\n {4}- captain\.security\.ignore=host-pid\n/);
});

test('a missing list key is created; a healthcheck block is appended', () => {
  const r = applyServiceChanges(FILE, 'api', [{ key: 'ports', list: true, remove: [], add: ['"80:80"'] }]);
  assert.match(r.content, / {4}ports:\n {6}- "80:80"\n\nvolumes:/);
  const hc = applyServiceChanges(FILE, 'api', [{ key: 'healthcheck', remove: [], add: ['test: ["CMD", "true"]', 'interval: 30s'] }]);
  assert.match(hc.content, / {4}healthcheck:\n {6}test: \["CMD", "true"\]\n {6}interval: 30s\n/);
});

test('the docker socket fix adds the proxy service next to it, once', () => {
  const text = `services:\n  web:\n    image: traefik\n    volumes:\n      - /var/run/docker.sock:/var/run/docker.sock\n`;
  const fix = configFix('docker-sock', inspect({
    Mounts: [{ Type: 'bind', Source: '/var/run/docker.sock', Destination: '/var/run/docker.sock', RW: true }],
  }));
  const r = applyServiceChanges(text, 'web', fix.changes, { extra: fix.extra });
  assert.equal(r.ok, true);
  assert.doesNotMatch(r.content, /- \/var\/run\/docker\.sock:\/var\/run\/docker\.sock\n {4}environment/);
  assert.match(r.content, / {4}environment:\n {6}- DOCKER_HOST=tcp:\/\/docker-proxy:2375\n {2}docker-proxy:\n {4}image: tecnativa\/docker-socket-proxy/);
  assert.doesNotMatch(r.content, /# read-only/, 'comments in the snippet are dropped');
  const again = applyServiceChanges(r.content, 'web', [], { extra: fix.extra });
  assert.equal(again.ok, false, 'nothing to change the second time');
});

test('refuses forms it cannot edit safely, with the line to look at', () => {
  const inline = applyServiceChanges(`services:\n  a:\n    ports: ["80:80"]\n`, 'a', [{ key: 'ports', list: true, remove: ['"80:80"'], add: ['"127.0.0.1:80:80"'] }]);
  assert.deepEqual([inline.ok, inline.line], [false, 3]);
  assert.match(inline.reason, /one line/);
  const missing = applyServiceChanges(FILE, 'db', [{ remove: ['pid: host'], add: [] }]);
  assert.match(missing.reason, /another file/);
  const block = applyServiceChanges(FILE, 'db', [{ key: 'healthcheck', remove: [], add: ['test: x'] }]);
  assert.equal(block.ok, true);
  assert.match(applyServiceChanges(block.content, 'db', [{ key: 'healthcheck', remove: [], add: ['test: x'] }]).reason, /already has/);
  assert.match(applyServiceChanges(FILE, 'web', []).reason, /isn't in this file/);
});

test('keeps Windows line endings', () => {
  const r = applyServiceChanges(FILE.replace(/\n/g, '\r\n'), 'db', [{ remove: ['privileged: true'], add: [] }]);
  assert.equal(r.ok, true);
  assert.equal(r.content.includes('\n') && !/[^\r]\n/.test(r.content), true);
});

test('image lines are repointed however the ref is written', () => {
  assert.equal(normalizeRef('nginx'), 'nginx:latest');
  assert.equal(normalizeRef('docker.io/library/nginx:1.27'), 'nginx:1.27');
  assert.equal(normalizeRef('"ghcr.io/a/b:1"'), 'ghcr.io/a/b:1');
  const text = `services:\n  a:\n    image: docker.io/library/nginx:1.27-alpine # pinned\n  b:\n    image: 'nginx:1.27-alpine'\n  c:\n    image: \${IMG}\n`;
  const r = replaceImage(text, 'nginx:1.27-alpine', 'nginx:1.29-alpine');
  assert.equal(r.count, 2);
  assert.match(r.content, /image: nginx:1\.29-alpine # pinned/);
  assert.match(r.content, /image: 'nginx:1\.29-alpine'/);
  assert.match(replaceImage(`services:\n  c:\n    image: \${IMG}\n`, 'x:1', 'x:2').reason, /variable/);
  assert.equal(replaceImage(text, 'redis:7', 'redis:8').ok, false);
});

test('accepting one port is written as a label that accepts only that port, in both label styles', () => {
  const inspect = (labels, ports) => ({
    Name: '/web', Mounts: [],
    Config: { Image: 'web:1', Labels: { 'com.docker.compose.service': 'web', ...labels } },
    HostConfig: { PortBindings: Object.fromEntries(ports.map((p) => [`${p}/tcp`, [{ HostIp: '', HostPort: `${p}` }]])) },
  });
  const accept = (i) => [configFix('port-all-interfaces', i).accept.change];
  const none = applyServiceChanges('services:\n  web:\n    image: web:1\n', 'web', accept(inspect({}, [80])));
  assert.match(none.content, / {4}labels:\n {6}- captain\.security\.ignore=port-all-interfaces:80\n/);
  const more = inspect({ 'captain.security.ignore': 'port-all-interfaces:80' }, [80, 443]);
  const list = applyServiceChanges(none.content, 'web', accept(more));
  assert.match(list.content, /- captain\.security\.ignore=port-all-interfaces:80,port-all-interfaces:443\n/);
  const map = applyServiceChanges('services:\n  web:\n    labels:\n      captain.security.ignore: "port-all-interfaces:80"\n', 'web', accept(more));
  assert.match(map.content, /captain\.security\.ignore: "port-all-interfaces:80,port-all-interfaces:443"\n/);
});
