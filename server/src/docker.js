import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import Docker from 'dockerode';
import { CHECKS, buildReport, daemonReport, evaluate, riskOf } from './security.js';
import { createScanner, validImageId, validRef } from './scanner.js';
import { configFix, diffScans, packageFixes } from './remedy.js';
import { createReviewStore, openFindings } from './review.js';
import { createUpdateChecker, parseRef } from './updates.js';
import { createAutoUpdater } from './autoupdate.js';
import { copaArgs, createPatcher, patchPlan } from './patch.js';
import { changeOver, computeScore, createScoreHistory, imageExposure, priorityOf } from './score.js';
import { bindingsToRaw, exposedToRaw, summarizeInternal, summarizePorts } from './ports.js';
import { DATA_WARN_BYTES, STALE_DAYS, bySizeDesc, describeVolume, judgeContainer, unusedImages } from './cleanup.js';
import {
  commandsFor, composeSpec, configureJobs, getJob as jobStatus, isRebuildable, recreateCommand, startJob, validProjectName,
} from './rebuild.js';

const docker = new Docker({ socketPath: process.env.DOCKER_SOCKET || '/var/run/docker.sock' });

const PROJECT_LABEL = 'com.docker.compose.project';
// Captain's own container ID. Docker bind-mounts /etc/hostname etc. from /var/lib/docker/containers/<id>/,
// which works even with `hostname:` or `network_mode: host`, where the hostname isn't the container ID.
export function detectSelfId(mountinfo, hostname) {
  const m = /\/containers\/([0-9a-f]{64})\/(?:hostname|hosts|resolv\.conf)\s/.exec(mountinfo || '');
  if (m) return m[1];
  return /^[0-9a-f]{12,64}$/.test(hostname || '') ? hostname : null;
}

const readMountinfo = () => {
  try { return fs.readFileSync('/proc/self/mountinfo', 'utf8'); } catch { return ''; }
};
const selfId = detectSelfId(readMountinfo(), os.hostname());

// `id` is a full or short container ID (never a name: resolve names with inspect first).
const isSelf = (id) => Boolean(selfId) && (id.startsWith(selfId) || selfId.startsWith(id));

// One docker inspect per container, cached briefly: feeds restart policy, security findings and risk.
const inspectCache = new Map();
const INSPECT_TTL_MS = 30_000;

async function refreshInspect(ids) {
  const now = Date.now();
  await Promise.all(
    ids.map(async (id) => {
      const hit = inspectCache.get(id);
      if (hit && now - hit.at < INSPECT_TTL_MS) return;
      try {
        const info = await docker.getContainer(id).inspect();
        const findings = evaluate(info, { self: isSelf(id) });
        inspectCache.set(id, {
          restart: info.HostConfig?.RestartPolicy?.Name || 'no',
          // What it publishes when running: stopped containers are listed without ports.
          configuredPorts: summarizePorts(bindingsToRaw(info.HostConfig?.PortBindings)),
          configuredInternal: summarizeInternal([
            ...exposedToRaw(info.Config?.ExposedPorts), ...bindingsToRaw(info.HostConfig?.PortBindings),
          ]),
          findings,
          risk: riskOf(findings),
          at: now,
        });
      } catch {
        inspectCache.delete(id);
      }
    }),
  );
}

export async function setAutoStart(id, enabled) {
  await docker.getContainer(id).update({
    RestartPolicy: { Name: enabled ? 'unless-stopped' : 'no' },
  });
  inspectCache.delete(id);
}

