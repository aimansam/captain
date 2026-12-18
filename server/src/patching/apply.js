import { validImageId, validRef } from '../security/scanner.js';
import { backupRef, canonicalRef, patchedRefFor, tagParts } from './refs.js';
import { recreateCommand } from '../deploy/rebuild.js';
import { explainFailure } from '../core/jobError.js';

// Tag switching for patches: retag the deploy tag to the patched copy (saving the original for
// Revert), recreate the compose services, and roll back if the recreate fails.
export function createApply(ctx) {
  const { docker, httpError } = ctx;

  const isBackupRef = (ref) => Object.values(ctx.patchState.applied)
    .some((e) => Object.keys(e.tags || {}).some((k) => backupRef(k) === ref));

  // Tag `imageId` as `ref`, untagging any other image already on that tag first: Docker 29's
  // containerd image store rejects tagging over an existing tag ("AlreadyExists").
  async function retagImage(imageId, ref) {
    const parts = tagParts(ref);
    if (!parts || !validImageId(imageId)) return false;
    const cur = await docker.getImage(ref).inspect().catch(() => null);
    if (cur?.Id && cur.Id !== imageId) {
      // Only untag if the current image keeps another tag, so we never delete a running image.
      const others = (cur.RepoTags || []).filter((t) => t !== ref && t !== '<none>:<none>');
      if (others.length) await docker.getImage(ref).remove({ force: true }).catch(() => {});
    }
    await docker.getImage(imageId).tag({ repo: parts.repo, tag: parts.tag });
    return true;
  }

  const tagBackup = async (ref, prevId) => {
    const backup = backupRef(ref);
    if (!backup || !validImageId(prevId)) return false;
    return retagImage(prevId, backup);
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
      if (!validImageId(prevId)) continue;
      if (await retagImage(prevId, ref)) restored.push(ref);
    }
    return restored;
  };

  // Counts of an original backup image, for the "Original backup: N findings (not counted)" note.
  // A tiny snapshot is kept on the applied record so it survives scan cleanup and restarts.
  function backupSnapshot(ids = []) {
    for (const id of ids) {
      if (!validImageId(id)) continue;
      const s = ctx.scanner.summary(id);
      if (s.status === 'done' && s.counts) {
        return { imageId: id, total: s.total ?? 0, fixable: s.fixable ?? 0, counts: s.counts, scannedAt: s.scannedAt || null };
      }
    }
    return null;
  }

  // Existing installs stored replaced images as dangling IDs; give them their backup tags on start
  // and backfill their finding counts when the old scan result is still around.
  async function backfillBackups() {
    let changed = false;
    for (const e of Object.values(ctx.patchState.applied)) {
      for (const [ref, prevId] of Object.entries(e.tags || {})) {
        if (await tagBackup(ref, prevId)) changed = true;
      }
      if (!e.original) {
        const snap = backupSnapshot(Object.values(e.tags || {}));
        if (snap) { e.original = snap; changed = true; }
      }
    }
    if (changed) ctx.patchState.save();
  }

  // If recreating with the patched copy fails, put the old tags back and recreate again, so no
  // service is left half-switched.
  function watchFailedSwitch(jobId, imageId, cmds) {
    (async () => {
      for (;;) {
        await new Promise((r) => setTimeout(r, 2000).unref());
        let job;
        try { job = await ctx.jobs.jobStatus(jobId); } catch { return; }
        if (job.status === 'running') continue;
        if (job.status === 'done') return;
        if (job.status === 'failed') {
          const tail = String(job.output || '').trim().split('\n').slice(-3).join(' | ');
          console.error(`[patch] recreating containers for ${imageId.slice(7, 19)} failed; reverting tags${tail ? `: ${tail}` : ''}`);
        }
        const e = ctx.patchState.applied[imageId];
        delete ctx.patchState.applied[imageId];
        ctx.patchState.save();
        // Forget the patch result too, so "Patch all" re-patches instead of skipping a rolled-back switch.
        ctx.patches.patcher.forget(imageId);
        ctx.patches.appPatcher.forget(imageId);
        if (!e) return;
        await restoreTags(e.tags);
        await removeBackups(e.tags);
        if (cmds.length) {
          try {
            ctx.jobs.trackedJob(`restore original image for ${imageId.slice(7, 19)}`, cmds, {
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
    const target = (await ctx.targets.imageTargets(true)).find((t) => t.imageId === imageId);
    if (!target) throw httpError(404, 'image is not used by any container');
    if (target.users.length && target.users.every((u) => u.self)) {
      throw httpError(409, "Captain can't switch its own image: rebuild it with the install script or docker compose.");
    }
    const existing = ctx.patchState.entryFor(imageId);
    const key = existing?.key || imageId;
    let patchedId = null;
    const deployRefs = [...new Set([...target.refs, ...target.tags].map(canonicalRef))]
      .filter((ref) => !isBackupRef(ref));
    if (source === 'app') {
      for (const ref of deployRefs) {
        if (!validRef(ref)) continue;
        const img = await docker.getImage(patchedRefFor(ref)).inspect().catch(() => null);
        if (img?.Id) { patchedId = img.Id; break; }
      }
      if (!patchedId) throw httpError(409, 'No <tag>-patched image in Docker: build it first with the one-line command.');
    } else {
      const e = ctx.patches.patcher.get(key);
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
      await retagImage(patchedId, ref);
      tagged.push(ref);
    }
    if (!tagged.length) throw httpError(409, 'The containers run by digest, so retagging will not change what compose uses.');
    if (!Object.keys(tags).length) {
      throw httpError(409, 'The patched image is identical to the one already running, so there is nothing to switch.');
    }
    const plan = ctx.targets.applyPlan(target);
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
        jobId = ctx.jobs.trackedJob(`use patched copy for ${actionTarget}`, cmds, {
          kind: 'apply', target: actionTarget, detail: source, locks: projects,
        }).jobId;
      } else {
        ctx.actionLog.add({
          kind: 'apply', target: actionTarget, detail: source, status: 'done', endedAt: Date.now(),
          error: null,
        });
      }
    } catch (e) {
      console.error(`[patch] could not start recreate for ${target.refs[0] || key.slice(7, 19)}; restoring tags: ${e.message}`);
      await restoreTags(tags);
      if (before) ctx.patchState.applied[key] = before; else delete ctx.patchState.applied[key];
      ctx.patchState.save();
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
    ctx.patchState.applied[key] = { source, patchedId, tags, projects, jobId, at: Date.now(), original };
    ctx.patchState.save();
    if ((await ctx.scanner.info()).available) ctx.scanner.scan(patchedId, { lineage: target.containers });
    if (jobId) watchFailedSwitch(jobId, key, cmds);
    return { tagged, jobId, projects, manual, standalone: plan.standalone, blocked, backups: ctx.patchState.applied[key].tags };
  }

  async function securityApplyPatch(opts) {
    ctx.patchState.appliedInFlight += 1;
    try { return await applyPatchNow(opts); } finally { ctx.patchState.appliedInFlight -= 1; }
  }

  async function revertNow({ imageId } = {}) {
    if (!validImageId(imageId)) throw httpError(400, 'bad image id');
    const key = ctx.patchState.applied[imageId] ? imageId : Object.keys(ctx.patchState.applied).find((k) => ctx.patchState.applied[k].patchedId === imageId);
    const entry = key ? ctx.patchState.applied[key] : null;
    if (!entry) throw httpError(409, 'This image was not switched from a patched copy.');
    const reverted = await restoreTags(entry.tags);
    if (!reverted.length) {
      throw httpError(409, 'The original image is no longer in Docker; pull its tag again (docker compose pull) and retry.');
    }
    delete ctx.patchState.applied[key];
    ctx.patchState.save();
    await removeBackups(entry.tags);
    const target = (await ctx.targets.imageTargets(true)).find((t) => t.imageId === imageId || t.imageId === key);
    let jobId = null;
    let projects = [];
    let manual = [];
    let standalone = [];
    let blocked = [];
    if (target) {
      const plan = ctx.targets.applyPlan(target);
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
        jobId = ctx.jobs.trackedJob(`restore original image for ${actionTarget}`, cmds, {
          kind: 'revert', target: actionTarget, detail: entry.source || 'os', locks: projects,
        }).jobId;
      } else {
        ctx.actionLog.add({
          kind: 'revert', target: actionTarget, detail: entry.source || 'os', status: 'done', endedAt: Date.now(),
          error: null,
        });
      }
    }
    return { reverted, jobId, projects, manual, standalone, blocked };
  }

  async function securityRevert(opts) {
    ctx.patchState.appliedInFlight += 1;
    try { return await revertNow(opts); } finally { ctx.patchState.appliedInFlight -= 1; }
  }

  return {
    isBackupRef, retagImage, tagBackup, removeBackup, removeBackups, restoreTags,
    backupSnapshot, backfillBackups, watchFailedSwitch, applyPatchNow, securityApplyPatch, revertNow, securityRevert,
  };
}
