import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessOf, ROLES } from '../src/access.js';

const may = (o) => { const a = accessOf(o); return [a.admin, a.act, a.scan]; };

test('each role gets the pages and buttons the server lets it use', () => {
  assert.deepEqual(may({ role: 'admin' }), [true, true, true]);
  assert.deepEqual(may({ role: 'operator' }), [false, true, true]);
  assert.deepEqual(may({ role: 'viewer' }), [false, false, false]);
  assert.deepEqual(may({}), [false, false, false], 'an unknown role may only look');
  assert.deepEqual(ROLES.map((r) => r.key), ['viewer', 'operator', 'admin']);
});

test('read-only mode still scans, but not for a viewer', () => {
  assert.deepEqual(may({ role: 'admin', readOnly: true }), [true, false, true]);
  assert.deepEqual(may({ role: 'operator', readOnly: true }), [false, false, true]);
  assert.deepEqual(may({ role: 'viewer', readOnly: true }), [false, false, false]);
});

test('why an admin’s button is off', () => {
  assert.equal(accessOf({ role: 'admin' }).blocked, undefined);
  assert.match(accessOf({ role: 'operator' }).blocked, /admin/);
  assert.match(accessOf({ role: 'admin', readOnly: true }).blocked, /read-only/);
});
