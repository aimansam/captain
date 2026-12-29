// Cleanup rules, kept pure (no Docker access) so the real and demo backends share them and tests can pin them.

export const STALE_DAYS = 7;
// A stopped container whose own filesystem holds this much has data that isn't in a volume.
export const DATA_WARN_BYTES = 50 * 1024 ** 2;

const PROJECT_LABEL = 'com.docker.compose.project';
const ANON_VOLUME = /^[0-9a-f]{64}$/;

/**
 * Whether a stopped container is pre-selected for removal. Only old containers that compose can
 * recreate, and that hold no data of their own, are: removing anything else may lose work.
 */
export function judgeContainer({ ageDays = null, project = null, size = 0 }) {
  const stale = ageDays !== null && ageDays >= STALE_DAYS;
  const hasData = size >= DATA_WARN_BYTES;
  const recreatable = Boolean(project);
  return { stale, hasData, recreatable, preselect: stale && recreatable && !hasData };
}

/**
 * Tagged images no container uses, not even a stopped one, biggest first. Dangling images are listed
 * separately and left out here. `local` marks images built on this host (no registry digest): those
 * can't be pulled again, only rebuilt from source. With the containerd image store every image has a
 * digest, local builds included, so there `local` is never set: it can miss, but it never mislabels.
 * `protectedIds` are patch backups kept for Revert, so cleanup doesn't offer them.
 */
export function unusedImages(images = [], containers = [], danglingIds = new Set(), protectedIds = new Set()) {
  const used = new Set(containers.map((c) => c.ImageID));
  return images
    .filter((im) => !used.has(im.Id) && !danglingIds.has(im.Id) && !protectedIds.has(im.Id))
    .map((im) => ({
      id: im.Id,
      tags: (im.RepoTags || []).filter((t) => t !== '<none>:<none>'),
      size: im.Size || 0,
      created: im.Created ? im.Created * 1000 : null,
      local: !(im.RepoDigests || []).length,
    }))
    .sort((a, b) => b.size - a.size);
}

/**
 * Dangling images: `count` and `size` of those that can go, and `inUse` for those a container
 * (even a stopped one) was made from, which Docker refuses to delete, with the containers.
 * With the containerd image store an image that has a tag can have an untagged record too, and
 * Docker lists that as dangling: such an image is left to the tagged ones. `ids` are the rest.
 */
export function danglingImages(dangling = [], images = [], containers = []) {
  const tagged = new Set(images.filter((im) => (im.RepoTags || []).some((t) => t !== '<none>:<none>')).map((im) => im.Id));
  const real = [...new Map(dangling.filter((im) => !tagged.has(im.Id)).map((im) => [im.Id, im])).values()];
  const usersOf = (id) => containers.filter((c) => c.ImageID === id).map((c) => ({
    id: c.Id,
    name: (c.Names?.[0] || c.Id).replace(/^\//, ''),
    running: !['exited', 'dead', 'created'].includes(c.State),
  }));
  const all = real.map((im) => ({ id: im.Id, size: im.Size || 0, containers: usersOf(im.Id) }));
  const free = all.filter((im) => !im.containers.length);
  return {
    ids: new Set(real.map((im) => im.Id)),
    count: free.length,
    size: free.reduce((n, im) => n + im.size, 0),
    inUse: all.filter((im) => im.containers.length).sort(bySizeDesc),
  };
}

/** An unused volume from `docker system df`, with the project it belongs to for grouping. */
export function describeVolume(v) {
  const anonymous = ANON_VOLUME.test(v.Name);
  // Compose labels its volumes; older or hand-made ones are named <project>_<volume> by convention.
  const labelled = v.Labels?.[PROJECT_LABEL] || null;
  const guessed = !anonymous && !labelled && v.Name.includes('_') ? v.Name.split('_')[0] : null;
  return {
    name: v.Name,
    size: Math.max(v.UsageData?.Size ?? 0, 0),
    anonymous,
    project: labelled || guessed,
    createdAt: v.CreatedAt || null,
  };
}

export const bySizeDesc = (a, b) => (b.size || 0) - (a.size || 0);
