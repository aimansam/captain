import test from 'node:test';
import assert from 'node:assert/strict';
import { explainFailure, explainReason, lastMeaningfulLine } from '../src/core/jobError.js';

test('job errors are explained with actionable causes', () => {
  assert.match(explainFailure('failed to solve: write /x: no space left on device', { action: 'copa' }), /Docker storage is full/);
  assert.match(explainReason('Error response from daemon: Bind for 0.0.0.0:80 failed: port is already allocated'), /Port conflict/);
  assert.match(explainReason('open /DATA/app/x: permission denied'), /Permission denied/);
  assert.match(explainReason('Error response from daemon: pull access denied for foo'), /could not be pulled/);
  assert.match(explainReason('dial tcp: lookup registry.example: no such host'), /Network or registry unreachable/);
  assert.match(explainReason('context deadline exceeded'), /timed out/);
  assert.match(explainReason('stat /home/me/app/docker-compose.yml: no such file or directory'), /required file or path is missing/i);
  // A pip warning ("conflicting behaviour") isn't a conflict; the unhealthy dependency is the error.
  const log = [
    "#24 5.767 WARNING: Running pip as the 'root' user can result in broken permissions and conflicting behaviour with the system package manager",
    ' Container oxblood-postgres Error dependency postgres failed to start',
    ' Container oxblood-api not started: condition "service_healthy" of service "postgres" not met',
    'dependency failed to start: container oxblood-postgres is unhealthy',
    '[exited with code 1]',
  ].join('\n');
  assert.equal(lastMeaningfulLine(log), 'dependency failed to start: container oxblood-postgres is unhealthy');
  assert.match(explainReason(log), /^oxblood-postgres didn't become healthy, so the containers that depend on it weren't started .*Check oxblood-postgres's logs/);
  // A build context outside the project's folder: the path Compose couldn't see is named.
  assert.match(explainReason('resolve : lstat /DATA/drill/apps: no such file or directory'), /Captain can't see \/DATA\/drill\/apps\. .*build context outside the project's folder/);
  assert.match(explainReason('Error response from daemon: conflict: unable to delete image'), /still used by a container/);
  assert.match(explainReason('container is running'), /still running/);
});

test('job error extraction skips command lines and strips log prefixes', () => {
  const out = '$ docker compose up -d\nstep output\ntime="2026-01-01" level=error msg="failed to solve: boom"\n[exited with code 1]\n';
  assert.equal(lastMeaningfulLine(out), 'failed to solve: boom');
  assert.equal(explainFailure('', { action: 'copa', fallback: 'see the log' }), 'copa failed. see the log');
});
