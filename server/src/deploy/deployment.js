import { composeSpec, commandsFor, isRebuildable, rolloutCommandsFor, validProjectName } from './rebuild.js';

// Rebuild/update/promote entry point, and the applied-patch records that belong to a project.
export function createDeploy(ctx) {
  const { docker, httpError, isSelf, assertDiskSpace, PROJECT_LABEL } = ctx;

  // Applied OS patches that belong to this project's containers. App patches are reported separately.
  function patchesForItems(items) {
    const ids = new Set(items.map((c) => c.ImageID));
    const os = [];
    const app = [];
    for (const [key, e] of Object.entries(ctx.patchState.applied)) {
      if (!e) continue;
      const tagIds = Object.values(e.tags || {});
      const affects = ids.has(key) || ids.has(e.patchedId) || tagIds.some((id) => ids.has(id));
      if (!affects) continue;
      if (e.source === 'app') app.push(Object.keys(e.tags || {})[0] || key.slice(7, 19));
      else {
        os.push({
          key, tags: e.tags || {}, patchedId: e.patchedId,
          plan: ctx.patches.patcher.get(key)?.plan || null,
        });
      }
    }
    return { os, app };
  }

  async function startRebuild(project, { pull = false, promoteFrom = null, composeEdit = null } = {}) {
    if (!validProjectName(project)) throw httpError(400, 'bad project name');
    const items = await docker.listContainers({
      all: true,
      filters: { label: [`${PROJECT_LABEL}=${project}`] },
    });
    // A project in the stacks folder that was never started has no containers yet: deploy it from its folder.
    const firstStart = !items.length;
    const rootSpec = firstStart ? ctx.composeProjects?.rootSpec(project) : null;
    if (firstStart && !rootSpec) throw httpError(404, 'project not found');
    if (items.some((c) => isSelf(c.Id))) {
      throw httpError(409, "Captain can't rebuild itself. Run `docker compose up -d --build` on the host instead.");
    }
    assertDiskSpace(pull ? 'update this project' : 'rebuild this project');
    const patches = patchesForItems(items);
    if (patches.app.length) {
      throw httpError(409, `This project uses an app patch (${patches.app.join(', ')}); revert it before updating, since app patches need a rebuild after updating.`);
    }
    const spec = rootSpec || composeSpec(items[0].Labels);
    if (!isRebuildable(spec)) {
      throw httpError(409, `Compose files are not reachable from Captain. Mount ${spec?.dir ?? 'the project folder'} at the same path (read-only is fine).`);
    }
    const scannedBefore = items.some((c) => ctx.scanner.summary(c.ImageID).status === 'done');
    const snapshot = await ctx.jobs.captureDeploySnapshot(items).catch(() => []);
    ctx.deployStore.set(project, {
      project, at: Date.now(), status: 'deploying', previous: snapshot, current: [], kind: pull ? 'update' : 'rebuild',
      // Set by Save and rebuild in the compose editor: a rollback restores the previous file too.
      ...(composeEdit ? { composeEdit } : {}),
    });
    const rolling = process.env.ROLLOUT_ONE_BY_ONE === 'true';
    const waitSec = Math.max(5, Number(process.env.ROLLOUT_WAIT_TIMEOUT_SEC || 120));
    const { cmds, services } = rolling
      ? await rolloutCommandsFor(project, spec, { pull, waitSec })
      : { cmds: commandsFor(project, spec, { pull }), services: [] };
    const kind = promoteFrom ? 'promote' : pull ? 'update' : firstStart ? 'deploy' : 'rebuild';
    const sourceDigest = promoteFrom ? ctx.deployStore.get(promoteFrom)?.current?.[0]?.digest || null : null;
    const job = ctx.jobs.trackedJob(project, cmds, {
      kind, target: project, locks: [project],
      detail: firstStart ? `first start from ${spec.files[0]}` : composeEdit
        ? `after editing ${composeEdit.file.split('/').pop()}${snapshot.length ? ` · previous: ${snapshot.map((s) => s.ref).join(', ')}` : ''}`
        : promoteFrom
        ? `promoted from ${promoteFrom}${sourceDigest ? `@${String(sourceDigest).slice(0, 19)}` : ''}`
        : rolling && services.length > 1
        ? `rolling: ${services.join(' → ')}${snapshot.length ? ` · previous: ${snapshot.map((s) => `${s.ref}${s.digest ? `@${String(s.digest).slice(0, 19)}` : ''}`).join(', ')}` : ''}`
        : (snapshot.length ? `previous: ${snapshot.map((s) => `${s.ref}${s.digest ? `@${String(s.digest).slice(0, 19)}` : ''}`).join(', ')}` : null),
    });
    ctx.jobs.rescanAfter(job.jobId, project, scannedBefore).catch(() => {});
    // A first start has nothing to roll back to; its job output says how it went.
    if (!firstStart) ctx.jobs.healthGateAfter(job.jobId, project, snapshot, job.actionId, rolling || Boolean(composeEdit)).catch(() => {});
    if (patches.os.length) ctx.jobs.repatchAfter(job.jobId, project, patches.os).catch(() => {});
    return job;
  }

  return { startRebuild, patchesForItems };
}
