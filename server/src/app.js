import path from 'node:path';
import express from 'express';
import { createAuth } from './auth.js';
import { createRoutes } from './routes.js';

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

export function createApp({
  password, secret, backend, demo = false, readOnly = false, webDir, secureCookie = false, trustProxy = false,
}) {
  const auth = createAuth({ password, secret, secureCookie });
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);
  app.use(securityHeaders);
  app.use(express.json({ limit: '10kb' }));

  app.use('/api', (req, res, next) =>
    SAFE_METHODS.has(req.method) || sameOrigin(req) ? next() : res.status(403).json({ error: 'cross-origin request refused' }));

  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.post('/api/login', auth.login);
  app.post('/api/logout', auth.logout);
  app.get('/api/me', (req, res) => res.json({ authed: auth.isAuthed(req), demo, readOnly }));

  // Scans, update checks and the review mark only read images and registries or change Captain's
  // own notes, never Docker, so they stay available in read-only mode.
  const READ_ONLY_OK = new Set(['/security/scan', '/security/updates', '/security/compare', '/security/review']);
  const blockWrites = (req, res, next) =>
    readOnly && req.method !== 'GET' && !READ_ONLY_OK.has(req.path)
      ? res.status(403).json({ error: 'read-only mode' })
      : next();

  app.use('/api', auth.requireAuth, blockWrites, createRoutes(backend));
  // An unknown API path is an error, not the web page.
  app.use('/api', (_req, res) => res.status(404).json({ error: 'not found' }));

  if (webDir) {
    app.use(express.static(webDir));
    app.get('*', (_req, res) => res.sendFile(path.join(webDir, 'index.html')));
  }
  return app;
}
