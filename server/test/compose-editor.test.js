import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { COMPOSE_MAX_BYTES, createComposeEdits, createFsComposeIo, hashOf, lineChanges } from '../src/deploy/compose-editor.js';
import { createProjectLocks } from '../src/core/locks.js';
import { createActionLog } from '../src/core/actions.js';
import { createCatalog } from '../src/catalog/catalog.js';

const FILE = '/srv/shop/docker-compose.yml';
const TEXT = 'services:\n  db:\n    image: postgres:16\n    ports:\n      - "5432:5432"\n';

function setup({ files = { [FILE]: TEXT }, writable = true, enabled = true, readOnly = false, valid = () => ({ ok: true }), self = false } = {}) {
  const disk = new Map(Object.entries(files));
  const rebuilds = [];
  const locks = createProjectLocks();
  const actionLog = createActionLog({ dataDir: null });
  const edits = createComposeEdits({
    io: {
      exists: (f) => disk.has(f),
      read: (f) => disk.get(f),
      write: (f, t) => { disk.set(f, t); },
      writable: () => writable,
      isGitRepo: () => false,
    },
    validate: async (_p, _s, file, text) => valid(file, text),
    resolveProject: async (name) => {
      if (name !== 'shop') throw Object.assign(new Error('project not found'), { status: 404 });
      return { spec: { dir: '/srv/shop', files: [...disk.keys()].filter((f) => f.startsWith('/srv/shop/')) }, self };
    },
    fixFor: async (id, check) => ({
      compose: { project: id === 'other' ? 'blog' : 'shop', service: 'db', files: [FILE] },
      changes: [{ key: 'ports', list: true, remove: ['"5432:5432"'], add: ['"127.0.0.1:5432:5432"'] }],
      accept: { change: { key: 'labels', list: true, remove: [], add: [`captain.security.ignore=${check}`] } },
    }),
    startRebuild: async (project, opts) => { rebuilds.push({ project, ...opts }); return { jobId: 'job-1' }; },
    locks,
    actionLog,
    enabled: () => enabled,
    readOnly: () => readOnly,
  });
  return { edits, disk, rebuilds, locks, actionLog };
}

const NEW = TEXT.replace('"5432:5432"', '"127.0.0.1:5432:5432"');

test('lists the files with hashes, whether they can be edited, and why not', async () => {
  const { edits } = setup();
  const v = await edits.composeFiles('shop');
  assert.equal(v.editable, true);
  assert.equal(v.files[0].hash, hashOf(TEXT));
  assert.equal(v.files[0].content, TEXT);
  assert.deepEqual(v.history, []);
  assert.match((await setup({ enabled: false }).edits.composeFiles('shop')).reason, /COMPOSE_EDIT=true/);
  assert.match((await setup({ readOnly: true }).edits.composeFiles('shop')).reason, /read-only mode/);
  assert.match((await setup({ writable: false }).edits.composeFiles('shop')).reason, /mounted read-only/);
  await assert.rejects(edits.composeFiles('blog'), { status: 404 });
});

test('proposals: Show fix, accepting the risk, and a new image tag', async () => {
  const { edits } = setup();
  const fix = (await edits.composeFiles('shop', { fix: { container: 'abc', check: 'db-port-exposed' } })).proposal;
  assert.equal(fix.ok, true);
  assert.equal(fix.content, NEW);
  assert.deepEqual(fix.changes, { added: 1, removed: 1 });
  assert.equal(fix.line, 5, 'points at the changed line, not the service');
  const accept = (await edits.composeFiles('shop', { fix: { container: 'abc', check: 'db-port-exposed', accept: true } })).proposal;
  assert.match(accept.content, / {4}labels:\n {6}- captain\.security\.ignore=db-port-exposed\n/);
  const img = (await edits.composeFiles('shop', { image: { from: 'postgres:16', to: 'postgres:17' } })).proposal;
  assert.match(img.content, /image: postgres:17/);
  const none = (await edits.composeFiles('shop', { image: { from: 'redis:7', to: 'redis:8' } })).proposal;
  assert.equal(none.ok, false);
  await assert.rejects(edits.composeFiles('shop', { fix: { container: 'other', check: 'x' } }), /not part of this project/);
  await assert.rejects(edits.composeFiles('shop', { image: { from: 'bad ref', to: 'x' } }), { status: 400 });
});

