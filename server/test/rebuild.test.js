import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commandsFor, composeSpec, getJob, setAdoptedSpec, startJob, validProjectName } from '../src/deploy/rebuild.js';
import { start } from './helpers.js';

const until = async (fn, ms = 5000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
};

test('project names are restricted to compose-safe characters', () => {
  for (const ok of ['shop', 'big-bear-crafty', 'graceful_atsushi', 'a1']) assert.ok(validProjectName(ok), ok);
  for (const bad of ['', '../etc', 'a b', 'Shop', '-x', 'a;rm', 'a/b']) assert.ok(!validProjectName(bad), bad);
});

test('composeSpec reads compose labels and rejects unsafe values', () => {
  const labels = {
    'com.docker.compose.project.working_dir': '/srv/shop',
    'com.docker.compose.project.config_files': '/srv/shop/docker-compose.yml,/srv/shop/override.yaml',
  };
  assert.deepEqual(composeSpec(labels), {
    dir: '/srv/shop', files: ['/srv/shop/docker-compose.yml', '/srv/shop/override.yaml'],
  });
  assert.equal(composeSpec({}), null);
  assert.equal(composeSpec({ ...labels, 'com.docker.compose.project.working_dir': 'relative' }), null);
  assert.equal(composeSpec({ ...labels, 'com.docker.compose.project.config_files': '/srv/shop/run.sh' }), null);
});

test('commands pass every value as a separate argument, even with spaces', () => {
  const spec = { dir: '/srv/My App', files: ['/srv/My App/docker-compose.yml'] };
  const [up] = commandsFor('shop', spec);
  assert.deepEqual(up, [
    'compose', '-p', 'shop', '--project-directory', '/srv/My App',
    '-f', '/srv/My App/docker-compose.yml', 'up', '-d', '--build',
  ]);
  const withPull = commandsFor('shop', spec, { pull: true });
  assert.equal(withPull.length, 2);
  assert.ok(withPull[0].includes('pull') && withPull[0].includes('--ignore-pull-failures'));
  assert.ok(!withPull[0].includes('--ignore-buildable'), 'registry images with a build section (like MISP) are pulled too');
  assert.ok(withPull[1].includes('up') && !withPull[1].includes('--build'), 'updating uses the pulled image, not a source build');
});

test('a job captures output and finishes', async () => {
  const { jobId } = startJob('t-ok', [['-e', 'console.log("hello"); console.error("warn")']], { bin: 'node' });
  const job = await until(() => { const j = getJob(jobId); return j.status !== 'running' && j; });
  assert.equal(job.status, 'done');
  assert.equal(job.exitCode, 0);
  assert.match(job.output, /hello/);
  assert.match(job.output, /warn/);
});

test('a failing step marks the job failed and skips later steps', async () => {
  const { jobId } = startJob('t-fail', [['-e', 'process.exit(3)'], ['-e', 'console.log("never")']], { bin: 'node' });
  const job = await until(() => { const j = getJob(jobId); return j.status !== 'running' && j; });
  assert.equal(job.status, 'failed');
  assert.equal(job.exitCode, 3);
  assert.doesNotMatch(job.output, /never/);
});

test('a missing binary fails cleanly', async () => {
  const { jobId } = startJob('t-missing', [['x']], { bin: 'definitely-not-a-binary' });
  const job = await until(() => { const j = getJob(jobId); return j.status !== 'running' && j; });
  assert.equal(job.status, 'failed');
  assert.match(job.output, /failed to start/);
});

test('only one rebuild per project can run at a time', async () => {
  const { jobId } = startJob('t-busy', [['-e', 'setTimeout(()=>{}, 400)']], { bin: 'node' });
  assert.throws(() => startJob('t-busy', [['-e', '1']], { bin: 'node' }), /already running/);
  await until(() => getJob(jobId).status !== 'running');
  assert.ok(startJob('t-busy', [['-e', '1']], { bin: 'node' }).jobId);
});

