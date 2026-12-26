// Whether a project's compose files still exist on the host, when Captain can't see their folder.
//
// Captain sees only the folders mounted into it, so from inside, "moved or deleted" and "never
// mounted" look the same. Docker can tell: it refuses to create a container that bind-mounts a
// path that doesn't exist on the host. So the check creates a container from Captain's own image
// with the file mounted read-only, never starts it, and removes it at once. No network, no
// command run, nothing written. Results are cached, so the Compose tab's polling doesn't repeat it.

export const PROBE_LABEL = 'captain.probe';

/**
 * Whether a path inside Captain is the host's own: at or under one of the folders mounted from the
 * host at the same path (`binds`). Elsewhere it is Captain's image (its /opt, /home, /app...), so a
 * folder seen there, or missing from there, says nothing about the host.
 */
export function onHostMount(binds, p) {
  return binds.some((m) => m === '/' || p === m || p.startsWith(`${m.replace(/\/+$/, '')}/`));
}

/** The host folders mounted in a container at the same path, from its `docker inspect` Mounts. */
export const samePathBinds = (mounts = []) => mounts.filter((m) => m.Type === 'bind' && m.Source === m.Destination).map((m) => m.Destination);
const MISSING = /bind source path does not exist|no such file or directory/i;

/**
 * docker: dockerode-like (createContainer, listContainers, getContainer)
 * image: async () => the image to create probes from (Captain's own), or null when unknown
 */
export function createHostFiles({ docker, image, ttlMs = 5 * 60_000, now = Date.now }) {
  const cache = new Map();

  /** true when the path exists on the host, false when it doesn't, null when Docker can't say. */
  async function exists(path) {
    const hit = cache.get(path);
    if (hit && now() - hit.at < ttlMs) return hit.exists;
    const img = await image().catch(() => null);
    if (!img) return null;
    let result;
    try {
      const probe = await docker.createContainer({
        Image: img, Entrypoint: ['true'], Cmd: [], NetworkDisabled: true, Labels: { [PROBE_LABEL]: 'host-path' },
        HostConfig: { Mounts: [{ Type: 'bind', Source: path, Target: '/probe', ReadOnly: true }], NetworkMode: 'none' },
      });
      result = true;
      await probe.remove({ force: true }).catch(() => {});
    } catch (e) {
      result = MISSING.test(String(e?.message || '')) ? false : null;
    }
    if (result !== null) cache.set(path, { at: now(), exists: result });
    while (cache.size > 500) cache.delete(cache.keys().next().value);
    return result;
  }

  /**
   * A project's compose files on the host: 'present' (all there, so the folder just isn't mounted
   * in Captain), 'gone' (moved or deleted), or null when Docker can't say.
   */
  async function check(spec) {
    if (!spec?.files?.length) return null;
    const found = await Promise.all(spec.files.map(exists));
    if (found.every((f) => f === true)) return 'present';
    if (found.some((f) => f === false)) return 'gone';
    return null;
  }

  /** Remove probes left behind by a crash between create and remove. */
  async function cleanup() {
    const left = await docker.listContainers({ all: true, filters: { label: [PROBE_LABEL] } }).catch(() => []);
    for (const c of left) await docker.getContainer(c.Id).remove({ force: true }).catch(() => {});
    return left.length;
  }

  return { exists, check, cleanup };
}
