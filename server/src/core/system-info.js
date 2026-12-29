import { daemonReport } from '../security/security.js';

// What the System page shows about the host, Docker and Captain itself. Pure: the caller passes in
// `docker info`, the `docker system df` sums, the free space and the environment, so the real and
// demo backends build the same shape.

/**
 * Settings shown on the System page. Only these are read, and a secret is reported as set or not,
 * never by value.
 */
export const SHOWN_SETTINGS = [
  { key: 'READ_ONLY', fallback: 'false', label: 'Read-only mode' },
  { key: 'COMPOSE_EDIT', fallback: 'false', label: 'Compose editing' },
  { key: 'COMPOSE_ROOT', fallback: '', label: 'Stacks folder' },
  { key: 'SCAN_INTERVAL_HOURS', fallback: '24', label: 'Scheduled scans (hours, 0 = off)' },
  { key: 'IMAGE_UPDATE_CHECK_HOURS', fallback: '24', label: 'Image update checks (hours, 0 = off)' },
  { key: 'PATCH_MAX_AGE_DAYS', fallback: '30', label: 'Patched copies go stale after (days)' },
  { key: 'MIN_FREE_DISK_MB', fallback: '2048', label: 'Free disk needed to patch or rebuild (MB)' },
  { key: 'DEPLOY_HEALTH_CHECK', fallback: 'true', label: 'Health check after a rebuild' },
  { key: 'UPDATE_CHECK', fallback: 'true', label: 'Check GitHub for new Captain releases' },
  { key: 'ACTION_HISTORY_MAX', fallback: '200', label: 'Actions kept' },
  { key: 'ACTION_HISTORY_DAYS', fallback: '90', label: 'Actions kept for (days)' },
  { key: 'NOTIFY_WEBHOOK_URL', secret: true, label: 'Notification webhook' },
  { key: 'CAPTAIN_WEBHOOK_TOKEN', secret: true, label: 'CI webhook token' },
  { key: 'CAPTAIN_ADMIN_TOKEN', secret: true, label: 'Admin API token' },
  { key: 'CAPTAIN_OPERATOR_TOKEN', secret: true, label: 'Operator API token' },
  { key: 'CAPTAIN_VIEWER_TOKEN', secret: true, label: 'Viewer API token' },
  { key: 'CAPTAIN_SSO_HEADER', secret: true, label: 'Single sign-on header' },
];

/** Each shown setting with its value (or whether it is set) and whether it is the default. */
export function settingsOf(env = {}, overrides = {}) {
  return SHOWN_SETTINGS.map(({ key, fallback, label, secret }) => {
    const raw = key in overrides ? overrides[key] : env[key];
    const set = raw !== undefined && raw !== null && String(raw) !== '';
    if (secret) return { key, label, secret: true, set };
    return { key, label, value: set ? String(raw) : fallback, default: !set };
  });
}

/**
 * @param o.info      `docker info`
 * @param o.disk      { images, volumes, containers, buildCache } in bytes, or null when unknown
 * @param o.freeBytes free space where Captain keeps its data (Infinity when unknown)
 * @param o.env       process.env
 * @param o.overrides effective values that differ from the environment (for example the stacks folder)
 * @param o.node      Node version
 */
/** The newest released version in a CHANGELOG (the first `## X.Y.Z` heading), or null. */
export function latestRelease(changelog = '') {
  return /^## (\d+\.\d+\.\d+)\s*$/m.exec(changelog)?.[1] || null;
}

export function buildSystemInfo({ info = {}, disk = null, freeBytes = Infinity, env = {}, overrides = {}, node = '' }) {
  const minFree = Math.max(0, Number(env.MIN_FREE_DISK_MB ?? 2048)) * 1024 * 1024;
  const used = disk ? (disk.images || 0) + (disk.volumes || 0) + (disk.containers || 0) + (disk.buildCache || 0) : null;
  return {
    docker: {
      ...daemonReport(info),
      os: info.OperatingSystem || null,
      kernel: info.KernelVersion || null,
      arch: info.Architecture || null,
      cpus: info.NCPU || null,
      memTotal: info.MemTotal || null,
      rootDir: info.DockerRootDir || null,
      images: info.Images ?? null,
      containers: info.Containers ?? null,
      running: info.ContainersRunning ?? null,
    },
    disk: disk && {
      ...disk,
      used,
      free: Number.isFinite(freeBytes) ? freeBytes : null,
      minFree,
      low: Number.isFinite(freeBytes) && minFree > 0 && freeBytes < minFree,
    },
    captain: {
      version: env.CAPTAIN_VERSION || null,
      node: node || null,
      trivy: env.TRIVY_VERSION || null,
      copa: env.COPA_VERSION || null,
      dataDir: env.DATA_DIR || '/data',
    },
    settings: settingsOf(env, overrides),
  };
}
