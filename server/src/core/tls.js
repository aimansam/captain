import crypto from 'node:crypto';
import fs from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// Captain's own HTTPS certificate (HTTPS=true). No public authority signs a certificate for a LAN
// address, so Captain is its own: a local certificate authority made once and kept in /data/tls,
// which signs a short certificate for the names and addresses Captain is reached at. Trusting
// that authority on a device (Settings → Access → Download) removes the browser's warning.
//
// The authority is limited by name constraints to private addresses, local names and the names it
// was made for, so its key can't be used to pass off any other site to a device that trusts it.
// When a name outside those is wanted, a new authority is made (and must be trusted again).
// A certificate of your own (HTTPS_CERT_FILE, HTTPS_KEY_FILE) is used as it is instead.

export const SERVER_DAYS = 397;
export const RENEW_DAYS = 30;
const CA_DAYS = 3650;
const DAY = 86_400_000;

// Addresses a LAN, a VPN or the host itself uses: always allowed by the authority.
export const PRIVATE_RANGES = [
  '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16', '127.0.0.0/8',
  'fc00::/7', 'fe80::/10', '::1/128',
];
// Names that only resolve locally.
export const LOCAL_SUFFIXES = ['localhost', 'local', 'lan', 'home', 'internal', 'home.arpa'];

const DNS_NAME = /^(?=.{1,253}$)(?!-)[A-Za-z0-9-]{1,63}(?:\.(?!-)[A-Za-z0-9-]{1,63})*$/;

/** The names for the certificate: { ips, dns }, from comma lists, with localhost always in. */
export function certificateNames(...lists) {
  const ips = new Set(['127.0.0.1']);
  const dns = new Set(['localhost']);
  for (const list of lists) {
    for (const raw of String(list || '').split(/[\s,]+/)) {
      const v = raw.trim().replace(/^\[(.*)\]$/, '$1').toLowerCase();
      if (!v) continue;
      if (isIP(v)) ips.add(v);
      else if (DNS_NAME.test(v)) dns.add(v.replace(/\.$/, ''));
    }
  }
  return { ips: [...ips].sort(), dns: [...dns].sort() };
}

// IP address -> bytes, for range checks.
function ipBytes(ip) {
  if (isIP(ip) === 4) return Buffer.from(ip.split('.').map(Number));
  // An IPv4 address at the end (::ffff:1.2.3.4) is two groups.
  const text = ip.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_m, a, b, c, d) =>
    `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`);
  const [h, t] = text.split('::');
  const head = h ? h.split(':') : [];
  const tail = t ? t.split(':') : [];
  const groups = t === undefined ? head : [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail];
  const buf = Buffer.alloc(16);
  groups.forEach((g, i) => buf.writeUInt16BE(parseInt(g, 16) || 0, i * 2));
  return buf;
}

/** Whether ip is inside the range "address/bits". */
export function inRange(ip, range) {
  const [base, bitsRaw] = range.split('/');
  if (isIP(ip) !== isIP(base)) return false;
  const a = ipBytes(ip);
  const b = ipBytes(base);
  let bits = Number(bitsRaw);
  for (let i = 0; i < a.length && bits > 0; i += 1, bits -= 8) {
    const mask = bits >= 8 ? 0xff : (0xff << (8 - bits)) & 0xff;
    if ((a[i] & mask) !== (b[i] & mask)) return false;
  }
  return true;
}

/** The authority's limits for these names: { ranges, suffixes }. */
export function constraintsFor(names) {
  const ranges = [...PRIVATE_RANGES];
  for (const ip of names.ips) {
    if (!ranges.some((r) => inRange(ip, r))) ranges.push(`${ip}/${isIP(ip) === 4 ? 32 : 128}`);
  }
  const suffixes = [...LOCAL_SUFFIXES];
  for (const d of names.dns) {
    if (!suffixes.some((s) => d === s || d.endsWith(`.${s}`))) suffixes.push(d);
  }
  return { ranges, suffixes };
}

/** Whether an authority with these limits may sign every name. */
export function permits(constraints, names) {
  return names.ips.every((ip) => constraints.ranges.some((r) => inRange(ip, r)))
    && names.dns.every((d) => constraints.suffixes.some((s) => d === s || d.endsWith(`.${s}`)));
}

