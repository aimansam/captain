import fs from 'node:fs';
import path from 'node:path';
import { parseRef } from './updates.js';

// Patching OS packages of an image with Copacetic (copa): it upgrades the image's apk/apt/rpm
// packages in a new layer and loads the result as <tag>-patched, without a Dockerfile.
// App libraries (npm, pip, Go binaries) can't be patched this way.

// Base systems copa can patch.
export const COPA_FAMILIES = new Set([
  'alpine', 'debian', 'ubuntu', 'redhat', 'rocky', 'alma', 'centos', 'amazon', 'oracle',
  'cbl-mariner', 'azurelinux', 'photon', 'opensuse', 'opensuse.leap', 'sles',
]);

const TAG_RE = /^[\w][\w.-]{0,127}$/;
const MAX_PATCHES = 100;

/**
 * Whether an image can be patched, and as what.
 * @param o.ref    the tag the containers use, e.g. redis:7-alpine
 * @param o.scan   the image's scan summary: { status, os, byKind }
 */
export function patchPlan({ ref, scan }) {
  if (!ref) return { ok: false, reason: "This image has no tag, so there's nothing to name the patched copy after." };
  const { name, tag, digest } = parseRef(ref);
  if (digest || !tag || !TAG_RE.test(tag)) return { ok: false, reason: 'Only images used by tag can be patched.' };
  if (scan?.status !== 'done') return { ok: false, reason: 'Scan the image first: the scan says which system packages need upgrading.' };
  if (!scan.os?.family) return { ok: false, reason: "The scan didn't find a base system (apk, apt or rpm packages) to patch." };
  if (!COPA_FAMILIES.has(scan.os.family)) return { ok: false, reason: `copa can't patch ${scan.os.family} images.` };
  if (!scan.byKind?.os?.fixable) {
    return {
      ok: false,
      reason: scan.byKind?.app?.fixable
        ? 'None of the fixable findings is in a system package: they are in app libraries, which only the image maintainers can fix.'
        : 'No system package has a fixed version yet.',
    };
  }
  const outTag = tag.endsWith('-patched') ? tag : `${tag}-patched`.slice(0, 128);
  return { ok: true, input: ref, tag: outTag, output: `${name}:${outTag}`, fixable: scan.byKind.os.fixable };
}

/** The copa command line for a plan. Patches every outdated system package to its latest version. */
export const copaArgs = (plan, { addr = null, timeout = '15m' } = {}) => [
  'patch', '-i', plan.input, '-t', plan.tag, '--timeout', timeout, ...(addr ? ['--addr', addr] : []),
];

/**
 * Runs patch jobs and remembers their outcome per source image.
 * @param o.start       (plan) => Promise<jobId>   starts the copa job
 * @param o.jobStatus   (jobId) => job | Promise<job>
 * @param o.resolve     (ref) => Promise<imageId>  the patched image's ID once loaded
 * @param o.scan        (imageId) => void          queue a scan of the patched image
 */
export function createPatcher({ start, jobStatus, resolve, scan, pollMs = 2000, now = Date.now, dataDir = null }) {
  const patches = new Map(); // source imageId -> { status, plan, jobId, patchedId, startedAt, error }
  // Saved when a patch starts and ends, so the result and the patched image survive a restart.
  // Without a data directory (tests, dev) patches stay in memory only.
  const patchesFile = dataDir ? path.join(dataDir, 'patches.json') : null;

  const persist = () => {
    if (!patchesFile) return;
    try {
      fs.mkdirSync(path.dirname(patchesFile), { recursive: true });
      fs.writeFileSync(`${patchesFile}.tmp`, JSON.stringify(Object.fromEntries(patches)));
      fs.renameSync(`${patchesFile}.tmp`, patchesFile);
    } catch { /* read-only volume: patches stay in memory */ }
  };

  // Keep the newest entries; older source images have been replaced by newer ones anyway.
  const prune = () => {
    if (patches.size <= MAX_PATCHES) return;
    const keep = [...patches.entries()]
      .sort((a, b) => (b[1].startedAt || 0) - (a[1].startedAt || 0))
      .slice(0, MAX_PATCHES);
    patches.clear();
    for (const [id, e] of keep) patches.set(id, e);
  };

  if (patchesFile) {
    try {
      for (const [imageId, e] of Object.entries(JSON.parse(fs.readFileSync(patchesFile, 'utf8')))) {
        if (!e?.plan) continue;
        // Captain stopped mid-patch, which also killed the copa process.
        if (e.status === 'running') Object.assign(e, { status: 'failed', error: 'Captain restarted during the patch' });
        patches.set(imageId, e);
      }
      prune();
      persist();
    } catch { /* no saved patches yet */ }
  }

  async function follow(entry) {
    try {
      for (;;) {
        await new Promise((r) => setTimeout(r, pollMs));
        let job;
        try { job = await jobStatus(entry.jobId); } catch { Object.assign(entry, { status: 'failed', error: 'the patch job was lost' }); return; }
        if (job.status === 'running') continue;
        if (job.status !== 'done') { Object.assign(entry, { status: 'failed', error: 'copa failed: see the log' }); return; }
        try {
          entry.patchedId = await resolve(entry.plan.output);
          entry.status = 'done';
          scan(entry.patchedId);
        } catch {
          Object.assign(entry, { status: 'failed', error: `copa finished but ${entry.plan.output} isn't in Docker` });
        }
        return;
      }
    } finally {
      persist();
    }
  }

  return {
    async start(imageId, plan) {
      if (patches.get(imageId)?.status === 'running') throw Object.assign(new Error('this image is already being patched'), { status: 409 });
      const entry = { status: 'running', plan, jobId: null, patchedId: null, startedAt: now(), error: null };
      entry.jobId = await start(plan);
      patches.set(imageId, entry);
      prune();
      persist();
      follow(entry).catch(() => {});
      return { jobId: entry.jobId, output: plan.output };
    },
    get: (imageId) => patches.get(imageId) || null,
    /** Patched images to keep scan results for, though no container uses them yet. */
    patchedIds: () => new Set([...patches.values()].map((p) => p.patchedId).filter(Boolean)),
  };
}