export async function listContainers() {
  const items = await docker.listContainers({ all: true });
  await refreshInspect(items.map((c) => c.Id));
  const reachable = new Map();
  const rebuildable = (labels) => {
    const spec = composeSpec(labels);
    if (!spec) return false;
    const key = spec.files.join(',');
    if (!reachable.has(key)) reachable.set(key, isRebuildable(spec));
    return reachable.get(key);
  };
  return items
    .map((c) => {
      const live = summarizePorts(c.Ports);
      const listed = c.State === 'running' || (c.Ports || []).length > 0;
      return {
        id: c.Id,
        name: (c.Names?.[0] || c.Id).replace(/^\//, ''),
        image: c.Image,
        state: c.State,
        status: c.Status,
        project: c.Labels?.[PROJECT_LABEL] || null,
        restart: inspectCache.get(c.Id)?.restart || 'no',
        risk: (({ high: 'high', medium: 'medium' })[inspectCache.get(c.Id)?.risk]) || null,
        rebuildable: rebuildable(c.Labels),
        ports: listed ? live : (inspectCache.get(c.Id)?.configuredPorts || []),
        // Every port it listens on inside Docker; `published: false` ones can't be reached from outside.
        internal: listed ? summarizeInternal(c.Ports) : (inspectCache.get(c.Id)?.configuredInternal || []),
        // Host-network containers listen on host ports directly, so Docker can't list them.
        hostNetwork: c.HostConfig?.NetworkMode === 'host',
        self: isSelf(c.Id),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function calcStats(s) {
  const cpuDelta = s.cpu_stats.cpu_usage.total_usage - (s.precpu_stats?.cpu_usage?.total_usage ?? 0);
  const sysDelta = (s.cpu_stats.system_cpu_usage ?? 0) - (s.precpu_stats?.system_cpu_usage ?? 0);
  const cpus = s.cpu_stats.online_cpus || s.cpu_stats.cpu_usage.percpu_usage?.length || 1;
  const cpu = sysDelta > 0 && cpuDelta > 0 ? (cpuDelta / sysDelta) * cpus * 100 : 0;

  const cache = s.memory_stats.stats?.inactive_file ?? s.memory_stats.stats?.cache ?? 0;
  const memUsed = Math.max((s.memory_stats.usage ?? 0) - cache, 0);

  let rx = 0;
  let tx = 0;
  for (const n of Object.values(s.networks || {})) {
    rx += n.rx_bytes;
    tx += n.tx_bytes;
  }
  return { cpu, memUsed, memLimit: s.memory_stats.limit ?? 0, netRx: rx, netTx: tx };
}

async function statsForRunning(running) {
  const out = {};
  await Promise.all(
    running.map(async (c) => {
      try {
        const s = await docker.getContainer(c.id).stats({ stream: false });
        out[c.id] = calcStats(s);
      } catch {
        /* container vanished between list and stats */
      }
    }),
  );
  return out;
}

export async function allStats() {
  const running = await docker.listContainers({ filters: { status: ['running'] } });
  return statsForRunning(running.map((c) => ({ id: c.Id })));
}

/** Containers, per-container stats and system info in one call, from one container list. */
export async function overview() {
  const containers = await listContainers();
  const [stats, sys] = await Promise.all([
    statsForRunning(containers.filter((c) => c.state === 'running')),
    system(),
  ]);
  return { containers, stats, system: sys };
}

export async function containerAction(id, action) {
  if (!['start', 'stop', 'restart'].includes(action)) throw httpError(400, 'bad action');
  let c = docker.getContainer(id);
  if (action !== 'start') {
    // The caller may pass a name or short ID: compare the resolved full ID.
    const { Id } = await c.inspect();
    if (isSelf(Id)) throw httpError(403, 'refusing to stop the captain itself');
    c = docker.getContainer(Id);
  }
  try {
    await c[action]();
  } catch (e) {
    // 304 = already in requested state
    if (e.statusCode !== 304) throw e;
  }
}

export async function projectAction(project, action) {
  if (!['up', 'down'].includes(action)) throw httpError(400, 'bad action');
  const all = await listContainers();
  const members = all.filter((c) => c.project === project);
  if (!members.length) throw httpError(404, 'project not found');
  const targets = members.filter((c) =>
    action === 'down' ? c.state === 'running' && !c.self : c.state !== 'running',
  );
  const results = await Promise.allSettled(
    targets.map((c) => containerAction(c.id, action === 'down' ? 'stop' : 'start')),
  );
  return {
    changed: targets.length,
    failed: results.filter((r) => r.status === 'rejected').length,
    skippedSelf: action === 'down' && members.some((c) => c.self),
  };
}

function demux(buf) {
  const lines = [];
  let i = 0;
  while (i + 8 <= buf.length) {
    const size = buf.readUInt32BE(i + 4);
    lines.push(buf.subarray(i + 8, i + 8 + size).toString('utf8'));
    i += 8 + size;
  }
  return lines.join('');
}

export async function logs(id, tail) {
  const c = docker.getContainer(id);
  const info = await c.inspect();
  const buf = await c.logs({ stdout: true, stderr: true, tail, timestamps: true });
  return info.Config.Tty ? buf.toString('utf8') : demux(buf);
}

// `docker system df` walks the whole layer graph and is the slowest call in the poll loop, but
// disk usage only changes when images or containers come and go, so a short cache is plenty.
const DF_TTL_MS = 60_000;
let dfCache = { at: 0, value: null };

async function dockerDf() {
  if (dfCache.value && Date.now() - dfCache.at < DF_TTL_MS) return dfCache.value;
  const df = await docker.df().catch(() => null);
  dfCache = { at: Date.now(), value: df };
  return df;
}

export async function system() {
  const [info, df] = await Promise.all([docker.info(), dockerDf()]);
  const sumSize = (arr, key) => (arr || []).reduce((n, x) => n + (x[key] || 0), 0);
  return {
    containers: info.Containers,
    running: info.ContainersRunning,
    cpus: info.NCPU,
    memTotal: info.MemTotal,
    dockerVersion: info.ServerVersion,
    disk: df && {
      images: sumSize(df.Images, 'Size'),
      volumes: sumSize(df.Volumes?.map((v) => v.UsageData), 'Size'),
      containers: sumSize(df.Containers, 'SizeRw'),
      buildCache: sumSize(df.BuildCache, 'Size'),
    },
  };
}

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms).unref())]);

/** Liveness for /healthz: Docker must answer; scanner availability is reported, not required. */
export async function health() {
  try {
    const info = await withTimeout(docker.info(), 5000);
    return { ok: true, docker: true, dockerVersion: info.ServerVersion, scanner: await scanner.info() };
  } catch {
    return { ok: false, docker: false, scanner: { available: false } };
  }
}

const DEFAULT_NETWORKS = new Set(['bridge', 'host', 'none']);

export async function cleanupPreview() {
  const [all, dangling, images, networks, df] = await Promise.all([
    docker.listContainers({ all: true }),
    docker.listImages({ filters: { dangling: ['true'] } }),
    docker.listImages(),
    docker.listNetworks(),
    docker.df().catch(() => ({})),
  ]);

  const stoppedItems = all.filter((c) => ['exited', 'dead', 'created'].includes(c.State) && !isSelf(c.Id));
  const settled = await Promise.allSettled(
    stoppedItems.map(async (c) => {
      const info = await docker.getContainer(c.Id).inspect({ size: true });
      const finished = info.State?.FinishedAt;
      const finishedAt = finished && !finished.startsWith('0001') ? finished : null;
      const ageDays = finishedAt ? (Date.now() - Date.parse(finishedAt)) / 86_400_000 : null;
      const project = c.Labels?.[PROJECT_LABEL] || null;
      const size = info.SizeRw || 0;
      return {
        id: c.Id,
        name: (c.Names?.[0] || c.Id).replace(/^\//, ''),
        image: c.Image,
        project,
        finishedAt,
        ageDays,
        size,
        // Volumes it holds on to: they show up as unused once the container is removed.
        volumes: (info.Mounts || []).filter((m) => m.Type === 'volume').length,
        ...judgeContainer({ ageDays, project, size }),
      };
    }),
  );
  // A container removed between the list and its inspect just drops out of the preview.
  const containers = settled.filter((r) => r.status === 'fulfilled').map((r) => r.value);

  const usedNetworks = new Set(all.flatMap((c) => Object.keys(c.NetworkSettings?.Networks || {})));
  const unusedNetworks = networks
    .filter((n) => !DEFAULT_NETWORKS.has(n.Name) && !usedNetworks.has(n.Name))
    .map((n) => n.Name);

  const volumes = (df.Volumes || [])
    .filter((v) => v.UsageData?.RefCount === 0)
    .map(describeVolume)
    .sort(bySizeDesc);

  const cache = (df.BuildCache || []).filter((b) => !b.InUse);

  return {
    staleDays: STALE_DAYS,
    dataWarnBytes: DATA_WARN_BYTES,
    containers: containers.sort((a, b) => (b.ageDays ?? 0) - (a.ageDays ?? 0)),
    images: { count: dangling.length, size: dangling.reduce((n, i) => n + (i.Size || 0), 0) },
    unusedImages: unusedImages(images, all, new Set(dangling.map((i) => i.Id))),
    networks: unusedNetworks,
    volumes,
    buildCache: { count: cache.length, size: cache.reduce((n, b) => n + (b.Size || 0), 0) },
  };
}

const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

// Remove an unused image by each of its tags, then by ID if anything is left. Never forced: Docker
// refuses if a container (even a stopped one) still uses it.
async function removeImage(id, usedIds) {
  if (usedIds.has(id)) throw httpError(409, 'image is used by a container');
  const info = await docker.getImage(id).inspect();
  for (const tag of (info.RepoTags || []).filter((t) => t !== '<none>:<none>')) {
    await docker.getImage(tag).remove();
  }
  try {
    await docker.getImage(id).remove();
  } catch (e) {
    if (e.statusCode !== 404) throw e; // 404: the last tag's removal already deleted it
  }
  return info.Size || 0;
}

export async function cleanupRun(body = {}) {
  const removed = { containers: 0, images: 0, unusedImages: 0, networks: 0, volumes: 0, buildCache: false };
  const freed = { containers: 0, images: 0, volumes: 0, buildCache: 0 };
  const failed = [];
  dfCache = { at: 0, value: null }; // disk usage just changed: drop the cached df

  for (const id of strings(body.containers)) {
    try {
      const c = docker.getContainer(id);
      const info = await c.inspect({ size: true });
      if (info.State?.Running || isSelf(info.Id)) throw httpError(409, 'container is running');
      // keep volumes: only the container itself is removed
      await c.remove({ v: false });
      removed.containers += 1;
      freed.containers += info.SizeRw || 0;
    } catch (e) {
      failed.push(`container ${id.slice(0, 12)}: ${e.message}`);
    }
  }

  const imageIds = strings(body.unusedImages).filter(validImageId);
  if (imageIds.length) {
    const usedIds = new Set((await docker.listContainers({ all: true })).map((c) => c.ImageID));
    for (const id of imageIds) {
      try {
        freed.images += await removeImage(id, usedIds);
        removed.unusedImages += 1;
      } catch (e) {
        failed.push(`image ${id.slice(7, 19)}: ${e.message}`);
      }
    }
  }

  if (body.images === true) {
    try {
      const r = await docker.pruneImages({ filters: { dangling: ['true'] } });
      removed.images = r.ImagesDeleted?.length || 0;
      freed.images += r.SpaceReclaimed || 0;
    } catch (e) {
      failed.push(`images: ${e.message}`);
    }
  }

  for (const name of strings(body.networks)) {
    if (DEFAULT_NETWORKS.has(name)) continue;
    try {
      await docker.getNetwork(name).remove();
      removed.networks += 1;
    } catch (e) {
      failed.push(`network ${name}: ${e.message}`);
    }
  }

  const volumeNames = strings(body.volumes);
  if (volumeNames.length) {
    const sizes = new Map(((await docker.df().catch(() => ({}))).Volumes || [])
      .map((v) => [v.Name, Math.max(v.UsageData?.Size ?? 0, 0)]));
    for (const name of volumeNames) {
      try {
        // no force: Docker refuses if a container still references the volume
        await docker.getVolume(name).remove();
        removed.volumes += 1;
        freed.volumes += sizes.get(name) || 0;
      } catch (e) {
        failed.push(`volume ${name.slice(0, 16)}: ${e.message}`);
      }
    }
  }

  if (body.buildCache === true) {
    try {
      const r = await new Promise((resolve, reject) =>
        docker.modem.dial(
          { path: '/build/prune?all=true', method: 'POST', statusCodes: { 200: true, 500: 'server error' } },
          (err, data) => (err ? reject(err) : resolve(data)),
        ));
      removed.buildCache = true;
      freed.buildCache += r?.SpaceReclaimed || 0;
    } catch (e) {
      failed.push(`build cache: ${e.message}`);
    }
  }

  const reclaimed = freed.containers + freed.images + freed.volumes + freed.buildCache;
  return { removed, freed, reclaimed, failed };
}

export async function startRebuild(project, { pull = false } = {}) {
  if (!validProjectName(project)) throw httpError(400, 'bad project name');
  const items = await docker.listContainers({
    all: true,
    filters: { label: [`${PROJECT_LABEL}=${project}`] },
  });
  if (!items.length) throw httpError(404, 'project not found');
  if (items.some((c) => isSelf(c.Id))) {
    throw httpError(409, "Captain can't rebuild itself. Run `docker compose up -d --build` on the host instead.");
  }
  const spec = composeSpec(items[0].Labels);
  if (!isRebuildable(spec)) {
    throw httpError(409, `Compose files are not reachable from Captain. Mount ${spec?.dir ?? 'the project folder'} at the same path (read-only is fine).`);
  }
  const scannedBefore = items.some((c) => scanner.summary(c.ImageID).status === 'done');
  const job = startJob(project, commandsFor(project, spec, { pull }));
  rescanAfter(job.jobId, project, scannedBefore).catch(() => {});
  return job;
}

export const getJob = async (id) => jobStatus(id);

configureJobs({ dataDir: process.env.DATA_DIR || '/data' });

// ---- security -------------------------------------------------------------

const dataDir = process.env.DATA_DIR || '/data';
const scanner = createScanner();
const reviews = createReviewStore({ dataDir });
const updates = createUpdateChecker({
  // Asks the registry through Docker for the tag's current digest; nothing is pulled.
  remoteDigest: async (ref) => (await docker.getImage(ref).distribution()).Descriptor.digest,
});

export async function securityChecks() {
  const [items, info] = await Promise.all([listContainers(), docker.info()]);
  const containers = items.map((c) => ({
    id: c.id, name: c.name, project: c.project,
    findings: inspectCache.get(c.id)?.findings || [],
  }));
  const report = buildReport(containers);
  return { ...report, daemon: daemonReport(info), changes: reviews.changes(openFindings(report)) };
}

export async function securityReview() {
  const report = buildReport((await listContainers()).map((c) => ({
    id: c.id, name: c.name, project: c.project, findings: inspectCache.get(c.id)?.findings || [],
  })));
  return reviews.review(openFindings(report));
}

/** The exact change that fixes one finding on one container. */
export async function securityFix(id, check) {
  if (!CHECKS[check]) throw httpError(400, 'unknown check');
  const c = docker.getContainer(id);
  const info = await c.inspect();
  const ctx = {};
  if (check === 'no-memory-limit' && info.State?.Running) {
    const st = await c.stats({ stream: false }).catch(() => null);
    const m = st?.memory_stats;
    if (m?.usage) ctx.memUsage = m.usage - (m.stats?.inactive_file ?? m.stats?.cache ?? 0);
  }
  if (check === 'latest-tag') {
    const img = await docker.getImage(info.Image).inspect().catch(() => null);
    ctx.imageVersion = img?.Config?.Labels?.['org.opencontainers.image.version'] || null;
    ctx.imageDigest = img?.RepoDigests?.[0] || null;
  }
  return configFix(check, info, ctx);
}

const isRef = (s) => typeof s === 'string' && s && !s.startsWith('sha256:') && !/^[0-9a-f]{12,64}$/.test(s);

// imageTargets feeds every security endpoint; a brief cache stops them re-listing Docker each time.
let imageTargetsCache = { at: 0, value: null };
const IMAGE_TARGETS_TTL_MS = 5000;

async function imageTargets(force = false) {
  if (!force && imageTargetsCache.value && Date.now() - imageTargetsCache.at < IMAGE_TARGETS_TTL_MS) {
    return imageTargetsCache.value;
  }
  imageTargetsCache = { at: Date.now(), value: await computeImageTargets() };
  return imageTargetsCache.value;
}

async function computeImageTargets() {
  const [containers, images] = await Promise.all([
    docker.listContainers({ all: true }),
    docker.listImages(),
  ]);
  const byId = new Map(images.map((im) => [im.Id, {
    imageId: im.Id,
    tags: (im.RepoTags || []).filter((t) => t !== '<none>:<none>'),
    digests: (im.RepoDigests || []).map((d) => d.split('@')[1]).filter(Boolean),
    size: im.Size,
    containers: [],
    users: [],
    refs: [],
  }]));
  for (const c of containers) {
    const t = byId.get(c.ImageID);
    if (!t) continue;
    const name = (c.Names?.[0] || c.Id).replace(/^\//, '');
    t.containers.push(name);
    t.users.push({
      name,
      project: c.Labels?.[PROJECT_LABEL] || null,
      service: c.Labels?.['com.docker.compose.service'] || null,
      spec: composeSpec(c.Labels),
      self: isSelf(c.Id),
      mounts: (c.Mounts || []).map((m) => ({ type: m.Type, source: m.Source || null, name: m.Name || null })),
    });
    // What the container was started from: the tag to check for updates, even if it moved since.
    if (isRef(c.Image) && !t.refs.includes(c.Image)) t.refs.push(c.Image);
  }
  for (const t of byId.values()) for (const tag of t.tags) if (!t.refs.includes(tag)) t.refs.push(tag);
  return [...byId.values()].filter((t) => t.containers.length);
}

const updateSummary = (u) => u && {
  status: u.status, error: u.error || null, checkedAt: u.checkedAt || null, tag: u.tag,
  inRegistry: u.inRegistry ?? null, newerBuild: u.newerBuild ?? false, candidates: u.candidates || {},
  tagsError: u.tagsError || null,
};

export async function securityStatus() {
  return { ...(await scanner.info()), ...scanner.busy(), checkingUpdates: updates.busy() };
}

/** Per-image scan and update progress, from the in-memory maps (no Docker calls). */
export function securityProgress() {
  const scans = scanner.progress();
  const checks = updates.progress();
  const images = {};
  for (const id of new Set([...Object.keys(scans), ...Object.keys(checks)])) {
    images[id] = { ...(scans[id] || {}), update: updateSummary(checks[id]) };
  }
  return { images };
}

export async function securityImages() {
  const [targets, containers] = await Promise.all([imageTargets(), listContainers()]);
  const byName = new Map(containers.map((c) => [c.name, c]));
  const ids = new Set(targets.map((t) => t.imageId));
  scanner.forget(new Set([...ids, ...patcher.patchedIds()]));
  updates.forget(ids);
  // Images that came into use without a scan (a patched copy, an updated tag) are scanned right
  // away, so switching to them shows results without a manual Scan click.
  if ((await scanner.info()).available) {
    for (const t of targets) {
      if (scanner.summary(t.imageId).status === 'never') scanner.scan(t.imageId, { lineage: t.containers });
    }
  }
  return targets
    .map(({ users, digests, refs, ...t }) => {
      const i = {
        ...t, ref: refs[0] || null, ...scanner.summary(t.imageId), update: updateSummary(updates.get(t.imageId)),
        exposure: imageExposure(t.containers, byName),
      };
      return { ...i, priority: priorityOf(i) };
    })
    .sort((a, b) => b.containers.length - a.containers.length || (a.tags[0] || '').localeCompare(b.tags[0] || ''));
}

const scoreHistory = createScoreHistory({ dataDir: process.env.DATA_DIR || '/data' });

async function computeCurrentScore() {
  const [checks, images] = await Promise.all([securityChecks(), securityImages()]);
  return computeScore({ checks: checks.checks, daemon: checks.daemon, images });
}

/** The overall security score, what costs points, and its trend. */
export async function securityScore() {
  const s = await computeCurrentScore();
  const history = scoreHistory.record(s.score);
  return { ...s, history: history.slice(-60), change: changeOver(history) };
}

// Record the score every so often even when nobody opens the Overview, so the trend has no gaps.
const SCORE_RECORD_MS = 4 * 3_600_000;
const recordScoreNow = () => computeCurrentScore().then((s) => scoreHistory.record(s.score)).catch(() => {});
setInterval(recordScoreNow, SCORE_RECORD_MS).unref();

// How an update can be applied: compose projects Captain can recreate, and everything else.
function applyPlan(target) {
  const projects = new Map();
  const standalone = [];
  const backups = new Map();
  for (const u of target.users) {
    for (const m of u.mounts || []) {
      if (m.type === 'bind' && m.source) backups.set(`b:${m.source}`, { type: 'bind', label: m.source });
      else if (m.type === 'volume' && m.name) backups.set(`v:${m.name}`, { type: 'volume', label: m.name });
    }
    if (!u.project) { standalone.push(u.name); continue; }
    const p = projects.get(u.project) || {
      project: u.project, services: [], containers: [], self: false,
      rebuildable: isRebuildable(u.spec), dir: u.spec?.dir || null, files: u.spec?.files || [],
    };
    if (u.service && !p.services.includes(u.service)) p.services.push(u.service);
    p.containers.push(u.name);
    p.self ||= u.self;
    projects.set(u.project, p);
  }
  return { projects: [...projects.values()], standalone, backups: [...backups.values()] };
}

export async function securityImage(imageId) {
  if (!validImageId(imageId)) throw httpError(400, 'bad image id');
  const target = (await imageTargets()).find((t) => t.imageId === imageId);
  const detail = scanner.detail(imageId);
  // An image in use that hasn't been scanned still has updates to show, without the comparison.
  if (!detail && !target) throw httpError(404, 'image is not used by any container');
  const { keys = null, ...rest } = detail || { imageId, ...scanner.summary(imageId), vulns: [] };
  const u = updates.get(imageId);
  let update = updateSummary(u);
  if (u?.status === 'done' && u.inRegistry) {
    const { name } = parseRef(u.ref);
    const tags = [...new Set([...(u.newerBuild ? [u.tag] : []), ...Object.values(u.candidates || {})])];
    const compares = tags.map((tag) => {
      const r = scanner.refResult(`${name}:${tag}`);
      if (!r) return { tag, status: 'never' };
      if (r.status !== 'done') return { tag, status: r.status, phase: r.phase, error: r.error };
      const done = { tag, status: 'done', scannedAt: r.scannedAt, counts: r.counts, total: r.total };
      return keys ? { ...done, ...diffScans(keys, r.keys || []) } : done;
    });
    // A newer build may already be pulled while the containers still run the old one.
    const local = await docker.getImage(u.ref).inspect().catch(() => null);
    update = { ...update, ref: u.ref, name, compares, pulledNotRunning: Boolean(local && local.Id !== imageId) };
  }
  const packagesStored = Array.isArray(rest.packages);
  const ap = appliedFor(imageId);
  return {
    ...rest,
    scanned: Boolean(detail),
    patch: await patchInfo(imageId, target?.refs[0] || null, detail ? rest : null, detail ? keys : null),
    packages: packagesStored ? rest.packages : packageFixes(rest.vulns),
    packagesStale: Boolean(detail) && !packagesStored,
    applied: ap ? { source: ap.source, patchedId: ap.patchedId, tags: Object.keys(ap.tags || {}), at: ap.at } : null,
    update,
    apply: target ? applyPlan(target) : { projects: [], standalone: [] },
  };
}

export async function securityScan({ imageId, all = false } = {}) {
  if (!(await scanner.info()).available) throw httpError(503, 'The vulnerability scanner (trivy) is not available in this image.');
  const targets = await imageTargets();
  let chosen;
  if (all) {
    // Skip images already scanned; Rescan on one image forces a fresh scan.
    chosen = targets.filter((t) => scanner.summary(t.imageId).status !== 'done');
  } else {
    if (!validImageId(imageId)) throw httpError(400, 'bad image id');
    chosen = targets.filter((t) => t.imageId === imageId);
    if (!chosen.length) throw httpError(404, 'image is not used by any container');
  }
  const queued = chosen.filter((t) => scanner.scan(t.imageId, { lineage: t.containers })).length;
  return { queued };
}

/** Look for a newer build of each image's tag and for newer version tags. */
export async function securityUpdates({ imageId, all = false } = {}) {
  const targets = await imageTargets();
  let chosen;
  if (all) {
    chosen = targets;
  } else {
    if (!validImageId(imageId)) throw httpError(400, 'bad image id');
    chosen = targets.filter((t) => t.imageId === imageId);
    if (!chosen.length) throw httpError(404, 'image is not used by any container');
  }
  let queued = 0;
  for (const t of chosen) {
    const ref = t.refs[0];
    if (!ref || !validRef(ref)) continue; // untagged: nothing to look up
    if (updates.check(t.imageId, { ref, localDigests: t.digests }, { force: !all })) queued += 1;
  }
  return { queued };
}

/** Scan a newer build or version straight from its registry, to see what updating would fix. */
export async function securityCompare({ imageId, tag } = {}) {
  if (!validImageId(imageId)) throw httpError(400, 'bad image id');
  if (!(await scanner.info()).available) throw httpError(503, 'The vulnerability scanner (trivy) is not available in this image.');
  const u = updates.get(imageId);
  if (u?.status !== 'done') throw httpError(409, 'check this image for updates first');
  const allowed = [...(u.newerBuild ? [u.tag] : []), ...Object.values(u.candidates || {})];
  if (!allowed.includes(tag)) throw httpError(400, 'not an update for this image');
  const ref = `${parseRef(u.ref).name}:${tag}`;
  return { queued: scanner.scanRef(ref) ? 1 : 0, ref };
}

// After a rebuild, scan the project's new images when the old ones had been scanned, so the
// Vulnerabilities tab shows what the update fixed. Unscanned projects are left alone.
async function rescanAfter(jobId, project, scannedBefore) {
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000).unref());
    let job;
    try { job = jobStatus(jobId); } catch { return; }
    if (job.status === 'running') continue;
    if (job.status !== 'done') return;
    const targets = (await imageTargets(true)).filter((t) => t.users.some((u) => u.project === project));
    for (const t of targets) {
      if (scannedBefore && scanner.summary(t.imageId).status === 'never') scanner.scan(t.imageId, { lineage: t.containers });
      const ref = t.refs[0];
      if (ref && validRef(ref)) updates.check(t.imageId, { ref, localDigests: t.digests });
    }
    return;
  }
}

