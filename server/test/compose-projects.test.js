import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createComposeProjects, createFsProjectIo } from '../src/deploy/compose-projects.js';
import { createComposeEdits, hashOf } from '../src/deploy/compose-editor.js';
import { createProjectLocks } from '../src/core/locks.js';
import { createActionLog } from '../src/core/actions.js';

const TEXT = 'services:\n  web:\n    image: nginx:1.27-alpine\n';
const temps = [];
const tempDir = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); temps.push(d); return d; };
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });

// A real stacks folder in a temp dir; validation and `docker compose down` are stand-ins.
function setup({ groups = () => [], enabled = true, readOnly = false, valid = () => ({ ok: true }), downOk = true, inspect = null, hostFiles = null, fromHost } = {}) {
  const root = tempDir('captain-stacks-');
  const io = createFsProjectIo(fs);
  const locks = createProjectLocks();
  const actionLog = createActionLog({ dataDir: null });
  const calls = { down: [], rebuild: [], validate: [] };
  let projects;
  const edits = createComposeEdits({
    io,
    validate: async () => ({ ok: true }),
    resolveProject: async (name) => ({ spec: projects.rootSpec(name), self: false }),
    fixFor: async () => ({}),
    startRebuild: async () => ({ jobId: 'j' }),
    locks, actionLog,
    enabled: () => enabled, readOnly: () => readOnly,
  });
  projects = createComposeProjects({
    io,
    listGroups: async () => groups(root),
    listVolumes: async (p) => [`${p}_data`],
    validate: async (project, spec, file, text) => {
      calls.validate.push({ project, spec, file, text, env: fs.existsSync(path.join(spec.dir, '.env')) });
      return valid(file, text);
    },
    down: async (project, spec, opts) => { calls.down.push({ project, spec, ...opts }); return { ok: downOk, output: 'down output' }; },
    edits,
    startRebuild: async (p) => { calls.rebuild.push(p); return { jobId: 'job-1' }; },
    locks, actionLog,
    root: () => root,
    enabled: () => enabled, readOnly: () => readOnly,
    inspectProject: inspect,
    hostFiles,
    ...(fromHost ? { fromHost } : {}),
  });
  return { root, projects, edits, calls, actionLog, locks };
}

const mkProject = (root, name, file = 'compose.yaml', text = TEXT) => {
  fs.mkdirSync(path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(root, name, file), text);
  return path.join(root, name);
};

const spec = (root, name, file = 'compose.yaml') => ({ dir: path.join(root, name), files: [path.join(root, name, file)] });

