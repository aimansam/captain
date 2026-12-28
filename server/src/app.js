import path from 'node:path';
import express from 'express';
import { createAuth, parseTrustProxy } from './http/auth.js';
import { anyToken, bearer, createGuessLimit, refusal, roleOf, sameToken } from './http/roles.js';
import { createRoutes } from './http/routes.js';
import { createSettingsRoutes } from './http/settings-routes.js';
import { createSettings } from './core/settings.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Every browser page served from the same host (any port) is "same-site", so the SameSite cookie
// alone doesn't stop another app on this machine from posting to Captain. Writes must come from
// Captain's own origin.
export function sameOrigin(req) {
  const site = req.get('sec-fetch-site');
  if (site) return site === 'same-origin' || site === 'none';
  const origin = req.get('origin');
  if (!origin) return true; // not a browser (curl, scripts): nothing to forge
  let host;
  try { host = new URL(origin).host; } catch { return false; }
  const forwarded = req.app.get('trust proxy fn')(req.socket.remoteAddress, 0) && req.get('x-forwarded-host');
  const expected = (forwarded || req.get('host') || '').split(',')[0].trim();
  return host === expected;
}

const securityHeaders = (_req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
};

// Log writes and errors, but not the frontend's 3-second read polls.
function requestLogger(req, res, next) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    if (req.method === 'GET' && res.statusCode < 400) return;
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    console.log(`${new Date().toISOString()} ${req.method} ${req.originalUrl} ${res.statusCode} ${ms.toFixed(1)}ms`);
  });
  next();
}

