import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Docker from 'dockerode';
import { CHECKS, buildReport, daemonReport, evaluate, riskOf } from './security.js';
import { createScanner, validImageId, validRef } from './scanner.js';
import { configFix, diffScans, packageFixes } from './remedy.js';
import { createReviewStore, openFindings } from './review.js';
import { createUpdateChecker, parseRef } from './updates.js';
import { createActionLog } from './actions.js';
import { createBackupStore } from './backup.js';
import { createAutoUpdater } from './autoupdate.js';
import { createDeployStore } from './deploys.js';
import { buildDeployChanges, evaluateDeployHealth } from './deploy.js';
import { environmentOf, parseEnvironments } from './environments.js';
import { createProjectLocks } from './locks.js';
import { createNotifier } from './notify.js';
import { deployPolicy, patchState } from './policy.js';
import { explainFailure, explainReason } from './jobError.js';
import { copaArgs, createPatcher, patchPlan, patchedRef, patchedTag, tmpdirFix } from './patch.js';
import { changeOver, computeScore, createScoreHistory, imageExposure, priorityOf } from './score.js';
import { bindingsToRaw, exposedToRaw, summarizeInternal, summarizePorts } from './ports.js';
import { DATA_WARN_BYTES, STALE_DAYS, bySizeDesc, describeVolume, judgeContainer, unusedImages } from './cleanup.js';
import {
  commandsFor, composeSpec, configureJobs, getJob as jobStatus, isRebuildable, recreateCommand, rolloutCommandsFor, startJob, validProjectName,
} from './rebuild.js';

const docker = new Docker({ socketPath: process.env.DOCKER_SOCKET || '/var/run/docker.sock' });

const MIN_FREE_DISK_BYTES = Math.max(0, Number(process.env.MIN_FREE_DISK_MB ?? 2048)) * 1024 * 1024;
const PATCH_MAX_AGE_DAYS = process.env.PATCH_MAX_AGE_DAYS === undefined || process.env.PATCH_MAX_AGE_DAYS === ''
  ? 30 : Math.max(0, Number(process.env.PATCH_MAX_AGE_DAYS));

function diskFreeBytes() {
  for (const dir of [process.env.DATA_DIR || '/data', '/']) {
    try {
      const s = fs.statfsSync(dir);
      return s.bavail * s.bsize;
    } catch { /* try the next visible filesystem */ }
  }
  return Infinity;
}

const formatBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);

function assertDiskSpace(action) {
  if (!Number.isFinite(MIN_FREE_DISK_BYTES) || MIN_FREE_DISK_BYTES <= 0) return;
  const free = diskFreeBytes();
  if (free >= MIN_FREE_DISK_BYTES) return;
  throw httpError(507, `Not enough disk space to ${action}: ${formatBytes(free)} free, need at least ${formatBytes(MIN_FREE_DISK_BYTES)}. Free space from Cleanup (unused images/build cache) or raise/lower MIN_FREE_DISK_MB, then retry.`);
}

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
  const backups = appliedBackupIds();

  return {
    staleDays: STALE_DAYS,
    dataWarnBytes: DATA_WARN_BYTES,
    containers: containers.sort((a, b) => (b.ageDays ?? 0) - (a.ageDays ?? 0)),
    images: { count: dangling.length, size: dangling.reduce((n, i) => n + (i.Size || 0), 0) },
    unusedImages: unusedImages(images, all, new Set(dangling.map((i) => i.Id)), backups),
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
      failed.push(`container ${id.slice(0, 12)}: ${explainReason(e.message) || e.message}`);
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
        failed.push(`image ${id.slice(7, 19)}: ${explainReason(e.message) || e.message}`);
      }
    }
  }

  if (body.images === true) {
    try {
      const r = await docker.pruneImages({ filters: { dangling: ['true'] } });
      removed.images = r.ImagesDeleted?.length || 0;
      freed.images += r.SpaceReclaimed || 0;
    } catch (e) {
      failed.push(`images: ${explainReason(e.message) || e.message}`);
    }
  }

  for (const name of strings(body.networks)) {
    if (DEFAULT_NETWORKS.has(name)) continue;
    try {
      await docker.getNetwork(name).remove();
      removed.networks += 1;
    } catch (e) {
      failed.push(`network ${name}: ${explainReason(e.message) || e.message}`);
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
        failed.push(`volume ${name.slice(0, 16)}: ${explainReason(e.message) || e.message}`);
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
      failed.push(`build cache: ${explainReason(e.message) || e.message}`);
    }
  }

  const reclaimed = freed.containers + freed.images + freed.volumes + freed.buildCache;
  actionLog.add({
    kind: 'cleanup',
    target: 'host',
    status: failed.length ? 'partial' : 'done',
    at: Date.now(),
    endedAt: Date.now(),
    detail: `reclaimed ${formatBytes(reclaimed)}; containers ${removed.containers}, images ${removed.images + removed.unusedImages}, volumes ${removed.volumes}${removed.buildCache ? ', build cache' : ''}`,
    error: failed.length ? failed.join('; ') : null,
  });
  return { removed, freed, reclaimed, failed };
}

export async function startRebuild(project, { pull = false, promoteFrom = null } = {}) {
  if (!validProjectName(project)) throw httpError(400, 'bad project name');
  const items = await docker.listContainers({
    all: true,
    filters: { label: [`${PROJECT_LABEL}=${project}`] },
  });
  if (!items.length) throw httpError(404, 'project not found');
  if (items.some((c) => isSelf(c.Id))) {
    throw httpError(409, "Captain can't rebuild itself. Run `docker compose up -d --build` on the host instead.");
  }
  assertDiskSpace(pull ? 'update this project' : 'rebuild this project');
  const patches = patchesForItems(items);
  if (patches.app.length) {
    throw httpError(409, `This project uses an app patch (${patches.app.join(', ')}); revert it before updating, since app patches need a rebuild after updating.`);
  }
  const spec = composeSpec(items[0].Labels);
  if (!isRebuildable(spec)) {
    throw httpError(409, `Compose files are not reachable from Captain. Mount ${spec?.dir ?? 'the project folder'} at the same path (read-only is fine).`);
  }
  const scannedBefore = items.some((c) => scanner.summary(c.ImageID).status === 'done');
  const snapshot = await captureDeploySnapshot(items).catch(() => []);
  deployStore.set(project, {
    project, at: Date.now(), status: 'deploying', previous: snapshot, current: [], kind: pull ? 'update' : 'rebuild',
  });
  const rolling = process.env.ROLLOUT_ONE_BY_ONE === 'true';
  const waitSec = Math.max(5, Number(process.env.ROLLOUT_WAIT_TIMEOUT_SEC || 120));
  const { cmds, services } = rolling
    ? await rolloutCommandsFor(project, spec, { pull, waitSec })
    : { cmds: commandsFor(project, spec, { pull }), services: [] };
  const kind = promoteFrom ? 'promote' : pull ? 'update' : 'rebuild';
  const sourceDigest = promoteFrom ? deployStore.get(promoteFrom)?.current?.[0]?.digest || null : null;
  const job = trackedJob(project, cmds, {
    kind, target: project, locks: [project],
    detail: promoteFrom
      ? `promoted from ${promoteFrom}${sourceDigest ? `@${String(sourceDigest).slice(0, 19)}` : ''}`
      : rolling && services.length > 1
      ? `rolling: ${services.join(' → ')}${snapshot.length ? ` · previous: ${snapshot.map((s) => `${s.ref}${s.digest ? `@${String(s.digest).slice(0, 19)}` : ''}`).join(', ')}` : ''}`
      : (snapshot.length ? `previous: ${snapshot.map((s) => `${s.ref}${s.digest ? `@${String(s.digest).slice(0, 19)}` : ''}`).join(', ')}` : null),
  });
  rescanAfter(job.jobId, project, scannedBefore).catch(() => {});
  healthGateAfter(job.jobId, project, snapshot, job.actionId, rolling).catch(() => {});
  if (patches.os.length) repatchAfter(job.jobId, project, patches.os).catch(() => {});
  return job;
}

