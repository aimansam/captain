import { PROBE_LABEL } from '../deploy/host-files.js';
import { evaluate, riskOf } from '../security/security.js';
import { bindingsToRaw, exposedToRaw, summarizeInternal, summarizePorts } from './ports.js';
import { composeSpec, isRebuildable } from '../deploy/rebuild.js';
import { isActive } from './states.js';

// Container listing, stats, system info, and start/stop/restart/logs. Also owns the short-lived
// inspect cache that security config checks read.
export function createContainers(ctx) {
  const { docker, isSelf, httpError } = ctx;

  // Starting and stopping is in Activity too, so it can be seen who did it.
  const DONE = { start: 'started', stop: 'stopped', restart: 'restarted' };
  const nameOf = (info, id) => String(info?.Name || id).replace(/^\//, '');
  const logged = (target, detail, more = {}) =>
    ctx.actionLog?.add({ kind: 'container', target, detail, status: 'done', endedAt: Date.now(), ...more });

  async function refreshInspect(ids) {
    const now = Date.now();
    await Promise.all(
      ids.map(async (id) => {
        const hit = ctx.inspectCache.get(id);
        if (hit && now - hit.at < 30_000) return;
        try {
          const info = await docker.getContainer(id).inspect();
          const findings = evaluate(info, { self: isSelf(id) });
          ctx.inspectCache.set(id, {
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
          ctx.inspectCache.delete(id);
        }
      }),
    );
  }

  async function setAutoStart(id, enabled) {
    await docker.getContainer(id).update({
      RestartPolicy: { Name: enabled ? 'unless-stopped' : 'no' },
    });
    ctx.inspectCache.delete(id);
    const info = await docker.getContainer(id).inspect().catch(() => null);
    logged(nameOf(info, id), enabled ? 'starts on boot' : 'doesn’t start on boot');
  }

  async function listContainers() {
    // Host path checks (deploy/host-files.js) live for a moment and are never started: not containers to show.
    const items = (await docker.listContainers({ all: true })).filter((c) => !c.Labels?.[PROBE_LABEL]);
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
          project: c.Labels?.[ctx.PROJECT_LABEL] || null,
          restart: ctx.inspectCache.get(c.Id)?.restart || 'no',
          risk: (({ high: 'high', medium: 'medium' })[ctx.inspectCache.get(c.Id)?.risk]) || null,
          rebuildable: rebuildable(c.Labels),
          ports: listed ? live : (ctx.inspectCache.get(c.Id)?.configuredPorts || []),
          // Every port it listens on inside Docker; `published: false` ones can't be reached from outside.
          internal: listed ? summarizeInternal(c.Ports) : (ctx.inspectCache.get(c.Id)?.configuredInternal || []),
          // Host-network containers listen on host ports directly, so Docker can't list them.
          hostNetwork: c.HostConfig?.NetworkMode === 'host',
          self: isSelf(c.Id),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  function calcStats(s) {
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

  async function allStats() {
    const running = await docker.listContainers({ filters: { status: ['running'] } });
    return statsForRunning(running.map((c) => ({ id: c.Id })));
  }

  async function overview() {
    const containers = await listContainers();
    const [stats, sys] = await Promise.all([
      statsForRunning(containers.filter((c) => c.state === 'running')),
      system(),
    ]);
    return { containers, stats, system: sys };
  }

  /** Start, stop or restart one container: its name, and whether anything changed. */
  async function act(id, action) {
    if (!['start', 'stop', 'restart'].includes(action)) throw httpError(400, 'bad action');
    let c = docker.getContainer(id);
    // The caller may pass a name or short ID: compare the resolved full ID.
    const info = await c.inspect();
    if (action !== 'start' && isSelf(info.Id)) throw httpError(403, 'refusing to stop the captain itself');
    c = docker.getContainer(info.Id);
    try {
      await c[action]();
    } catch (e) {
      // 304 = already in requested state
      if (e.statusCode === 304) return { name: nameOf(info, id), changed: false };
      throw Object.assign(e, { container: nameOf(info, id) });
    }
    return { name: nameOf(info, id), changed: true };
  }

  async function containerAction(id, action) {
    try {
      const { name, changed } = await act(id, action);
      if (changed) logged(name, DONE[action]);
    } catch (e) {
      if (e.container) logged(e.container, `${action} failed`, { status: 'failed', error: e.message });
      throw e;
    }
  }

  async function projectAction(project, action) {
    if (!['up', 'down'].includes(action)) throw httpError(400, 'bad action');
    const all = await listContainers();
    const members = all.filter((c) => c.project === project);
    if (!members.length) throw httpError(404, 'project not found');
    // Down stops a restarting or paused container too, or a crash loop would go on after Stop.
    const targets = members.filter((c) =>
      action === 'down' ? isActive(c.state) && !c.self : !isActive(c.state),
    );
    const results = await Promise.allSettled(
      targets.map((c) => act(c.id, action === 'down' ? 'stop' : 'start')),
    );
    const failed = results.filter((r) => r.status === 'rejected');
    if (targets.length) {
      logged(project, `${targets.length - failed.length} ${targets.length - failed.length === 1 ? 'container' : 'containers'} ${action === 'down' ? 'stopped' : 'started'}`, {
        project, ...(failed.length ? { status: 'failed', error: `${failed.length} failed: ${failed[0].reason?.message}` } : {}),
      });
    }
    return {
      changed: targets.length,
      failed: failed.length,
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

  async function logs(id, tail) {
    const c = docker.getContainer(id);
    const info = await c.inspect();
    const buf = await c.logs({ stdout: true, stderr: true, tail, timestamps: true });
    return info.Config.Tty ? buf.toString('utf8') : demux(buf);
  }

  async function system() {
    const [info, df] = await Promise.all([docker.info(), ctx.dockerDf()]);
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

  return {
    listContainers, calcStats, allStats, overview, containerAction, projectAction, logs, system,
    setAutoStart, refreshInspect,
  };
}

export function detectSelfId(mountinfo, hostname) {
  const m = /\/containers\/([0-9a-f]{64})\/(?:hostname|hosts|resolv\.conf)\s/.exec(mountinfo || '');
  if (m) return m[1];
  return /^[0-9a-f]{12,64}$/.test(hostname || '') ? hostname : null;
}
