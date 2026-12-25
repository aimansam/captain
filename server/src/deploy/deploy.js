const scanTotal = (sum) => (sum && sum.status === 'done' && typeof sum.total === 'number' ? sum.total : null);

/** Compare previous/current deploy images: digests, changed refs and scan finding totals. */
export function buildDeployChanges(previous = [], current = [], scanOf = () => null) {
  const prevByRef = new Map(previous.map((p) => [p.ref, p]));
  const curByRef = new Map(current.map((c) => [c.ref, c]));
  const refs = new Set([...prevByRef.keys(), ...curByRef.keys()]);
  const changes = [];
  for (const ref of refs) {
    const p = prevByRef.get(ref) || null;
    const c = curByRef.get(ref) || null;
    if (p && c && p.imageId === c.imageId && p.digest === c.digest) continue;
    const scanBefore = p ? (p.scanTotal ?? scanTotal(scanOf(p.imageId))) : null;
    const scanAfter = c ? (c.scanTotal ?? scanTotal(scanOf(c.imageId))) : null;
    changes.push({
      ref,
      previousImageId: p?.imageId || null,
      imageId: c?.imageId || null,
      previousDigest: p?.digest || null,
      digest: c?.digest || null,
      scanBefore,
      scanAfter,
      scanDelta: scanBefore != null && scanAfter != null ? scanAfter - scanBefore : null,
    });
  }
  return changes;
}

/**
 * Decide whether containers of a deployed project look healthy. With `since` (ms), a container
 * created at or after it that has already restarted is in a crash loop: between crashes Docker
 * shows it as running, so the restart count is what gives it away. Older containers the deploy
 * didn't recreate keep their own restart history and are not judged by it.
 */
export function evaluateDeployHealth(containers = [], { since = 0 } = {}) {
  let pending = false;
  for (const c of containers) {
    const name = (c.Name || c.Id || '').replace(/^\//, '') || 'container';
    const state = c.State?.Status;
    const created = Date.parse(c.Created || '') || 0;
    if (since && created >= since - 1000 && (c.RestartCount || 0) > 0) {
      return { status: 'unhealthy', reason: `${name} restarted ${c.RestartCount} time${c.RestartCount === 1 ? '' : 's'} after starting` };
    }
    if (state === 'dead' || state === 'restarting') {
      return { status: 'unhealthy', reason: `${name} is ${state}` };
    }
    if (state === 'exited') {
      if ((c.State?.ExitCode ?? 1) === 0) continue; // one-shot service finished cleanly
      return { status: 'unhealthy', reason: `${name} exited with code ${c.State?.ExitCode}` };
    }
    if (state === 'created' || state === 'removing') { pending = true; continue; }
    if (state !== 'running') {
      return { status: 'unhealthy', reason: `${name} is ${state || 'unknown'}` };
    }
    const health = c.State?.Health?.Status;
    if (health === 'unhealthy') return { status: 'unhealthy', reason: `${name} is unhealthy` };
    if (health === 'starting') pending = true;
  }
  return pending ? { status: 'pending' } : { status: 'healthy' };
}

// How long recreated containers must keep running before they count as healthy: a container
// that crashes a few seconds after start looks fine at the moment `up -d` returns.
export const SETTLE_MS = 20_000;

/**
 * Watch containers until they are healthy for `settleMs`, or until one fails, or `timeoutMs`
 * passes. `inspect()` returns the current container inspections. Resolves to
 * { status: 'healthy'|'unhealthy', reason?, inspections }.
 */
export async function settleHealth({
  inspect, since = 0, settleMs = SETTLE_MS, timeoutMs = 90_000, pollMs = 2000,
  empty = 'no containers are running', now = Date.now, sleep = (ms) => new Promise((r) => { setTimeout(r, ms).unref(); }),
}) {
  const start = now();
  const settle = Math.min(settleMs, timeoutMs);
  for (;;) {
    const inspections = await inspect();
    const r = inspections.length ? evaluateDeployHealth(inspections, { since }) : { status: 'unhealthy', reason: empty };
    if (r.status === 'unhealthy') return { ...r, inspections };
    const elapsed = now() - start;
    if (r.status === 'healthy' && elapsed >= settle) return { ...r, inspections };
    if (elapsed >= timeoutMs) {
      return { status: 'unhealthy', reason: `health checks still starting after ${Math.round(timeoutMs / 1000)}s`, inspections };
    }
    await sleep(pollMs);
  }
}