// Applied OS patches that belong to this project's containers. App patches are reported separately.
function patchesForItems(items) {
  const ids = new Set(items.map((c) => c.ImageID));
  const os = [];
  const app = [];
  for (const [key, e] of Object.entries(applied)) {
    if (!e) continue;
    const tagIds = Object.values(e.tags || {});
    const affects = ids.has(key) || ids.has(e.patchedId) || tagIds.some((id) => ids.has(id));
    if (!affects) continue;
    if (e.source === 'app') app.push(Object.keys(e.tags || {})[0] || key.slice(7, 19));
    else {
      os.push({
        key, tags: e.tags || {}, patchedId: e.patchedId,
        plan: patcher.get(key)?.plan || null,
      });
    }
  }
  return { os, app };
}

// Wait for an update/rebuild job, then patch the new upstream image and switch back to it, so
// updating a patched OS-patched project keeps the patch without a manual revert/update/patch.
async function repatchAfter(jobId, project, records) {
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000).unref());
    let job;
    try { job = jobStatus(jobId); } catch { return; }
    if (job.status === 'running') continue;
    if (job.status !== 'done') return;
    break;
  }
  let targets;
  try {
    targets = (await imageTargets(true)).filter((t) => t.users.some((u) => u.project === project));
  } catch { return; }
  for (const rec of records) {
    delete applied[rec.key];
    patcher.forget(rec.key);
    saveApplied();
    removeBackups(rec.tags || {}).catch(() => {});
    const refs = Object.keys(rec.tags || {});
    const target = targets.find((t) => refs.some((ref) => t.refs.includes(ref) || t.tags.includes(ref)));
    const ref = refs[0];
    if (!target || !ref) continue;
    const output = rec.plan?.output || patchedRefFor(ref);
    const slash = output.lastIndexOf('/');
    const colon = output.lastIndexOf(':');
    const plan = {
      ...(rec.plan || {}), ok: true,
      input: rec.plan?.input || ref,
      tag: rec.plan?.tag || (colon > slash ? output.slice(colon + 1) : patchedTag('latest')),
      output,
    };
    delete plan.copaInput; // temporary TMPDIR-prep tag from an earlier patch no longer exists
    try {
      const prepared = await preparePatchPlan(target.imageId, plan);
      await patcher.start(target.imageId, prepared, { apply: true });
      console.warn(`[patch] re-patching ${ref} after update`);
      // Patch one image at a time and wait for its switch/recreate job before the next, so two
      // images in the same compose project don't start duplicate compose jobs.
      for (;;) {
        await new Promise((r) => setTimeout(r, 2000).unref());
        const e = patcher.get(target.imageId);
        if (!e) break;
        if (['queued', 'running'].includes(e.status)) continue;
        // A failed copa run never reaches apply; don't wait forever for applyDone.
        if (e.status === 'done' && e.apply && !e.applyDone && !e.applyError) continue;
        if (e.status === 'done' && e.applyJobId) {
          try { if (jobStatus(e.applyJobId).status === 'running') continue; } catch { /* job gone */ }
        }
        break;
      }
    } catch (e) {
      console.error(`[patch] re-patch after update failed for ${ref}: ${e.message}`);
    }
  }
}

export const getJob = async (id) => jobStatus(id);

configureJobs({ dataDir: process.env.DATA_DIR || '/data' });

// ---- security -------------------------------------------------------------

const dataDir = process.env.DATA_DIR || '/data';
const actionLog = createActionLog({ dataDir });
const backupStore = createBackupStore({ dataDir });
const deployStore = createDeployStore({ dataDir });
const projectLocks = createProjectLocks();
const notify = createNotifier();
const scanner = createScanner();

// Start a job and record its lifecycle in the recent-actions history.
function trackedJob(project, cmds, { bin = 'docker', kind = 'rebuild', target = project, detail = null, locks = [] } = {}) {
  let release = null;
  try {
    if (locks.length) release = projectLocks.acquire(locks, kind);
    const action = actionLog.add({
      kind, target, detail,
      project: ['update', 'rebuild', 'promote'].includes(kind) ? project : null,
      status: 'running',
    });
    const job = startJob(project, cmds, {
      bin,
      onFinish: (finished) => {
        actionLog.update(action.id, {
          jobId: finished.id,
          status: finished.status === 'done' ? 'done' : finished.status === 'failed' ? 'failed' : finished.status,
          endedAt: finished.endedAt || Date.now(),
          error: finished.errorSummary || null,
        });
        if (finished.status === 'failed') {
          notify({ type: 'job_failed', kind, target, project: action.project, jobId: finished.id, error: finished.errorSummary });
        }
        release?.();
      },
    });
    actionLog.update(action.id, { jobId: job.jobId });
    job.actionId = action.id;
    return job;
  } catch (e) {
    release?.();
    throw e;
  }
}

// Remember the image IDs behind each deploy tag before a rebuild/update, so an unhealthy deploy can
// put those tags back and recreate the containers.
async function imageDigest(imageId) {
  const info = await docker.getImage(imageId).inspect().catch(() => null);
  const repoDigest = info?.RepoDigests?.find(Boolean) || null;
  return repoDigest ? repoDigest.split('@')[1] || repoDigest : (validImageId(imageId) ? imageId : null);
}

async function captureDeploySnapshot(items) {
  const byRef = new Map();
  for (const c of items) {
    const info = await docker.getContainer(c.Id).inspect().catch(() => null);
    const ref = info?.Config?.Image;
    if (!ref || !validRef(ref) || ref.includes('@')) continue;
    if (validImageId(info?.Image) && !byRef.has(ref)) byRef.set(ref, info.Image);
  }
  const out = [];
  for (const [ref, imageId] of byRef) {
    const scan = scanner.summary(imageId);
    out.push({ ref, imageId, digest: await imageDigest(imageId), scanTotal: scan.status === 'done' ? scan.total ?? null : null });
  }
  return out;
}

