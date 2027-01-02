import test from 'node:test';
import assert from 'node:assert/strict';
import { attentionItems, containerHealth, projectStates, pushSample, sparkPoints, statusWords, topBy } from '../src/dashboard.js';

const c = (name, state, status, extra = {}) => ({ id: name, name, state, status, ports: [], ...extra });

test('containerHealth reads Docker’s status line', () => {
  assert.equal(containerHealth(c('a', 'running', 'Up 2 hours (unhealthy)')), 'unhealthy');
  assert.equal(containerHealth(c('a', 'running', 'Up 5 seconds (health: starting)')), 'starting');
  assert.equal(containerHealth(c('a', 'restarting', 'Restarting (1) 3 seconds ago')), 'restarting');
  assert.equal(containerHealth(c('a', 'exited', 'Exited (1) 5 minutes ago')), 'crashed');
  assert.equal(containerHealth(c('a', 'exited', 'Exited (2) About an hour ago')), 'crashed');
  assert.equal(containerHealth(c('a', 'exited', 'Exited (1) 3 days ago')), 'ok', 'an old crash is not news');
  assert.equal(containerHealth(c('a', 'exited', 'Exited (0) 5 minutes ago')), 'ok');
  assert.equal(containerHealth(c('a', 'exited', 'Exited (137) 2 hours ago')), 'ok', 'docker stop');
  assert.equal(containerHealth(c('a', 'running', 'Up 3 days (healthy)')), 'ok');
  assert.equal(containerHealth({}), 'ok');
});

test('attentionItems ranks problems first and links each to its fix', () => {
  const now = Date.now();
  const items = attentionItems({
    containers: [
      c('web', 'running', 'Up 2 hours (unhealthy)'),
      c('job', 'exited', 'Exited (1) 10 minutes ago'),
      c('a', 'running', 'Up 1 day', { ports: [{ host: 8080, hostEnd: 8080, proto: 'tcp', bind: 'all' }] }),
      c('b', 'exited', 'Exited (0) 2 days ago', { ports: [{ host: 8080, hostEnd: 8080, proto: 'tcp', bind: 'all' }] }),
    ],
    counts: { config: 3, critical: 1, patchable: 2, updates: 1, unscanned: 0, changes: 0, patchAttention: 0 },
    disk: { low: true },
    actions: [
      { kind: 'patch', target: 'redis', status: 'failed', at: now - 3_600_000, endedAt: now - 3_500_000 },
      { kind: 'update', target: 'old', status: 'failed', at: now - 3 * 86_400_000 },
    ],
    update: { newVersion: '0.9.1', current: '0.9.0' },
    now,
  });
  assert.deepEqual(items.map((i) => i.key), ['unhealthy', 'crashed', 'disk', 'config', 'critical', 'ports', 'failed', 'captain', 'patchable', 'updates']);
  assert.equal(items[0].text, '1 container is unhealthy');
  assert.equal(items[0].to, '#/containers/web/logs');
  assert.equal(items[1].detail, 'job (1)');
  assert.equal(items.find((i) => i.key === 'failed').detail, 'patch redis');
  assert.equal(items.find((i) => i.key === 'config').to, '#/security/config');
  assert.equal(items.find((i) => i.key === 'ports').to, '#/ports/conflicts');
  assert.equal(items.find((i) => i.key === 'failed').to, '#/system/activity/failed');
  assert.equal(items.find((i) => i.key === 'captain').to, '#/system/updates');
  assert.equal(items.find((i) => i.key === 'patchable').to, '#/patch/patchable');
  assert.deepEqual(items[1].links, [{ label: 'job (1)', to: '#/containers/job/logs' }]);
  assert.equal(items.find((i) => i.key === 'updates').text, '1 image has a newer build or version');
  assert.ok(items.every((i) => i.to.startsWith('#/') && i.action));
});

test('attentionItems is empty when all is well', () => {
  assert.deepEqual(attentionItems({ containers: [c('a', 'running', 'Up 3 days (healthy)')], counts: { config: 0 } }), []);
  assert.deepEqual(attentionItems(), []);
});

