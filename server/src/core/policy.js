/**
 * Deployment policy controls (env configured). Only settings that change behaviour belong here:
 * the digest-pin, major-version, approval and maintenance-window policies went with automatic updates.
 */
export function deployPolicy(env = process.env) {
  return {
    // The post-update/rebuild health gate. POLICY_REQUIRE_HEALTH_CHECK keeps it on even when
    // DEPLOY_HEALTH_CHECK=false.
    requireHealthCheck: env.POLICY_REQUIRE_HEALTH_CHECK === 'true' || env.DEPLOY_HEALTH_CHECK !== 'false',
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