/** Names in a certificate's subjectAltName: { ips, dns }. */
export function namesOf(x509) {
  const ips = [];
  const dns = [];
  for (const part of String(x509.subjectAltName || '').split(/,\s*/)) {
    const m = /^(DNS|IP Address):(.+)$/.exec(part.trim());
    if (!m) continue;
    if (m[1] === 'DNS') dns.push(m[2].toLowerCase());
    else ips.push(m[2].toLowerCase());
  }
  return { ips: ips.sort(), dns: dns.sort() };
}

const sameNames = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The authority's limits as written into it, kept next to it (OpenSSL can't be asked for them).
function readConstraints(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'ca.json'), 'utf8')); } catch { return null; }
}

const netmask = (bits, family) => {
  if (family === 6) return null;
  const n = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return [24, 16, 8, 0].map((s) => (n >>> s) & 0xff).join('.');
};

// OpenSSL's nameConstraints value. IPv4 masks are written out; IPv6 ones as a full address too.
function constraintLine({ ranges, suffixes }) {
  const ip = ranges.map((r) => {
    const [base, bits] = r.split('/');
    const family = isIP(base);
    if (family === 4) return `permitted;IP:${base}/${netmask(Number(bits), 4)}`;
    const mask = Buffer.alloc(16);
    let left = Number(bits);
    for (let i = 0; i < 16; i += 1, left -= 8) mask[i] = left >= 8 ? 0xff : left > 0 ? (0xff << (8 - left)) & 0xff : 0;
    const hex = [];
    for (let i = 0; i < 16; i += 2) hex.push(mask.readUInt16BE(i).toString(16));
    return `permitted;IP:${base}/${hex.join(':')}`;
  });
  const dns = suffixes.map((s) => `permitted;DNS:${s}`);
  return `critical,${[...ip, ...dns].join(',')}`;
}

function makeAuthority({ dir, names, openssl, label }) {
  const constraints = constraintsFor(names);
  const conf = path.join(dir, 'ca.cnf');
  fs.writeFileSync(conf, [
    '[req]', 'distinguished_name=dn', 'prompt=no', '[dn]', `CN=${label}`, 'O=Captain',
    '[ext]',
    'basicConstraints=critical,CA:TRUE,pathlen:0',
    'keyUsage=critical,keyCertSign,cRLSign',
    'subjectKeyIdentifier=hash',
    `nameConstraints=${constraintLine(constraints)}`,
    '',
  ].join('\n'));
  try {
    execFileSync(openssl, [
      'req', '-x509', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-keyout', path.join(dir, 'ca.key.tmp'), '-out', path.join(dir, 'ca.crt.tmp'),
      '-days', String(CA_DAYS), '-sha256', '-config', conf, '-extensions', 'ext',
    ], { stdio: 'pipe' });
  } finally {
    fs.rmSync(conf, { force: true });
  }
  fs.chmodSync(path.join(dir, 'ca.key.tmp'), 0o600);
  fs.renameSync(path.join(dir, 'ca.key.tmp'), path.join(dir, 'ca.key'));
  fs.renameSync(path.join(dir, 'ca.crt.tmp'), path.join(dir, 'ca.crt'));
  fs.writeFileSync(path.join(dir, 'ca.json'), `${JSON.stringify(constraints)}\n`);
  // Anything the old authority signed is no good now.
  fs.rmSync(path.join(dir, 'server.crt'), { force: true });
}

