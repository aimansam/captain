import fs from 'node:fs';
import path from 'node:path';
import { readState, writeState } from './db.js';
import { exportActionHistory, restoreActionHistory } from './actions.js';

// State files included in a backup. Credentials/attempt logs, trivy cache and temp files are excluded.
export const BACKUP_FILES = [
  'applied-patches.json', 'app-patches.json', 'config-review.json', 'patches.json',
  'rebuild-jobs.json', 'scan-history.json', 'scan-results.json', 'score-history.json',
  'deploys.json', 'action-history.json',
];
// These documents live in SQLite (captain.db); the others are still JSON files.
const DOC_FILES = new Set([
  'applied-patches.json', 'app-patches.json', 'patches.json', 'scan-history.json', 'scan-results.json',
]);
const FORMAT = 'captain-backup';
const VERSION = 1;
const MAX_BYTES = 20 * 1024 * 1024;

export function createBackupStore({ dataDir }) {
  return {
    exportState() {
      const files = {};
      for (const name of BACKUP_FILES) {
        let value;
        if (name === 'action-history.json') {
          const items = exportActionHistory(dataDir);
          if (!items?.length && !fs.existsSync(path.join(dataDir, name))) continue;
          value = items || [];
        } else if (DOC_FILES.has(name)) {
          value = readState(dataDir, name);
        }
        if (value === undefined) {
          try {
            value = JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8'));
          } catch { continue; }
        }
        const text = JSON.stringify(value);
        if (text.length > MAX_BYTES) continue;
        files[name] = value;
      }
      return { format: FORMAT, version: VERSION, createdAt: new Date().toISOString(), files };
    },

    restoreState(backup) {
      if (!backup || backup.format !== FORMAT) throw Object.assign(new Error('not a Captain backup'), { status: 400 });
      if (backup.version !== VERSION) throw Object.assign(new Error(`unsupported backup version ${backup.version}`), { status: 400 });
      if (!backup.files || typeof backup.files !== 'object') throw Object.assign(new Error('backup has no files'), { status: 400 });
      const entries = Object.entries(backup.files).filter(([name]) => BACKUP_FILES.includes(name));
      if (!entries.length) throw Object.assign(new Error('backup has no recognised state files'), { status: 400 });
      const encoded = entries.map(([name, value]) => [name, JSON.stringify(value)]);
      if (encoded.some(([, text]) => text.length > MAX_BYTES)) throw Object.assign(new Error('backup file too large'), { status: 400 });
      fs.mkdirSync(dataDir, { recursive: true });
      // Write every file to a temp path first, then rename, so a failed restore does not leave partial files.
      const staged = [];
      try {
        for (const [name, text] of encoded) {
          const tmp = path.join(dataDir, `${name}.restore-tmp`);
          fs.writeFileSync(tmp, text);
          staged.push([tmp, path.join(dataDir, name)]);
        }
        // Update the database documents next, then expose the legacy JSON files for compatibility.
        for (const [name, value] of entries) {
          if (name === 'action-history.json') restoreActionHistory(dataDir, value);
          else if (DOC_FILES.has(name)) writeState(dataDir, name, value);
        }
        for (const [tmp, target] of staged) fs.renameSync(tmp, target);
      } finally {
        for (const [tmp] of staged) fs.rmSync(tmp, { force: true });
      }
      return { restored: entries.map(([name]) => name), restartRequired: true };
    },
  };
}
