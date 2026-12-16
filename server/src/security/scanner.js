import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { diffScans, packageFixes, vulnKey } from './remedy.js';

const IMAGE_ID_RE = /^sha256:[0-9a-f]{64}$/;
const SEVERITY_RANK = { CRITICAL: 5, HIGH: 4, MEDIUM: 3, LOW: 2, UNKNOWN: 1 };
const MAX_VULNS = 500;
const MAX_STDOUT = 64 * 1024 * 1024;
const TIMEOUT_MS = 15 * 60 * 1000;

export const validImageId = (id) => typeof id === 'string' && IMAGE_ID_RE.test(id);
// An image reference to scan from its registry: name[:tag][@sha256:…], never an option.
const REF_RE = /^[a-z0-9][a-z0-9._/:-]{0,250}(@sha256:[0-9a-f]{64})?$/;
export const validRef = (ref) => typeof ref === 'string' && REF_RE.test(ref) && !ref.includes('..');

const PLATFORM = { x64: 'linux/amd64', arm64: 'linux/arm64', arm: 'linux/arm/v7' }[process.arch] || null;

const emptyCounts = () => ({ critical: 0, high: 0, medium: 0, low: 0, unknown: 0 });

/** Turn Trivy's JSON report into counts plus a capped, severity-sorted list. */
export function parseTrivy(report) {
  const seen = new Set();
  const vulns = [];
  for (const result of report?.Results || []) {
    // OS packages (apk/apt/rpm) can be upgraded in the image; app libraries (npm, pip, Go
    // binaries, jars) only by whoever builds the app.
    const kind = result.Class === 'os-pkgs' ? 'os' : 'app';
    for (const v of result.Vulnerabilities || []) {
      const key = `${v.VulnerabilityID}|${v.PkgName}|${v.InstalledVersion}`;
      if (seen.has(key)) continue;
      seen.add(key);
      vulns.push({
        id: v.VulnerabilityID,
        pkg: v.PkgName,
        installed: v.InstalledVersion || '',
        fixed: v.FixedVersion || '',
        severity: SEVERITY_RANK[v.Severity] ? v.Severity : 'UNKNOWN',
        title: v.Title || '',
        kind,
        type: result.Type || '',
        ...(kind === 'app' && result.Target ? { target: String(result.Target).slice(0, 200) } : {}),
      });
    }
  }
  const counts = emptyCounts();
  const fixableCounts = emptyCounts();
  const byKind = { os: { total: 0, fixable: 0 }, app: { total: 0, fixable: 0 } };
  for (const v of vulns) {
    counts[v.severity.toLowerCase()] += 1;
    byKind[v.kind].total += 1;
    if (v.fixed) {
      fixableCounts[v.severity.toLowerCase()] += 1;
      byKind[v.kind].fixable += 1;
    }
  }
  const osInfo = report?.Metadata?.OS;
  vulns.sort((a, b) =>
    SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || Number(Boolean(b.fixed)) - Number(Boolean(a.fixed)));
  return {
    counts,
    total: vulns.length,
    fixable: vulns.filter((v) => v.fixed).length,
    fixableCounts,
    byKind,
    // Every finding as a short key, to compare scans; the full rows are capped.
    keys: vulns.map(vulnKey),
    os: osInfo?.Family ? { family: osInfo.Family, name: osInfo.Name || '', eosl: Boolean(osInfo.EOSL) } : null,
    vulns: vulns.slice(0, MAX_VULNS),
    // Package fixes come from all findings, not the capped list, so big images don't lose fixes.
    packages: packageFixes(vulns),
  };
}

// Prefer Trivy's own FATAL/ERROR line, without its timestamp and level prefix.
export function cleanError(stderr) {
  const lines = stderr.trim().split('\n').filter(Boolean);
  const hit = [...lines].reverse().find((l) => /\t(FATAL|ERROR)\t/.test(l) || /\s(FATAL|ERROR)\s/.test(l));
  const line = hit || lines.slice(-1)[0] || '';
  return line.replace(/^\S+\s+(FATAL|ERROR)\s+(Fatal error\s+)?/, '').replace(/^run error:\s*/, '').trim();
}

// Local images are read through Docker; candidates for an update straight from their registry.
const defaultArgs = (target, { remote = false } = {}) => [
  'image', '--format', 'json', '--scanners', 'vuln', '--no-progress',
  ...(remote ? ['--image-src', 'remote', ...(PLATFORM ? ['--platform', PLATFORM] : [])] : ['--image-src', 'docker']),
  target,
];

