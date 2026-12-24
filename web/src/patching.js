// How the Patch and Vulnerabilities pages read an image from GET /api/security/images: what can be
// patched, what is being patched, what has been, and what needs a person. Pure, so it is tested.

export const osPatchable = (i) => Boolean(i.patch?.available && i.patch?.plan?.ok);
export const appPatchable = (i) => Boolean(i.patch?.appPlan?.ok);
export const canPatch = (i) => osPatchable(i) || appPatchable(i);

/** A newer build, patch or minor version upstream: the supported fix, before patching. */
export const hasUpdate = (i) => {
  const u = i.update;
  return Boolean(u?.status === 'done' && u.inRegistry !== false && (u.newerBuild || u.candidates?.patch || u.candidates?.minor));
};

/**
 * A patched copy is stale upstream when the registry has a newer build, patch or minor version of
 * its tag. A new major version alone doesn't count: moving to it is a choice, not a fix.
 */
export const staleUpstream = (i) => Boolean(i.patchState?.upstreamNewer && hasUpdate(i));

/** Findings a patch would fix now: system packages (copa) plus app libraries (a build). */
export const patchFixes = (i) => (osPatchable(i) ? i.patch.plan.fixable || 0 : 0) + (appPatchable(i) ? i.patch.appPlan.fixable || 0 : 0);

/** Which patched copy to switch to: the app build when there is one, else copa's. */
export const patchSource = (i) => (i.patch?.result?.appPatch?.status === 'done' || !osPatchable(i) ? 'app' : 'os');

/** A job is queued, running, building the app layer, or switching containers over. */
export const patchBusy = (i) => {
  const r = i.patch?.result;
  return ['queued', 'running'].includes(r?.status)
    || (r?.status === 'done' && r.autoApply && !r.applyDone && !r.applyError)
    || (r?.status === 'done' && r.appPatch?.status === 'running');
};

export function patchStage(i) {
  const r = i.patch?.result;
  if (r?.status === 'queued') return 'Queued';
  if (r?.status === 'running') return 'Patching system packages';
  if (r?.appPatch?.status === 'running') return 'Building the app patch';
  return 'Switching containers to the patched copy';
}

/** Why an image with fixable findings can't be patched here. */
export function patchBlocked(i) {
  if (i.patch?.appBlocked) return i.patch.appBlocked;
  if (i.patch && !i.patch.available && i.patch.plan?.ok) return i.patch.reason || 'The patch tool is not available.';
  return i.patch?.plan?.reason || 'Nothing in this image can be patched.';
}

/**
 * What needs a person, one entry per problem: a stale patch (older than PATCH_MAX_AGE_DAYS or a
 * newer upstream build), containers still on the old layers, a failed patch or switch, or a patched
 * copy that was built but never put to use.
 */
export function attentionOf(i) {
  const out = [];
  const r = i.patch?.result;
  const s = i.patchState;
  if (staleUpstream(i) || s?.expired) {
    const why = [s.expired && `patched ${s.ageDays} days ago (over ${s.maxAgeDays})`, staleUpstream(i) && 'a newer upstream image is out']
      .filter(Boolean).join(' and ');
    out.push({ kind: 'stale', text: `Stale patch: ${why}.` });
  }
  if (i.pendingRecreate?.length) {
    out.push({ kind: 'recreate', text: `Still running the old layers: ${i.pendingRecreate.join(', ')}.` });
  }
  if (r?.status === 'failed') out.push({ kind: 'failed', text: `Patch failed: ${r.error || 'see the log'}` });
  if (r?.status === 'done' && !patchBusy(i)) {
    if (r.applyError) out.push({ kind: 'switch', text: `Patched, but switching failed: ${r.applyError}` });
    if (r.appPatchError) out.push({ kind: 'app', text: `The app patch failed: ${r.appPatchError}` });
    if (!r.applyDone && !r.applyError && !s) out.push({ kind: 'ready', text: `${r.output} is built but no container uses it yet.` });
  }
  return out;
}

/** The images sorted into the Patch page's sections. Backups of originals are left out. */
export function patchGroups(images = []) {
  const g = { attention: [], progress: [], patchable: [], patched: [], blocked: [], unscanned: [], clean: [] };
  for (const i of images) {
    if (i.backup) continue;
    const busy = patchBusy(i);
    const issues = busy ? [] : attentionOf(i);
    if (busy) g.progress.push(i);
    for (const a of issues) g.attention.push({ image: i, ...a });
    if (i.patchState) g.patched.push(i);
    if (i.status !== 'done') { g.unscanned.push(i); continue; }
    if (busy || issues.length || i.patchState) continue;
    if (!i.fixable) g.clean.push(i);
    else if (canPatch(i)) g.patchable.push(i);
    else g.blocked.push(i);
  }
  g.patchable.sort((a, b) => (b.priority || 0) - (a.priority || 0) || patchFixes(b) - patchFixes(a));
  return g;
}

/** The one-word verdict for an image's row on the Vulnerabilities page, and where it leads. */
export function bestFix(i) {
  if (i.status !== 'done') return { key: 'unscanned', label: 'Not scanned' };
  if (i.patchState) {
    const stale = i.patchState.expired || staleUpstream(i);
    return { key: stale ? 'stale' : 'patched', label: `Patched${i.patchState.ageDays != null ? ` · ${i.patchState.ageDays} d` : ''}`, to: ['patch', i.imageId] };
  }
  if (!i.fixable) return { key: 'none', label: 'Nothing to fix' };
  if (hasUpdate(i)) return { key: 'update', label: 'Update available', to: ['security', 'vulns', i.imageId] };
  if (canPatch(i)) return { key: 'patch', label: `Patchable · ${patchFixes(i)}`, to: ['patch', i.imageId] };
  return { key: 'wait', label: 'No fix here yet' };
}
