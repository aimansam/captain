import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContainers } from '../src/containers/containers.js';

const PROJECT_LABEL = 'com.docker.compose.project';

// A stand-in Docker that lists the given containers and records what is started and stopped.
function setup(items, { actionLog = null } = {}) {
  const calls = [];
  const docker = {
    listContainers: async () => items.map(([Id, State, project]) => ({
      Id, Names: [`/${Id}`], Image: 'nginx', State, Status: State, Labels: { [PROJECT_LABEL]: project }, Ports: [],
    })),
    getContainer: (id) => ({
      inspect: async () => ({ Id: id }),
      stop: async () => { calls.push(['stop', id]); },
      start: async () => { calls.push(['start', id]); },
    }),
  };
  const httpError = (status, message) => Object.assign(new Error(message), { status });
  const containers = createContainers({ docker, isSelf: (id) => id === 'captain', httpError, inspectCache: new Map(), PROJECT_LABEL, actionLog });
  return { containers, calls };
}

test('project down stops restarting and paused containers too, so a crash loop ends', async () => {
  const { containers, calls } = setup([
    ['web', 'running', 'lab'], ['edge', 'restarting', 'lab'], ['cron', 'paused', 'lab'], ['db', 'exited', 'lab'],
    ['captain', 'running', 'lab'], ['other', 'restarting', 'elsewhere'],
  ]);
  const r = await containers.projectAction('lab', 'down');
  assert.deepEqual(calls.map(([, id]) => id).sort(), ['cron', 'edge', 'web']);
  assert.ok(calls.every(([action]) => action === 'stop'));
  assert.deepEqual(r, { changed: 3, failed: 0, skippedSelf: true });
});

test('project up starts only the stopped containers', async () => {
  const { containers, calls } = setup([
    ['web', 'running', 'lab'], ['edge', 'restarting', 'lab'], ['db', 'exited', 'lab'], ['new', 'created', 'lab'],
  ]);
  const r = await containers.projectAction('lab', 'up');
  assert.deepEqual(calls, [['start', 'db'], ['start', 'new']]);
  assert.equal(r.changed, 2);
});

test('starting and stopping goes into the activity log, one entry for a whole project', async () => {
  const log = [];
  const { containers } = setup([['web', 'running', 'lab'], ['db', 'exited', 'lab']], { actionLog: { add: (a) => log.push(a) } });
  await containers.containerAction('web', 'stop');
  await containers.projectAction('lab', 'down');
  assert.deepEqual(log.map((a) => [a.kind, a.target, a.status]), [['container', 'web', 'done'], ['container', 'lab', 'done']]);
  await assert.rejects(containers.containerAction('captain', 'stop'), { status: 403 });
  assert.equal(log.length, 2, 'a refused stop is not an action');
});
