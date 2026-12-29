import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { patchGroups } from '../patching.js';

// Counts for the navigation, the Security tabs and the Dashboard: open config issues, images with
// an update, unreviewed changes, and the score. Fetched once for the whole shell.
async function securityCounts() {
  const [checks, images, score] = await Promise.all([api.securityChecks(), api.securityImages(), api.securityScore()]);
  const updates = images.filter((i) => {
    const u = i.update;
    return u?.status === 'done' && (u.newerBuild || u.candidates?.patch || u.candidates?.minor);
  }).length;
  const review = checks.changes ? checks.changes.added.length + checks.changes.fixed.length : 0;
  const scans = images.filter((i) => i.changes && (i.changes.fixed.total || i.changes.added.total)).length;
  return {
    updates,
    changes: review + scans,
    config: checks.summary.high + checks.summary.medium,
    grade: score.grade,
    gradeLimit: score.gradeLimit || null,
    score: score.score,
    delta: score.change?.delta || 0,
    since: score.change?.from || null,
    // For the Dashboard: images with fixable critical findings, images not scanned, the score trend.
    critical: images.filter((i) => i.fixableCounts?.critical > 0).length,
    unscanned: score.coverage ? score.coverage.images - score.coverage.scanned : 0,
    history: score.history || [],
    ...(({ attention, patchable }) => ({ patchAttention: attention.length, patchable: patchable.length }))(patchGroups(images)),
  };
}

/** Refreshes when `key` changes (navigation) and every minute while the page is open. */
export function useSecurityCounts(key) {
  const [counts, setCounts] = useState({});
  const refresh = useCallback(() => { securityCounts().then(setCounts, () => {}); }, []);
  useEffect(refresh, [refresh, key]);
  useEffect(() => {
    const t = setInterval(refresh, 60_000);
    return () => clearInterval(t);
  }, [refresh]);
  return counts;
}
