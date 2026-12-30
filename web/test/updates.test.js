import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateCounts, updateCoverage, updateGroup } from '../src/updates.js';

const text = (c) => updateCoverage(c).replaceAll('\u00a0', ' ');
const image = (update, ref = 'app:1') => ({ ref, update: update && { status: 'done', checkedAt: 1, inRegistry: true, newerBuild: false, candidates: {}, ...update } });

test('updateGroup: a new major with a latest tag is a major, not a newer version', () => {
  assert.equal(updateGroup(image({ candidates: { latest: 'latest', major: '19-alpine' } })), 'major');
  assert.equal(updateGroup(image({ candidates: { minor: '1.29', major: '2.0' } })), 'version');
  assert.equal(updateGroup(image({ candidates: { latest: 'latest' } })), 'version');
  assert.equal(updateGroup(image({ newerBuild: true, candidates: { major: '2' } })), 'build');
  assert.equal(updateGroup(image({})), 'current');
  assert.equal(updateGroup(image({ inRegistry: false })), 'local');
  assert.equal(updateGroup(image(null, null)), 'local', 'no name to ask a registry about');
  assert.equal(updateGroup(image(null)), 'unchecked');
  assert.equal(updateGroup(image({ status: 'error' })), 'error');
});

test('updateCounts says what the number covers, and leaves a new major out of it', () => {
  const local = Array.from({ length: 6 }, () => image({ inRegistry: false }));
  const c = updateCounts([image({}), image({ candidates: { latest: 'latest', major: '19-alpine' } }), ...local]);
  assert.deepEqual(c, { updates: 0, checked: 2, local: 6, major: 1, unchecked: 0 });
  assert.equal(text(c), '2 checked, 6 built here, 1 new major');
  assert.match(updateCoverage(c), /^2\u00a0checked, 6\u00a0built/, 'a line breaks between parts only');
  assert.equal(updateCounts([image({ newerBuild: true }), image({ candidates: { patch: '1.1' } })]).updates, 2);
});

test('updateCounts: a check in progress keeps the last result; a failed or first one is not checked', () => {
  const c = updateCounts([
    image({ status: 'checking', newerBuild: true }),
    image({ status: 'checking', checkedAt: null }),
    image({ status: 'error', newerBuild: true }),
    image(null),
  ]);
  assert.deepEqual(c, { updates: 1, checked: 1, local: 0, major: 0, unchecked: 3 });
  assert.equal(text(c), '1 checked, 3 not checked');
  assert.equal(updateCoverage(updateCounts([])), '');
});