test('save: checks first, refuses stale or unchanged text, records the previous version', async () => {
  const { edits, disk, actionLog } = setup();
  const base = hashOf(TEXT);
  await assert.rejects(edits.composeSave('shop', { file: FILE, content: NEW, baseHash: 'stale' }), { status: 409 });
  await assert.rejects(edits.composeSave('shop', { file: FILE, content: TEXT, baseHash: base }), { status: 400 });
  await assert.rejects(edits.composeSave('shop', { file: '/etc/passwd', content: NEW, baseHash: base }), { status: 400 });

  const dry = await edits.composeSave('shop', { file: FILE, content: NEW, baseHash: base, dryRun: true });
  assert.deepEqual([dry.valid, disk.get(FILE)], [true, TEXT], 'a dry run writes nothing');

  const r = await edits.composeSave('shop', { file: FILE, content: NEW, baseHash: base });
  assert.equal(disk.get(FILE), NEW);
  assert.equal(r.hash, hashOf(NEW));
  assert.equal(r.saved.kind, 'save');
  assert.equal('before' in r.saved, false, 'the previous text is not sent back with the list');
  assert.equal((await edits.composeVersion('shop', r.saved.id)).content, TEXT);
  assert.match(actionLog.list()[0].detail, /docker-compose\.yml: \+1 −1 lines/);
  assert.equal((await edits.composeFiles('shop')).history.length, 1);
});

test('save is refused when off, read-only, mounted read-only, invalid, too big or mid-rebuild', async () => {
  const base = hashOf(TEXT);
  const body = { file: FILE, content: NEW, baseHash: base };
  await assert.rejects(setup({ enabled: false }).edits.composeSave('shop', body), { status: 403 });
  await assert.rejects(setup({ readOnly: true }).edits.composeSave('shop', body), { status: 403 });
  await assert.rejects(setup({ writable: false }).edits.composeSave('shop', body), { status: 403 });
  await assert.rejects(
    setup({ valid: () => ({ ok: false, error: 'yaml: line 4: bad', line: 4 }) }).edits.composeSave('shop', body),
    (e) => e.status === 422 && e.line === 4 && /line 4/.test(e.message),
  );
  const { edits } = setup();
  await assert.rejects(edits.composeSave('shop', { ...body, content: 'x'.repeat(COMPOSE_MAX_BYTES + 1) }), { status: 413 });
  await assert.rejects(edits.composeSave('shop', { ...body, content: 'a\0b' }), { status: 400 });
  const busy = setup();
  busy.locks.acquire(['shop'], 'rebuild');
  await assert.rejects(busy.edits.composeSave('shop', body), /already has a rebuild running/);
  assert.equal(busy.disk.get(FILE), TEXT);
});

test('keeps Windows line endings when the browser sends \\n', async () => {
  const crlf = TEXT.replace(/\n/g, '\r\n');
  const { edits, disk } = setup({ files: { [FILE]: crlf } });
  await edits.composeSave('shop', { file: FILE, content: NEW, baseHash: hashOf(crlf) });
  assert.equal(disk.get(FILE), NEW.replace(/\n/g, '\r\n'));
});

