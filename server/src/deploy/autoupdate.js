import fs from 'node:fs';
import path from 'node:path';

// Update all and automatic updates: pull newer builds of the same tag and recreate the compose
// projects that use them, one project at a time. Version changes (1.27 -> 1.29) stay manual,
// because Captain never edits compose files.

export const INTERVALS = [6, 12, 24, 168];
const TICK_MS = 10 * 60_000;
const HISTORY = 20;
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/**
 * Compose projects of the images in use, with whether Captain can recreate them, and whether
 * one of their images has a newer build. `targets` are images in use, each with `users`:
 * `{ name, project, rebuildable, self }`. `updateOf(imageId)` gives the image's update check.
 */
export function projectsOf(targets, updateOf, { requireDigestPin = false } = {}) {
  const out = new Map();
  for (const t of targets) {
    const u = updateOf(t.imageId);
    const newer = u?.status === 'done' && u.newerBuild;
    for (const c of t.users) {
      if (!c.project) continue;
      const p = out.get(c.project) || {
        project: c.project, containers: [], images: [], updates: [], rebuildable: true, self: false,
        patched: false, repatch: false, digestPinned: true,
      };
      p.containers.push(c.name);
      const ref = u?.ref || t.tags?.[0];
      if (ref && !p.images.includes(ref)) p.images.push(ref);
      if (newer && !p.updates.includes(u.ref)) p.updates.push(u.ref);
      p.rebuildable &&= Boolean(c.rebuildable);
      p.self ||= Boolean(c.self);
      if (t.patchSource === 'os') p.repatch = true;
      else p.patched ||= Boolean(t.patched);
      p.digestPinned &&= Boolean(t.digestPinned);
      out.set(c.project, p);
    }
  }
  return [...out.values()]
    .map((p) => ({ ...p, eligible: p.rebuildable && !p.self && !p.patched && (!requireDigestPin || p.digestPinned) }))
    .sort((a, b) => a.project.localeCompare(b.project));
}

/**
 * @param {object} o
 * @param {string|null} o.dataDir     where auto-update.json lives; null keeps settings in memory
 * @param {() => Promise<object[]>} o.listTargets  images in use, as projectsOf takes them
 * @param {(id: string) => object|null} o.updateOf  an image's update check
 * @param {() => Promise<void>} o.checkAll  check every image for updates and wait for the result
 * @param {(project: string) => Promise<string>} o.rebuild  pull and recreate; resolves to a job id
 * @param {(jobId: string) => Promise<object>|object} o.jobStatus
 * @param {boolean} [o.allowed]  false in read-only mode: nothing is ever recreated
 */