test('child processes do not inherit Captain secrets but keep DOCKER_CONFIG auth path', async () => {
  process.env.ADMIN_PASSWORD = 'super-secret-value';
  process.env.DOCKER_CONFIG = '/auth';
  const { jobId } = startJob('t-env', [['-e', 'console.log("pw=" + process.env.ADMIN_PASSWORD + " cfg=" + process.env.DOCKER_CONFIG)']], { bin: 'node' });
  const job = await until(() => { const j = getJob(jobId); return j.status !== 'running' && j; });
  assert.match(job.output, /pw=undefined/);
  assert.match(job.output, /cfg=\/auth/);
  process.env.DOCKER_CONFIG = '/bad\npath';
  const { jobId: badId } = startJob('t-env2', [['-e', 'console.log("cfg=" + process.env.DOCKER_CONFIG)']], { bin: 'node' });
  const bad = await until(() => { const j = getJob(badId); return j.status !== 'running' && j; });
  assert.match(bad.output, /cfg=undefined/);
  delete process.env.ADMIN_PASSWORD;
  delete process.env.DOCKER_CONFIG;
});

test('API: rebuild a project in demo mode', async () => {
  const t = await start();
  await t.login();
  const list = (await t.call('/api/containers')).json;
  assert.ok(list.some((c) => c.project === 'shop' && c.rebuildable));
  assert.ok(list.filter((c) => c.project === 'monitoring').every((c) => !c.rebuildable));

  const r = await t.call('/api/projects/shop/rebuild', { method: 'POST', body: { pull: true } });
  assert.equal(r.status, 200);
  assert.equal((await t.call('/api/projects/shop/rebuild', { method: 'POST', body: {} })).status, 409);
  const job = await until(async () => {
    const j = (await t.call(`/api/jobs/${r.json.jobId}`)).json;
    return j.status === 'done' && j;
  }, 10000);
  assert.match(job.output, /pull/);
  assert.equal((await t.call('/api/jobs/nope')).status, 404);
  assert.equal((await t.call('/api/projects/missing/rebuild', { method: 'POST', body: {} })).status, 404);
  assert.equal((await t.call('/api/projects/monitoring/rebuild', { method: 'POST', body: {} })).status, 409);
  await t.close();
});

test('API: rebuild is blocked in read-only mode and requires login', async () => {
  const ro = await start({ readOnly: true });
  await ro.login();
  assert.equal((await ro.call('/api/projects/shop/rebuild', { method: 'POST', body: {} })).status, 403);
  await ro.close();
  const t = await start();
  assert.equal((await t.call('/api/projects/shop/rebuild', { method: 'POST', body: {}, auth: false })).status, 401);
  await t.close();
});

test('a project adopted into the stacks folder is used when its recorded folder is gone', () => {
  const labels = (dir) => ({
    'com.docker.compose.project': 'bot',
    'com.docker.compose.project.working_dir': dir,
    'com.docker.compose.project.config_files': `${dir}/compose.yaml`,
  });
  const adopted = { dir: '/srv/stacks/bot', files: ['/srv/stacks/bot/compose.yaml'] };
  setAdoptedSpec((project) => (project === 'bot' ? adopted : null));
  try {
    assert.deepEqual(composeSpec(labels('/gone/bot')), adopted, 'the old folder is gone: use the adopted copy');
    // A folder that is there (this test file's own) keeps winning.
    const here = new URL('.', import.meta.url).pathname.replace(/\/$/, '');
    const live = { ...labels(here), 'com.docker.compose.project.config_files': `${here}/rebuild.test.js.yml` };
    assert.deepEqual(composeSpec(live), adopted, 'a missing file counts as gone too');
    assert.deepEqual(composeSpec({ ...labels('/gone/other'), 'com.docker.compose.project': 'other' }).dir, '/gone/other', 'nothing adopted: the labels as they are');
  } finally {
    setAdoptedSpec(null);
  }
});
