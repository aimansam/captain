import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  certificateNames, constraintsFor, ensureCertificate, inRange, needs, ownCertificate, permits, RENEW_DAYS,
} from '../src/core/tls.js';
import { httpsLocation, isLoopback, listen } from '../src/http/listen.js';
import { start } from './helpers.js';

const temps = [];
const tempDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-tls-')); temps.push(d); return d; };
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });

let haveOpenssl = true;
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { haveOpenssl = false; }
const needsOpenssl = { skip: haveOpenssl ? false : 'openssl is not installed' };

test('certificate names: IPs and names from lists, localhost always in, junk dropped', () => {
  assert.deepEqual(certificateNames('192.168.0.102, casaos', 'Captain.Example.com [fd00::5] bad_name -x.lan'), {
    ips: ['127.0.0.1', '192.168.0.102', 'fd00::5'],
    dns: ['captain.example.com', 'casaos', 'localhost'],
  });
  assert.deepEqual(certificateNames(), { ips: ['127.0.0.1'], dns: ['localhost'] });
});

test('address ranges, IPv4 and IPv6', () => {
  for (const [ip, range, want] of [
    ['192.168.0.102', '192.168.0.0/16', true], ['192.169.0.1', '192.168.0.0/16', false],
    ['172.31.255.1', '172.16.0.0/12', true], ['172.32.0.1', '172.16.0.0/12', false],
    ['fd12::1', 'fc00::/7', true], ['2001:db8::1', 'fc00::/7', false], ['::1', '::1/128', true],
    ['::ffff:10.0.0.1', '::ffff:10.0.0.0/120', true], ['10.0.0.1', 'fc00::/7', false],
  ]) assert.equal(inRange(ip, range), want, `${ip} in ${range}`);
});

test('the authority is limited to private addresses, local names and the names it was made for', () => {
  const c = constraintsFor(certificateNames('203.0.113.7,casaos,captain.example.com,nas.lan'));
  assert.ok(c.ranges.includes('203.0.113.7/32'));
  assert.ok(c.suffixes.includes('casaos') && c.suffixes.includes('captain.example.com'));
  assert.ok(!c.suffixes.includes('nas.lan'), 'covered by .lan already');
  assert.equal(permits(c, certificateNames('10.1.2.3,printer.local')), true);
  assert.equal(permits(c, certificateNames('example.com')), false);
  assert.equal(permits(c, certificateNames('198.51.100.1')), false);
});

