import { patchState } from '../core/policy.js';
import { appPatchBlockedReason, appPatchOffer, patchPlan } from '../patching/patch.js';
import { changeOver, computeScore, imageExposure, priorityOf, rescoredOn } from './score.js';
import { scanHoursOf } from './refresh.js';
import { updateSummary, patchResultSummary } from './targets.js';

// Read-only security endpoints: scanner status, per-image progress, the image list, and the score.
export function createSecurityRead(ctx) {
  async function securityStatus() {
    return { ...(await ctx.scanner.info()), ...ctx.scanner.busy(), checkingUpdates: ctx.updates.busy() };
  }

  function securityProgress() {
    const scans = ctx.scanner.progress();
    const checks = ctx.updates.progress();
    const patches = ctx.patches.patcher.progress();
    const appPatches = ctx.patches.appPatcher.progress();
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

  async function securityImages() {
    const [targets, containers, tool, info] = await Promise.all([
      ctx.targets.imageTargets(), ctx.containers.listContainers(), ctx.patches.copaStatus(), ctx.scanner.info(),
    ]);
    const byName = new Map(containers.map((c) => [c.name, c]));
    const ids = new Set(targets.map((t) => t.imageId));
    ctx.targets.forgetStalePatches(targets);
    ctx.scanner.forget(new Set([...ids, ...ctx.patches.patcher.patchedIds(), ...ctx.patches.appPatcher.patchedIds(), ...ctx.patchState.backupIds()]));
    ctx.updates.forget(ids);
    // Images that came into use without a scan (a patched copy, an updated tag) are scanned right
    // away, so switching to them shows results without a manual Scan click.
    if (info.available) {
      for (const t of targets) {
        if (ctx.scanner.summary(t.imageId).status === 'never') ctx.scanner.scan(t.imageId, { lineage: t.containers });
      }
    }
    return targets
      .map(({ users, digests, refs, staleContainers, ...t }) => {
        const ref = refs[0] || null;
        const scan = ctx.scanner.summary(t.imageId);
        const e = ctx.patches.entryForImage(t.imageId);
        const upd = ctx.updates.get(t.imageId);
        const appliedEntry = ctx.patchState.for(t.imageId);
        const appDetail = ctx.scanner.detail(t.imageId);
        const i = {
          ...t, ref, ...scan, pendingRecreate: staleContainers, update: updateSummary(upd),
          patchState: patchState(appliedEntry, upd, { maxAgeDays: ctx.PATCH_MAX_AGE_DAYS }),
          patch: {
            available: tool.available, reason: tool.available ? null : tool.reason,
            plan: patchPlan({ ref, scan }),
            appPlan: appPatchOffer(ref, appDetail),
            appBlocked: appPatchBlockedReason(appDetail),
            result: patchResultSummary(e),
          },
          backup: Boolean(ctx.patchState.applied[t.imageId] && ctx.patchState.applied[t.imageId].patchedId !== t.imageId),
          exposure: imageExposure(t.containers, byName),
        };
        return { ...i, priority: priorityOf(i) };
      })
      .sort((a, b) => b.containers.length - a.containers.length || (a.tags[0] || '').localeCompare(b.tags[0] || ''));
  }

  async function computeCurrentScore() {
    const [checks, images, containers] = await Promise.all([
      ctx.securityConfig.securityChecks(), securityImages(), ctx.containers.listContainers(),
    ]);
    return computeScore({ checks: checks.checks, daemon: checks.daemon, images, containers });
  }

  async function securityScore() {
    const s = await computeCurrentScore();
    const history = ctx.scoreHistory.record(s.score);
    return { ...s, rescanHours: scanHoursOf(), history: history.slice(-60), change: changeOver(history), rescoredOn: rescoredOn(history.slice(-60)) };
  }

  return { securityStatus, securityProgress, securityImages, computeCurrentScore, securityScore };
}
