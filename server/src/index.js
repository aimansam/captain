import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { parseTrustProxy } from './http/auth.js';
import { createSettings } from './core/settings.js';
import { createFirstRun } from './core/first-run.js';

// Node tries each address of a host for only 250 ms by default. Containers often have no IPv6 route,
// and a registry far away can take longer than that per connection, so every attempt gave up.
net.setDefaultAutoSelectFamilyAttemptTimeout(2500);

const fail = (message) => { console.error(message); process.exit(1); };

const demo = process.env.DEMO === 'true';
// Optional: without it, the password is picked on the first visit with the setup code.
const password = process.env.ADMIN_PASSWORD || (demo ? 'demo' : '');

if (!demo && password && (password.length < 8 || password === 'change-me')) {
  fail('ADMIN_PASSWORD must be at least 8 characters (and not "change-me"), or left empty to pick the password in the browser');
}

const portRaw = process.env.PORT;
const port = portRaw === undefined || portRaw === '' ? 8787 : Number(portRaw);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  fail('PORT must be an integer between 1 and 65535');
}

if (process.env.SCAN_INTERVAL_HOURS !== undefined && process.env.SCAN_INTERVAL_HOURS !== '') {
  const hours = Number(process.env.SCAN_INTERVAL_HOURS);
  if (!Number.isFinite(hours) || hours < 0) fail('SCAN_INTERVAL_HOURS must be a non-negative number');
}

const trustProxyRaw = String(process.env.TRUST_PROXY || '').trim();
if (trustProxyRaw && trustProxyRaw !== 'true' && trustProxyRaw !== 'false' && !/^\d+$/.test(trustProxyRaw)) {
  const parts = trustProxyRaw.split(',').map((s) => s.trim());
  const ok = parts.every((p) =>
    ['loopback', 'linklocal', 'uniquelocal'].includes(p) || /^[0-9a-fA-F:.]+(\/\d+)?$/.test(p));
  if (!ok) fail('TRUST_PROXY must be true, false, a hop count, or a comma list of addresses, subnets or loopback');
}

const dataDir = process.env.DATA_DIR || '/data';
// Values saved on the Settings page replace the .env ones, before anything reads them. The demo
// keeps them in memory.
const settings = createSettings({ dataDir: demo ? null : dataDir });
settings.applyToEnv();
const firstRun = createFirstRun({ dataDir: demo ? null : dataDir });

const backend = demo ? await import('./demo.js') : await import('./docker.js');
const here = path.dirname(fileURLToPath(import.meta.url));

const app = createApp({
  password,
  secret: demo ? crypto.randomBytes(32).toString('hex') : firstRun.sessionSecret(),
  backend,
  demo,
  readOnly: process.env.READ_ONLY === 'true',
  secureCookie: () => process.env.SECURE_COOKIE === 'true',
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  dataDir,
  settings,
  firstRun,
  webDir: process.env.WEB_DIR || path.resolve(here, '../../web/dist'),
});

app.listen(port, () => {
  console.log(`captain listening on :${port}${demo ? ' (demo mode)' : ''}${process.env.READ_ONLY === 'true' ? ' (read-only)' : ''}`);
  // Not set up yet: the code to pick the password with. It's only good until it's used once.
  if (!demo && !password && !settings.password.isSet()) {
    console.log(`Setup code: ${firstRun.setupCode()}  (open Captain and enter it to pick your password)`);
  }
});