test('Captain makes its authority and certificate once, and renews or remakes them only when needed', needsOpenssl, () => {
  const dir = tempDir();
  const names = certificateNames('192.168.0.102,casaos');
  const first = ensureCertificate({ dir, names });
  assert.deepEqual(first.made, { authority: true, server: true });
  assert.deepEqual(first.status.names, { ips: ['127.0.0.1', '192.168.0.102'], dns: ['casaos', 'localhost'] });
  assert.match(first.status.fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  assert.equal(fs.statSync(path.join(dir, 'ca.key')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(dir, 'server.key')).mode & 0o777, 0o600);
  execFileSync('openssl', ['verify', '-CAfile', path.join(dir, 'ca.crt'), path.join(dir, 'server.crt')], { stdio: 'pipe' });

  assert.deepEqual(ensureCertificate({ dir, names }).made, { authority: false, server: false });

  // A new private address: a new certificate from the same authority, so devices keep trusting it.
  const moved = ensureCertificate({ dir, names: certificateNames('192.168.0.150,casaos') });
  assert.deepEqual(moved.made, { authority: false, server: true });
  assert.equal(moved.status.fingerprint, first.status.fingerprint);

  // A name the authority may not sign: a new authority.
  const outside = ensureCertificate({ dir, names: certificateNames('192.168.0.150,captain.example.com') });
  assert.deepEqual(outside.made, { authority: true, server: true });
  assert.notEqual(outside.status.fingerprint, first.status.fingerprint);

  // Close to running out: renewed.
  const validTo = Date.parse(outside.status.validTo);
  const late = needs({
    caPem: outside.caPem, certPem: fs.readFileSync(path.join(dir, 'server.crt'), 'utf8'),
    constraints: JSON.parse(fs.readFileSync(path.join(dir, 'ca.json'), 'utf8')),
    names: certificateNames('192.168.0.150,captain.example.com'), now: validTo - (RENEW_DAYS - 1) * 86_400_000,
  });
  assert.deepEqual(late, { authority: false, server: true });
});

test("the authority can't vouch for a site outside its limits", needsOpenssl, () => {
  const dir = tempDir();
  ensureCertificate({ dir, names: certificateNames('192.168.0.102') });
  const csr = path.join(dir, 'x.csr');
  execFileSync('openssl', ['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', path.join(dir, 'x.key'), '-out', csr, '-subj', '/CN=x'], { stdio: 'pipe' });
  fs.writeFileSync(path.join(dir, 'x.ext'), 'subjectAltName=DNS:example.com\n');
  execFileSync('openssl', ['x509', '-req', '-in', csr, '-CA', path.join(dir, 'ca.crt'), '-CAkey', path.join(dir, 'ca.key'),
    '-set_serial', '7', '-days', '5', '-extfile', path.join(dir, 'x.ext'), '-out', path.join(dir, 'x.crt')], { stdio: 'pipe' });
  assert.throws(() => execFileSync('openssl', ['verify', '-CAfile', path.join(dir, 'ca.crt'), path.join(dir, 'x.crt')], { stdio: 'pipe' }));
});

test('a certificate of your own is checked against its key', needsOpenssl, () => {
  const a = tempDir();
  const b = tempDir();
  ensureCertificate({ dir: a, names: certificateNames('192.168.0.102') });
  ensureCertificate({ dir: b, names: certificateNames('192.168.0.102') });
  const own = ownCertificate({ certFile: path.join(a, 'server.crt'), keyFile: path.join(a, 'server.key') });
  assert.equal(own.status.own, true);
  assert.equal(own.caPem, null);
  assert.throws(() => ownCertificate({ certFile: path.join(a, 'server.crt'), keyFile: path.join(b, 'server.key') }), /not the key/);
  assert.throws(() => ownCertificate({ certFile: path.join(a, 'nope.crt'), keyFile: path.join(a, 'server.key') }), /can't be read/);
});

test('plain HTTP is sent to the same host over https://, with only a sane host', () => {
  assert.equal(httpsLocation('192.168.0.102:8787', '/settings?x=1'), 'https://192.168.0.102:8787/settings?x=1');
  assert.equal(httpsLocation('[fd00::5]:8787', '/'), 'https://[fd00::5]:8787/');
  assert.equal(httpsLocation('casaos:8787', '//evil.example/x'), 'https://casaos:8787/');
  assert.equal(httpsLocation('evil.example/x', '/'), null);
  assert.equal(httpsLocation('', '/'), null);
  assert.equal(isLoopback('127.0.0.1'), true);
  assert.equal(isLoopback('::ffff:127.0.0.1'), true);
  assert.equal(isLoopback('::1'), true);
  assert.equal(isLoopback('192.168.0.102'), false);
});

// A non-loopback address of this machine, to reach the listener as another device would.
const outsideAddress = Object.values(os.networkInterfaces()).flat()
  .find((i) => i && i.family === 'IPv4' && !i.internal)?.address;

test('one port: HTTPS is served, plain HTTP from outside is redirected, from inside served', needsOpenssl, async () => {
  const dir = tempDir();
  const cert = ensureCertificate({ dir, names: certificateNames(outsideAddress || '') });
  const app = express();
  app.get('/healthz', (_req, res) => res.json({ ok: true, secure: _req.secure }));
  const { server, setCertificate } = await listen({ app, port: 0, tls: cert, host: '0.0.0.0', firstByteMs: 300 });
  const port = server.address().port;
  try {
    const viaHttps = await new Promise((resolve, reject) => {
      https.get({ host: '127.0.0.1', port, path: '/healthz', ca: cert.caPem, servername: 'localhost' }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => resolve(JSON.parse(body)));
      }).on('error', reject);
    });
    assert.deepEqual(viaHttps, { ok: true, secure: true });

    const inside = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(inside.status, 200);

    if (outsideAddress) {
      const outside = await fetch(`http://${outsideAddress}:${port}/settings`, { redirect: 'manual' });
      assert.equal(outside.status, 308);
      assert.equal(outside.headers.get('location'), `https://${outsideAddress}:${port}/settings`);
    }

    // A connection that never says anything is closed, not kept open.
    const idle = net.connect(port, '127.0.0.1');
    const closedAfter = await new Promise((resolve) => {
      const t0 = Date.now();
      idle.on('close', () => resolve(Date.now() - t0));
      idle.resume();
    });
    assert.ok(closedAfter >= 250 && closedAfter < 5000, `closed after ${closedAfter} ms`);

    // A renewed certificate is used for new connections without a restart.
    const next = ensureCertificate({ dir, names: certificateNames(outsideAddress || '', 'renewed.lan') });
    setCertificate(next);
    const seen = await new Promise((resolve, reject) => {
      const req = https.get({ host: '127.0.0.1', port, path: '/healthz', ca: next.caPem, servername: 'renewed.lan' }, (res) => {
        resolve(res.socket.getPeerCertificate().subjectaltname);
        res.resume();
      });
      req.on('error', reject);
    });
    assert.match(seen, /DNS:renewed\.lan/);
  } finally {
    server.close();
  }
});

