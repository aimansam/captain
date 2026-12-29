import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanError, createScanner, defaultArgs, parseTrivy, validImageId, validRef } from '../src/security/scanner.js';
import { readState, writeState } from '../src/core/db.js';

const ID = `sha256:${'a'.repeat(64)}`;
const ID2 = `sha256:${'b'.repeat(64)}`;

const trivyReport = {
  Results: [
    { Vulnerabilities: [
      { VulnerabilityID: 'CVE-1', PkgName: 'openssl', InstalledVersion: '1.0', FixedVersion: '1.1', Severity: 'HIGH', Title: 'a' },
      { VulnerabilityID: 'CVE-2', PkgName: 'zlib', InstalledVersion: '1.2', Severity: 'CRITICAL', Title: 'b' },
      { VulnerabilityID: 'CVE-3', PkgName: 'curl', InstalledVersion: '7', FixedVersion: '8', Severity: 'LOW' },
      { VulnerabilityID: 'CVE-1', PkgName: 'openssl', InstalledVersion: '1.0', FixedVersion: '1.1', Severity: 'HIGH' },
    ] },
    { Vulnerabilities: [{ VulnerabilityID: 'CVE-4', PkgName: 'x', InstalledVersion: '1', Severity: 'WEIRD' }] },
    { Target: 'no vulns here' },
  ],
};

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'captain-scan-'));

// Fake "trivy": a node one-liner that prints the given report (or fails) instead of scanning.
const fake = (script, dataDir = tmp()) => createScanner({
  bin: process.execPath, buildArgs: () => ['-e', script], dataDir, timeoutMs: 5000,
});
const json = (o) => `console.log(${JSON.stringify(JSON.stringify(o))})`;

test('scanner skips pip vendor SBOM and npm bundled dependencies', () => {
  const args = defaultArgs('acme/app:1');
  const i = args.indexOf('--skip-files');
  assert.ok(i >= 0);
  assert.equal(args[i + 1], '**/pip/_vendor/bom.cdx.json');
  const j = args.indexOf('--skip-dirs');
  assert.ok(j >= 0);
  assert.equal(args[j + 1], '**/node_modules/npm');
  assert.ok(args.includes('**/.cache/Cypress'));
  assert.equal(args.at(-1), 'acme/app:1');
});

test('cached scans from an older scanner version are discarded so images rescan', async () => {
  const dir = tmp();
  const s = fake(json(trivyReport), dir);
  s.scan(ID);
  await s.idle();
  const saved = readState(dir, 'scan-results.json');
  assert.equal(saved.length, 1);
  delete saved[0].scanVersion;
  writeState(dir, 'scan-results.json', saved);
  const s2 = fake(json(trivyReport), dir);
  assert.equal(s2.summary(ID).status, 'never');
});

test('parseTrivy reads the image Node runtime version from Trivy metadata', () => {
  const r = parseTrivy({
    Metadata: { ImageConfig: { config: { Env: ['PATH=/usr/bin', 'NODE_VERSION=16.13.1'] } } },
    Results: [],
  });
  assert.equal(r.nodeVersion, '16.13.1');
});

test('parseTrivy only counts actionable fixes (not Go binaries or old Node apps)', () => {
  const go = parseTrivy({
    Results: [{ Class: 'lang-pkgs', Type: 'gobinary', Target: 'usr/local/bin/app', Vulnerabilities: [
      { VulnerabilityID: 'CVE-1', PkgName: 'stdlib', InstalledVersion: '1.20', FixedVersion: '1.27', Severity: 'HIGH' },
    ] }],
  });
  assert.equal(go.packages[0].actionable, false);
  assert.equal(go.fixable, 0);
  const oldNode = parseTrivy({
    Metadata: { ImageConfig: { config: { Env: ['NODE_VERSION=16.13.1'] } } },
    Results: [{ Class: 'lang-pkgs', Type: 'node-pkg', Target: 'Node.js', Vulnerabilities: [
      { VulnerabilityID: 'CVE-2', PkgName: 'tar', InstalledVersion: '6.2.1', FixedVersion: '8.0.2', Severity: 'HIGH', PkgPath: 'app/node_modules/tar/package.json' },
    ] }],
  });
  assert.equal(oldNode.packages[0].actionable, false);
  assert.equal(oldNode.fixable, 0);
  const modern = parseTrivy({
    Metadata: { ImageConfig: { config: { Env: ['NODE_VERSION=22.23.5'] } } },
    Results: [{ Class: 'lang-pkgs', Type: 'node-pkg', Target: 'Node.js', Vulnerabilities: [
      { VulnerabilityID: 'CVE-3', PkgName: 'tar', InstalledVersion: '7.5.24', FixedVersion: '8.0.2', Severity: 'HIGH', PkgPath: 'app/node_modules/tar/package.json' },
    ] }],
  });
  assert.equal(modern.packages[0].actionable, true);
  assert.equal(modern.fixable, 1);
});

