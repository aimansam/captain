import { validImageId, validRef } from '../security/scanner.js';
import { backupRef, canonicalRef, isBackupTag, patchedRefFor, tagParts } from './refs.js';
import { recreateCommand } from '../deploy/rebuild.js';
import { explainFailure } from '../core/jobError.js';
import { deployPolicy } from '../core/policy.js';
import { settleHealth } from '../deploy/deploy.js';

// Tag switching for patches: retag the deploy tag to the patched copy (saving the original for
// Revert), recreate the compose services, and roll back if the recreate fails.
export function createApply(ctx, { readOnly = () => process.env.READ_ONLY === 'true' } = {}) {
  const { docker, httpError } = ctx;

  const isBackupRef = (ref) => isBackupTag(ref) || Object.values(ctx.patchState.applied)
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
  // and backfill their finding counts when the old scan result is still around. Read-only mode adds
  // no tags; the next start without it does. The counts are Captain's own notes.
  async function backfillBackups() {
    let changed = false;
    for (const e of Object.values(ctx.patchState.applied)) {
      for (const [ref, prevId] of readOnly() ? [] : Object.entries(e.tags || {})) {
        if (await tagBackup(ref, prevId)) changed = true;
      }
      if (!e.original) {
        const snap = backupSnapshot(Object.values(e.tags || {}));
        if (snap) { e.original = snap; changed = true; }
      }
    }
    if (changed) ctx.patchState.save();
  }

  const sleep = (ms) => new Promise((r) => { setTimeout(r, ms).unref(); });
  // Tests shorten the waits; the defaults poll every 2s and need 20s of good health.
  const pollMs = ctx.timing?.pollMs ?? 2000;

  // The finished job, or null when it was lost.
  async function waitJob(jobId) {
    for (;;) {
      await sleep(pollMs);
      let job;
      try { job = await ctx.jobs.jobStatus(jobId); } catch { return null; }
      if (job.status !== 'running') return job;
    }
  }

  // The containers a switch recreated: the switched services of each project.
  async function switchedContainers(check) {
    const out = [];
    for (const { project, services } of check.targets || []) {
      const list = await docker.listContainers({ all: true, filters: { label: [`${ctx.PROJECT_LABEL}=${project}`] } }).catch(() => []);
      for (const c of list) {
        if (services?.length && !services.includes(c.Labels?.['com.docker.compose.service'])) continue;
        const info = await docker.getContainer(c.Id).inspect().catch(() => null);
        if (info) out.push(info);
      }
    }
    return out;
  }

  // Put the original image back on every tag and recreate the services with it, so a switch that
  // failed, or left the app crashing, is undone, and the automatic switch never puts it back.
  async function rollBack(key, cmds, check, reason) {
    const e = ctx.patchState.applied[key];
    delete ctx.patchState.applied[key];
    ctx.patchState.save();
    // Forget the patch result too, so "Patch all" re-patches instead of skipping a rolled-back switch.
    ctx.patches.patcher.forget(key);
    ctx.patches.appPatcher.forget(key);
    if (!e) return;
    ctx.patchState.decline(key, e.patchedId);
    await restoreTags(e.tags);
    await removeBackups(e.tags);
    if (check?.actionId) ctx.actionLog.update(check.actionId, { status: 'rolled-back', error: reason });
    ctx.notify?.({ type: 'rollback', project: (check?.projects || []).join(', ') || null, target: check?.target || null, reason });
    if (!cmds.length) return;
    // The switch job's project lock is released as it finishes; wait for it rather than skip.
    for (let i = 0; i < 30; i += 1) {
      try {
        const job = ctx.jobs.trackedJob(`restore original image for ${check?.target || key.slice(7, 19)}`, cmds, {
          kind: 'rollback', target: check?.target || key.slice(7, 19), by: null, detail: reason, locks: check?.projects || [],
        });
        await waitJob(job.jobId);
        return;
      } catch (err) {
        if (err.status !== 409) break;
        await sleep(pollMs);
      }
    }
    console.error(`[patch] could not recreate ${check?.target || key.slice(7, 19)} with its original image; recreate it manually`);
  }

  // Switches still being watched, by applied-record key: each resolves to { ok, reason } once the
  // recreate job, the health check and any rollback are done.
  const settling = new Map();
  const awaitSwitch = (imageId) =>
    settling.get(imageId) || settling.get(ctx.patchState.entryFor(imageId)?.key) || Promise.resolve(null);

  /**
   * Follow a switch to the end: if the recreate fails, or the recreated containers crash, restart
   * or turn unhealthy before they have run for a while, roll back to the original image.
   */
  function watchSwitch(key, cmds, check, jobId = null) {
    const run = (async () => {
      if (jobId) {
        const job = await waitJob(jobId);
        if (!job) return { ok: true };
        if (job.status !== 'done') {
          const tail = String(job.output || '').trim().split('\n').slice(-3).join(' | ');
          console.error(`[patch] recreating containers for ${check.target} failed; reverting tags${tail ? `: ${tail}` : ''}`);
          await rollBack(key, cmds, check, 'recreating the containers failed');
          return { ok: false, reason: 'Recreating the containers with the patched copy failed, so the original image is back.' };
        }
      }
      if (!ctx.patchState.applied[key]) return { ok: true }; // reverted in the meantime
      if (deployPolicy().requireHealthCheck && check.targets?.length) {
        const r = await settleHealth({
          inspect: () => switchedContainers(check), since: check.since, timeoutMs: ctx.jobs.healthTimeoutMs(),
          empty: 'no container is running after the switch', pollMs, settleMs: ctx.timing?.settleMs,
        });
        if (r.status !== 'healthy' && ctx.patchState.applied[key]) {
          console.error(`[patch] ${check.target}: ${r.reason} on the patched copy; rolling back`);
          await rollBack(key, cmds, check, `health check failed: ${r.reason}`);
          return { ok: false, reason: `The patched copy failed its health check (${r.reason}), so the original image is back.` };
        }
      }
      const e = ctx.patchState.applied[key];
      if (e?.check) { delete e.check; ctx.patchState.save(); }
      return { ok: true };
    })().catch((err) => {
      console.error(`[patch] watching the switch for ${check.target} failed: ${err.message}`);
      return { ok: true };
    }).finally(() => { if (settling.get(key) === run) settling.delete(key); });
    settling.set(key, run);
    return run;
  }

  // Captain restarted while a switch was being checked: check it again, if it is recent. Not in
  // read-only mode: a failed check retags images and recreates containers.
  function resumeChecks() {
    for (const [key, e] of Object.entries(ctx.patchState.applied)) {
      if (!e?.check) continue;
      if (Date.now() - (e.check.since || 0) > 30 * 60_000) {
        delete e.check;
        ctx.patchState.save();
        continue;
      }
      if (readOnly()) {
        console.warn(`[patch] ${e.check.target || key.slice(7, 19)}: the health check after its patch switch was cut short by a restart and isn't resumed in read-only mode`);
        continue;
      }
      watchSwitch(key, e.check.cmds || [], e.check);
    }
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
    let actionId = null;
    const actionTarget = target.refs[0] || target.tags[0] || imageId.slice(7, 19);
    const since = Date.now();
    try {
      if (cmds.length) {
        const job = ctx.jobs.trackedJob(`use patched copy for ${actionTarget}`, cmds, {
          kind: 'apply', target: actionTarget, detail: source, locks: projects,
        });
        jobId = job.jobId;
        actionId = job.actionId || null;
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
    // What the health check after the switch looks at; kept on the record until it passes, so a
    // restart in the middle checks again.
    const check = jobId ? {
      target: actionTarget, projects, since, actionId, cmds,
      targets: plan.projects.filter((p) => !p.self && p.rebuildable && p.dir && p.files?.length)
        .map((p) => ({ project: p.project, services: p.services })),
    } : null;
    ctx.patchState.applied[key] = { source, patchedId, tags, projects, jobId, at: Date.now(), original, ...(check ? { check } : {}) };
    ctx.patchState.save();
    ctx.patchState.undecline(key);
    if ((await ctx.scanner.info()).available) ctx.scanner.scan(patchedId, { lineage: target.containers });
    if (jobId) watchSwitch(key, cmds, check, jobId);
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
    // Reverted on purpose: the automatic switch must not bring this copy back.
    ctx.patchState.decline(key, entry.patchedId);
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
    backupSnapshot, backfillBackups, watchSwitch, awaitSwitch, resumeChecks, applyPatchNow, securityApplyPatch, revertNow, securityRevert,
  };
}
