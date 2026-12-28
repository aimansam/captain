import crypto from 'node:crypto';

// What the role of an account (core/users.js), an API token or a single sign-on user may do, and the
// tokens themselves. The main password's session is always admin.
//   viewer: looks at everything but compose files and settings, changes nothing
//   operator: also starts, stops, rebuilds, scans, patches and cleans up
//   admin: everything

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const TOKENS = [['admin', 'CAPTAIN_ADMIN_TOKEN'], ['operator', 'CAPTAIN_OPERATOR_TOKEN'], ['viewer', 'CAPTAIN_VIEWER_TOKEN']];

// Compose files can hold inline secrets, and editing them is host-level power: admins only, reading
// included. Settings (tokens among them), restoring a backup and updating Captain itself (and its
// pinned-version edit) are admins only too; anyone signed in may see whether there is an update and
// ask GitHub again.
const ADMIN_ALWAYS = [/^\/(?:projects\/[^/]+\/)?compose(?:\/|$)/, /^\/settings(?:\/|$)/, /^\/system\/update\/edit$/];
const ADMIN_WRITES = [/^\/system\/restore$/, /^\/system\/update(?:\/settings)?$/];

/**
 * An API path as the rules above are written. The routers match paths exactly (case and trailing
 * slash), and this makes the rules hold even if one doesn't.
 */
export const canonicalPath = (path) => String(path).toLowerCase().replace(/\/{2,}/g, '/').replace(/(.)\/+$/, '$1');

/** Why a role may not make this request: 'read-only', 'admin' (needs that role), or null when it may. */
export function refusal(role, method, path) {
  if (role === 'admin') return null;
  if (role !== 'operator' && !SAFE_METHODS.has(method)) return 'read-only';
  const p = canonicalPath(path);
  if (ADMIN_ALWAYS.some((re) => re.test(p))) return 'admin';
  if (method !== 'GET' && ADMIN_WRITES.some((re) => re.test(p))) return 'admin';
  return null;
}

export const sameToken = (expected, given) => {
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(given));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
};

/** The bearer token of a request, or null without one. */
export const bearer = (req) => /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '')?.[1] ?? null;

/** The role a token has, or null. */
export function roleOf(token, env = process.env) {
  for (const [role, key] of TOKENS) if (env[key] && sameToken(env[key], token)) return role;
  return null;
}

/** Whether any API token is set: without one there is nothing to guess. */
export const anyToken = (env = process.env) => TOKENS.some(([, key]) => Boolean(env[key]));

/**
 * Slows down guessing: after `max` different wrong tokens from an address within `windowMs`, it is
 * blocked until the window ends. Repeats of one wrong token count once, so a script left with an
 * old token doesn't block everything behind the same proxy.
 */
export function createGuessLimit({ max = 10, windowMs = 15 * 60_000, maxTracked = 10_000, now = Date.now } = {}) {
  const seen = new Map(); // address -> { first, wrong: Set of token hashes }
  const live = (ip) => {
    const rec = seen.get(ip);
    if (rec && now() - rec.first >= windowMs) { seen.delete(ip); return null; }
    return rec || null;
  };
  return {
    /** Seconds until this address may try again, or 0. */
    blockedFor(ip) {
      const rec = live(ip);
      return rec && rec.wrong.size >= max ? Math.max(1, Math.ceil((rec.first + windowMs - now()) / 1000)) : 0;
    },
    wrong(ip, token) {
      let rec = live(ip);
      if (!rec) {
        rec = { first: now(), wrong: new Set() };
        seen.set(ip, rec);
        // A flood of distinct addresses: drop the oldest.
        while (seen.size > maxTracked) seen.delete(seen.keys().next().value);
      }
      if (rec.wrong.size < max) rec.wrong.add(crypto.createHash('sha256').update(String(token)).digest('base64'));
    },
  };
}
