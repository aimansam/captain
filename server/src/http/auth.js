import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const COOKIE = 'captain_session';
const TTL_MS = 12 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED = 10_000;

const attempts = new Map();

const sign = (secret, value) =>
  crypto.createHmac('sha256', secret).update(value).digest('hex');

const safeEqual = (a, b) => {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};

const decode = (v) => {
  try { return decodeURIComponent(v); } catch { return null; }
};

// Other apps on the same host share this cookie header; a value Captain can't decode is skipped.
export const parseCookies = (header = '') =>
  Object.fromEntries(
    header.split(';').map((p) => p.trim().split('=')).filter(([k]) => k)
      .map(([k, ...v]) => [k, decode(v.join('='))])
      .filter(([, v]) => v !== null),
  );

function prune(now) {
  for (const [ip, rec] of attempts) if (now - rec.first >= WINDOW_MS) attempts.delete(ip);
  // Still too many (a flood of distinct addresses): drop the oldest.
  while (attempts.size > MAX_TRACKED) attempts.delete(attempts.keys().next().value);
}

// Login attempts survive a restart, so a crash loop can't clear the lockout. Without a data
// directory (dev, tests) they stay in memory only.
function loadAttempts(file) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const now = Date.now();
    for (const [ip, rec] of Object.entries(saved)) {
      if (!rec || !Number.isFinite(rec.first) || !Number.isFinite(rec.count)) continue;
      if (now - rec.first >= WINDOW_MS) continue;
      attempts.set(ip, { first: rec.first, count: rec.count });
    }
  } catch { /* first start or unreadable */ }
}

function persistAttempts(file) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const now = Date.now();
    const live = {};
    for (const [ip, rec] of attempts) if (now - rec.first < WINDOW_MS) live[ip] = rec;
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(live));
    fs.renameSync(`${file}.tmp`, file);
  } catch { /* read-only volume: the lockout lasts until restart */ }
}

/**
 * Sign-in with the admin password: ADMIN_PASSWORD, or the one set on the Settings page (`store`,
 * see core/settings.js), which takes its place. With neither, Captain isn't set up yet: nobody can
 * sign in, and `setup` picks the password with the setup code from Captain's log (`firstRun`, see
 * core/first-run.js). `secureCookie` may be a function, read on each use.
 */
