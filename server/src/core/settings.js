import crypto from 'node:crypto';
import { createStateDoc } from './db.js';

// Settings changed on Captain's Settings page. Each one is an environment variable Captain already
// reads (from its .env); a value saved here takes its place, and is put into process.env so the
// code reading it picks it up without a restart. Removing a saved value goes back to the .env one.
// Settings fixed when Captain's container is created (port, address, mounted folders) are changed
// through deploy/captain-config.js instead, and a few stay on the host on purpose (HOST_SETTINGS).

const IMAGE_REPO = /^[a-z0-9][a-z0-9._/:-]{0,250}$/;
const BUILDKIT = /^(?:docker-container|tcp|unix|kube-pod|podman-container|nerdctl-container):\/\/[A-Za-z0-9._:/@-]{1,250}$/;
const TOKEN = /^[A-Za-z0-9._~+/=-]{16,200}$/;
const PROXY_PART = /^(?:loopback|linklocal|uniquelocal|[0-9a-fA-F:.]+(?:\/\d{1,3})?)$/;

/** TRUST_PROXY's accepted forms: empty, true, false, a hop count, or a list of addresses and names. */
export function validTrustProxy(v) {
  const s = String(v).trim();
  if (!s || s === 'true' || s === 'false' || /^\d{1,2}$/.test(s)) return true;
  return s.split(',').map((p) => p.trim()).every((p) => PROXY_PART.test(p));
}

export const GROUPS = [
  ['scanning', 'Scanning'],
  ['patching', 'Patching, updates and rebuilds'],
  ['updates', 'Captain updates'],
  ['access', 'Access'],
  ['tokens', 'API tokens'],
  ['notifications', 'Notifications'],
  ['activity', 'Activity'],
];

export const SETTINGS = [
  { key: 'SCAN_INTERVAL_HOURS', group: 'scanning', type: 'int', min: 0, max: 720, fallback: '24', unit: 'hours',
    label: 'Scan every image again every', help: 'Finds vulnerabilities published since the last scan. 0 scans only new images and when you press Scan.' },
  { key: 'IMAGE_UPDATE_CHECK_HOURS', group: 'scanning', type: 'int', min: 0, max: 720, fallback: '24', unit: 'hours',
    label: 'Check images for updates every', help: 'Asks each image’s registry for newer builds and versions. It never updates anything. 0 checks only when you press Check for updates.' },
  { key: 'TRIVY_DB_REPOSITORY', group: 'scanning', type: 'text', pattern: IMAGE_REPO, fallback: '',
    label: 'Vulnerability database mirror', help: 'For example public.ecr.aws/aquasecurity/trivy-db. Empty uses Trivy’s own.' },
  { key: 'TRIVY_JAVA_DB_REPOSITORY', group: 'scanning', type: 'text', pattern: IMAGE_REPO, fallback: '',
    label: 'Java database mirror', help: 'For Java libraries. Empty uses Trivy’s own.' },
  { key: 'DEPLOY_HEALTH_CHECK', group: 'patching', type: 'bool', fallback: 'true',
    label: 'Check health after updates, rebuilds and patch switches',
    help: 'New containers must keep running for 20 seconds and pass their healthcheck, or the previous images come back.' },
  { key: 'DEPLOY_HEALTH_TIMEOUT_SEC', group: 'patching', type: 'int', min: 10, max: 3600, fallback: '90', unit: 'seconds',
    label: 'Wait for healthchecks for up to' },
  { key: 'PATCH_MAX_AGE_DAYS', group: 'patching', type: 'int', min: 0, max: 3650, fallback: '30', unit: 'days',
    label: 'Patched copies need attention after', help: '0 never warns about their age.' },
  { key: 'MIN_FREE_DISK_MB', group: 'patching', type: 'int', min: 0, max: 10_000_000, fallback: '2048', unit: 'MB',
    label: 'Free disk needed to patch or rebuild', help: '0 turns the check off.' },
  { key: 'COPA_BUILDKIT_ADDR', group: 'patching', type: 'text', pattern: BUILDKIT, fallback: '',
    label: 'BuildKit for Patch', help: 'Only needed on Docker without the containerd image store, for example docker-container://buildkitd.' },
  { key: 'UPDATE_CHECK', group: 'updates', type: 'bool', fallback: 'true',
    label: 'Ask GitHub for new Captain releases', help: 'About twice a day. Off: only when you press Check now.' },
  { key: 'SECURE_COOKIE', group: 'access', type: 'bool', fallback: 'false', https: true,
    label: 'Captain is served over HTTPS',
    help: 'Sends the sign-in cookie only over HTTPS: for a reverse proxy or tunnel that serves HTTPS. Can be turned on only from a page opened over HTTPS, so you can still sign in. Always on when Captain serves HTTPS itself.' },
  { key: 'TRUST_PROXY', group: 'access', type: 'text', check: validTrustProxy, fallback: '',
    label: 'Reverse proxy in front of Captain',
    help: '1 for one proxy, loopback, or the proxy’s address or subnet. It decides which address a sign-in comes from. Empty: no proxy.' },
  { key: 'NOTIFY_WEBHOOK_URL', group: 'notifications', type: 'secret', kind: 'url',
    label: 'Notification webhook', help: 'Gets a JSON POST for failed actions, rollbacks, new high config findings and new Captain versions.' },
  { key: 'CAPTAIN_WEBHOOK_TOKEN', group: 'notifications', type: 'secret', kind: 'token',
    label: 'CI webhook token', help: 'Lets CI call /api/webhooks/ci with the header X-Captain-Token.' },
  { key: 'CAPTAIN_ADMIN_TOKEN', group: 'tokens', type: 'secret', kind: 'token',
    label: 'Admin API token', help: 'Authorization: Bearer <token>, with every permission.' },
  { key: 'CAPTAIN_OPERATOR_TOKEN', group: 'tokens', type: 'secret', kind: 'token',
    label: 'Operator API token', help: 'Actions, but no restore and no compose files.' },
  { key: 'CAPTAIN_VIEWER_TOKEN', group: 'tokens', type: 'secret', kind: 'token',
    label: 'Viewer API token', help: 'Read only.' },
  { key: 'ACTION_HISTORY_MAX', group: 'activity', type: 'int', min: 10, max: 10_000, fallback: '200',
    label: 'Actions kept' },
  { key: 'ACTION_HISTORY_DAYS', group: 'activity', type: 'int', min: 1, max: 3650, fallback: '90', unit: 'days',
    label: 'Actions kept for' },
];

