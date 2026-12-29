// In-memory fake Docker backend: same interface as docker.js, used when DEMO=true.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CHECKS, buildReport, daemonReport, evaluate, riskOf } from './security/security.js';
import { configFix, diffScans, packageFixes, vulnKey } from './security/remedy.js';
import { diffFindings, openFindings } from './security/review.js';
import { appPatchOffer, appPatchPackages, copaArgs, createPatcher, patchPlan } from './patching/patch.js';
import { scanHoursOf } from './security/refresh.js';
import { changeOver, computeScore, createScoreHistory, imageExposure, priorityOf, rescoredOn } from './security/score.js';
import { summarizeInternal, summarizePorts } from './containers/ports.js';
import { DATA_WARN_BYTES, STALE_DAYS, bySizeDesc, judgeContainer } from './containers/cleanup-rules.js';
import { createComposeEdits } from './deploy/compose-editor.js';
import { createComposeProjects } from './deploy/compose-projects.js';
import { createProjectLocks } from './core/locks.js';
import { patchState } from './core/policy.js';
import { buildSystemInfo, latestRelease } from './core/system-info.js';
import { BACKUP_FILES } from './core/backup.js';
import { createActionLog } from './core/actions.js';
import { RELEASES_URL, notesBetween, planUpdate, validSettings, withNotes } from './core/self-update.js';
import { currentConfig, planConfig, validConfig, READ_ONLY_REASON } from './core/captain-config.js';
import { isActive } from './containers/states.js';
import { scanDue } from './security/refresh.js';
const GB = 1024 ** 3;
const MB = 1024 ** 2;
const now = Date.now();
const days = (n) => now - n * 86_400_000;

const ago = (t) => {
  const mins = (Date.now() - t) / 60_000;
  if (mins < 60) return 'just now';
  if (mins < 1440) return `${Math.round(mins / 60)} hours ago`;
  return `${Math.round(mins / 1440)} days ago`;
};

const mk = (name, image, project, o = {}) => ({
  id: Buffer.from(name).toString('hex').padEnd(64, '0').slice(0, 64),
  name, image, project,
  state: 'running', restart: 'unless-stopped', rebuildable: false, ports: [], expose: [], self: false,
  cpu: 1, mem: 100 * MB, rx: 1e6, tx: 5e5, stoppedAt: null, size: 0,
  ...o,
});

let state = [
  mk('jellyfin', 'jellyfin/jellyfin:10.9', 'media', { rebuildable: true, ports: ['8096:8096', '7359:7359/udp', '1900:1900/udp'], cpu: 6, mem: 820 * MB }),
  mk('sonarr', 'linuxserver/sonarr:4', 'media', { rebuildable: true, ports: ['127.0.0.1:8989:8989'], cpu: 1.2, mem: 240 * MB }),
  mk('radarr', 'linuxserver/radarr:5', 'media', { rebuildable: true, ports: ['127.0.0.1:7878:7878'], cpu: 0.8, mem: 210 * MB }),
  mk('qbittorrent', 'linuxserver/qbittorrent:4.6', 'media', { rebuildable: true, ports: ['8080:8080', '6881:6881', '6881:6881/udp'], cpu: 3.4, mem: 380 * MB }),
  mk('shop-web', 'acme/shop-web:2.4.1', 'shop', { rebuildable: true, ports: ['127.0.0.1:3000:3000'], cpu: 2.1, mem: 190 * MB }),
  mk('shop-api', 'acme/shop-api:2.4.1', 'shop', { rebuildable: true, ports: ['127.0.0.1:4000:4000'], cpu: 4.7, mem: 420 * MB }),
  mk('shop-worker', 'acme/shop-api:2.4.1', 'shop', { rebuildable: true, expose: ['4000'], cpu: 9.5, mem: 510 * MB, health: 'unhealthy' }),
  mk('shop-postgres', 'postgres:16', 'shop', { rebuildable: true, ports: ['5432:5432'], cpu: 1.9, mem: 640 * MB, restart: 'always' }),
  mk('shop-redis', 'redis:7-alpine', 'shop', { rebuildable: true, expose: ['6379'], cpu: 0.4, mem: 28 * MB }),
  mk('grafana', 'grafana/grafana:11', 'monitoring', { ports: ['127.0.0.1:3001:3000'], cpu: 0.9, mem: 260 * MB }),
  mk('prometheus', 'prom/prometheus:v2.54', 'monitoring', { ports: ['127.0.0.1:9090:9090'], cpu: 2.3, mem: 540 * MB }),
  mk('node-exporter', 'prom/node-exporter:v1.8', 'monitoring', { expose: ['9100'], cpu: 0.2, mem: 18 * MB }),
  mk('nginx-proxy', 'nginx:1.27-alpine', null, { ports: ['80-81:80-81', '443:443'], expose: ['8080'], cpu: 0.6, mem: 22 * MB }),
  mk('pihole', 'pihole/pihole:2024.07', null, { ports: [], cpu: 0.5, mem: 95 * MB }),
  mk('old-experiment', 'node:18', null, { state: 'exited', restart: 'no', stoppedAt: days(34), size: 212 * MB }),
  mk('wiki-app', 'requarks/wiki:2', 'wiki', { state: 'exited', restart: 'no', stoppedAt: days(19), size: 2 * MB, vols: 1 }),
  mk('wiki-db', 'postgres:15', 'wiki', { state: 'exited', restart: 'no', stoppedAt: days(19), size: 0.4 * MB, vols: 1 }),
  mk('test-nginx', 'nginx:latest', null, { ports: ['8080:80'], state: 'exited', restart: 'no', stoppedAt: days(2), size: 1 * MB }),
  mk('captain', 'ghcr.io/aimansam/captain:latest', null, { ports: ['127.0.0.1:8787:8787'], cpu: 0.3, mem: 48 * MB, self: true }),
];

const fakeId = (s) => `sha256:${crypto.createHash('sha256').update(s).digest('hex')}`;
const iso = (t) => new Date(t).toISOString();

let junk = {
  images: { count: 5, size: 1.4 * GB },
  // Its tag moved to a newer build since; the stopped container still uses it.
  heldImage: { id: `sha256:${'7c1d'.repeat(16)}`, size: 187 * MB, by: 'test-nginx' },
  unusedImages: [
    { id: fakeId('python:3.11'), tags: ['python:3.11'], size: 1.02 * GB, created: days(70), local: false },
    { id: fakeId('mysql:8.0'), tags: ['mysql:8.0'], size: 590 * MB, created: days(95), local: false },
    { id: fakeId('acme/shop-api:2.3.0'), tags: ['acme/shop-api:2.3.0', 'acme/shop-api:previous'], size: 480 * MB, created: days(40), local: true },
    { id: fakeId('acme/shop-web:2.3.9'), tags: ['acme/shop-web:2.3.9'], size: 262 * MB, created: days(40), local: true },
  ],
  buildCache: { count: 87, size: 6.2 * GB },
  networks: ['old-experiment_default', 'testnet'],
  volumes: [
    { name: 'old-experiment_data', size: 1.8 * GB, anonymous: false, project: 'old-experiment', createdAt: iso(days(120)) },
    { name: 'a3f1c9d2e7b84a6f5c0d9e1b2a3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e', size: 310 * MB, anonymous: true, project: null, createdAt: iso(days(64)) },
    { name: 'testdb_data', size: 220 * MB, anonymous: false, project: 'testdb', createdAt: iso(days(150)) },
    { name: 'testdb_logs', size: 18 * MB, anonymous: false, project: 'testdb', createdAt: iso(days(150)) },
    { name: 'monitoring_grafana-old', size: 45 * MB, anonymous: false, project: 'monitoring', createdAt: iso(days(200)) },
    { name: '9c0e44b1d2a3f4e5d6c7b8a9f0e1d2c3b4a5968778695a4b3c2d1e0f9a8b7c6d', size: 5 * MB, anonymous: true, project: null, createdAt: iso(days(31)) },
    { name: 'scratch', size: 12 * MB, anonymous: false, project: null, createdAt: iso(days(12)) },
  ],
};

const err = (status, message) => Object.assign(new Error(message), { status });
// Port specs use compose syntax, "[ip:]host[-end]:container[-end][/proto]", and are expanded the way
// Docker lists them: one entry per port, twice (IPv4 and IPv6) when published on all interfaces.
function rawPorts(specs = []) {
  const out = [];
  for (const spec of specs) {
    const [addr, proto = 'tcp'] = spec.split('/');
    const parts = addr.split(':');
    const [ip, host, container] = parts.length === 3 ? parts : ['0.0.0.0', ...parts];
    const [h0, h1 = h0] = host.split('-').map(Number);
    const c0 = Number(container.split('-')[0]);
    for (let i = 0; i <= h1 - h0; i++) {
      for (const IP of ip === '0.0.0.0' ? ['0.0.0.0', '::'] : [ip]) {
        out.push({ IP, PrivatePort: c0 + i, PublicPort: h0 + i, Type: proto });
      }
    }
  }
  return out;
}

const find = (id) => state.find((c) => c.id === id) || (() => { throw err(404, 'no such container'); })();
const jitter = (v, pct = 0.25) => Math.max(0, v * (1 + (Math.random() * 2 - 1) * pct));