test('several containers: the first one’s logs, and a logs link for each', () => {
  const many = ['a', 'b', 'c', 'd', 'e'].map((n) => c(n, 'running', 'Up 1 hour (unhealthy)'));
  const [item] = attentionItems({ containers: many });
  // The button opens the first one's logs; each container has its own link to its logs.
  assert.equal(item.to, '#/containers/a/logs');
  assert.deepEqual(item.links.map((l) => l.to), ['a', 'b', 'c', 'd', 'e'].map((n) => `#/containers/${n}/logs`));
  assert.equal(item.detail, 'a, b, c and 2 more');
  assert.equal(item.text, '5 containers are unhealthy');
});

test('projectStates puts partly running projects first', () => {
  const states = projectStates([
    c('a1', 'running', '', { project: 'media' }), c('a2', 'running', '', { project: 'media' }),
    c('b1', 'running', '', { project: 'mon' }), c('b2', 'exited', '', { project: 'mon' }),
    c('c1', 'exited', '', { project: 'old' }),
    c('d1', 'restarting', '', { project: 'lab' }), c('d2', 'exited', '', { project: 'lab' }),
    c('solo', 'running', ''),
  ]);
  assert.deepEqual(states, [
    { name: 'lab', running: 0, total: 2, state: 'partial' },
    { name: 'mon', running: 1, total: 2, state: 'partial' },
    { name: 'media', running: 2, total: 2, state: 'up' },
    { name: 'old', running: 0, total: 1, state: 'down' },
  ]);
});

test('topBy, pushSample and sparkPoints', () => {
  const list = [c('a', 'running', ''), c('b', 'running', ''), c('z', 'exited', ''), c('d', 'running', '')];
  const stats = { a: { cpu: 1, memUsed: 30 }, b: { cpu: 5, memUsed: 10 }, z: { cpu: 99 }, d: { cpu: 1, memUsed: 20 } };
  assert.deepEqual(topBy(list, stats, 'cpu', 2).map((t) => [t.c.name, t.value]), [['b', 5], ['a', 1]]);
  assert.deepEqual(topBy(list, stats, 'memUsed').map((t) => t.c.name), ['a', 'd', 'b']);
  assert.deepEqual(pushSample([1, 2, 3], 4, 3), [2, 3, 4]);
  assert.equal(sparkPoints([5]), '');
  assert.equal(sparkPoints([0, 10], 100, 20), '0.0,20.0 100.0,0.0');
  assert.equal(sparkPoints([3, 3], 10, 10), '0.0,0.0 10.0,0.0');
});

test('statusWords says what is wrong first, and only colours what needs a person', () => {
  const of = (state, status) => statusWords(c('a', state, status));
  assert.deepEqual(of('running', 'Up 5 days (unhealthy)'), { text: 'Unhealthy', detail: 'Up 5 days', tone: 'bad' });
  assert.deepEqual(of('running', 'Up 3 days (healthy)'), { text: 'Up 3 days', detail: '', tone: '' });
  assert.deepEqual(of('running', 'Up 5 seconds (health: starting)'), { text: 'Starting', detail: 'Up 5 seconds', tone: 'warn' });
  assert.deepEqual(of('restarting', 'Restarting (1) 3 seconds ago'), { text: 'Keeps restarting', detail: 'error 1', tone: 'bad' });
  assert.deepEqual(of('paused', 'Up 2 hours (Paused)'), { text: 'Paused', detail: 'Up 2 hours', tone: 'warn' });
  assert.deepEqual(of('exited', 'Exited (137) 2 hours ago'), { text: 'Stopped', detail: '2 hours ago', tone: '' });
  assert.deepEqual(of('exited', 'Exited (1) 5 minutes ago'), { text: 'Error 1', detail: '5 minutes ago', tone: 'bad' });
  assert.deepEqual(of('exited', 'Exited (1) 3 days ago'), { text: 'Error 1', detail: '3 days ago', tone: 'warn' });
  assert.deepEqual(of('created', 'Created'), { text: 'Created', detail: '', tone: '' });
  assert.deepEqual(statusWords({}), { text: '', detail: '', tone: '' });
});
