import test from 'node:test';
import assert from 'node:assert/strict';
import { appPatchedRef, patchedTag } from '../src/patchedRef.js';

test('app patched tag matches server patched naming', () => {
  assert.equal(appPatchedRef('flaghuntx:latest'), 'flaghuntx:latest-patched');
  assert.equal(appPatchedRef('ghcr.io/misp/misp-docker/misp-core:latest'), 'ghcr.io/misp/misp-docker/misp-core:latest-patched');
  assert.equal(appPatchedRef('localhost:5000/app'), 'localhost:5000/app:latest-patched');
  assert.equal(appPatchedRef('repo/app@sha256:' + 'a'.repeat(64)), 'repo/app:latest-patched');
  const long = patchedTag('a'.repeat(128));
  assert.equal(long.length, 128);
  assert.ok(long.endsWith('-patched'));
});
