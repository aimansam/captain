import test from 'node:test';
import assert from 'node:assert/strict';
import { deployPolicy, patchState } from '../src/core/policy.js';

test('patch expiry and upstream-newer policy', () => {
  const now = 100 * 86_400_000;
  const applied = { source: 'os', patchedId: 'sha256:x', at: now - 31 * 86_400_000 };
  const s = patchState(applied, { status: 'done', newerBuild: true }, { now, maxAgeDays: 30 });
  assert.equal(s.expired, true);
  assert.equal(s.upstreamNewer, true);
  assert.equal(s.ageDays, 31);
  const fresh = patchState({ ...applied, at: now - 86_400_000 }, { status: 'done', candidates: { major: '2' } }, { now, maxAgeDays: 30 });
  assert.equal(fresh.expired, false);
  assert.equal(fresh.upstreamNewer, true);
  assert.equal(patchState(null, null), null);
  assert.equal(patchState({ ...applied, at: now }, { status: 'done' }, { now, maxAgeDays: 0 }).expired, false);
});

test('deploy policy only reports settings that change behaviour', () => {
  assert.deepEqual(Object.keys(deployPolicy({})), ['requireHealthCheck']);
  assert.equal(deployPolicy({}).requireHealthCheck, true);
  assert.equal(deployPolicy({ DEPLOY_HEALTH_CHECK: 'false' }).requireHealthCheck, false);
  assert.equal(deployPolicy({ DEPLOY_HEALTH_CHECK: 'false', POLICY_REQUIRE_HEALTH_CHECK: 'true' }).requireHealthCheck, true);
});
