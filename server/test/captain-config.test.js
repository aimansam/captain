import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONTEXTS_SCRIPT,
  addressFor, currentConfig, envGet, envSet, installCompose, installedByScript, INSTALL_HEADER, mountList, planConfig,
  validConfig, writeCommand,
} from '../src/core/captain-config.js';
import { HOST_SETTINGS, SETTINGS } from '../src/core/settings.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const INSTALL = path.resolve(here, '../../scripts/install.sh');
const temps = [];
const tempDir = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); temps.push(d); return d; };
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });

// A `docker` that answers what install.sh asks, with the compose projects in FAKE_STACKS.
function fakeDocker() {
  const bin = tempDir('captain-fake-docker-');
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh
case "$1" in
  info) exit 0 ;;
  compose) if [ "$2" = version ] && [ "$3" = --short ]; then echo 2.29.1; fi
    # compose runs with a clean environment, so its answers come from files next to this script.
    case "$*" in *"config --format json"*) [ -f "\${0%/*}/config.json" ] && cat "\${0%/*}/config.json" ;; esac
    case "$*" in *" up -d"*) env > "\${0%/*}/up-env" ;; esac; exit 0 ;;
  ps) case "$*" in *'project"}}|'*) [ -f "\${0%/*}/projects" ] && cat "\${0%/*}/projects" ;; *--format*) printf '%s\\n' $FAKE_STACKS ;; esac; exit 0 ;;
  exec) exit 0 ;;
  inspect) echo 0.0.0; exit 0 ;;
  *) exit 0 ;;
