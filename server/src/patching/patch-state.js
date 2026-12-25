import { validImageId } from '../security/scanner.js';
import { createStateDoc } from '../core/db.js';

// The applied-patch switch records: which tag was retagged to which patched copy, and what the
// original image was, so switches can be reverted. Persisted across restarts in SQLite.
export function createPatchState({ dataDir }) {
  const doc = createStateDoc(dataDir, 'applied-patches.json');
  let applied = doc.read() || {};

  const save = () => { doc.write(applied); };

  let appliedInFlight = 0;

  const entryFor = (imageId) => {
    if (applied[imageId]) return { key: imageId, entry: applied[imageId] };
    const key = Object.keys(applied).find((k) => applied[k].patchedId === imageId);
    return key ? { key, entry: applied[key] } : null;
  };

  const forImage = (imageId) => entryFor(imageId)?.entry || null;

  const backupIds = () => new Set(Object.values(applied).flatMap((e) => Object.values(e.tags || {}).filter(validImageId)));
  // The patched copies switches point at. Until the containers are recreated (by hand, when their
  // compose folder isn't mounted) nothing runs them, but the switch still needs them.
  const patchedIds = () => new Set(Object.values(applied).map((e) => e?.patchedId).filter(validImageId));

  // Patched copies that were reverted or rolled back, by the image they were built for: the
  // automatic switch must not put one back (the copy stays in Docker, still labelled for it).
  // Switching to it on purpose clears the mark.
  const declinedDoc = createStateDoc(dataDir, 'declined-patches.json');
  let declined = declinedDoc.read() || {};
  const MAX_DECLINED = 200;
  const decline = (imageId, patchedId) => {
    if (!validImageId(imageId) || !validImageId(patchedId)) return;
    declined[imageId] = { patchedId, at: Date.now() };
    const keys = Object.keys(declined);
    if (keys.length > MAX_DECLINED) {
      declined = Object.fromEntries(Object.entries(declined).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_DECLINED));
    }
    declinedDoc.write(declined);
  };
  const isDeclined = (imageId, patchedId) => declined[imageId]?.patchedId === patchedId;
  const undecline = (imageId) => {
    if (!declined[imageId]) return;
    delete declined[imageId];
    declinedDoc.write(declined);
  };

  return {
    get applied() { return applied; },
    set applied(v) { applied = v; },
    save,
    get appliedInFlight() { return appliedInFlight; },
    set appliedInFlight(v) { appliedInFlight = v; },
    entryFor,
    for: forImage,
    backupIds,
    patchedIds,
    decline,
    isDeclined,
    undecline,
  };
}
