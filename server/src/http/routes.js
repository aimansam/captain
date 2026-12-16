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
    if (status >= 500) console.error(`${req.method} ${req.originalUrl} failed:`, e);
    res.status(status).json({ error: e.message || 'error' });
  });

const containerId = (req) => {
  if (!validName(req.params.id)) throw badRequest('bad container id');
  return req.params.id;
};

export function createRoutes(d) {
  const r = Router();

  r.get('/containers', wrap(async (_q, res) => res.json(await d.listContainers())));
  r.get('/templates', wrap(async (_q, res) => res.json({ templates: TEMPLATES })));
  r.get('/stats', wrap(async (_q, res) => res.json(await d.allStats())));
  r.get('/system', wrap(async (_q, res) => res.json(await d.system())));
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
  r.get('/security/catalog', wrap(async (_q, res) => res.json(await d.securityCatalog())));
  r.get('/system/backup', wrap(async (_q, res) => res.json(await d.securityBackup())));
  r.post('/system/restore', wrap(async (req, res) => res.json(await d.securityRestore(req.body))));
  r.get('/security/audit', wrap(async (_q, res) => res.json(await d.securityAudit())));
  r.get('/security/audit.csv', wrap(async (_q, res) => {
    res.type('text/csv').set('Content-Disposition', 'attachment; filename="captain-audit.csv"').send(await d.securityAuditCsv());
  }));
  r.get('/security/report', wrap(async (_q, res) => res.json(await d.securityReport())));
  r.get('/security/score', wrap(async (_q, res) => res.json(await d.securityScore())));
  r.get('/security/auto-update', wrap(async (_q, res) => res.json(await d.securityAutoUpdate())));
  r.post('/security/auto-update', wrap(async (req, res) => {
    const { project, auto, intervalHours } = req.body || {};
    res.json(await d.securityAutoUpdateConfigure({ project, auto, intervalHours }));
  }));
  r.post('/security/auto-update/approve', wrap(async (req, res) => {
    const id = String(req.body?.id || '');
    if (!id) throw badRequest('missing approval id');
    res.json(await d.securityAutoUpdateApprove(id));
  }));
  r.post('/security/auto-update/dismiss', wrap(async (req, res) => {
    const id = String(req.body?.id || '');
    if (!id) throw badRequest('missing approval id');
    res.json(await d.securityAutoUpdateDismiss(id));
  }));
  r.post('/security/update-all', wrap(async (_q, res) => res.status(202).json(await d.securityUpdateAll())));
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

  r.post('/projects/:name/:action', wrap(async (req, res) => {
    res.json(await d.projectAction(req.params.name, req.params.action));
  }));

  return r;
}