esac
`, { mode: 0o755 });
  return bin;
}

function install(args, { bin, stacks = [], env = {} }) {
  execFileSync('sh', [INSTALL, ...args], {
    env: { ...env, PATH: `${bin}:${process.env.PATH}`, HOME: os.tmpdir(), FAKE_STACKS: stacks.join(' ') },
    stdio: 'pipe',
  });
}

test('Captain writes the same compose file and .env as install.sh', () => {
  const bin = fakeDocker();
  const dir = tempDir('captain-install-');
  const root = path.join(tempDir('captain-root-'), 'stacks');
  const shop = tempDir('captain-shop-');
  const blog = tempDir('captain-blog-');
  fs.mkdirSync(path.join(shop, 'nested'));
  const detected = [shop, `${shop}/nested`, blog, '/does/not/exist', dir, ''];

  install(['--dir', dir, '--compose-root', root], { bin, stacks: detected });
  // What an install from before accounts has in its .env.
  fs.appendFileSync(path.join(dir, '.env'), "ADMIN_PASSWORD='a-long-password'\n");
  const env1 = fs.readFileSync(path.join(dir, '.env'), 'utf8');
  const compose1 = fs.readFileSync(path.join(dir, 'docker-compose.yml'), 'utf8');
  const mounts1 = mountList([root, ...detected], { selfDir: dir, exists: fs.existsSync });
  assert.deepEqual(mounts1, [root, shop, blog].sort());
  assert.equal(compose1, installCompose({ bind: '', mounts: mounts1, edit: true }));
  assert.deepEqual(currentConfig(env1), { port: 8787, bind: '', stacks: 'auto', composeRoot: root, composeEdit: true, https: true, readOnly: false });

  // A change made in Captain, then the same change made by running install.sh again.
  const wanted = validConfig({ port: 9000, bind: '127.0.0.1', stacks: [blog], composeEdit: false }, currentConfig(env1)).config;
  const plan = planConfig({ envText: env1, wanted, detected, selfDir: dir, exists: fs.existsSync });
  install(['--dir', dir, '--port', '9000', '--bind', '127.0.0.1', '--stacks', blog, '--no-compose-edit'], { bin, stacks: detected });
  assert.equal(plan.envText, fs.readFileSync(path.join(dir, '.env'), 'utf8'));
  assert.equal(plan.composeText, fs.readFileSync(path.join(dir, 'docker-compose.yml'), 'utf8'));
  assert.deepEqual(plan.changes.map((c) => c.key), ['PORT', 'BIND', 'STACKS', 'COMPOSE_EDIT']);
  assert.equal(plan.addressChanged, true);
  assert.match(plan.composeText, /"\$\{BIND\}:\$\{PORT:-8787\}:8787"/);
  assert.match(plan.composeText, new RegExp(`"${blog}:${blog}:ro"`));

  // And back to all addresses and every project found.
  const back = planConfig({
    envText: plan.envText, wanted: validConfig({ bind: '', stacks: 'auto', composeEdit: true }, currentConfig(plan.envText)).config,
    detected, selfDir: dir, exists: fs.existsSync,
  });
  install(['--dir', dir, '--bind', 'all', '--stacks', 'auto', '--compose-edit'], { bin, stacks: detected });
  assert.equal(back.envText, fs.readFileSync(path.join(dir, '.env'), 'utf8'));
  assert.equal(back.composeText, fs.readFileSync(path.join(dir, 'docker-compose.yml'), 'utf8'));
  assert.equal(back.addressChanged, true);
  assert.equal(envGet(back.envText, 'ADMIN_PASSWORD'), 'a-long-password', 'the password is left alone');

  // HTTPS off and on again, and a certificate name added: Captain and install.sh agree.
  const off = planConfig({ envText: back.envText, wanted: validConfig({ https: false }, currentConfig(back.envText)).config, detected, selfDir: dir, exists: fs.existsSync });
  install(['--dir', dir, '--no-https'], { bin, stacks: detected });
  assert.equal(off.envText, fs.readFileSync(path.join(dir, '.env'), 'utf8'));
  assert.deepEqual(off.changes.map((c) => c.key), ['HTTPS']);
  assert.equal(off.addressChanged, true, 'the address changes from https to http');
  const on = planConfig({
    envText: off.envText, wanted: validConfig({ https: true, bind: '192.168.77.5' }, currentConfig(off.envText)).config,
    detected, selfDir: dir, exists: fs.existsSync, browserHost: 'Captain.LAN',
  });
  assert.equal(envGet(on.envText, 'HTTPS'), 'true');
  const hosts = envGet(on.envText, 'HTTPS_HOSTS').split(',');
  assert.deepEqual(hosts.slice(-2), ['192.168.77.5', 'captain.lan'], 'the bound address and the one the browser uses');
  assert.deepEqual(hosts.slice(0, -2), envGet(off.envText, 'HTTPS_HOSTS').split(',').filter(Boolean), 'names found before are kept');
});

test('an install from before HTTPS stays on http, with no change to review', () => {
  const env = "PORT='8787'\nBIND=''\nSTACKS='auto'\nCOMPOSE_ROOT=''\nCOMPOSE_EDIT='true'\n";
  assert.equal(currentConfig(env).https, false);
  const p = planConfig({ envText: env, wanted: validConfig({}, currentConfig(env)).config });
  assert.deepEqual(p.changes, []);
  assert.equal(p.addressChanged, false);
  assert.equal(validConfig({ https: 'yes' }, currentConfig(env)).error, 'https must be true or false');
  const junk = planConfig({ envText: env, wanted: validConfig({ https: true }, currentConfig(env)).config, browserHost: 'bad host/<x>' });
  assert.equal(envGet(junk.envText, 'HTTPS_HOSTS') ?? '', '', 'a name that is not one is left out');
  assert.equal(addressFor({ protocol: 'http:', hostname: 'nas', port: 8787, https: true }), 'https://nas:8787');
});

test('install.sh also mounts the folders projects build from, as Captain plans it', () => {
  const bin = fakeDocker();
  const dir = tempDir('captain-install-');
  const drill = tempDir('captain-drill-');
  const deploy = path.join(drill, 'deploy');
  fs.mkdirSync(deploy);
  // The project's compose file is in deploy/ and builds from the folder above (context: ..).
  fs.writeFileSync(path.join(bin, 'projects'), `drill|${deploy}|${deploy}/compose.yml\ngone|/does/not/exist|/does/not/exist/compose.yml\n`);
  fs.writeFileSync(path.join(bin, 'config.json'), `{\n  "services": {\n    "api": {\n      "build": {\n        "context": "${drill}",\n        "dockerfile": "apps/api/Dockerfile"\n      }\n    }\n  }\n}\n`);
  install(['--dir', dir, '--compose-root', 'none'], { bin, stacks: [deploy] });
  const compose = fs.readFileSync(path.join(dir, 'docker-compose.yml'), 'utf8');
  const detected = [deploy, drill];
  const mounts = mountList(detected, { selfDir: dir, exists: fs.existsSync });
  assert.deepEqual(mounts, [drill]);
  assert.equal(compose, installCompose({ bind: '', mounts, edit: true }));
});

test("Captain's helper finds the same build contexts, with the host's /host taken off", () => {
  const bin = tempDir('captain-fake-compose-');
  fs.writeFileSync(path.join(bin, 'args'), '');
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh
echo "$*" >> "\${0%/*}/args"
case "$*" in
  *"-p drill "*) printf '%s\\n' '{' '      "context": "/host/srv/my drill",' '      "context": "/elsewhere/abs"' '      "context": "https://example.com/repo.git",' '}' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const out = execFileSync('sh', ['-c', CONTEXTS_SCRIPT, 'captain-contexts', '/host',
    'drill', '/srv/my drill/deploy', '/srv/my drill/deploy/compose.yml,/srv/my drill/deploy/override.yml',
    'gone', '/srv/gone', '/srv/gone/compose.yml'], { env: { PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' });
  assert.deepEqual(out.trim().split('\n'), ['/srv/my drill', '/elsewhere/abs']);
  const args = fs.readFileSync(path.join(bin, 'args'), 'utf8');
  assert.match(args, /compose -p drill --project-directory \/host\/srv\/my drill\/deploy -f \/host\/srv\/my drill\/deploy\/compose.yml -f \/host\/srv\/my drill\/deploy\/override.yml config --format json/);
});

test('.env reading and writing follow install.sh', () => {
  assert.equal(envGet("A='1'\nB='x y'\nA='2'\n", 'A'), '2');
  assert.equal(envGet('A=plain\n', 'A'), 'plain');
  assert.equal(envGet('# A=1\n', 'A'), null);
  assert.equal(envSet("A='1'\nB='2'\nA='3'\n", 'A', '9'), "A='9'\nB='2'\n");
  assert.equal(envSet("B='2'", 'A', ''), "B='2'\nA=''\n");
});

test('wanted settings are checked', () => {
  const cur = { port: 8787, bind: '', stacks: 'auto', composeRoot: '/opt/stacks', composeEdit: true, readOnly: false };
  assert.match(validConfig({ port: 0 }, cur).error, /port/);
  assert.match(validConfig({ bind: 'evil.example' }, cur).error, /address/);
  assert.equal(validConfig({ bind: 'all' }, cur).config.bind, '');
  assert.equal(validConfig({ bind: '::1' }, cur).config.bind, '::1');
  assert.match(validConfig({ stacks: ['relative'] }, cur).error, /absolute/);
  assert.match(validConfig({ stacks: ['/a:b'] }, cur).error, /can’t contain/);
  assert.match(validConfig({ composeRoot: '/' }, cur).error, /other than \//);
  assert.equal(validConfig({ stacks: [] }, cur).config.stacks, 'none');
  assert.deepEqual(validConfig({}, cur).config, cur);
});

test('only an install.sh setup is rewritten', () => {
  const ok = { composeFiles: ['/opt/captain/docker-compose.yml'], composeText: `${INSTALL_HEADER}\nname: captain\n`, marker: 'x', envText: '' };
  assert.equal(installedByScript(ok).ok, true);
  assert.equal(installedByScript({ ...ok, marker: null }).ok, false);
  assert.equal(installedByScript({ ...ok, composeText: 'services: {}\n' }).ok, false);
  assert.equal(installedByScript({ ...ok, composeFiles: ['/x/compose.yaml', '/x/override.yml'] }).ok, false);
  assert.equal(installedByScript({ ...ok, envText: null }).ok, false);
});

test('the write script changes every file or none', () => {
  const dir = tempDir('captain-write-');
  const a = path.join(dir, 'a');
  const b = path.join(dir, 'b');
  fs.writeFileSync(a, 'old a');
  fs.writeFileSync(b, 'old b');
  const sha = (f) => execFileSync('sha256sum', [f]).toString().split(' ')[0];
  const items = (shaB) => [
    { file: a, sha256: sha(a), content: 'new a', backup: `${a}.bak` },
    { file: b, sha256: shaB, content: 'new b', backup: `${b}.bak` },
  ];
  const run = (cmd) => { try { execFileSync(cmd[0], cmd.slice(1), { stdio: 'pipe' }); return 0; } catch (e) { return e.status; } };
  assert.equal(run(writeCommand(items('0'.repeat(64)))), 3, 'a changed file stops it');
  assert.equal(fs.readFileSync(a, 'utf8'), 'old a', 'nothing was written');
  assert.equal(run(writeCommand(items(sha(b)))), 0);
  assert.deepEqual([fs.readFileSync(a, 'utf8'), fs.readFileSync(b, 'utf8'), fs.readFileSync(`${b}.bak`, 'utf8')], ['new a', 'new b', 'old b']);
});

test('the address to open after a change', () => {
  assert.equal(addressFor({ protocol: 'http:', hostname: '192.168.1.5', bind: '', port: 9000 }), 'http://192.168.1.5:9000');
  assert.equal(addressFor({ hostname: 'nas', bind: '127.0.0.1', port: 8787 }), 'http://localhost:8787');
  assert.equal(addressFor({ hostname: 'nas', bind: '10.0.0.2', port: 8787 }), 'http://10.0.0.2:8787');
  assert.equal(addressFor({ hostname: 'nas', bind: 'fd00::2', port: 80 }), 'http://[fd00::2]:80');
});

test('the compose files install.sh writes and the repo ships pass every setting on from .env', () => {
  const envKeys = (text) => new Set(text.split('\n').map((l) => /^ {6}([A-Z][A-Z0-9_]*):/.exec(l)?.[1]).filter(Boolean));
  const example = fs.readFileSync(path.resolve(here, '../../.env.example'), 'utf8')
    .split('\n').map((l) => /^([A-Z][A-Z0-9_]*)=/.exec(l)?.[1]).filter(Boolean);
  // PORT is the port on the host in both; Captain listens on 8787 inside.
  const wanted = [...SETTINGS, ...HOST_SETTINGS].map((s) => s.key).concat(example).filter((k) => k !== 'PORT');
  const generated = envKeys(installCompose());
  const shipped = envKeys(fs.readFileSync(path.resolve(here, '../../docker-compose.yml'), 'utf8'));
  assert.deepEqual(wanted.filter((k) => !generated.has(k)), [], 'install.sh');
  assert.deepEqual(wanted.filter((k) => !shipped.has(k)), [], 'docker-compose.yml');
});

test('install.sh runs compose without the shell\'s own values for Captain\'s variables', () => {
  const bin = fakeDocker();
  const dir = tempDir('captain-install-');
  install(['--dir', dir, '--stacks', 'none', '--compose-root', 'none'], {
    bin, env: { PORT: '3000', CAPTAIN_VERSION: '0.1.0', DOCKER_CONFIG: '/home/me/.docker', CAPTAIN_SSO_HEADER: 'X-User', KEEP_ME: 'yes' },
  });
  const seen = fs.readFileSync(path.join(bin, 'up-env'), 'utf8');
  for (const k of ['PORT', 'CAPTAIN_VERSION', 'DOCKER_CONFIG', 'CAPTAIN_SSO_HEADER']) assert.doesNotMatch(seen, new RegExp(`^${k}=`, 'm'));
  assert.match(seen, /^KEEP_ME=yes$/m);
  assert.match(fs.readFileSync(path.join(dir, '.env'), 'utf8'), /^PORT='8787'$/m);
});
