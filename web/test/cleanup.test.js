import test from 'node:test';
import assert from 'node:assert/strict';
import { danglingPick } from '../src/cleanup.js';

const images = {
  count: 2, size: 30,
  inUse: [
    { id: 'a', size: 100, containers: [{ id: 'c1', name: 'one', running: false }, { id: 'c2', name: 'two', running: false }] },
    { id: 'b', size: 200, containers: [{ id: 'c3', name: 'three', running: true }] },
  ],
};
const states = (p) => p.held.map((i) => i.state);

test('a dangling image in use goes only when all its containers go in the same cleanup', () => {
  let p = danglingPick(images);
  assert.deepEqual([p.count, p.size, states(p)], [2, 30, ['stopped', 'running']]);
  p = danglingPick(images, new Set(['c1']));
  assert.deepEqual([p.count, states(p)], [2, ['stopped', 'running']], 'one of two is not enough');
  p = danglingPick(images, new Set(['c1', 'c2', 'c3']));
  assert.deepEqual([p.count, p.size, states(p)], [3, 130, ['goes', 'running']], 'a running container is never removed');
  assert.deepEqual(danglingPick({ count: 0, size: 0 }), { count: 0, size: 0, held: [] });
});