// ---- patching with copa ---------------------------------------------------

let copaCache = null;
/** Whether copa can run here: the binary, and a BuildKit it can reach. Re-checked every 10 minutes. */
async function copaStatus() {
  if (copaCache && Date.now() - copaCache.at < 600_000) return copaCache;
  const version = await new Promise((res) => {
    execFile('copa', ['--version'], { timeout: 5000 }, (e, out) => res(e ? null : String(out).trim()));
  });
  let s;
  if (!version) s = { available: false, reason: "copa isn't installed in this image." };
  else if (process.env.COPA_BUILDKIT_ADDR) s = { available: true, version, addr: process.env.COPA_BUILDKIT_ADDR };
  else {
    // copa uses Docker's own BuildKit, which can only read local images with the containerd image store.
    const info = await docker.info().catch(() => ({}));
    const containerd = (info.DriverStatus || []).some(([k, v]) => k === 'driver-type' && /containerd\.snapshotter/.test(v));
    s = containerd
      ? { available: true, version, addr: null }
      : { available: false, version, reason: "Patching needs Docker's containerd image store (the default on new Docker 29 installs), or a BuildKit address in COPA_BUILDKIT_ADDR." };
  }
  copaCache = { ...s, at: Date.now() };
  return copaCache;
}

const patcher = createPatcher({
  start: async (plan) => {
    const { addr } = await copaStatus();
    return startJob(`patch ${plan.output}`, [copaArgs(plan, { addr })], { bin: 'copa' }).jobId;
  },
  jobStatus: (id) => jobStatus(id),
  resolve: async (ref) => (await docker.getImage(ref).inspect()).Id,
  scan: (id) => scanner.scan(id),
  dataDir,
});

