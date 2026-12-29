// Keeps scans and update checks from going stale: images are scanned again every
// SCAN_INTERVAL_HOURS and checked for updates every IMAGE_UPDATE_CHECK_HOURS. It goes by when each
// image was last looked at, not by a timer since start: a Captain that restarts every day (its own
// update does that) would never reach the end of a 24-hour timer.
import { validRef } from './scanner.js';

const HOUR = 3_600_000;
export const TICK_MS = 10 * 60_000;
const FIRST_TICK_MS = 2 * 60_000;
export const DEFAULT_SCAN_HOURS = 24;
export const DEFAULT_UPDATE_CHECK_HOURS = 24;

const hoursOf = (raw, fallback) => {
  const n = raw === undefined || raw === '' ? fallback : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Hours after which an image is scanned again; 0 when the schedule is off. */
export const scanHoursOf = (env = process.env) => hoursOf(env.SCAN_INTERVAL_HOURS, DEFAULT_SCAN_HOURS);

/** Whether an image's scan is missing or older than `maxAgeMs`. A failed try counts as a look too. */
export function scanDue(scan, maxAgeMs, now = Date.now()) {
  if (scan?.status === 'queued' || scan?.status === 'scanning') return false;
  const at = scan?.triedAt || scan?.scannedAt;
  return !at || now - at >= maxAgeMs;
}

/** The same for its update check; another tag than the one checked is due at once. */
export function updateCheckDue(update, ref, maxAgeMs, now = Date.now()) {
  if (update?.status === 'checking') return false;
  return !update?.checkedAt || update.ref !== ref || now - update.checkedAt >= maxAgeMs;
}

export function createRefresh(ctx, { env = process.env, now = Date.now } = {}) {
  async function tick() {
    const scanHours = scanHoursOf(env);
    const updateHours = hoursOf(env.IMAGE_UPDATE_CHECK_HOURS, DEFAULT_UPDATE_CHECK_HOURS);
    const queued = { scans: 0, checks: 0 };
    if (!scanHours && !updateHours) return queued;
    const targets = await ctx.targets.imageTargets();
    const mayScan = scanHours > 0 && (await ctx.scanner.info()).available;
    for (const t of targets) {
      if (mayScan && scanDue(ctx.scanner.summary(t.imageId), scanHours * HOUR, now())) {
        if (ctx.scanner.scan(t.imageId, { lineage: t.containers })) queued.scans += 1;
      }
      const ref = t.refs[0];
      if (updateHours && ref && validRef(ref) && updateCheckDue(ctx.updates.get(t.imageId), ref, updateHours * HOUR, now())) {
        if (ctx.updates.check(t.imageId, { ref, localDigests: t.digests }, { force: true })) queued.checks += 1;
      }
    }
    return queued;
  }

  const run = () => tick().catch(() => {});
  function start() {
    setTimeout(run, FIRST_TICK_MS).unref();
    setInterval(run, TICK_MS).unref();
  }
  return { tick, run, start };
}