// Shown, but changed only on the host: turning them off from the page would undo their point.
export const HOST_SETTINGS = [
  { key: 'READ_ONLY', fallback: 'false', label: 'Read-only mode', help: 'Blocks every change, this page included.' },
  { key: 'POLICY_REQUIRE_HEALTH_CHECK', fallback: 'false', label: 'Health check can’t be turned off' },
  { key: 'CAPTAIN_SSO_HEADER', secret: true, label: 'Single sign-on header' },
  { key: 'CAPTAIN_SSO_ROLE', fallback: 'viewer', label: 'Single sign-on role' },
  { key: 'CAPTAIN_SSO_TRUST_PROXY', fallback: 'false', label: 'Trust the proxy’s sign-on header' },
  { key: 'HTTPS_EXTRA_HOSTS', fallback: 'none', label: 'More names in Captain’s certificate',
    help: 'install.sh --https-host adds them. This host’s address and name are in it anyway.' },
  { key: 'HTTPS_CERT_FILE', fallback: 'none', label: 'Your own HTTPS certificate', help: 'Used instead of Captain’s own, with HTTPS_KEY_FILE.' },
  { key: 'HTTPS_KEY_FILE', fallback: 'none', label: 'Your own HTTPS key' },
];

const BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));

/** A value to save for a setting -> { value } as the environment string, or { error }. */
export function validateSetting(def, raw) {
  if (def.type === 'bool') {
    if (raw === true || raw === 'true') return { value: 'true' };
    if (raw === false || raw === 'false') return { value: 'false' };
    return { error: `${def.label}: on or off` };
  }
  if (def.type === 'int') {
    const n = typeof raw === 'number' ? raw : (/^\s*-?\d+\s*$/.test(String(raw)) ? Number(raw) : NaN);
    if (!Number.isInteger(n) || n < def.min || n > def.max) return { error: `${def.label}: a whole number from ${def.min} to ${def.max}` };
    return { value: String(n) };
  }
  if (typeof raw !== 'string') return { error: `${def.label}: text expected` };
  const s = raw.trim();
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(s)) return { error: `${def.label}: no line breaks or control characters` };
  if (!s) return { value: '' };
  if (def.type === 'secret') {
    if (def.kind === 'url') {
      let u;
      try { u = new URL(s); } catch { return { error: `${def.label}: an http or https address` }; }
      if (!['http:', 'https:'].includes(u.protocol) || s.length > 2000) return { error: `${def.label}: an http or https address` };
    } else if (!TOKEN.test(s)) {
      return { error: `${def.label}: 16 to 200 letters, digits or . _ ~ + / = -` };
    }
    return { value: s };
  }
  if (s.length > 500 || (def.pattern && !def.pattern.test(s)) || (def.check && !def.check(s))) {
    return { error: `${def.label}: that value isn’t valid` };
  }
  return { value: s };
}

/** A random API token, for the Generate button. */
export const newToken = () => crypto.randomBytes(24).toString('base64url');

const PASSWORD_MIN = 8;
/** Why a new password is refused, or null. */
export function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < PASSWORD_MIN) return `The password needs at least ${PASSWORD_MIN} characters.`;
  if (pw.length > 200) return 'The password can have at most 200 characters.';
  if (pw === 'change-me') return 'Pick another password.';
  return null;
}

