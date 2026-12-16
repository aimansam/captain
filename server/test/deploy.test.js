import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDeployChanges, evaluateDeployHealth } from '../src/deploy/deploy.js';

const c = (state, extra = {}) => ({ Name: '/shop-app-1', State: { Status: state, ...extra } });

test('deploy changes summarize digest and scan deltas', () => {
  const prev = [{ ref: 'nginx:1', imageId: 'sha256:aaa', digest: 'sha256:old', scanTotal: 10 }];
  const cur = [{ ref: 'nginx:1', imageId: 'sha256:bbb', digest: 'sha256:new' }];
  const changes = buildDeployChanges(prev, cur, (id) => ({ status: 'done', total: id === 'sha256:bbb' ? 4 : 10 }));
  assert.equal(changes.length, 1);
  assert.deepEqual([changes[0].scanBefore, changes[0].scanAfter, changes[0].scanDelta], [10, 4, -6]);
  assert.equal(changes[0].previousDigest, 'sha256:old');
  assert.deepEqual(buildDeployChanges(prev, prev), []);
});

test('deploy health: running and healthy checks pass, unhealthy/failed fail', () => {
  assert.deepEqual(evaluateDeployHealth([c('running')]), { status: 'healthy' });
  assert.deepEqual(evaluateDeployHealth([c('running', { Health: { Status: 'healthy' } })]), { status: 'healthy' });
  assert.deepEqual(evaluateDeployHealth([c('running', { Health: { Status: 'starting' } })]), { status: 'pending' });
  assert.deepEqual(evaluateDeployHealth([c('created')]), { status: 'pending' });
  assert.match(evaluateDeployHealth([c('exited', { ExitCode: 0 })]).status, /healthy/);
  assert.equal(evaluateDeployHealth([c('exited', { ExitCode: 2 })]).status, 'unhealthy');
  assert.equal(evaluateDeployHealth([c('running', { Health: { Status: 'unhealthy' } })]).status, 'unhealthy');
  assert.equal(evaluateDeployHealth([c('restarting')]).status, 'unhealthy');
  assert.equal(evaluateDeployHealth([c('dead')]).status, 'unhealthy');
  assert.equal(evaluateDeployHealth([c('paused')]).status, 'unhealthy');
});