test('parseTrivy keeps the package path for app findings', () => {
  const r = parseTrivy({
    Results: [
      { Target: 'Node.js', Class: 'lang-pkgs', Type: 'node-pkg', Vulnerabilities: [
        { VulnerabilityID: 'CVE-1', PkgName: 'tar', InstalledVersion: '7.5.22', FixedVersion: '8.0.2', Severity: 'HIGH', PkgPath: 'usr/local/lib/node_modules/npm/node_modules/tar/package.json' },
      ] },
      { Target: 'Node.js', Class: 'lang-pkgs', Type: 'node-pkg', Vulnerabilities: [
        { VulnerabilityID: 'CVE-2', PkgName: 'tar', InstalledVersion: '7.5.24', FixedVersion: '8.0.2', Severity: 'HIGH', PkgPath: 'app/node_modules/pacote/node_modules/tar/package.json' },
      ] },
    ],
  });
  assert.deepEqual(r.vulns.map((v) => v.target), [
    'usr/local/lib/node_modules/npm/node_modules/tar/package.json',
    'app/node_modules/pacote/node_modules/tar/package.json',
  ]);
  assert.equal(r.total, 2, 'different install paths are separate findings');
});

test('image ids must be full sha256 digests', () => {
  assert.ok(validImageId(ID));
  for (const bad of ['', 'nginx', 'sha256:abc', `sha256:${'g'.repeat(64)}`, `--help`, `${ID} --x`, null, 5]) {
    assert.ok(!validImageId(bad), String(bad));
  }
});

test('parseTrivy counts, de-duplicates, sorts and tolerates unknown severities', () => {
  const r = parseTrivy(trivyReport);
  assert.equal(r.total, 4);
  assert.deepEqual(r.counts, { critical: 1, high: 1, medium: 0, low: 1, unknown: 1 });
  assert.equal(r.fixable, 2);
  assert.deepEqual(r.vulns.map((v) => v.id), ['CVE-2', 'CVE-1', 'CVE-3', 'CVE-4']);
  assert.equal(r.vulns[3].severity, 'UNKNOWN');
  assert.deepEqual(parseTrivy({}).counts, { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 });
});

test('parseTrivy caps the stored list but not the counts', () => {
  const many = { Results: [{ Vulnerabilities: Array.from({ length: 700 }, (_, i) => (
    { VulnerabilityID: `CVE-${i}`, PkgName: 'p', InstalledVersion: '1', Severity: 'LOW' })) }] };
  const r = parseTrivy(many);
  assert.equal(r.total, 700);
  assert.equal(r.vulns.length, 500);
});

test('package fixes cover findings past the stored-vuln cap', () => {
  const many = Array.from({ length: 520 }, (_, i) => ({
    VulnerabilityID: `CVE-${i}`, PkgName: `pkg-${i}`, InstalledVersion: '1', FixedVersion: '2', Severity: 'CRITICAL',
  }));
  many.push({ VulnerabilityID: 'CVE-Z', PkgName: 'zlib', InstalledVersion: '1', FixedVersion: '2.0', Severity: 'LOW' });
  const r = parseTrivy({ Results: [{ Vulnerabilities: many }] });
  assert.equal(r.vulns.length, 500);
  assert.ok(!r.vulns.some((v) => v.pkg === 'zlib'), 'zlib is past the stored cap');
  assert.ok(r.packages.some((p) => p.pkg === 'zlib' && p.fixedIn === '2.0'), 'but still listed as a package fix');
});