export function createAuth({ password = '', secret, secureCookie, dataDir = null, store = null, firstRun = null }) {
  const attemptsFile = dataDir ? path.join(dataDir, 'login-attempts.json') : null;
  if (attemptsFile) loadAttempts(attemptsFile);
  const secure = () => Boolean(typeof secureCookie === 'function' ? secureCookie() : secureCookie);

  /** Whether a password exists: until then only the setup code gets in. */
  const claimed = () => Boolean(password) || Boolean(store?.isSet());

  // Tokens are signed with a key derived from the password too, so changing the password ends every session.
  const key = () => sign(secret, `session:${store?.stamp() || password}`);
  const passwordOk = (supplied) => {
    if (store?.isSet()) return store.verify(supplied);
    return Boolean(password) && safeEqual(sign(secret, supplied), sign(secret, password));
  };

  const makeToken = () => {
    const exp = String(Date.now() + TTL_MS);
    return `${exp}.${sign(key(), exp)}`;
  };

  const validToken = (token) => {
    if (!token || !claimed()) return false;
    const [exp, sig] = token.split('.');
    if (!exp || !sig || !safeEqual(sig, sign(key(), exp))) return false;
    return Number(exp) > Date.now();
  };

  const isAuthed = (req) => validToken(parseCookies(req.headers.cookie)[COOKIE]);

  const requireAuth = (req, res, next) =>
    isAuthed(req) ? next() : res.status(401).json({ error: 'unauthorized' });

  const setCookie = (res, value, maxAge) => {
    const flags = ['HttpOnly', 'SameSite=Strict', 'Path=/', `Max-Age=${maxAge}`];
    if (secure()) flags.push('Secure');
    res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(value)}; ${flags.join('; ')}`);
  };

  // Counts a failed try for this address; true when it already has too many.
  const limited = (req) => {
    prune(Date.now());
    const rec = attempts.get(req.ip);
    return Boolean(rec && rec.count >= MAX_ATTEMPTS);
  };
  const failed = (req) => {
    const rec = attempts.get(req.ip);
    attempts.set(req.ip, rec ? { first: rec.first, count: rec.count + 1 } : { first: Date.now(), count: 1 });
    if (attemptsFile) persistAttempts(attemptsFile);
  };

  const login = (req, res) => {
    if (!claimed()) return res.status(409).json({ error: 'Captain isn’t set up yet: enter the setup code from its log.', setup: true });
    const ip = req.ip;
    const now = Date.now();
    prune(now);
    const rec = attempts.get(ip);
    if (rec && rec.count >= MAX_ATTEMPTS) {
      return res.status(429).json({ error: 'too many attempts, try again later' });
    }
    const supplied = String(req.body?.password ?? '');
    if (!passwordOk(supplied)) {
      attempts.set(ip, rec ? { first: rec.first, count: rec.count + 1 } : { first: now, count: 1 });
      if (attemptsFile) persistAttempts(attemptsFile);
      return res.status(401).json({ error: 'wrong password' });
    }
    attempts.delete(ip);
    if (attemptsFile) persistAttempts(attemptsFile);
    setCookie(res, makeToken(), TTL_MS / 1000);
    res.json({ ok: true });
  };

  const logout = (_req, res) => {
    setCookie(res, '', 0);
    res.json({ ok: true });
  };

  // A new password from the Settings page: the current one must be given again. Other sessions end
  // (their cookies were signed with the old password); this one gets a new cookie.
  const changePassword = (req, res) => {
    if (!store) return res.status(501).json({ error: 'the password can’t be changed here' });
    const ip = req.ip;
    const now = Date.now();
    prune(now);
    const rec = attempts.get(ip);
    if (rec && rec.count >= MAX_ATTEMPTS) return res.status(429).json({ error: 'too many attempts, try again later' });
    if (!passwordOk(String(req.body?.current ?? ''))) {
      attempts.set(ip, rec ? { first: rec.first, count: rec.count + 1 } : { first: now, count: 1 });
      if (attemptsFile) persistAttempts(attemptsFile);
      return res.status(403).json({ error: 'the current password is wrong' });
    }
    try {
      store.set(String(req.body?.next ?? ''));
    } catch (e) {
      return res.status(e.status || 500).json({ error: e.message });
    }
    setCookie(res, makeToken(), TTL_MS / 1000);
    return res.json({ ok: true, ...store.info() });
  };

  // The first sign-in: the setup code from Captain's log and a new password. Rate limited like
  // sign-in; works once, while no password exists.
  const setup = (req, res) => {
    if (claimed()) return res.status(409).json({ error: 'Captain is already set up: sign in with its password.' });
    if (!store || !firstRun) return res.status(501).json({ error: 'setup isn’t available here' });
    if (limited(req)) return res.status(429).json({ error: 'too many attempts, try again later' });
    if (!firstRun.checkCode(req.body?.code)) {
      failed(req);
      return res.status(403).json({ error: 'That setup code is wrong. It’s in Captain’s log: docker logs captain' });
    }
    try {
      store.set(String(req.body?.password ?? ''));
    } catch (e) {
      return res.status(e.status || 500).json({ error: e.message });
    }
    firstRun.clearCode();
    attempts.delete(req.ip);
    if (attemptsFile) persistAttempts(attemptsFile);
    setCookie(res, makeToken(), TTL_MS / 1000);
    return res.json({ ok: true });
  };

  return { requireAuth, isAuthed, login, logout, changePassword, setup, claimed };
}

/** TRUST_PROXY env value -> Express "trust proxy" setting. */
export function parseTrustProxy(v = '') {
  const s = String(v).trim();
  if (!s || s === 'false') return false;
  if (s === 'true') return true;
  if (/^\d+$/.test(s)) return Number(s);
  return s; // loopback, a subnet list, etc.
}