async function patchInfo(imageId, ref, summary, keys) {
  const tool = await copaStatus();
  const e = patcher.get(imageId);
  // If Captain restarted after a patch finished but before its scan was saved, scan it again.
  if (e?.status === 'done' && validImageId(e.patchedId) && !scanner.detail(e.patchedId)) scanner.scan(e.patchedId);
  let result = null;
  if (e) {
    const done = e.patchedId ? scanner.detail(e.patchedId) : null;
    result = {
      status: e.status, output: e.plan.output, jobId: e.jobId, error: e.error, startedAt: e.startedAt,
      scan: done && { status: done.status, counts: done.counts || null, total: done.total ?? null, error: done.error || null },
      ...(done?.status === 'done' && keys ? diffScans(keys, done.keys || []) : {}),
    };
  }
  return { available: tool.available, reason: tool.available ? null : tool.reason, plan: patchPlan({ ref, scan: summary }), result };
}

/** Patch an image's system packages with copa into <tag>-patched, then scan the result. */
export async function securityPatch({ imageId } = {}) {
  if (!validImageId(imageId)) throw httpError(400, 'bad image id');
  const target = (await imageTargets()).find((t) => t.imageId === imageId);
  if (!target) throw httpError(404, 'image is not used by any container');
  const plan = patchPlan({ ref: target.refs[0] || null, scan: scanner.detail(imageId) });
  if (!plan.ok) throw httpError(409, plan.reason);
  const tool = await copaStatus();
  if (!tool.available) throw httpError(409, tool.reason);
  return patcher.start(imageId, plan);
}

