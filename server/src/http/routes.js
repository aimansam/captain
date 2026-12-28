import { Router } from 'express';
import { TEMPLATES } from '../deploy/templates.js';

// Container IDs and names, and network and volume names, all use this alphabet. IDs are put into
// Docker API paths, so nothing else (slashes, dots-only, query characters) may get through.
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/;
export const validName = (v) => typeof v === 'string' && NAME_RE.test(v);
const IMAGE_ID_RE = /^sha256:[0-9a-f]{64}$/;

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((e) => {
    const status = e.status || e.statusCode || 500;
    if (status >= 500 && !e.output) console.error(`${req.method} ${req.originalUrl} failed:`, e);
    // `line` points the compose editor at a problem; `output` is a failed compose command's log.
    res.status(status).json({ error: e.message || 'error', ...(e.line ? { line: e.line } : {}), ...(e.output ? { output: e.output } : {}) });
  });

const containerId = (req) => {
  if (!validName(req.params.id)) throw badRequest('bad container id');
  return req.params.id;
};

export function createRoutes(d) {
  // Exact paths only: the role rules (roles.js) are written for them.
  const r = Router({ caseSensitive: true, strict: true });

  r.get('/containers', wrap(async (_q, res) => res.json(await d.listContainers())));
  r.get('/templates', wrap(async (_q, res) => res.json({ templates: TEMPLATES })));
  r.get('/stats', wrap(async (_q, res) => res.json(await d.allStats())));
  r.get('/system', wrap(async (_q, res) => res.json(await d.system())));
  r.get('/system/info', wrap(async (_q, res) => res.json(await d.systemInfo())));
  // Updating Captain itself.
  r.get('/system/update', wrap(async (_q, res) => res.json(await d.updateStatus())));
  r.post('/system/update/check', wrap(async (_q, res) => res.json(await d.updateCheck())));
  r.post('/system/update', wrap(async (_q, res) => res.status(202).json(await d.updateStart())));
  r.get('/system/update/edit', wrap(async (_q, res) => res.json(await d.updateEditPreview())));
  r.post('/system/update/edit', wrap(async (req, res) => {
    res.status(202).json(await d.updateEditApply({ file: req.body?.file, hash: req.body?.hash }));
  }));
  r.put('/system/update/settings', wrap(async (req, res) => {
    const b = req.body || {};
    res.json(await d.updateSettings({ ...('auto' in b ? { auto: b.auto } : {}), ...('hour' in b ? { hour: b.hour } : {}) }));
  }));
  r.get('/overview', wrap(async (_q, res) => res.json(await d.overview())));

  r.get('/security/checks', wrap(async (_q, res) => res.json(await d.securityChecks())));
  r.get('/security/status', wrap(async (_q, res) => res.json(await d.securityStatus())));
  r.get('/security/progress', wrap(async (_q, res) => res.json(await d.securityProgress())));
  r.get('/security/images', wrap(async (_q, res) => res.json(await d.securityImages())));
  r.get('/security/images/:id', wrap(async (req, res) => res.json(await d.securityImage(req.params.id))));
  r.post('/security/scan', wrap(async (req, res) => {
    res.status(202).json(await d.securityScan({ imageId: req.body?.imageId, all: req.body?.all === true }));
  }));
  r.get('/security/fix/:id/:check', wrap(async (req, res) => {
    if (!/^[a-z-]{1,40}$/.test(req.params.check)) throw badRequest('unknown check');
    res.json(await d.securityFix(containerId(req), req.params.check));
  }));
  r.post('/security/review', wrap(async (_q, res) => res.json(await d.securityReview())));
  r.post('/security/updates', wrap(async (req, res) => {
    res.status(202).json(await d.securityUpdates({ imageId: req.body?.imageId, all: req.body?.all === true }));
  }));
  r.post('/security/patch', wrap(async (req, res) => {
    res.status(202).json(await d.securityPatch({
      imageId: req.body?.imageId, all: req.body?.all === true, apply: req.body?.apply === true,
    }));
  }));
  r.post('/security/apply', wrap(async (req, res) => {
    res.status(202).json(await d.securityApplyPatch({
      imageId: req.body?.imageId, source: req.body?.source === 'app' ? 'app' : 'os',
    }));
  }));
  r.post('/security/revert', wrap(async (req, res) => {
    res.status(202).json(await d.securityRevert({ imageId: req.body?.imageId }));
  }));
  r.get('/security/actions', wrap(async (_q, res) => res.json(await d.securityActions())));
  r.get('/system/backup', wrap(async (_q, res) => res.json(await d.securityBackup())));
  r.post('/system/restore', wrap(async (req, res) => res.json(await d.securityRestore(req.body))));
  r.get('/security/audit', wrap(async (_q, res) => res.json(await d.securityAudit())));
  r.get('/security/audit.csv', wrap(async (_q, res) => {
    res.type('text/csv').set('Content-Disposition', 'attachment; filename="captain-audit.csv"').send(await d.securityAuditCsv());
  }));
  r.get('/security/report', wrap(async (_q, res) => res.json(await d.securityReport())));
  r.get('/security/score', wrap(async (_q, res) => res.json(await d.securityScore())));
  r.post('/security/compare', wrap(async (req, res) => {
    const tag = req.body?.tag;
    if (typeof tag !== 'string' || !/^[\w][\w.-]{0,127}$/.test(tag)) throw badRequest('bad tag');
    res.status(202).json(await d.securityCompare({ imageId: req.body?.imageId, tag }));
  }));

  r.post('/containers/:id/autostart', wrap(async (req, res) => {
    await d.setAutoStart(containerId(req), req.body?.enabled === true);
    res.json({ ok: true });
  }));

  r.get('/cleanup/preview', wrap(async (_q, res) => res.json(await d.cleanupPreview())));
  r.post('/cleanup', wrap(async (req, res) => {
    const body = req.body || {};
    for (const key of ['containers', 'networks', 'volumes']) {
      if (body[key] !== undefined && !(Array.isArray(body[key]) && body[key].every(validName))) {
        throw badRequest(`bad ${key} list`);
      }
    }
    if (body.unusedImages !== undefined
      && !(Array.isArray(body.unusedImages) && body.unusedImages.every((id) => typeof id === 'string' && IMAGE_ID_RE.test(id)))) {
      throw badRequest('bad unusedImages list');
    }
    res.json(await d.cleanupRun(body));
  }));

  r.post('/containers/:id/:action', wrap(async (req, res) => {
    await d.containerAction(containerId(req), req.params.action);
    res.json({ ok: true });
  }));

  r.get('/containers/:id/logs', wrap(async (req, res) => {
    const tail = Math.min(Math.max(parseInt(req.query.tail, 10) || 200, 1), 2000);
    res.type('text/plain').send(await d.logs(containerId(req), tail));
  }));

  r.post('/projects/:name/promote', wrap(async (req, res) => {
    if (!validName(req.params.name)) throw badRequest('bad project name');
    if (!validName(req.body?.to)) throw badRequest('bad target project name');
    res.status(202).json(await d.promoteProject(req.params.name, { to: req.body.to }));
  }));
  r.post('/projects/:name/rollback', wrap(async (req, res) => {
    if (!validName(req.params.name)) throw badRequest('bad project name');
    res.status(202).json(await d.rollbackProject(req.params.name));
  }));
  r.post('/projects/:name/rebuild', wrap(async (req, res) => {
    res.json(await d.startRebuild(req.params.name, { pull: req.body?.pull === true }));
  }));
  r.get('/jobs/:id', wrap(async (req, res) => res.json(await d.getJob(req.params.id))));

  // Compose editor. Optional proposal: ?container=<id>&check=<check>[&accept=1] (Show fix) or
  // ?from=<ref>&to=<ref> (a new image tag).
  const project = (req) => {
    if (!validName(req.params.name)) throw badRequest('bad project name');
    return req.params.name;
  };
  r.get('/projects/:name/compose', wrap(async (req, res) => {
    const q = req.query;
    const str = (v) => (typeof v === 'string' ? v : undefined);
    const fix = str(q.container) || str(q.check)
      ? { container: str(q.container), check: str(q.check), accept: q.accept === '1' } : null;
    const image = !fix && (str(q.from) || str(q.to)) ? { from: str(q.from), to: str(q.to) } : null;
    res.json(await d.composeFiles(project(req), { fix, image }));
  }));
  r.get('/projects/:name/compose/versions/:id', wrap(async (req, res) => {
    if (!/^[\w-]{1,64}$/.test(req.params.id)) throw badRequest('bad version id');
    res.json(await d.composeVersion(project(req), req.params.id));
  }));
  r.put('/projects/:name/compose', wrap(async (req, res) => {
    const b = req.body || {};
    res.json(await d.composeSave(project(req), {
      file: b.file, content: b.content, baseHash: b.baseHash, dryRun: b.dryRun === true, rebuild: b.rebuild === true,
    }));
  }));
  r.post('/projects/:name/compose/restore', wrap(async (req, res) => {
    if (typeof req.body?.id !== 'string') throw badRequest('id is required');
    res.json(await d.composeRestore(project(req), { id: req.body.id, rebuild: req.body?.rebuild === true }));
  }));

  // The Compose tab: every project, new projects in COMPOSE_ROOT, and deleting them.
  r.get('/compose', wrap(async (_req, res) => res.json(await d.composeProjects())));
  r.post('/compose/projects', wrap(async (req, res) => {
    const b = req.body || {};
    res.json(await d.composeCreate({
      name: b.name, content: b.content, env: b.env ?? '', dryRun: b.dryRun === true, deploy: b.deploy === true,
    }));
  }));
  r.get('/compose/projects/:name/delete', wrap(async (req, res) => res.json(await d.composeDeletePreview(project(req)))));
  r.post('/compose/projects/:name/delete', wrap(async (req, res) => {
    const b = req.body || {};
    res.json(await d.composeDelete(project(req), { confirm: b.confirm, volumes: b.volumes === true }));
  }));
  // Adopt into Compose: a project whose compose files are gone gets a new one from its containers.
  r.get('/compose/projects/:name/adopt', wrap(async (req, res) => res.json(await d.composeAdoptPreview(project(req)))));
  r.post('/compose/projects/:name/adopt', wrap(async (req, res) => {
    const b = req.body || {};
    res.json(await d.composeAdopt(project(req), { content: b.content, env: b.env ?? '', deploy: b.deploy !== false, dryRun: b.dryRun === true }));
  }));

  r.post('/projects/:name/:action', wrap(async (req, res) => {
    res.json(await d.projectAction(req.params.name, req.params.action));
  }));

  return r;
}
