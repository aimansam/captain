// "What changed since I last looked" for configuration findings. The baseline is the set of open
// findings when the user last pressed "Mark as reviewed" (or when Captain first saw them).
import fs from 'node:fs';
import path from 'node:path';
import { CHECKS } from './security.js';

/** Open (not accepted) findings of a buildReport() result, as `container|check` keys. */
export const openFindings = (report) => report.checks.flatMap((c) =>
  c.containers.filter((x) => !x.ignored).map((x) => `${x.name}|${c.check}`));

const describe = (key) => {
  const [name, check] = key.split('|');
  return { name, check, title: CHECKS[check]?.title || check, severity: CHECKS[check]?.severity || 'low' };
};

export function diffFindings(before = [], after = []) {
  const a = new Set(before);
  const b = new Set(after);
  return {
    fixed: before.filter((k) => !b.has(k)).map(describe),
    added: after.filter((k) => !a.has(k)).map(describe),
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
  const save = (open) => {
    baseline = { at: Date.now(), open: [...open] };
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
      return { since: baseline.at, ...diffFindings(baseline.open, open) };
    },
    review: (open) => { save(open); return { since: baseline.at }; },
  };
}
