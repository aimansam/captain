import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createStateDoc } from '../core/db.js';
import { passwordMatches } from '../core/settings.js';
import { normalName } from '../core/users.js';

const COOKIE = 'captain_session';
const TTL_MS = 12 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED = 10_000;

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

function prune(attempts, now) {
  for (const [ip, rec] of attempts) if (now - rec.first >= WINDOW_MS) attempts.delete(ip);
  // Still too many (a flood of distinct addresses): drop the oldest.
  while (attempts.size > MAX_TRACKED) attempts.delete(attempts.keys().next().value);
}

// Login attempts survive a restart, so a crash loop can't clear the lockout. Without a data
// directory (dev, tests) they stay in memory only.
function loadAttempts(file) {
  const attempts = new Map();
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const now = Date.now();
    for (const [ip, rec] of Object.entries(saved)) {
      if (!rec || !Number.isFinite(rec.first) || !Number.isFinite(rec.count)) continue;
      if (now - rec.first >= WINDOW_MS) continue;
      attempts.set(ip, { first: rec.first, count: rec.count, names: Array.isArray(rec.names) ? rec.names.filter((n) => typeof n === 'string') : [] });
    }
  } catch { /* first start or unreadable */ }
  return attempts;
}

function persistAttempts(file, attempts) {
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
 * Signing in with a username and password (`users`, core/users.js). With no admin yet, Captain isn't
 * set up: nobody can sign in, and `setup` makes the first one. What proves it's the owner is the setup
 * code from Captain's log (`firstRun`, core/first-run.js) or, for an install from before accounts, the
 * password it had (`oldPassword`: { salt, hash }). `secureCookie` may be a function, read on each use.
 */
export function createAuth({ secret, secureCookie, dataDir = null, firstRun = null, oldPassword = null, users }) {
  const attemptsFile = dataDir ? path.join(dataDir, 'login-attempts.json') : null;
  // address -> { first, count, names }: names are the usernames tried (hashed), one per wrong password.
  const attempts = attemptsFile ? loadAttempts(attemptsFile) : new Map();
  const secure = () => Boolean(typeof secureCookie === 'function' ? secureCookie() : secureCookie);

  /** Whether Captain has an admin: until then only `setup` gets in. */
  const claimed = () => users.hasAdmin();
  /** What the first setup asks for: 'password' (the old one), 'code', or null once there is an admin. */
  const setupWith = () => (claimed() ? null : oldPassword ? 'password' : 'code');

  // A token is `expiry.id.signature`. The key comes from the account's password, so a new password
  // ends that person's sessions and nobody else's.
  const userKey = (u) => sign(secret, `user-session:${u.id}:${u.stamp}`);
  const makeToken = (id) => {
    const exp = String(Date.now() + TTL_MS);
    return `${exp}.${id}.${sign(userKey(users.active(id)), `${exp}.${id}`)}`;
  };

  const tokenParts = (req) => String(parseCookies(req.headers.cookie)[COOKIE] || '').split('.');

  // Sessions ended by signing out, until they would have run out: a copy of the cookie is no use then.
  const endedDoc = createStateDoc(dataDir, 'signed-out', { migrate: false });
  const signedOut = new Map(Object.entries(endedDoc.read() || {}));
  const endedKey = (signature) => crypto.createHash('sha256').update(signature).digest('hex');
  const endSession = (req) => {
    if (!session(req)) return;
    const [exp, , signature] = tokenParts(req);
    for (const [key, until] of signedOut) if (!(until > Date.now())) signedOut.delete(key);
    signedOut.set(endedKey(signature), Number(exp));
    while (signedOut.size > MAX_TRACKED) signedOut.delete(signedOut.keys().next().value);
    endedDoc.write(Object.fromEntries(signedOut));
  };

  /**
   * Who a session cookie belongs to: { id, role, name }, or null. The account is looked up each
   * time, so a changed role, an account turned off and a removed one count from the next request on.
   */
  const session = (req) => {
    const parts = tokenParts(req);
    if (parts.length !== 3 || !(Number(parts[0]) > Date.now()) || signedOut.has(endedKey(parts[2]))) return null;
    const user = users.active(parts[1]);
    if (!user || !safeEqual(parts[2], sign(userKey(user), `${parts[0]}.${parts[1]}`))) return null;
    return { id: user.id, role: user.role, name: user.name };
  };

  const setCookie = (res, value, maxAge) => {
    const flags = ['HttpOnly', 'SameSite=Strict', 'Path=/', `Max-Age=${maxAge}`];
    if (secure()) flags.push('Secure');
    res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(value)}; ${flags.join('; ')}`);
  };
  const signIn = (res, id) => setCookie(res, makeToken(id), TTL_MS / 1000);

  // Wrong passwords per address, for signing in and for changing a password.
  const locked = (ip) => {
    prune(attempts, Date.now());
    return (attempts.get(ip)?.count || 0) >= MAX_ATTEMPTS;
  };
  const nameKey = (name) => sign(secret, `attempt:${normalName(name)}`).slice(0, 16);
  const wrong = (ip, name = '') => {
    const rec = attempts.get(ip) || { first: Date.now(), count: 0, names: [] };
    attempts.set(ip, { first: rec.first, count: rec.count + 1, names: [...rec.names, nameKey(name)] });
    if (attemptsFile) persistAttempts(attemptsFile, attempts);
  };
  // Signing in forgives the wrong passwords for that username only. Were it all of them, anyone with
  // an account could guess someone else's password without end by signing in to their own in between.
  const forgive = (ip, name) => {
    const rec = attempts.get(ip);
    if (!rec) return;
    const names = rec.names.filter((n) => n !== nameKey(name));
    const count = rec.count - (rec.names.length - names.length);
    if (count > 0) attempts.set(ip, { first: rec.first, count, names });
    else attempts.delete(ip);
    if (attemptsFile) persistAttempts(attemptsFile, attempts);
  };
  const TOO_MANY = { error: 'too many attempts, try again later' };

  const login = (req, res) => {
    if (!claimed()) {
      const error = oldPassword
        ? 'Captain has usernames now: open it in a browser and choose yours first.'
        : 'Captain isn’t set up yet: open it in a browser and enter the setup code from its log.';
      return res.status(409).json({ error, setup: setupWith() });
    }
    if (locked(req.ip)) return res.status(429).json(TOO_MANY);
    const user = users.verify(req.body?.name, String(req.body?.password ?? ''));
    if (!user) {
      wrong(req.ip, req.body?.name);
      return res.status(401).json({ error: 'wrong username or password' });
    }
    forgive(req.ip, user.name);
    users.signedIn(user.id);
    signIn(res, user.id);
    return res.json({ ok: true });
  };

  const logout = (req, res) => {
    endSession(req);
    setCookie(res, '', 0);
    res.json({ ok: true });
  };

  // The signed-in person's own new password, with the current one given again. Their other sessions
  // end (those cookies were signed with the old password); this one gets a new cookie.
  const changePassword = (req, res) => {
    const who = session(req);
    if (!who) return res.status(401).json({ error: 'unauthorized' });
    if (locked(req.ip)) return res.status(429).json(TOO_MANY);
    if (!users.verify(who.name, String(req.body?.current ?? ''))) {
      wrong(req.ip, who.name);
      return res.status(403).json({ error: 'the current password is wrong' });
    }
    try {
      users.update(who.id, { password: String(req.body?.next ?? '') });
    } catch (e) {
      return res.status(e.status || 500).json({ error: e.message });
    }
    signIn(res, who.id);
    return res.json({ ok: true });
  };

  const firstAdmin = (req, res) => {
    let user;
    try {
      user = users.add({ name: req.body?.name, role: 'admin', password: String(req.body?.password ?? '') });
    } catch (e) {
      return res.status(e.status || 500).json({ error: e.message });
    }
    firstRun?.clearCode();
    attempts.delete(req.ip);
    if (attemptsFile) persistAttempts(attemptsFile, attempts);
    users.signedIn(user.id);
    signIn(res, user.id);
    return res.json({ ok: true });
  };

  // The first sign-in makes the first admin, with the username they pick, and works once. A new
  // install takes the setup code from Captain's log and a new password. One from before accounts takes
  // the password it had, which stays that person's password.
  const setup = (req, res) => {
    if (claimed()) return res.status(409).json({ error: 'Captain is already set up: sign in with your username and password.' });
    if (oldPassword) {
      if (locked(req.ip)) return res.status(429).json(TOO_MANY);
      if (!passwordMatches(req.body?.password, oldPassword)) {
        wrong(req.ip);
        return res.status(403).json({ error: 'That isn’t the password you had. Enter the one you signed in with before the update.' });
      }
      return firstAdmin(req, res);
    }
    if (!firstRun) return res.status(501).json({ error: 'setup isn’t available here' });
    // No lockout per address: each code takes a few wrong tries in all, then a new one replaces it.
    const tried = firstRun.tryCode(req.body?.code);
    if (!tried.ok) {
      const error = tried.renewed
        ? 'Too many wrong setup codes, so Captain made a new one. Get it from Captain’s log: docker logs captain'
        : `That setup code is wrong (${tried.left} ${tried.left === 1 ? 'try' : 'tries'} left before Captain makes a new one). It’s in Captain’s log: docker logs captain`;
      return res.status(403).json({ error, left: tried.left, renewed: tried.renewed });
    }
    return firstAdmin(req, res);
  };

  return { session, login, logout, changePassword, setup, setupWith };
}

/** TRUST_PROXY env value -> Express "trust proxy" setting. */
export function parseTrustProxy(v = '') {
  const s = String(v).trim();
  if (!s || s === 'false') return false;
  if (s === 'true') return true;
  if (/^\d+$/.test(s)) return Number(s);
  return s; // loopback, a subnet list, etc.
}