test('a scan runs, stores the parsed report and persists it', async () => {
  const dir = tmp();
  const s = fake(json(trivyReport), dir);
  assert.equal(s.scan(ID), true);
  assert.equal(s.summary(ID).status, 'scanning', 'the first scan starts right away');
  await s.idle();
  const sum = s.summary(ID);
  assert.equal(sum.status, 'done');
  assert.equal(sum.counts.critical, 1);
  assert.equal(sum.vulns, undefined, 'summary omits the CVE list');
  assert.equal(s.detail(ID).vulns.length, 4);

  const reloaded = fake(json(trivyReport), dir);
  assert.equal(reloaded.summary(ID).status, 'done');
  assert.equal(reloaded.detail(ID).vulns.length, 4);
});

test('the same image is not queued twice while pending', async () => {
  const s = fake('setTimeout(()=>console.log("{}"), 150)');
  assert.equal(s.scan(ID), true);
  assert.equal(s.scan(ID), false);
  await s.idle();
  assert.equal(s.scan(ID), true, 'can be rescanned once finished');
  await s.idle();
});

test('the first scan runs alone until the database is ready', async () => {
  const dir = tmp();
  const log = path.join(dir, 'order.log');
  const s = createScanner({
    bin: process.execPath, dataDir: dir, timeoutMs: 5000,
    buildArgs: (id) => ['-e', `const f=require('fs');f.appendFileSync(${JSON.stringify(log)},'start ${id.slice(7, 8)}\\n');setTimeout(()=>{f.appendFileSync(${JSON.stringify(log)},'end ${id.slice(7, 8)}\\n');console.log('{}')},120)`],
  });
  s.scan(ID);
  s.scan(ID2);
  assert.equal(s.summary(ID2).status, 'queued', 'the second waits until the first scan has downloaded the database');
  assert.deepEqual(s.busy(), { queued: 1, scanning: true });
  await s.idle();
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['start a', 'end a', 'start b', 'end b']);
});

test('scans run one at a time so Trivy cache locks do not collide', async () => {
  const dir = tmp();
  const log = path.join(dir, 'order.log');
  const script = (id) => `const f=require('fs');f.appendFileSync(${JSON.stringify(log)},'start ${id.slice(7, 8)}\\n');setTimeout(()=>{f.appendFileSync(${JSON.stringify(log)},'end ${id.slice(7, 8)}\\n');console.log('{}')},120)`;
  const s = createScanner({
    bin: process.execPath, dataDir: dir, timeoutMs: 5000,
    buildArgs: (id) => ['-e', script(id)],
  });
  s.scan(ID); // first scan runs alone (downloads the database)
  await s.idle();
  fs.writeFileSync(log, '');
  s.scan(ID);
  s.scan(ID2);
  assert.equal(s.summary(ID).status, 'scanning');
  assert.equal(s.summary(ID2).status, 'queued', 'the second waits for the first scan to release the cache');
  await s.idle();
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['start a', 'end a', 'start b', 'end b']);
});

test('cache lock errors are retried instead of becoming scan errors', async () => {
  const dir = tmp();
  const marker = path.join(dir, 'tried');
  const script = `const fs=require('fs'); if (!fs.existsSync(${JSON.stringify(marker)})) { fs.writeFileSync(${JSON.stringify(marker)},'1'); console.error('FATAL image scan error: unable to initialize cache: cache may be in use by another process: timeout'); process.exit(2); } ${json(trivyReport)}`;
  const s = fake(script, dir);
  s.scan(ID);
  await s.idle();
  assert.equal(s.summary(ID).status, 'done');
});

test('failures become an error with the scanner message', async () => {
  const s = fake('console.error("FATAL db download failed"); process.exit(2)');
  s.scan(ID);
  await s.idle();
  assert.equal(s.summary(ID).status, 'error');
  assert.match(s.summary(ID).error, /db download failed/);
});

test('garbage output and a missing binary are reported cleanly', async () => {
  const garbage = fake('console.log("not json")');
  garbage.scan(ID);
  await garbage.idle();
  assert.equal(garbage.summary(ID).error, 'could not read scanner output');

  const missing = createScanner({ bin: 'definitely-not-trivy', buildArgs: () => [], dataDir: tmp() });
  missing.scan(ID);
  await missing.idle();
  assert.match(missing.summary(ID).error, /could not start/);
  assert.deepEqual(await missing.info(), { available: false });
});

