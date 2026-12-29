import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { listen } from './http/listen.js';
import { certificateNames, ensureCertificate, ownCertificate } from './core/tls.js';
import { parseTrustProxy } from './http/auth.js';
import { createSettings, oldPassword } from './core/settings.js';
import { codeLine, createFirstRun } from './core/first-run.js';
import { createUsers } from './core/users.js';

// Node tries each address of a host for only 250 ms by default. Containers often have no IPv6 route,
// and a registry far away can take longer than that per connection, so every attempt gave up.
net.setDefaultAutoSelectFamilyAttemptTimeout(2500);

const fail = (message) => { console.error(message); process.exit(1); };

const demo = process.env.DEMO === 'true';

const portRaw = process.env.PORT;
const port = portRaw === undefined || portRaw === '' ? 8787 : Number(portRaw);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  fail('PORT must be an integer between 1 and 65535');
}

for (const key of ['SCAN_INTERVAL_HOURS', 'IMAGE_UPDATE_CHECK_HOURS']) {
  const raw = process.env[key];
  if (raw === undefined || raw === '') continue;
  const hours = Number(raw);
  if (!Number.isFinite(hours) || hours < 0) fail(`${key} must be a non-negative number`);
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
const users = createUsers({ dataDir: demo ? null : dataDir, seed: backend.DEMO_USERS });
// For an install from before accounts, until its owner has picked a username.
const old = demo || users.hasAdmin() ? null : oldPassword({ dataDir });

// HTTPS=true: Captain serves HTTPS itself, with its own certificate (core/tls.js) or one given in
// HTTPS_CERT_FILE and HTTPS_KEY_FILE. Plain HTTP to the same port is sent to https://. The demo
// stays plain HTTP.
const httpsOn = !demo && process.env.HTTPS === 'true';
function loadCertificate() {
  const certFile = process.env.HTTPS_CERT_FILE || '';
  const keyFile = process.env.HTTPS_KEY_FILE || '';
  if (certFile || keyFile) return ownCertificate({ certFile, keyFile });
  return ensureCertificate({
    dir: path.join(dataDir, 'tls'),
    names: certificateNames(process.env.HTTPS_HOSTS, process.env.HTTPS_EXTRA_HOSTS),
  });
}
let tls = null;
if (httpsOn) {
  try { tls = loadCertificate(); } catch (e) { fail(`HTTPS: ${e.message}`); }
}
const tlsInfo = () => (tls ? { on: true, download: Boolean(tls.caPem), ...tls.status } : { on: false });
const here = path.dirname(fileURLToPath(import.meta.url));

const app = createApp({
  secret: demo ? crypto.randomBytes(32).toString('hex') : firstRun.sessionSecret(),
  backend,
  demo,
  readOnly: process.env.READ_ONLY === 'true',
  // Over Captain's own HTTPS the cookie is always secure-only.
  secureCookie: () => httpsOn || process.env.SECURE_COOKIE === 'true',
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  dataDir: demo ? null : dataDir,
  settings,
  users,
  firstRun,
  oldPassword: old,
  webDir: process.env.WEB_DIR || path.resolve(here, '../../web/dist'),
  tls: { info: tlsInfo, caPem: () => tls?.caPem || null },
});

const listening = await listen({ app, port, tls }).catch((e) => fail(`Can't listen on port ${port}: ${e.message}`));
console.log(`captain listening on :${port}${httpsOn ? ' (https)' : ''}${demo ? ' (demo mode)' : ''}${process.env.READ_ONLY === 'true' ? ' (read-only)' : ''}`);
if (tls) {
  // install.sh prints this, so the browser's first warning can be checked against it.
  console.log(`HTTPS certificate: ${tls.status.own ? 'your own' : "Captain's own"}, SHA-256 ${tls.status.fingerprint}`);
  // Renewed a month before it runs out, made again when the names change, and a certificate of
  // your own is read again (a renewed file is picked up).
  setInterval(() => {
    try {
      const next = loadCertificate();
      if (next.cert !== tls.cert || next.key !== tls.key) {
        listening.setCertificate(next);
        console.log(`HTTPS certificate renewed, valid until ${next.status.validTo}`);
      }
      tls = next;
    } catch (e) {
      console.error(`HTTPS certificate renewal failed: ${e.message}`);
    }
  }, 12 * 3_600_000).unref();
}
// No admin yet: what the first one is made with. A setup code is only good until it's used once.
if (old) console.log('Captain has usernames now: open it, choose yours and enter the password you already use.');
else if (!demo && !users.hasAdmin()) console.log(codeLine(firstRun.setupCode()));
