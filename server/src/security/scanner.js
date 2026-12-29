import { spawn } from 'node:child_process';
import path from 'node:path';
import { createStateDoc } from '../core/db.js';
import { appUpgrade, diffScans, packageFixes, vulnKey } from './remedy.js';
import { satisfies } from './engines.js';

const IMAGE_ID_RE = /^sha256:[0-9a-f]{64}$/;
const SEVERITY_RANK = { CRITICAL: 5, HIGH: 4, MEDIUM: 3, LOW: 2, UNKNOWN: 1 };
const MAX_VULNS = 500;
const MAX_STDOUT = 64 * 1024 * 1024;
const TIMEOUT_MS = 15 * 60 * 1000;
// Bump when scanner inputs or the parsed result shape change, so cached scans are refreshed.
const SCAN_VERSION = 8;

// App ecosystems whose upgrade we either support or know cannot be patched in place.
const KNOWN_APP_TYPES = new Set(['gobinary', 'node-pkg', 'python-pkg', 'composer-vendor', 'npm', 'yarn', 'pnpm', 'gem', 'jar']);

const nodeMajor = (raw) => {
  const m = /^v?(\d+)/.exec(String(raw || ''));
  return m ? Number(m[1]) : null;
};

/** Sum the fixable findings from packages marked actionable. */
function summarizeFixable(packages = [], totals = null) {
  const fixableCounts = emptyCounts();
  const byKind = {
    os: { total: totals?.os?.total || 0, fixable: 0 },
    app: { total: totals?.app?.total || 0, fixable: 0 },
  };
  let fixable = 0;
  for (const p of packages) {
    if (!p.actionable) continue;
    fixable += p.count || 0;
    if (byKind[p.kind]) byKind[p.kind].fixable += p.count || 0;
    for (const [sev, n] of Object.entries(p.severities || {})) {
      if (fixableCounts[sev] != null) fixableCounts[sev] += n;
    }
  }
  return { fixable, fixableCounts, byKind };
}

