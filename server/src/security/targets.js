import fs from 'node:fs';
import path from 'node:path';
import { validImageId, validRef } from './scanner.js';
import { canonicalRef, isBackupTag, patchedRefFor } from '../patching/refs.js';
import { composeSpec, isRebuildable } from '../deploy/rebuild.js';
import { isActive } from '../containers/states.js';

const isRef = (s) => typeof s === 'string' && s && !s.startsWith('sha256:') && !/^[0-9a-f]{12,64}$/.test(s);

export const updateSummary = (u) => u && {
  status: u.status, error: u.error || null, checkedAt: u.checkedAt || null, tag: u.tag,
  inRegistry: u.inRegistry ?? null, newerBuild: u.newerBuild ?? false, candidates: u.candidates || {},
  tagsError: u.tagsError || null,
};

export const patchResultSummary = (e) => e && {
  status: e.status, output: e.plan.output, jobId: e.jobId, error: e.error || null, startedAt: e.startedAt || null,
  autoApply: Boolean(e.apply), applyDone: Boolean(e.applyDone), applyError: e.applyError || null, applyJobId: e.applyJobId || null,
  applyManual: e.applyManual || [], applyStandalone: e.applyStandalone || [], applyBlocked: e.applyBlocked || [],
  appPatch: e.appPatch ? { status: e.appPatch.status, output: e.appPatch.output || null, applyJobId: e.appPatch.applyJobId || null } : null,
  appPatchError: e.appPatchError || null,
};

const composeBlockReason = (spec) => {
  if (!spec?.dir) return 'container has no compose project labels';
  if (!fs.existsSync(spec.dir)) {
    return fs.existsSync(path.dirname(spec.dir))
      ? `compose directory ${spec.dir} is gone (moved or deleted on the host); Adopt into Compose on the Compose tab writes a new compose file from its containers`
      : `compose directory ${spec.dir} is not available inside Captain (mount it at the same path)`;
  }
  const missing = (spec.files || []).filter((f) => !fs.existsSync(f));
  if (missing.length) return `compose file ${missing.join(', ')} is not available inside Captain`;
  return 'compose project is not rebuildable from Captain';
};

