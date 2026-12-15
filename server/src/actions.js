import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Persistent recent-action log (updates, rebuilds, patches, applies, reverts, rollbacks, cleanup). */
export function createActionLog({
  dataDir = null,
  max = Number(process.env.ACTION_HISTORY_MAX) || 200,
  maxAgeDays = Number(process.env.ACTION_HISTORY_DAYS) || 90,
  now = Date.now,
} = {}) {
  const keep = Math.max(1, Number.isFinite(max) ? Math.trunc(max) : 200);
  const days = Math.max(1, Number.isFinite(maxAgeDays) ? maxAgeDays : 90);
  const file = dataDir ? path.join(dataDir, 'action-history.json') : null;
  let items = [];

  const persist = () => {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(items));
      fs.renameSync(`${file}.tmp`, file);
    } catch { /* read-only volume: keep history in memory */ }
  };

  const prune = () => {
    const cutoff = now() - days * 86_400_000;
    const next = items.filter((i) => (i.at || 0) >= cutoff).slice(0, keep);
    const changed = next.length !== items.length;
    items = next;
    return changed;
  };

  if (file) {
    try {
      items = (JSON.parse(fs.readFileSync(file, 'utf8')) || []).filter((i) => i?.id);
      for (const i of items) {
        if (i.status === 'running') {
          i.status = 'interrupted';
          i.error = i.error || 'Captain restarted during this action';
          i.endedAt = i.endedAt || now();
        }
      }
      prune();
      persist();
    } catch { items = []; }
  }

  const update = (id, patch) => {
    const item = items.find((i) => i.id === id);
    if (!item) return null;
    Object.assign(item, patch);
    prune();
    persist();
    return { ...item };
  };

  return {
    max: keep,
    maxAgeDays: days,
    add(entry) {
      const item = {
        id: crypto.randomUUID(),
        kind: 'action',
        target: '',
        project: null,
        status: 'running',
        jobId: null,
        detail: null,
        error: null,
        at: now(),
        endedAt: null,
        ...entry,
      };
      items.unshift(item);
      prune();
      persist();
      return { ...item };
    },
    update,
    list({ limit = 50 } = {}) {
      if (prune()) persist();
      return items.slice(0, Math.max(1, Math.min(keep, Number(limit) || 50))).map((i) => ({ ...i }));
    },
  };
}
