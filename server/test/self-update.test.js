import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  autoDue, backupPath, compareVersions, composeOf, dayOf, editCommand, helperCommand, helperMounts, helperResult,
  parseRead, parseVersion, notesBetween, planUpdate, proposeImageEdit, READ_SCRIPT, readReleases, refKind, tagCovers, tagFor, validSettings, withNotes,
} from '../src/core/self-update.js';

const compose = { project: 'captain', dir: '/opt/captain', files: ['/opt/captain/docker-compose.yml'], service: 'captain' };
const OLD = `sha256:${'a'.repeat(64)}`;

test('versions compare numerically and accept a v prefix', () => {
  assert.deepEqual(parseVersion('v0.8.3'), [0, 8, 3]);
  assert.equal(parseVersion('0.8'), null);
  assert.equal(compareVersions('0.8.10', '0.8.9'), 1);
  assert.equal(compareVersions('v1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('0.9.0', '0.10.0'), -1);
  assert.equal(compareVersions('', '0.1.0'), -1);
});

test('refKind tells what pulling the tag again gets', () => {
  assert.equal(refKind('ghcr.io/aimansam/captain:latest').kind, 'latest');
  assert.equal(refKind('ghcr.io/aimansam/captain').kind, 'latest');
  assert.deepEqual(refKind('ghcr.io/aimansam/captain:0.8'), { kind: 'minor', repo: 'ghcr.io/aimansam/captain', tag: '0.8', v: '' });
  assert.equal(refKind('localhost:5000/captain:v0.8.3').kind, 'exact');
  assert.equal(refKind('localhost:5000/captain:v0.8.3').repo, 'localhost:5000/captain');
  assert.equal(refKind(`ghcr.io/aimansam/captain@sha256:${'b'.repeat(64)}`).kind, 'digest');
  assert.equal(refKind('captain:edge').kind, 'other');
  assert.equal(refKind('').kind, 'none');
});

test('tagCovers and tagFor follow the tag style', () => {
  const minor = refKind('x/captain:0.8');
  assert.equal(tagCovers(minor, '0.8.4'), true);
  assert.equal(tagCovers(minor, '0.9.0'), false);
  assert.equal(tagFor(minor, '0.9.0'), '0.9');
  const exact = refKind('x/captain:v0.8.3');
  assert.equal(tagCovers(exact, '0.8.3'), true);
  assert.equal(tagCovers(exact, '0.8.4'), false);
  assert.equal(tagFor(exact, '0.8.4'), 'v0.8.4');
  assert.equal(tagCovers(refKind('x/captain:latest'), '9.9.9'), true);
});

test('planUpdate: latest tag pulls a new version through the helper', () => {
  const p = planUpdate({ current: '0.8.3', latest: '0.8.4', ref: 'ghcr.io/aimansam/captain:latest', compose, socket: '/var/run/docker.sock' });
  assert.equal(p.available, true);
  assert.equal(p.mode, 'pull');
  assert.equal(p.newVersion, '0.8.4');
});

test('planUpdate: same version but a newer build of the tag is also a pull', () => {
  const p = planUpdate({ current: '0.8.4', latest: '0.8.4', newerBuild: true, ref: 'x/captain:0.8.4', compose, socket: '/s' });
  assert.equal(p.mode, 'pull');
  assert.equal(p.newVersion, null);
  assert.equal(p.newerBuild, true);
});

test('planUpdate: a pinned version needs the reviewed edit', () => {
  const p = planUpdate({ current: '0.8.3', latest: '0.9.0', ref: 'x/captain:0.8', compose, socket: '/s' });
  assert.equal(p.mode, 'edit');
  assert.deepEqual(p.edit, { from: 'x/captain:0.8', to: 'x/captain:0.9', tag: '0.9' });
});

test('planUpdate: nothing new, digest pins, dev builds and missing compose', () => {
  assert.equal(planUpdate({ current: '0.8.4', latest: '0.8.4', ref: 'x/captain:latest', compose, socket: '/s' }).available, false);
  const digest = planUpdate({ current: '0.8.3', latest: '0.8.4', ref: `x/captain@sha256:${'c'.repeat(64)}`, compose, socket: '/s' });
  assert.equal(digest.mode, 'manual');
  assert.match(digest.reason, /digest/);
  // A development build has no version: only newer builds count.
  assert.equal(planUpdate({ current: '', latest: '0.8.4', ref: 'x/captain:latest', compose, socket: '/s' }).available, false);
  const noCompose = planUpdate({ current: '0.8.3', latest: '0.8.4', ref: 'x/captain:latest', compose: null, socket: '/s' });
  assert.equal(noCompose.mode, 'manual');
  assert.match(noCompose.commands[0], /docker pull x\/captain:latest/);
  const noSocket = planUpdate({ current: '0.8.3', latest: '0.8.4', ref: 'x/captain:latest', compose, socket: null });
  assert.equal(noSocket.mode, 'manual');
  assert.match(noSocket.commands.join('\n'), /docker compose pull captain/);
  assert.equal(planUpdate({ ref: '' }).mode, 'none');
});

test('composeOf reads compose labels and refuses odd values', () => {
  const labels = {
    'com.docker.compose.project': 'captain', 'com.docker.compose.service': 'captain',
    'com.docker.compose.project.working_dir': '/opt/captain',
    'com.docker.compose.project.config_files': '/opt/captain/docker-compose.yml,/opt/extra/override.yml',
  };
  assert.deepEqual(composeOf(labels), { project: 'captain', service: 'captain', dir: '/opt/captain', files: ['/opt/captain/docker-compose.yml', '/opt/extra/override.yml'] });
  assert.deepEqual(helperMounts(composeOf(labels)), ['/opt/captain', '/opt/extra']);
  assert.equal(composeOf({ ...labels, 'com.docker.compose.project.working_dir': 'relative' }), null);
  assert.equal(composeOf({ ...labels, 'com.docker.compose.service': '$(rm -rf /)' }), null);
  assert.equal(composeOf({}), null);
});

test('helperCommand passes values as arguments and refuses unsafe ones', () => {
  const cmd = helperCommand(compose, OLD);
  assert.deepEqual(cmd.slice(0, 2), ['sh', '-c']);
  assert.deepEqual(cmd.slice(3), ['captain-update', 'captain', '/opt/captain', 'captain', OLD, '/opt/captain/docker-compose.yml']);
  assert.ok(!cmd[2].includes('/opt/captain'), 'no value inside the script text');
  assert.throws(() => helperCommand(compose, 'not-an-id'), /look wrong/);
  assert.throws(() => helperCommand({ ...compose, dir: 'x' }, OLD), /look wrong/);
});

test('the helper script is valid sh and builds the -f flags from its arguments', () => {
  const [, , script] = helperCommand(compose, OLD);
  execFileSync('sh', ['-n', '-c', script]);
  // Run it with a fake docker that records its arguments and reports a healthy new container.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-helper-'));
  const log = path.join(dir, 'calls');
  fs.writeFileSync(path.join(dir, 'docker'), `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  *"ps -q"*) echo cid1 ;;
  *"inspect -f {{.Image}}"*) echo sha256:new ;;
  *"inspect -f"*) echo healthy ;;
esac
`, { mode: 0o755 });
  const out = execFileSync('sh', ['-c', script, 'captain-update', 'captain', '/opt/captain', 'captain', OLD, '/opt/a.yml', '/opt/b file.yml'],
    { env: { PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' });
  assert.equal(helperResult(out, 0).status, 'updated');
  const calls = fs.readFileSync(log, 'utf8');
  assert.match(calls, /compose -p captain --project-directory \/opt\/captain -f \/opt\/a.yml -f \/opt\/b file.yml pull captain/);
  assert.match(calls, /up -d --no-deps captain/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("compose in the helper doesn't see Captain's image environment, so .env picks the tag", () => {
  // Captain's image sets CAPTAIN_VERSION to its own version; install.sh's compose file reads the
  // tag from the same name in .env. Compose prefers the environment, so leaking it pinned updates.
  const [, , script] = helperCommand(compose, OLD);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-helper-'));
  const log = path.join(dir, 'env');
  fs.writeFileSync(path.join(dir, 'docker'), `#!/bin/sh
case "$*" in
  compose*) echo "$1 CAPTAIN_VERSION=\${CAPTAIN_VERSION-unset} TRIVY_VERSION=\${TRIVY_VERSION-unset}" >> "${log}" ;;
esac
case "$*" in
  *"ps -q"*) echo cid1 ;;
  *"inspect -f {{.Image}}"*) echo sha256:new ;;
  *"inspect -f"*) echo healthy ;;
esac
`, { mode: 0o755 });
  const out = execFileSync('sh', ['-c', script, 'captain-update', 'captain', '/opt/captain', 'captain', OLD, '/opt/captain/docker-compose.yml'],
    { env: { PATH: `${dir}:${process.env.PATH}`, CAPTAIN_VERSION: '0.14.1', TRIVY_VERSION: '0.77.0' }, encoding: 'utf8' });
  assert.equal(helperResult(out, 0).status, 'updated');
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.ok(lines.length >= 3);
  for (const l of lines) assert.equal(l, 'compose CAPTAIN_VERSION=unset TRIVY_VERSION=unset');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the helper rolls back when the new container never gets healthy', () => {
  const [, , script] = helperCommand(compose, OLD);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-helper-'));
  const log = path.join(dir, 'calls');
  fs.writeFileSync(path.join(dir, 'docker'), `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  *"ps -q"*) echo cid1 ;;
  *"inspect -f {{.Image}}"*) echo sha256:new ;;
  *"inspect -f {{.Config.Image}}"*) echo x/captain:latest ;;
  *"inspect -f"*) echo starting ;;
esac
`, { mode: 0o755 });
  // No real waiting: sleep is a no-op.
  fs.writeFileSync(path.join(dir, 'sleep'), '#!/bin/sh\n', { mode: 0o755 });
  let out = '';
  try {
    execFileSync('sh', ['-c', script, 'captain-update', 'captain', '/opt/captain', 'captain', OLD, '/opt/a.yml'],
      { env: { PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' });
  } catch (e) { out = e.stdout; }
  const r = helperResult(out, 1);
  assert.equal(r.status, 'rolled-back');
  assert.match(r.detail, /healthy/);
  const calls = fs.readFileSync(log, 'utf8');
  assert.match(calls, new RegExp(`tag ${OLD} x/captain:latest`));
  assert.match(calls, /up -d --no-deps --pull never captain/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the edit script writes only the reviewed version and keeps a copy', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-edit-'));
  const file = path.join(dir, 'docker-compose.yml');
  fs.writeFileSync(file, 'image: x/captain:0.8\n');
  const hash = crypto.createHash('sha256').update('image: x/captain:0.8\n').digest('hex');
  execFileSync(...((c) => [c[0], c.slice(1)])(editCommand(file, hash, 'image: x/captain:0.9\n')));
  assert.equal(fs.readFileSync(file, 'utf8'), 'image: x/captain:0.9\n');
  assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.bak')).length, 1);
  assert.match(backupPath('/x/c.yml', new Date(2026, 11, 25, 4, 5, 6).getTime()), /^\/x\/c\.yml\.captain-20261225040506\.bak$/);
  // Changed since the review: refused, file untouched.
  assert.throws(() => execFileSync(...((c) => [c[0], c.slice(1), { stdio: 'pipe' }])(editCommand(file, hash, 'image: x/captain:1.0\n'))));
  assert.equal(fs.readFileSync(file, 'utf8'), 'image: x/captain:0.9\n');
  assert.throws(() => editCommand('relative', hash, ''), /bad file/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('proposeImageEdit changes the image line, or the .env variable the install script uses', () => {
  const edit = { from: 'ghcr.io/aimansam/captain:0.8', to: 'ghcr.io/aimansam/captain:0.9', tag: '0.9' };
  const direct = proposeImageEdit([{ path: '/c.yml', text: 'services:\n  captain:\n    image: "ghcr.io/aimansam/captain:0.8" # pinned\n' }], null, edit);
  assert.equal(direct.ok, true);
  assert.equal(direct.after, 'services:\n  captain:\n    image: "ghcr.io/aimansam/captain:0.9" # pinned\n');

  const viaEnv = [{ path: '/c.yml', text: 'services:\n  captain:\n    image: ghcr.io/aimansam/captain:${CAPTAIN_VERSION:-latest}\n' }];
  const r = proposeImageEdit(viaEnv, { path: '/.env', text: "ADMIN_PASSWORD='x'\nCAPTAIN_VERSION='0.8'\n" }, edit);
  assert.equal(r.ok, true);
  assert.equal(r.file, '/.env');
  assert.equal(r.after, "ADMIN_PASSWORD='x'\nCAPTAIN_VERSION='0.9'\n");
  assert.equal(r.summary, 'CAPTAIN_VERSION=0.9');
  // Not in .env yet: added.
  const added = proposeImageEdit(viaEnv, { path: '/.env', text: 'A=1\n' }, edit);
  assert.equal(added.after, 'A=1\nCAPTAIN_VERSION=0.9\n');
  assert.equal(proposeImageEdit(viaEnv, null, edit).ok, false);
  assert.equal(proposeImageEdit([{ path: '/c.yml', text: 'image: other:1\n' }], null, edit).ok, false);
});

test('helperResult reads the last result line', () => {
  assert.equal(helperResult('[captain-update] pulling captain\n[captain-update] result=updated\n', 0).status, 'updated');
  assert.equal(helperResult('2026-12-25T00:00:00Z [captain-update] result=current', 0).status, 'current');
  assert.match(helperResult('[captain-update] result=failed pull', 2).detail, /nothing was changed/);
  assert.equal(helperResult('', 137).status, 'failed');
  assert.match(helperResult('', 137).detail, /137/);
});

test('autoDue runs once a day in the chosen hour, only when switched on', () => {
  const at4 = new Date(2026, 11, 25, 4, 10).getTime();
  assert.equal(autoDue({ auto: true, hour: 4 }, at4), true);
  assert.equal(autoDue({ auto: true, hour: 4, lastAutoDay: dayOf(at4) }, at4), false);
  assert.equal(autoDue({ auto: true, hour: 5 }, at4), false);
  assert.equal(autoDue({ auto: false, hour: 4 }, at4), false);
});

test('validSettings checks the switch and the hour', () => {
  assert.deepEqual(validSettings({ auto: true, hour: 3 }), { settings: { auto: true, hour: 3 } });
  assert.match(validSettings({ auto: 'yes' }).error, /auto/);
  assert.match(validSettings({ hour: 24 }).error, /hour/);
  assert.match(validSettings({ hour: 1.5 }).error, /hour/);
});

test('the read script returns each file, and marks missing ones', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-read-'));
  const a = path.join(dir, 'a file.yml');
  fs.writeFileSync(a, 'services:\n  x: {}\n'.repeat(200));
  const out = execFileSync('sh', ['-c', READ_SCRIPT, 'captain-read', a, path.join(dir, '.env')], { encoding: 'utf8' });
  const files = parseRead(out);
  assert.equal(files.get(a), fs.readFileSync(a, 'utf8'));
  assert.equal(files.get(path.join(dir, '.env')), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('after a reviewed edit, rolling back puts the edited file back instead of retagging', () => {
  const [, , script] = helperCommand(compose, OLD);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-helper-'));
  const log = path.join(dir, 'calls');
  fs.writeFileSync(path.join(dir, 'docker'), `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  *" up -d --no-deps captain"*) exit 1 ;;
esac
`, { mode: 0o755 });
  const file = path.join(dir, '.env');
  const copy = path.join(dir, '.env.bak');
  fs.writeFileSync(file, 'CAPTAIN_VERSION=0.9\n');
  fs.writeFileSync(copy, 'CAPTAIN_VERSION=0.8\n');
  let out = '';
  try {
    execFileSync('sh', ['-c', script, 'captain-update', 'captain', '/opt/captain', 'captain', OLD, '/opt/a.yml'],
      { env: { PATH: `${dir}:${process.env.PATH}`, CAPTAIN_RESTORE_FILE: file, CAPTAIN_RESTORE_FROM: copy }, encoding: 'utf8' });
  } catch (e) { out = e.stdout; }
  assert.equal(helperResult(out, 1).status, 'rolled-back');
  assert.equal(fs.readFileSync(file, 'utf8'), 'CAPTAIN_VERSION=0.8\n');
  assert.doesNotMatch(fs.readFileSync(log, 'utf8'), / tag /);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('in settings mode the helper pulls nothing, waits for health even on the same image, and says applied', () => {
  const [, , script] = helperCommand(compose, OLD);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-helper-'));
  const log = path.join(dir, 'calls');
  fs.writeFileSync(path.join(dir, 'docker'), `#!/bin/sh
echo "$*" >> "${log}"
case "$*" in
  *"ps -q"*) echo cid1 ;;
  *"inspect -f {{.Image}}"*) echo ${OLD} ;;
  *"inspect -f"*) echo healthy ;;
esac
`, { mode: 0o755 });
  const out = execFileSync('sh', ['-c', script, 'captain-update', 'captain', '/opt/captain', 'captain', OLD, '/opt/a.yml'],
    { env: { PATH: `${dir}:${process.env.PATH}`, CAPTAIN_MODE: 'settings' }, encoding: 'utf8' });
  assert.equal(helperResult(out, 0, 'settings').status, 'applied');
  const calls = fs.readFileSync(log, 'utf8');
  assert.doesNotMatch(calls, / pull /);
  assert.match(calls, /inspect -f \{\{if \.State\.Health\}\}/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('in settings mode a container that won’t start puts both files back', () => {
  const [, , script] = helperCommand(compose, OLD);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-helper-'));
  fs.writeFileSync(path.join(dir, 'docker'), `#!/bin/sh
case "$*" in
  *" up -d --no-deps captain"*) exit 1 ;;
esac
`, { mode: 0o755 });
  const files = ['docker-compose.yml', '.env'].map((f) => path.join(dir, f));
  files.forEach((f) => { fs.writeFileSync(f, 'new\n'); fs.writeFileSync(`${f}.bak`, 'old\n'); });
  let out = '';
  try {
    execFileSync('sh', ['-c', script, 'captain-update', 'captain', '/opt/captain', 'captain', OLD, '/opt/a.yml'], {
      env: {
        PATH: `${dir}:${process.env.PATH}`, CAPTAIN_MODE: 'settings',
        CAPTAIN_RESTORE_FILE: files[0], CAPTAIN_RESTORE_FROM: `${files[0]}.bak`,
        CAPTAIN_RESTORE_FILE2: files[1], CAPTAIN_RESTORE_FROM2: `${files[1]}.bak`,
      },
      encoding: 'utf8',
    });
  } catch (e) { out = e.stdout; }
  const r = helperResult(out, 1, 'settings');
  assert.equal(r.status, 'rolled-back');
  assert.match(r.detail, /previous settings are back/);
  for (const f of files) assert.equal(fs.readFileSync(f, 'utf8'), 'old\n');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('readReleases keeps real releases, newest version first, with their notes cut to size', () => {
  const r = (tag_name, over = {}) => ({ tag_name, body: `- ${tag_name}`, html_url: `https://github.com/x/${tag_name}`, published_at: '2026-12-28T21:41:22Z', ...over });
  const list = readReleases([r('v0.9.0'), r('v0.10.0', { body: 'a\r\nb  ' }), r('v1.0.0', { draft: true }), r('v1.0.1', { prerelease: true }), r('nightly'), null, r('v0.8.0', { html_url: 'javascript:alert(1)', body: null })]);
  assert.deepEqual(list.map((x) => [x.version, x.text]), [['0.10.0', 'a\nb'], ['0.9.0', '- v0.9.0'], ['0.8.0', '']]);
  assert.equal(list[0].at, Date.UTC(2026, 11, 28, 21, 41, 22));
  assert.match(list[2].url, /^https:\/\/github\.com\/aimansam/);
  assert.deepEqual(readReleases({ message: 'rate limited' }), []);
  const long = readReleases([r('v1.0.0', { body: Array(500).fill(`- ${'x'.repeat(50)}`).join('\n') })])[0].text;
  assert.ok(long.length <= 8010 && long.endsWith(`${'x'.repeat(50)}\n\n…`), 'cut at the end of a line');
  assert.ok(readReleases([r('v1.0.0', { body: 'y'.repeat(20_000) })])[0].text.length <= 8010);
  assert.equal(readReleases(Array.from({ length: 30 }, (_, i) => r(`v0.0.${i}`))).length, 15);
});

test('notesBetween gives what an update brings, and nothing without two versions', () => {
  const rel = ['0.9.1', '0.9.0', '0.8.9'].map((version) => ({ version }));
  assert.deepEqual(notesBetween(rel, '0.8.9', '0.9.0').map((x) => x.version), ['0.9.0']);
  assert.deepEqual(notesBetween(rel, '', '0.9.0'), []);
  assert.deepEqual(notesBetween(rel, '0.8.9', null), []);
  assert.deepEqual(notesBetween(null, '0.8.9', '0.9.0'), []);
  assert.equal(withNotes(null, rel), null);
  assert.deepEqual(withNotes({ status: 'failed', from: '0.8.9', to: '0.9.0' }, rel).notes, []);
  assert.deepEqual(withNotes({ status: 'updated', from: '0.9.0', to: '0.9.0' }, rel).notes, [], 'a rebuild of the same version');
});