export async function listContainers() {
  return state
    .map((c) => ({
      id: c.id, name: c.name, image: c.image, project: c.project, restart: c.restart, rebuildable: c.rebuildable,
      risk: ['high', 'medium'].includes(riskOf(evaluate(inspectOf(c), { self: c.self }))) ? riskOf(evaluate(inspectOf(c), { self: c.self })) : null,
      state: c.state, ports: summarizePorts(rawPorts(c.ports)),
      internal: summarizeInternal([...rawPorts(c.ports), ...c.expose.map((p) => ({ PrivatePort: Number(p), Type: 'tcp' }))]),
      hostNetwork: SEC[c.name]?.net === 'host', self: c.self,
      status: c.state === 'running' ? `Up ${3 + (c.name.length % 9)} days${c.health ? ` (${c.health})` : ''}` : `Exited ${ago(c.stoppedAt)}`,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function allStats() {
  const out = {};
  for (const c of state.filter((x) => x.state === 'running')) {
    c.rx += Math.round(jitter(40_000));
    c.tx += Math.round(jitter(20_000));
    out[c.id] = {
      cpu: jitter(c.cpu), memUsed: Math.round(jitter(c.mem, 0.04)), memLimit: 32 * GB,
      netRx: c.rx, netTx: c.tx,
    };
  }
  return out;
}

export async function system() {
  return {
    containers: state.length,
    running: state.filter((c) => c.state === 'running').length,
    cpus: 8, memTotal: 32 * GB, dockerVersion: '27.3.1',
    disk: { images: 18.4 * GB, volumes: 9.7 * GB, containers: 0.4 * GB, buildCache: junk.buildCache.size },
  };
}

// The demo shows the newest release from the CHANGELOG, so its System page and screenshots stay current.
function demoVersion() {
  try { return latestRelease(fs.readFileSync(new URL('../../CHANGELOG.md', import.meta.url), 'utf8')) || 'dev'; } catch { return 'dev'; }
}

export async function systemInfo() {
  const sys = await system();
  return buildSystemInfo({
    info: { ...DEMO_INFO, Containers: sys.containers, ContainersRunning: sys.running },
    disk: sys.disk,
    freeBytes: 61.3 * GB,
    env: { CAPTAIN_VERSION: demoUpdate.version || demoVersion(), TRIVY_VERSION: '0.77.0', COPA_VERSION: '0.16.0', ...process.env },
    overrides: { COMPOSE_ROOT: process.env.COMPOSE_ROOT ?? DEMO_ROOT, COMPOSE_EDIT: process.env.COMPOSE_EDIT === 'false' ? 'false' : 'true' },
    node: process.version,
  });
}

// Updating Captain itself: the demo always has the next patch release out and "installs" it in a
// few seconds, so the System page's update panel can be tried.
const demoUpdate = { version: null, settings: { auto: false, hour: 4 }, running: null, lastResult: null, checkedAt: Date.now() - 2 * 3_600_000 };
const DEMO_SELF = { ref: 'ghcr.io/aimansam/captain:latest', compose: { project: 'captain', dir: '/opt/captain', files: ['/opt/captain/docker-compose.yml'], service: 'captain' } };
const demoNotes = (version) => [{
  version, url: RELEASES_URL, at: Date.now() - 5 * 3_600_000,
  text: '- **An example release**: the demo always has a next version. In your own Captain this lists what every release you don’t have yet changes.\n'
    + '- **Fixed: containers with a long name** no longer push their buttons off the row.\n'
    + '- Scans start sooner after Captain restarts. More in the [docs](https://captain.aimansam.my/docs/).',
}];
const nextPatch = (v) => (/^\d+\.\d+\.\d+$/.test(v) ? v.replace(/\d+$/, (n) => String(Number(n) + 1)) : '0.1.0');
const DEMO_UPDATE_STEPS = [
  '[captain-update] pulling captain', ' captain Pulled', '[captain-update] recreating captain',
  ' Container captain  Recreated', ' Container captain  Started', '[captain-update] waiting for captain to be healthy',
];

function demoUpdateTick() {
  const r = demoUpdate.running;
  if (!r) return;
  const step = Math.floor((Date.now() - r.since) / 1500);
  if (step < DEMO_UPDATE_STEPS.length) return;
  demoUpdate.version = r.to;
  demoUpdate.lastResult = { status: 'updated', detail: '', log: [...DEMO_UPDATE_STEPS, '[captain-update] result=updated'].join('\n'), at: Date.now(), from: r.from, to: r.to, version: r.to, auto: false };
  composeLog.update(r.actionId, { status: 'done', endedAt: Date.now() });
  demoUpdate.running = null;
}

export async function updateStatus() {
  demoUpdateTick();
  const current = demoUpdate.version || demoVersion();
  const latest = demoUpdate.version || nextPatch(demoVersion());
  const plan = planUpdate({ current, latest, ref: DEMO_SELF.ref, compose: DEMO_SELF.compose, socket: '/var/run/docker.sock' });
  const r = demoUpdate.running;
  const d = new Date();
  return {
    current, latest, releaseUrl: RELEASES_URL, checkedAt: demoUpdate.checkedAt, checkError: null,
    checkEnabled: process.env.UPDATE_CHECK !== 'false',
    ...plan,
    notes: notesBetween(demoNotes(latest), current, plan.newVersion),
    ref: DEMO_SELF.ref,
    imageId: null,
    compose: { project: 'captain', dir: '/opt/captain', service: 'captain' },
    running: r ? { since: r.since, to: r.to, log: DEMO_UPDATE_STEPS.slice(0, Math.floor((Date.now() - r.since) / 1500) + 1).join('\n') } : null,
    lastResult: withNotes(demoUpdate.lastResult, demoNotes(latest)),
    settings: { ...demoUpdate.settings },
    serverTime: { hour: d.getHours(), minute: d.getMinutes(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone || null },
    readOnly: process.env.READ_ONLY === 'true',
  };
}

export async function updateCheck() {
  demoUpdate.checkedAt = Date.now();
  return updateStatus();
}

export async function updateStart() {
  const s = await updateStatus();
  if (s.running) throw err(409, 'An update is already running.');
  if (s.mode !== 'pull') throw err(409, s.reason || 'There is no update to install.');
  const to = s.newVersion || 'the newest build';
  const action = composeLog.add({ kind: 'self-update', target: 'captain', project: 'captain', key: 'self-update', detail: `Update: ${s.current} → ${to}` });
  demoUpdate.running = { since: Date.now(), from: s.current, to: s.newVersion || s.current, actionId: action.id };
  return { started: true, actionId: action.id, to };
}

export async function updateEditPreview() {
  throw err(409, 'This update needs no change to Captain’s compose setup.');
}

export async function updateEditApply() {
  throw err(409, 'This update needs no change to Captain’s compose setup.');
}

export async function updateSettings(body = {}) {
  const v = validSettings(body);
  if (v.error) throw err(400, v.error);
  Object.assign(demoUpdate.settings, v.settings);
  const { auto, hour } = demoUpdate.settings;
  composeLog.add({ kind: 'self-update-settings', target: 'captain', status: 'done', endedAt: Date.now(), detail: auto ? `Automatic updates on, daily at ${String(hour).padStart(2, '0')}:00 server time` : 'Automatic updates off' });
  return updateStatus();
}

export async function overview() {
  const [containers, stats, sys] = await Promise.all([listContainers(), allStats(), system()]);
  return { containers, stats, system: sys };
}

export async function health() {
  return { ok: true, demo: true };
}

export async function containerAction(id, action) {
  const c = find(id);
  if (!['start', 'stop', 'restart'].includes(action)) throw err(400, 'bad action');
  if (action !== 'start' && c.self) throw err(403, 'refusing to stop the captain itself');
  c.state = action === 'stop' ? 'exited' : 'running';
  c.stoppedAt = action === 'stop' ? Date.now() : null;
  logged(c.name, { start: 'started', stop: 'stopped', restart: 'restarted' }[action]);
}

const logged = (target, detail, more = {}) =>
  composeLog.add({ kind: 'container', target, detail, status: 'done', endedAt: Date.now(), ...more });

export async function projectAction(project, action) {
  if (!['up', 'down'].includes(action)) throw err(400, 'bad action');
  const members = state.filter((c) => c.project === project);
  if (!members.length) throw err(404, 'project not found');
  const targets = members.filter((c) => (action === 'down' ? isActive(c.state) && !c.self : !isActive(c.state)));
  targets.forEach((c) => {
    c.state = action === 'down' ? 'exited' : 'running';
    c.stoppedAt = action === 'down' ? Date.now() : null;
  });
  if (targets.length) {
    logged(project, `${targets.length} ${targets.length === 1 ? 'container' : 'containers'} ${action === 'down' ? 'stopped' : 'started'}`, { project });
  }
  return { changed: targets.length, failed: 0, skippedSelf: false };
}

export async function setAutoStart(id, enabled) {
  const c = find(id);
  c.restart = enabled ? 'unless-stopped' : 'no';
  logged(c.name, enabled ? 'starts on boot' : 'doesn’t start on boot');
}

export async function logs(id, tail = 200) {
  const c = find(id);
  const lines = [];
  for (let i = tail > 60 ? 60 : tail; i > 0; i--) {
    const t = new Date(Date.now() - i * 4000).toISOString();
    const msg = [
      `GET /health 200 ${2 + (i % 5)}ms`,
      `processed job #${48210 + i} in ${120 + (i * 7) % 90}ms`,
      `connection pool: ${3 + (i % 4)}/20 in use`,
      i % 17 === 0 ? 'WARN slow query detected (812ms)' : `cache hit ratio 0.${90 + (i % 9)}`,
    ][i % 4];
    lines.push(`${t} [${c.name}] ${msg}`);
  }
  return `${lines.join('\n')}\n`;
}

function demoHeld() {
  const c = junk.heldImage && state.find((x) => x.name === junk.heldImage.by);
  return c ? [{ id: junk.heldImage.id, size: junk.heldImage.size, containers: [{ id: c.id, name: c.name, running: isActive(c.state) }] }] : [];
}

export async function cleanupPreview() {
  const stopped = state.filter((c) => !isActive(c.state) && !c.self);
  return {
    staleDays: STALE_DAYS,
    dataWarnBytes: DATA_WARN_BYTES,
    containers: stopped.map((c) => {
      const ageDays = (Date.now() - c.stoppedAt) / 86_400_000;
      return {
        id: c.id, name: c.name, image: c.image, project: c.project,
        finishedAt: new Date(c.stoppedAt).toISOString(), ageDays, size: c.size, volumes: c.vols || 0,
        ...judgeContainer({ ageDays, project: c.project, size: c.size }),
      };
    }).sort((a, b) => b.ageDays - a.ageDays),
    images: { ...junk.images, inUse: demoHeld() },
    unusedImages: [...junk.unusedImages].sort(bySizeDesc),
    networks: junk.networks,
    volumes: [...junk.volumes].sort(bySizeDesc),
    buildCache: junk.buildCache,
  };
}

const list = (v) => (Array.isArray(v) ? v : []);

export async function cleanupRun(body = {}) {
  const removed = { containers: 0, images: 0, unusedImages: 0, networks: 0, volumes: 0, buildCache: false };
  const freed = { containers: 0, images: 0, volumes: 0, buildCache: 0 };
  const failed = [];

  for (const id of list(body.containers)) {
    const c = state.find((x) => x.id === id);
    if (!c) continue;
    if (isActive(c.state) || c.self) { failed.push(`container ${c.name}: container is running`); continue; }
    state = state.filter((x) => x.id !== id);
    removed.containers += 1;
    freed.containers += c.size;
  }
  for (const id of list(body.unusedImages)) {
    const im = junk.unusedImages.find((x) => x.id === id);
    if (!im) continue;
    junk.unusedImages = junk.unusedImages.filter((x) => x.id !== id);
    removed.unusedImages += 1;
    freed.images += im.size;
  }
  if (junk.heldImage && !demoHeld().length) {
    junk.images = { count: junk.images.count + 1, size: junk.images.size + junk.heldImage.size };
    junk.heldImage = null;
  }
  if (body.images === true && junk.images.count) {
    removed.images = junk.images.count;
    freed.images += junk.images.size;
    junk.images = { count: 0, size: 0 };
  }
  if (body.buildCache === true && junk.buildCache.count) {
    removed.buildCache = true;
    freed.buildCache += junk.buildCache.size;
    junk.buildCache = { count: 0, size: 0 };
  }
  for (const n of list(body.networks)) {
    if (junk.networks.includes(n)) { junk.networks = junk.networks.filter((x) => x !== n); removed.networks += 1; }
  }
  for (const v of list(body.volumes)) {
    const vol = junk.volumes.find((x) => x.name === v);
    if (vol) { junk.volumes = junk.volumes.filter((x) => x.name !== v); removed.volumes += 1; freed.volumes += vol.size; }
  }
  const reclaimed = freed.containers + freed.images + freed.volumes + freed.buildCache;
  return { removed, freed, reclaimed, failed };
}

const demoJobs = new Map();
const rebuildScript = (project, pull) => [
  ...(pull ? [`$ docker compose -p ${project} pull --ignore-buildable --ignore-pull-failures`, ' ✔ Image redis:7-alpine  Pulled', ' ✔ Image postgres:16     Pulled'] : []),
  `$ docker compose -p ${project} up -d --build`,
  '#1 [api internal] load build definition from Dockerfile',
  '#2 [api internal] load metadata for docker.io/library/node:22-alpine',
  '#3 [api 1/5] FROM docker.io/library/node:22-alpine',
  '#4 [api 3/5] RUN npm ci --omit=dev',
  '#5 [api 5/5] COPY . .',
  '#6 [api] exporting to image',
  ' Container shop-api  Recreate',
  ' Container shop-api  Recreated',
  ' Container shop-api  Started',
];

export async function startRebuild(project, { pull = false } = {}) {
  let members = state.filter((c) => c.project === project);
  if (!members.length) {
    // A new project in the stacks folder: its first start makes its containers.
    const spec = composeStacks.rootSpec(project);
    if (!spec) throw err(404, 'project not found');
    const services = demoServices(composeIo.read(spec.files[0]));
    const id = `demo-${demoJobs.size + 1}`;
    const lines = [`$ docker compose -p ${project} up -d --build`, ...services.flatMap((v) => [
      ` Image ${v.image}  Pulled`, ` Container ${project}-${v.name}  Created`, ` Container ${project}-${v.name}  Started`,
    ])];
    members = services.map((v) => mk(`${project}-${v.name}`, v.image, project, { rebuildable: true, cpu: 0.3, mem: 40 * MB }));
    state.push(...members);
    demoJobs.set(id, { id, project, startedAt: Date.now(), lines });
    return { jobId: id };
  }
  // Adopted into the stacks folder: its containers can be recreated from there now.
  if (!members.some((c) => c.rebuildable) && composeStacks.rootSpec(project)) for (const c of members) c.rebuildable = true;
  if (!members.some((c) => c.rebuildable)) throw err(409, 'Compose files are not reachable from Captain.');
  if ([...demoJobs.values()].some((j) => j.project === project && Date.now() - j.startedAt < j.lines.length * 450)) {
    throw err(409, `a rebuild of "${project}" is already running`);
  }
  const id = `demo-${demoJobs.size + 1}`;
  const lines = rebuildScript(project, pull);
  demoJobs.set(id, { id, project, startedAt: Date.now(), lines });
  if (pull) {
    for (const c of members) if (UPDATES[c.image]?.newerBuild) applied.set(c.image, Date.now() + lines.length * 450);
  }
  return { jobId: id };
}

export async function getJob(id) {
  const j = demoJobs.get(id);
  if (!j) throw err(404, 'no such job');
  const shown = Math.min(j.lines.length, Math.floor((Date.now() - j.startedAt) / 450) + 1);
  const done = shown >= j.lines.length;
  return {
    id, project: j.project, status: done ? 'done' : 'running', exitCode: done ? 0 : null,
    output: `${j.lines.slice(0, shown).join('\n')}\n`, step: 1, steps: 1, startedAt: j.startedAt,
  };
}

// ---- security (fake data, real check logic) ------------------------------

const SEC = {
  'shop-postgres': { user: 'postgres', memory: 1 * GB, hc: true },
  'shop-redis': { user: 'redis', memory: 256 * MB, hc: true },
  'shop-api': { memory: 512 * MB, hc: true },
  'shop-web': { memory: 512 * MB, hc: true },
  jellyfin: { memory: 2 * GB, hc: true },
  qbittorrent: { user: '1000', memory: 1 * GB, hc: true },
  sonarr: { user: '1000', memory: 512 * MB },
  radarr: { user: '1000', memory: 512 * MB },
  grafana: { user: '472', memory: 512 * MB, hc: true },
  prometheus: { user: 'nobody', memory: 1 * GB, hc: true },
  'node-exporter': { user: 'nobody', pid: 'host', labels: { 'captain.security.ignore': 'host-pid' }, hc: true },
  'nginx-proxy': { memory: 256 * MB, hc: true },
  pihole: { net: 'host', caps: ['NET_ADMIN'], hc: true },
};

// wiki was started from a folder in someone's home, which isn't mounted in Captain: its files are
// still on the host. monitoring's folder in the stacks folder was deleted.
const ELSEWHERE = { wiki: '/home/demo/wiki' };
const stackDir = (project) => ELSEWHERE[project] || `/srv/stacks/${project}`;

function inspectOf(c) {
  const o = SEC[c.name] || {};
  const bindings = {};
  const exposed = {};
  for (const p of rawPorts(c.ports)) {
    (bindings[`${p.PrivatePort}/${p.Type}`] ||= []).push({ HostIp: p.IP, HostPort: String(p.PublicPort) });
    exposed[`${p.PrivatePort}/${p.Type}`] = {};
  }
  for (const e of c.expose) exposed[e.includes('/') ? e : `${e}/tcp`] = {};
  const compose = c.project ? {
    'com.docker.compose.project': c.project,
    'com.docker.compose.service': c.name.replace(`${c.project}-`, ''),
    'com.docker.compose.project.working_dir': stackDir(c.project),
    'com.docker.compose.project.config_files': `${stackDir(c.project)}/docker-compose.yml`,
  } : {};
  return {
    Id: c.id,
    Name: `/${c.name}`,
    Config: {
      User: o.user ?? '', Image: c.image, Labels: { ...compose, ...(o.labels || {}) },
      Env: c.image.startsWith('linuxserver/') ? ['PUID=1000', 'PGID=1000'] : [],
      ExposedPorts: exposed,
      Healthcheck: o.hc ? { Test: ['CMD', 'true'] } : undefined,
    },
    HostConfig: {
      Privileged: false, NetworkMode: o.net || 'bridge', PidMode: o.pid || '', CapAdd: o.caps || [],
      Memory: o.memory || 0, SecurityOpt: [], PortBindings: bindings,
    },
    Mounts: c.self ? [{ Type: 'bind', Source: '/var/run/docker.sock', Destination: '/var/run/docker.sock', RW: true }] : [],
  };
}

const demoReport = () => buildReport(state.map((c) => ({
  id: c.id, name: c.name, project: c.project, running: isActive(c.state), findings: evaluate(inspectOf(c), { self: c.self }),
})));

// `docker info` for the demo host: the Docker daemon line, the score and the System page.
const DEMO_INFO = {
  SecurityOptions: ['name=seccomp,profile=builtin', 'name=cgroupns'],
  ServerVersion: '27.3.1', Driver: 'overlay2', CgroupVersion: '2',
  OperatingSystem: 'Debian GNU/Linux 12 (bookworm)', KernelVersion: '6.8.12-4-pve', Architecture: 'x86_64',
  NCPU: 8, MemTotal: 32 * GB, DockerRootDir: '/var/lib/docker', Images: 23, Containers: 14, ContainersRunning: 12,
};

// The demo's last review was 5 days ago: since then a database port was opened and two web
// ports were moved to localhost.
let reviewBaseline = null;
const baseline = (open) => {
  reviewBaseline ||= {
    at: Date.now() - 5 * 86_400_000,
    open: [...open.filter((k) => k !== 'shop-postgres|db-port-exposed|5432'), 'grafana|port-all-interfaces|3000', 'sonarr|port-all-interfaces|8989'],
  };
  return reviewBaseline;
};

export async function securityChecks() {
  const report = demoReport();
  const open = openFindings(report);
  const b = baseline(open);
  return {
    ...report,
    daemon: daemonReport(DEMO_INFO),
    changes: { since: b.at, ...diffFindings(b.open, open) },
  };
}

export async function securityReview() {
  reviewBaseline = { at: Date.now(), open: openFindings(demoReport()) };
  return { since: reviewBaseline.at };
}

export async function securityFix(id, check) {
  if (!CHECKS[check]) throw err(400, 'unknown check');
  const c = find(id);
  return configFix(check, inspectOf(c), {
    memUsage: c.state === 'running' ? c.mem : 0,
    imageVersion: c.image === 'nginx:latest' ? '1.29.4' : null,
    imageDigest: `${c.image.split(':')[0]}@${fakeId(`${c.image}-digest`)}`,
  });
}

const imageId = (image) => `sha256:${crypto.createHash('sha256').update(image).digest('hex')}`;

// counts per image: [critical, high, medium, low]; undefined = not scanned yet
const FAKE_COUNTS = {
  'jellyfin/jellyfin:10.9': [0, 2, 9, 14], 'linuxserver/sonarr:4': [1, 4, 11, 20],
  'linuxserver/radarr:5': [1, 4, 11, 20], 'linuxserver/qbittorrent:4.6': [0, 3, 8, 12],
  'acme/shop-api:2.4.1': [2, 7, 15, 31], 'postgres:16': [0, 1, 6, 18], 'redis:7-alpine': [0, 0, 2, 5],
  'grafana/grafana:11': [0, 2, 5, 9], 'prom/prometheus:v2.54': [0, 1, 3, 4], 'prom/node-exporter:v1.8': [0, 0, 1, 2],
  'nginx:1.27-alpine': [0, 1, 4, 6], 'pihole/pihole:2024.07': [0, 2, 7, 13], 'node:18': [3, 12, 28, 40],
  'ghcr.io/aimansam/captain:latest': [0, 0, 2, 3],
};
const OS = {
  'pihole/pihole:2024.07': { family: 'debian', name: '11.9', eosl: true },
  'node:18': { family: 'debian', name: '12.7', eosl: false },
  'postgres:16': { family: 'debian', name: '12.8', eosl: false },
  'jellyfin/jellyfin:10.9': { family: 'debian', name: '12.8', eosl: false },
  'acme/shop-api:2.4.1': { family: 'debian', name: '12.6', eosl: false },
};
const osOf = (image) => OS[image] || { family: 'alpine', name: '3.20.3', eosl: false };
// Not scanned for more than a week, for the note on the Overview.
const OLD_SCANS = new Set(['prom/prometheus:v2.54', 'prom/node-exporter:v1.8']);
const PKGS = ['openssl', 'libssl3', 'zlib', 'busybox', 'glibc', 'curl', 'libxml2', 'nghttp2', 'sqlite-libs', 'expat', 'libcrypto3', 'musl'];
const SEV = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
// App libraries in images that ship a compiled or packaged app; the rest of their findings are OS packages.
const APP_PKGS = {
  'grafana/grafana:11': [['stdlib', 'gobinary', 'usr/share/grafana/bin/grafana'], ['golang.org/x/net', 'gobinary', 'usr/share/grafana/bin/grafana']],
  'prom/prometheus:v2.54': [['stdlib', 'gobinary', 'bin/prometheus']],
  'prom/node-exporter:v1.8': [['stdlib', 'gobinary', 'bin/node_exporter']],
  'node:18': [['cross-spawn', 'node-pkg', 'usr/local/lib/node_modules/npm/node_modules/cross-spawn/package.json'], ['ip', 'node-pkg', 'usr/local/lib/node_modules/npm/node_modules/ip/package.json']],
  'acme/shop-api:2.4.1': [['express', 'node-pkg', 'app/node_modules/express/package.json'], ['jsonwebtoken', 'node-pkg', 'app/node_modules/jsonwebtoken/package.json']],
  'jellyfin/jellyfin:10.9': [['System.Text.Json', 'dotnet-core', 'jellyfin/jellyfin.deps.json']],
  'pihole/pihole:2024.07': [['stdlib', 'gobinary', 'usr/bin/pihole-FTL']],
};

function fakeVulns(image, counts) {
  const seed = crypto.createHash('sha256').update(image).digest();
  let n = 0;
  const out = [];
  counts.forEach((count, si) => {
    for (let i = 0; i < Math.min(count, 40); i++, n++) {
      const b = seed[n % seed.length];
      const app = APP_PKGS[image] && n % 3 === 1 ? APP_PKGS[image][n % APP_PKGS[image].length] : null;
      const pkg = app ? app[0] : PKGS[(b + i) % PKGS.length];
      const fixed = (b + i) % 3 === 0 ? '' : `1.${b % 9}.${(i % 7) + 1}`;
      out.push({
        id: `CVE-2024-${String(10000 + ((b * 131 + n * 977) % 40000))}`,
        pkg, installed: `1.${b % 9}.0`, fixed, severity: SEV[si],
        title: `Demo finding in ${pkg} (illustrative data)`,
        kind: app ? 'app' : 'os', type: app ? app[1] : osOf(image)?.family || 'debian',
        ...(app ? { target: app[2] } : {}),
      });
    }
  });
  return out;
}

// Update checks: what a registry would say about each image.
const UPDATES = {
  'nginx:1.27-alpine': { newerBuild: true, candidates: { minor: '1.29-alpine' } },
  'postgres:16': { candidates: { major: '18' } },
  'linuxserver/sonarr:4': { newerBuild: true },
  'linuxserver/radarr:5': { newerBuild: true },
  'jellyfin/jellyfin:10.9': { candidates: { minor: '10.11' } },
  'node:18': { candidates: { major: '24' } },
  'redis:7-alpine': { newerBuild: true, candidates: { major: '8-alpine' } },
  'grafana/grafana:11': { newerBuild: true, candidates: { major: '12' } },
  'pihole/pihole:2024.07': { candidates: { major: '2025.11' } },
  'acme/shop-api:2.4.1': { inRegistry: false },
  'acme/shop-web:2.4.1': { inRegistry: false },
};
let updatesCheckedAt = Date.now() - 2 * 3_600_000;
let updatesStartedAt = 0;
const applied = new Map(); // image -> when a pull + rebuild of its project finishes
const isApplied = (image) => applied.has(image) && Date.now() >= applied.get(image);

const scans = new Map(); // imageId -> { startedAt }
const refScans = new Map(); // `${image}|${tag}` -> startedAt

// What the newer build or version of an image would fix: a share of the fixable findings, more
// for bigger jumps; a major version also brings a couple of its own.
function candidateKeys(image, tag) {
  const vulns = fakeVulns(image, FAKE_COUNTS[image] || [0, 0, 0, 0]);
  const u = UPDATES[image] || {};
  const level = tag === image.split(':')[1] ? 0 : Object.entries(u.candidates || {}).find(([, t]) => t === tag)?.[0];
  const share = { 0: 6, patch: 7, minor: 8, major: 9 }[level] ?? 6;
  const after = vulns.filter((v, i) => !(v.fixed && i % 10 < share)).map(vulnKey);
  if (level === 'major') after.push(`CVE-2026-31337|${PKGS[1]}|M`, `CVE-2026-28810|${PKGS[6]}|L`);
  return { before: vulns.map(vulnKey), after };
}

// The image's findings now: after an applied update, only what the newer build still has.
function currentVulns(image) {
  const vulns = fakeVulns(image, FAKE_COUNTS[image] || [0, 0, 0, 0]);
  if (!isApplied(image)) return vulns;
  const keep = new Set(candidateKeys(image, image.split(':')[1]).after);
  return vulns.filter((v) => keep.has(vulnKey(v)));
}

function scanState(image) {
  const id = imageId(image);
  let counts = FAKE_COUNTS[image];
  if (counts && isApplied(image)) {
    const v = currentVulns(image);
    counts = SEV.map((sv) => v.filter((x) => x.severity === sv).length);
  }
  const run = scans.get(id);
  const sum = (c) => ({ critical: c[0], high: c[1], medium: c[2], low: c[3], unknown: 0 });
  const vulns = counts ? currentVulns(image) : [];
  const fixableCounts = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 };
  const byKind = { os: { total: 0, fixable: 0 }, app: { total: 0, fixable: 0 } };
  for (const v of vulns) {
    byKind[v.kind].total += 1;
    if (v.fixed) { fixableCounts[v.severity.toLowerCase()] += 1; byKind[v.kind].fixable += 1; }
  }
  const done = {
    status: 'done', phase: null, scannedAt: Date.now() - (OLD_SCANS.has(image) ? 9 * 86_400_000 : 3 * 3_600_000), counts: counts && sum(counts),
    total: counts?.reduce((a, b) => a + b, 0), fixable: counts && vulns.filter((v) => v.fixed).length,
    fixableCounts, byKind, os: osOf(image), changes: demoChanges(image),
  };
  if (isApplied(image) && !run) return { ...done, scannedAt: applied.get(image) + 3000 };
  if (run) {
    const t = Date.now() - run.startedAt;
    if (t < 1300) return { status: 'scanning', phase: 'updating-db' };
    if (t < 2800) return { status: 'scanning', phase: 'scanning' };
    return { ...done, scannedAt: run.startedAt + 2800, changes: demoChanges(image, run.startedAt) };
  }
  return counts && image !== 'acme/shop-web:2.4.1' && image !== 'nginx:latest' ? done : { status: 'never' };
}

// Changes since the previous scan. A few images start with a history; an applied update shows
// what it fixed; a plain rescan finds nothing new.
function demoChanges(image, rescannedAt = null) {
  const keys = fakeVulns(image, FAKE_COUNTS[image] || [0, 0, 0, 0]).map(vulnKey);
  if (isApplied(image) && !rescannedAt) {
    const { before, after } = candidateKeys(image, image.split(':')[1]);
    return { since: Date.now() - 3 * 3_600_000, sameImage: false, ...diffScans(before, after) };
  }
  if (rescannedAt) {
    const now = currentVulns(image).map(vulnKey);
    return { since: Date.now() - 3 * 3_600_000, sameImage: true, ...diffScans(now, now) };
  }
  const old = {
    'linuxserver/qbittorrent:4.6': ['CVE-2024-3596|openssl|H', 'CVE-2024-6119|libssl3|M', 'CVE-2024-5535|openssl|L'],
    'jellyfin/jellyfin:10.9': ['CVE-2024-45490|expat|C', 'CVE-2024-45491|expat|H'],
  }[image];
  if (!old) return null;
  return { since: Date.now() - 6 * 86_400_000, sameImage: false, ...diffScans([...old, ...keys.slice(2)], keys) };
}

function updateState(image) {
  const u = UPDATES[image] || {};
  if (Date.now() - updatesStartedAt < 1800) return { status: 'checking', tag: image.split(':')[1] };
  return {
    status: 'done', error: null, checkedAt: updatesCheckedAt, tag: image.split(':')[1],
    inRegistry: u.inRegistry ?? true, newerBuild: Boolean(u.newerBuild) && !isApplied(image),
    candidates: u.candidates || {},
  };
}

function demoTargets() {
  const map = new Map();
  for (const c of state) {
    if (!map.has(c.image)) map.set(c.image, { imageId: imageId(c.image), image: c.image, tags: [c.image], size: 120 * MB + (c.image.length * 7 * MB), containers: [], users: [] });
    map.get(c.image).containers.push(c.name);
    map.get(c.image).users.push(c);
  }
  return [...map.values()];
}

export async function securityStatus() {
  const scanning = [...scans.values()].some((s) => Date.now() - s.startedAt < 2800)
    || [...refScans.values()].some((t) => Date.now() - t < 2800);
  return {
    available: true, version: '0.77.0', dbUpdatedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    queued: 0, scanning, checkingUpdates: Date.now() - updatesStartedAt < 1800,
  };
}

export function securityProgress() {
  const images = {};
  for (const t of demoTargets()) {
    const e = patcher.get(t.imageId) || appPatcher.get(t.imageId);
    images[t.imageId] = {
      ...scanState(t.image), update: updateState(t.image),
      ...(e ? { patch: demoPatchResult(e) } : {}),
    };
  }
  return { images };
}

function demoPatchSummary(imageId, image) {
  const e = patcher.get(imageId) || appPatcher.get(imageId);
  const scan = scanState(image);
  const detail = scan.status === 'done' ? { vulns: currentVulns(image) } : null;
  return {
    available: true, reason: null,
    plan: patchPlan({ ref: image, scan }),
    appPlan: appPatchOffer(image, detail),
    result: e ? demoPatchResult(e) : null,
  };
}

export async function securityImages() {
  const byName = new Map((await listContainers()).map((c) => [c.name, c]));
  return demoTargets()
    .map(({ image, users, ...t }) => {
      const update = updateState(image);
      const i = {
        ...t, ref: image, ...scanState(image), update, pendingRecreate: [], backup: false,
        patchState: patchState(appliedFor(t.imageId, image), update, { maxAgeDays: 30 }),
        patch: demoPatchSummary(t.imageId, image), exposure: imageExposure(t.containers, byName),
      };
      return { ...i, priority: priorityOf(i) };
    })
    .sort((a, b) => b.containers.length - a.containers.length || a.tags[0].localeCompare(b.tags[0]));
}

// A month of history that climbs to today's score, so the trend line has something to show.
const scoreHistory = createScoreHistory({ dataDir: null });
let historySeeded = false;

export async function securityScore() {
  const [checks, images, containers] = await Promise.all([securityChecks(), securityImages(), listContainers()]);
  const s = computeScore({ checks: checks.checks, daemon: checks.daemon, images, containers });
  if (!historySeeded) {
    historySeeded = true;
    const day = (k) => new Date(Date.now() - k * 86_400_000).toISOString().slice(0, 10);
    scoreHistory.seed(Array.from({ length: 30 }, (_, k) => ({
      date: day(30 - k), score: Math.max(0, s.score - 9 + Math.round((k * 7) / 29) - (k % 5 === 2 ? 2 : 0)),
    })));
  }
  const history = scoreHistory.record(s.score);
  return { ...s, rescanHours: scanHoursOf(), history: history.slice(-60), change: changeOver(history), rescoredOn: rescoredOn(history.slice(-60)) };
}

export async function securityImage(id) {
  const t = demoTargets().find((x) => x.imageId === id);
  if (!t) throw err(404, 'image is not used by any container');
  const s = scanState(t.image);
  const scanned = s.status === 'done';
  const vulns = scanned ? currentVulns(t.image) : [];
  const ap = appliedFor(id, t.image);
  let update = updateState(t.image);
  if (update.status === 'done' && update.inRegistry) {
    const name = t.image.split(':')[0];
    const tags = [...new Set([...(update.newerBuild ? [update.tag] : []), ...Object.values(update.candidates)])];
    update = {
      ...update, ref: t.image, name, pulledNotRunning: false,
      compares: tags.map((tag) => {
        const started = refScans.get(`${t.image}|${tag}`);
        if (!started) return { tag, status: 'never' };
        if (Date.now() - started < 2800) return { tag, status: 'scanning', phase: 'scanning' };
        const { before, after } = candidateKeys(t.image, tag);
        const counts = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 };
        for (const k of after) counts[{ C: 'critical', H: 'high', M: 'medium', L: 'low' }[k.slice(-1)] || 'unknown'] += 1;
        const done = { tag, status: 'done', scannedAt: started + 2800, counts, total: after.length };
        return scanned ? { ...done, ...diffScans(before, after) } : done;
      }),
    };
  }
  const projects = new Map();
  const standalone = [];
  for (const c of t.users) {
    if (!c.project) { standalone.push(c.name); continue; }
    const p = projects.get(c.project) || {
      project: c.project, services: [], containers: [], self: false, rebuildable: c.rebuildable,
      dir: stackDir(c.project), files: [`${stackDir(c.project)}/docker-compose.yml`],
    };
    p.services.push(c.name.replace(`${c.project}-`, ''));
    p.containers.push(c.name);
    projects.set(c.project, p);
  }
  return {
    imageId: id, ...s, scanned, vulns, packages: packageFixes(vulns), update,
    patch: demoPatchInfo(id, t.image, scanned ? s : null, vulns),
    applied: ap ? { source: ap.source, patchedId: ap.patchedId, tags: Object.keys(ap.tags), at: ap.at, original: ap.original } : null,
    patchedReady: null,
    apply: { projects: [...projects.values()], standalone, backups: [] },
  };
}

export async function securityScan({ imageId: id, all = false } = {}) {
  const targets = demoTargets();
  const chosen = all
    ? targets.filter((t) => scanDue(scanState(t.image), 24 * 3_600_000))
    : targets.filter((t) => t.imageId === id);
  if (!all && !chosen.length) throw err(404, 'image is not used by any container');
  for (const t of chosen) {
    FAKE_COUNTS[t.image] ||= [0, 1, 3, 5];
    scans.set(t.imageId, { startedAt: Date.now() });
  }
  return { queued: chosen.length };
}

export async function securityUpdates({ imageId: id, all = false } = {}) {
  if (!all && !/^sha256:[0-9a-f]{64}$/.test(id || '')) throw err(400, 'bad image id');
  const targets = demoTargets();
  const chosen = all ? targets : targets.filter((t) => t.imageId === id);
  if (!chosen.length) throw err(404, 'image is not used by any container');
  updatesStartedAt = Date.now();
  updatesCheckedAt = Date.now() + 1800;
  return { queued: chosen.length };
}

// Patching with copa: a job that prints what copa would, then a patched copy without the
// fixable system-package findings (and app-library upgrades stacked on top when available).
const patcher = createPatcher({
  start: async (plan) => {
    const id = `demo-${demoJobs.size + 1}`;
    const lines = [
      `$ copa ${copaArgs(plan).join(' ')}`,
      `#1 resolve image config for docker-image://docker.io/library/${plan.input}`,
      '#2 [internal] load metadata',
      '#3 Updating package database',
      '#4 Upgrading packages',
      '#5 Validating package updates',
      '#6 exporting to docker image format',
      '#6 sending tarball',
      `level=info msg="Patched image (linux/amd64): ${plan.output}"`,
    ];
    demoJobs.set(id, { id, project: `patch ${plan.output}`, startedAt: Date.now(), lines });
    return id;
  },
  jobStatus: getJob,
  resolve: async (ref) => imageId(ref),
  scan: () => {},
  onDone: async (id, entry) => {
    const t = demoTargets().find((x) => x.imageId === id);
    if (t && appPatchPackages({ vulns: currentVulns(t.image) }).length) {
      entry.appPatch = { status: 'done', output: entry.plan.output, applyJobId: null };
    }
    if (!entry.apply) return;
    const r = await securityApplyPatch({ imageId: id, source: entry.appPatch?.status === 'done' ? 'app' : 'os' });
    entry.applyJobId = r.jobId || null;
  },
  pollMs: 500,
});

function demoAppPlan(image, vulns) {
  const offer = appPatchOffer(image, { vulns });
  if (!offer) return null;
  return { output: offer.output, baseId: imageId(image), commands: appPatchPackages({ vulns }).map((p) => p.upgrade.command) };
}

const appPatcher = createPatcher({
  start: async (plan) => {
    const id = `demo-app-${demoJobs.size + 1}`;
    const lines = [
      `$ docker build --pull=false -t ${plan.output} -`,
      `# upgrading ${plan.commands?.length || 0} app ${plan.commands?.length === 1 ? 'library' : 'libraries'}`,
      `# exporting ${plan.output}`,
    ];
    demoJobs.set(id, { id, project: `app patch ${plan.output}`, startedAt: Date.now(), lines });
    return id;
  },
  jobStatus: getJob,
  resolve: async (ref) => imageId(ref),
  scan: () => {},
  onDone: async (id, entry) => {
    if (!entry.apply) return;
    const r = await securityApplyPatch({ imageId: id, source: 'app' });
    entry.applyJobId = r.jobId || null;
  },
  pollMs: 500,
  file: 'app-patches.json',
});

function demoPatchResult(e) {
  return {
    status: e.status, output: e.plan.output, jobId: e.jobId, error: e.error, startedAt: e.startedAt,
    autoApply: Boolean(e.apply), applyDone: Boolean(e.applyDone), applyError: e.applyError || null, applyJobId: e.applyJobId || null,
    applyManual: e.applyManual || [], applyStandalone: e.applyStandalone || [], applyBlocked: e.applyBlocked || [],
    appPatch: e.appPatch ? { status: e.appPatch.status, output: e.appPatch.output || null, applyJobId: e.appPatch.applyJobId || null } : null,
    appPatchError: e.appPatchError || null,
  };
}

function demoPatchInfo(id, image, scan, vulns) {
  const e = patcher.get(id) || appPatcher.get(id);
  const appPlan = appPatchOffer(image, { vulns });
  let result = null;
  if (e) {
    const done = e.status === 'done';
    const fromOs = Boolean(patcher.get(id));
    const osDone = done && fromOs;
    const appDone = done && (e.appPatch?.status === 'done' || (!fromOs && appPatcher.get(id)?.status === 'done'));
    const after = vulns.filter((v) => !(v.fixed && ((v.kind === 'os' && osDone) || (v.kind === 'app' && appDone))));
    const counts = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 };
    for (const v of after) counts[v.severity.toLowerCase()] += 1;
    result = {
      ...demoPatchResult(e),
      scan: done && { status: 'done', counts, total: after.length, error: null },
      ...(done ? diffScans(vulns.map(vulnKey), after.map(vulnKey)) : {}),
    };
  }
  return { available: true, reason: null, plan: patchPlan({ ref: image, scan }), appPlan, result };
}

export async function securityActions() {
  const now = Date.now();
  return {
    items: [
      ...composeLog.list({ limit: 20 }).map((a) => ({ ...a, jobAvailable: false })),
      { id: 'demo-1', kind: 'patch', target: 'redis:7-alpine-patched', project: null, status: 'done', jobId: null, detail: null, error: null, by: 'sam', at: now - 3_600_000, endedAt: now - 3_540_000, jobAvailable: false },
      { id: 'demo-2', kind: 'update', target: 'monitoring', project: 'monitoring', status: 'done', jobId: null, detail: null, error: null, by: 'admin', at: now - 86_400_000, endedAt: now - 86_390_000, jobAvailable: false },
      { id: 'demo-3', kind: 'cleanup', target: 'host', project: null, status: 'done', jobId: null, detail: 'reclaimed 1.2 GB; containers 2, images 1, volumes 1', error: null, by: 'admin', at: now - 172_800_000, endedAt: now - 172_800_000, jobAvailable: false },
    ],
    deploys: [],
    retention: { max: 200, maxAgeDays: 90 },
  };
}

export async function rollbackProject() {
  throw err(409, 'No previous deploy is recorded for this project.');
}

export async function promoteProject(project, { to } = {}) {
  if (!project || !to) throw err(400, 'bad project name');
  return { jobId: null, from: project, to, sourceDigests: [] };
}

export async function securityWebhook({ action = 'check', project = null } = {}) {
  if (!['check', 'update'].includes(action)) throw err(400, 'unknown webhook action');
  return { ok: true, action, project };
}

export async function securityBackup() {
  return {
    format: 'captain-backup', version: 1, createdAt: new Date().toISOString(),
    files: { 'action-history.json': (await securityActions()).items.map(({ jobAvailable: _j, ...a }) => a) },
  };
}

export async function securityRestore(backup) {
  if (!backup || backup.format !== 'captain-backup') throw err(400, 'not a Captain backup');
  if (backup.version !== 1) throw err(400, 'unsupported backup version');
  const restored = Object.keys(backup.files || {}).filter((f) => BACKUP_FILES.includes(f));
  if (!restored.length) throw err(400, 'backup has no recognised state files');
  // The demo keeps nothing, so a restore changes nothing; it answers like the real one.
  return { restored, restartRequired: true };
}

export async function securityAudit() {
  const a = await securityActions();
  return { generatedAt: Date.now(), retention: a.retention, actions: a.items };
}

export async function securityAuditCsv() {
  const a = await securityActions();
  const rows = [['time', 'kind', 'target', 'project', 'status', 'jobId', 'endedAt', 'detail', 'error', 'by']];
  for (const x of a.items) {
    rows.push([new Date(x.at).toISOString(), x.kind, x.target, x.project || '', x.status, x.jobId || '', '', x.detail || '', x.error || '', x.by || '']);
  }
  return `${rows.map((r) => r.join(',')).join('\r\n')}\r\n`;
}

export async function securityReport() {
  return {
    generatedAt: Date.now(),
    policies: { requireHealthCheck: true, rolloutOneByOne: false, minFreeDiskMb: 2048, patchMaxAgeDays: 30 },
    deploys: [],
    actions: { total: 0, byKind: {}, byStatus: {} },
  };
}

const demoApplied = new Map();
// Two patches applied before the demo started: a recent one, and one past PATCH_MAX_AGE_DAYS with
// a newer upstream build, so the Patch page has copies in use and something needing attention.
const SEEDED_PATCHES = { 'prom/prometheus:v2.54': 9, 'linuxserver/radarr:5': 41 };
const seededOut = new Set();
function appliedFor(id, image) {
  if (!demoApplied.has(id) && SEEDED_PATCHES[image] && !seededOut.has(id)) {
    demoApplied.set(id, {
      source: 'os', patchedId: imageId(`${image}-patched`), tags: { [image]: id },
      at: Date.now() - SEEDED_PATCHES[image] * 86_400_000, original: null,
    });
  }
  return demoApplied.get(id) || null;
}

export async function securityApplyPatch({ imageId: id, source = 'os' } = {}) {
  const t = demoTargets().find((x) => x.imageId === id);
  if (!t) throw err(404, 'image is not used by any container');
  const s = scanState(t.image);
  const before = demoApplied.get(id) || null;
  const original = before?.original
    || (s.status === 'done' ? { imageId: id, total: s.total ?? 0, fixable: s.fixable ?? 0, counts: s.counts, scannedAt: s.scannedAt || null } : null);
  demoApplied.set(id, {
    source, patchedId: imageId(`${t.image}-patched`), tags: before?.tags || { [t.image]: id }, at: Date.now(), original,
  });
  return { tagged: [t.image], jobId: null, projects: [], manual: [], standalone: [], blocked: [] };
}

export async function securityRevert({ imageId: id } = {}) {
  const t = demoTargets().find((x) => x.imageId === id);
  if (!t) throw err(404, 'image is not used by any container');
  demoApplied.delete(id);
  seededOut.add(id);
  return { reverted: [t.image], jobId: null, projects: [], manual: [], standalone: [], blocked: [] };
}

export async function securityPatch({ imageId: id, all = false, apply = false } = {}) {
  if (all) {
    const items = [];
    const appItems = [];
    for (const t of demoTargets()) {
      if (['queued', 'running', 'done'].includes(patcher.get(t.imageId)?.status)) continue;
      const s = scanState(t.image);
      const plan = patchPlan({ ref: t.image, scan: s });
      if (plan.ok) items.push({ imageId: t.imageId, plan, apply });
      else if (!['queued', 'running', 'done'].includes(appPatcher.get(t.imageId)?.status)) {
        const app = s.status === 'done' ? demoAppPlan(t.image, currentVulns(t.image)) : null;
        if (app) appItems.push({ imageId: t.imageId, plan: app, apply });
      }
    }
    const queued = patcher.startAll(items);
    const appQueued = appPatcher.startAll(appItems);
    return { queued: queued + appQueued, osQueued: queued, appQueued };
  }
  const t = demoTargets().find((x) => x.imageId === id);
  if (!t) throw err(404, 'image is not used by any container');
  const s = scanState(t.image);
  const plan = patchPlan({ ref: t.image, scan: s });
  if (plan.ok) return patcher.start(id, plan, { apply });
  const app = s.status === 'done' ? demoAppPlan(t.image, currentVulns(t.image)) : null;
  if (app) return appPatcher.start(id, app, { apply });
  throw err(409, plan.reason);
}

export async function securityCompare({ imageId: id, tag } = {}) {
  const t = demoTargets().find((x) => x.imageId === id);
  if (!t) throw err(400, 'bad image id');
  const u = updateState(t.image);
  const allowed = [...(u.newerBuild ? [u.tag] : []), ...Object.values(u.candidates || {})];
  if (!allowed.includes(tag)) throw err(400, 'not an update for this image');
  refScans.set(`${t.image}|${tag}`, Date.now());
  return { queued: 1, ref: `${t.image.split(':')[0]}:${tag}` };
}

// ---- compose editor (in-memory files, shared editor logic) ---------------

const composeLog = createActionLog({ dataDir: null });
const demoFiles = new Map();
const MEM = (bytes) => `${Math.round(bytes / MB)}m`;

// A plausible compose file for a demo project, built from its containers so Show fix and image
// proposals line up with what the checks report.
function demoComposeText(project) {
  const members = state.filter((c) => c.project === project);
  const out = [`# ${project} stack (demo data: edits live in memory until the demo restarts)`, 'services:'];
  for (const c of members) {
    const o = SEC[c.name] || {};
    out.push(`  ${c.name.replace(`${project}-`, '')}:`, `    image: ${c.image}`, `    restart: ${c.restart}`);
    if (o.user && !c.image.startsWith('linuxserver/')) out.push(`    user: "${o.user}"`);
    if (c.image.startsWith('linuxserver/')) out.push('    environment:', '      - PUID=1000', '      - PGID=1000', '      - TZ=Etc/UTC');
    if (c.image.startsWith('postgres')) out.push('    environment:', '      POSTGRES_USER: shop', '      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}');
    if (c.ports.length) out.push('    ports:', ...c.ports.map((p) => `      - "${p}"`));
    if (c.expose.length) out.push('    expose:', ...c.expose.map((p) => `      - "${p}"`));
    if (o.memory) out.push(`    mem_limit: ${MEM(o.memory)}`);
    if (o.hc) out.push('    healthcheck:', '      test: ["CMD", "true"]', '      interval: 30s');
    out.push('');
  }
  return out.join('\n');
}

// A small in-memory folder tree: the stacks folder, one folder per demo project whose files are
// "mounted" (rebuildable containers), and whatever is created in the Compose tab.
const DEMO_ROOT = '/srv/stacks';
const defaultFile = (project) => `${stackDir(project)}/docker-compose.yml`;
const seeded = new Set(state.filter((c) => c.rebuildable).map((c) => c.project));
const memDirs = new Set([DEMO_ROOT, ...[...seeded].map(stackDir)]);
const removedFiles = new Set();
const under = (p, dir) => p === dir || p.startsWith(`${dir}/`);
const isDefaultFile = (file) => !removedFiles.has(file) && [...seeded].some((p) => defaultFile(p) === file);
const enoent = (p) => Object.assign(new Error(`ENOENT: no such file or directory, '${p}'`), { code: 'ENOENT' });

const composeIo = {
  exists: (p) => memDirs.has(p) || demoFiles.has(p) || isDefaultFile(p),
  read: (file) => {
    if (!demoFiles.has(file)) {
      if (!isDefaultFile(file)) throw enoent(file);
      demoFiles.set(file, demoComposeText(file.split('/').at(-2)));
    }
    return demoFiles.get(file);
  },
  write: (file, text) => {
    if (!memDirs.has(path.dirname(file))) throw enoent(path.dirname(file));
    demoFiles.set(file, text);
  },
  writable: () => true,
  isGitRepo: (dir) => dir === stackDir('shop'),
  listDirs: (dir) => [...memDirs].filter((d) => d !== dir && path.dirname(d) === dir).map((d) => path.basename(d)),
  mkdir: (dir) => {
    if (memDirs.has(dir)) throw Object.assign(new Error(`EEXIST: ${dir}`), { code: 'EEXIST' });
    memDirs.add(dir);
  },
  rename: (from, to) => {
    if (memDirs.has(to)) throw Object.assign(new Error(`EEXIST: ${to}`), { code: 'EEXIST' });
    for (const d of [...memDirs]) if (under(d, from)) { memDirs.delete(d); memDirs.add(to + d.slice(from.length)); }
    for (const [f, t] of [...demoFiles]) if (under(f, from)) { demoFiles.delete(f); demoFiles.set(to + f.slice(from.length), t); }
  },
  remove: (dir) => {
    if (!memDirs.has(dir)) throw enoent(dir);
    for (const d of [...memDirs]) if (under(d, dir)) memDirs.delete(d);
    for (const f of [...demoFiles.keys()]) if (under(f, dir)) demoFiles.delete(f);
    for (const p of seeded) if (under(defaultFile(p), dir)) removedFiles.add(defaultFile(p));
  },
  realpath: (p) => {
    if (!composeIo.exists(p)) throw enoent(p);
    return p;
  },
  size: (dir) => {
    const files = [...new Set([...demoFiles.keys(), ...[...seeded].map(defaultFile).filter(isDefaultFile)])].filter((f) => under(f, dir));
    return { files: files.length, bytes: files.reduce((n, f) => n + Buffer.byteLength(composeIo.read(f)), 0) };
  },
};

// Stand-in for `docker compose config`: catches the mistakes people make most often.
function demoValidate(_project, _spec, file, text) {
  const lines = text.split(/\r?\n/);
  const at = (i, msg) => ({ ok: false, error: `${file}: yaml: line ${i + 1}: ${msg}`, line: i + 1 });
  if (path.basename(file) === '.env') {
    for (const [i, l] of lines.entries()) {
      if (!/^\s*(#.*)?$/.test(l) && !/^\s*(export\s+)?[A-Za-z_][A-Za-z0-9_.]*\s*=/.test(l)) {
        return { ok: false, error: `failed to read ${file}: line ${i + 1}: unexpected character in variable name`, line: i + 1 };
      }
    }
    return { ok: true, warnings: [] };
  }
  for (const [i, l] of lines.entries()) {
    if (/^\s*\t/.test(l)) return at(i, "found character that cannot start any token (a tab; use spaces)");
    const quotes = (l.replace(/#.*$/, '').match(/"/g) || []).length;
    if (quotes % 2) return at(i, 'found unexpected end of stream (an unclosed quote)');
    if (/^\S/.test(l) && !/^[\w-]+\s*:|^#/.test(l)) return at(i, 'could not find expected \':\'');
  }
  if (!/^services\s*:/m.test(text)) return { ok: false, error: `${file}: services must be a mapping`, line: null };
  return { ok: true, warnings: [] };
}

// Compose projects as the demo containers make them up, with each one's compose spec.
function demoGroups() {
  const groups = new Map();
  for (const c of state) {
    if (!c.project) continue;
    const g = groups.get(c.project) || {
      project: c.project, self: false, containers: [],
      spec: composeStacks.rootSpec(c.project) || { dir: stackDir(c.project), files: [defaultFile(c.project)] },
    };
    g.self ||= c.self;
    g.containers.push({ name: c.name, state: c.state });
    groups.set(c.project, g);
  }
  return [...groups.values()];
}

// The services and images of a compose file, enough to make demo containers for a new project.
function demoServices(text) {
  const out = [];
  let inServices = false;
  for (const l of text.split(/\r?\n/)) {
    if (/^\S/.test(l)) inServices = /^services\s*:/.test(l);
    else if (inServices && /^ {2}([\w.-]+):\s*$/.test(l)) out.push({ name: /^ {2}([\w.-]+):/.exec(l)[1], image: 'busybox:latest' });
    else if (inServices && out.length && /^\s{4}image:\s*(\S+)/.test(l)) out.at(-1).image = /^\s{4}image:\s*["']?([^"'\s]+)/.exec(l)[1];
  }
  return out;
}

const composeEdits = createComposeEdits({
  io: composeIo,
  validate: async (...a) => demoValidate(...a),
  resolveProject: async (name) => {
    const g = demoGroups().find((x) => x.project === name);
    if (g) return { spec: g.spec, self: g.self };
    const spec = composeStacks.rootSpec(name);
    if (!spec) throw err(404, 'project not found');
    return { spec, self: false };
  },
  fixFor: (id, check) => securityFix(id, check),
  startRebuild: (project) => startRebuild(project),
  locks: createProjectLocks(),
  actionLog: composeLog,
  enabled: () => process.env.COMPOSE_EDIT !== 'false',
});

const composeStacks = createComposeProjects({
  io: composeIo,
  listGroups: async () => demoGroups(),
  listVolumes: async (project) => (state.some((c) => c.project === project && c.vols) ? [`${project}_data`] : []),
  validate: async (...a) => demoValidate(...a),
  down: async (project, _spec, { volumes = false } = {}) => {
    const gone = state.filter((c) => c.project === project);
    state = state.filter((c) => c.project !== project);
    return {
      ok: true,
      output: [`$ docker compose -p ${project} down --remove-orphans${volumes ? ' --volumes' : ''}`,
        ...gone.map((c) => ` Container ${c.name}  Removed`),
        ...(volumes && gone.some((c) => c.vols) ? [` Volume ${project}_data  Removed`] : [])].join('\n'),
    };
  },
  edits: composeEdits,
  startRebuild: (project) => startRebuild(project),
  locks: createProjectLocks(),
  actionLog: composeLog,
  root: () => process.env.COMPOSE_ROOT ?? DEMO_ROOT,
  enabled: () => process.env.COMPOSE_EDIT !== 'false',
  // The same docker inspect shape the real backend reads, for Adopt into Compose.
  // The demo host still has wiki's files in /home/demo; nothing else outside the stacks folder.
  hostFiles: { check: async (spec) => (spec.dir.startsWith('/home/demo/') ? 'present' : 'gone') },
  inspectProject: async (project) => {
    const containers = state.filter((c) => c.project === project).map((c) => {
      const info = inspectOf(c);
      const net = `${project}_default`;
      return {
        ...info,
        Image: fakeId(c.image),
        Config: { ...info.Config, Env: [...info.Config.Env, ...(c.project === 'monitoring' ? ['TZ=Europe/Berlin'] : [])] },
        HostConfig: { ...info.HostConfig, NetworkMode: net, RestartPolicy: { Name: c.restart || 'unless-stopped' } },
        NetworkSettings: { Networks: { [net]: {} } },
        Mounts: c.vols ? [{ Type: 'volume', Name: `${project}_data`, Destination: '/data', RW: true }] : info.Mounts,
      };
    });
    const volumes = Object.fromEntries(state.filter((c) => c.project === project && c.vols)
      .map(() => [`${project}_data`, { labels: { 'com.docker.compose.project': project } }]));
    return { containers, images: {}, volumes, networks: {} };
  },
});

export const composeFiles = composeEdits.composeFiles;
export const composeVersion = composeEdits.composeVersion;
export const composeSave = composeEdits.composeSave;
export const composeRestore = composeEdits.composeRestore;
export const composeProjects = composeStacks.list;
export const composeCreate = composeStacks.create;
export const composeDeletePreview = composeStacks.deletePreview;
export const composeDelete = composeStacks.remove;
export const composeAdoptPreview = composeStacks.adoptPreview;
export const composeAdopt = composeStacks.adopt;

// ---- Settings page: Captain's own container settings, the setup wizard --------------------------

// An install made by install.sh, kept in memory: the same pure planning as the real backend.
const DEMO_INSTALL_DIR = '/opt/captain';
const demoConfig = {
  envText: "SESSION_SECRET='demo-session-key'\nPORT='8787'\nBIND=''\nSTACKS='auto'\nCOMPOSE_ROOT='/srv/stacks'\nCOMPOSE_EDIT='true'\n",
  composeText: null,
  confirm: null,
  lastResult: null,
};
const demoDetected = () => [...new Set(state.filter((c) => c.project && c.project !== 'captain').map((c) => stackDir(c.project)))].sort();
demoConfig.composeText = planConfig({
  envText: demoConfig.envText, wanted: currentConfig(demoConfig.envText), detected: demoDetected(), selfDir: DEMO_INSTALL_DIR,
}).composeText;
const demoHash = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

const demoConfigView = () => ({
  confirm: demoConfig.confirm ? { ...demoConfig.confirm, secondsLeft: Math.max(0, Math.round((demoConfig.confirm.deadline - Date.now()) / 1000)) } : null,
  lastResult: demoConfig.lastResult,
  applying: false,
});

function demoConfigTick() {
  if (demoConfig.confirm && Date.now() > demoConfig.confirm.deadline) {
    const c = demoConfig.confirm;
    demoConfig.envText = c.backup.envText;
    demoConfig.composeText = c.backup.composeText;
    demoConfig.confirm = null;
    demoConfig.lastResult = { status: 'applied', detail: '', at: Date.now(), undo: true, auto: true, changes: c.changes.map((x) => ({ key: x.key, from: x.to, to: x.from })), from: c.to, to: c.from };
    composeLog.add({ kind: 'captain-settings', target: 'captain', status: 'done', endedAt: Date.now(), detail: 'Nobody confirmed the new address in time: went back to the previous container settings' });
  }
}

export async function captainConfig() {
  demoConfigTick();
  if (process.env.READ_ONLY === 'true') return { available: false, reason: READ_ONLY_REASON, readOnly: true, ...demoConfigView() };
  return {
    available: true,
    config: currentConfig(demoConfig.envText),
    detected: demoDetected(),
    mounted: planConfig({ envText: demoConfig.envText, wanted: currentConfig(demoConfig.envText), detected: demoDetected(), selfDir: DEMO_INSTALL_DIR })
      .mounts.map((p) => ({ path: p, rw: currentConfig(demoConfig.envText).composeEdit })),
    composeFile: `${DEMO_INSTALL_DIR}/docker-compose.yml`,
    envFile: `${DEMO_INSTALL_DIR}/.env`,
    readOnly: process.env.READ_ONLY === 'true',
    ...demoConfigView(),
  };
}

function demoPlan(body) {
  const current = currentConfig(demoConfig.envText);
  const v = validConfig(body, current);
  if (v.error) throw err(400, v.error);
  const p = planConfig({ envText: demoConfig.envText, wanted: v.config, detected: demoDetected(), selfDir: DEMO_INSTALL_DIR });
  return { current, wanted: v.config, p };
}

export async function captainConfigPreview(body = {}) {
  const { current, wanted, p } = demoPlan(body);
  return {
    composeFile: `${DEMO_INSTALL_DIR}/docker-compose.yml`,
    envFile: `${DEMO_INSTALL_DIR}/.env`,
    before: demoConfig.composeText,
    after: p.composeText,
    changes: p.changes,
    mounts: p.mounts,
    missing: [],
    addressChanged: p.addressChanged,
    from: { port: current.port, bind: current.bind, https: current.https },
    to: { port: wanted.port, bind: wanted.bind, https: wanted.https },
    hash: { compose: demoHash(demoConfig.composeText), env: demoHash(demoConfig.envText) },
    nothing: !p.changes.length && p.composeText === demoConfig.composeText,
  };
}

export async function captainConfigApply(body = {}) {
  if (demoConfig.confirm) throw err(409, 'Confirm or undo the last change first.');
  const { current, wanted, p } = demoPlan(body);
  if (body.hash?.compose !== demoHash(demoConfig.composeText) || body.hash?.env !== demoHash(demoConfig.envText)) {
    throw err(409, 'Captain’s compose file or .env changed since you reviewed them. Review the change again.');
  }
  if (!p.changes.length && p.composeText === demoConfig.composeText) throw err(409, 'Nothing would change.');
  const backup = { envText: demoConfig.envText, composeText: demoConfig.composeText };
  demoConfig.envText = p.envText;
  demoConfig.composeText = p.composeText;
  const from = { port: current.port, bind: current.bind, https: current.https };
  const to = { port: wanted.port, bind: wanted.bind, https: wanted.https };
  const action = composeLog.add({
    kind: 'captain-settings', target: 'captain', project: 'captain', status: 'done', endedAt: Date.now(),
    detail: `New container settings: ${p.changes.map((c) => `${c.key} ${c.from || '(empty)'} → ${c.to || '(empty)'}`).join(', ') || 'the compose file is rewritten'}`,
  });
  demoConfig.lastResult = { status: 'applied', detail: '', at: Date.now(), undo: false, auto: false, changes: p.changes, from, to };
  // The demo doesn't really move: it still asks, as the real one does at the new address.
  demoConfig.confirm = p.addressChanged ? { changes: p.changes, from, to, backup, deadline: Date.now() + 180_000 } : null;
  return { started: true, actionId: action.id, addressChanged: p.addressChanged, to, confirmSec: 180 };
}

export async function captainConfigConfirm() {
  const c = demoConfig.confirm;
  if (!c) throw err(409, 'There is no change waiting to be confirmed.');
  demoConfig.confirm = null;
  demoConfig.lastResult = { ...demoConfig.lastResult, confirmed: true };
  composeLog.add({ kind: 'captain-settings', target: 'captain', status: 'done', endedAt: Date.now(), detail: `Confirmed the new address (port ${c.to.port}${c.to.bind ? `, address ${c.to.bind}` : ''})` });
  return demoConfigView();
}

export async function captainConfigUndo() {
  const c = demoConfig.confirm;
  if (!c) throw err(409, 'There is no change waiting to be confirmed.');
  demoConfig.confirm = { ...c, deadline: 0 };
  demoConfigTick();
  return { started: true };
}

export function captainConfigPending() {
  demoConfigTick();
  return demoConfigView();
}

// The demo has been "in use" already, so the setup wizard isn't shown by itself.
export function freshInstall() {
  return false;
}

export function recordSettings(changed = [], labels = {}) {
  if (!changed.length) return;
  composeLog.add({ kind: 'settings', target: 'captain', status: 'done', endedAt: Date.now(), detail: `Settings changed: ${changed.map((k) => labels[k] || k).join(', ')}` });
}

export function recordUser(name, detail) {
  composeLog.add({ kind: 'user', target: name, status: 'done', endedAt: Date.now(), detail });
}

/** Accounts to look at the demo with; each one's password is demo. */
export const DEMO_USERS = [
  { name: 'admin', role: 'admin', password: 'demo' },
  { name: 'kim', role: 'viewer', password: 'demo' },
  { name: 'sam', role: 'operator', password: 'demo' },
];

export function settingsChanged() {}