// Minimal environment: nothing from Captain's own configuration reaches the scanner.
const scanEnv = (dataDir) => ({
  PATH: process.env.PATH,
  HOME: '/tmp',
  DOCKER_HOST: `unix://${process.env.DOCKER_SOCKET || '/var/run/docker.sock'}`,
  TRIVY_CACHE_DIR: path.join(dataDir, 'trivy'),
  ...(process.env.TRIVY_DB_REPOSITORY ? { TRIVY_DB_REPOSITORY: process.env.TRIVY_DB_REPOSITORY } : {}),
  ...(process.env.TRIVY_JAVA_DB_REPOSITORY ? { TRIVY_JAVA_DB_REPOSITORY: process.env.TRIVY_JAVA_DB_REPOSITORY } : {}),
});

export function createScanner({
  bin = 'trivy',
  buildArgs = defaultArgs,
  dataDir = process.env.DATA_DIR || '/data',
  timeoutMs = TIMEOUT_MS,
} = {}) {
  const resultsFile = path.join(dataDir, 'scan-results.json');
  const historyFile = path.join(dataDir, 'scan-history.json');
  const results = new Map(); // imageId -> result of the image Docker has
  const refs = new Map(); // image reference -> result of a registry scan (update candidates)
  const queue = []; // { kind: 'image', id, lineage } | { kind: 'ref', ref }
  const activeJobs = new Map(); // imageId -> the job currently scanning it
  // Run a couple of scans at once, but only one until the vulnerability database is there (after
  // the first scan), so parallel scans don't all try to download it together.
  const CONCURRENCY = 2;
  let active = 0;
  let dbReady = false;
  let infoCache = null;
  // Which image each container ran at its last scan, and that scan's findings, so a later scan
  // (a rescan, or the new image after an update) can say what was fixed and what is new.
  let history = { containers: {}, snapshots: {} };

  try {
    const saved = JSON.parse(fs.readFileSync(resultsFile, 'utf8'));
    for (const r of saved) if (validImageId(r.imageId)) results.set(r.imageId, r);
  } catch { /* no saved results yet */ }
  try {
    const h = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
    if (h && typeof h.containers === 'object' && typeof h.snapshots === 'object') history = h;
  } catch { /* no history yet */ }
  dbReady = [...results.values()].some((r) => r.status === 'done');

  const write = (file, data) => {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(data));
      fs.renameSync(`${file}.tmp`, file);
    } catch { /* read-only or missing volume: results stay in memory */ }
  };
  const persist = () => {
    write(resultsFile, [...results.values()].filter((r) => r.status === 'done' || r.status === 'error'));
  };

  const track = (imageId, lineage, keys, at) => {
    if (!lineage?.length) return null;
    const prevId = lineage.map((n) => history.containers[n]).find((id) => history.snapshots[id]);
    const prev = prevId && history.snapshots[prevId];
    const changes = prev
      ? { since: prev.at, previousImageId: prevId, sameImage: prevId === imageId, ...diffScans(prev.keys, keys) }
      : null;
    history.snapshots[imageId] = { at, keys };
    for (const n of lineage) history.containers[n] = imageId;
    const used = new Set(Object.values(history.containers));
    for (const id of Object.keys(history.snapshots)) if (!used.has(id)) delete history.snapshots[id];
    write(historyFile, history);
    return changes;
  };

  const run = (job, entry) => new Promise((resolve) => {
    let out = '';
    let err = '';
    let overflow = false;
    const args = job.kind === 'ref' ? buildArgs(job.ref, { remote: true }) : buildArgs(job.id);
    const child = spawn(bin, args, { env: scanEnv(dataDir), stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { err += '\nscan timed out'; child.kill('SIGKILL'); }, timeoutMs);

    child.stdout.on('data', (d) => {
      entry.phase = 'scanning';
      if (out.length + d.length > MAX_STDOUT) { overflow = true; return; }
      out += d;
    });
    child.stderr.on('data', (d) => {
      err = (err + d).slice(-4000);
      if (/vulnerability db|db update|downloading/i.test(String(d))) entry.phase = 'updating-db';
    });
    child.on('error', (e) => { clearTimeout(timer); resolve({ error: `could not start ${bin}: ${e.message}` }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        return resolve({ error: cleanError(err) || `scanner exited with code ${code}` });
      }
      if (overflow) return resolve({ error: 'scanner output too large' });
      try {
        resolve({ report: parseTrivy(JSON.parse(out)) });
      } catch {
        resolve({ error: 'could not read scanner output' });
      }
    });
  });

  const finish = (job, entry, { report, error }) => {
    entry.phase = null;
    entry.scannedAt = Date.now();
    if (error) {
      Object.assign(entry, { status: 'error', error });
    } else {
      dbReady = true;
      Object.assign(entry, report, { status: 'done', error: null });
      if (job.kind === 'image') entry.changes = track(job.id, job.lineage, report.keys, entry.scannedAt);
    }
    if (job.kind === 'image') persist();
  };

  const pump = () => {
    const limit = dbReady ? CONCURRENCY : 1;
    while (active < limit && queue.length) {
      const job = queue.shift();
      const entry = job.kind === 'ref' ? refs.get(job.ref) : results.get(job.id);
      entry.status = 'scanning';
      entry.phase = 'scanning';
      if (job.kind === 'image') activeJobs.set(job.id, job);
      active += 1;
      run(job, entry)
        .then((result) => finish(job, entry, result))
        .catch(() => {})
        .finally(() => {
          if (job.kind === 'image') activeJobs.delete(job.id);
          active -= 1;
          pump();
        });
    }
  };

  const pending = (e) => e && (e.status === 'queued' || e.status === 'scanning');

  return {
    /**
     * Queue one image. `lineage`: names of the containers using it, to compare with their last scan.
     * Returns false if it is already queued or scanning.
     */
    scan(imageId, { lineage = [] } = {}) {
      if (!validImageId(imageId)) throw Object.assign(new Error('bad image id'), { status: 400 });
      const current = results.get(imageId);
      if (pending(current)) {
        // An image scanned before it came into use (a patched copy) gets its containers' names
        // when it is switched in, so Changes can compare it with what they ran before.
        if (lineage?.length) {
          const job = queue.find((j) => j.kind === 'image' && j.id === imageId) || activeJobs.get(imageId);
          if (job) job.lineage = [...lineage].sort();
        }
        return false;
      }
      results.set(imageId, {
        ...(current || {}), imageId, status: 'queued', phase: null, error: null,
      });
      queue.push({ kind: 'image', id: imageId, lineage: [...lineage].sort() });
      pump();
      return true;
    },
    /** Queue a scan of an image reference straight from its registry, without pulling it. */
    scanRef(ref) {
      if (!validRef(ref)) throw Object.assign(new Error('bad image reference'), { status: 400 });
      if (pending(refs.get(ref))) return false;
      refs.delete(ref);
      refs.set(ref, { ref, status: 'queued', phase: null, error: null });
      while (refs.size > 50) refs.delete(refs.keys().next().value);
      queue.push({ kind: 'ref', ref });
      pump();
      return true;
    },
    summary(imageId) {
      const { vulns, keys, ...rest } = results.get(imageId) || { status: 'never' };
      return rest;
    },
    /** Per-image scan state for polling progress without listing Docker again. */
    progress() {
      const out = {};
      for (const [id, r] of results) {
        const { vulns, keys, ...rest } = r;
        out[id] = rest;
      }
      return out;
    },
    detail: (imageId) => results.get(imageId) || null,
    refResult: (ref) => refs.get(ref) || null,
    forget(validIds) {
      const queued = new Set(queue.map((j) => j.id));
      for (const id of results.keys()) if (!validIds.has(id) && !queued.has(id)) results.delete(id);
    },
    busy: () => ({ queued: queue.length, scanning: active > 0 }),
    idle: async () => { while (active > 0 || queue.length) await new Promise((r) => setTimeout(r, 20)); },

    /** Trivy version and vulnerability DB date, or { available: false }. */
    async info() {
      if (infoCache && Date.now() - infoCache.at < 60_000) return infoCache.value;
      const value = await new Promise((resolve) => {
        let out = '';
        const child = spawn(bin, ['--version'], { env: scanEnv(dataDir), stdio: ['ignore', 'pipe', 'ignore'] });
        child.stdout.on('data', (d) => { out += d; });
        child.on('error', () => resolve({ available: false }));
        child.on('close', (code) => {
          if (code !== 0) return resolve({ available: false });
          resolve({
            available: true,
            version: /Version:\s*(\S+)/.exec(out)?.[1] || null,
            dbUpdatedAt: /UpdatedAt:\s*(\S+)/.exec(out)?.[1] || null,
          });
        });
      });
      infoCache = { at: Date.now(), value };
      return value;
    },
  };
}