test("Captain's authority can be downloaded without signing in; the status is on the Settings page", async () => {
  const pem = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
  const status = { on: true, download: true, own: false, names: { ips: ['127.0.0.1'], dns: ['localhost'] }, fingerprint: 'AA:BB' };
  const t = await start({ tls: { info: () => status, caPem: () => pem } });
  try {
    const ca = await t.call('/api/https/ca.crt', { auth: false });
    assert.equal(ca.status, 200);
    assert.equal(ca.text, pem);
    assert.match(ca.headers.get('content-disposition'), /captain-ca\.crt/);
    await t.login();
    const s = await t.call('/api/settings');
    assert.deepEqual(s.json.tls, status);
  } finally {
    await t.close();
  }
  const none = await start();
  try {
    assert.equal((await none.call('/api/https/ca.crt', { auth: false })).status, 404);
    await none.login();
    assert.deepEqual((await none.call('/api/settings')).json.tls, { on: false });
  } finally {
    await none.close();
  }
});

test('a fingerprint is the SHA-256 of the authority', needsOpenssl, () => {
  const dir = tempDir();
  const c = ensureCertificate({ dir, names: certificateNames('10.0.0.5') });
  const der = new crypto.X509Certificate(c.caPem).raw;
  const hex = crypto.createHash('sha256').update(der).digest('hex').toUpperCase().match(/../g).join(':');
  assert.equal(c.status.fingerprint, hex);
});

test('a connection that never finishes its request is closed, over HTTPS and plain HTTP', needsOpenssl, async () => {
  const cert = ensureCertificate({ dir: tempDir(), names: certificateNames('') });
  const app = express();
  app.get('/', (_req, res) => res.send('ok'));
  const { server } = await listen({ app, port: 0, tls: cert, host: '127.0.0.1', headersMs: 400, checkMs: 100 });
  const port = server.address().port;
  const closed = (socket, start) => new Promise((resolve) => {
    const giveUp = setTimeout(() => { socket.destroy(); resolve(false); }, 5000);
    socket.on('error', () => {});
    socket.on('close', () => { clearTimeout(giveUp); resolve(true); });
    socket.resume();
    socket.write(start);
  });
  try {
    const secure = await new Promise((resolve, reject) => {
      const s = tls.connect({ port, host: '127.0.0.1', ca: cert.caPem, servername: 'localhost' }, () => resolve(s));
      s.on('error', reject);
    });
    const half = 'GET / HTTP/1.1\r\nHost: x\r\nX-Slow: ';
    assert.deepEqual(await Promise.all([
      closed(secure, half), closed(net.connect(port, '127.0.0.1'), half),
      closed(net.connect(port, '127.0.0.1'), Buffer.from([0x16, 0x03])), // a TLS handshake that stops
    ]), [true, true, true]);
  } finally {
    server.close();
  }
});