// PyPI release metadata, cached for an hour; used to tell whether a fixed version can actually
// be installed for the image's Python runtime. The npm lookup below shares the TTL.
const pypiCache = new Map();
const PYPI_TTL = 60 * 60 * 1000;
const parseVer = (v) => String(v || '').replace(/^v/, '').split(/[.+-]/).map((x) => parseInt(x.replace(/[^\d].*$/, ''), 10) || 0);
const cmpVerNums = (a, b) => {
  const x = parseVer(a); const y = parseVer(b);
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
};
const requiresOk = (req, pyVer) => {
  if (!req || !pyVer) return true;
  const runtime = parseVer(pyVer);
  for (const raw of String(req).split(',')) {
    const m = /^(>=|<=|===|==|!=|~=|>|<)\s*(\d+(?:\.\d+)*)$/.exec(raw.trim());
    if (!m) continue;
    const want = parseVer(m[2]);
    const len = Math.max(runtime.length, want.length);
    let cmp = 0;
    for (let i = 0; i < len && !cmp; i += 1) cmp = (runtime[i] || 0) - (want[i] || 0);
    const op = m[1];
    if (op === '>=' && cmp < 0) return false;
    if (op === '>' && cmp <= 0) return false;
    if (op === '<=' && cmp > 0) return false;
    if (op === '<' && cmp >= 0) return false;
    if ((op === '==' || op === '===') && cmp !== 0) return false;
    if (op === '!=' && cmp === 0) return false;
    if (op === '~=' && cmp < 0) return false;
  }
  return true;
};
async function pypiReleases(pkg, fetchImpl) {
  const hit = pypiCache.get(pkg);
  if (hit && Date.now() - hit.at < PYPI_TTL) return hit.releases;
  const res = await fetchImpl(`https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`PyPI returned ${res.status}`);
  const data = await res.json();
  const releases = new Map();
  for (const [version, files] of Object.entries(data.releases || {})) {
    const rp = (files || []).map((f) => f.requires_python).find(Boolean) || null;
    releases.set(version, rp);
  }
  pypiCache.set(pkg, { at: Date.now(), releases });
  return releases;
}

// The Node range (`engines.node`) one npm release declares, cached for an hour; null when it
// declares none. Used to tell whether the fixed version runs on the image's Node.
const npmCache = new Map();
const NPM_PKG_RE = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;
const NPM_VER_RE = /^[0-9A-Za-z.+-]+$/;
async function npmEngines(pkg, version, fetchImpl) {
  const key = `${pkg}@${version}`;
  const hit = npmCache.get(key);
  if (hit && Date.now() - hit.at < PYPI_TTL) return hit.node;
  const res = await fetchImpl(`https://registry.npmjs.org/${pkg.replace('/', '%2F')}/${version}`, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`npm registry returned ${res.status}`);
  const data = await res.json();
  const node = typeof data?.engines?.node === 'string' ? data.engines.node : null;
  npmCache.set(key, { at: Date.now(), node });
  return node;
}

/**
 * Checks fixable app findings against the image's runtime: a Python fix needs a release whose
 * requires_python allows the image's Python, an npm fix a fixed version whose engines.node allows
 * the image's Node. A fix that can't run there is marked not fixable, with a note saying why.
 * Lookups that fail (offline) leave the finding fixable; `--engine-strict` still guards the build.
 */
export async function refineReport(report, { fetchImpl = fetch } = {}) {
  const app = (report.packages || []).filter((p) => p.kind === 'app' && p.actionable);
  const pyPkgs = app.filter((p) => p.type === 'python-pkg');
  const nodePkgs = report.nodeVersion
    ? app.filter((p) => p.type === 'node-pkg' && p.fixedIn && NPM_PKG_RE.test(p.pkg) && NPM_VER_RE.test(p.fixedIn))
    : [];
  if (!pyPkgs.length && !nodePkgs.length) return report;
  let changed = false;
  for (const p of nodePkgs) {
    let range;
    try { range = await npmEngines(p.pkg, p.fixedIn, fetchImpl); } catch { continue; }
    if (range && satisfies(report.nodeVersion, range) === false) {
      p.actionable = false;
      p.note = `${p.pkg} ${p.fixedIn} needs Node ${range}; this image runs Node ${report.nodeVersion}. Update the image instead.`;
      changed = true;
    }
  }
  for (const p of pyPkgs) {
    let releases;
    try { releases = await pypiReleases(p.pkg, fetchImpl); } catch { continue; } // offline: keep the finding fixable
    const py = report.pythonVersion || (String(p.target || '').match(/lib\/python(\d+\.\d+)/) || [])[1] || '';
    const versions = [...releases.keys()].filter((v) => cmpVerNums(v, p.fixedIn) >= 0)
      .sort((a, b) => cmpVerNums(b, a));
    const installable = versions.some((v) => {
      const rp = releases.get(v);
      return !rp || requiresOk(rp, py);
    });
    if (!installable) {
      p.actionable = false;
      p.note = `No installed-compatible release of ${p.pkg} >= ${p.fixedIn} is available for Python ${py || 'this image'}.`;
      changed = true;
    }
  }
  if (changed) {
    const summary = summarizeFixable(report.packages, report.byKind);
    report.fixable = summary.fixable;
    report.fixableCounts = summary.fixableCounts;
    report.byKind = { ...report.byKind, ...summary.byKind };
  }
  return report;
}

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
      const where = v.PkgPath || result.Target || '';
      const key = `${v.VulnerabilityID}|${v.PkgName}|${v.InstalledVersion}|${v.PkgPath || ''}`;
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
        ...(kind === 'app' && where ? { target: String(where).slice(0, 200) } : {}),
      });
    }
  }
  const counts = emptyCounts();
  const byKind = { os: { total: 0, fixable: 0 }, app: { total: 0, fixable: 0 } };
  for (const v of vulns) {
    counts[v.severity.toLowerCase()] += 1;
    byKind[v.kind].total += 1;
  }
  const osInfo = report?.Metadata?.OS;
  const env = report?.Metadata?.ImageConfig?.config?.Env || report?.Metadata?.ImageConfig?.Env || [];
  const envValue = (name) => {
    const line = env.map(String).find((e) => e.startsWith(`${name}=`));
    return line ? line.slice(name.length + 1).trim() : null;
  };
  const nodeVersion = envValue('NODE_VERSION');
  const pythonVersion = envValue('PYTHON_VERSION');
  const repoTags = report?.Metadata?.RepoTags;
  // Unit-test reports have no Metadata; real scans must have at least one RepoTag to name a
  // patched copy (an untagged local image cannot be patched safely).
  const tagged = !report?.Metadata ? true : Array.isArray(repoTags) && repoTags.length > 0;
  const packages = packageFixes(vulns);
  const nodeMajorVer = nodeMajor(nodeVersion);
  for (const p of packages) {
    if (p.kind === 'os') {
      p.actionable = tagged;
    } else if (p.type === 'gobinary') {
      p.actionable = false;
    } else if (p.type === 'node-pkg' && nodeMajorVer && nodeMajorVer < 20) {
      p.actionable = false;
      p.note = `This image runs Node ${nodeVersion}; fixed releases need Node 20 or newer.`;
    } else if (KNOWN_APP_TYPES.has(p.type)) {
      p.actionable = Boolean(p.upgrade?.command);
    } else {
      p.actionable = true; // unknown/test ecosystems keep Trivy's fixed signal
    }
  }
  const summary = summarizeFixable(packages, byKind);
  vulns.sort((a, b) =>
    SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || Number(Boolean(b.fixed)) - Number(Boolean(a.fixed)));
  return {
    scanVersion: SCAN_VERSION,
    counts,
    total: vulns.length,
    fixable: summary.fixable,
    fixableCounts: summary.fixableCounts,
    byKind: summary.byKind,
    // Every finding as a short key, to compare scans; the full rows are capped.
    keys: vulns.map(vulnKey),
    os: osInfo?.Family ? { family: osInfo.Family, name: osInfo.Name || '', eosl: Boolean(osInfo.EOSL) } : null,
    nodeVersion,
    pythonVersion,
    vulns: vulns.slice(0, MAX_VULNS),
    // Package fixes come from all findings, not the capped list, so big images don't lose fixes.
    packages,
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
// Skip pip's vendored CycloneDX SBOM: Trivy otherwise reports its pinned setuptools entry as an
// installed package, so an image whose setuptools was upgraded still shows the old version.
export const defaultArgs = (target, { remote = false } = {}) => [
  'image', '--format', 'json', '--scanners', 'vuln', '--no-progress',
  '--skip-files', '**/pip/_vendor/bom.cdx.json',
  // npm's own bundled dependencies and Cypress's cached test app are not app code and cannot be
  // updated by app-patch commands.
  '--skip-dirs', '**/node_modules/npm',
  '--skip-dirs', '**/.cache/Cypress',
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

// A saved scan keeps the upgrade commands of the version that made it. They are written again, so a
// command this version refuses to write isn't run from an old scan or a restored backup.
function withCurrentCommands(result) {
  for (const p of Array.isArray(result.packages) ? result.packages : []) {
    if (p?.kind !== 'app') continue;
    const had = Boolean(p.upgrade?.command);
    p.upgrade = appUpgrade(p);
    if (had && !p.upgrade?.command) p.actionable = false;
  }
  return result;
}

export function createScanner({
  bin = 'trivy',
  buildArgs = defaultArgs,
  dataDir = process.env.DATA_DIR || '/data',
  timeoutMs = TIMEOUT_MS,
} = {}) {
  const resultsStore = createStateDoc(dataDir, 'scan-results.json');
  const historyStore = createStateDoc(dataDir, 'scan-history.json');
  const results = new Map(); // imageId -> result of the image Docker has
  const refs = new Map(); // image reference -> result of a registry scan (update candidates)
  const queue = []; // { kind: 'image', id, lineage } | { kind: 'ref', ref }
  const activeJobs = new Map(); // imageId -> the job currently scanning it
  // Run a couple of scans at once, but only one until the vulnerability database is there (after
  // the first scan), so parallel scans don't all try to download it together.
  // Trivy's shared fanal cache takes an exclusive lock; concurrent scans hit
  // "cache may be in use by another process: timeout", so run scans one at a time.
  const CONCURRENCY = Math.max(1, Number(process.env.SCAN_CONCURRENCY) || 1);
  const TRANSIENT_SCAN_ERROR = /cache may be in use by another process/i;
  let active = 0;
  let dbReady = false;
  let infoCache = null;
  // Which image each container ran at its last scan, and that scan's findings, so a later scan
  // (a rescan, or the new image after an update) can say what was fixed and what is new.
  let history = { containers: {}, snapshots: {} };

  try {
    const saved = resultsStore.read();
    if (Array.isArray(saved)) {
      for (const r of saved) {
        if (validImageId(r.imageId) && r.scanVersion === SCAN_VERSION) results.set(r.imageId, withCurrentCommands(r));
      }
    }
  } catch { /* no saved results yet */ }
  try {
    const h = historyStore.read();
    if (h && typeof h.containers === 'object' && typeof h.snapshots === 'object') history = h;
  } catch { /* no history yet */ }
  dbReady = [...results.values()].some((r) => r.status === 'done');

  const persist = () => {
    resultsStore.write([...results.values()].filter((r) => r.status === 'done' || r.status === 'error'));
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
    historyStore.write(history);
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
        const report = parseTrivy(JSON.parse(out));
        refineReport(report).then((fine) => resolve({ report: fine })).catch(() => resolve({ report }));
      } catch {
        resolve({ error: 'could not read scanner output' });
      }
    });
  });

  const finish = (job, entry, { report, error }) => {
    entry.phase = null;
    // `scannedAt` is how old the findings are, so a failed try leaves that of the last good scan.
    entry.triedAt = Date.now();
    if (!error || !entry.counts) entry.scannedAt = entry.triedAt;
    if (error && TRANSIENT_SCAN_ERROR.test(error) && (job.retries || 0) < 2) {
      job.retries = (job.retries || 0) + 1;
      Object.assign(entry, { status: 'queued', phase: null, error: null });
      queue.push(job);
      return;
    }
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
