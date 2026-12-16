import { composeSpec, isRebuildable, recreateCommand, validProjectName } from '../deploy/rebuild.js';
import { environmentOf, parseEnvironments } from '../deploy/environments.js';
import { deployPolicy } from '../core/policy.js';
import { updateSummary } from '../security/targets.js';
import { tagParts } from '../patching/refs.js';
import { validRef } from '../security/scanner.js';

// Deploy catalog, environment promotion/rollback, and the auto-update scheduler.
export function createCatalog(ctx) {
  const { docker, httpError, isSelf, assertDiskSpace, PROJECT_LABEL } = ctx;

  async function checkAllUpdates() {
    for (const t of await ctx.targets.imageTargets()) {
      const ref = t.refs[0];
      if (ref && validRef(ref)) ctx.updates.check(t.imageId, { ref, localDigests: t.digests }, { force: true });
    }
    await ctx.updates.idle();
  }

  async function securityCatalog() {
    const [targets, auto] = await Promise.all([ctx.targets.imageTargets(), ctx.autoUpdater.overview()]);
    const autoOf = new Map((auto.projects || []).map((p) => [p.project, p]));
    const projects = new Map();
    for (const t of targets) {
      const ref = t.refs[0] || t.tags[0] || null;
      const update = updateSummary(ctx.updates.get(t.imageId));
      const ap = ctx.patchState.for(t.imageId);
      const scan = ctx.scanner.summary(t.imageId);
      for (const u of t.users) {
        if (!u.project) continue;
        const p = projects.get(u.project) || { project: u.project, images: [], services: [] };
        if (ref && !p.images.includes(ref)) p.images.push(ref);
        const service = u.service || '(no service label)';
        if (!p.services.some((s) => s.service === service && s.container === u.name)) {
          p.services.push({
            service: u.service || null,
            container: u.name,
            ref,
            imageId: t.imageId,
            digest: t.digests?.[0] || null,
            update: update && update.status === 'done'
              ? { newerBuild: Boolean(update.newerBuild), candidates: update.candidates || {} }
              : null,
            patch: ap ? { source: ap.source || 'os', patchedId: ap.patchedId } : null,
            scan: scan.status === 'done' ? { total: scan.total ?? 0, fixable: scan.fixable ?? 0 } : null,
          });
        }
        projects.set(u.project, p);
      }
    }
    return {
      projects: [...projects.values()].map((p) => ({
        ...p,
        auto: Boolean(autoOf.get(p.project)?.auto),
        eligible: autoOf.get(p.project)?.eligible ?? false,
        patched: p.services.some((s) => s.patch),
        rolling: process.env.ROLLOUT_ONE_BY_ONE === 'true',
        environment: environmentOf(p.project),
        deploy: ctx.deployStore.get(p.project),
      })).sort((a, b) => a.project.localeCompare(b.project)),
      policies: {
        ...deployPolicy(),
        maintenanceWindow: auto.maintenanceWindow || null,
        healthCheck: process.env.POLICY_REQUIRE_HEALTH_CHECK === 'true' || process.env.DEPLOY_HEALTH_CHECK !== 'false',
        healthTimeoutSec: Number(process.env.DEPLOY_HEALTH_TIMEOUT_SEC ?? 90),
        rolloutOneByOne: process.env.ROLLOUT_ONE_BY_ONE === 'true',
        rolloutWaitSec: Number(process.env.ROLLOUT_WAIT_TIMEOUT_SEC || 120),
        environments: Object.fromEntries(parseEnvironments()),
      },
    };
  }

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
    if (!restored) throw httpError(409, 'The previous images are no longer in Docker; recreate this project manually.');
    const prev = rec.previous[0];
    const job = ctx.jobs.trackedJob(`rollback ${project}`, [recreateCommand(project, { dir: spec.dir, files: spec.files })], {
      kind: 'rollback', target: project, locks: [project],
      detail: `manual rollback${prev?.digest ? ` to ${String(prev.digest).slice(0, 19)}` : ''}`,
    });
    ctx.deployStore.set(project, { ...rec, status: 'rolled-back', rolledBackAt: Date.now(), rollbackJobId: job.jobId });
    return { jobId: job.jobId, restored };
  }

  return { securityCatalog, promoteProject, rollbackProject, checkAllUpdates };
}
