import fs from 'node:fs';
import path from 'node:path';

/** Latest deploy record per project, persisted under /data/deploys.json. */
export function createDeployStore({ dataDir = null } = {}) {
  const file = dataDir ? path.join(dataDir, 'deploys.json') : null;
  let records = {};

  const persist = () => {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(records));
      fs.renameSync(`${file}.tmp`, file);
    } catch { /* read-only volume */ }
  };

  if (file) {
    try { records = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { records = {}; }
  }

  return {
    get: (project) => (records[project] ? { ...records[project] } : null),
    set(project, record) {
      records[project] = { ...record, project };
      persist();
      return { ...records[project] };
    },
    list: () => Object.values(records).map((r) => ({ ...r })),
  };
}
