import crypto from 'node:crypto';
import { createStateDoc } from './db.js';

// What Captain needs before anyone has signed in, so it starts with no settings at all:
// - the key sessions are signed with: SESSION_SECRET, or one made on the first start and kept in
//   Captain's data, so sessions survive restarts;
// - a setup code while no password exists (no ADMIN_PASSWORD, none set in Captain): printed in
//   Captain's log, kept until it's used, and needed to pick the password. Without it, whoever
//   opened the page first would own the host. Each code takes MAX_WRONG wrong tries in all (from
//   any address, counted across restarts); then it's replaced and the new one logged.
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

export const MAX_WRONG = 5;

/** The log line with the code; install.sh reads the last one from Captain's log. */
export const codeLine = (code) => `Setup code: ${code}  (open Captain and enter it to pick your password)`;

export function createFirstRun({ dataDir = null, env = process.env, log = console.log } = {}) {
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
  let wrong = 0;
  /** The setup code, made (and kept) on first use. */
  function setupCode() {
    if (code) return code;
    const saved = codeDoc.read();
    if (typeof saved?.code === 'string' && /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(saved.code)) {
      code = saved.code;
      wrong = Number.isInteger(saved.wrong) && saved.wrong > 0 ? Math.min(saved.wrong, MAX_WRONG - 1) : 0;
    } else {
      code = newSetupCode();
      wrong = 0;
      codeDoc.write({ code, at: Date.now(), wrong });
    }
    return code;
  }

  const matches = (given) => {
    const a = Buffer.from(normalCode(given));
    const b = Buffer.from(normalCode(setupCode()));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  /**
   * Checks a code as typed. A wrong one counts against the code; the last allowed wrong try
   * replaces it with a new one, printed in the log. Returns { ok } or { ok: false, left, renewed }.
   */
  function tryCode(given) {
    if (matches(given)) return { ok: true };
    wrong += 1;
    if (wrong < MAX_WRONG) {
      codeDoc.write({ code, at: Date.now(), wrong });
      return { ok: false, left: MAX_WRONG - wrong, renewed: false };
    }
    code = newSetupCode();
    wrong = 0;
    codeDoc.write({ code, at: Date.now(), wrong });
    log(`${MAX_WRONG} wrong setup codes: made a new one.`);
    log(codeLine(code));
    return { ok: false, left: MAX_WRONG, renewed: true };
  }

  const checkCode = (given) => matches(given);

  /** Used: forget it. */
  function clearCode() {
    code = null;
    wrong = 0;
    codeDoc.write(null);
  }

  return { sessionSecret, setupCode, checkCode, tryCode, clearCode };
}
