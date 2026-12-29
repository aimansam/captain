import { bySizeDesc, describeVolume, judgeContainer, danglingImages, unusedImages, STALE_DAYS, DATA_WARN_BYTES } from './cleanup-rules.js';
import { explainReason } from '../core/jobError.js';
import { validImageId } from '../security/scanner.js';

const DEFAULT_NETWORKS = new Set(['bridge', 'host', 'none']);
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

export function createCleanup(ctx) {
  const { docker, isSelf, httpError, formatBytes } = ctx;

  // Images a patch switch needs: the originals kept for Revert and the patched copies the tags point
  // at. A patched copy whose containers weren't recreated yet looks unused, but deleting it lost the
  // switch and left the original under its backup tag only.
  const keptForPatches = () => new Set([...ctx.patchState.backupIds(), ...ctx.patchState.patchedIds()]);

  async function cleanupPreview() {
    const [all, dangling, images, networks, df] = await Promise.all([
      docker.listContainers({ all: true }),
      docker.listImages({ filters: { dangling: ['true'] } }),
      docker.listImages(),
      docker.listNetworks(),
      docker.df().catch(() => ({})),
    ]);

    const stoppedItems = all.filter((c) => ['exited', 'dead', 'created'].includes(c.State) && !isSelf(c.Id));
    const settled = await Promise.allSettled(
      stoppedItems.map(async (c) => {
        const info = await docker.getContainer(c.Id).inspect({ size: true });
        const finished = info.State?.FinishedAt;
        const finishedAt = finished && !finished.startsWith('0001') ? finished : null;
        const ageDays = finishedAt ? (Date.now() - Date.parse(finishedAt)) / 86_400_000 : null;
        const project = c.Labels?.[ctx.PROJECT_LABEL] || null;
        const size = info.SizeRw || 0;
        return {
          id: c.Id,
          name: (c.Names?.[0] || c.Id).replace(/^\//, ''),
          image: c.Image,
          project,
          finishedAt,
          ageDays,
          size,
          // Volumes it holds on to: they show up as unused once the container is removed.
          volumes: (info.Mounts || []).filter((m) => m.Type === 'volume').length,
          ...judgeContainer({ ageDays, project, size }),
        };
      }),
    );
    // A container removed between the list and its inspect just drops out of the preview.
    const containers = settled.filter((r) => r.status === 'fulfilled').map((r) => r.value);

    const usedNetworks = new Set(all.flatMap((c) => Object.keys(c.NetworkSettings?.Networks || {})));
    const unusedNetworks = networks
      .filter((n) => !DEFAULT_NETWORKS.has(n.Name) && !usedNetworks.has(n.Name))
      .map((n) => n.Name);

    const volumes = (df.Volumes || [])
      .filter((v) => v.UsageData?.RefCount === 0)
      .map(describeVolume)
      .sort(bySizeDesc);

    const cache = (df.BuildCache || []).filter((b) => !b.InUse);
    const backups = keptForPatches();
    const { ids: danglingIds, ...danglingInfo } = danglingImages(dangling, images, all);

    return {
      staleDays: STALE_DAYS,
      dataWarnBytes: DATA_WARN_BYTES,
      containers: containers.sort((a, b) => (b.ageDays ?? 0) - (a.ageDays ?? 0)),
      images: danglingInfo,
      unusedImages: unusedImages(images, all, danglingIds, backups),
      networks: unusedNetworks,
      volumes,
      buildCache: { count: cache.length, size: cache.reduce((n, b) => n + (b.Size || 0), 0) },
    };
  }

  // Remove an unused image by each of its tags, then by ID if anything is left. Never forced: Docker
  // refuses if a container (even a stopped one) still uses it.
  async function removeImage(id, usedIds) {
    if (usedIds.has(id)) throw httpError(409, 'image is used by a container');
    if (keptForPatches().has(id)) throw httpError(409, 'a patch switch still needs it: revert the patch first');
    const info = await docker.getImage(id).inspect();
    for (const tag of (info.RepoTags || []).filter((t) => t !== '<none>:<none>')) {
      await docker.getImage(tag).remove();
    }
    try {
      await docker.getImage(id).remove();
    } catch (e) {
      if (e.statusCode !== 404) throw e; // 404: the last tag's removal already deleted it
    }
    return info.Size || 0;
  }

  async function cleanupRun(body = {}) {
    const removed = { containers: 0, images: 0, unusedImages: 0, networks: 0, volumes: 0, buildCache: false };
    const freed = { containers: 0, images: 0, volumes: 0, buildCache: 0 };
    const failed = [];
    ctx.dfCache = { at: 0, value: null }; // disk usage just changed: drop the cached df

    for (const id of strings(body.containers)) {
      try {
        const c = docker.getContainer(id);
        const info = await c.inspect({ size: true });
        if (info.State?.Running || isSelf(info.Id)) throw httpError(409, 'container is running');
        // keep volumes: only the container itself is removed
        await c.remove({ v: false });
        removed.containers += 1;
        freed.containers += info.SizeRw || 0;
      } catch (e) {
        failed.push(`container ${id.slice(0, 12)}: ${explainReason(e.message) || e.message}`);
      }
    }

    const imageIds = strings(body.unusedImages).filter(validImageId);
    if (imageIds.length) {
      const usedIds = new Set((await docker.listContainers({ all: true })).map((c) => c.ImageID));
      for (const id of imageIds) {
        try {
          freed.images += await removeImage(id, usedIds);
          removed.unusedImages += 1;
        } catch (e) {
          failed.push(`image ${id.slice(7, 19)}: ${explainReason(e.message) || e.message}`);
        }
      }
    }

    if (body.images === true) {
      try {
        const r = await docker.pruneImages({ filters: { dangling: ['true'] } });
        removed.images = r.ImagesDeleted?.length || 0;
        freed.images += r.SpaceReclaimed || 0;
      } catch (e) {
        failed.push(`images: ${explainReason(e.message) || e.message}`);
      }
    }

    for (const name of strings(body.networks)) {
      if (DEFAULT_NETWORKS.has(name)) continue;
      try {
        await docker.getNetwork(name).remove();
        removed.networks += 1;
      } catch (e) {
        failed.push(`network ${name}: ${explainReason(e.message) || e.message}`);
      }
    }

    const volumeNames = strings(body.volumes);
    if (volumeNames.length) {
      const sizes = new Map(((await docker.df().catch(() => ({}))).Volumes || [])
        .map((v) => [v.Name, Math.max(v.UsageData?.Size ?? 0, 0)]));
      for (const name of volumeNames) {
        try {
          // no force: Docker refuses if a container still references the volume
          await docker.getVolume(name).remove();
          removed.volumes += 1;
          freed.volumes += sizes.get(name) || 0;
        } catch (e) {
          failed.push(`volume ${name.slice(0, 16)}: ${explainReason(e.message) || e.message}`);
        }
      }
    }

    if (body.buildCache === true) {
      try {
        const r = await new Promise((resolve, reject) =>
          docker.modem.dial(
            { path: '/build/prune?all=true', method: 'POST', statusCodes: { 200: true, 500: 'server error' } },
            (err, data) => (err ? reject(err) : resolve(data)),
          ));
        removed.buildCache = true;
        freed.buildCache += r?.SpaceReclaimed || 0;
      } catch (e) {
        failed.push(`build cache: ${explainReason(e.message) || e.message}`);
      }
    }

    const reclaimed = freed.containers + freed.images + freed.volumes + freed.buildCache;
    ctx.actionLog.add({
      kind: 'cleanup',
      target: 'host',
      status: failed.length ? 'partial' : 'done',
      at: Date.now(),
      endedAt: Date.now(),
      detail: `reclaimed ${formatBytes(reclaimed)}; containers ${removed.containers}, images ${removed.images + removed.unusedImages}, volumes ${removed.volumes}${removed.buildCache ? ', build cache' : ''}`,
      error: failed.length ? failed.join('; ') : null,
    });
    return { removed, freed, reclaimed, failed };
  }

  return { cleanupPreview, cleanupRun };
}
