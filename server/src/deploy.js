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

/** Decide whether containers of a deployed project look healthy. */
export function evaluateDeployHealth(containers = []) {
  let pending = false;
  for (const c of containers) {
    const name = (c.Name || c.Id || '').replace(/^\//, '') || 'container';
    const state = c.State?.Status;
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
