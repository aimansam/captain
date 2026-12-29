// Pure helpers for the Cleanup dialog.

/**
 * What ticking "Dangling images" removes: those no container uses, and those whose containers are
 * all ticked in the same cleanup (containers go first). Docker refuses to delete the rest.
 * @param images   the preview's { count, size, inUse: [{ id, size, containers: [{ id, name, running }] }] }
 * @param selected Set of the container IDs ticked for removal
 * @returns { count, size, held: [{ ...image, state: 'goes'|'stopped'|'running' }] }
 */
export function danglingPick(images, selected = new Set()) {
  const held = (images?.inUse || []).map((i) => ({
    ...i,
    state: i.containers.some((c) => c.running) ? 'running' : i.containers.every((c) => selected.has(c.id)) ? 'goes' : 'stopped',
  }));
  const going = held.filter((i) => i.state === 'goes');
  return {
    count: (images?.count || 0) + going.length,
    size: (images?.size || 0) + going.reduce((n, i) => n + (i.size || 0), 0),
    held,
  };
}
