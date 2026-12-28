import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MAIN, normalName } from '../core/users.js';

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
 * core/first-run.js). `users` (core/users.js) are the people with a name, a password and a role of
 * their own; the main password stays an admin's. `secureCookie` may be a function, read on each use.
 */
export function createAuth({ password = '', secret, secureCookie, dataDir = null, store = null, firstRun = null, users = null }) {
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

  // The main password's token is `expiry.signature`, an account's `expiry.id.signature`. An
  // account's key comes from its own password, so a new one ends its sessions and nobody else's.
  const userKey = (u) => sign(secret, `user-session:${u.id}:${u.stamp}`);
  const makeToken = (user = null) => {
    const exp = String(Date.now() + TTL_MS);
    if (!user) return `${exp}.${sign(key(), exp)}`;
    return `${exp}.${user.id}.${sign(userKey(user), `${exp}.${user.id}`)}`;
  };

  /**
   * Who a session cookie belongs to: { main: true, role: 'admin', name } for the main password,
   * { id, role, name } for an account, or null. The account is looked up each time, so a changed
   * role, an account turned off and a removed one count from the next request on.
   */
  const session = (req) => {
    const parts = String(parseCookies(req.headers.cookie)[COOKIE] || '').split('.');
    if (!claimed() || !(Number(parts[0]) > Date.now())) return null;
    if (parts.length === 2) {
      return safeEqual(parts[1], sign(key(), parts[0])) ? { main: true, role: 'admin', name: MAIN } : null;
    }
    const user = parts.length === 3 ? users?.active(parts[1]) : null;
    if (!user || !safeEqual(parts[2], sign(userKey(user), `${parts[0]}.${parts[1]}`))) return null;
    return { id: user.id, role: user.role, name: user.name };
  };

  const setCookie = (res, value, maxAge) => {
    const flags = ['HttpOnly', 'SameSite=Strict', 'Path=/', `Max-Age=${maxAge}`];
    if (secure()) flags.push('Secure');
    res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(value)}; ${flags.join('; ')}`);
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
    // Without a name (or with the main one's), it's the main password.
    const name = normalName(req.body?.name);
    const user = name && name !== MAIN ? users?.verify(name, supplied) : null;
    if (!(name && name !== MAIN ? user : passwordOk(supplied))) {
      attempts.set(ip, rec ? { first: rec.first, count: rec.count + 1 } : { first: now, count: 1 });
      if (attemptsFile) persistAttempts(attemptsFile);
      return res.status(401).json({ error: name || users?.any() ? 'wrong name or password' : 'wrong password' });
    }
    attempts.delete(ip);
    if (attemptsFile) persistAttempts(attemptsFile);
    if (user) users.signedIn(user.id);
    setCookie(res, makeToken(user && users.active(user.id)), TTL_MS / 1000);
    res.json({ ok: true });
  };

  const logout = (_req, res) => {
    setCookie(res, '', 0);
    res.json({ ok: true });
  };

  // A new password, with the current one given again: the main one's (from the Settings page), or
  // with `own` the signed-in account's. Its other sessions end (their cookies were signed with the
  // old password); this one gets a new cookie.
  const changePassword = (req, res, { own = false } = {}) => {
    const who = session(req);
    const user = own && who && !who.main ? who : null;
    if (!user && !store) return res.status(501).json({ error: 'the password can’t be changed here' });
    const ip = req.ip;
    const now = Date.now();
    prune(now);
    const rec = attempts.get(ip);
    if (rec && rec.count >= MAX_ATTEMPTS) return res.status(429).json({ error: 'too many attempts, try again later' });
    const current = String(req.body?.current ?? '');
    if (!(user ? users.verify(user.name, current) : passwordOk(current))) {
      attempts.set(ip, rec ? { first: rec.first, count: rec.count + 1 } : { first: now, count: 1 });
      if (attemptsFile) persistAttempts(attemptsFile);
      return res.status(403).json({ error: 'the current password is wrong' });
    }
    const next = String(req.body?.next ?? '');
    try {
      if (user) users.update(user.id, { password: next });
      else store.set(next);
    } catch (e) {
      return res.status(e.status || 500).json({ error: e.message });
    }
    if (user) {
      setCookie(res, makeToken(users.active(user.id)), TTL_MS / 1000);
      return res.json({ ok: true });
    }
    // An account's or a token's own sign-in isn't replaced by the main one.
    if (who?.main) setCookie(res, makeToken(), TTL_MS / 1000);
    return res.json({ ok: true, ...store.info() });
  };

  // The first sign-in: the setup code from Captain's log and a new password. Works once, while no
  // password exists.
  const setup = (req, res) => {
    if (claimed()) return res.status(409).json({ error: 'Captain is already set up: sign in with its password.' });
    if (!store || !firstRun) return res.status(501).json({ error: 'setup isn’t available here' });
    // No lockout per address: each code takes a few wrong tries in all, then a new one replaces it.
    const tried = firstRun.tryCode(req.body?.code);
    if (!tried.ok) {
      const error = tried.renewed
        ? 'Too many wrong setup codes, so Captain made a new one. Get it from Captain’s log: docker logs captain'
        : `That setup code is wrong (${tried.left} ${tried.left === 1 ? 'try' : 'tries'} left before Captain makes a new one). It’s in Captain’s log: docker logs captain`;
      return res.status(403).json({ error, left: tried.left, renewed: tried.renewed });
    }
    try {
      store.set(String(req.body?.password ?? ''));
    } catch (e) {
      return res.status(e.status || 500).json({ error: e.message });
    }
    firstRun.clearCode();
    setCookie(res, makeToken(), TTL_MS / 1000);
    return res.json({ ok: true });
  };

  return { session, login, logout, changePassword, setup, claimed };
}

/** TRUST_PROXY env value -> Express "trust proxy" setting. */
export function parseTrustProxy(v = '') {
  const s = String(v).trim();
  if (!s || s === 'false') return false;
  if (s === 'true') return true;
  if (/^\d+$/.test(s)) return Number(s);
  return s; // loopback, a subnet list, etc.
}