function makeServer({ dir, names, openssl }) {
  const conf = path.join(dir, 'server.cnf');
  const alt = [...names.dns.map((d) => `DNS:${d}`), ...names.ips.map((i) => `IP:${i}`)].join(',');
  fs.writeFileSync(conf, [
    '[req]', 'distinguished_name=dn', 'prompt=no', '[dn]', 'CN=Captain', 'O=Captain',
    '[ext]',
    'basicConstraints=critical,CA:FALSE',
    'keyUsage=critical,digitalSignature',
    'extendedKeyUsage=serverAuth',
    'subjectKeyIdentifier=hash',
    'authorityKeyIdentifier=keyid',
    `subjectAltName=${alt}`,
    '',
  ].join('\n'));
  const csr = path.join(dir, 'server.csr');
  try {
    execFileSync(openssl, [
      'req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-keyout', path.join(dir, 'server.key.tmp'), '-out', csr, '-config', conf,
    ], { stdio: 'pipe' });
    execFileSync(openssl, [
      'x509', '-req', '-in', csr, '-CA', path.join(dir, 'ca.crt'), '-CAkey', path.join(dir, 'ca.key'),
      '-set_serial', `0x${crypto.randomBytes(16).toString('hex')}`, '-days', String(SERVER_DAYS), '-sha256',
      '-extfile', conf, '-extensions', 'ext', '-out', path.join(dir, 'server.crt.tmp'),
    ], { stdio: 'pipe' });
  } finally {
    fs.rmSync(conf, { force: true });
    fs.rmSync(csr, { force: true });
  }
  fs.chmodSync(path.join(dir, 'server.key.tmp'), 0o600);
  fs.renameSync(path.join(dir, 'server.key.tmp'), path.join(dir, 'server.key'));
  fs.renameSync(path.join(dir, 'server.crt.tmp'), path.join(dir, 'server.crt'));
}

const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const x509 = (pem) => { try { return pem ? new crypto.X509Certificate(pem) : null; } catch { return null; } };

/** What has to be made for these names: { authority, server } booleans. */
export function needs({ caPem, certPem, constraints, names, now = Date.now() }) {
  const ca = x509(caPem);
  const authority = !ca || !constraints || !permits(constraints, names) || Date.parse(ca.validTo) - now < 365 * DAY;
  const cert = x509(certPem);
  const server = authority || !cert || !cert.checkIssued(ca) || !sameNames(namesOf(cert), names)
    || Date.parse(cert.validTo) - now < RENEW_DAYS * DAY;
  return { authority, server };
}

/**
 * Captain's own certificate for these names, made or renewed as needed, in dir.
 * -> { key, cert (with the authority after it), caPem, made: { authority, server }, status }
 */
export function ensureCertificate({ dir, names, now = Date.now(), openssl = 'openssl', label = 'Captain local CA' }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700); // openssl writes the keys before they are made 0600
  const want = needs({
    caPem: read(path.join(dir, 'ca.crt')), certPem: read(path.join(dir, 'server.crt')),
    constraints: readConstraints(dir), names, now,
  });
  if (want.authority) makeAuthority({ dir, names, openssl, label: `${label} ${crypto.randomBytes(3).toString('hex')}` });
  if (want.server) makeServer({ dir, names, openssl });
  const caPem = read(path.join(dir, 'ca.crt'));
  const certPem = read(path.join(dir, 'server.crt'));
  return {
    key: read(path.join(dir, 'server.key')),
    cert: `${certPem.trim()}\n${caPem.trim()}\n`,
    caPem,
    made: want,
    status: statusOf({ certPem, caPem, own: false }),
  };
}

/** A certificate of your own: { key, cert, caPem: null, status }, or throws with what's wrong. */
export function ownCertificate({ certFile, keyFile }) {
  const certPem = read(certFile);
  const key = read(keyFile);
  if (!certPem) throw new Error(`HTTPS_CERT_FILE can't be read: ${certFile}`);
  if (!key) throw new Error(`HTTPS_KEY_FILE can't be read: ${keyFile}`);
  const cert = x509(certPem);
  if (!cert) throw new Error(`HTTPS_CERT_FILE isn't a PEM certificate: ${certFile}`);
  if (!cert.checkPrivateKey(crypto.createPrivateKey(key))) throw new Error('HTTPS_KEY_FILE is not the key of HTTPS_CERT_FILE');
  return { key, cert: certPem, caPem: null, status: statusOf({ certPem, caPem: null, own: true }) };
}

/** What the Settings page shows about the certificate in use. */
export function statusOf({ certPem, caPem, own }) {
  const cert = x509(certPem);
  const ca = x509(caPem);
  return {
    own,
    names: cert ? namesOf(cert) : { ips: [], dns: [] },
    validTo: cert ? new Date(cert.validTo).toISOString() : null,
    // What a device that trusts it shows: the authority's for Captain's own, else the certificate's.
    fingerprint: (ca || cert)?.fingerprint256 || null,
    authority: ca ? ca.subject.replace(/\n/g, ', ') : null,
  };
}
