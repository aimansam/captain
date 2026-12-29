import fs from 'node:fs';
import os from 'node:os';
import Docker from 'dockerode';
import { createScanner } from './security/scanner.js';
import { createReviewStore } from './security/review.js';
import { createUpdateChecker } from './security/updates.js';
import { createActionLog } from './core/actions.js';
import { createBackupStore } from './core/backup.js';
import { createDeployStore } from './deploy/deploys.js';
import { createProjectLocks } from './core/locks.js';
import { createNotifier } from './core/notify.js';
import { createFindingAlerts } from './security/finding-alerts.js';
import { createRefresh } from './security/refresh.js';
import { withReadOnlyGuard } from './core/docker-guard.js';
import { withOwnLabels } from './core/own-labels.js';
import { createScoreHistory } from './security/score.js';
import { checkComposeConfig, composeDown, composeSpec, configureJobs, setAdoptedSpec, validProjectName } from './deploy/rebuild.js';
import { createComposeEdits, createFsComposeIo } from './deploy/compose-editor.js';
import { createComposeProjects, createFsProjectIo } from './deploy/compose-projects.js';
import { createHostFiles, onHostMount, samePathBinds } from './deploy/host-files.js';
import { createPatchState } from './patching/patch-state.js';
import { createContainers, detectSelfId } from './containers/containers.js';
import { createCleanup } from './containers/cleanup.js';
import { createSecurityConfig } from './security/security-config.js';
import { createImageTargets } from './security/targets.js';
import { createApply } from './patching/apply.js';
import { createJobs } from './deploy/jobs.js';
import { createDeploy } from './deploy/deployment.js';
import { createPatch } from './patching/patching.js';
import { createSecurityRead } from './security/security-read.js';
import { createSecurityImage } from './security/security-image.js';
import { createCatalog } from './catalog/catalog.js';
import { createAudit } from './catalog/audit.js';
import { buildSystemInfo } from './core/system-info.js';
import { createSelfUpdate } from './deploy/self-update.js';
import { createCaptainConfig } from './deploy/captain-config.js';

export { detectSelfId };

// Containers are seen with their own labels: what an image says about itself decides nothing here.
// In read-only mode nothing but reads gets through to Docker.
const docker = withOwnLabels(withReadOnlyGuard(new Docker({ socketPath: process.env.DOCKER_SOCKET || '/var/run/docker.sock' })));
const dataDir = process.env.DATA_DIR || '/data';
const PROJECT_LABEL = 'com.docker.compose.project';

// Read on use, so a change on the Settings page applies without a restart.
const minFreeDiskBytes = () => Math.max(0, Number(process.env.MIN_FREE_DISK_MB ?? 2048)) * 1024 * 1024;
const patchMaxAgeDays = () => (process.env.PATCH_MAX_AGE_DAYS === undefined || process.env.PATCH_MAX_AGE_DAYS === ''
  ? 30 : Math.max(0, Number(process.env.PATCH_MAX_AGE_DAYS)));

function diskFreeBytes() {
  for (const dir of [dataDir, '/']) {
    try {
      const s = fs.statfsSync(dir);
      return s.bavail * s.bsize;
    } catch { /* try the next visible filesystem */ }
  }
  return Infinity;
}

const formatBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function assertDiskSpace(action) {
  const min = minFreeDiskBytes();
  if (!Number.isFinite(min) || min <= 0) return;
  const free = diskFreeBytes();
  if (free >= min) return;
  throw httpError(507, `Not enough disk space to ${action}: ${formatBytes(free)} free, need at least ${formatBytes(min)}. Free space from Cleanup (unused images/build cache) or change the minimum on the Settings page (MIN_FREE_DISK_MB), then retry.`);
}

const readMountinfo = () => {
  try { return fs.readFileSync('/proc/self/mountinfo', 'utf8'); } catch { return ''; }
};
const selfId = detectSelfId(readMountinfo(), os.hostname());
// `id` is a full or short container ID (never a name: resolve names with inspect first).
const isSelf = (id) => Boolean(selfId) && (id.startsWith(selfId) || selfId.startsWith(id));