// Wait for the update/rebuild job, then wait for healthchecks. On failure restore the previous
// image tags and recreate the project automatically.
async function healthGateAfter(jobId, project, snapshot, actionId = null, rollbackOnFail = false) {
  let jobStatusResult = 'done';
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000).unref());
    let job;
    try { job = jobStatus(jobId); } catch { return; }
    if (job.status === 'running') continue;
    jobStatusResult = job.status;
    if (job.status !== 'done' && !(rollbackOnFail && job.status === 'failed')) return;
    break;
  }
  if (jobStatusResult === 'failed') {
    const prevRec = deployStore.get(project);
    if (prevRec) deployStore.set(project, { ...prevRec, status: 'rolled-back', rolledBackAt: Date.now(), rollbackReason: 'rolling update failed' });
    for (const { ref, imageId } of snapshot) {
      const parts = tagParts(ref);
      if (!parts) continue;
      const img = await docker.getImage(imageId).inspect().catch(() => null);
      if (img?.Id) await docker.getImage(imageId).tag({ repo: parts.repo, tag: parts.tag }).catch(() => {});
    }
    const list = await docker.listContainers({ all: true, filters: { label: [`${PROJECT_LABEL}=${project}`] } }).catch(() => []);
    const inspections = (await Promise.all(list.map((c) => docker.getContainer(c.Id).inspect().catch(() => null)))).filter(Boolean);
    const info = inspections.find((c) => c.Config?.Labels?.[PROJECT_LABEL] === project) || inspections[0];
    const spec = composeSpec(info?.Config?.Labels || {});
    if (isRebuildable(spec)) {
      try {
        const j = trackedJob(`rollback ${project}`, [recreateCommand(project, { dir: spec.dir, files: spec.files })], {
          kind: 'rollback', target: project, locks: [project], detail: 'rolling update failed',
        });
        notify({ type: 'rollback', project, reason: 'rolling update failed', jobId: j.jobId });
      } catch { /* reported by job */ }
    }
    return;
  }
  const enabled = process.env.POLICY_REQUIRE_HEALTH_CHECK === 'true' || process.env.DEPLOY_HEALTH_CHECK !== 'false';
  const timeoutMs = Math.max(1000, Number(process.env.DEPLOY_HEALTH_TIMEOUT_SEC ?? 90) * 1000);
  const deadline = Date.now() + timeoutMs;
  let result;
  let inspections = [];
  for (;;) {
    const list = await docker.listContainers({
      all: true,
      filters: { label: [`${PROJECT_LABEL}=${project}`] },
    }).catch(() => []);
    inspections = (await Promise.all(list.map((c) => docker.getContainer(c.Id).inspect().catch(() => null)))).filter(Boolean);
    if (inspections.length) result = evaluateDeployHealth(inspections);
    else result = { status: 'unhealthy', reason: 'project has no containers after deploy' };
    if (!enabled || result.status !== 'pending') break;
    if (Date.now() >= deadline) {
      result = { status: 'unhealthy', reason: `health checks still starting after ${Math.round(timeoutMs / 1000)}s` };
      break;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  if (result.status === 'healthy') {
    const rec = deployStore.get(project);
    const current = [];
    for (const c of inspections) {
      const ref = c.Config?.Image;
      if (!ref || !validRef(ref) || ref.includes('@') || !validImageId(c.Image)) continue;
      if (current.some((x) => x.ref === ref)) continue;
      const scan = scanner.summary(c.Image);
      current.push({ ref, imageId: c.Image, digest: await imageDigest(c.Image), scanTotal: scan.status === 'done' ? scan.total ?? null : null });
    }
    if (rec) deployStore.set(project, {
      ...rec, status: 'healthy', current, at: rec.at, healthyAt: Date.now(),
      changes: buildDeployChanges(rec.previous, current),
    });
    const deployed = current.map((c) => `${c.ref}${c.digest ? `@${String(c.digest).slice(0, 19)}` : ''}`).join(', ');
    const prev = (rec?.previous || []).map((c) => `${c.ref}${c.digest ? `@${String(c.digest).slice(0, 19)}` : ''}`).join(', ');
    if (actionId) actionLog.update(actionId, { detail: `healthy${deployed ? ` · ${deployed}` : ''}${prev ? ` · previous: ${prev}` : ''}` });
    notify({ type: 'deploy_healthy', project, current, previous: rec?.previous || [] });
    return;
  }
  console.error(`[deploy] ${project} failed health gate: ${result.reason}; rolling back`);
  let restored = 0;
  for (const { ref, imageId } of snapshot) {
    const parts = tagParts(ref);
    if (!parts) continue;
    const img = await docker.getImage(imageId).inspect().catch(() => null);
    if (!img?.Id) continue;
    await docker.getImage(imageId).tag({ repo: parts.repo, tag: parts.tag }).then(() => { restored += 1; }).catch(() => {});
  }
  if (actionId) actionLog.update(actionId, { status: 'rolled-back', error: `health gate failed: ${result.reason}` });
  const prevRec = deployStore.get(project);
  if (prevRec) deployStore.set(project, { ...prevRec, status: 'rolled-back', rolledBackAt: Date.now(), rollbackReason: result.reason });
  if (!restored) {
    console.error(`[deploy] ${project}: no previous image tags to restore; recreate manually`);
    actionLog.add({
      kind: 'rollback', target: project, project, status: 'failed', at: Date.now(), endedAt: Date.now(),
      detail: `health gate failed: ${result.reason}`, error: 'no previous image tags to restore; recreate manually',
    });
    return;
  }
  const info = inspections.find((c) => c.Config?.Labels?.[PROJECT_LABEL] === project) || inspections[0];
  const spec = composeSpec(info?.Config?.Labels || {});
  if (!isRebuildable(spec)) {
    console.error(`[deploy] ${project}: previous tags restored, but compose files are not reachable; recreate manually`);
    actionLog.add({
      kind: 'rollback', target: project, project, status: 'done', at: Date.now(), endedAt: Date.now(),
      detail: `health gate failed: ${result.reason}; tags restored, recreate manually`,
      error: null,
    });
    return;
  }
  try {
    const job = trackedJob(`rollback ${project}`, [recreateCommand(project, { dir: spec.dir, files: spec.files })], {
      kind: 'rollback', target: project, locks: [project], detail: `health gate failed: ${result.reason}`,
    });
    notify({ type: 'rollback', project, reason: result.reason, jobId: job.jobId });
    if (actionId) actionLog.update(actionId, { detail: `rolled back to previous images (job ${job.jobId})` });
  } catch (e) {
    actionLog.add({
      kind: 'rollback', target: project, project, status: 'failed', at: Date.now(), endedAt: Date.now(),
      detail: `health gate failed: ${result.reason}`,
      error: explainFailure(e.message, { action: 'Rollback', fallback: e.message }),
    });
  }
}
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
    labels: im.Labels || {},
    containers: [],
    users: [],
    refs: [],
    digestPinned: false,
    staleContainers: [],
    patched: false,
    patchSource: null,
  }]));
  const tagToId = new Map();
  for (const im of images) for (const tag of im.RepoTags || []) tagToId.set(tag, im.Id);
  // If an update pulled a tag back to upstream, the applied patch is no longer on the tag: drop
  // the stale record instead of pretending the containers run the old patched copy.
  let appliedEntries;
  if (appliedInFlight) appliedEntries = Object.entries(applied);
  else {
    let changed = false;
    appliedEntries = [];
    for (const [key, e] of Object.entries(applied)) {
      const active = Object.keys(e?.tags || {}).some((ref) => tagToId.get(ref) === e.patchedId);
      if (!active) {
        const ref = Object.keys(e?.tags || {})[0] || key.slice(7, 19);
        console.warn(`[patch] ${ref} no longer points to its patched copy; clearing applied patch state`);
        delete applied[key];
        patcher.forget(key);
        changed = true;
        removeBackups(e?.tags || {}).catch(() => {});
        continue;
      }
      appliedEntries.push([key, e]);
    }
    if (changed) saveApplied();
  }
  // A patched copy is what the tag now points at; count containers whose old image ID is still
  // running under the patched copy's image, not under the original backup.
  const remap = new Map();
  const patchedIds = new Set();
  const patchSources = new Map();
  for (const [key, e] of appliedEntries) {
    if (!e?.patchedId || !validImageId(e.patchedId) || !byId.has(e.patchedId)) continue;
    patchedIds.add(e.patchedId);
    patchSources.set(e.patchedId, e.source || 'os');
    for (const id of new Set([key, ...Object.values(e.tags || {})])) {
      if (validImageId(id) && id !== e.patchedId) remap.set(id, e.patchedId);
    }
  }
  const ACTIVE_STATES = new Set(['running', 'restarting', 'paused']);
  for (const c of containers) {
    if (!ACTIVE_STATES.has(c.State)) continue;
    const mappedId = remap.get(c.ImageID) || c.ImageID;
    const t = byId.get(mappedId) || byId.get(c.ImageID);
    if (!t) continue;
    const name = (c.Names?.[0] || c.Id).replace(/^\//, '');
    t.containers.push(name);
    if (mappedId !== c.ImageID) t.staleContainers.push(name);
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
  for (const t of byId.values()) {
    const ap = appliedFor(t.imageId);
    if (!ap) continue;
    const refs = Object.keys(ap.tags || {}).filter(validRef);
    t.refs = [...refs, ...t.refs.filter((r) => !refs.includes(r))];
  }
  for (const t of byId.values()) {
    t.patched = patchedIds.has(t.imageId);
    t.patchSource = patchSources.get(t.imageId) || null;
    t.digestPinned = t.refs.some((r) => r.includes('@'));
    t.patchedReady = null;
    const ap = appliedFor(t.imageId);
    for (const ref of t.refs) {
      if (!validRef(ref) || isBackupRef(ref)) continue;
      const tag = patchedRefFor(ref);
      const id = tagToId.get(tag);
      if (id && id !== t.imageId) {
        // App-patch builds are labelled with the base image ID; accept older app builds too when
        // the tag already existed as applied and changed to a new image. Stale tags after an
        // upstream update are not labelled, so they stay "os" and are not auto-switched.
        const ready = byId.get(id);
        const labeledApp = ready?.labels?.['captain.app-patch-base'] === t.imageId;
        const rebuiltAfterApply = Boolean(ap && ap.patchedId && ap.patchedId !== id);
        t.patchedReady = { ref, tag, imageId: id, kind: labeledApp || rebuiltAfterApply ? 'app' : 'os' };
        break;
      }
    }
  }
  return [...byId.values()].filter((t) => t.containers.length);
}

const updateSummary = (u) => u && {
  status: u.status, error: u.error || null, checkedAt: u.checkedAt || null, tag: u.tag,
  inRegistry: u.inRegistry ?? null, newerBuild: u.newerBuild ?? false, candidates: u.candidates || {},
  tagsError: u.tagsError || null,
};

const patchResultSummary = (e) => e && {
  status: e.status, output: e.plan.output, jobId: e.jobId, error: e.error || null, startedAt: e.startedAt || null,
  autoApply: Boolean(e.apply), applyDone: Boolean(e.applyDone), applyError: e.applyError || null, applyJobId: e.applyJobId || null,
  applyManual: e.applyManual || [], applyStandalone: e.applyStandalone || [], applyBlocked: e.applyBlocked || [],
  appPatch: e.appPatch ? { status: e.appPatch.status, output: e.appPatch.output || null, applyJobId: e.appPatch.applyJobId || null } : null,
  appPatchError: e.appPatchError || null,
};

export async function securityStatus() {
  return { ...(await scanner.info()), ...scanner.busy(), checkingUpdates: updates.busy() };
}

/** Per-image scan, update and patch progress, from the in-memory maps (no Docker calls). */
export function securityProgress() {
  const scans = scanner.progress();
  const checks = updates.progress();
  const patches = patcher.progress();
  const appPatches = appPatcher.progress();
  const images = {};
  for (const id of new Set([...Object.keys(scans), ...Object.keys(checks), ...Object.keys(patches), ...Object.keys(appPatches)])) {
    images[id] = {
      ...(scans[id] || {}),
      ...(checks[id] ? { update: updateSummary(checks[id]) } : {}),
      ...(patches[id] ? { patch: patches[id] } : {}),
      ...(!patches[id] && appPatches[id] ? { patch: appPatches[id] } : {}),
    };
  }
  return { images };
}

export async function securityImages() {
  const [targets, containers, tool, info] = await Promise.all([
    imageTargets(), listContainers(), copaStatus(), scanner.info(),
  ]);
  const byName = new Map(containers.map((c) => [c.name, c]));
  const ids = new Set(targets.map((t) => t.imageId));
  scanner.forget(new Set([...ids, ...patcher.patchedIds(), ...appPatcher.patchedIds(), ...appliedBackupIds()]));
  updates.forget(ids);
  // Images that came into use without a scan (a patched copy, an updated tag) are scanned right
  // away, so switching to them shows results without a manual Scan click.
  if (info.available) {
    for (const t of targets) {
      if (scanner.summary(t.imageId).status === 'never') scanner.scan(t.imageId, { lineage: t.containers });
    }
  }
  return targets
    .map(({ users, digests, refs, staleContainers, ...t }) => {
      const ref = refs[0] || null;
      const scan = scanner.summary(t.imageId);
      const e = patcher.get(t.imageId) || appPatcher.get(t.imageId);
      const upd = updates.get(t.imageId);
      const appliedEntry = appliedFor(t.imageId);
      const i = {
        ...t, ref, ...scan, pendingRecreate: staleContainers, update: updateSummary(upd),
        patchState: patchState(appliedEntry, upd, { maxAgeDays: PATCH_MAX_AGE_DAYS }),
        patch: {
          available: tool.available, reason: tool.available ? null : tool.reason,
          plan: patchPlan({ ref, scan }),
          result: patchResultSummary(e),
        },
        backup: Boolean(applied[t.imageId] && applied[t.imageId].patchedId !== t.imageId),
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
const composeBlockReason = (spec) => {
  if (!spec?.dir) return 'container has no compose project labels';
  if (!fs.existsSync(spec.dir)) return `compose directory ${spec.dir} is not available inside Captain (mount it at the same path)`;
  const missing = (spec.files || []).filter((f) => !fs.existsSync(f));
  if (missing.length) return `compose file ${missing.join(', ')} is not available inside Captain`;
  return 'compose project is not rebuildable from Captain';
};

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
    const rebuildable = isRebuildable(u.spec);
    const p = projects.get(u.project) || {
      project: u.project, services: [], containers: [], self: false,
      rebuildable, dir: u.spec?.dir || null, files: u.spec?.files || [],
      reason: rebuildable ? null : composeBlockReason(u.spec),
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
  const targets = await imageTargets();
  const target = targets.find((t) => t.imageId === imageId);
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
  const apEntry = appliedEntryFor(imageId);
  const ap = apEntry?.entry || null;
  let appliedOut = null;
  if (ap) {
    const backupIds = [...new Set(Object.values(ap.tags || {}).filter(validImageId))];
    let original = ap.original || backupSnapshot(backupIds);
    if (original && !ap.original) { ap.original = original; saveApplied(); }
    if (!original && backupIds.length) {
      let id = backupIds[0];
      for (const candidate of backupIds) {
        if ((await docker.getImage(candidate).inspect().catch(() => null))?.Id) { id = candidate; break; }
      }
      let s = scanner.summary(id);
      if (s.status === 'never' && (await scanner.info()).available) {
        scanner.scan(id);
        s = scanner.summary(id);
      }
      original = { imageId: id, total: null, fixable: null, counts: null, scannedAt: null, status: s.status || 'never' };
    }
    const backupSet = new Set(backupIds);
    const unrecreated = target?.staleContainers?.length
      ? target.staleContainers
      : targets.filter((t) => backupSet.has(t.imageId)).flatMap((t) => t.containers);
    appliedOut = {
      source: ap.source, patchedId: ap.patchedId, tags: Object.keys(ap.tags || {}), at: ap.at,
      isBackup: ap.patchedId !== imageId, original, unrecreated,
      ...patchState(ap, updates.get(imageId), { maxAgeDays: PATCH_MAX_AGE_DAYS }),
    };
  }
  return {
    ...rest,
    scanned: Boolean(detail),
    patch: await patchInfo(apEntry?.key || imageId, target?.refs[0] || null, detail ? rest : null, detail ? keys : null),
    packages: packagesStored ? rest.packages : packageFixes(rest.vulns),
    packagesStale: Boolean(detail) && !packagesStored,
    applied: appliedOut,
    patchedReady: target?.patchedReady || null,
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

const removePrepImage = (input) => docker.getImage(input).remove().catch(() => {});

// Some images set TMPDIR to a directory only created at runtime (LinuxServer Plex uses
// /run/plex-temp), so package post-install scripts fail inside a patch build. Make a temporary
// tagged base image with that directory present, and clean it up when the patch finishes.
async function preparePatchPlan(imageId, plan) {
  if (!plan.ok) return plan;
  const img = await docker.getImage(imageId).inspect().catch(() => null);
  const tmpdir = tmpdirFix(img?.Config?.Env);
  if (!tmpdir) return plan;
  if (/[\r\n\s]/.test(plan.input)) throw httpError(409, 'image reference cannot be used for patching');
  const { name, tag } = parseRef(plan.input);
  const prepInput = `${name}:${patchedTag(tag)}`.replace(/-patched$/, '-copa-prep');
  if (prepInput === plan.input) return plan;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-patch-'));
  try {
    fs.writeFileSync(path.join(dir, 'Dockerfile'), `FROM ${plan.input}\nRUN mkdir -p '${tmpdir}'\n`);
    await new Promise((resolve, reject) => {
      execFile('docker', [
        'build', '--pull=false', '--network=none', '--progress=plain',
        '-t', prepInput, '-f', path.join(dir, 'Dockerfile'), dir,
      ], {
        env: {
          PATH: process.env.PATH, HOME: '/tmp',
          DOCKER_HOST: `unix://${process.env.DOCKER_SOCKET || '/var/run/docker.sock'}`,
        },
        timeout: 120_000, maxBuffer: 4 * 1024 * 1024,
      }, (e, stdout, stderr) => {
        if (!e) return resolve();
        reject(httpError(409, explainFailure(stderr || stdout || e.message, { action: 'Preparing image for patching', fallback: e.message })));
      });
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { ...plan, copaInput: prepInput };
}

const patcher = createPatcher({
  start: async (plan) => {
    const { addr } = await copaStatus();
    return trackedJob(`patch ${plan.output}`, [copaArgs(plan, { addr })], {
      bin: 'copa', kind: 'patch', target: plan.output,
    }).jobId;
  },
  jobStatus: (id) => jobStatus(id),
  resolve: async (ref) => (await docker.getImage(ref).inspect()).Id,
  scan: (id) => scanner.scan(id),
  onDone: async (imageId, entry) => {
    const r = await securityApplyPatch({ imageId, source: 'os' });
    entry.applyJobId = r.jobId || null;
    entry.applyManual = r.manual || [];
    entry.applyStandalone = r.standalone || [];
    entry.applyBlocked = r.blocked || [];
    // Wait for the recreate so the next image in the same project doesn't hit the project lock.
    let switched = true;
    if (entry.apply && entry.applyJobId) {
      try { await awaitJob(entry.applyJobId); } catch { switched = false; }
    }
    if (switched) await chainAppPatch(imageId, entry);
  },
  cleanup: async (plan) => { if (plan?.copaInput) await removePrepImage(plan.copaInput); },
  dataDir,
});

async function patchInfo(imageId, ref, summary, keys) {
  const tool = await copaStatus();
  const e = patcher.get(imageId);
  let patchedId = e?.patchedId || null;
  if (e?.status === 'done' && e.plan?.output) {
    // The single patched tag may have been built again (e.g. an app patch on top); follow the tag.
    const cur = await docker.getImage(e.plan.output).inspect().catch(() => null);
    if (cur?.Id) patchedId = cur.Id;
  }
  // If Captain restarted after a patch finished but before its scan was saved, scan it again.
  if (e?.status === 'done' && validImageId(patchedId) && !scanner.detail(patchedId)) scanner.scan(patchedId);
  let result = null;
  if (e) {
    const done = patchedId ? scanner.detail(patchedId) : null;
    result = {
      ...patchResultSummary(e),
      scan: done && { status: done.status, counts: done.counts || null, total: done.total ?? null, error: done.error || null },
      ...(done?.status === 'done' && keys ? diffScans(keys, done.keys || []) : {}),
    };
    const jobExists = async (id) => { try { await jobStatus(id); return true; } catch { return false; } };
    if (result.jobId) result.jobAvailable = await jobExists(result.jobId);
    if (result.applyJobId) result.applyJobAvailable = await jobExists(result.applyJobId);
  }
  return { available: tool.available, reason: tool.available ? null : tool.reason, plan: patchPlan({ ref, scan: summary }), result };
}

/**
 * Patch an image's system packages with copa into <tag>-patched, then scan the result.
 * With `all`, queue every scanned image with fixable system packages that isn't patched yet.
 */
export async function securityPatch({ imageId, all = false, apply = false } = {}) {
  if (all) {
    assertDiskSpace('patch images');
    const tool = await copaStatus();
    if (!tool.available) throw httpError(409, tool.reason);
    const targets = await imageTargets();
    const items = [];
    const appItems = [];
    const retries = [];
    for (const t of targets) {
      if (t.users.length && t.users.every((u) => u.self)) continue;
      // A switch that was rolled back leaves a "done" patch with no applied record; forget it so
      // this image is patched again instead of skipped.
      const pe = patcher.get(t.imageId);
      if (pe?.status === 'done' && pe.apply && pe.applyDone && !appliedFor(t.imageId)) patcher.forget(t.imageId);
      const ae = appPatcher.get(t.imageId);
      if (ae?.status === 'done' && ae.apply && ae.applyDone && !appliedFor(t.imageId)) appPatcher.forget(t.imageId);
      if (['queued', 'running', 'done'].includes(patcher.get(t.imageId)?.status)) continue;
      let plan = patchPlan({ ref: t.refs[0] || null, scan: scanner.summary(t.imageId) });
      if (plan.ok) {
        plan = await preparePatchPlan(t.imageId, plan);
        items.push({ imageId: t.imageId, plan, apply });
      } else if (!appPatcher.get(t.imageId)?.status) {
        const app = await appPatchPlan(t.imageId);
        if (app) appItems.push({ imageId: t.imageId, plan: app, apply: true });
      }
    }
    for (const t of targets) {
      const e = patcher.get(t.imageId);
      if (e?.status === 'done' && e.apply && !e.applyDone) retries.push({ imageId: t.imageId, source: 'os', entry: e });
      const a = appPatcher.get(t.imageId);
      if (a?.status === 'done' && a.apply && !a.applyDone) retries.push({ imageId: t.imageId, source: 'app', entry: a });
    }
    const queued = patcher.startAll(items);
    const appQueued = appPatcher.startAll(appItems);
    if (retries.length) reapplyFailedSwitches(retries).catch(() => {});
    return { queued: queued + appQueued, osQueued: queued, appQueued, reapplied: retries.length };
  }
  if (!validImageId(imageId)) throw httpError(400, 'bad image id');
  const target = (await imageTargets()).find((t) => t.imageId === imageId);
  if (!target) throw httpError(404, 'image is not used by any container');
  let plan = patchPlan({ ref: target.refs[0] || null, scan: scanner.detail(imageId) });
  if (!plan.ok) throw httpError(409, plan.reason);
  const tool = await copaStatus();
  if (!tool.available) throw httpError(409, tool.reason);
  assertDiskSpace('patch this image');
  plan = await preparePatchPlan(imageId, plan);
  try {
    return await patcher.start(imageId, plan, { apply });
  } catch (e) {
    if (plan.copaInput) await removePrepImage(plan.copaInput);
    throw httpError(e.status || 500, explainFailure(e.message, { action: 'Starting patch', fallback: e.message }));
  }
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
let appliedInFlight = 0;

const appliedEntryFor = (imageId) => {
  if (applied[imageId]) return { key: imageId, entry: applied[imageId] };
  const key = Object.keys(applied).find((k) => applied[k].patchedId === imageId);
  return key ? { key, entry: applied[key] } : null;
};
const appliedFor = (imageId) => appliedEntryFor(imageId)?.entry || null;

function appliedBackupIds() {
  return new Set(Object.values(applied).flatMap((e) => Object.values(e.tags || {}).filter(validImageId)));
}

// ---- app patches (build + apply) ----------------------------------------
// App-library fixes (npm/pip/composer/…) can't be patched by copa; a patched copy is built with
// `docker build` instead. `chainAppPatch` stacks it on top of an OS patch so one Patch click fixes
// system packages and app libraries together, and `appPatcher` handles images with only app fixes.

function appPatchCommands(detail) {
  return (detail?.packages || [])
    .filter((p) => p.kind === 'app' && p.upgrade?.command)
    .map((p) => p.upgrade.command);
}

// The docker build command that turns `baseRef` into the app-patched copy, tagged <tag>-patched.
function appPatchBuild(plan) {
  return ['build', '--pull=false', '--progress=plain', '--label', `captain.app-patch-base=${plan.baseId}`,
    '-t', plan.output, '-f', path.join(plan.dir, 'Dockerfile'), plan.dir];
}

function writeAppPatchDockerfile(plan, baseRef, commands) {
  plan.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-app-patch-'));
  fs.writeFileSync(path.join(plan.dir, 'Dockerfile'), ['FROM ' + baseRef, ...commands.map((c) => `RUN ${c}`)].join('\n'));
  return plan;
}

async function awaitJob(jobId) {
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000).unref());
    let job;
    try { job = jobStatus(jobId); } catch { throw httpError(500, 'the job was lost'); }
    if (job.status === 'running') continue;
    if (job.status === 'done') return job;
    throw httpError(409, explainFailure(job.output || '', { action: 'app patch', fallback: 'see the log' }));
  }
}

// After an OS patch switched an image, build the app-patched copy on top of it and switch again.
async function chainAppPatch(imageId, entry) {
  if (!entry.apply || !entry.patchedId) return;
  const commands = appPatchCommands(scanner.detail(imageId));
  if (!commands.length) return;
  const baseRef = entry.plan?.output;
  if (!baseRef) return;
  const plan = { output: baseRef, baseId: entry.patchedId, dir: null };
  entry.appPatch = { status: 'running', output: baseRef, applyJobId: null };
  appliedInFlight += 1;
  try {
    writeAppPatchDockerfile(plan, baseRef, commands);
    const job = trackedJob(`app patch ${baseRef}`, [appPatchBuild(plan)], {
      kind: 'patch', target: baseRef, detail: 'app',
    });
    await awaitJob(job.jobId);
    const applied = await securityApplyPatch({ imageId: entry.patchedId, source: 'app' });
    entry.appPatch = {
      status: 'done', output: baseRef, applyJobId: applied.jobId || null,
      applyManual: applied.manual || [], applyStandalone: applied.standalone || [], applyBlocked: applied.blocked || [],
    };
  } catch (e) {
    entry.appPatchError = e.message || 'app patch failed';
    entry.appPatch.status = 'failed';
  } finally {
    appliedInFlight -= 1;
    if (plan.dir) fs.rmSync(plan.dir, { recursive: true, force: true });
  }
}

// An app-only patch plan (no system package fix, but app libraries can be upgraded in a build).
async function appPatchPlan(imageId) {
  const detail = scanner.detail(imageId);
  const commands = appPatchCommands(detail);
  if (!commands.length) return null;
  const target = (await imageTargets(true)).find((t) => t.imageId === imageId);
  if (!target) return null;
  if (target.users.length && target.users.every((u) => u.self)) return null;
  const ref = target.refs[0] || target.tags[0] || null;
  if (!ref || !validRef(ref) || ref.includes('@')) return null;
  const base = await docker.getImage(imageId).inspect().catch(() => null);
  if (!base?.Id) return null;
  const plan = { output: patchedRefFor(ref), baseId: imageId, dir: null };
  writeAppPatchDockerfile(plan, ref, commands);
  return plan;
}

const appPatcher = createPatcher({
  start: async (plan) => {
    return trackedJob(`app patch ${plan.output}`, [appPatchBuild(plan)], {
      kind: 'patch', target: plan.output, detail: 'app',
    }).jobId;
  },
  jobStatus: (id) => jobStatus(id),
  resolve: async (ref) => (await docker.getImage(ref).inspect()).Id,
  scan: (id) => scanner.scan(id),
  onDone: async (imageId, entry) => {
    const r = await securityApplyPatch({ imageId, source: 'app' });
    entry.applyJobId = r.jobId || null;
    entry.applyManual = r.manual || [];
    entry.applyStandalone = r.standalone || [];
    entry.applyBlocked = r.blocked || [];
  },
  cleanup: async (plan) => { if (plan?.dir) fs.rmSync(plan.dir, { recursive: true, force: true }); },
  dataDir,
  file: 'app-patches.json',
});

// Re-apply switches whose patch finished but whose recreate was rejected (e.g. a project-lock
// conflict), one at a time so two images in the same project don't clash again.
async function reapplyFailedSwitches(items) {
  for (const { imageId, source, entry } of items) {
    entry.applyError = null;
    try {
      const r = await securityApplyPatch({ imageId, source });
      entry.applyJobId = r.jobId || null;
      entry.applyManual = r.manual || [];
      entry.applyStandalone = r.standalone || [];
      entry.applyBlocked = r.blocked || [];
      if (r.jobId) {
        try { await awaitJob(r.jobId); } catch { entry.applyError = 'recreate failed'; continue; }
      }
      entry.applyError = null;
      entry.applyDone = true;
    } catch (e) {
      entry.applyError = e.message || 'switch failed';
    }
  }
}

// Counts of an original backup image, for the "Original backup: N findings (not counted)" note.
// A tiny snapshot is kept on the applied record so it survives scan cleanup and restarts.
function backupSnapshot(ids = []) {
  for (const id of ids) {
    if (!validImageId(id)) continue;
    const s = scanner.summary(id);
    if (s.status === 'done' && s.counts) {
      return { imageId: id, total: s.total ?? 0, fixable: s.fixable ?? 0, counts: s.counts, scannedAt: s.scannedAt || null };
    }
  }
  return null;
}

// Split an image reference into the repo and tag Docker's tagging API needs; null for a digest.
const tagParts = (ref) => {
  if (!validRef(ref) || ref.includes('@')) return null;
  const slash = ref.lastIndexOf('/');
  const colon = ref.lastIndexOf(':');
  if (colon <= slash) return { repo: ref, tag: 'latest' };
  return { repo: ref.slice(0, colon), tag: ref.slice(colon + 1) };
};

// Matches the tag the web UI builds for the one patched copy: <name>:<tag>-patched (same tag as
// copa's system patch). Patching again replaces/updates this single patched version.
const patchedRefFor = patchedRef;

// Keep the image a switch replaced tagged as <tag>-original, so it doesn't show up as a dangling
// image while it is still needed for Revert. Cleanup hides these IDs while the switch is active.
const backupRef = (ref) => {
  const parts = tagParts(ref);
  if (!parts) return null;
  return `${parts.repo}:${parts.tag.slice(0, 119)}-original`;
};
const isBackupRef = (ref) => Object.values(applied)
  .some((e) => Object.keys(e.tags || {}).some((k) => backupRef(k) === ref));
const tagBackup = async (ref, prevId) => {
  const backup = backupRef(ref);
  const parts = backup && tagParts(backup);
  if (!parts || !validImageId(prevId)) return false;
  const img = await docker.getImage(prevId).inspect().catch(() => null);
  if (!img?.Id) return false;
  await docker.getImage(prevId).tag({ repo: parts.repo, tag: parts.tag }).catch(() => {});
  return true;
};
const removeBackup = async (ref) => {
  const backup = backupRef(ref);
  if (backup) await docker.getImage(backup).remove().catch(() => {});
};
const removeBackups = async (tags) => {
  for (const ref of Object.keys(tags || {})) await removeBackup(ref);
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

// Existing installs stored replaced images as dangling IDs; give them their backup tags on start
// and backfill their finding counts when the old scan result is still around.
(async () => {
  let changed = false;
  for (const e of Object.values(applied)) {
    for (const [ref, prevId] of Object.entries(e.tags || {})) {
      if (await tagBackup(ref, prevId)) changed = true;
    }
    if (!e.original) {
      const snap = backupSnapshot(Object.values(e.tags || {}));
      if (snap) { e.original = snap; changed = true; }
    }
  }
  if (changed) saveApplied();
})().catch(() => {});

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
      if (job.status === 'failed') {
        const tail = String(job.output || '').trim().split('\n').slice(-3).join(' | ');
        console.error(`[patch] recreating containers for ${imageId.slice(7, 19)} failed; reverting tags${tail ? `: ${tail}` : ''}`);
      }
      const e = applied[imageId];
      delete applied[imageId];
      saveApplied();
      // Forget the patch result too, so "Patch all" re-patches instead of skipping a rolled-back switch.
      patcher.forget(imageId);
      appPatcher.forget(imageId);
      if (!e) return;
      await restoreTags(e.tags);
      await removeBackups(e.tags);
      if (cmds.length) {
        try {
          trackedJob(`restore original image for ${imageId.slice(7, 19)}`, cmds, {
            kind: 'rollback', target: imageId.slice(7, 19),
          });
        } catch { /* nothing more to do */ }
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
async function applyPatchNow({ imageId, source = 'os' } = {}) {
  if (!validImageId(imageId)) throw httpError(400, 'bad image id');
  const target = (await imageTargets(true)).find((t) => t.imageId === imageId);
  if (!target) throw httpError(404, 'image is not used by any container');
  if (target.users.length && target.users.every((u) => u.self)) {
    throw httpError(409, "Captain can't switch its own image: rebuild it with the install script or docker compose.");
  }
  const existing = appliedEntryFor(imageId);
  const key = existing?.key || imageId;
  let patchedId = null;
  const deployRefs = [...new Set([...target.refs, ...target.tags])].filter((ref) => !isBackupRef(ref));
  if (source === 'app') {
    for (const ref of deployRefs) {
      if (!validRef(ref)) continue;
      const img = await docker.getImage(patchedRefFor(ref)).inspect().catch(() => null);
      if (img?.Id) { patchedId = img.Id; break; }
    }
    if (!patchedId) throw httpError(409, 'No <tag>-patched image in Docker: build it first with the one-line command.');
  } else {
    const e = patcher.get(key);
    if (e?.status !== 'done' || !validImageId(e.patchedId)) throw httpError(409, 'Patch the image first.');
    // Follow the single patched tag in case an app patch build updated it after copa ran.
    const cur = await docker.getImage(e.plan.output).inspect().catch(() => null);
    patchedId = cur?.Id || e.patchedId;
  }
  const present = await docker.getImage(patchedId).inspect().catch(() => null);
  if (!present?.Id) throw httpError(409, 'The patched image is no longer in Docker.');
  const before = existing?.entry || null;
  const tags = { ...(before?.tags || {}) };
  const tagged = [];
  for (const ref of deployRefs) {
    const parts = tagParts(ref);
    if (!parts) continue;
    const cur = await docker.getImage(ref).inspect().catch(() => null);
    if (cur?.Id && cur.Id !== patchedId && !tags[ref]) tags[ref] = cur.Id;
    if (tags[ref]) await tagBackup(ref, tags[ref]);
    await docker.getImage(patchedId).tag({ repo: parts.repo, tag: parts.tag });
    tagged.push(ref);
  }
  if (!tagged.length) throw httpError(409, 'The containers run by digest, so retagging will not change what compose uses.');
  const plan = applyPlan(target);
  const cmds = [];
  const manual = [];
  const blocked = [];
  for (const p of plan.projects) {
    if (p.self || !p.rebuildable || !p.dir || !p.files?.length) {
      manual.push(p.project);
      blocked.push({ project: p.project, reason: p.self ? 'this is Captain itself' : (p.reason || 'compose project is not rebuildable') });
      continue;
    }
    cmds.push(recreateCommand(p.project, { dir: p.dir, files: p.files }, p.services));
  }
  const projects = plan.projects.filter((p) => !p.self && p.rebuildable).map((p) => p.project);
  if (blocked.length || plan.standalone.length) {
    const why = [
      ...blocked.map((b) => `${b.project}: ${b.reason}`),
      ...(plan.standalone.length ? [`standalone: ${plan.standalone.join(', ')}`] : []),
    ];
    console.warn(`[patch] ${target.refs[0] || target.tags[0] || key.slice(7, 19)} retagged, but not recreated automatically: ${why.join('; ')}`);
  }
  let jobId = null;
  const actionTarget = target.refs[0] || target.tags[0] || imageId.slice(7, 19);
  try {
    if (cmds.length) {
      jobId = trackedJob(`use patched copy for ${actionTarget}`, cmds, {
        kind: 'apply', target: actionTarget, detail: source, locks: projects,
      }).jobId;
    } else {
      actionLog.add({
        kind: 'apply', target: actionTarget, detail: source, status: 'done', endedAt: Date.now(),
        error: null,
      });
    }
  } catch (e) {
    console.error(`[patch] could not start recreate for ${target.refs[0] || key.slice(7, 19)}; restoring tags: ${e.message}`);
    await restoreTags(tags);
    if (before) applied[key] = before; else delete applied[key];
    saveApplied();
    if (!before) await removeBackups(tags);
    else {
      for (const ref of Object.keys(tags)) {
        if (!(ref in (before.tags || {}))) await removeBackup(ref);
      }
    }
    throw httpError(e.status || 500, explainFailure(e.message, { action: 'Switching to patched copy', fallback: e.message }));
  }
  const originalIds = [...new Set(Object.values(tags).filter(validImageId))];
  const original = before?.original
    || backupSnapshot(before ? originalIds : [key, imageId, ...originalIds])
    || { imageId: originalIds[0] || key, total: null, fixable: null, counts: null, scannedAt: null };
  applied[key] = { source, patchedId, tags, projects, jobId, at: Date.now(), original };
  saveApplied();
  if ((await scanner.info()).available) scanner.scan(patchedId, { lineage: target.containers });
  if (jobId) watchFailedSwitch(jobId, key, cmds);
  return { tagged, jobId, projects, manual, standalone: plan.standalone, blocked, backups: applied[key].tags };
}

/** Undo securityApplyPatch: put the original images back on the tags and recreate the services. */
export async function securityApplyPatch(opts) {
  appliedInFlight += 1;
  try { return await applyPatchNow(opts); } finally { appliedInFlight -= 1; }
}

async function revertNow({ imageId } = {}) {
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
  await removeBackups(entry.tags);
  const target = (await imageTargets(true)).find((t) => t.imageId === imageId || t.imageId === key);
  let jobId = null;
  let projects = [];
  let manual = [];
  let standalone = [];
  let blocked = [];
  if (target) {
    const plan = applyPlan(target);
    const cmds = [];
    for (const p of plan.projects) {
      if (p.self || !p.rebuildable || !p.dir || !p.files?.length) {
        manual.push(p.project);
        blocked.push({ project: p.project, reason: p.self ? 'this is Captain itself' : (p.reason || 'compose project is not rebuildable') });
        continue;
      }
      cmds.push(recreateCommand(p.project, { dir: p.dir, files: p.files }, p.services));
    }
    projects = plan.projects.filter((p) => !p.self && p.rebuildable).map((p) => p.project);
    standalone = plan.standalone;
    const actionTarget = target.refs[0] || target.tags[0] || key.slice(7, 19);
    if (cmds.length) {
      jobId = trackedJob(`restore original image for ${actionTarget}`, cmds, {
        kind: 'revert', target: actionTarget, detail: entry.source || 'os', locks: projects,
      }).jobId;
    } else {
      actionLog.add({
        kind: 'revert', target: actionTarget, detail: entry.source || 'os', status: 'done', endedAt: Date.now(),
        error: null,
      });
    }
  }
  return { reverted, jobId, projects, manual, standalone, blocked };
}

export async function securityRevert(opts) {
  appliedInFlight += 1;
  try { return await revertNow(opts); } finally { appliedInFlight -= 1; }
}

/** Authenticated CI webhook entry point: trigger update check or update for a project/all. */
export async function securityWebhook({ action = 'check', project = null } = {}) {
  if (process.env.READ_ONLY === 'true') throw httpError(403, 'Captain is read-only');
  if (action === 'check') {
    const r = await securityUpdates({ all: true });
    return { ok: true, action, queued: r.queued };
  }
  if (action === 'update') {
    if (project) {
      const job = await startRebuild(project, { pull: true });
      return { ok: true, action, project, jobId: job.jobId };
    }
    const r = await securityUpdateAll();
    return { ok: true, action, ...r };
  }
  throw httpError(400, 'unknown webhook action (use check or update)');
}

export function securityBackup() {
  return backupStore.exportState();
}

export function securityRestore(backup) {
  if (process.env.READ_ONLY === 'true') throw httpError(403, 'Captain is read-only');
  return backupStore.restoreState(backup);
}

/** Full recent-action audit export (JSON). */
export function securityAudit() {
  const items = actionLog.list({ limit: actionLog.max }).map((a) => {
    let jobAvailable = false;
    if (a.jobId) {
      try { jobStatus(a.jobId); jobAvailable = true; } catch { jobAvailable = false; }
    }
    return { ...a, jobAvailable };
  });
  return {
    generatedAt: Date.now(),
    retention: { max: actionLog.max, maxAgeDays: actionLog.maxAgeDays },
    actions: items,
  };
}

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function securityAuditCsv() {
  const rows = [['time', 'kind', 'target', 'project', 'status', 'jobId', 'endedAt', 'detail', 'error']];
  for (const a of actionLog.list({ limit: actionLog.max })) {
    rows.push([
      new Date(a.at || 0).toISOString(), a.kind, a.target, a.project, a.status, a.jobId,
      a.endedAt ? new Date(a.endedAt).toISOString() : '', a.detail, a.error,
    ]);
  }
  return `${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

/** Policy/deployment report for automation and audits. */
export function securityReport() {
  const actions = actionLog.list({ limit: actionLog.max });
  const byKind = {};
  const byStatus = {};
  for (const a of actions) {
    byKind[a.kind] = (byKind[a.kind] || 0) + 1;
    byStatus[a.status] = (byStatus[a.status] || 0) + 1;
  }
  return {
    generatedAt: Date.now(),
    policies: {
      ...deployPolicy(),
      maintenanceWindow: process.env.MAINTENANCE_WINDOW || null,
      rolloutOneByOne: process.env.ROLLOUT_ONE_BY_ONE === 'true',
      minFreeDiskMb: Number(process.env.MIN_FREE_DISK_MB ?? 2048),
      patchMaxAgeDays: PATCH_MAX_AGE_DAYS,
    },
    deploys: deployStore.list().map((d) => ({
      project: d.project, status: d.status, at: d.at, healthyAt: d.healthyAt || null,
      previous: (d.previous || []).map((x) => ({ ref: x.ref, digest: x.digest || null })),
      current: (d.current || []).map((x) => ({ ref: x.ref, digest: x.digest || null })),
    })),
    actions: { total: actions.length, byKind, byStatus },
  };
}

/** Recent update/patch/apply/revert/rollback/cleanup actions, with log availability and retention. */
export function securityActions() {
  const items = actionLog.list({ limit: 50 }).map((a) => {
    let jobAvailable = false;
    if (a.jobId) {
      try { jobStatus(a.jobId); jobAvailable = true; } catch { jobAvailable = false; }
    }
    return { ...a, jobAvailable };
  });
  const scanOf = (id) => scanner.summary(id);
  const deploys = deployStore.list().map((d) => ({
    ...d,
    changes: buildDeployChanges(d.previous || [], d.current || [], scanOf),
  }));
  return { items, deploys, retention: { max: actionLog.max, maxAgeDays: actionLog.maxAgeDays } };
}

/** Promote a healthy staging project deploy to a project in another environment. */
export async function promoteProject(project, { to } = {}) {
  if (!validProjectName(project) || !validProjectName(to)) throw httpError(400, 'bad project name');
  if (project === to) throw httpError(400, 'source and target must differ');
  const src = deployStore.get(project);
  if (!src || src.status !== 'healthy' || !src.current?.length) {
    throw httpError(409, 'Source project has no healthy deploy to promote.');
  }
  const srcEnv = environmentOf(project);
  const dstEnv = environmentOf(to);
  if (!srcEnv || !dstEnv) throw httpError(409, 'Set CAPTAIN_ENVIRONMENTS labels for both source and target projects.');
  if (srcEnv === dstEnv) throw httpError(409, 'Promotion requires source and target in different environments.');
  const job = await startRebuild(to, { pull: true, promoteFrom: project });
  return {
    jobId: job.jobId, from: project, to,
    sourceDigests: (src.current || []).map((c) => ({ ref: c.ref, digest: c.digest || null })),
  };
}

/** Manually roll a project back to the image tags recorded before its last deploy. */
export async function rollbackProject(project) {
  if (!validProjectName(project)) throw httpError(400, 'bad project name');
  const rec = deployStore.get(project);
  if (!rec?.previous?.length) throw httpError(409, 'No previous deploy is recorded for this project.');
  if (rec.status === 'rolled-back') throw httpError(409, 'This project is already rolled back to the previous deploy.');
  const items = await docker.listContainers({
    all: true,
    filters: { label: [`${PROJECT_LABEL}=${project}`] },
  });
  if (!items.length) throw httpError(404, 'project not found');
  if (items.some((c) => isSelf(c.Id))) throw httpError(409, "Captain can't roll itself back.");
  const spec = composeSpec(items[0].Labels);
  if (!isRebuildable(spec)) {
    throw httpError(409, `Compose files are not reachable from Captain. Mount ${spec?.dir ?? 'the project folder'} at the same path (read-only is fine).`);
  }
  assertDiskSpace('roll back this project');
  let restored = 0;
  for (const { ref, imageId } of rec.previous) {
    const parts = tagParts(ref);
    if (!parts) continue;
    const img = await docker.getImage(imageId).inspect().catch(() => null);
    if (!img?.Id) continue;
    await docker.getImage(imageId).tag({ repo: parts.repo, tag: parts.tag }).then(() => { restored += 1; }).catch(() => {});
  }
  if (!restored) throw httpError(409, 'The previous images are no longer in Docker; recreate this project manually.');
  const prev = rec.previous[0];
  const job = trackedJob(`rollback ${project}`, [recreateCommand(project, { dir: spec.dir, files: spec.files })], {
    kind: 'rollback', target: project, locks: [project],
    detail: `manual rollback${prev?.digest ? ` to ${String(prev.digest).slice(0, 19)}` : ''}`,
  });
  deployStore.set(project, { ...rec, status: 'rolled-back', rolledBackAt: Date.now(), rollbackJobId: job.jobId });
  return { jobId: job.jobId, restored };
}

/** Compose project/service -> image repository catalog with update policy and deploy state. */
export async function securityCatalog() {
  const [targets, auto] = await Promise.all([imageTargets(), autoUpdater.overview()]);
  const autoOf = new Map((auto.projects || []).map((p) => [p.project, p]));
  const projects = new Map();
  for (const t of targets) {
    const ref = t.refs[0] || t.tags[0] || null;
    const update = updateSummary(updates.get(t.imageId));
    const ap = appliedFor(t.imageId);
    const scan = scanner.summary(t.imageId);
    for (const u of t.users) {
      if (!u.project) continue;
      const p = projects.get(u.project) || { project: u.project, images: [], services: [] };
      if (ref && !p.images.includes(ref)) p.images.push(ref);
      const service = u.service || '(no service label)';
      if (!p.services.some((s) => s.service === service && s.container === u.name)) {
        p.services.push({
          service: u.service || null,
          container: u.name,
          ref,
          imageId: t.imageId,
          digest: t.digests?.[0] || null,
          update: update && update.status === 'done'
            ? { newerBuild: Boolean(update.newerBuild), candidates: update.candidates || {} }
            : null,
          patch: ap ? { source: ap.source || 'os', patchedId: ap.patchedId } : null,
          scan: scan.status === 'done' ? { total: scan.total ?? 0, fixable: scan.fixable ?? 0 } : null,
        });
      }
      projects.set(u.project, p);
    }
  }
  return {
    projects: [...projects.values()].map((p) => ({
      ...p,
      auto: Boolean(autoOf.get(p.project)?.auto),
      eligible: autoOf.get(p.project)?.eligible ?? false,
      patched: p.services.some((s) => s.patch),
      rolling: process.env.ROLLOUT_ONE_BY_ONE === 'true',
      environment: environmentOf(p.project),
      deploy: deployStore.get(p.project),
    })).sort((a, b) => a.project.localeCompare(b.project)),
    policies: {
      ...deployPolicy(),
      maintenanceWindow: auto.maintenanceWindow || null,
      healthCheck: process.env.POLICY_REQUIRE_HEALTH_CHECK === 'true' || process.env.DEPLOY_HEALTH_CHECK !== 'false',
      healthTimeoutSec: Number(process.env.DEPLOY_HEALTH_TIMEOUT_SEC ?? 90),
      rolloutOneByOne: process.env.ROLLOUT_ONE_BY_ONE === 'true',
      rolloutWaitSec: Number(process.env.ROLLOUT_WAIT_TIMEOUT_SEC || 120),
      environments: Object.fromEntries(parseEnvironments()),
    },
  };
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
  requireDigestPin: deployPolicy().requireDigestPin,
  canAutoRun: () => !deployPolicy().requireApproval,
});
autoUpdater.start();

export async function securityAutoUpdate() {
  const o = await autoUpdater.overview();
  return { ...o, policy: deployPolicy() };
}
export const securityAutoUpdateConfigure = async (body) => autoUpdater.configure(body);
export const securityAutoUpdateApprove = (id) => autoUpdater.approve(id);
export const securityAutoUpdateDismiss = (id) => autoUpdater.dismiss(id);
export const securityUpdateAll = () => autoUpdater.updateAll();

// A labelled app-patch image built from a terminal is detected and retagged/recreated even if no
// browser tab is open. One attempt per image/tag pair; failures stay visible for manual retry.
const appPatchTried = new Set();
const appPatchWatch = setInterval(async () => {
  if (process.env.READ_ONLY === 'true' || appliedInFlight) return;
  let targets;
  try { targets = await imageTargets(true); } catch { return; }
  for (const t of targets) {
    if (t.users.length && t.users.every((u) => u.self)) continue;
    const ready = t.patchedReady;
    if (!ready || ready.kind !== 'app') continue;
    const key = `${t.imageId}|${ready.imageId}`;
    if (appPatchTried.has(key)) continue;
    appPatchTried.add(key);
    try {
      const r = await securityApplyPatch({ imageId: t.imageId, source: 'app' });
      const manual = [...(r.manual || []), ...(r.standalone || [])];
      console.warn(`[patch] app patch detected for ${ready.ref}; retagged${manual.length ? ` (recreate manually: ${manual.join(', ')})` : ''}`);
    } catch (e) {
      console.error(`[patch] auto-switch failed for ${ready.ref}: ${e.message}`);
    }
  }
}, 10_000);
appPatchWatch.unref();

const intervalHours = Number(process.env.SCAN_INTERVAL_HOURS) || 0;
if (intervalHours > 0) {
  setInterval(() => securityScan({ all: true }).catch(() => {}), intervalHours * 3_600_000).unref();
}