// What each retag switch replaced, so the original tags/images can be restored (survives restarts).
const appliedFile = `${dataDir}/applied-patches.json`;
let applied = {};
try { applied = JSON.parse(fs.readFileSync(appliedFile, 'utf8')) || {}; } catch { applied = {}; }
const saveApplied = () => {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(`${appliedFile}.tmp`, JSON.stringify(applied));
    fs.renameSync(`${appliedFile}.tmp`, appliedFile);
  } catch { /* read-only volume: the record lasts until restart */ }
};
const appliedFor = (imageId) =>
  applied[imageId] || Object.values(applied).find((e) => e.patchedId === imageId) || null;

// Split an image reference into the repo and tag Docker's tagging API needs; null for a digest.
const tagParts = (ref) => {
  if (!validRef(ref) || ref.includes('@')) return null;
  const slash = ref.lastIndexOf('/');
  const colon = ref.lastIndexOf(':');
  if (colon <= slash) return { repo: ref, tag: 'latest' };
  return { repo: ref.slice(0, colon), tag: ref.slice(colon + 1) };
};

// Matches the name the web UI builds for the app-patched copy: <name>:<tag>-app-patched.
const appPatchedRef = (ref) => {
  const at = ref.indexOf('@');
  const base = at >= 0 ? ref.slice(0, at) : ref;
  const slash = base.lastIndexOf('/');
  const colon = base.lastIndexOf(':');
  const name = colon > slash ? base.slice(0, colon) : base;
  const tag = (colon > slash ? base.slice(colon + 1) : 'latest').slice(0, 110);
  return `${name}:${tag}-app-patched`;
};

