import crypto from 'node:crypto';
import { createStateDoc } from './db.js';

// What Captain needs before anyone has signed in, so it starts with no settings at all:
// - the key sessions are signed with: SESSION_SECRET, or one made on the first start and kept in
//   Captain's data, so sessions survive restarts;
// - a setup code while no password exists (no ADMIN_PASSWORD, none set in Captain): printed in
//   Captain's log, kept until it's used, and needed to pick the password. Without it, whoever
//   opened the page first would own the host.
// Neither is in backups.

// Letters and digits that can't be mixed up (no 0/O, 1/I/L).
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A setup code like ABCD-EFGH-JKMN (about 59 bits). */
export function newSetupCode(bytes = crypto.randomBytes(12)) {
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

/** A code as typed: case, spaces and dashes don't matter. */
export const normalCode = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export function createFirstRun({ dataDir = null, env = process.env } = {}) {
  const secretDoc = createStateDoc(dataDir, 'session-secret', { migrate: false });
  const codeDoc = createStateDoc(dataDir, 'setup-code', { migrate: false });

  let secret = null;
  function sessionSecret() {
    if (env.SESSION_SECRET) return env.SESSION_SECRET;
    if (secret) return secret;
    const saved = secretDoc.read();
    if (typeof saved?.secret === 'string' && saved.secret.length >= 32) secret = saved.secret;
    else {
      secret = crypto.randomBytes(32).toString('hex');
      secretDoc.write({ secret, at: Date.now() });
    }
    return secret;
  }

  let code = null;
  /** The setup code, made (and kept) on first use. */
  function setupCode() {
    if (code) return code;
    const saved = codeDoc.read();
    code = typeof saved?.code === 'string' && /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(saved.code) ? saved.code : newSetupCode();
    if (code !== saved?.code) codeDoc.write({ code, at: Date.now() });
    return code;
  }

  const checkCode = (given) => {
    const a = Buffer.from(normalCode(given));
    const b = Buffer.from(normalCode(setupCode()));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  /** Used: forget it. */
  function clearCode() {
    code = null;
    codeDoc.write(null);
  }

  return { sessionSecret, setupCode, checkCode, clearCode };
}
