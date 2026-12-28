import { asActor, currentActor } from '../core/actor.js';
import { explainFailure } from '../core/jobError.js';
import { createStateDoc } from '../core/db.js';
import { validRef } from '../security/scanner.js';
import { parseRef } from '../security/updates.js';
import { packageFixes } from '../security/remedy.js';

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

/** Tag for the one patched version of an image; long tags are shortened to keep the suffix. */
export function patchedTag(tag = 'latest') {
  return tag.endsWith('-patched') ? tag : `${String(tag).slice(0, 120)}-patched`;
}

/** Full image reference for the patched copy of a deploy ref (digest refs map to :latest-patched). */
export function patchedRef(ref) {
  const { name, tag } = parseRef(ref);
  return `${name}:${patchedTag(tag || 'latest')}`;
}

/**
 * Whether an image can be patched, and as what.
 * @param o.ref    the tag the containers use, e.g. redis:7-alpine
 * @param o.scan   the image's scan summary: { status, os, byKind }
 */
export function patchPlan({ ref, scan }) {
  if (!ref) return { ok: false, reason: "This image has no tag, so there's nothing to name the patched copy after." };
  if (!validRef(ref)) return { ok: false, reason: 'This image reference cannot be patched safely.' };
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
  const outTag = patchedTag(tag);
  // An untagged local image (e.g. compose build named "myapp") must be passed as "myapp:latest"
  // to BuildKit; otherwise copa resolves it by bare name and fails.
  return { ok: true, input: `${name}:${tag}`, tag: outTag, output: `${name}:${outTag}`, fixable: scan.byKind.os.fixable };
}

// Fixed app releases in 2026 commonly require Node 20+; older runtimes would install packages
// that cannot run (and fail `--engine-strict`), so app-patching them is refused with a clear note.
export const MIN_APP_PATCH_NODE_MAJOR = 20;

export function appPatchBlockedReason(detail) {
  const raw = detail?.nodeVersion;
  if (!raw) return null;
  const major = Number(String(raw).replace(/^v/, '').split('.')[0]);
  if (!Number.isFinite(major) || major <= 0 || major >= MIN_APP_PATCH_NODE_MAJOR) return null;
  return `This image runs Node ${raw}; fixed app library versions need Node ${MIN_APP_PATCH_NODE_MAJOR} or newer. Update the image instead of app-patching it.`;
}

/** App-library packages that a build can upgrade (npm, pip, composer, …; compiled Go libs are not). */
export function appPatchPackages(detail) {
  // The scanner keeps the full package list in `packages`; `vulns` is capped for the UI, so
  // recomputing from it would drop low-severity fixes on big images.
  const stored = Array.isArray(detail?.packages) && detail.packages.length ? detail.packages : null;
  const packages = stored || (Array.isArray(detail?.vulns) && detail.vulns.length ? packageFixes(detail.vulns) : []);
  return packages.filter((p) => p.kind === 'app' && p.upgrade?.command && p.actionable !== false);
}

/** Whether an image can be app-patched into <tag>-patched, and how many findings that would fix. */
export function appPatchOffer(ref, detail) {
  if (appPatchBlockedReason(detail)) return null;
  const packages = appPatchPackages(detail);
  if (!packages.length || !ref || !validRef(ref) || ref.includes('@')) return null;
  return {
    ok: true,
    output: patchedRef(ref),
    fixable: packages.reduce((n, p) => n + (p.count || 1), 0),
    packages: packages.length,
  };
}

/** The copa command line for a plan. Patches every outdated system package to its latest version. */
export const copaArgs = (plan, { addr = null, timeout = '15m' } = {}) => [
  'patch', '-i', plan.copaInput || plan.input, '-t', plan.tag, '--timeout', timeout, ...(addr ? ['--addr', addr] : []),
];

/**
 * A custom TMPDIR path baked into an image (e.g. LinuxServer Plex's /run/plex-temp) may only be
 * created at container runtime; package post-install scripts fail during a build without it.
 * Returns the safe path to create in a temporary base image, or null when nothing is needed.
 */
export function tmpdirFix(env = []) {
  const value = (env || []).map((s) => /^TMPDIR=(.*)$/.exec(String(s))?.[1]).find(Boolean);
  if (!value || !/^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(value)) return null;
  if (['/', '/tmp', '/var/tmp'].includes(value)) return null;
  return value;
}

/**
 * Runs patch jobs and remembers their outcome per source image.
 * @param o.start       (plan) => Promise<jobId>   starts the copa job
 * @param o.jobStatus   (jobId) => job | Promise<job>
 * @param o.resolve     (ref) => Promise<imageId>  the patched image's ID once loaded
 * @param o.scan        (imageId) => void          queue a scan of the patched image
 */
