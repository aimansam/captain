import { validImageId, validRef } from '../security/scanner.js';
import { patchedRefFor, tagParts } from '../patching/refs.js';
import { patchedTag } from '../patching/patch.js';
import { buildDeployChanges, settleHealth } from './deploy.js';
import { composeSpec, getJob as jobStatus, isRebuildable, recreateCommand, startJob } from './rebuild.js';
import { explainFailure } from '../core/jobError.js';
import { deployPolicy } from '../core/policy.js';

// Job runner and the background lifecycle hooks that follow an update/rebuild/patch job to
// completion (health gate, rescan, re-patch, rollback). All state comes from ctx.
export function createJobs(ctx) {
  const { docker, PROJECT_LABEL } = ctx;

  const healthTimeoutMs = () => Math.max(1000, Number(process.env.DEPLOY_HEALTH_TIMEOUT_SEC ?? 90) * 1000);

  // Start a job and record its lifecycle in the recent-actions history.
  function trackedJob(project, cmds, { bin = 'docker', kind = 'rebuild', target = project, detail = null, locks = [], actionKey = null, by = undefined } = {}) {
    let release = null;
    try {
      if (locks.length) release = ctx.projectLocks.acquire(locks, kind);
      const action = ctx.actionLog.add({
        kind, target, detail, ...(by === undefined ? {} : { by }),
        project: ['update', 'rebuild', 'promote', 'deploy'].includes(kind) ? project : null,
        status: 'running',
        key: actionKey || `${kind}:${target}${detail ? `:${detail}` : ''}`,
      });
      if (action.deduped) {
        release?.();
        release = null;
        throw Object.assign(new Error(`this action is already running (${kind} ${target})`), { status: 409 });
      }
      const job = startJob(project, cmds, {
        bin,
        onFinish: (finished) => {
          ctx.actionLog.update(action.id, {
            jobId: finished.id,
            status: finished.status === 'done' ? 'done' : finished.status === 'failed' ? 'failed' : finished.status,
            endedAt: finished.endedAt || Date.now(),
            error: finished.errorSummary || null,
          });
          if (finished.status === 'failed') {
            ctx.notify({ type: 'job_failed', kind, target, project: action.project, jobId: finished.id, error: finished.errorSummary });
          }
          release?.();
        },
      });
      ctx.actionLog.update(action.id, { jobId: job.jobId });
      job.actionId = action.id;
      return job;
    } catch (e) {
      release?.();
      throw e;
    }
  }

  // Remember the image IDs behind each deploy tag before a rebuild/update, so an unhealthy deploy can
  // put those tags back and recreate the containers.
  async function imageDigest(imageId) {
    const info = await docker.getImage(imageId).inspect().catch(() => null);
    const repoDigest = info?.RepoDigests?.find(Boolean) || null;
    return repoDigest ? repoDigest.split('@')[1] || repoDigest : (validImageId(imageId) ? imageId : null);
  }

  async function captureDeploySnapshot(items) {
    const byRef = new Map();
    for (const c of items) {
      const info = await docker.getContainer(c.Id).inspect().catch(() => null);
      const ref = info?.Config?.Image;
      if (!ref || !validRef(ref) || ref.includes('@')) continue;
      if (validImageId(info?.Image) && !byRef.has(ref)) byRef.set(ref, info.Image);
    }
    const out = [];
    for (const [ref, imageId] of byRef) {
      const scan = ctx.scanner.summary(imageId);
      out.push({ ref, imageId, digest: await imageDigest(imageId), scanTotal: scan.status === 'done' ? scan.total ?? null : null });
    }
    return out;
  }

  // Wait for the update/rebuild job, then wait for healthchecks. On failure restore the previous
  // image tags and recreate the project automatically.
  async function healthGateAfter(jobId, project, snapshot, actionId = null, rollbackOnFail = false) {
    let jobStatusResult;
    let since;
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000).unref());
      let job;
      try { job = jobStatus(jobId); } catch { return; }
      if (job.status === 'running') continue;
      jobStatusResult = job.status;
      since = job.startedAt || 0;
      if (job.status !== 'done' && !(rollbackOnFail && job.status === 'failed')) return;
      break;
    }
    if (jobStatusResult === 'failed') {
      const prevRec = ctx.deployStore.get(project);
      const reason = prevRec?.composeEdit ? 'rebuild after a compose edit failed' : 'rolling update failed';
      if (prevRec) ctx.deployStore.set(project, { ...prevRec, status: 'rolled-back', rolledBackAt: Date.now(), rollbackReason: reason });
      if (ctx.compose?.restoreForRollback(project, prevRec?.composeEdit)) {
        console.error(`[deploy] ${project}: ${reason}; restored the previous ${prevRec.composeEdit.file}`);
      }
      for (const { ref, imageId } of snapshot) {
        const parts = tagParts(ref);
        if (!parts) continue;
        const img = await docker.getImage(imageId).inspect().catch(() => null);
        if (img?.Id) await docker.getImage(imageId).tag({ repo: parts.repo, tag: parts.tag }).catch(() => {});
      }
      const list = await docker.listContainers({ all: true, filters: { label: [`${PROJECT_LABEL}=${project}`] } }).catch(() => []);
      const inspections = (await Promise.all(list.map((c) => docker.getContainer(c.Id).inspect().catch(() => null)))).filter(Boolean);
      const info = inspections.find((c) => c.Config?.Labels?.[PROJECT_LABEL] === project) || inspections[0];
      const spec = composeSpec(info?.Config?.Labels || {});
      if (isRebuildable(spec)) {
        try {
          const j = trackedJob(`rollback ${project}`, [recreateCommand(project, { dir: spec.dir, files: spec.files })], {
            kind: 'rollback', target: project, locks: [project], detail: reason,
          });
          ctx.notify({ type: 'rollback', project, reason, jobId: j.jobId });
        } catch { /* reported by job */ }
      }
      return;
    }
    const inspectProject = async () => {
      const list = await docker.listContainers({
        all: true,
        filters: { label: [`${PROJECT_LABEL}=${project}`] },
      }).catch(() => []);
      return (await Promise.all(list.map((c) => docker.getContainer(c.Id).inspect().catch(() => null)))).filter(Boolean);
    };
    // With the gate off, record what runs and never roll back for health. With it on, the new
    // containers must stay up for a while: one that crashes seconds after starting fails it.
    const result = deployPolicy().requireHealthCheck
      ? await settleHealth({ inspect: inspectProject, since, timeoutMs: healthTimeoutMs(), empty: 'project has no containers after deploy' })
      : { status: 'healthy', inspections: await inspectProject() };
    const { inspections } = result;
    if (result.status === 'healthy') {
      const rec = ctx.deployStore.get(project);
      const current = [];
      for (const c of inspections) {
        const ref = c.Config?.Image;
        if (!ref || !validRef(ref) || ref.includes('@') || !validImageId(c.Image)) continue;
        if (current.some((x) => x.ref === ref)) continue;
        const scan = ctx.scanner.summary(c.Image);
        current.push({ ref, imageId: c.Image, digest: await imageDigest(c.Image), scanTotal: scan.status === 'done' ? scan.total ?? null : null });
      }
      if (rec) ctx.deployStore.set(project, {
        ...rec, status: 'healthy', current, at: rec.at, healthyAt: Date.now(),
        changes: buildDeployChanges(rec.previous, current),
      });
      const deployed = current.map((c) => `${c.ref}${c.digest ? `@${String(c.digest).slice(0, 19)}` : ''}`).join(', ');
      const prev = (rec?.previous || []).map((c) => `${c.ref}${c.digest ? `@${String(c.digest).slice(0, 19)}` : ''}`).join(', ');
      if (actionId) ctx.actionLog.update(actionId, { detail: `healthy${deployed ? ` · ${deployed}` : ''}${prev ? ` · previous: ${prev}` : ''}` });
      ctx.notify({ type: 'deploy_healthy', project, current, previous: rec?.previous || [] });
      return;
    }
    console.error(`[deploy] ${project} failed health gate: ${result.reason}; rolling back`);
    let restored = 0;
    for (const { ref, imageId } of snapshot) {
      const parts = tagParts(ref);
      if (!parts) continue;
      const img = await docker.getImage(imageId).inspect().catch(() => null);
      if (!img?.Id) continue;
      await docker.getImage(imageId).tag({ repo: parts.repo, tag: parts.tag }).then(() => { restored += 1; }).catch(() => {});
    }
    if (actionId) ctx.actionLog.update(actionId, { status: 'rolled-back', error: `health gate failed: ${result.reason}` });
    const prevRec = ctx.deployStore.get(project);
    if (prevRec) ctx.deployStore.set(project, { ...prevRec, status: 'rolled-back', rolledBackAt: Date.now(), rollbackReason: result.reason });
    // A deploy started by Save and rebuild also gets its previous compose file back.
    const composeRestored = Boolean(ctx.compose?.restoreForRollback(project, prevRec?.composeEdit));
    if (!restored && !composeRestored) {
      console.error(`[deploy] ${project}: no previous image tags to restore; recreate manually`);
      ctx.actionLog.add({
        kind: 'rollback', target: project, project, by: null, status: 'failed', at: Date.now(), endedAt: Date.now(),
        detail: `health gate failed: ${result.reason}`, error: 'no previous image tags to restore; recreate manually',
      });
      return;
    }
    const info = inspections.find((c) => c.Config?.Labels?.[PROJECT_LABEL] === project) || inspections[0];
    const spec = composeSpec(info?.Config?.Labels || {});
    if (!isRebuildable(spec)) {
      console.error(`[deploy] ${project}: previous tags restored, but compose files are not reachable; recreate manually`);
      ctx.actionLog.add({
        kind: 'rollback', target: project, project, by: null, status: 'done', at: Date.now(), endedAt: Date.now(),
        detail: `health gate failed: ${result.reason}; tags restored, recreate manually`,
        error: null,
      });
      return;
    }
    try {
      const job = trackedJob(`rollback ${project}`, [recreateCommand(project, { dir: spec.dir, files: spec.files })], {
        kind: 'rollback', target: project, by: null, locks: [project], detail: `health gate failed: ${result.reason}`,
      });
      ctx.notify({ type: 'rollback', project, reason: result.reason, jobId: job.jobId });
      if (actionId) ctx.actionLog.update(actionId, { detail: `rolled back to previous images (job ${job.jobId})` });
    } catch (e) {
      ctx.actionLog.add({
        kind: 'rollback', target: project, project, by: null, status: 'failed', at: Date.now(), endedAt: Date.now(),
        detail: `health gate failed: ${result.reason}`,
        error: explainFailure(e.message, { action: 'Rollback', fallback: e.message }),
      });
    }
  }

  // After a rebuild, scan the project's new images when the old ones had been scanned, so the
  // Vulnerabilities tab shows what the update fixed. Unscanned projects are left alone.
  async function rescanAfter(jobId, project, scannedBefore) {
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000).unref());
      let job;
      try { job = jobStatus(jobId); } catch { return; }
      if (job.status === 'running') continue;
      if (job.status !== 'done') return;
      const targets = (await ctx.targets.imageTargets(true)).filter((t) => t.users.some((u) => u.project === project));
      for (const t of targets) {
        if (scannedBefore && ctx.scanner.summary(t.imageId).status === 'never') ctx.scanner.scan(t.imageId, { lineage: t.containers });
        const ref = t.refs[0];
        if (ref && validRef(ref)) ctx.updates.check(t.imageId, { ref, localDigests: t.digests });
      }
      return;
    }
  }

  // Wait for an update/rebuild job, then patch the new upstream image and switch back to it, so
  // updating a patched OS-patched project keeps the patch without a manual revert/update/patch.
  async function repatchAfter(jobId, project, records) {
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000).unref());
      let job;
      try { job = jobStatus(jobId); } catch { return; }
      if (job.status === 'running') continue;
      if (job.status !== 'done') return;
      break;
    }
    let targets;
    try {
      targets = (await ctx.targets.imageTargets(true)).filter((t) => t.users.some((u) => u.project === project));
    } catch { return; }
    for (const rec of records) {
      delete ctx.patchState.applied[rec.key];
      ctx.patches.patcher.forget(rec.key);
      ctx.patchState.save();
      ctx.apply.removeBackups(rec.tags || {}).catch(() => {});
      const refs = Object.keys(rec.tags || {});
      const target = targets.find((t) => refs.some((ref) => t.refs.includes(ref) || t.tags.includes(ref)));
      const ref = refs[0];
      if (!target || !ref) continue;
      const output = rec.plan?.output || patchedRefFor(ref);
      const slash = output.lastIndexOf('/');
      const colon = output.lastIndexOf(':');
      const plan = {
        ...(rec.plan || {}), ok: true,
        input: rec.plan?.input || ref,
        tag: rec.plan?.tag || (colon > slash ? output.slice(colon + 1) : patchedTag('latest')),
        output,
      };
      delete plan.copaInput; // temporary TMPDIR-prep tag from an earlier patch no longer exists
      try {
        const prepared = await ctx.patches.preparePatchPlan(target.imageId, plan);
        await ctx.patches.patcher.start(target.imageId, prepared, { apply: true });
        console.warn(`[patch] re-patching ${ref} after update`);
        // Patch one image at a time and wait for its switch/recreate job before the next, so two
        // images in the same compose project don't start duplicate compose jobs.
        for (;;) {
          await new Promise((r) => setTimeout(r, 2000).unref());
          const e = ctx.patches.patcher.get(target.imageId);
          if (!e) break;
          if (['queued', 'running'].includes(e.status)) continue;
          // A failed copa run never reaches apply; don't wait forever for applyDone.
          if (e.status === 'done' && e.apply && !e.applyDone && !e.applyError) continue;
          if (e.status === 'done' && e.applyJobId) {
            try { if (jobStatus(e.applyJobId).status === 'running') continue; } catch { /* job gone */ }
          }
          break;
        }
      } catch (e) {
        console.error(`[patch] re-patch after update failed for ${ref}: ${e.message}`);
      }
    }
  }

  return { trackedJob, jobStatus, imageDigest, captureDeploySnapshot, healthGateAfter, healthTimeoutMs, rescanAfter, repatchAfter };
}
