import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validImageId, validRef } from '../security/scanner.js';
import { diffScans, packageFixes } from '../security/remedy.js';
import { parseRef } from '../security/updates.js';
import { explainFailure } from '../core/jobError.js';
import { copaArgs, createPatcher, patchPlan, patchedTag, tmpdirFix } from './patch.js';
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

  // App-library upgrade commands that can be baked into a patched copy.
  function appPatchCommands(detail) {
    const packages = (Array.isArray(detail?.vulns) && detail.vulns.length)
      ? packageFixes(detail.vulns)
      : (detail?.packages || []);
    return packages
      .filter((p) => p.kind === 'app' && p.upgrade?.command)
      .map((p) => p.upgrade.command);
  }

  // The docker build command that turns `baseRef` into the app-patched copy, tagged <tag>-patched.
  function appPatchBuild(plan) {
    return ['build', '--pull=false', '--progress=plain', '--label', `captain.app-patch-base=${plan.baseId}`,
      '-t', plan.output, '-f', path.join(plan.dir, 'Dockerfile'), plan.dir];
  }

  function writeAppPatchDockerfile(plan, baseRef, commands) {
    plan.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-app-patch-'));
    fs.writeFileSync(path.join(plan.dir, 'Dockerfile'), ['FROM ' + baseRef, ...commands.map((c) => `RUN ${c}`)].join('\n'));
    return plan;
  }

  // After an OS patch switched an image, build the app-patched copy on top of it and switch again.
  async function chainAppPatch(imageId, entry) {
    if (!entry.apply || !entry.patchedId) return;
    const commands = appPatchCommands(ctx.scanner.detail(imageId));
    if (!commands.length) return;
    const baseRef = entry.plan?.output;
    if (!baseRef) return;
    const plan = { output: baseRef, baseId: entry.patchedId, dir: null };
    entry.appPatch = { status: 'running', output: baseRef, applyJobId: null };
    ctx.patchState.appliedInFlight += 1;
    try {
      writeAppPatchDockerfile(plan, baseRef, commands);
      const job = ctx.jobs.trackedJob(`app patch ${baseRef}`, [appPatchBuild(plan)], {
        kind: 'patch', target: baseRef, detail: 'app',
      });
      await awaitJob(job.jobId);
      const applied = await ctx.apply.securityApplyPatch({ imageId: entry.patchedId, source: 'app' });
      entry.appPatch = {
        status: 'done', output: baseRef, applyJobId: applied.jobId || null,
        applyManual: applied.manual || [], applyStandalone: applied.standalone || [], applyBlocked: applied.blocked || [],
      };
    } catch (e) {
      entry.appPatchError = e.message || 'app patch failed';
      entry.appPatch.status = 'failed';
    } finally {
      ctx.patchState.appliedInFlight -= 1;
      if (plan.dir) fs.rmSync(plan.dir, { recursive: true, force: true });
    }
  }

  // An app-only patch plan (no system package fix, but app libraries can be upgraded in a build).
  async function appPatchPlan(imageId) {
    const detail = ctx.scanner.detail(imageId);
    const commands = appPatchCommands(detail);
    if (!commands.length) return null;
    const target = (await ctx.targets.imageTargets(true)).find((t) => t.imageId === imageId);
    if (!target) return null;
    if (target.users.length && target.users.every((u) => u.self)) return null;
    const ref = target.refs[0] || target.tags[0] || null;
    if (!ref || !validRef(ref) || ref.includes('@')) return null;
    const base = await docker.getImage(imageId).inspect().catch(() => null);
    if (!base?.Id) return null;
    const plan = { output: patchedRefFor(ref), baseId: imageId, dir: null };
    writeAppPatchDockerfile(plan, ref, commands);
    return plan;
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
      const r = await ctx.apply.securityApplyPatch({ imageId, source: 'os' });
      entry.applyJobId = r.jobId || null;
      entry.applyManual = r.manual || [];
      entry.applyStandalone = r.standalone || [];
      entry.applyBlocked = r.blocked || [];
      // Wait for the recreate so the next image in the same project doesn't hit the project lock.
      let switched = true;
      if (entry.apply && entry.applyJobId) {
        try { await awaitJob(entry.applyJobId); } catch { switched = false; }
      }
      if (switched) await chainAppPatch(imageId, entry);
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
      const r = await ctx.apply.securityApplyPatch({ imageId, source: 'app' });
      entry.applyJobId = r.jobId || null;
      entry.applyManual = r.manual || [];
      entry.applyStandalone = r.standalone || [];
      entry.applyBlocked = r.blocked || [];
    },
    cleanup: async (plan) => { if (plan?.dir) fs.rmSync(plan.dir, { recursive: true, force: true }); },
    dataDir,
    file: 'app-patches.json',
  });

  async function patchInfo(imageId, ref, summary, keys) {
    const tool = await copaStatus();
    const e = patcher.get(imageId);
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
    return { available: tool.available, reason: tool.available ? null : tool.reason, plan: patchPlan({ ref, scan: summary }), result };
  }

  /**
   * Patch an image's system packages with copa into <tag>-patched, then scan the result.
   * With `all`, queue every scanned image with fixable system packages that isn't patched yet.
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
          if (app) appItems.push({ imageId: t.imageId, plan: app, apply: true });
        }
      }
      const queued = patcher.startAll(items);
      const appQueued = appPatcher.startAll(appItems);
      return { queued: queued + appQueued, osQueued: queued, appQueued };
    }
    if (!validImageId(imageId)) throw httpError(400, 'bad image id');
    const target = (await ctx.targets.imageTargets()).find((t) => t.imageId === imageId);
    if (!target) throw httpError(404, 'image is not used by any container');
    let plan = patchPlan({ ref: target.refs[0] || null, scan: ctx.scanner.detail(imageId) });
    if (!plan.ok) throw httpError(409, plan.reason);
    const tool = await copaStatus();
    if (!tool.available) throw httpError(409, tool.reason);
    assertDiskSpace('patch this image');
    plan = await preparePatchPlan(imageId, plan);
    try {
      return await patcher.start(imageId, plan, { apply });
    } catch (e) {
      if (plan.copaInput) await removePrepImage(plan.copaInput);
      throw httpError(e.status || 500, explainFailure(e.message, { action: 'Starting patch', fallback: e.message }));
    }
  }

  return {
    copaStatus, preparePatchPlan, patchInfo, securityPatch,
    appPatchCommands, appPatchBuild, writeAppPatchDockerfile, awaitJob, chainAppPatch, appPatchPlan,
    patcher, appPatcher,
  };
}
