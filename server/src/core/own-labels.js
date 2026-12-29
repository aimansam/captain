// Which of a container's labels were given to the container, and which only came with its image.
//
// Docker copies an image's labels onto every container made from it, and lists them together. The
// labels Captain acts on are the owner's word: where a project's compose files are, which risks are
// accepted, which containers are Captain's own helpers. Whoever made an image must not have a say
// in that, so those labels don't count when they only came with the image.

const CAPTAIN = 'captain.';
const COMPOSE = 'com.docker.compose.';
// Compose puts these on every container it makes, never on an image it builds. Such an image does
// carry its project and service, so a real container often has the very same values as its image.
const MADE_BY_COMPOSE = [`${COMPOSE}config-hash`, `${COMPOSE}image`];
const MAX_IMAGES = 500;

const matters = (k) => k.startsWith(CAPTAIN) || k.startsWith(COMPOSE);

/** A container's labels without Captain's and Compose's that only came with its image. */
export function ownLabels(labels, imageLabels) {
  if (!labels || !imageLabels) return labels;
  const inherited = (k) => Object.hasOwn(imageLabels, k) && imageLabels[k] === labels[k];
  const byCompose = MADE_BY_COMPOSE.some((k) => Object.hasOwn(labels, k) && !inherited(k));
  return Object.fromEntries(Object.entries(labels).filter(([k]) =>
    !matters(k) || !inherited(k) || (byCompose && k.startsWith(COMPOSE))));
}

const matchesFilter = (labels, filter) => {
  const at = filter.indexOf('=');
  return at < 0 ? Object.hasOwn(labels, filter) : labels[filter.slice(0, at)] === filter.slice(at + 1);
};

/**
 * Makes a dockerode client list and inspect containers with their own labels only, so nothing that
 * uses it has to think of it. A label filter counts only a container's own labels too.
 */
export function withOwnLabels(docker) {
  const known = new Map(); // image ID -> its labels (an ID's labels never change)

  async function imageLabels(id) {
    if (known.has(id)) return known.get(id);
    const labels = (await docker.getImage(id).inspect()).Config?.Labels || {};
    known.set(id, labels);
    while (known.size > MAX_IMAGES) known.delete(known.keys().next().value);
    return labels;
  }

  async function own(labels, imageId) {
    if (!labels || !imageId || !Object.keys(labels).some(matters)) return labels;
    try {
      return ownLabels(labels, await imageLabels(imageId));
    } catch (e) {
      // The image was deleted by force: only the host's owner can do that, so the labels stand.
      if (e.statusCode === 404) return labels;
      // Docker can't say: don't act on labels nobody vouches for.
      return Object.fromEntries(Object.entries(labels).filter(([k]) => !matters(k)));
    }
  }

  const list = docker.listContainers.bind(docker);
  docker.listContainers = async (opts) => {
    const wanted = opts?.filters?.label || [];
    const items = await Promise.all((await list(opts)).map(async (c) => ({ ...c, Labels: await own(c.Labels, c.ImageID) })));
    return wanted.length ? items.filter((c) => wanted.every((f) => matchesFilter(c.Labels || {}, f))) : items;
  };

  const get = docker.getContainer.bind(docker);
  docker.getContainer = (id) => {
    const c = get(id);
    const inspect = c.inspect.bind(c);
    c.inspect = async (...args) => {
      const info = await inspect(...args);
      return info?.Config?.Labels ? { ...info, Config: { ...info.Config, Labels: await own(info.Config.Labels, info.Image) } } : info;
    };
    return c;
  };
  return docker;
}
