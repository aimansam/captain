import { CHECKS, buildReport, daemonReport } from './security.js';
import { configFix } from './remedy.js';
import { openFindings } from './review.js';
import { isActive } from '../containers/states.js';

// Container configuration findings (privileged, no memory limit, latest tag, …) and their review state.
export function createSecurityConfig(ctx) {
  const { docker, httpError } = ctx;

  // Leaves out a container whose settings couldn't be read, such as one removed a moment ago.
  async function readContainers() {
    return (await ctx.containers.listContainers())
      .map((c) => ({
        id: c.id, name: c.name, project: c.project, running: isActive(c.state),
        findings: ctx.inspectCache.get(c.id)?.findings,
      }))
      .filter((c) => c.findings);
  }

  async function securityChecks() {
    const [containers, info] = await Promise.all([readContainers(), docker.info()]);
    const report = buildReport(containers);
    return { ...report, daemon: daemonReport(info), changes: ctx.reviews.changes(openFindings(report)) };
  }

  async function securityReview() {
    return ctx.reviews.review(openFindings(buildReport(await readContainers())));
  }

  /** Sends high findings that are new to the notification webhook. */
  async function alertNewFindings() {
    return ctx.findingAlerts.check(await readContainers());
  }

  async function securityFix(id, check) {
    if (!CHECKS[check]) throw httpError(400, 'unknown check');
    const c = docker.getContainer(id);
    const info = await c.inspect();
    const image = await docker.getImage(info.Image).inspect().catch(() => null);
    const ctxLocal = { imageLabels: image?.Config?.Labels || {} };
    if (check === 'no-memory-limit' && info.State?.Running) {
      const st = await c.stats({ stream: false }).catch(() => null);
      const m = st?.memory_stats;
      if (m?.usage) ctxLocal.memUsage = m.usage - (m.stats?.inactive_file ?? m.stats?.cache ?? 0);
    }
    if (check === 'latest-tag') {
      ctxLocal.imageVersion = image?.Config?.Labels?.['org.opencontainers.image.version'] || null;
      ctxLocal.imageDigest = image?.RepoDigests?.[0] || null;
    }
    return configFix(check, info, ctxLocal);
  }

  return { securityChecks, securityReview, securityFix, alertNewFindings };
}