export function createPatcher({ start, jobStatus, resolve, scan, onDone = null, cleanup = null, pollMs = 2000, now = Date.now, dataDir = null, file = 'patches.json' }) {
  const patches = new Map(); // source imageId -> { status, plan, jobId, patchedId, startedAt, error }
  const queue = []; // { imageId, by } waiting for a batch patch to start, and who asked for it
  let pumping = false;
  // Saved when a patch starts and ends, so the result and the patched image survive a restart.
  // Without a data directory (tests, dev) patches stay in memory only.
  const store = dataDir ? createStateDoc(dataDir, file) : null;

  const persist = () => {
    if (store) store.write(Object.fromEntries(patches));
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

  if (store) {
    try {
      for (const [imageId, e] of Object.entries(store.read() || {})) {
        if (!e?.plan) continue;
        // Captain stopped mid-patch, which also killed the copa process.
        if (e.status === 'running') Object.assign(e, { status: 'failed', error: 'Captain restarted during the patch' });
        else if (e.status === 'queued') Object.assign(e, { status: 'failed', error: 'Captain restarted before the patch started' });
        else if (e.apply && !e.applyDone && !e.applyError) {
          e.applyError = 'Captain restarted before switching to the patched copy; switch it manually';
        }
        patches.set(imageId, e);
      }
      prune();
      persist();
    } catch { /* no saved patches yet */ }
  }

  async function follow(entry, imageId) {
    try {
      for (;;) {
        await new Promise((r) => setTimeout(r, pollMs).unref());
        let job;
        try { job = await jobStatus(entry.jobId); } catch { Object.assign(entry, { status: 'failed', error: 'the patch job was lost' }); return; }
        if (job.status === 'running') continue;
        if (job.status !== 'done') {
          Object.assign(entry, {
            status: 'failed',
            error: explainFailure(job.output || '', { action: 'copa', fallback: 'see the log' }),
          });
          return;
        }
        try {
          entry.patchedId = await resolve(entry.plan.output);
          entry.status = 'done';
          scan(entry.patchedId);
          if (onDone) {
            try {
              await onDone(imageId, entry);
              if (entry.apply) entry.applyDone = true;
            } catch (e) {
              if (entry.apply) entry.applyError = e.message || 'could not switch to the patched copy';
            }
          }
        } catch {
          Object.assign(entry, { status: 'failed', error: `copa finished but ${entry.plan.output} isn't in Docker` });
        }
        return;
      }
    } finally {
      persist();
      if (cleanup) {
        try { await cleanup(entry.plan); } catch { /* temp image cleanup is best effort */ }
      }
    }
  }

  // Batch patches run one at a time so copa doesn't start many builds at once.
  function pump() {
    if (pumping) return;
    pumping = true;
    (async () => {
      try {
        while (queue.length) {
          const { imageId, by } = queue.shift();
          const entry = patches.get(imageId);
          if (!entry || entry.status !== 'queued') continue;
          try {
            entry.jobId = await asActor(by, () => start(entry.plan));
            entry.status = 'running';
            persist();
          } catch (e) {
            Object.assign(entry, { status: 'failed', error: e.message || 'could not start the patch' });
            persist();
            if (cleanup) {
              try { await cleanup(entry.plan); } catch { /* temp image cleanup is best effort */ }
            }
            continue;
          }
          await asActor(by, () => follow(entry, imageId));
        }
      } finally {
        pumping = false;
        if (queue.length) pump();
      }
    })().catch(() => {});
  }

  const busy = (entry) => entry?.status === 'running' || entry?.status === 'queued';

  return {
    async start(imageId, plan, { apply = false } = {}) {
      if (busy(patches.get(imageId))) throw Object.assign(new Error('this image is already being patched'), { status: 409 });
      const entry = {
        status: 'running', plan, jobId: null, patchedId: null, startedAt: now(), error: null,
        apply: Boolean(apply), applyDone: false, applyError: null, applyJobId: null, applyManual: [], applyStandalone: [], applyBlocked: [],
        appPatch: null, appPatchError: null,
      };
      patches.set(imageId, entry);
      try {
        entry.jobId = await start(plan);
      } catch (e) {
        patches.delete(imageId);
        persist();
        throw e;
      }
      prune();
      persist();
      follow(entry, imageId).catch(() => {});
      return { jobId: entry.jobId, output: plan.output };
    },
    /** Queue patches one at a time; returns how many were queued. */
    startAll(items = []) {
      let queued = 0;
      for (const { imageId, plan, apply = false } of items) {
        if (busy(patches.get(imageId))) continue;
        patches.set(imageId, {
          status: 'queued', plan, jobId: null, patchedId: null, startedAt: now(), error: null,
          apply: Boolean(apply), applyDone: false, applyError: null, applyJobId: null, applyManual: [], applyStandalone: [], applyBlocked: [],
          appPatch: null, appPatchError: null,
        });
        queue.push({ imageId, by: currentActor() });
        queued += 1;
      }
      if (queued) {
        prune();
        persist();
        pump();
      }
      return queued;
    },
    get: (imageId) => patches.get(imageId) || null,
    entries: () => [...patches.entries()],
    /** Forget a patch result, e.g. after an upstream update replaced the tag. */
    forget(imageId) {
      if (patches.delete(imageId)) {
        persist();
        return true;
      }
      return false;
    },
    /** Per-image patch state for polling without the full image detail. */
    progress() {
      const out = {};
      for (const [imageId, e] of patches) {
        out[imageId] = {
          status: e.status, output: e.plan.output, jobId: e.jobId, error: e.error || null, startedAt: e.startedAt || null,
          autoApply: Boolean(e.apply), applyDone: Boolean(e.applyDone), applyError: e.applyError || null, applyJobId: e.applyJobId || null,
          applyManual: e.applyManual || [], applyStandalone: e.applyStandalone || [], applyBlocked: e.applyBlocked || [],
          appPatch: e.appPatch ? { status: e.appPatch.status, output: e.appPatch.output || null, applyJobId: e.appPatch.applyJobId || null } : null,
          appPatchError: e.appPatchError || null,
        };
      }
      return out;
    },
    /** Patched images to keep scan results for, though no container uses them yet. */
    patchedIds: () => new Set([...patches.values()].map((p) => p.patchedId).filter(Boolean)),
  };
}
