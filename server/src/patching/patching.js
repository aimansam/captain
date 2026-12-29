import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validImageId, validRef } from '../security/scanner.js';
import { diffScans } from '../security/remedy.js';
import { parseRef } from '../security/updates.js';
import { explainFailure } from '../core/jobError.js';
import {
  appPatchBlockedReason, appPatchOffer, appPatchPackages, copaArgs, createPatcher, patchPlan, patchedTag, tmpdirFix,
} from './patch.js';
import { patchedRefFor } from './refs.js';
import { patchResultSummary } from '../security/targets.js';

// Patching orchestration: copa system patches and the app-library rebuild patches, plus the two
// patchers that queue and run them one image at a time.
export function createPatch(ctx) {
  const { docker, httpError, assertDiskSpace, dataDir } = ctx;

  let copaCache = null;
  /** Whether copa can run here: the binary, and a BuildKit it can reach. Re-checked every 10 minutes. */
  async function copaStatus() {
    if (copaCache && Date.now() - copaCache.at < 600_000) return copaCache;
    const version = await new Promise((res) => {
      execFile('copa', ['--version'], { timeout: 5000 }, (e, out) => res(e ? null : String(out).trim()));
    });
    let s;
    if (!version) s = { available: false, reason: "copa isn't installed in this image." };
    else if (process.env.COPA_BUILDKIT_ADDR) s = { available: true, version, addr: process.env.COPA_BUILDKIT_ADDR };
    else {
      // copa uses Docker's own BuildKit, which can only read local images with the containerd image store.
      const info = await docker.info().catch(() => ({}));
      const containerd = (info.DriverStatus || []).some(([k, v]) => k === 'driver-type' && /containerd\.snapshotter/.test(v));
      s = containerd
        ? { available: true, version, addr: null }
        : { available: false, version, reason: "Patching needs Docker's containerd image store (the default on new Docker 29 installs), or a BuildKit address in COPA_BUILDKIT_ADDR." };
    }
    copaCache = { ...s, at: Date.now() };
    return copaCache;
  }

  const removePrepImage = (input) => docker.getImage(input).remove().catch(() => {});

  // Some images set TMPDIR to a directory only created at runtime (LinuxServer Plex uses
  // /run/plex-temp), so package post-install scripts fail inside a patch build. Make a temporary
  // tagged base image with that directory present, and clean it up when the patch finishes.
  async function preparePatchPlan(imageId, plan) {
    if (!plan.ok) return plan;
    const img = await docker.getImage(imageId).inspect().catch(() => null);
    const tmpdir = tmpdirFix(img?.Config?.Env);
    if (!tmpdir) return plan;
    if (/[\r\n\s]/.test(plan.input)) throw httpError(409, 'image reference cannot be used for patching');
    const { name, tag } = parseRef(plan.input);
    const prepInput = `${name}:${patchedTag(tag)}`.replace(/-patched$/, '-copa-prep');
    if (prepInput === plan.input) return plan;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-patch-'));
    try {
      fs.writeFileSync(path.join(dir, 'Dockerfile'), `FROM ${plan.input}\nRUN mkdir -p '${tmpdir}'\n`);
      await new Promise((resolve, reject) => {
        execFile('docker', [
          'build', '--pull=false', '--network=none', '--progress=plain',
          '-t', prepInput, '-f', path.join(dir, 'Dockerfile'), dir,
        ], {
          env: {
            PATH: process.env.PATH, HOME: '/tmp',
            DOCKER_HOST: `unix://${process.env.DOCKER_SOCKET || '/var/run/docker.sock'}`,
          },
          timeout: 120_000, maxBuffer: 4 * 1024 * 1024,
        }, (e, stdout, stderr) => {
          if (!e) return resolve();
          reject(httpError(409, explainFailure(stderr || stdout || e.message, { action: 'Preparing image for patching', fallback: e.message })));
        });
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    return { ...plan, copaInput: prepInput };
  }

  async function awaitJob(jobId) {
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000).unref());
      let job;
      try { job = ctx.jobs.jobStatus(jobId); } catch { throw httpError(500, 'the job was lost'); }
      if (job.status === 'running') continue;
      if (job.status === 'done') return job;
      throw httpError(409, explainFailure(job.output || '', { action: 'app patch', fallback: 'see the log' }));
    }
  }

  // App-library upgrade commands that can be baked into a patched copy (deduped: nested copies
  // of the same package share one command).
  function appPatchCommands(detail) {
    return [...new Set(appPatchPackages(detail).map((p) => p.upgrade.command))];
  }

  // The docker build command that turns `baseRef` into the app-patched copy, tagged <tag>-patched.
  function appPatchBuild(plan) {
    return ['build', '--pull=false', '--progress=plain', '--label', `captain.app-patch-base=${plan.baseId}`,
      '-t', plan.output, '-f', path.join(plan.dir, 'Dockerfile'), plan.dir];
  }

  function writeAppPatchDockerfile(plan, baseRef, commands) {
    // One command, one line: a line break would let it add instructions of its own.
    if (commands.some((c) => /[\r\n]/.test(c))) throw httpError(409, 'an upgrade command for this image has a line break in it');
    plan.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-app-patch-'));
    const user = String(plan.user || '');
    const safeUser = /^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/.test(user) ? user : '';
    const lines = ['FROM ' + baseRef];
    // Package managers need to write to the image's system paths even when the app runs as a
    // non-root user (e.g. oxblood): do the patch commands as root, then restore the original user.
    if (safeUser && safeUser !== 'root' && safeUser !== '0') lines.push('USER root');
    lines.push(...commands.map((c) => `RUN ${c}`));
    if (safeUser && safeUser !== 'root' && safeUser !== '0') lines.push(`USER ${safeUser}`);
    fs.writeFileSync(path.join(plan.dir, 'Dockerfile'), lines.join('\n'));
    return plan;
  }

  // Stack the app-library upgrades on top of copa's OS-patched output, so one patch fixes both.
  // Updates entry.patchedId to the combined copy; returns true when the app build succeeded.
  async function buildAppPatch(imageId, entry) {
    if (!entry.patchedId) return false;
    const detail = ctx.scanner.detail(imageId);
    const blocked = appPatchBlockedReason(detail);
    if (blocked) {
      entry.appPatch = { status: 'failed', output: entry.plan?.output || null, applyJobId: null };
      entry.appPatchError = blocked;
      return false;
    }
    const commands = appPatchCommands(detail);
    if (!commands.length) return false;
    const baseRef = entry.plan?.output;
    if (!baseRef) return false;
    const base = await docker.getImage(baseRef).inspect().catch(() => null);
    const plan = { output: baseRef, baseId: entry.patchedId, dir: null, user: base?.Config?.User || '' };
    entry.appPatch = { status: 'running', output: baseRef, applyJobId: null };
    entry.appPatchError = null;
    ctx.patchState.appliedInFlight += 1;
    try {
      writeAppPatchDockerfile(plan, baseRef, commands);
      const job = ctx.jobs.trackedJob(`app patch ${baseRef}`, [appPatchBuild(plan)], {
        kind: 'patch', target: baseRef, detail: 'app',
      });
      await awaitJob(job.jobId);
      const built = await docker.getImage(baseRef).inspect().catch(() => null);
      if (built?.Id) entry.patchedId = built.Id;
      entry.appPatch = { status: 'done', output: baseRef, applyJobId: null };
      return true;
    } catch (e) {
      entry.appPatchError = e.message || 'app patch failed';
      entry.appPatch.status = 'failed';
      return false;
    } finally {
      ctx.patchState.appliedInFlight -= 1;
      if (plan.dir) fs.rmSync(plan.dir, { recursive: true, force: true });
    }
  }

  // An app-only patch plan (no system package fix, but app libraries can be upgraded in a build).
  async function appPatchPlan(imageId) {
    const detail = ctx.scanner.detail(imageId);
    if (appPatchBlockedReason(detail)) return null;
    const commands = appPatchCommands(detail);
    if (!commands.length) return null;
    const target = (await ctx.targets.imageTargets(true)).find((t) => t.imageId === imageId);
    if (!target) return null;
    if (target.users.length && target.users.every((u) => u.self)) return null;
    const ref = target.refs[0] || target.tags[0] || null;
    if (!ref || !validRef(ref) || ref.includes('@')) return null;
    const base = await docker.getImage(imageId).inspect().catch(() => null);
    if (!base?.Id) return null;
    // The build starts FROM the tag: if the tag has moved on (a newer pull), the patch would be
    // built on a different image than the one scanned and running.
    const tagged = await docker.getImage(ref).inspect().catch(() => null);
    if (tagged?.Id !== imageId) return { moved: true, ref };
    const plan = { output: patchedRefFor(ref), baseId: imageId, dir: null, user: base.Config?.User || '' };
    writeAppPatchDockerfile(plan, ref, commands);
    return plan;
  }

  // Wait until a switch is over (recreate, health check, any rollback) before the batch moves on,
  // so the next image of the same project doesn't hit its lock. A rolled-back switch is an error.
  async function settled(imageId) {
    const outcome = await ctx.apply.awaitSwitch(imageId);
    if (outcome && !outcome.ok) throw new Error(outcome.reason);
  }

  const patcher = createPatcher({
    start: async (plan) => {
      const { addr } = await copaStatus();
      return ctx.jobs.trackedJob(`patch ${plan.output}`, [copaArgs(plan, { addr })], {
        bin: 'copa', kind: 'patch', target: plan.output,
      }).jobId;
    },
    jobStatus: (id) => ctx.jobs.jobStatus(id),
    resolve: async (ref) => (await docker.getImage(ref).inspect()).Id,
    scan: (id) => ctx.scanner.scan(id),
    onDone: async (imageId, entry) => {
      // Build the app-library upgrades on top of copa's output, even without auto-switch, so the
      // single patched copy contains both the OS and app fixes.
      const appBuilt = await buildAppPatch(imageId, entry);
      if (!entry.apply) return;
      const r = await ctx.apply.securityApplyPatch({ imageId, source: appBuilt ? 'app' : 'os' });
      entry.applyJobId = r.jobId || null;
      entry.applyManual = r.manual || [];
      entry.applyStandalone = r.standalone || [];
      entry.applyBlocked = r.blocked || [];
      await settled(imageId);
    },
    cleanup: async (plan) => { if (plan?.copaInput) await removePrepImage(plan.copaInput); },
    dataDir,
  });

  const appPatcher = createPatcher({
    start: async (plan) => {
      return ctx.jobs.trackedJob(`app patch ${plan.output}`, [appPatchBuild(plan)], {
        kind: 'patch', target: plan.output, detail: 'app',
      }).jobId;
    },
    jobStatus: (id) => ctx.jobs.jobStatus(id),
    resolve: async (ref) => (await docker.getImage(ref).inspect()).Id,
    scan: (id) => ctx.scanner.scan(id),
    onDone: async (imageId, entry) => {
      if (!entry.apply) return;
      const r = await ctx.apply.securityApplyPatch({ imageId, source: 'app' });
      entry.applyJobId = r.jobId || null;
      entry.applyManual = r.manual || [];
      entry.applyStandalone = r.standalone || [];
      entry.applyBlocked = r.blocked || [];
      await settled(imageId);
    },
    cleanup: async (plan) => { if (plan?.dir) fs.rmSync(plan.dir, { recursive: true, force: true }); },
    dataDir,
    file: 'app-patches.json',
  });

  function entryForImage(imageId) {
    let best = null;
    for (const p of [patcher, appPatcher]) {
      for (const [key, entry] of p.entries()) {
        if (key !== imageId && entry.patchedId !== imageId) continue;
        if (!best || (entry.startedAt || 0) > (best.startedAt || 0)) best = entry;
      }
    }
    return best;
  }

  async function patchInfo(imageId, ref, summary, keys) {
    const tool = await copaStatus();
    const e = entryForImage(imageId);
    let patchedId = e?.patchedId || null;
    if (e?.status === 'done' && e.plan?.output) {
      // The single patched tag may have been built again (e.g. an app patch on top); follow the tag.
      const cur = await docker.getImage(e.plan.output).inspect().catch(() => null);
      if (cur?.Id) patchedId = cur.Id;
    }
    // If Captain restarted after a patch finished but before its scan was saved, scan it again.
    if (e?.status === 'done' && validImageId(patchedId) && !ctx.scanner.detail(patchedId)) ctx.scanner.scan(patchedId);
    let result = null;
    if (e) {
      const done = patchedId ? ctx.scanner.detail(patchedId) : null;
      result = {
        ...patchResultSummary(e),
        scan: done && { status: done.status, counts: done.counts || null, total: done.total ?? null, error: done.error || null },
        ...(done?.status === 'done' && keys ? diffScans(keys, done.keys || []) : {}),
      };
      const jobExists = async (id) => { try { await ctx.jobs.jobStatus(id); return true; } catch { return false; } };
      if (result.jobId) result.jobAvailable = await jobExists(result.jobId);
      if (result.applyJobId) result.applyJobAvailable = await jobExists(result.applyJobId);
    }
    const detail = ctx.scanner.detail(imageId) || summary;
    return {
      available: tool.available,
      reason: tool.available ? null : tool.reason,
      plan: patchPlan({ ref, scan: summary }),
      appPlan: appPatchOffer(ref, detail),
      appBlocked: appPatchBlockedReason(detail),
      result,
    };
  }

  /**
   * Patch an image into <tag>-patched: system packages with copa, then app libraries on top, and
   * scan the result. App-only images are built without copa. With `all`, queue every scanned image
   * that has fixable system or app packages and isn't patched yet.
   */
  async function securityPatch({ imageId, all = false, apply = false } = {}) {
    if (all) {
      assertDiskSpace('patch images');
      const tool = await copaStatus();
      if (!tool.available) throw httpError(409, tool.reason);
      const targets = await ctx.targets.imageTargets();
      ctx.targets.forgetStalePatches(targets);
      const items = [];
      const appItems = [];
      for (const t of targets) {
        if (t.users.length && t.users.every((u) => u.self)) continue;
        if (['queued', 'running', 'done'].includes(patcher.get(t.imageId)?.status)) continue;
        let plan = patchPlan({ ref: t.refs[0] || null, scan: ctx.scanner.summary(t.imageId) });
        if (plan.ok) {
          plan = await preparePatchPlan(t.imageId, plan);
          items.push({ imageId: t.imageId, plan, apply });
        } else if (!['queued', 'running', 'done'].includes(appPatcher.get(t.imageId)?.status)) {
          const app = await appPatchPlan(t.imageId);
          if (app && !app.moved) appItems.push({ imageId: t.imageId, plan: app, apply });
        }
      }
      const queued = patcher.startAll(items);
      const appQueued = appPatcher.startAll(appItems);
      return { queued: queued + appQueued, osQueued: queued, appQueued };
    }
    if (!validImageId(imageId)) throw httpError(400, 'bad image id');
    const target = (await ctx.targets.imageTargets()).find((t) => t.imageId === imageId);
    if (!target) throw httpError(404, 'image is not used by any container');
    if (target.users.length && target.users.every((u) => u.self)) {
      throw httpError(409, "Captain can't patch its own image: rebuild it with the install script or docker compose.");
    }
    const plan = patchPlan({ ref: target.refs[0] || null, scan: ctx.scanner.detail(imageId) });
    const tool = await copaStatus();
    if (plan.ok && tool.available) {
      assertDiskSpace('patch this image');
      const prepared = await preparePatchPlan(imageId, plan);
      try {
        return await patcher.start(imageId, prepared, { apply });
      } catch (e) {
        if (prepared.copaInput) await removePrepImage(prepared.copaInput);
        throw httpError(e.status || 500, explainFailure(e.message, { action: 'Starting patch', fallback: e.message }));
      }
    }
    const app = await appPatchPlan(imageId);
    if (app?.moved) {
      throw httpError(409, `${app.ref} now points to a newer image than the one these containers run. Recreate them with it (or update) and scan again before patching.`);
    }
    if (app) {
      assertDiskSpace('patch this image');
      try {
        return await appPatcher.start(imageId, app, { apply });
      } catch (e) {
        throw httpError(e.status || 500, explainFailure(e.message, { action: 'Starting patch', fallback: e.message }));
      }
    }
    const blocked = appPatchBlockedReason(ctx.scanner.detail(imageId));
    if (blocked) throw httpError(409, blocked);
    if (plan.ok) throw httpError(409, tool.reason);
    throw httpError(409, plan.reason);
  }

  return {
    forgetCopaStatus: () => { copaCache = null; },
    copaStatus, preparePatchPlan, patchInfo, securityPatch, entryForImage,
    appPatchCommands, appPatchBuild, writeAppPatchDockerfile, awaitJob, buildAppPatch, appPatchPlan,
    patcher, appPatcher,
  };
}
