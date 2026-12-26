import test from 'node:test';
import assert from 'node:assert/strict';
import { createHostFiles, onHostMount, samePathBinds, PROBE_LABEL } from '../src/deploy/host-files.js';

// A Docker whose host has some paths: creating a probe that mounts a missing one fails like Docker does.
function fakeDocker(paths, { broken = false } = {}) {
  const made = [];
  const removed = [];
  return {
    made, removed,
    createContainer: async (opts) => {
      const src = opts.HostConfig.Mounts[0].Source;
      if (broken) throw new Error('Cannot connect to the Docker daemon');
      if (!paths.has(src)) throw new Error(`(HTTP code 400) unexpected - invalid mount config for type "bind": bind source path does not exist: ${src}`);
      made.push(opts);
      return { remove: async (o) => { removed.push(o); } };
    },
    listContainers: async ({ filters }) => (filters.label[0] === PROBE_LABEL ? [{ Id: 'left1' }, { Id: 'left2' }] : []),
    getContainer: (id) => ({ remove: async () => { removed.push(id); } }),
  };
}

test('a probe tells files still on the host from gone ones, without running anything', async () => {
  const docker = fakeDocker(new Set(['/home/king/app/compose.yaml']));
  let t = 0;
  const host = createHostFiles({ docker, image: async () => 'sha256:captain', now: () => t, ttlMs: 1000 });
  assert.equal(await host.check({ dir: '/home/king/app', files: ['/home/king/app/compose.yaml'] }), 'present');
  assert.equal(await host.check({ dir: '/old/app', files: ['/old/app/compose.yaml'] }), 'gone');
  const [probe] = docker.made;
  assert.deepEqual(probe.HostConfig.Mounts, [{ Type: 'bind', Source: '/home/king/app/compose.yaml', Target: '/probe', ReadOnly: true }]);
  assert.equal(probe.NetworkDisabled, true);
  assert.equal(probe.Labels[PROBE_LABEL], 'host-path');
  assert.deepEqual(docker.removed, [{ force: true }], 'removed at once; never started');

  await host.exists('/home/king/app/compose.yaml');
  assert.equal(docker.made.length, 1, 'cached');
  t = 2000;
  await host.exists('/home/king/app/compose.yaml');
  assert.equal(docker.made.length, 2, 'checked again once the cache is old');
});

test('no answer when Docker or the image is unavailable, and leftovers are cleaned up', async () => {
  const broken = createHostFiles({ docker: fakeDocker(new Set(), { broken: true }), image: async () => 'sha256:captain' });
  assert.equal(await broken.check({ files: ['/x/compose.yaml'] }), null, 'an error other than a missing path says nothing');
  const noImage = createHostFiles({ docker: fakeDocker(new Set(['/x/compose.yaml'])), image: async () => null });
  assert.equal(await noImage.check({ files: ['/x/compose.yaml'] }), null);
  assert.equal(await noImage.check(null), null);
  const docker = fakeDocker(new Set());
  assert.equal(await createHostFiles({ docker, image: async () => 'i' }).cleanup(), 2);
  assert.deepEqual(docker.removed, ['left1', 'left2']);
});

test('only folders mounted from the host at the same path are the host\'s', () => {
  const binds = samePathBinds([
    { Type: 'bind', Source: '/var/run/docker.sock', Destination: '/var/run/docker.sock' },
    { Type: 'bind', Source: '/DATA/Storage/docker', Destination: '/DATA/Storage/docker' },
    { Type: 'bind', Source: '/srv/x', Destination: '/elsewhere' },
    { Type: 'volume', Source: '/var/lib/docker/volumes/captain-data/_data', Destination: '/data' },
  ]);
  assert.deepEqual(binds, ['/var/run/docker.sock', '/DATA/Storage/docker']);
  assert.equal(onHostMount(binds, '/DATA/Storage/docker'), true);
  assert.equal(onHostMount(binds, '/DATA/Storage/docker/app'), true);
  assert.equal(onHostMount(binds, '/DATA/Storage/dockerx'), false);
  assert.equal(onHostMount(binds, '/DATA/Storage'), false);
  assert.equal(onHostMount(binds, '/opt'), false);
  assert.equal(onHostMount(binds, '/elsewhere/app'), false);
  assert.equal(onHostMount(['/'], '/opt'), true);
});