export function createApp({
  password, secret, backend, demo = false, readOnly = false, webDir, secureCookie = false, trustProxy = false,
  dataDir = null, settings = createSettings({ dataDir: null }), firstRun = null,
  tls = { info: () => ({ on: false }), caPem: () => null },
}) {
  const auth = createAuth({ password, secret, secureCookie, dataDir, store: settings.password, firstRun });
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);
  // A setting saved on the Settings page is already in process.env: apply what was read from it.
  settings.onChange((keys) => {
    if (keys.includes('TRUST_PROXY')) app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));
    backend.settingsChanged?.(keys);
  });
  app.use(securityHeaders);
  app.use(requestLogger);
  const jsonSmall = express.json({ limit: '10kb' });
  const jsonRestore = express.json({ limit: '5mb' });
  // A compose file (up to 256 KB, plus a .env as big for a new project) grows when JSON-escaped.
  const jsonCompose = express.json({ limit: '2mb' });
  const COMPOSE_PATH = /^\/api\/(?:projects\/[^/]+\/compose|compose\/projects)$/;
  app.use('/api/system/restore', jsonRestore);
  app.use((req, res, next) => {
    if (req.path === '/api/system/restore') return next();
    return (COMPOSE_PATH.test(req.path) ? jsonCompose : jsonSmall)(req, res, next);
  });

  app.use('/api', (req, res, next) =>
    SAFE_METHODS.has(req.method) || sameOrigin(req) ? next() : res.status(403).json({ error: 'cross-origin request refused' }));

  app.get('/healthz', async (_req, res) => {
    const health = await (backend.health ? backend.health() : Promise.resolve({ ok: true }))
      .catch(() => ({ ok: false }));
    res.status(health.ok ? 200 : 503).json(health);
  });
  const ssoHeader = String(process.env.CAPTAIN_SSO_HEADER || '');
  // The proxy setting can change on the Settings page; the header and the trust stay host settings.
  const ssoTrusted = () => Boolean(app.get('trust proxy')) && process.env.CAPTAIN_SSO_TRUST_PROXY === 'true';
  const ssoRole = ['admin', 'operator', 'viewer'].includes(process.env.CAPTAIN_SSO_ROLE)
    ? process.env.CAPTAIN_SSO_ROLE : 'viewer';
  const ssoUser = (req) => {
    if (!ssoHeader || !ssoTrusted()) return null;
    const value = String(req.get(ssoHeader) || '').trim();
    return value && value.length <= 200 ? value : null;
  };
  // Wrong API and webhook tokens are counted per address, like wrong passwords.
  const guesses = createGuessLimit();
  const tooMany = (req, res) => {
    const wait = guesses.blockedFor(req.ip);
    if (wait) res.set('Retry-After', String(wait)).status(429).json({ error: 'too many wrong tokens, try again later' });
    return Boolean(wait);
  };
  /** The role of a request's API token, or null; a wrong token is counted. */
  const tokenRole = (req) => {
    const given = bearer(req);
    if (!given || !anyToken()) return null;
    const role = roleOf(given);
    if (!role) guesses.wrong(req.ip, given);
    return role;
  };

  // Captain's own certificate authority, for a device to trust. It's public, so it can be
  // downloaded before signing in (the browser warns before the sign-in page anyway).
  app.get('/api/https/ca.crt', (_req, res) => {
    const pem = tls.caPem();
    if (!pem) return res.status(404).json({ error: 'Captain has no certificate of its own to download.' });
    res.set('Content-Type', 'application/x-x509-ca-cert');
    res.set('Content-Disposition', 'attachment; filename="captain-ca.crt"');
    return res.send(pem);
  });

  app.post('/api/login', auth.login);
  app.post('/api/setup', auth.setup);
  app.post('/api/logout', auth.logout);
  app.get('/api/me', (req, res) => {
    if (bearer(req) && tooMany(req, res)) return;
    const role = tokenRole(req);
    const user = ssoUser(req);
    res.json({
      authed: Boolean(role || user) || auth.isAuthed(req),
      role: role || (user ? ssoRole : (auth.isAuthed(req) ? 'admin' : null)),
      user: user || null, demo, readOnly,
      // No password yet: the page asks for the setup code instead.
      setup: !auth.claimed(),
    });
  });

  // Optional CI webhook: authenticated by CAPTAIN_WEBHOOK_TOKEN instead of a session cookie.
  app.post('/api/webhooks/ci', async (req, res) => {
    const expected = String(process.env.CAPTAIN_WEBHOOK_TOKEN || '');
    if (!expected) return res.status(404).json({ error: 'webhook not configured' });
    if (tooMany(req, res)) return undefined;
    const given = String(req.get('x-captain-token') || '');
    if (!sameToken(expected, given)) {
      if (given) guesses.wrong(req.ip, given);
      return res.status(403).json({ error: 'bad webhook token' });
    }
    if (readOnly) return res.status(403).json({ error: 'read-only mode' });
    try {
      if (!backend.securityWebhook) return res.status(501).json({ error: 'webhook unsupported' });
      const out = await backend.securityWebhook({ action: req.body?.action, project: req.body?.project });
      return res.json(out);
    } catch (e) {
      return res.status(e.status || 500).json({ error: e.message || 'webhook failed' });
    }
  });

  // Scans, update checks and the review mark only read images and registries or change Captain's
  // own notes, never Docker, so they stay available in read-only mode.
  const READ_ONLY_OK = new Set(['/security/scan', '/security/updates', '/security/compare', '/security/review', '/system/update/check']);
  const blockWrites = (req, res, next) =>
    readOnly && req.method !== 'GET' && !READ_ONLY_OK.has(req.path)
      ? res.status(403).json({ error: 'read-only mode' })
      : next();

  // API tokens and single sign-on users have a role (http/roles.js); the password session is admin.
  const tokenAuth = (req, res, next) => {
    let role;
    let who;
    if (/^Bearer\s+/i.test(req.get('authorization') || '')) {
      if (tooMany(req, res)) return undefined;
      role = tokenRole(req);
      if (!role) return res.status(401).json({ error: 'unauthorized' });
      who = { readOnly: 'viewer token is read-only', admin: 'admin token required' };
    } else {
      const user = ssoUser(req);
      if (!user) return auth.requireAuth(req, res, next);
      role = ssoRole;
      req.captainUser = user;
      who = { readOnly: 'SSO viewer is read-only', admin: 'SSO admin role required' };
    }
    const why = refusal(role, req.method, req.path);
    if (why) return res.status(403).json({ error: why === 'admin' ? who.admin : who.readOnly });
    req.captainRole = role;
    return next();
  };

  app.use('/api', tokenAuth, blockWrites, createSettingsRoutes({ settings, auth, backend, readOnly, demo, tls }), createRoutes(backend));
  // An unknown API path is an error, not the web page.
  app.use('/api', (_req, res) => res.status(404).json({ error: 'not found' }));

  if (webDir) {
    app.use(express.static(webDir));
    app.get('/*splat', (_req, res) => res.sendFile(path.join(webDir, 'index.html')));
  }
  return app;
}