const scrypt = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');

/** A password as it's stored: { salt, hash }. */
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: scrypt(pw, salt) };
}

export function passwordMatches(pw, { salt, hash }) {
  const a = Buffer.from(scrypt(String(pw ?? ''), salt), 'hex');
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * The password an install from before accounts (0.15) signed in with, hashed, or null: the one set on
 * its Settings page, else ADMIN_PASSWORD. Whoever knows it makes the first
 * admin account (http/auth.js); after that it no longer counts. The saved one stays, so that going back to 0.15 (a failed update does) still finds it.
 */
export function oldPassword({ dataDir = null, env = process.env } = {}) {
  const saved = createStateDoc(dataDir, 'auth-password', { migrate: false }).read();
  if (typeof saved?.salt === 'string' && /^[0-9a-f]{64}$/.test(saved.hash || '')) return { salt: saved.salt, hash: saved.hash };
  return passwordProblem(env.ADMIN_PASSWORD) ? null : hashPassword(env.ADMIN_PASSWORD);
}

/**
 * The settings saved on the Settings page, and whether the first setup was finished. `env` is process.env: saved values are put into it.
 */
export function createSettings({ dataDir = null, env = process.env, now = Date.now } = {}) {
  const doc = createStateDoc(dataDir, 'settings', { migrate: false });
  const setupDoc = createStateDoc(dataDir, 'onboarding', { migrate: false });

  // The values from the environment, before any saved value replaced them.
  const base = Object.fromEntries(SETTINGS.map((s) => [s.key, env[s.key]]));
  // Saved values that no longer pass (an older version's rules) are dropped.
  const clean = (saved = {}) => Object.fromEntries(Object.entries(saved || {}).flatMap(([k, v]) => {
    const def = BY_KEY.get(k);
    const r = def && validateSetting(def, v);
    return r && !r.error ? [[k, r.value]] : [];
  }));
  let values = clean(doc.read()?.values);
  let setup = setupDoc.read() || { done: false, at: null };
  const listeners = [];

  function applyToEnv() {
    for (const s of SETTINGS) {
      const v = s.key in values ? values[s.key] : base[s.key];
      if (v === undefined) delete env[s.key];
      else env[s.key] = v;
    }
  }

  function list() {
    return SETTINGS.map((s) => {
      const saved = s.key in values;
      const raw = saved ? values[s.key] : base[s.key];
      const fromEnv = base[s.key] !== undefined && base[s.key] !== '';
      const out = {
        key: s.key, group: s.group, type: s.type, label: s.label, help: s.help || null, unit: s.unit || null,
        min: s.min ?? null, max: s.max ?? null, kind: s.kind || null, https: Boolean(s.https),
        source: saved ? 'captain' : fromEnv ? 'env' : 'default',
      };
      if (s.type === 'secret') return { ...out, set: Boolean(raw), envSet: fromEnv };
      return { ...out, value: raw === undefined || raw === '' ? (saved ? '' : s.fallback) : raw, envValue: fromEnv ? base[s.key] : null, fallback: s.fallback };
    });
  }

  const hostList = () => HOST_SETTINGS.map((s) => (s.secret
    ? { key: s.key, label: s.label, help: s.help || null, secret: true, set: Boolean(env[s.key]) }
    : { key: s.key, label: s.label, help: s.help || null, value: env[s.key] || s.fallback, default: !env[s.key] }));

  /**
   * Save changes: { KEY: value } to set, { KEY: null } to go back to the .env value. Returns the
   * keys that changed, or throws with status 400 and every problem.
   */
  function update(changes = {}) {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw Object.assign(new Error('changes must be an object'), { status: 400 });
    const next = { ...values };
    const errors = [];
    for (const [k, v] of Object.entries(changes)) {
      const def = BY_KEY.get(k);
      if (!def) { errors.push(`${k} can’t be changed here`); continue; }
      if (v === null) { delete next[k]; continue; }
      const r = validateSetting(def, v);
      if (r.error) errors.push(r.error);
      else next[k] = r.value;
    }
    if (errors.length) throw Object.assign(new Error(errors.join('. ')), { status: 400 });
    const changed = SETTINGS.map((s) => s.key).filter((k) => next[k] !== values[k]);
    if (!changed.length) return [];
    values = next;
    doc.write({ values, at: now() });
    applyToEnv();
    for (const fn of listeners) {
      try { fn(changed); } catch (e) { console.error(`[settings] applying ${changed.join(', ')} failed: ${e.message}`); }
    }
    return changed;
  }

  const onChange = (fn) => { listeners.push(fn); };

  const onboarding = {
    get: () => ({ done: Boolean(setup.done), at: setup.at || null }),
    set(done) {
      setup = { done: Boolean(done), at: now() };
      setupDoc.write(setup);
      return onboarding.get();
    },
  };

  return { list, hostList, update, applyToEnv, onChange, onboarding };
}
