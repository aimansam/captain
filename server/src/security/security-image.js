import { scanDue } from './refresh.js';
import { validImageId, validRef } from './scanner.js';
import { diffScans, packageFixes } from './remedy.js';
import { parseRef } from './updates.js';
import { patchState } from '../core/policy.js';
import { updateSummary } from './targets.js';

// Per-image security endpoints: full detail, scan, update checks, and registry compare.
// New vulnerabilities come out daily: a scan older than this is worth doing again on Scan all.
export const SCAN_ALL_MAX_AGE_MS = 24 * 3_600_000;

export function createSecurityImage(ctx) {
  const { docker, httpError } = ctx;

  async function securityImage(imageId) {
    if (!validImageId(imageId)) throw httpError(400, 'bad image id');
    const targets = await ctx.targets.imageTargets();
    const target = targets.find((t) => t.imageId === imageId);
    const detail = ctx.scanner.detail(imageId);
    // An image in use that hasn't been scanned still has updates to show, without the comparison.
    if (!detail && !target) throw httpError(404, 'image is not used by any container');
    const { keys = null, ...rest } = detail || { imageId, ...ctx.scanner.summary(imageId), vulns: [] };
    const u = ctx.updates.get(imageId);
    let update = updateSummary(u);
    if (u?.status === 'done' && u.inRegistry) {
      const { name } = parseRef(u.ref);
      const tags = [...new Set([...(u.newerBuild ? [u.tag] : []), ...Object.values(u.candidates || {})])];
      const compares = tags.map((tag) => {
        const r = ctx.scanner.refResult(`${name}:${tag}`);
        if (!r) return { tag, status: 'never' };
        if (r.status !== 'done') return { tag, status: r.status, phase: r.phase, error: r.error };
        const done = { tag, status: 'done', scannedAt: r.scannedAt, counts: r.counts, total: r.total };
        return keys ? { ...done, ...diffScans(keys, r.keys || []) } : done;
      });
      // A newer build may already be pulled while the containers still run the old one.
      const local = await docker.getImage(u.ref).inspect().catch(() => null);
      update = { ...update, ref: u.ref, name, compares, pulledNotRunning: Boolean(local && local.Id !== imageId) };
    }
    const apEntry = ctx.patchState.entryFor(imageId);
    const ap = apEntry?.entry || null;
    let appliedOut = null;
    if (ap) {
      const backupIds = [...new Set(Object.values(ap.tags || {}).filter(validImageId))];
      let original = ap.original || ctx.apply.backupSnapshot(backupIds);
      if (original && !ap.original) { ap.original = original; ctx.patchState.save(); }
      if (!original && backupIds.length) {
        let id = backupIds[0];
        for (const candidate of backupIds) {
          if ((await docker.getImage(candidate).inspect().catch(() => null))?.Id) { id = candidate; break; }
        }
        let s = ctx.scanner.summary(id);
        if (s.status === 'never' && (await ctx.scanner.info()).available) {
          ctx.scanner.scan(id);
          s = ctx.scanner.summary(id);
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
        ...patchState(ap, ctx.updates.get(imageId), { maxAgeDays: ctx.PATCH_MAX_AGE_DAYS }),
      };
    }
    return {
      ...rest,
      scanned: Boolean(detail),
      patch: await ctx.patches.patchInfo(imageId, target?.refs[0] || null, detail ? rest : null, detail ? keys : null),
      // Package fixes are derived from the findings, so recompute them to keep the upgrade commands
      // current (they change as remediation improves) without requiring a rescan.
      packages: Array.isArray(detail?.packages) && detail.packages.length ? detail.packages : packageFixes(rest.vulns),
      applied: appliedOut,
      patchedReady: target?.patchedReady || null,
      update,
      apply: target ? ctx.targets.applyPlan(target) : { projects: [], standalone: [] },
    };
  }

  async function securityScan({ imageId, all = false } = {}) {
    if (!(await ctx.scanner.info()).available) throw httpError(503, 'The vulnerability scanner (trivy) is not available in this image.');
    const targets = await ctx.targets.imageTargets();
    let chosen;
    if (all) {
      // Skip images scanned in the last day; Rescan on one image forces a fresh scan.
      chosen = targets.filter((t) => {
        const s = ctx.scanner.summary(t.imageId);
        return s.status === 'error' || scanDue(s, SCAN_ALL_MAX_AGE_MS);
      });
    } else {
      if (!validImageId(imageId)) throw httpError(400, 'bad image id');
      chosen = targets.filter((t) => t.imageId === imageId);
      if (!chosen.length) throw httpError(404, 'image is not used by any container');
    }
    const queued = chosen.filter((t) => ctx.scanner.scan(t.imageId, { lineage: t.containers })).length;
    return { queued };
  }

  /** Look for a newer build of each image's tag and for newer version tags. */
  async function securityUpdates({ imageId, all = false } = {}) {
    const targets = await ctx.targets.imageTargets();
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
      if (ctx.updates.check(t.imageId, { ref, localDigests: t.digests }, { force: !all })) queued += 1;
    }
    return { queued };
  }

  /** Scan a newer build or version straight from its registry, to see what updating would fix. */
  async function securityCompare({ imageId, tag } = {}) {
    if (!validImageId(imageId)) throw httpError(400, 'bad image id');
    if (!(await ctx.scanner.info()).available) throw httpError(503, 'The vulnerability scanner (trivy) is not available in this image.');
    const u = ctx.updates.get(imageId);
    if (u?.status !== 'done') throw httpError(409, 'check this image for updates first');
    const allowed = [...(u.newerBuild ? [u.tag] : []), ...Object.values(u.candidates || {})];
    if (!allowed.includes(tag)) throw httpError(400, 'not an update for this image');
    const ref = `${parseRef(u.ref).name}:${tag}`;
    return { queued: ctx.scanner.scanRef(ref) ? 1 : 0, ref };
  }

  return { securityImage, securityScan, securityUpdates, securityCompare };
}
