import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// SQLite state store for Captain (/data/captain.db). JSON documents keep the same shapes as the
// old state files, and legacy files are imported once when a document is first read.

const DB_FILE = 'captain.db';
const databases = new Map();

export function getDb(dataDir) {
  if (!dataDir) return null;
  const dir = path.resolve(dataDir);
  if (databases.has(dir)) return databases.get(dir);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(path.join(dir, DB_FILE));
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS state_docs (
        name TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS actions (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        target TEXT NOT NULL DEFAULT '',
        project TEXT,
        status TEXT NOT NULL,
        job_id TEXT,
        detail TEXT,
        error TEXT,
        at INTEGER NOT NULL,
        ended_at INTEGER,
        action_key TEXT,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS actions_at_idx ON actions(at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS actions_active_key_idx
        ON actions(action_key)
        WHERE action_key IS NOT NULL AND status IN ('queued', 'running');
    `);
    // It holds the API tokens saved on the Settings page. SQLite gives its -wal and -shm files the
    // database's mode when it makes them; ones from an older version are changed here.
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.chmodSync(path.join(dir, DB_FILE + suffix), 0o600); } catch { /* not there, or a volume without modes */ }
    }
    databases.set(dir, db);
    return db;
  } catch (e) {
    console.error(`[db] could not open ${path.join(dir, DB_FILE)}: ${e.message}`);
    return null;
  }
}

export function readState(dataDir, name) {
  const db = getDb(dataDir);
  if (!db) return undefined;
  try {
    const row = db.prepare('SELECT value FROM state_docs WHERE name = ?').get(name);
    if (!row) return undefined;
    return JSON.parse(row.value);
  } catch {
    return undefined;
  }
}

export function writeState(dataDir, name, value) {
  const db = getDb(dataDir);
  if (!db) return false;
  try {
    db.prepare(`
      INSERT INTO state_docs (name, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(name, JSON.stringify(value), Date.now());
    return true;
  } catch { /* read-only volume: state stays in memory */ }
  return false;
}

/**
 * A persisted JSON document. Reads the database first, importing `legacyFile` once if the
 * document has not been written yet, then falls back to `fallback` (undefined by default).
 */
export function createStateDoc(dataDir, name, { legacyFile = name, fallback, migrate = true } = {}) {
  if (!dataDir) {
    return { read: () => fallback, write: () => {} };
  }
  const db = getDb(dataDir);
  function write(value) {
    if (!db) return false;
    try {
      db.prepare(`
        INSERT INTO state_docs (name, value, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `).run(name, JSON.stringify(value), Date.now());
      return true;
    } catch { /* read-only volume: state stays in memory */ }
    return false;
  }
  function read() {
    if (db) {
      try {
        const row = db.prepare('SELECT value FROM state_docs WHERE name = ?').get(name);
        if (row) return JSON.parse(row.value);
      } catch { /* fall through to legacy import */ }
    }
    if (migrate && legacyFile) {
      try {
        const value = JSON.parse(fs.readFileSync(path.join(dataDir, legacyFile), 'utf8'));
        write(value);
        return value;
      } catch { /* no legacy file */ }
    }
    return fallback;
  }
  return { read, write };
}

export function closeDb(dataDir) {
  const dir = path.resolve(dataDir);
  const db = databases.get(dir);
  if (!db) return;
  try { db.close(); } catch { /* already closed */ }
  databases.delete(dir);
}