// Put the recorded original image back on each tag; returns the refs that were restored.
const restoreTags = async (tags) => {
  const restored = [];
  for (const [ref, prevId] of Object.entries(tags || {})) {
    const parts = tagParts(ref);
    if (!parts || !validImageId(prevId)) continue;
    const img = await docker.getImage(prevId).inspect().catch(() => null);
    if (!img?.Id) continue;
    await docker.getImage(prevId).tag({ repo: parts.repo, tag: parts.tag }).catch(() => {});
    restored.push(ref);
  }
  return restored;
};

// If recreating with the patched copy fails, put the old tags back and recreate again, so no
// service is left half-switched.
function watchFailedSwitch(jobId, imageId, cmds) {
  (async () => {
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000).unref());
      let job;
      try { job = await jobStatus(jobId); } catch { return; }
      if (job.status === 'running') continue;
      if (job.status === 'done') return;
      const e = applied[imageId];
      delete applied[imageId];
      saveApplied();
      if (!e) return;
      await restoreTags(e.tags);
      if (cmds.length) {
        try { startJob(`restore original image for ${imageId.slice(7, 19)}`, cmds); } catch { /* nothing more to do */ }
      }
      return;
    }
  })().catch(() => {});
}

/**
 * Point the tags the containers use at the patched copy (copa's <tag>-patched or the app-patched
 * copy) and recreate those compose services, so no compose file has to change. The previous image
 * for each tag is saved so the change can be undone, and a failed recreate restores it.
 */
