import fs from 'node:fs';
import path from 'node:path';

// State files included in a backup. Credentials/attempt logs, trivy cache and temp files are excluded.
export const BACKUP_FILES = [
  'applied-patches.json', 'auto-update.json', 'config-review.json', 'patches.json',
  'rebuild-jobs.json', 'scan-history.json', 'scan-results.json', 'score-history.json',
  'deploys.json', 'action-history.json',
];
const FORMAT = 'captain-backup';
const VERSION = 1;
const MAX_BYTES = 20 * 1024 * 1024;

export function createBackupStore({ dataDir }) {
  return {
    exportState() {
      const files = {};
      for (const name of BACKUP_FILES) {
        try {
          const raw = fs.readFileSync(path.join(dataDir, name), 'utf8');
          if (raw.length > MAX_BYTES) continue;
          files[name] = JSON.parse(raw);
        } catch { /* missing or unreadable files are omitted */ }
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
        for (const [tmp, target] of staged) fs.renameSync(tmp, target);
      } finally {
        for (const [tmp] of staged) fs.rmSync(tmp, { force: true });
      }
      return { restored: entries.map(([name]) => name), restartRequired: true };
    },
  };
}