// `docker system df` walks the whole layer graph and is the slowest call in the poll loop, but
// disk usage only changes when images or containers come and go, so a short cache is plenty.
const DF_TTL_MS = 60_000;
async function dockerDf() {
  const df = ctx.dfCache;
  if (df.value && Date.now() - df.at < DF_TTL_MS) return df.value;
  const value = await docker.df().catch(() => null);
  ctx.dfCache = { at: Date.now(), value };
  return value;
}

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms).unref())]);

// ---- composition root -----------------------------------------------------
// One context object holds the shared, mutable state and the services/domains cross-reference each
// other lazily through it. Each domain module is a factory that closes over this ctx.

const ctx = {
  docker, dataDir, PROJECT_LABEL, selfId, isSelf,
  httpError, assertDiskSpace, formatBytes,
  get PATCH_MAX_AGE_DAYS() { return patchMaxAgeDays(); },
  inspectCache: new Map(),
  dfCache: { at: 0, value: null },
  dockerDf,
};

configureJobs({ dataDir });

ctx.patchState = createPatchState({ dataDir });
ctx.scanner = createScanner();
ctx.reviews = createReviewStore({ dataDir });
ctx.updates = createUpdateChecker({
  dataDir,
  // Asks the registry through Docker for the tag's current digest; nothing is pulled.
  remoteDigest: async (ref) => (await docker.getImage(ref).distribution()).Descriptor.digest,
});
ctx.actionLog = createActionLog({ dataDir });
ctx.backupStore = createBackupStore({ dataDir });
ctx.deployStore = createDeployStore({ dataDir });
ctx.projectLocks = createProjectLocks();
ctx.notify = createNotifier();
ctx.findingAlerts = createFindingAlerts({ dataDir, notify: ctx.notify });
ctx.scoreHistory = createScoreHistory({ dataDir });