export async function securityApplyPatch({ imageId, source = 'os' } = {}) {
  if (!validImageId(imageId)) throw httpError(400, 'bad image id');
  const target = (await imageTargets(true)).find((t) => t.imageId === imageId);
  if (!target) throw httpError(404, 'image is not used by any container');
  let patchedId = null;
  if (source === 'app') {
    for (const ref of [...target.refs, ...target.tags]) {
      if (!validRef(ref)) continue;
      const img = await docker.getImage(appPatchedRef(ref)).inspect().catch(() => null);
      if (img?.Id) { patchedId = img.Id; break; }
    }
    if (!patchedId) throw httpError(409, 'No <tag>-app-patched image in Docker: build it first with the one-line command.');
  } else {
    const e = patcher.get(imageId);
    if (e?.status !== 'done' || !validImageId(e.patchedId)) throw httpError(409, 'Patch the image first.');
    patchedId = e.patchedId;
  }
  const present = await docker.getImage(patchedId).inspect().catch(() => null);
  if (!present?.Id) throw httpError(409, 'The patched image is no longer in Docker.');
  const before = applied[imageId] || null;
  const tags = { ...(before?.tags || {}) };
  const tagged = [];
  for (const ref of new Set([...target.refs, ...target.tags])) {
    const parts = tagParts(ref);
    if (!parts) continue;
    const cur = await docker.getImage(ref).inspect().catch(() => null);
    if (cur?.Id && cur.Id !== patchedId && !tags[ref]) tags[ref] = cur.Id;
    await docker.getImage(patchedId).tag({ repo: parts.repo, tag: parts.tag });
    tagged.push(ref);
  }
  if (!tagged.length) throw httpError(409, 'The containers run by digest, so retagging will not change what compose uses.');
  const plan = applyPlan(target);
  const cmds = [];
  const manual = [];
  for (const p of plan.projects) {
    if (p.self || !p.rebuildable || !p.dir || !p.files?.length) { manual.push(p.project); continue; }
    cmds.push(recreateCommand(p.project, { dir: p.dir, files: p.files }, p.services));
  }
  const projects = plan.projects.filter((p) => !p.self && p.rebuildable).map((p) => p.project);
  let jobId = null;
  try {
    if (cmds.length) {
      jobId = startJob(`use patched copy for ${target.refs[0] || target.tags[0] || imageId.slice(7, 19)}`, cmds).jobId;
    }
  } catch (e) {
    await restoreTags(tags);
    if (before) applied[imageId] = before; else delete applied[imageId];
    saveApplied();
    throw e;
  }
  applied[imageId] = { source, patchedId, tags, projects, jobId, at: Date.now() };
  saveApplied();
  if (jobId) watchFailedSwitch(jobId, imageId, cmds);
  return { tagged, jobId, projects, manual, standalone: plan.standalone, backups: applied[imageId].tags };
}

