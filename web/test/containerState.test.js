import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isActive } from '../src/containerState.js';

test('running, restarting and paused containers are active', () => {
  for (const state of ['running', 'restarting', 'paused']) assert.equal(isActive({ state }), true, state);
  for (const state of ['exited', 'created', 'dead', 'removing', undefined]) assert.equal(isActive({ state }), false, String(state));
  assert.equal(isActive(null), false);
});
