import test from 'node:test';
import assert from 'node:assert/strict';
import { createProjectLocks } from '../src/core/locks.js';

test('project locks block overlapping actions and release cleanly', () => {
  const locks = createProjectLocks();
  const release = locks.acquire(['shop', 'other'], 'update');
  assert.equal(locks.locked('shop'), 'update');
  assert.throws(() => locks.acquire(['shop'], 'rollback'), /already has a update running/);
  assert.throws(() => locks.acquire(['other'], 'apply'), /already has a update running/);
  const release3 = locks.acquire(['third'], 'rebuild');
  assert.equal(locks.locked('third'), 'rebuild');
  release();
  assert.equal(locks.locked('shop'), null);
  assert.equal(locks.locked('third'), 'rebuild');
  const releaseAgain = locks.acquire(['shop'], 'rollback');
  releaseAgain();
  release3();
  assert.equal(locks.locked('third'), null);
});
