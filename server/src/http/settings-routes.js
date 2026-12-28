import { Router } from 'express';
import { GROUPS, SETTINGS } from '../core/settings.js';

const LABELS = Object.fromEntries(SETTINGS.map((d) => [d.key, d.label]));

const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((e) => {
    const status = e.status || e.statusCode || 500;
    if (status >= 500) console.error(`${req.method} ${req.originalUrl} failed:`, e);
    res.status(status).json({ error: e.message || 'error' });
  });

const missing = () => Object.assign(new Error('not available here'), { status: 501 });

/**
 * The Settings page and the first setup: who can sign in, settings Captain applies while running, the sign-in
 * password, whether setup was done, and the settings of Captain's own container (port, address,
 * mounted folders), which the backend changes by recreating Captain. Admins only (see roles.js).
 */
export function createSettingsRoutes({ settings, users = null, auth, backend, readOnly = false, demo = false, tls = null }) {
  const r = Router({ caseSensitive: true, strict: true }); // as in routes.js

  // Shown after the first sign-in of a new install: not to API tokens or single sign-on users,
  // not when nothing can be saved, and not when Captain has been in use already.
  const showSetup = async (req) => {
    if (readOnly || req.captainRole || settings.onboarding.get().done) return false;
    return Boolean(await backend.freshInstall?.());
  };

  const view = async (req) => ({
    groups: GROUPS.map(([key, label]) => ({ key, label })),
    items: settings.list(),
    host: settings.hostList(),
    password: settings.password.info(),
    onboarding: { ...settings.onboarding.get(), show: await showSetup(req) },
    // A container settings change waiting to be confirmed at its new address.
    container: (await backend.captainConfigPending?.()) || null,
    https: req.secure,
    // Captain's own HTTPS: whether it's on, and the certificate in use.
    tls: tls ? tls.info() : { on: false },
    readOnly,
    demo,
  });

  r.get('/settings', wrap(async (req, res) => res.json(await view(req))));

  r.put('/settings', wrap(async (req, res) => {
    const changes = req.body?.changes;
    // Over plain HTTP a secure-only cookie is never sent back: signing in would stop working.
    if (changes && changes.SECURE_COOKIE != null && String(changes.SECURE_COOKIE) === 'true' && !req.secure) {
      throw Object.assign(new Error('Open Captain over HTTPS to turn this on: over plain HTTP you couldn’t sign in again.'), { status: 400 });
    }
    const changed = settings.update(changes);
    if (changed.length) await backend.recordSettings?.(changed, LABELS);
    res.json({ changed, ...(await view(req)) });
  }));

  r.post('/settings/password', (req, res) => {
    if (demo) return res.status(403).json({ error: 'The demo’s password stays demo.' });
    return auth.changePassword(req, res);
  });

  r.put('/settings/onboarding', wrap(async (req, res) => {
    if (typeof req.body?.done !== 'boolean') throw Object.assign(new Error('done must be true or false'), { status: 400 });
    settings.onboarding.set(req.body.done);
    res.json(await view(req));
  }));

  // The people who sign in with a name of their own (core/users.js).
  const own = (req) => {
    // The main password can undo anything here, but a slip shouldn't need it.
    if (req.captainUserId === req.params.id) throw Object.assign(new Error('This is your own account: ask another admin, or sign in with the main password.'), { status: 409 });
  };
  const listUsers = (req) => ({ users: users.list(), you: req.captainUserId || null });
  r.get('/settings/users', wrap(async (req, res) => res.json(listUsers(req))));
  r.post('/settings/users', wrap(async (req, res) => {
    const b = req.body || {};
    const u = users.add({ name: b.name, role: b.role, password: b.password });
    await backend.recordUser?.(u.name, `added as ${u.role}`);
    res.status(201).json(listUsers(req));
  }));
  r.put('/settings/users/:id', wrap(async (req, res) => {
    own(req);
    const b = req.body || {};
    const before = users.list().find((u) => u.id === req.params.id);
    const u = users.update(req.params.id, { role: b.role, off: b.off, password: b.password });
    const did = [
      u.role !== before.role && `role changed from ${before.role} to ${u.role}`,
      u.off !== before.off && (u.off ? 'turned off' : 'turned on'),
      b.password !== undefined && 'new password set',
    ].filter(Boolean);
    if (did.length) await backend.recordUser?.(u.name, did.join(', '));
    res.json(listUsers(req));
  }));
  r.delete('/settings/users/:id', wrap(async (req, res) => {
    own(req);
    const u = users.remove(req.params.id);
    await backend.recordUser?.(u.name, 'removed');
    res.json(listUsers(req));
  }));

  r.get('/settings/container', wrap(async (_req, res) => {
    if (!backend.captainConfig) throw missing();
    res.json(await backend.captainConfig());
  }));
  r.post('/settings/container/preview', wrap(async (req, res) => {
    if (!backend.captainConfigPreview) throw missing();
    res.json(await backend.captainConfigPreview(req.body || {}));
  }));
  r.post('/settings/container', wrap(async (req, res) => {
    if (!backend.captainConfigApply) throw missing();
    res.status(202).json(await backend.captainConfigApply(req.body || {}));
  }));
  r.post('/settings/container/confirm', wrap(async (_req, res) => {
    if (!backend.captainConfigConfirm) throw missing();
    res.json(await backend.captainConfigConfirm());
  }));
  r.post('/settings/container/undo', wrap(async (_req, res) => {
    if (!backend.captainConfigUndo) throw missing();
    res.status(202).json(await backend.captainConfigUndo());
  }));

  return r;
}