test('lists projects from labels and from the stacks folder, with what can be done to each', async () => {
  const s = setup({ groups: (root) => [
    { project: 'shop', spec: spec(root, 'shop', 'docker-compose.yml'), containers: [{ name: 'shop-web', state: 'running' }, { name: 'shop-db', state: 'exited' }] },
    { project: 'far', spec: { dir: '/elsewhere/far', files: ['/elsewhere/far/compose.yaml'] }, containers: [{ name: 'far', state: 'running' }] },
    { project: 'captain', spec: null, self: true, containers: [{ name: 'captain', state: 'running' }] },
    { project: 'loop', spec: null, containers: [{ name: 'loop-edge', state: 'restarting' }, { name: 'loop-db', state: 'exited' }] },
  ] });
  mkProject(s.root, 'blog');
  mkProject(s.root, 'shop', 'docker-compose.yml');
  fs.mkdirSync(path.join(s.root, 'empty'));
  mkProject(s.root, 'Not-Valid');

  const list = await s.projects.list();
  assert.equal(list.root, s.root);
  assert.equal(list.canCreate, true);
  const by = Object.fromEntries(list.projects.map((p) => [p.name, p]));
  assert.deepEqual(Object.keys(by).sort(), ['blog', 'captain', 'far', 'loop', 'shop'], 'folders without a compose file or a valid name are skipped');
  assert.equal(by.blog.state, 'not started');
  assert.equal(by.blog.canDeploy, true);
  assert.equal(by.blog.canDelete, true);
  assert.equal(by.shop.state, 'partly running');
  assert.equal(by.loop.state, 'partly running', 'a crash-looping container is not stopped');
  assert.deepEqual([by.loop.running, by.loop.active, by.loop.total], [0, 1, 2]);
  assert.equal(by.shop.editable, true);
  assert.deepEqual(by.shop.files, ['docker-compose.yml']);
  assert.equal(by.far.reachable, false);
  assert.match(by.far.reason, /can't see \/elsewhere\/far/);
  assert.equal(by.far.canDelete, false, 'only projects in the stacks folder can be deleted');
  assert.equal(by.captain.canDelete, false);
  assert.match(by.captain.reason, /don't record/);
});

test('says why projects cannot be created', async () => {
  assert.match((await setup({ enabled: false }).projects.list()).reason, /COMPOSE_EDIT=true/);
  assert.match((await setup({ readOnly: true }).projects.list()).reason, /read-only mode/);
  const s = setup();
  fs.rmSync(s.root, { recursive: true });
  assert.match((await s.projects.list()).reason, /not reachable/);
});

test('creates a project only after the check passes, and leaves nothing behind when it fails', async () => {
  const s = setup({ valid: (_f, text) => (text.includes('bad') ? { ok: false, error: 'yaml: line 2: bad', line: 2 } : { ok: true }) });
  await assert.rejects(s.projects.create({ name: 'Blog', content: TEXT }), { status: 400 });
  await assert.rejects(s.projects.create({ name: 'blog', content: '  ' }), { status: 400 });
  await assert.rejects(s.projects.create({ name: 'blog', content: 'bad: x\n' }), (e) => e.status === 422 && e.line === 2);
  assert.deepEqual(fs.readdirSync(s.root), [], 'the staging folder is removed');

  const dry = await s.projects.create({ name: 'blog', content: TEXT, env: 'TAG=1\n', dryRun: true });
  assert.equal(dry.valid, true);
  assert.equal(s.calls.validate.at(-1).env, true, '.env is in place when compose config runs');
  assert.deepEqual(fs.readdirSync(s.root), [], 'a dry run writes nothing');

  const made = await s.projects.create({ name: 'blog', content: TEXT, env: 'TAG=1\n' });
  assert.equal(made.dir, path.join(s.root, 'blog'));
  assert.equal(fs.readFileSync(path.join(s.root, 'blog', 'compose.yaml'), 'utf8'), TEXT);
  assert.equal(fs.readFileSync(path.join(s.root, 'blog', '.env'), 'utf8'), 'TAG=1\n');
  assert.deepEqual(fs.readdirSync(s.root), ['blog']);
  assert.equal(s.actionLog.list({ limit: 5 })[0].kind, 'compose-create');
  assert.equal(s.edits.lastEdit('blog').kind, 'create');
  await assert.rejects(s.projects.create({ name: 'blog', content: TEXT }), { status: 409 });

  const deployed = await s.projects.create({ name: 'site', content: TEXT, deploy: true });
  assert.equal(deployed.jobId, 'job-1');
  assert.deepEqual(s.calls.rebuild, ['site']);
});

test('refuses to create when editing is off, read-only, or the name is taken elsewhere', async () => {
  await assert.rejects(setup({ enabled: false }).projects.create({ name: 'blog', content: TEXT }), { status: 403 });
  await assert.rejects(setup({ readOnly: true }).projects.create({ name: 'blog', content: TEXT }), { status: 403 });
  const s = setup({ groups: () => [{ project: 'blog', spec: null, containers: [] }] });
  await assert.rejects(s.projects.create({ name: 'blog', content: TEXT }), /already running elsewhere/);
});

test('a project gets a .env in the editor, saved like the compose file; the create entry has no restore', async () => {
  const s = setup();
  await s.projects.create({ name: 'blog', content: TEXT });
  const v = await s.edits.composeFiles('blog');
  const env = v.files.find((f) => f.kind === 'env');
  assert.equal(env.missing, true);
  assert.equal(env.hash, hashOf(''));
  await s.edits.composeSave('blog', { file: env.path, content: 'TAG=2\n', baseHash: env.hash });
  assert.equal(fs.readFileSync(path.join(s.root, 'blog', '.env'), 'utf8'), 'TAG=2\n');
  const again = await s.edits.composeFiles('blog');
  const env2 = again.files.find((f) => f.kind === 'env');
  assert.equal(env2.missing, undefined);
  assert.equal(env2.content, 'TAG=2\n');
  assert.deepEqual(again.history.map((h) => h.kind), ['save', 'create']);
  await assert.rejects(s.edits.composeRestore('blog', { id: again.history[1].id }), /no earlier version/);
  // Other files in the folder are not editable through it.
  await assert.rejects(s.edits.composeSave('blog', { file: path.join(s.root, 'blog', 'other.txt'), content: 'x', baseHash: hashOf('') }), { status: 400 });
});

test('deleting previews what goes, needs the name typed, runs down, then removes the folder', async () => {
  const s = setup({ groups: (root) => [{ project: 'blog', spec: spec(root, 'blog'), containers: [{ name: 'blog-web', state: 'running' }] }] });
  const dir = mkProject(s.root, 'blog');
  fs.mkdirSync(path.join(dir, 'data'));
  fs.writeFileSync(path.join(dir, 'data', 'db.sqlite'), 'x'.repeat(100));
  await s.edits.composeSave('blog', { file: path.join(dir, '.env'), content: 'A=1\n', baseHash: hashOf('') });

  const preview = await s.projects.deletePreview('blog');
  assert.deepEqual(preview.containers, [{ name: 'blog-web', state: 'running' }]);
  assert.deepEqual(preview.volumes, ['blog_data']);
  assert.equal(preview.size.files, 3);
  assert.equal(preview.reason, null);

  await assert.rejects(s.projects.remove('blog', { confirm: 'nope' }), { status: 400 });
  assert.ok(fs.existsSync(dir));
  const out = await s.projects.remove('blog', { confirm: 'blog', volumes: true });
  assert.equal(out.output, 'down output');
  assert.deepEqual(s.calls.down.map((d) => [d.project, d.volumes]), [['blog', true]]);
  assert.equal(fs.existsSync(dir), false);
  assert.equal(s.actionLog.list({ limit: 5 })[0].kind, 'compose-delete');
  assert.equal(s.edits.lastEdit('blog'), null, 'its history goes with it');
});

test('a failed down keeps the folder; read-only, other folders, links and Captain are refused', async () => {
  const s = setup({ downOk: false, groups: (root) => [{ project: 'blog', spec: spec(root, 'blog'), containers: [{ name: 'blog-web', state: 'running' }] }] });
  mkProject(s.root, 'blog');
  await assert.rejects(s.projects.remove('blog', { confirm: 'blog' }), (e) => e.status === 500 && e.output === 'down output');
  assert.ok(fs.existsSync(path.join(s.root, 'blog')), 'kept when down fails');

  const ro = setup({ readOnly: true });
  mkProject(ro.root, 'blog');
  assert.match((await ro.projects.deletePreview('blog')).reason, /read-only mode/);
  await assert.rejects(ro.projects.remove('blog', { confirm: 'blog' }), { status: 403 });

  const far = setup({ groups: () => [{ project: 'far', spec: { dir: '/elsewhere/far', files: ['/elsewhere/far/compose.yaml'] }, containers: [] }] });
  await assert.rejects(far.projects.deletePreview('far'), /only deletes projects in its stacks folder/);

  const self = setup({ groups: (root) => [{ project: 'blog', self: true, spec: spec(root, 'blog'), containers: [] }] });
  mkProject(self.root, 'blog');
  await assert.rejects(self.projects.remove('blog', { confirm: 'blog' }), /its own project/);

  // A project folder that is a link to somewhere else is never followed.
  const linked = setup();
  const outside = tempDir('captain-outside-');
  fs.writeFileSync(path.join(outside, 'compose.yaml'), TEXT);
  fs.symlinkSync(outside, path.join(linked.root, 'evil'));
  await assert.rejects(linked.projects.remove('evil', { confirm: 'evil' }), /points somewhere else/);
  assert.ok(fs.existsSync(path.join(outside, 'compose.yaml')));
});

// The containers of a project whose compose folder was deleted on the host.
const lostInspect = async (project) => ({
  containers: [{
    Id: 'c'.repeat(64), Name: '/lost-bot', Image: 'sha256:img',
    Config: { Image: 'acme/bot:1', Env: ['TOKEN=abc'], Labels: { 'com.docker.compose.project': project, 'com.docker.compose.service': 'bot' } },
    HostConfig: { NetworkMode: `${project}_default`, RestartPolicy: { Name: 'always' } },
    Mounts: [{ Type: 'volume', Name: `${project}_data`, Destination: '/data', RW: true }],
    NetworkSettings: { Networks: { [`${project}_default`]: {} } },
  }],
  images: { 'sha256:img': { Config: { Env: [] } } },
  volumes: { [`${project}_data`]: { labels: { 'com.docker.compose.project': project } } },
  networks: {},
});

test('adopt into compose: a project whose folder is gone gets a reviewed compose file in the stacks folder', async () => {
  let selfToo = false;
  const s = setup({
    inspect: lostInspect,
    groups: (root) => [
      { project: 'lost', spec: spec(root, 'lost'), containers: [{ name: 'lost-bot', state: 'running' }] },
      { project: 'far', spec: { dir: '/elsewhere/far', files: ['/elsewhere/far/compose.yaml'] }, containers: [{ name: 'far', state: 'running' }] },
      { project: 'here', spec: spec(root, 'here'), containers: [{ name: 'here', state: 'running' }] },
      ...(selfToo ? [{ project: 'captain', spec: null, self: true, containers: [{ name: 'captain', state: 'running' }] }] : []),
    ],
  });
  mkProject(s.root, 'here');
  const listed = Object.fromEntries((await s.projects.list()).projects.map((p) => [p.name, p]));
  assert.match(listed.lost.reason, /lost is gone: moved or deleted on the host/);
  assert.match(listed.far.reason, /can't see \/elsewhere\/far: mount it at the same path/, 'a folder Captain can\'t see may just not be mounted');
  assert.deepEqual([listed.lost.canAdopt, listed.far.canAdopt, listed.here.canAdopt], [true, true, false]);

  const preview = await s.projects.adoptPreview('lost');
  assert.equal(preview.dir, path.join(s.root, 'lost'));
  assert.equal(preview.canAdopt, true);
  assert.match(preview.compose, /image: acme\/bot:1[\s\S]*TOKEN: "\$\{TOKEN\}"[\s\S]*- data:\/data[\s\S]*restart: always/);
  assert.equal(preview.env.split('\n')[1], "TOKEN='abc'");
  assert.equal(fs.existsSync(path.join(s.root, 'lost')), false, 'a preview writes nothing');

  const done = await s.projects.adopt('lost', { content: preview.compose, env: preview.env });
  assert.equal(done.jobId, 'job-1');
  assert.deepEqual(s.calls.rebuild, ['lost'], 'then docker compose up -d takes over its containers');
  assert.equal(fs.readFileSync(path.join(s.root, 'lost', 'compose.yaml'), 'utf8'), preview.compose);
  assert.equal(fs.statSync(path.join(s.root, 'lost', '.env')).mode & 0o777, 0o600, 'the .env with its values is private');
  assert.equal(s.actionLog.list()[0].kind, 'compose-adopt');
  assert.equal(s.edits.recentEdits(1)[0].kind, 'adopt', 'its history starts with the adopted file, with no earlier version to restore');
  await assert.rejects(s.projects.adopt('lost', { content: preview.compose }), /compose files are there/, 'only once');

  await assert.rejects(s.projects.adoptPreview('here'), (e) => e.status === 409 && /compose files are there/.test(e.message));
  await assert.rejects(s.projects.adoptPreview('nope'), (e) => e.status === 404);
  selfToo = true;
  await assert.rejects(s.projects.adoptPreview('captain'), (e) => e.status === 409 && /own project/.test(e.message));
});

test('adopting is refused with editing off or read-only, but the preview still shows the file', async () => {
  for (const opts of [{ enabled: false }, { readOnly: true }]) {
    const s = setup({ ...opts, inspect: lostInspect, groups: (root) => [{ project: 'lost', spec: spec(root, 'lost'), containers: [{ name: 'lost-bot', state: 'running' }] }] });
    const preview = await s.projects.adoptPreview('lost');
    assert.equal(preview.canAdopt, false);
    assert.match(preview.reason, opts.readOnly ? /read-only/ : /Editing is off/);
    assert.match(preview.compose, /acme\/bot:1/);
    await assert.rejects(s.projects.adopt('lost', { content: preview.compose }), (e) => e.status === 403);
    assert.equal(fs.existsSync(path.join(s.root, 'lost')), false);
  }
});

test('files still on the host are to be mounted, not adopted; gone ones can be adopted', async () => {
  const groups = () => [
    { project: 'mounted-not', spec: { dir: '/captain-test-nowhere/app', files: ['/captain-test-nowhere/app/compose.yaml'] }, containers: [{ name: 'app', state: 'running' }] },
    { project: 'deleted', spec: { dir: '/old/bot', files: ['/old/bot/compose.yaml'] }, containers: [{ name: 'bot', state: 'running' }] },
  ];
  const s = setup({ inspect: lostInspect, groups, hostFiles: { check: async (spec) => (spec.dir.startsWith('/captain-test-nowhere') ? 'present' : 'gone') } });
  const listed = Object.fromEntries((await s.projects.list()).projects.map((p) => [p.name, p]));
  assert.deepEqual([listed['mounted-not'].fileState, listed['mounted-not'].canAdopt], ['unmounted', false]);
  assert.match(listed['mounted-not'].reason, /on the host in \/captain-test-nowhere\/app, but that folder isn't mounted in Captain/);
  assert.deepEqual([listed.deleted.fileState, listed.deleted.canAdopt], ['gone', true]);
  await assert.rejects(s.projects.adoptPreview('mounted-not'), (e) => e.status === 409 && /mount that folder in Captain instead/.test(e.message));
  assert.equal((await s.projects.adoptPreview('deleted')).canAdopt, true);

  // Docker can't say: both ways out are offered.
  const unknown = setup({ inspect: lostInspect, groups });
  const p = (await unknown.projects.list()).projects.find((x) => x.name === 'mounted-not');
  assert.deepEqual([p.fileState, p.canAdopt], ['unknown', true]);
  assert.match(p.reason, /can't see \/captain-test-nowhere\/app: mount it at the same path, or adopt/);
});

test("a folder Captain's image has of its own says nothing about the host: Docker is asked", async () => {
  // The folder's parent exists in Captain (os.tmpdir() here, like the image's /opt or /home), but
  // it isn't mounted from the host, so the files may well be there.
  const dir = path.join(os.tmpdir(), `captain-test-missing-${process.pid}`);
  const groups = () => [{ project: 'app', spec: { dir, files: [path.join(dir, 'compose.yaml')] }, containers: [{ name: 'app', state: 'running' }] }];
  const hostFiles = { check: async () => 'present' };
  const image = setup({ inspect: lostInspect, groups, hostFiles, fromHost: async () => false });
  const p = (await image.projects.list()).projects[0];
  assert.deepEqual([p.fileState, p.canAdopt], ['unmounted', false]);
  // In a folder mounted from the host, seeing the parent without the folder is enough.
  const mounted = setup({ inspect: lostInspect, groups, hostFiles, fromHost: async () => true });
  assert.equal((await mounted.projects.list()).projects[0].fileState, 'gone');
});

test("Captain's own project, not mounted in it, points to Settings and is never adopted", async () => {
  const groups = () => [{ project: 'captain', self: true, spec: { dir: '/captain-test-nowhere/captain', files: ['/captain-test-nowhere/captain/docker-compose.yml'] }, containers: [{ name: 'captain', state: 'running' }] }];
  const s = setup({ inspect: lostInspect, groups, hostFiles: { check: async () => { throw new Error('not asked'); } } });
  const p = (await s.projects.list()).projects[0];
  assert.deepEqual([p.fileState, p.canAdopt, p.self], ['self', false, true]);
  assert.match(p.reason, /Captain's own compose files in \/captain-test-nowhere\/captain.*Settings page/);
  await assert.rejects(s.projects.adoptPreview('captain'), (e) => e.status === 409);
});

test('in read-only mode a folder Captain cannot see says why it is not looked up', async () => {
  const far = { project: 'far', spec: { dir: '/elsewhere/far', files: ['/elsewhere/far/compose.yaml'] }, containers: [{ name: 'far-web', state: 'running' }] };
  const { projects } = setup({ readOnly: true, groups: () => [far] });
  const p = (await projects.list()).projects.find((x) => x.name === 'far');
  assert.equal(p.fileState, 'unknown');
  assert.match(p.reason, /in read-only mode it can't check/);
});
