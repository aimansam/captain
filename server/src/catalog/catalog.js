import { composeSpec, isRebuildable, recreateCommand, validProjectName } from '../deploy/rebuild.js';
import { environmentOf } from '../deploy/environments.js';
import { tagParts } from '../patching/refs.js';

// Environment promotion and manual rollback.
export function createCatalog(ctx) {
  const { docker, httpError, isSelf, assertDiskSpace, PROJECT_LABEL } = ctx;

  /** Promote a healthy staging project deploy to a project in another environment. */
  async function promoteProject(project, { to } = {}) {
    if (!validProjectName(project) || !validProjectName(to)) throw httpError(400, 'bad project name');
    if (project === to) throw httpError(400, 'source and target must differ');
    const src = ctx.deployStore.get(project);
    if (!src || src.status !== 'healthy' || !src.current?.length) {
      throw httpError(409, 'Source project has no healthy deploy to promote.');
    }
    const srcEnv = environmentOf(project);
    const dstEnv = environmentOf(to);
    if (!srcEnv || !dstEnv) throw httpError(409, 'Set CAPTAIN_ENVIRONMENTS labels for both source and target projects.');
    if (srcEnv === dstEnv) throw httpError(409, 'Promotion requires source and target in different environments.');
    const job = await ctx.deploy.startRebuild(to, { pull: true, promoteFrom: project });
    return {
      jobId: job.jobId, from: project, to,
      sourceDigests: (src.current || []).map((c) => ({ ref: c.ref, digest: c.digest || null })),
    };
  }

  /** Manually roll a project back to the image tags recorded before its last deploy. */
  async function rollbackProject(project) {
    if (!validProjectName(project)) throw httpError(400, 'bad project name');
    const rec = ctx.deployStore.get(project);
    if (!rec?.previous?.length) throw httpError(409, 'No previous deploy is recorded for this project.');
    if (rec.status === 'rolled-back') throw httpError(409, 'This project is already rolled back to the previous deploy.');
    const items = await docker.listContainers({
      all: true,
      filters: { label: [`${PROJECT_LABEL}=${project}`] },
    });
    if (!items.length) throw httpError(404, 'project not found');
    if (items.some((c) => isSelf(c.Id))) throw httpError(409, "Captain can't roll itself back.");
    const spec = composeSpec(items[0].Labels);
    if (!isRebuildable(spec)) {
      throw httpError(409, `Compose files are not reachable from Captain. Mount ${spec?.dir ?? 'the project folder'} at the same path (read-only is fine).`);
    }
    assertDiskSpace('roll back this project');
    let restored = 0;
    for (const { ref, imageId } of rec.previous) {
      const parts = tagParts(ref);
      if (!parts) continue;
      const img = await docker.getImage(imageId).inspect().catch(() => null);
      if (!img?.Id) continue;
      await docker.getImage(imageId).tag({ repo: parts.repo, tag: parts.tag }).then(() => { restored += 1; }).catch(() => {});
    }
    // A deploy started by Save and rebuild also gets its previous compose file back.
    const composeRestored = Boolean(ctx.compose?.restoreForRollback(project, rec.composeEdit));
    if (!restored && !composeRestored) throw httpError(409, 'The previous images are no longer in Docker; recreate this project manually.');
    const prev = rec.previous[0];
    const job = ctx.jobs.trackedJob(`rollback ${project}`, [recreateCommand(project, { dir: spec.dir, files: spec.files })], {
      kind: 'rollback', target: project, locks: [project],
      detail: `manual rollback${prev?.digest ? ` to ${String(prev.digest).slice(0, 19)}` : ''}${composeRestored ? ' and the previous compose file' : ''}`,
    });
    ctx.deployStore.set(project, { ...rec, status: 'rolled-back', rolledBackAt: Date.now(), rollbackJobId: job.jobId });
    return { jobId: job.jobId, restored };
  }

  return { promoteProject, rollbackProject };
}