export function createAutoUpdater({
  dataDir, listTargets, updateOf, checkAll, rebuild, jobStatus,
  allowed = true, now = Date.now, pollMs = 2000, requireDigestPin = false, canAutoRun = () => true,
}) {
  const file = dataDir ? path.join(dataDir, 'auto-update.json') : null;
  let state = { projects: [], intervalHours: 24, anchor: null, lastRunAt: null, history: [], pendingApprovals: [] };
  if (file) {
    try {
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      state = {
        ...state,
        projects: Array.isArray(s.projects) ? s.projects.filter((p) => NAME_RE.test(p)) : [],
        intervalHours: INTERVALS.includes(s.intervalHours) ? s.intervalHours : 24,
        anchor: Number(s.anchor) || null,
        lastRunAt: Number(s.lastRunAt) || null,
        history: Array.isArray(s.history) ? s.history.slice(0, HISTORY) : [],
        pendingApprovals: Array.isArray(s.pendingApprovals) ? s.pendingApprovals.filter((a) => a?.id && Array.isArray(a.projects)).slice(0, HISTORY) : [],
      };
    } catch { /* first start */ }
  }
  // Optional maintenance window (UTC), e.g. MAINTENANCE_WINDOW=02:00-04:00. Automatic runs outside
  // it wait for the next tick inside the window; manual updates ignore it.
  const windowSpec = String(process.env.MAINTENANCE_WINDOW || '').trim();
  const parseWindow = (spec) => {
    const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(spec);
    if (!m) return null;
    const mins = [Number(m[1]) * 60 + Number(m[2]), Number(m[3]) * 60 + Number(m[4])];
    if (mins.some((v) => v < 0 || v >= 1440)) return null;
    return mins;
  };
  const maintenanceWindow = parseWindow(windowSpec);
  const inMaintenanceWindow = (date = new Date()) => {
    if (!maintenanceWindow) return true;
    const minute = date.getUTCHours() * 60 + date.getUTCMinutes();
    const [start, end] = maintenanceWindow;
    return start <= end ? minute >= start && minute < end : minute >= start || minute < end;
  };

  let batch = null; // the running batch
  let timer = null;

  const persist = () => {
    if (!file) return;
    try {
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(state));
      fs.renameSync(`${file}.tmp`, file);
    } catch { /* read-only volume: settings last until restart */ }
  };

  const nextRun = () => (allowed && state.projects.length && state.anchor ? state.anchor + state.intervalHours * 3_600_000 : null);

  async function waitFor(jobId) {
    for (;;) {
      let job;
      try { job = await jobStatus(jobId); } catch { return { status: 'failed', error: null }; }
      if (job.status !== 'running') {
        return {
          status: job.status === 'done' ? 'done' : 'failed',
          error: job.status === 'done' ? null : (job.errorSummary || null),
        };
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  async function runBatch(b) {
    for (const item of b.items) {
      item.status = 'running';
      try {
        item.jobId = await rebuild(item.project);
        const result = await waitFor(item.jobId);
        item.status = result.status;
        if (result.error) item.error = result.error;
      } catch (e) {
        item.status = 'failed';
        item.error = e.message;
      }
    }
    b.finishedAt = now();
    const { id, source, startedAt, finishedAt, items } = b;
    state.history = [{ id, source, startedAt, finishedAt, items }, ...state.history].slice(0, HISTORY);
    persist();
    batch = null;
  }

  function startBatch(source, projects) {
    const b = {
      id: `${now().toString(36)}-${source}`, source, startedAt: now(), finishedAt: null,
      items: projects.map((p) => ({ project: p.project, images: p.updates, status: 'queued', jobId: null, error: null })),
    };
    batch = b;
    const done = runBatch(b);
    return { batch: b, done };
  }

  async function pending() {
    return projectsOf(await listTargets(), updateOf, { requireDigestPin }).filter((p) => p.eligible && p.updates.length);
  }

  const api = {
    async overview() {
      const projects = projectsOf(await listTargets(), updateOf);
      return {
        allowed,
        intervalHours: state.intervalHours,
        intervals: INTERVALS,
        lastRunAt: state.lastRunAt,
        nextRun: nextRun(),
        projects: projects.map((p) => ({ ...p, auto: state.projects.includes(p.project) })),
        batch,
        pendingApprovals: state.pendingApprovals.slice(0, 10),
        history: state.history.slice(0, 10),
        maintenanceWindow: maintenanceWindow ? windowSpec : null,
      };
    },

    configure({ project, auto, intervalHours } = {}) {
      if (intervalHours !== undefined) {
        if (!INTERVALS.includes(intervalHours)) throw Object.assign(new Error('unsupported interval'), { status: 400 });
        state.intervalHours = intervalHours;
      }
      if (project !== undefined) {
        if (typeof project !== 'string' || !NAME_RE.test(project)) throw Object.assign(new Error('bad project name'), { status: 400 });
        const on = auto === true;
        state.projects = state.projects.filter((p) => p !== project);
        if (on) state.projects.push(project);
        // The schedule starts when the first project is switched on, so turning it on never
        // restarts anything straight away.
        if (on && !state.anchor) state.anchor = now();
        if (!state.projects.length) state.anchor = null;
      }
      persist();
      return { intervalHours: state.intervalHours, projects: [...state.projects], nextRun: nextRun() };
    },

    /** Update every eligible project with a newer build now. Resolves when the batch has started. */
    async updateAll() {
      if (!allowed) throw Object.assign(new Error('Captain is read-only'), { status: 403 });
      if (batch) throw Object.assign(new Error('an update is already running'), { status: 409 });
      const projects = await pending();
      if (!projects.length) return { started: false, projects: [] };
      const { batch: b } = startBatch('manual', projects);
      return { started: true, projects: b.items.map((i) => i.project) };
    },

    /** One scheduled run: check every image, then update the opted-in projects that have newer builds. */
    async autoRun() {
      if (!allowed || batch || !state.projects.length) return null;
      if (!inMaintenanceWindow(new Date(now()))) return null;
      state.anchor = now();
      state.lastRunAt = now();
      persist();
      try { await checkAll(); } catch { /* the registry may be down; nothing to update then */ }
      const projects = (await pending()).filter((p) => state.projects.includes(p.project));
      if (!projects.length) {
        state.history = [{ id: `${now().toString(36)}-auto`, source: 'auto', startedAt: state.lastRunAt, finishedAt: now(), items: [] }, ...state.history].slice(0, HISTORY);
        persist();
        return { items: [] };
      }
      if (!canAutoRun()) {
        const item = {
          id: `${now().toString(36)}-approval`, createdAt: now(),
          projects: projects.map((p) => ({ project: p.project, images: p.updates })),
        };
        const names = new Set(item.projects.map((p) => p.project));
        state.pendingApprovals = [item, ...state.pendingApprovals.filter((a) => !a.projects.every((p) => names.has(p.project) || !state.projects.includes(p.project)))].slice(0, HISTORY);
        persist();
        return { pendingApproval: item };
      }
      const { batch: b, done } = startBatch('auto', projects);
      await done;
      return b;
    },

    async approve(id) {
      if (!allowed) throw Object.assign(new Error('Captain is read-only'), { status: 403 });
      if (batch) throw Object.assign(new Error('an update is already running'), { status: 409 });
      const item = state.pendingApprovals.find((a) => a.id === id);
      if (!item) throw Object.assign(new Error('approval request not found'), { status: 404 });
      const wanted = new Set(item.projects.map((p) => p.project));
      state.pendingApprovals = state.pendingApprovals.filter((a) => a.id !== id);
      persist();
      const projects = (await pending()).filter((p) => wanted.has(p.project));
      if (!projects.length) return { started: false, projects: [] };
      const { batch: b } = startBatch('approved', projects);
      return { started: true, projects: b.items.map((i) => i.project) };
    },

    dismiss(id) {
      state.pendingApprovals = state.pendingApprovals.filter((a) => a.id !== id);
      persist();
      return { ok: true };
    },

    async tick() {
      const due = nextRun();
      if (due && now() >= due) await api.autoRun();
    },

    start() {
      if (!allowed || timer) return;
      timer = setInterval(() => { api.tick().catch(() => {}); }, TICK_MS);
      timer.unref?.();
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },

    running: () => Boolean(batch),
  };
  return api;
}