/** Undo securityApplyPatch: put the original images back on the tags and recreate the services. */
export async function securityRevert({ imageId } = {}) {
  if (!validImageId(imageId)) throw httpError(400, 'bad image id');
  const key = applied[imageId] ? imageId : Object.keys(applied).find((k) => applied[k].patchedId === imageId);
  const entry = key ? applied[key] : null;
  if (!entry) throw httpError(409, 'This image was not switched from a patched copy.');
  const reverted = await restoreTags(entry.tags);
  if (!reverted.length) {
    throw httpError(409, 'The original image is no longer in Docker; pull its tag again (docker compose pull) and retry.');
  }
  delete applied[key];
  saveApplied();
  const target = (await imageTargets(true)).find((t) => t.imageId === imageId || t.imageId === key);
  let jobId = null;
  let projects = [];
  let manual = [];
  let standalone = [];
  if (target) {
    const plan = applyPlan(target);
    const cmds = [];
    for (const p of plan.projects) {
      if (p.self || !p.rebuildable || !p.dir || !p.files?.length) { manual.push(p.project); continue; }
      cmds.push(recreateCommand(p.project, { dir: p.dir, files: p.files }, p.services));
    }
    projects = plan.projects.filter((p) => !p.self && p.rebuildable).map((p) => p.project);
    standalone = plan.standalone;
    if (cmds.length) {
      jobId = startJob(`restore original image for ${target.refs[0] || target.tags[0] || key.slice(7, 19)}`, cmds).jobId;
    }
  }
  return { reverted, jobId, projects, manual, standalone };
}

// ---- update all / automatic updates --------------------------------------

async function checkAllUpdates() {
  for (const t of await imageTargets()) {
    const ref = t.refs[0];
    if (ref && validRef(ref)) updates.check(t.imageId, { ref, localDigests: t.digests }, { force: true });
  }
  await updates.idle();
}

const autoUpdater = createAutoUpdater({
  dataDir,
  listTargets: async () => (await imageTargets()).map((t) => ({
    ...t, users: t.users.map((u) => ({ ...u, rebuildable: isRebuildable(u.spec) })),
  })),
  updateOf: (id) => updates.get(id),
  checkAll: checkAllUpdates,
  rebuild: async (project) => (await startRebuild(project, { pull: true })).jobId,
  jobStatus: (id) => jobStatus(id),
  allowed: process.env.READ_ONLY !== 'true',
});
autoUpdater.start();

export const securityAutoUpdate = () => autoUpdater.overview();
export const securityAutoUpdateConfigure = async (body) => autoUpdater.configure(body);
export const securityUpdateAll = () => autoUpdater.updateAll();

const intervalHours = Number(process.env.SCAN_INTERVAL_HOURS) || 0;
if (intervalHours > 0) {
  setInterval(() => securityScan({ all: true }).catch(() => {}), intervalHours * 3_600_000).unref();
}