test('invalid image ids are rejected before anything runs', () => {
  const s = fake('console.log("{}")');
  assert.throws(() => s.scan('nginx:latest'), /bad image id/);
  assert.throws(() => s.scan(`${ID}; rm -rf /`), /bad image id/);
});

test('the scanner process does not inherit Captain secrets', async () => {
  process.env.ADMIN_PASSWORD = 'super-secret-value';
  process.env.SESSION_SECRET = 'another-secret';
  const s = fake('console.log(JSON.stringify({Results:[{Vulnerabilities:[{VulnerabilityID:"ENV",PkgName:String(process.env.ADMIN_PASSWORD)+String(process.env.SESSION_SECRET),InstalledVersion:"1",Severity:"LOW"}]}]}))');
  s.scan(ID);
  await s.idle();
  assert.equal(s.detail(ID).vulns[0].pkg, 'undefinedundefined');
  delete process.env.ADMIN_PASSWORD;
  delete process.env.SESSION_SECRET;
});

test('info reports the version and database date', async () => {
  const s = createScanner({
    bin: process.execPath, dataDir: tmp(),
    buildArgs: () => [],
  });
  // process.execPath --version prints "v22..." (no Version: field), so info() is available without details
  const info = await s.info();
  assert.equal(info.available, true);
});

test('stale results are forgotten when an image is no longer in use', async () => {
  const s = fake('console.log("{}")');
  s.scan(ID);
  s.scan(ID2);
  await s.idle();
  s.forget(new Set([ID]));
  assert.equal(s.summary(ID).status, 'done');
  assert.equal(s.summary(ID2).status, 'never');
});

test('cleanError keeps the fatal message and drops log noise', () => {
  const stderr = [
    '2026-11-12T17:04:45Z\tINFO\t[vulndb] Downloading artifact...\trepo="x"',
    '2026-11-12T17:04:45Z\tFATAL\tFatal error\trun error: init error: failed to download vulnerability DB',
  ].join('\n');
  assert.equal(cleanError(stderr), 'init error: failed to download vulnerability DB');
  assert.equal(cleanError('plain failure'), 'plain failure');
  assert.equal(cleanError(''), '');
});

// A fake scanner whose report is read from a file at each run, so a test can change it between scans.
const fromFile = (file, dataDir = tmp(), calls = []) => createScanner({
  bin: process.execPath,
  buildArgs: (target, opts = {}) => {
    calls.push([target, opts]);
    return ['-e', `process.stdout.write(require('fs').readFileSync(${JSON.stringify(file)}))`];
  },
  dataDir, timeoutMs: 5000,
});
const report = (ids, extra = {}) => ({
  ...extra,
  Results: [{ Vulnerabilities: ids.map(([id, sev]) => ({ VulnerabilityID: id, PkgName: 'openssl', InstalledVersion: '1', FixedVersion: '2', Severity: sev })) }],
});

test('results keep every finding as a key and the base OS', () => {
  const r = parseTrivy(report([['CVE-1', 'HIGH']], { Metadata: { OS: { Family: 'alpine', Name: '3.18.4', EOSL: true } } }));
  assert.deepEqual(r.keys, ['CVE-1|openssl|H']);
  assert.deepEqual(r.os, { family: 'alpine', name: '3.18.4', eosl: true });
  assert.equal(parseTrivy({}).os, null);
});

test('a later scan of the same containers says what was fixed and what is new, across restarts', async () => {
  const dir = tmp();
  const file = path.join(dir, 'report.json');
  fs.writeFileSync(file, JSON.stringify(report([['CVE-1', 'CRITICAL'], ['CVE-2', 'HIGH']])));
  const s = fromFile(file, dir);
  s.scan(ID, { lineage: ['web'] });
  await s.idle();
  assert.equal(s.summary(ID).changes, null, 'nothing to compare the first scan with');
  assert.equal(s.summary(ID).keys, undefined, 'summary omits the keys');

  // The container is updated to a new image: one finding fixed, one new.
  fs.writeFileSync(file, JSON.stringify(report([['CVE-2', 'HIGH'], ['CVE-3', 'LOW']])));
  const again = fromFile(file, dir);
  again.scan(ID2, { lineage: ['web'] });
  await again.idle();
  const ch = again.summary(ID2).changes;
  assert.equal(ch.previousImageId, ID);
  assert.equal(ch.sameImage, false);
  assert.deepEqual([ch.fixed.total, ch.fixed.critical, ch.added.total, ch.added.low, ch.remaining], [1, 1, 1, 1, 1]);
  const history = readState(dir, 'scan-history.json');
  assert.deepEqual(Object.keys(history.snapshots), [ID2], 'snapshots no container uses are pruned');

  // Images scanned without containers are not tracked.
  again.scan(ID, {});
  await again.idle();
  assert.equal(again.summary(ID).changes, null);
});

