// "What changed since I last looked" for configuration findings. The baseline is the set of open
// findings when the user last pressed "Mark as reviewed" (or when Captain first saw them).
import fs from 'node:fs';
import path from 'node:path';
import { CHECKS, ITEM_CHECKS } from './security.js';

/**
 * Findings as `container|check` keys, or `container|check|item` for checks that can find several
 * things (ports, paths...), so one more open port on a container is a change too.
 */
export const findingKeys = (name, findings) => findings.flatMap((f) =>
  (ITEM_CHECKS.has(f.check) && f.items?.length ? f.items.map((i) => `${name}|${f.check}|${i}`) : [`${name}|${f.check}`]));

/** Open (not accepted) findings of a buildReport() result. A stopped container's count: it is a setting. */
export const openFindings = (report) => report.checks.flatMap((c) =>
  c.containers.filter((x) => !x.ignored).flatMap((x) => findingKeys(x.name, [{ check: c.check, items: x.items }])));

export const describeKey = (key) => {
  const [name, check, ...item] = key.split('|');
  return {
    name, check, title: CHECKS[check]?.title || check, severity: CHECKS[check]?.severity || 'low', detail: item.join('|'),
  };
};

// Before 0.18 a baseline had no items. What is open now stands for them, so the update itself doesn't
// list every port as new.
function withItems(before, after) {
  return before.flatMap((k) => {
    if (!ITEM_CHECKS.has(k.split('|')[1])) return [k];
    const items = after.filter((x) => x.startsWith(`${k}|`));
    return items.length ? items : [k];
  });
}

export function diffFindings(before = [], after = []) {
  const a = new Set(before);
  const b = new Set(after);
  return {
    fixed: before.filter((k) => !b.has(k)).map(describeKey),
    added: after.filter((k) => !a.has(k)).map(describeKey),
  };
}

/** @param dataDir where to keep the baseline; null keeps it in memory only */
export function createReviewStore({ dataDir = null } = {}) {
  const file = dataDir && path.join(dataDir, 'config-review.json');
  let baseline = null;
  if (file) {
    try {
      const b = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(b.open) && Number.isFinite(b.at)) baseline = b;
    } catch { /* first run */ }
  }
  const save = (open, at = Date.now()) => {
    baseline = { at, items: true, open: [...open] };
    if (file) {
      try {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(baseline));
        fs.renameSync(`${file}.tmp`, file);
      } catch { /* read-only volume: the baseline lasts until restart */ }
    }
  };
  return {
    /** Changes since the baseline. The first call sets the baseline. */
    changes(open) {
      if (!baseline) save(open);
      else if (!baseline.items) save(withItems(baseline.open, open), baseline.at);
      return { since: baseline.at, ...diffFindings(baseline.open, open) };
    },
    review: (open) => { save(open); return { since: baseline.at }; },
  };
}