test('save and rebuild hands the edit to the rebuild; Captain itself is not rebuilt', async () => {
  const { edits, rebuilds } = setup();
  const r = await edits.composeSave('shop', { file: FILE, content: NEW, baseHash: hashOf(TEXT), rebuild: true });
  assert.equal(r.jobId, 'job-1');
  assert.deepEqual(rebuilds, [{ project: 'shop', composeEdit: { file: FILE, entryId: r.saved.id } }]);
  const self = await setup({ self: true }).edits.composeSave('shop', { file: FILE, content: NEW, baseHash: hashOf(TEXT), rebuild: true });
  assert.match(self.rebuildError, /can't rebuild itself/);
});

test('restore puts back an earlier version and can itself be undone', async () => {
  const { edits, disk } = setup();
  const saved = (await edits.composeSave('shop', { file: FILE, content: NEW, baseHash: hashOf(TEXT) })).saved;
  const r = await edits.composeRestore('shop', { id: saved.id });
  assert.equal(disk.get(FILE), TEXT);
  assert.equal(r.restored.of, saved.id);
  await assert.rejects(edits.composeRestore('shop', { id: saved.id }), { status: 409 }, 'already that version');
  await edits.composeRestore('shop', { id: r.restored.id });
  assert.equal(disk.get(FILE), NEW);
  await assert.rejects(edits.composeRestore('shop', { id: 'nope' }), { status: 404 });
});

test('a rollback restores the edited file, unless it was edited again since', async () => {
  const { edits, disk } = setup();
  const saved = (await edits.composeSave('shop', { file: FILE, content: NEW, baseHash: hashOf(TEXT) })).saved;
  assert.equal(edits.restoreForRollback('shop', null), false);
  assert.equal(edits.restoreForRollback('shop', { file: FILE, entryId: saved.id }), true);
  assert.equal(disk.get(FILE), TEXT);
  assert.equal((await edits.composeFiles('shop')).history[0].kind, 'rollback');

  const again = setup();
  const s2 = (await again.edits.composeSave('shop', { file: FILE, content: NEW, baseHash: hashOf(TEXT) })).saved;
  again.disk.set(FILE, `${NEW}# edited by hand\n`);
  assert.equal(again.edits.restoreForRollback('shop', { file: FILE, entryId: s2.id }), false);
  assert.match(again.disk.get(FILE), /edited by hand/);
});

test('counts added and removed lines', () => {
  assert.deepEqual(lineChanges('a\nb\nc', 'a\nc\nd\ne'), { added: 2, removed: 1 });
});

test('file access writes in place (mode kept), sees read-only files and git folders', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-compose-'));
  try {
    const file = path.join(dir, 'app', 'compose.yml');
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, 'a\n', { mode: 0o640 });
    const io = createFsComposeIo(fs);
    io.write(file, 'b\n');
    assert.equal(io.read(file), 'b\n');
    assert.equal(fs.statSync(file).mode & 0o777, 0o640);
    assert.equal(io.isGitRepo(path.dirname(file)), false);
    fs.mkdirSync(path.join(dir, '.git'));
    assert.equal(io.isGitRepo(path.dirname(file)), true, 'a parent folder counts');
    assert.equal(io.exists(path.join(dir, 'nope.yml')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('manual rollback of a Save and rebuild deploy restores the compose file too', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-rollback-'));
  try {
    const file = path.join(dir, 'docker-compose.yml');
    fs.writeFileSync(file, NEW);
    const restored = [];
    const jobs = [];
    const record = { project: 'shop', status: 'healthy', previous: [{ ref: 'postgres:16', imageId: 'sha256:gone' }], composeEdit: { file, entryId: 'e1' } };
    const ctx = {
      PROJECT_LABEL: 'com.docker.compose.project',
      httpError: (status, message) => Object.assign(new Error(message), { status }),
      isSelf: () => false,
      assertDiskSpace: () => {},
      docker: {
        listContainers: async () => [{ Id: 'c1', Labels: {
          'com.docker.compose.project.working_dir': dir,
          'com.docker.compose.project.config_files': file,
        } }],
        getImage: () => ({ inspect: async () => null }), // the previous image is gone
      },
      deployStore: { get: () => record, set: (_p, r) => Object.assign(record, r) },
      jobs: { trackedJob: (_name, cmds, o) => { jobs.push({ cmds, ...o }); return { jobId: 'rb-1' }; } },
      compose: { restoreForRollback: (project, edit) => { restored.push([project, edit]); return true; } },
    };
    const r = await createCatalog(ctx).rollbackProject('shop');
    assert.equal(r.jobId, 'rb-1');
    assert.deepEqual(restored, [['shop', record.composeEdit]]);
    assert.match(jobs[0].detail, /and the previous compose file/);
    assert.equal(record.status, 'rolled-back');

    // Without a compose edit and without the previous images there is nothing to roll back to.
    delete record.composeEdit;
    record.status = 'healthy';
    ctx.compose.restoreForRollback = () => false;
    await assert.rejects(createCatalog(ctx).rollbackProject('shop'), /no longer in Docker/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