ctx.containers = createContainers(ctx);
ctx.cleanup = createCleanup(ctx);
ctx.securityConfig = createSecurityConfig(ctx);
ctx.targets = createImageTargets(ctx);
ctx.jobs = createJobs(ctx);
ctx.apply = createApply(ctx);
ctx.patches = createPatch(ctx);
ctx.deploy = createDeploy(ctx);
ctx.compose = createComposeEdits({
  dataDir,
  io: createFsComposeIo(fs),
  validate: checkComposeConfig,
  resolveProject: async (name) => {
    if (!validProjectName(name)) throw httpError(400, 'bad project name');
    const items = await docker.listContainers({ all: true, filters: { label: [`${PROJECT_LABEL}=${name}`] } });
    if (!items.length) {
      // Not started yet: a project folder in the stacks folder.
      const spec = ctx.composeProjects.rootSpec(name);
      if (!spec) throw httpError(404, 'project not found');
      return { spec, self: false };
    }
    const spec = composeSpec(items[0].Labels);
    if (!spec) throw httpError(409, "This project's containers don't record their compose files.");
    return { spec, self: items.some((c) => isSelf(c.Id)) };
  },
  fixFor: (id, check) => ctx.securityConfig.securityFix(id, check),
  startRebuild: (project, opts) => ctx.deploy.startRebuild(project, opts),
  locks: ctx.projectLocks,
  actionLog: ctx.actionLog,
});
// Whether compose files Captain can't see are still on the host: probes made from Captain's own
// image (not in read-only mode, where Docker is only read). Its mounts say which of the folders it sees are the host's (all of them when Captain runs
// outside Docker).
let selfMeta = null;
const selfInfo = async () => {
  if (!selfMeta && selfId) {
    const info = await docker.getContainer(selfId).inspect();
    selfMeta = { image: info.Image, binds: samePathBinds(info.Mounts) };
  }
  return selfMeta;
};
const hostFiles = createHostFiles({
  docker, image: async () => (process.env.READ_ONLY === 'true' ? null : (await selfInfo())?.image ?? null),
});
const fromHost = async (dir) => {
  if (!selfId) return true;
  const info = await selfInfo();
  return Boolean(info) && onHostMount(info.binds, dir);
};
if (process.env.READ_ONLY !== 'true') hostFiles.cleanup().catch(() => {});
ctx.composeProjects = createComposeProjects({
  hostFiles,
  fromHost,
  io: createFsProjectIo(fs),
  listGroups: async () => {
    const items = await docker.listContainers({ all: true, filters: { label: [PROJECT_LABEL] } });
    const groups = new Map();
    for (const c of items) {
      const project = c.Labels?.[PROJECT_LABEL];
      if (!project) continue;
      const g = groups.get(project) || { project, spec: composeSpec(c.Labels), self: false, containers: [] };
      g.self ||= isSelf(c.Id);
      g.containers.push({ name: (c.Names?.[0] || '').replace(/^\//, ''), state: c.State });
      groups.set(project, g);
    }
    return [...groups.values()];
  },
  listVolumes: async (project) =>
    ((await docker.listVolumes({ filters: { label: [`${PROJECT_LABEL}=${project}`] } })).Volumes || []).map((v) => v.Name),
  validate: checkComposeConfig,
  down: composeDown,
  edits: ctx.compose,
  startRebuild: (project) => ctx.deploy.startRebuild(project),
  locks: ctx.projectLocks,
  actionLog: ctx.actionLog,
  inspectProject: async (project) => {
    const items = await docker.listContainers({ all: true, filters: { label: [`${PROJECT_LABEL}=${project}`] } });
    const containers = (await Promise.all(items.map((c) => docker.getContainer(c.Id).inspect().catch(() => null)))).filter(Boolean);
    // An image or volume can be gone (a stopped container's image was removed): leave it out.
    const byName = async (names, get) => Object.fromEntries((await Promise.all([...new Set(names)]
      .map(async (n) => [n, await get(n).catch(() => null)]))).filter(([, v]) => v));
    const images = await byName(containers.map((c) => c.Image), (id) => docker.getImage(id).inspect());
    const volumes = await byName(containers.flatMap((c) => (c.Mounts || []).filter((m) => m.Type === 'volume' && m.Name).map((m) => m.Name)),
      async (n) => ({ labels: (await docker.getVolume(n).inspect()).Labels || {} }));
    const networks = await byName(containers.flatMap((c) => Object.keys(c.NetworkSettings?.Networks || {})),
      async (n) => ({ labels: (await docker.getNetwork(n).inspect()).Labels || {} }));
    return { containers, images, volumes, networks };
  },
});
// A project adopted into the stacks folder: its containers may still name their old, missing folder.
setAdoptedSpec((project) => (project ? ctx.composeProjects.rootSpec(project) : null));
ctx.securityRead = createSecurityRead(ctx);
ctx.securityImage = createSecurityImage(ctx);
ctx.catalog = createCatalog(ctx);
ctx.audit = createAudit(ctx);
ctx.selfUpdate = createSelfUpdate({ docker, dataDir, selfId, actionLog: ctx.actionLog, notify: ctx.notify, httpError });
// Before the helper's result is read below, so a settings change's outcome reaches it.
ctx.captainConfig = createCaptainConfig({ docker, dataDir, kit: ctx.selfUpdate.kit, actionLog: ctx.actionLog, httpError });

// ---- startup side effects -------------------------------------------------

// Reads a finished self-update helper's result, checks for a new release and runs the automatic update.
ctx.selfUpdate.startTimers();
// Goes back to the previous container settings when a new address isn't confirmed in time.
ctx.captainConfig.startTimers();

// Existing installs stored replaced images as dangling IDs; give them their backup tags on start.
ctx.apply.backfillBackups().catch(() => {});

// A patch switch whose health check was cut short by a restart is checked again.
ctx.apply.resumeChecks();

// Record the score every so often even when nobody opens the Overview, so the trend has no gaps.
const SCORE_RECORD_MS = 4 * 3_600_000;
const recordScoreNow = () => ctx.securityRead.computeCurrentScore().then((s) => ctx.scoreHistory.record(s.score)).catch(() => {});
setInterval(recordScoreNow, SCORE_RECORD_MS).unref();

// New high config findings go to the notification webhook, also when nobody has Captain open. Without
// a webhook it still keeps track, so setting one up later doesn't report what was there before.
const FINDING_ALERT_MS = 5 * 60_000;
const alertFindings = () => ctx.securityConfig.alertNewFindings().catch(() => {});
setTimeout(alertFindings, 30_000).unref();
setInterval(alertFindings, FINDING_ALERT_MS).unref();

// A labelled app-patch image built from a terminal is detected and retagged/recreated even if no
// browser tab is open. One attempt per image/tag pair; failures stay visible for manual retry.
const appPatchTried = new Set();
const appPatchWatch = setInterval(async () => {
  if (process.env.READ_ONLY === 'true' || ctx.patchState.appliedInFlight) return;
  let targets;
  try { targets = await ctx.targets.imageTargets(true); } catch { return; }
  for (const t of targets) {
    if (t.users.length && t.users.every((u) => u.self)) continue;
    // Skip images the app patcher is already building/applying, so the watcher doesn't race it.
    if (ctx.patches.appPatcher.get(t.imageId)?.status) continue;
    const ready = t.patchedReady;
    if (!ready || ready.kind !== 'app') continue;
    // A copy that was reverted or rolled back stays in Docker, labelled for this image: leave it.
    if (ctx.patchState.isDeclined(t.imageId, ready.imageId)) continue;
    const key = `${t.imageId}|${ready.imageId}`;
    if (appPatchTried.has(key)) continue;
    appPatchTried.add(key);
    try {
      const r = await ctx.apply.securityApplyPatch({ imageId: t.imageId, source: 'app' });
      const manual = [...(r.manual || []), ...(r.standalone || [])];
      console.warn(`[patch] app patch detected for ${ready.ref}; retagged${manual.length ? ` (recreate manually: ${manual.join(', ')})` : ''}`);
    } catch (e) {
      console.error(`[patch] auto-switch failed for ${ready.ref}: ${e.message}`);
    }
  }
}, 10_000);
appPatchWatch.unref();

// Scans and update checks that are due, by the hours set on the Settings page.
ctx.refresh = createRefresh(ctx);
ctx.refresh.start();

/** Whether this looks like a new install: nothing has been done in it yet (for the setup wizard). */
export function freshInstall() {
  return ctx.actionLog.list({ limit: 1 }).length === 0;
}

/** Records a change on the Settings page: which settings, never their values. */
export function recordSettings(changed = [], labels = {}) {
  if (!changed.length) return;
  ctx.actionLog.add({
    kind: 'settings', target: 'captain', status: 'done', endedAt: Date.now(),
    detail: `Settings changed: ${changed.map((k) => labels[k] || k).join(', ')}`,
  });
}

/** Records a change to who can sign in (the Users tab). */
export function recordUser(name, detail) {
  ctx.actionLog.add({ kind: 'user', target: name, status: 'done', endedAt: Date.now(), detail });
}

/** Settings changed on the Settings page (already in process.env): redo what was set up from them. */
export function settingsChanged(keys = []) {
  if (keys.includes('SCAN_INTERVAL_HOURS') || keys.includes('IMAGE_UPDATE_CHECK_HOURS')) ctx.refresh.run();
  if (keys.includes('COPA_BUILDKIT_ADDR')) ctx.patches.forgetCopaStatus();
}

// ---- public backend namespace (what routes.js and app.js call) ------------

export async function health() {
  try {
    const info = await withTimeout(docker.info(), 5000);
    return { ok: true, docker: true, dockerVersion: info.ServerVersion, scanner: await ctx.scanner.info() };
  } catch {
    return { ok: false, docker: false, scanner: { available: false } };
  }
}

// containers / system
export const listContainers = ctx.containers.listContainers;
export const calcStats = ctx.containers.calcStats;
export const allStats = ctx.containers.allStats;
export const overview = ctx.containers.overview;
export const containerAction = ctx.containers.containerAction;
export const projectAction = ctx.containers.projectAction;
export const logs = ctx.containers.logs;
export const system = ctx.containers.system;
// The System page: Docker, disk, Captain's versions and its (non-secret) settings.
export async function systemInfo() {
  const [info, sys] = await Promise.all([docker.info(), ctx.containers.system()]);
  return buildSystemInfo({ info, disk: sys.disk, freeBytes: diskFreeBytes(), env: process.env, node: process.version });
}
export const setAutoStart = ctx.containers.setAutoStart;

// updating Captain itself
export const updateStatus = ctx.selfUpdate.status;
export const updateCheck = ctx.selfUpdate.check;
export const updateStart = ctx.selfUpdate.start;
export const updateEditPreview = ctx.selfUpdate.previewEdit;
export const updateEditApply = ctx.selfUpdate.applyEdit;
export const updateSettings = ctx.selfUpdate.setSettings;
export const captainConfig = ctx.captainConfig.info;
export const captainConfigPreview = ctx.captainConfig.preview;
export const captainConfigApply = ctx.captainConfig.apply;
export const captainConfigConfirm = ctx.captainConfig.confirm;
export const captainConfigUndo = ctx.captainConfig.undo;
export const captainConfigPending = ctx.captainConfig.pending;

// cleanup
export const cleanupPreview = ctx.cleanup.cleanupPreview;
export const cleanupRun = ctx.cleanup.cleanupRun;

// deploy / rebuild / jobs
export const startRebuild = ctx.deploy.startRebuild;
export const getJob = ctx.jobs.jobStatus;
export const promoteProject = ctx.catalog.promoteProject;
export const rollbackProject = ctx.catalog.rollbackProject;

// compose editor
export const composeFiles = ctx.compose.composeFiles;
export const composeVersion = ctx.compose.composeVersion;
export const composeSave = ctx.compose.composeSave;
export const composeRestore = ctx.compose.composeRestore;
export const composeProjects = ctx.composeProjects.list;
export const composeCreate = ctx.composeProjects.create;
export const composeDeletePreview = ctx.composeProjects.deletePreview;
export const composeDelete = ctx.composeProjects.remove;
export const composeAdoptPreview = ctx.composeProjects.adoptPreview;
export const composeAdopt = ctx.composeProjects.adopt;

// security config checks
export const securityChecks = ctx.securityConfig.securityChecks;
export const securityReview = ctx.securityConfig.securityReview;
export const securityFix = ctx.securityConfig.securityFix;

// security reads
export const securityStatus = ctx.securityRead.securityStatus;
export const securityProgress = ctx.securityRead.securityProgress;
export const securityImages = ctx.securityRead.securityImages;
export const securityScore = ctx.securityRead.securityScore;

// per-image
export const securityImage = ctx.securityImage.securityImage;
export const securityScan = ctx.securityImage.securityScan;
export const securityUpdates = ctx.securityImage.securityUpdates;
export const securityCompare = ctx.securityImage.securityCompare;

// patching
export const securityPatch = ctx.patches.securityPatch;
export const securityApplyPatch = ctx.apply.securityApplyPatch;
export const securityRevert = ctx.apply.securityRevert;

// catalog / audit / backup / webhook
export const securityBackup = ctx.audit.securityBackup;
export const securityRestore = ctx.audit.securityRestore;
export const securityAudit = ctx.audit.securityAudit;
export const securityAuditCsv = ctx.audit.securityAuditCsv;
export const securityReport = ctx.audit.securityReport;
export const securityActions = ctx.audit.securityActions;
export const securityWebhook = ctx.audit.securityWebhook;


