import crypto from 'node:crypto';
import { createStateDoc } from './db.js';
import { hashPassword, passwordMatches, passwordProblem } from './settings.js';

// The people who sign in to Captain, each with a username, a password and a role (http/roles.js).
// There is no other way in for a person: the first setup makes the first admin. The last admin can't
// be removed, turned off or given another role. Not in backups, like every other credential.

export const ROLES = ['viewer', 'operator', 'admin'];
const NAME = /^[a-z0-9](?:[a-z0-9._-]{0,30}[a-z0-9])?$/;
const MAX_USERS = 200;

const problem = (message, status = 400) => Object.assign(new Error(message), { status });

/** A name as it's stored and compared: "Sam " and "sam" are the same person. */
export const normalName = (v) => String(v ?? '').trim().toLowerCase();

const valid = (u) => u && typeof u.id === 'string' && NAME.test(u.name || '') && ROLES.includes(u.role)
  && typeof u.salt === 'string' && /^[0-9a-f]{64}$/.test(u.hash || '');

export function createUsers({ dataDir = null, now = Date.now, seed = [] } = {}) {
  const doc = createStateDoc(dataDir, 'users', { migrate: false });
  const make = ({ name, role, password }) => ({
    id: crypto.randomBytes(8).toString('hex'), name, role, off: false, ...hashPassword(password),
    createdAt: now(), passwordAt: now(), signedInAt: null,
  });
  let users = (doc.read()?.users || seed.map(make)).filter(valid);

  // What leaves this module: never the salt or the hash.
  const view = ({ id, name, role, off, createdAt, passwordAt, signedInAt }) =>
    ({ id, name, role, off: Boolean(off), createdAt, passwordAt, signedInAt: signedInAt || null });
  // Unlike other state, an account must not exist in memory only: say so when it can't be kept.
  const save = (next) => {
    if (dataDir && doc.write({ users: next }) === false) throw problem('Captain couldn’t save this: is its data volume writable?', 500);
    users = next;
  };
  const byId = (id) => users.find((u) => u.id === id) || null;
  const need = (id) => byId(id) || (() => { throw problem('no such user', 404); })();
  const checkRole = (role) => { if (!ROLES.includes(role)) throw problem('The role must be viewer, operator or admin.'); };
  const checkPassword = (password) => { const p = passwordProblem(password); if (p) throw problem(p); };
  const replace = (user) => save(keepAdmin(users.map((u) => (u.id === user.id ? user : u))));

  // Checked against when the name is unknown, so the answer takes as long either way.
  const nobody = hashPassword(crypto.randomBytes(16).toString('hex'));

  const activeAdmins = (list) => list.filter((u) => u.role === 'admin' && !u.off);
  const keepAdmin = (next) => {
    if (activeAdmins(users).length && !activeAdmins(next).length) throw problem('This is the last admin: make someone else an admin first.', 409);
    return next;
  };

  return {
    /** Whether someone can run Captain: until then, only the first setup gets in. */
    hasAdmin: () => activeAdmins(users).length > 0,
    list: () => users.map(view).sort((a, b) => a.name.localeCompare(b.name)),

    /** An account that may be signed in: { id, name, role, stamp }, where stamp changes with the password. */
    active(id) {
      const u = byId(id);
      return u && !u.off ? { id: u.id, name: u.name, role: u.role, stamp: u.hash } : null;
    },
    /** The account a name and password belong to, or null. */
    verify(name, password) {
      const u = users.find((x) => x.name === normalName(name));
      const ok = passwordMatches(password, u || nobody);
      return u && ok && !u.off ? view(u) : null;
    },
    signedIn(id) {
      const u = byId(id);
      if (!u) return;
      try { replace({ ...u, signedInAt: now() }); } catch { /* a full volume mustn't stop signing in */ }
    },

    add({ name, role = 'viewer', password } = {}) {
      const n = normalName(name);
      if (!NAME.test(n)) throw problem('A username has 1 to 32 letters, digits, dots, dashes or underscores, and starts and ends with a letter or digit.');
      if (users.some((u) => u.name === n)) throw problem(`There is already a user named ${n}.`, 409);
      if (users.length >= MAX_USERS) throw problem(`Captain keeps up to ${MAX_USERS} users.`, 409);
      checkRole(role);
      checkPassword(password);
      const u = make({ name: n, role, password });
      save([...users, u]);
      return view(u);
    },
    /** Change the role, turn an account off or on, or set a new password (which ends its sessions). */
    update(id, { role, off, password } = {}) {
      const next = { ...need(id) };
      if (role !== undefined) { checkRole(role); next.role = role; }
      if (off !== undefined) {
        if (typeof off !== 'boolean') throw problem('off must be true or false');
        next.off = off;
      }
      if (password !== undefined) {
        checkPassword(password);
        Object.assign(next, hashPassword(password), { passwordAt: now() });
      }
      replace(next);
      return view(next);
    },
    remove(id) {
      const u = need(id);
      save(keepAdmin(users.filter((x) => x.id !== id)));
      return view(u);
    },
  };
}
