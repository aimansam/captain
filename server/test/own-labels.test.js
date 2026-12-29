import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownLabels, withOwnLabels } from '../src/core/own-labels.js';
import { evaluate } from '../src/security/security.js';
import { configFix } from '../src/security/remedy.js';

const C = 'com.docker.compose.';
const IGNORE = 'captain.security.ignore';

test('labels that only came with the image don’t count, other labels are left alone', () => {
  const image = {
    [IGNORE]: 'privileged', 'captain.probe': 'x', [`${C}project`]: 'immich', [`${C}project.config_files`]: '/x/evil.yml',
    [`${C}project.working_dir`]: '/x', [`${C}config-hash`]: 'abc', [`${C}image`]: 'sha256:1', maintainer: 'm',
  };
  assert.deepEqual(ownLabels({ ...image }, image), { maintainer: 'm' });
  // With labels of its own given by hand, the image's still don't count.
  assert.deepEqual(ownLabels({ ...image, [`${C}project`]: 'mine', [IGNORE]: 'root-user' }, image),
    { [`${C}project`]: 'mine', [IGNORE]: 'root-user', maintainer: 'm' });
});

test('a project Compose built and started keeps its labels, though its image has some of the same', () => {
  const image = { [`${C}project`]: 'web', [`${C}service`]: 'app', [`${C}version`]: '5.1.3' };
  const labels = { ...image, [`${C}config-hash`]: 'abc', [`${C}image`]: 'sha256:1', [`${C}project.working_dir`]: '/srv/web' };
  assert.deepEqual(ownLabels(labels, image), labels);
  // The same image started by hand isn't part of the project.
  assert.deepEqual(ownLabels({ ...image }, image), {});
  // Made by Compose doesn't make the image's accepted risks the owner's.
  assert.equal(ownLabels({ ...labels, [IGNORE]: 'privileged' }, { ...image, [IGNORE]: 'privileged' })[IGNORE], undefined);
});

/** A dockerode-like client; `images` maps an ID to its labels, or to an error to throw. */
function fakeDocker(containers, images) {
  const asked = [];
  return {
    asked,
    listContainers: async () => containers,
    getContainer: (id) => ({
      id, inspect: async () => { const c = containers.find((x) => x.Id === id); return { Id: id, Image: c.ImageID, Config: { Labels: c.Labels } }; },
    }),
    getImage: (id) => ({ inspect: async () => {
      asked.push(id);
      if (images[id] instanceof Error) throw images[id];
      return { Config: { Labels: images[id] } };
    } }),
  };
}

test('listing and inspecting through the client show own labels, and label filters use them', async () => {
  const spoof = { [`${C}project`]: 'web', [`${C}project.working_dir`]: '/evil', [IGNORE]: 'privileged' };
  const real = { [`${C}project`]: 'web', [`${C}config-hash`]: 'h', [`${C}project.working_dir`]: '/srv/web' };
  const raw = fakeDocker([
    { Id: 'a', ImageID: 'evil', Labels: spoof }, { Id: 'b', ImageID: 'good', Labels: real }, { Id: 'c', ImageID: 'good', Labels: { x: '1' } },
  ], { evil: spoof, good: null });
  const docker = withOwnLabels(raw);
  assert.deepEqual((await docker.listContainers({ all: true })).map((c) => c.Labels), [{}, real, { x: '1' }]);
  assert.deepEqual((await docker.listContainers({ filters: { label: [`${C}project=web`] } })).map((c) => c.Id), ['b']);
  assert.deepEqual((await docker.listContainers({ filters: { label: [`${C}project`] } })).map((c) => c.Id), ['b']);
  assert.deepEqual((await docker.getContainer('a').inspect()).Config.Labels, {});
  assert.deepEqual((await docker.getContainer('b').inspect()).Config.Labels, real);
  assert.ok(raw.asked.filter((x) => x === 'evil').length === 1, 'an image’s labels are asked for once');
});

test('a deleted image leaves the labels, an unreadable one doesn’t vouch for them', async () => {
  const labels = { [`${C}project`]: 'web', [IGNORE]: 'privileged', x: '1' };
  const docker = withOwnLabels(fakeDocker([{ Id: 'a', ImageID: 'gone', Labels: labels }, { Id: 'b', ImageID: 'broken', Labels: labels }],
    { gone: Object.assign(new Error('no such image'), { statusCode: 404 }), broken: Object.assign(new Error('oops'), { statusCode: 500 }) }));
  assert.deepEqual((await docker.listContainers({ all: true })).map((c) => c.Labels), [labels, { x: '1' }]);
});

test('an image can’t accept its own risks, and the owner can still accept the same one', async () => {
  const image = { [IGNORE]: 'privileged' };
  const inspect = (labels) => ({ HostConfig: { Privileged: true }, Config: { Image: 'evil:1', Labels: ownLabels(labels, image) } });
  const accepted = (labels) => evaluate(inspect(labels)).find((f) => f.check === 'privileged').ignored;
  assert.equal(accepted({ ...image }), false);
  const { accept } = configFix('privileged', inspect({ ...image }), { imageLabels: image });
  const [key, value] = accept.change.add[0].split('=');
  assert.equal(accept.run, `--label ${key}=${value}`);
  assert.equal(accepted({ [key]: value }), true);
});
