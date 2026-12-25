import test from 'node:test';
import assert from 'node:assert/strict';
import { adoptCompose, envLine, toYaml } from '../src/deploy/adopt.js';

const IMG = `sha256:${'a'.repeat(64)}`;
const DB_IMG = `sha256:${'b'.repeat(64)}`;

// `docker inspect` of a container of project `bot`, with only what a test sets.
const container = (name, service, { env = [], config = {}, host = {}, mounts = [], networks = { bot_default: {} }, image = IMG, labels = {} } = {}) => ({
  Id: `${name}${'0'.repeat(60)}`,
  Name: `/${name}`,
  Image: image,
  Config: {
    Image: image === IMG ? 'bot-app' : 'postgres:16',
    Env: env,
    Labels: { 'com.docker.compose.project': 'bot', 'com.docker.compose.service': service, ...labels },
    Hostname: name.slice(0, 12),
    ...config,
  },
  HostConfig: { NetworkMode: 'bot_default', RestartPolicy: { Name: 'no' }, LogConfig: { Type: 'json-file', Config: {} }, ShmSize: 64 * 1024 * 1024, ...host },
  Mounts: mounts,
  NetworkSettings: { Networks: networks },
});

const images = {
  // Built by Compose from source that is gone.
  [IMG]: { Config: { Env: ['PATH=/usr/bin', 'NODE_VERSION=20'], Cmd: ['node', 'index.js'], Labels: { 'com.docker.compose.project': 'bot', maintainer: 'me' } } },
  [DB_IMG]: { Config: { Env: ['PATH=/usr/bin'], Cmd: ['postgres'] } },
};

test('scalars are quoted only when needed, and $ is escaped for Compose', () => {
  assert.equal(toYaml({ image: 'ghcr.io/acme/app:1.2', user: '1000', on: 'yes', path: '/data', url: 'http://x', price: 'a$b' }),
    'image: ghcr.io/acme/app:1.2\nuser: "1000"\n"on": "yes"\npath: /data\nurl: "http://x"\nprice: "a$$b"');
  assert.equal(toYaml({ services: { a: { ports: ['80:80'], labels: {} } } }), 'services:\n  a:\n    ports:\n      - "80:80"\n    labels: {}');
});

test('.env lines are written so Compose reads them back exactly, or not at all', () => {
  assert.equal(envLine('A', 'pa$$ ${HOME} \\n "q"'), `A='pa$$ \${HOME} \\n "q"'`);
  assert.equal(envLine('B', "it's"), `B="it's"`);
  assert.equal(envLine('C', "it's $5"), null, 'a value with both a quote and a $ stays in the compose file');
  assert.equal(envLine('D', 'two\nlines'), null);
});

test('a lost project gets back its image, settings, volumes and networks, with values in .env', () => {
  const app = container('bot-app-1', 'app', {
    env: ['PATH=/usr/bin', 'NODE_VERSION=20', 'TOKEN=s3cr$t', 'LEVEL=info', "QUOTE=it's $5"],
    host: {
      RestartPolicy: { Name: 'unless-stopped' },
      PortBindings: { '3000/tcp': [{ HostIp: '127.0.0.1', HostPort: '3000' }], '53/udp': [{ HostIp: '', HostPort: '53' }], '9000/tcp': [{ HostIp: '', HostPort: '' }] },
      LogConfig: { Type: 'json-file', Config: { 'max-size': '10m' } },
      Memory: 512 * 1024 * 1024,
    },
    mounts: [
      { Type: 'volume', Name: 'bot_data', Destination: '/app/data', RW: true },
      { Type: 'volume', Name: 'shared-cache', Destination: '/cache', RW: false },
      { Type: 'volume', Name: 'f'.repeat(64), Destination: '/anon', RW: true },
      { Type: 'bind', Source: '/srv/config', Destination: '/config', RW: false },
    ],
    networks: { bot_default: {}, proxy: { Aliases: ['bot-app-1', 'app', 'api'] } },
    labels: { maintainer: 'me', 'traefik.enable': 'true', 'com.docker.compose.depends_on': 'db:service_started:false' },
  });
  const db = container('bot-db-1', 'db', { env: ['PATH=/usr/bin', 'LEVEL=debug'], image: DB_IMG });
  const r = adoptCompose({
    project: 'bot', containers: [app, db], images,
    volumes: { bot_data: { labels: { 'com.docker.compose.project': 'bot' } }, 'shared-cache': { labels: {} } },
    networks: { bot_default: { labels: { 'com.docker.compose.project': 'bot' } }, proxy: { labels: {} } },
  });
  assert.equal(r.compose, `# Written by Captain from what bot's containers run, after its compose files went missing.
# Review it: Compose recreates the containers from this file.
services:
  app:
    image: bot-app
    pull_policy: never
    environment:
      LEVEL: "\${APP_LEVEL}"
      QUOTE: "it's $$5"
      TOKEN: "\${TOKEN}"
    ports:
      - "127.0.0.1:3000:3000"
      - "53:53/udp"
      - "9000"
    volumes:
      - data:/app/data
      - shared-cache:/cache:ro
      - /srv/config:/config:ro
    networks:
      default: {}
      proxy:
        aliases:
          - api
    depends_on:
      - db
    restart: unless-stopped
    mem_limit: "512m"
    logging:
      driver: json-file
      options:
        max-size: "10m"
    labels:
      traefik.enable: "true"
  db:
    image: postgres:16
    environment:
      LEVEL: "\${DB_LEVEL}"
volumes:
  data: {}
  shared-cache:
    external: true
    name: shared-cache
networks:
  proxy:
    external: true
    name: proxy
`);
  assert.equal(r.env, "# bot's environment, from its containers. Keep this file private.\nAPP_LEVEL='info'\nTOKEN='s3cr$t'\nDB_LEVEL='debug'\n");
  assert.ok(r.notes.some((n) => /app: bot-app was built on this host/.test(n)));
  assert.ok(r.notes.some((n) => /Kept in the compose file.*app: QUOTE/.test(n)));
  assert.deepEqual(r.services, [{ name: 'app', containers: ['bot-app-1'] }, { name: 'db', containers: ['bot-db-1'] }]);
});

test('container names, scale, network modes and image defaults', () => {
  const named = container('my-bot', 'app', { config: { Cmd: ['node', 'index.js'], User: '1000' } });
  const worker1 = container('bot-worker-1', 'worker', { networks: { bridge: {} }, host: { NetworkMode: 'bridge' } });
  const worker2 = container('bot-worker-2', 'worker', { networks: { bridge: {} }, host: { NetworkMode: 'bridge' } });
  const side = container('bot-side-1', 'side', { host: { NetworkMode: `container:${named.Id}` }, networks: {} });
  const r = adoptCompose({ project: 'bot', containers: [named, worker1, worker2, side], images });
  assert.match(r.compose, /app:\n {4}image: bot-app\n {4}pull_policy: never\n {4}container_name: my-bot\n {4}user: "1000"\n/, 'the image\'s own command is left out');
  assert.match(r.compose, /side:\n[\s\S]*network_mode: service:app\n/);
  assert.match(r.compose, /worker:\n {4}image: bot-app\n {4}pull_policy: never\n {4}scale: 2\n {4}network_mode: bridge\n/);
  assert.doesNotMatch(r.compose, /container_name: bot-worker/);
  assert.equal(r.env, '', 'nothing beyond the image\'s own environment');
});
