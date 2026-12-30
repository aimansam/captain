// What an image's update check found, for the Updates page and the Dashboard's Updates figure: both
// have to put an image in the same group. Pure, so it is tested.

/**
 * 'build' (same tag, rebuilt), 'version' (newer patch or minor, or only a latest tag to move to),
 * 'major' (a new major version only), 'current', 'local' (not in a public registry), 'unchecked',
 * 'checking' or 'error'.
 */
export function updateGroup(i) {
  const u = i.update;
  if (!i.ref) return 'local';
  if (!u || u.status === 'never') return 'unchecked';
  if (u.status === 'checking') return 'checking';
  if (u.status === 'error') return 'error';
  if (u.inRegistry === false) return 'local';
  if (u.newerBuild) return 'build';
  const c = u.candidates || {};
  if (c.patch || c.minor) return 'version';
  // Before latest: a repository with a new major nearly always has a latest tag too.
  if (c.major) return 'major';
  return c.latest ? 'version' : 'current';
}

/**
 * How many images have an update, and how many that number speaks for: { updates, checked, local,
 * major, unchecked }. A new major version alone is not an update: moving to it is a choice. While an
 * image is checked again, what the last check found counts.
 */
export function updateCounts(images = []) {
  const out = { updates: 0, checked: 0, local: 0, major: 0, unchecked: 0 };
  for (const i of images) {
    const u = i.update;
    const settled = u?.status === 'checking' && u.checkedAt ? { ...i, update: { ...u, status: 'done' } } : i;
    const g = updateGroup(settled);
    if (g === 'local') out.local += 1;
    else if (g === 'unchecked' || g === 'checking' || g === 'error') out.unchecked += 1;
    else {
      out.checked += 1;
      if (g === 'major') out.major += 1;
      else if (g === 'build' || u.candidates?.patch || u.candidates?.minor) out.updates += 1;
    }
  }
  return out;
}

/** "2 checked, 6 built here, 1 new major": what the number of updates covers. Lines break between parts only. */
export function updateCoverage({ checked = 0, local = 0, major = 0, unchecked = 0 } = {}) {
  return [
    checked && `${checked} checked`,
    local && `${local} built here`,
    unchecked && `${unchecked} not checked`,
    major && `${major} new major`,
  ].filter(Boolean).map((part) => part.replaceAll(' ', '\u00a0')).join(', ');
}