test('a pending scan picks up container lineage when an image is switched in', async () => {
  const dir = tmp();
  const file = path.join(dir, 'report.json');
  fs.writeFileSync(file, JSON.stringify(report([['CVE-1', 'CRITICAL'], ['CVE-2', 'HIGH']])));
  const script = `setTimeout(()=>process.stdout.write(require('fs').readFileSync(${JSON.stringify(file)})), 100)`;
  const s = createScanner({ bin: process.execPath, buildArgs: () => ['-e', script], dataDir: dir, timeoutMs: 5000 });
  s.scan(ID, { lineage: ['web'] });
  await s.idle();

  fs.writeFileSync(file, JSON.stringify(report([['CVE-2', 'HIGH'], ['CVE-3', 'LOW']])));
  assert.equal(s.scan(ID2), true, 'the patched copy is scanned before it is in use');
  assert.equal(s.scan(ID2, { lineage: ['web'] }), false, 'switching it in adds the container lineage');
  await s.idle();
  const ch = s.summary(ID2).changes;
  assert.equal(ch.previousImageId, ID);
  assert.deepEqual([ch.fixed.total, ch.added.total], [1, 1]);
});

test('update candidates are scanned from their registry, not from Docker', async () => {
  const dir = tmp();
  const file = path.join(dir, 'report.json');
  fs.writeFileSync(file, JSON.stringify(report([['CVE-1', 'HIGH']])));
  const calls = [];
  const s = fromFile(file, dir, calls);
  assert.equal(s.scanRef('nginx:1.27.3'), true);
  assert.equal(s.scanRef('nginx:1.27.3'), false, 'not queued twice');
  await s.idle();
  assert.deepEqual(calls, [['nginx:1.27.3', { remote: true }]]);
  assert.equal(s.refResult('nginx:1.27.3').status, 'done');
  assert.deepEqual(s.refResult('nginx:1.27.3').keys, ['CVE-1|openssl|H']);
  assert.equal(fs.existsSync(path.join(dir, 'scan-results.json')), false, 'candidate results are not stored as image results');
  assert.throws(() => s.scanRef('--server=http://evil'), /bad image reference/);
});

test('image references for registry scans can never be an option', () => {
  for (const ok of ['nginx', 'nginx:1.27-alpine', 'ghcr.io/aimansam/captain:0.3.0', `redis@sha256:${'a'.repeat(64)}`, 'localhost:5000/app:dev']) {
    assert.ok(validRef(ok), ok);
  }
  for (const bad of ['', '-x', '--help', 'Nginx', 'a b', 'a;b', '../x', 'x/../y', 'a'.repeat(300), null]) {
    assert.ok(!validRef(bad), String(bad));
  }
});

test('saved scans get their upgrade commands written again, so an unsafe one is never run', () => {
  const dir = tmp();
  const imageId = `sha256:${'a'.repeat(64)}`;
  const saved = (pkg, target) => ({ kind: 'app', type: 'composer-vendor', pkg, target, fixedIn: '2.0.0', actionable: true, upgrade: { manager: 'composer', command: 'old; id' } });
  const { scanVersion } = parseTrivy({ Results: [] });
  writeState(dir, 'scan-results.json', [{ imageId, scanVersion, status: 'done', packages: [
    saved('a/ok', 'app/vendor/composer/installed.json'), saved('a/bad', 'app\nUSER root/vendor/composer/installed.json'),
  ] }]);
  const [ok, bad] = fake('', dir).detail(imageId).packages;
  assert.equal(ok.upgrade.command, 'composer update a/ok --no-interaction --working-dir=/app');
  assert.equal(ok.actionable, true);
  assert.equal(bad.upgrade.command, null);
  assert.equal(bad.actionable, false);
});
