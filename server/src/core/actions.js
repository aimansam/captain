import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { currentActor } from './actor.js';
import { getDb } from './db.js';

const ACTIVE = new Set(['queued', 'running']);
const LEGACY_MARKER = '__migrated__:action-history.json';

function rowToItem(row) {
  try {
    const item = JSON.parse(row.data);
    return item && typeof item === 'object' && item.id ? item : null;
  } catch {
    return null;
  }
}

const parseRows = (rows) => rows.map(rowToItem).filter(Boolean);

function insertAction(db, item) {
  db.prepare(`
    INSERT INTO actions (id, kind, target, project, status, job_id, detail, error, at, ended_at, action_key, data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    item.id, item.kind || 'action', item.target || '', item.project ?? null, item.status || 'running',
    item.jobId ?? null, item.detail ?? null, item.error ?? null, item.at ?? Date.now(), item.endedAt ?? null,
    item.key ?? null, JSON.stringify(item),
  );
}

function updateAction(db, item) {
  db.prepare(`
    UPDATE actions SET kind = ?, target = ?, project = ?, status = ?, job_id = ?, detail = ?, error = ?,
      at = ?, ended_at = ?, action_key = ?, data = ? WHERE id = ?
  `).run(
    item.kind || 'action', item.target || '', item.project ?? null, item.status || 'running',
    item.jobId ?? null, item.detail ?? null, item.error ?? null, item.at ?? Date.now(), item.endedAt ?? null,
    item.key ?? null, JSON.stringify(item), item.id,
  );
}

function markMigrated(db) {
  try {
    db.prepare(`
      INSERT INTO state_docs (name, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(LEGACY_MARKER, '1', Date.now());
  } catch { /* read-only */ }
}

function migrated(db) {
  try { return Boolean(db.prepare('SELECT value FROM state_docs WHERE name = ?').get(LEGACY_MARKER)); }
  catch { return true; }
}

function readLegacyItems(dataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'action-history.json'), 'utf8'));
    return Array.isArray(raw) ? raw.filter((i) => i?.id) : [];
  } catch { return []; }
}

/** Persistent recent-action log (updates, rebuilds, patches, applies, reverts, rollbacks, cleanup). */
export function createActionLog({
  dataDir = null,
  max = null,
  maxAgeDays = null,
  now = Date.now,
} = {}) {
  // Read on use, so a change on the Settings page applies without a restart.
  const keepOf = () => {
    const m = max ?? (Number(process.env.ACTION_HISTORY_MAX) || 200);
    return Math.max(1, Number.isFinite(m) ? Math.trunc(m) : 200);
  };
  const daysOf = () => {
    const d = maxAgeDays ?? (Number(process.env.ACTION_HISTORY_DAYS) || 90);
    return Math.max(1, Number.isFinite(d) ? d : 90);
  };
  const db = getDb(dataDir);
  let items = [];

  const prune = () => {
    const cutoff = now() - daysOf() * 86_400_000;
    const next = items.filter((i) => (i.at || 0) >= cutoff).sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, keepOf());
    const changed = next.length !== items.length;
    if (changed) {
      const keepIds = new Set(next.map((i) => i.id));
      const removed = items.filter((i) => !keepIds.has(i.id)).map((i) => i.id);
      items = next;
      if (db && removed.length) {
        try {
          const del = db.prepare('DELETE FROM actions WHERE id = ?');
          for (const id of removed) del.run(id);
        } catch { /* read-only */ }
      }
    }
    return changed;
  };

  if (db) {
    try {
      if (!migrated(db)) {
        const legacy = readLegacyItems(dataDir);
        if (legacy.length) {
          db.exec('BEGIN');
          try {
            for (const item of [...legacy].reverse()) insertAction(db, item);
            db.exec('COMMIT');
          } catch (e) {
            try { db.exec('ROLLBACK'); } catch { /* ignore */ }
            throw e;
          }
        }
        markMigrated(db);
      }
      items = parseRows(db.prepare('SELECT data FROM actions ORDER BY at DESC, rowid DESC').all());
      let changed = false;
      for (const i of items) {
        if (i.status === 'running') {
          i.status = 'interrupted';
          i.error = i.error || 'Captain restarted during this action';
          i.endedAt = i.endedAt || now();
          changed = true;
          try { updateAction(db, i); } catch { /* read-only */ }
        }
      }
      if (changed || prune()) prune();
    } catch (e) {
      // Keep whatever was loaded (or the legacy history) if a database row is unreadable.
      console.error(`[actions] could not load action history: ${e.message}`);
    }
  }

  const update = (id, patch) => {
    const item = items.find((i) => i.id === id);
    if (!item) return null;
    Object.assign(item, patch);
    if (db) {
      try { updateAction(db, item); } catch { /* read-only */ }
    }
    prune();
    return { ...item };
  };

  return {
    get max() { return keepOf(); },
    get maxAgeDays() { return daysOf(); },
    add(entry) {
      const { key: entryKey, actionKey, deduped: _ignored, ...rest } = entry || {};
      const key = entryKey ?? actionKey ?? null;
      if (key) {
        const active = items.find((i) => i.key === key && ACTIVE.has(i.status));
        if (active) return { ...active, deduped: true };
      }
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
        by: currentActor(), // who asked for it; null is Captain itself
        ...rest,
        ...(key ? { key } : {}),
      };
      if (db) {
        try { insertAction(db, item); } catch {
          if (key) {
            try {
              const active = db.prepare(
                "SELECT data FROM actions WHERE action_key = ? AND status IN ('queued', 'running') LIMIT 1",
              ).get(key);
              const existing = active && rowToItem(active);
              if (existing) return { ...existing, deduped: true };
            } catch { /* fall through to memory */ }
          }
          // A database write failure must not block the action; keep the entry in memory.
        }
      }
      items.unshift(item);
      prune();
      return { ...item };
    },
    update,
    list({ limit = 50 } = {}) {
      if (prune()) { /* already persisted by prune */ }
      return items.slice(0, Math.max(1, Math.min(keepOf(), Number(limit) || 50))).map((i) => ({ ...i }));
    },
  };
}

/** Full action list for backup export, including actions older than the API retention window. */
export function exportActionHistory(dataDir) {
  const db = getDb(dataDir);
  if (db) {
    try {
      if (!migrated(db)) return readLegacyItems(dataDir);
      return parseRows(db.prepare('SELECT data FROM actions ORDER BY at DESC, rowid DESC').all());
    } catch { /* fall through to legacy file */ }
  }
  return readLegacyItems(dataDir);
}

/** Replace the stored action history from a backup. */
export function restoreActionHistory(dataDir, list) {
  const db = getDb(dataDir);
  if (!db) return;
  const valid = (Array.isArray(list) ? list : []).filter((i) => i?.id);
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM actions');
    for (const item of [...valid].reverse()) insertAction(db, item);
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  }
  markMigrated(db);
}
