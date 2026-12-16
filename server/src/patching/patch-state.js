import fs from 'node:fs';
import { validImageId } from '../security/scanner.js';

// The applied-patch switch records: which tag was retagged to which patched copy, and what the
// original image was, so switches can be reverted. Persisted across restarts.
export function createPatchState({ dataDir }) {
  const file = `${dataDir}/applied-patches.json`;
  let applied = {};
  try { applied = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { applied = {}; }

  const save = () => {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(applied));
      fs.renameSync(`${file}.tmp`, file);
    } catch { /* read-only volume: the record lasts until restart */ }
  };

  let appliedInFlight = 0;

  const entryFor = (imageId) => {
    if (applied[imageId]) return { key: imageId, entry: applied[imageId] };
    const key = Object.keys(applied).find((k) => applied[k].patchedId === imageId);
    return key ? { key, entry: applied[key] } : null;
  };

  const forImage = (imageId) => entryFor(imageId)?.entry || null;

  const backupIds = () => new Set(Object.values(applied).flatMap((e) => Object.values(e.tags || {}).filter(validImageId)));

  return {
    get applied() { return applied; },
    set applied(v) { applied = v; },
    save,
    get appliedInFlight() { return appliedInFlight; },
    set appliedInFlight(v) { appliedInFlight = v; },
    entryFor,
    for: forImage,
    backupIds,
  };
}
