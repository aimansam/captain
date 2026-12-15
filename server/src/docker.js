import fs from 'node:fs';
import os from 'node:os';
import Docker from 'dockerode';
import { buildReport, daemonReport, evaluate, riskOf } from './security.js';
import { createScanner, validImageId } from './scanner.js';
import { bindingsToRaw, exposedToRaw, summarizeInternal, summarizePorts } from './ports.js';
import { DATA_WARN_BYTES, STALE_DAYS, bySizeDesc, describeVolume, judgeContainer, unusedImages } from './cleanup.js';
import {
  commandsFor, composeSpec, configureJobs, getJob as jobStatus, isRebuildable, startJob, validProjectName,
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

export async function allStats() {
  const running = await docker.listContainers({ filters: { status: ['running'] } });
  const out = {};
  await Promise.all(
    running.map(async (c) => {
      try {
        const s = await docker.getContainer(c.Id).stats({ stream: false });
        out[c.Id] = calcStats(s);
      } catch {
        /* container vanished between list and stats */
      }
    }),
  );
  return out;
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

export async function system() {
  const [info, df] = await Promise.all([docker.info(), docker.df().catch(() => null)]);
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
  return startJob(project, commandsFor(project, spec, { pull }));
}

export const getJob = async (id) => jobStatus(id);

configureJobs({ dataDir: process.env.DATA_DIR || '/data' });

// ---- security -------------------------------------------------------------

const scanner = createScanner();

export async function securityChecks() {
  const [items, info] = await Promise.all([listContainers(), docker.info()]);
  const containers = items.map((c) => ({
    id: c.id, name: c.name, project: c.project,
    findings: inspectCache.get(c.id)?.findings || [],
  }));
  return { ...buildReport(containers), daemon: daemonReport(info) };
}

async function imageTargets() {
  const [containers, images] = await Promise.all([
    docker.listContainers({ all: true }),
    docker.listImages(),
  ]);
  const byId = new Map(images.map((im) => [im.Id, {
    imageId: im.Id,
    tags: (im.RepoTags || []).filter((t) => t !== '<none>:<none>'),
    size: im.Size,
    containers: [],
  }]));
  for (const c of containers) byId.get(c.ImageID)?.containers.push((c.Names?.[0] || c.Id).replace(/^\//, ''));
  return [...byId.values()].filter((t) => t.containers.length);
}

export async function securityStatus() {
  return { ...(await scanner.info()), ...scanner.busy() };
}

export async function securityImages() {
  const targets = await imageTargets();
  scanner.forget(new Set(targets.map((t) => t.imageId)));
  return targets
    .map((t) => ({ ...t, ...scanner.summary(t.imageId) }))
    .sort((a, b) => b.containers.length - a.containers.length || (a.tags[0] || '').localeCompare(b.tags[0] || ''));
}

export async function securityImage(imageId) {
  if (!validImageId(imageId)) throw httpError(400, 'bad image id');
  const detail = scanner.detail(imageId);
  if (!detail) throw httpError(404, 'image has not been scanned');
  return detail;
}

export async function securityScan({ imageId, all = false } = {}) {
  if (!(await scanner.info()).available) throw httpError(503, 'The vulnerability scanner (trivy) is not available in this image.');
  const targets = await imageTargets();
  let ids;
  if (all) {
    ids = targets.map((t) => t.imageId);
  } else {
    if (!validImageId(imageId)) throw httpError(400, 'bad image id');
    if (!targets.some((t) => t.imageId === imageId)) throw httpError(404, 'image is not used by any container');
    ids = [imageId];
  }
  const queued = ids.filter((id) => scanner.scan(id)).length;
  return { queued };
}

const intervalHours = Number(process.env.SCAN_INTERVAL_HOURS) || 0;
if (intervalHours > 0) {
  setInterval(() => securityScan({ all: true }).catch(() => {}), intervalHours * 3_600_000).unref();
}