export function createImageTargets(ctx) {
  const { docker, isSelf, PROJECT_LABEL } = ctx;

  // imageTargets feeds every security endpoint; a brief cache stops them re-listing Docker each time.
  let imageTargetsCache = { at: 0, value: null };
  const IMAGE_TARGETS_TTL_MS = 5000;

  async function computeImageTargets() {
    const [containers, images] = await Promise.all([
      docker.listContainers({ all: true }),
      docker.listImages(),
    ]);
    const byId = new Map(images.map((im) => [im.Id, {
      imageId: im.Id,
      tags: (im.RepoTags || []).filter((t) => t !== '<none>:<none>'),
      digests: (im.RepoDigests || []).map((d) => d.split('@')[1]).filter(Boolean),
      size: im.Size,
      labels: im.Labels || {},
      containers: [],
      users: [],
      refs: [],
      digestPinned: false,
      staleContainers: [],
      patched: false,
      patchSource: null,
    }]));
    const tagToId = new Map();
    for (const im of images) for (const tag of im.RepoTags || []) tagToId.set(tag, im.Id);
    // If an update pulled a tag back to upstream, the applied patch is no longer on the tag: drop
    // the stale record instead of pretending the containers run the old patched copy.
    let appliedEntries;
    if (ctx.patchState.appliedInFlight) {
      appliedEntries = Object.entries(ctx.patchState.applied);
    } else {
      let changed = false;
      appliedEntries = [];
      for (const [key, e] of Object.entries(ctx.patchState.applied)) {
        const active = Object.keys(e?.tags || {}).some((ref) => tagToId.get(canonicalRef(ref)) === e.patchedId);
        if (!active) {
          const ref = Object.keys(e?.tags || {})[0] || key.slice(7, 19);
          console.warn(`[patch] ${ref} no longer points to its patched copy; clearing applied patch state`);
          delete ctx.patchState.applied[key];
          ctx.patches.patcher.forget(key);
          changed = true;
          // A tag that is gone altogether (its patched copy was deleted) rather than moved to a newer
          // image: put the original back on it, so the containers' image keeps its name. Otherwise
          // only its backup tag would be left, and the next patch would be named after that.
          const missing = Object.fromEntries(Object.entries(e?.tags || {})
            .filter(([tag, id]) => validRef(tag) && !isBackupTag(tag) && !tagToId.has(canonicalRef(tag)) && byId.has(id)));
          const restored = await ctx.apply.restoreTags(missing).catch(() => []);
          for (const tag of restored) {
            const id = missing[tag];
            tagToId.set(canonicalRef(tag), id);
            if (!byId.get(id).tags.includes(canonicalRef(tag))) byId.get(id).tags.push(canonicalRef(tag));
          }
          if (restored.length) console.warn(`[patch] put the original image back on ${restored.join(', ')}`);
          await ctx.apply.removeBackups(e?.tags || {}).catch(() => {});
          continue;
        }
        appliedEntries.push([key, e]);
      }
      if (changed) ctx.patchState.save();
    }
    // A patched copy is what the tag now points at; count containers whose old image ID is still
    // running under the patched copy's image, not under the original backup.
    const remap = new Map();
    const patchedIds = new Set();
    const patchSources = new Map();
    for (const [key, e] of appliedEntries) {
      if (!e?.patchedId || !validImageId(e.patchedId) || !byId.has(e.patchedId)) continue;
      patchedIds.add(e.patchedId);
      patchSources.set(e.patchedId, e.source || 'os');
      for (const id of new Set([key, ...Object.values(e.tags || {})])) {
        if (validImageId(id) && id !== e.patchedId) remap.set(id, e.patchedId);
      }
    }
    for (const c of containers) {
      if (!isActive(c.State)) continue;
      const mappedId = remap.get(c.ImageID) || c.ImageID;
      const t = byId.get(mappedId) || byId.get(c.ImageID);
      if (!t) continue;
      const name = (c.Names?.[0] || c.Id).replace(/^\//, '');
      t.containers.push(name);
      if (mappedId !== c.ImageID) t.staleContainers.push(name);
      t.users.push({
        name,
        project: c.Labels?.[PROJECT_LABEL] || null,
        service: c.Labels?.['com.docker.compose.service'] || null,
        spec: composeSpec(c.Labels),
        self: isSelf(c.Id),
        mounts: (c.Mounts || []).map((m) => ({ type: m.Type, source: m.Source || null, name: m.Name || null })),
      });
      // What the container was started from: the tag to check for updates, even if it moved since.
      if (isRef(c.Image) && !isBackupTag(c.Image) && !t.refs.includes(c.Image)) t.refs.push(c.Image);
    }
    // Backup tags (<tag>-original) are never a name to patch or check for updates by.
    for (const t of byId.values()) for (const tag of t.tags) if (!isBackupTag(tag) && !t.refs.includes(tag)) t.refs.push(tag);
    for (const t of byId.values()) {
      const ap = ctx.patchState.for(t.imageId);
      if (!ap) continue;
      const refs = Object.keys(ap.tags || {}).filter((r) => validRef(r) && !isBackupTag(r));
      t.refs = [...refs, ...t.refs.filter((r) => !refs.includes(r))];
    }
    for (const t of byId.values()) {
      t.patched = patchedIds.has(t.imageId);
      t.patchSource = patchSources.get(t.imageId) || null;
      t.digestPinned = t.refs.some((r) => r.includes('@'));
      t.patchedReady = null;
      const ap = ctx.patchState.for(t.imageId);
      for (const ref of t.refs) {
        if (!validRef(ref) || ctx.apply.isBackupRef(ref)) continue;
        const tag = patchedRefFor(ref);
        const id = tagToId.get(tag);
        if (id && id !== t.imageId) {
          // App-patch builds are labelled with the base image ID; accept older app builds too when
          // the tag already existed as applied and changed to a new image. Stale tags after an
          // upstream update are not labelled, so they stay "os" and are not auto-switched.
          const ready = byId.get(id);
          const labeledApp = ready?.labels?.['captain.app-patch-base'] === t.imageId;
          const rebuiltAfterApply = Boolean(ap && ap.patchedId && ap.patchedId !== id);
          t.patchedReady = { ref, tag, imageId: id, kind: labeledApp || rebuiltAfterApply ? 'app' : 'os' };
          break;
        }
      }
    }
    return [...byId.values()].filter((t) => t.containers.length);
  }

  async function imageTargets(force = false) {
    if (!force && imageTargetsCache.value && Date.now() - imageTargetsCache.at < IMAGE_TARGETS_TTL_MS) {
      return imageTargetsCache.value;
    }
    imageTargetsCache = { at: Date.now(), value: await computeImageTargets() };
    return imageTargetsCache.value;
  }

  function applyPlan(target) {
    const projects = new Map();
    const standalone = [];
    const backups = new Map();
    for (const u of target.users) {
      for (const m of u.mounts || []) {
        if (m.type === 'bind' && m.source) backups.set(`b:${m.source}`, { type: 'bind', label: m.source });
        else if (m.type === 'volume' && m.name) backups.set(`v:${m.name}`, { type: 'volume', label: m.name });
      }
      if (!u.project) { standalone.push(u.name); continue; }
      const rebuildable = isRebuildable(u.spec);
      const p = projects.get(u.project) || {
        project: u.project, services: [], containers: [], self: false,
        rebuildable, dir: u.spec?.dir || null, files: u.spec?.files || [],
        reason: rebuildable ? null : composeBlockReason(u.spec),
      };
      if (u.service && !p.services.includes(u.service)) p.services.push(u.service);
      p.containers.push(u.name);
      p.self ||= u.self;
      projects.set(u.project, p);
    }
    return { projects: [...projects.values()], standalone, backups: [...backups.values()] };
  }

  // Drop stale patch records so they don't shadow the real state: failed patches are terminal, and a
  // "done" patch whose image isn't actually switched anymore must be re-patched.
  function forgetStalePatches(targets) {
    for (const t of targets) {
      const pe = ctx.patches.patcher.get(t.imageId);
      if (pe && (pe.status === 'failed' || (pe.status === 'done' && !ctx.patchState.for(t.imageId)))) ctx.patches.patcher.forget(t.imageId);
      const ae = ctx.patches.appPatcher.get(t.imageId);
      if (ae && (ae.status === 'failed' || (ae.status === 'done' && !ctx.patchState.for(t.imageId)))) ctx.patches.appPatcher.forget(t.imageId);
    }
  }

  return { imageTargets, computeImageTargets, applyPlan, forgetStalePatches };
}
