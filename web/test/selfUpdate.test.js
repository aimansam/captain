import test from 'node:test';
import assert from 'node:assert/strict';
import { HOURS, resultLine, serverClock, updatePhase, updateSummary } from '../src/selfUpdate.js';

const base = { current: '0.8.3', latest: '0.8.3', ref: 'ghcr.io/aimansam/captain:latest', available: false, newVersion: null, newerBuild: false, mode: 'none' };

test('updateSummary: up to date, new version, newer build, pinned and manual', () => {
  assert.deepEqual(updateSummary(base), { headline: 'Captain 0.8.3 is the newest version', tone: 'ok', action: null, button: '', badge: false });
  const v = updateSummary({ ...base, latest: '0.8.4', newVersion: '0.8.4', available: true, mode: 'pull' });
  assert.deepEqual([v.headline, v.action, v.button, v.badge], ['Version 0.8.4 is out', 'update', 'Update to 0.8.4', true]);
  const b = updateSummary({ ...base, newerBuild: true, available: true, mode: 'pull' });
  assert.deepEqual([b.headline, b.button, b.badge], ['A newer build of `latest` is out', 'Update to the newest build', false]);
  const e = updateSummary({ ...base, newVersion: '0.9.0', available: true, mode: 'edit' });
  assert.deepEqual([e.action, e.button], ['review', 'Review the change for 0.9.0…']);
  assert.equal(updateSummary({ ...base, newVersion: '0.9.0', available: true, mode: 'manual' }).action, 'manual');
  assert.equal(updateSummary({ ...base, current: null, latest: null }).headline, 'A development build');
  assert.equal(updateSummary({ ...base, latest: null }).tone, 'muted');
  assert.equal(updateSummary(null).badge, false);
});

test('updatePhase follows an update through the restart', () => {
  const at = 1000;
  assert.equal(updatePhase({ running: { since: at } }, at), 'running');
  assert.equal(updatePhase(null, at), 'restarting');
  assert.equal(updatePhase({ running: null, lastResult: { at: 900 } }, at), 'waiting');
  assert.equal(updatePhase({ running: null, lastResult: { at: 2000, status: 'updated' } }, at), 'done');
});

test('hours, the server clock and result lines', () => {
  assert.equal(HOURS.length, 24);
  assert.deepEqual(HOURS[4], [4, '04:00']);
  assert.equal(serverClock({ hour: 3, minute: 7, zone: 'Asia/Kuala_Lumpur' }), '03:07 Asia/Kuala_Lumpur');
  assert.equal(serverClock({ hour: 13, minute: 30, zone: null }), '13:30');
  assert.equal(resultLine({ status: 'updated', from: '0.8.3', to: '0.8.4' }), 'Update 0.8.3 → 0.8.4: done');
  assert.equal(resultLine({ status: 'rolled-back', from: '0.8.3', to: '0.8.4', auto: true, detail: 'the new version didn’t start' }),
    'Automatic update 0.8.3 → 0.8.4: rolled back, the new version didn’t start');
  assert.equal(resultLine({ status: 'failed', detail: 'pulling failed' }), 'Update: failed, pulling failed');
  assert.equal(resultLine({ status: 'updated', from: '0.17.1', to: 'the newest build', version: '0.17.1' }), 'Update to the newest build of 0.17.1: done');
  assert.equal(resultLine({ status: 'updated', from: '0.17.1', to: 'the newest build', version: '0.18.0' }), 'Update 0.17.1 → 0.18.0: done', 'the build turned out to be a release');
  assert.equal(resultLine({ status: 'failed', from: '0.17.1', to: 'the newest build', version: '0.17.1', detail: 'pulling failed' }), 'Update to the newest build of 0.17.1: failed, pulling failed');
  assert.equal(resultLine({ status: 'updated', outside: true, from: '0.17.1', to: '0.20.0' }), 'Updated outside Captain: 0.17.1 → 0.20.0');
  assert.equal(resultLine({ status: 'updated', outside: true, from: null, to: '0.20.0' }), 'Updated outside Captain to 0.20.0');
  assert.equal(resultLine({ status: 'current' }), 'Update: Captain already ran the newest image');
});
