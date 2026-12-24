import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextRow } from '../src/hooks/useRowNav.js';

test('row navigation stays inside the list', () => {
  assert.equal(nextRow('ArrowDown', 0, 3), 1);
  assert.equal(nextRow('ArrowDown', 2, 3), 2);
  assert.equal(nextRow('ArrowUp', 0, 3), 0);
  assert.equal(nextRow('Home', 2, 3), 0);
  assert.equal(nextRow('End', 0, 3), 2);
  assert.equal(nextRow('Enter', 0, 3), null);
  assert.equal(nextRow('ArrowDown', 0, 0), null);
});
