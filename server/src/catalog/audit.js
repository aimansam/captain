import { deployPolicy } from '../core/policy.js';
import { buildDeployChanges } from '../deploy/deploy.js';

// Audit/report/backup/restore and the CI webhook entry point.
export function createAudit(ctx) {
  const { httpError } = ctx;

  const csvCell = (v) => {
    const text = v == null ? '' : String(v);
    // A spreadsheet runs a cell that starts like a formula; the apostrophe makes it plain text.
    const s = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  function securityBackup() {
    return ctx.backupStore.exportState();
  }

  function securityRestore(backup) {
    if (process.env.READ_ONLY === 'true') throw httpError(403, 'Captain is read-only');
    return ctx.backupStore.restoreState(backup);
  }

  function securityAudit() {
    const items = ctx.actionLog.list({ limit: ctx.actionLog.max }).map((a) => {
      let jobAvailable = false;
      if (a.jobId) {
        try { ctx.jobs.jobStatus(a.jobId); jobAvailable = true; } catch { jobAvailable = false; }
      }
      return { ...a, jobAvailable };
    });
    return {
      generatedAt: Date.now(),
      retention: { max: ctx.actionLog.max, maxAgeDays: ctx.actionLog.maxAgeDays },
      actions: items,
    };
  }

  function securityAuditCsv() {
    const rows = [['time', 'kind', 'target', 'project', 'status', 'jobId', 'endedAt', 'detail', 'error', 'by']];
    for (const a of ctx.actionLog.list({ limit: ctx.actionLog.max })) {
      rows.push([
        new Date(a.at || 0).toISOString(), a.kind, a.target, a.project, a.status, a.jobId,
        a.endedAt ? new Date(a.endedAt).toISOString() : '', a.detail, a.error, a.by,
      ]);
    }
    return `${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
  }

  function securityReport() {
    const actions = ctx.actionLog.list({ limit: ctx.actionLog.max });
    const byKind = {};
    const byStatus = {};
    for (const a of actions) {
      byKind[a.kind] = (byKind[a.kind] || 0) + 1;
      byStatus[a.status] = (byStatus[a.status] || 0) + 1;
    }
    return {
      generatedAt: Date.now(),
      policies: {
        ...deployPolicy(),
        rolloutOneByOne: process.env.ROLLOUT_ONE_BY_ONE === 'true',
        minFreeDiskMb: Number(process.env.MIN_FREE_DISK_MB ?? 2048),
        patchMaxAgeDays: ctx.PATCH_MAX_AGE_DAYS,
      },
      deploys: ctx.deployStore.list().map((d) => ({
        project: d.project, status: d.status, at: d.at, healthyAt: d.healthyAt || null,
        previous: (d.previous || []).map((x) => ({ ref: x.ref, digest: x.digest || null })),
        current: (d.current || []).map((x) => ({ ref: x.ref, digest: x.digest || null })),
      })),
      actions: { total: actions.length, byKind, byStatus },
    };
  }

  function securityActions() {
    const items = ctx.actionLog.list({ limit: 50 }).map((a) => {
      let jobAvailable = false;
      if (a.jobId) {
        try { ctx.jobs.jobStatus(a.jobId); jobAvailable = true; } catch { jobAvailable = false; }
      }
      return { ...a, jobAvailable };
    });
    const scanOf = (id) => {
      try { return ctx.scanner.summary(id); } catch { return { status: 'never' }; }
    };
    const deploys = ctx.deployStore.list().map((d) => {
      try {
        return { ...d, changes: buildDeployChanges(d.previous || [], d.current || [], scanOf) };
      } catch {
        return { ...d, changes: [] };
      }
    });
    return { items, deploys, retention: { max: ctx.actionLog.max, maxAgeDays: ctx.actionLog.maxAgeDays } };
  }

  async function securityWebhook({ action = 'check', project = null } = {}) {
    if (process.env.READ_ONLY === 'true') throw httpError(403, 'Captain is read-only');
    if (action === 'check') {
      const r = await ctx.securityImage.securityUpdates({ all: true });
      return { ok: true, action, queued: r.queued };
    }
    if (action === 'update') {
      if (!project) throw httpError(400, 'webhook action update needs a project; updates are applied through CI');
      const job = await ctx.deploy.startRebuild(project, { pull: true });
      return { ok: true, action, project, jobId: job.jobId };
    }
    throw httpError(400, 'unknown webhook action (use check or update)');
  }

  return { securityBackup, securityRestore, securityAudit, securityAuditCsv, securityReport, securityActions, securityWebhook };
}
