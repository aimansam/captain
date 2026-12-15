/** Deployment policy controls (env configured). */
export function deployPolicy() {
  return {
    requireDigestPin: process.env.POLICY_REQUIRE_DIGEST_PIN === 'true',
    blockMajorVersions: process.env.POLICY_BLOCK_MAJOR_VERSIONS !== 'false',
    requireHealthCheck: process.env.POLICY_REQUIRE_HEALTH_CHECK === 'true' || process.env.DEPLOY_HEALTH_CHECK !== 'false',
    requireApproval: process.env.POLICY_REQUIRE_APPROVAL === 'true',
  };
}

/** Decide whether an applied image patch is stale or older than the allowed age. */
export function patchState(applied, update, { now = Date.now(), maxAgeDays = 30 } = {}) {
  if (!applied) return null;
  const ageDays = applied.at ? Math.max(0, Math.floor((now - applied.at) / 86_400_000)) : null;
  const expired = Boolean(maxAgeDays > 0 && ageDays != null && ageDays >= maxAgeDays);
  const c = update?.candidates || {};
  const upstreamNewer = Boolean(update?.status === 'done' && (update.newerBuild || c.patch || c.minor || c.major));
  return {
    source: applied.source || 'os',
    patchedId: applied.patchedId || null,
    ageDays,
    expired,
    upstreamNewer,
    maxAgeDays,
  };
}
