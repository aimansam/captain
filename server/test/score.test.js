import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  canPatch, changeOver, computeScore, containerExposure, createScoreHistory, gradeOf, hasUpdate, imageExposure, priorityOf, rescoredOn, SCORE_VERSION,
} from '../src/security/score.js';

const port = (host, bind = 'all', proto = 'tcp') => ({ host, hostEnd: host, container: host, containerEnd: host, proto, bind });

test('exposure: public beats host network beats localhost beats internal', () => {
  assert.deepEqual(containerExposure({ ports: [port(8080), port(53, 'local', 'udp')] }), { level: 'public', ports: ['8080'] });
  assert.deepEqual(containerExposure({ ports: [port(5432, 'local')] }), { level: 'local', ports: ['5432'] });
  assert.deepEqual(containerExposure({ hostNetwork: true, ports: [] }), { level: 'host', ports: [] });
  assert.deepEqual(containerExposure({ ports: [] }), { level: 'internal', ports: [] });
  assert.equal(containerExposure({ ports: [port(8443, '192.168.1.5')] }).level, 'public', 'a LAN address is reachable too');

  const byName = new Map([
    ['db', { ports: [port(5432, 'local')] }],
    ['web', { ports: [port(80)] }],
    ['web2', { ports: [port(443)] }],
  ]);
  assert.deepEqual(imageExposure(['db', 'web', 'web2'], byName), { level: 'public', ports: ['80', '443'], containers: ['web', 'web2'] });
  assert.equal(imageExposure(['gone'], byName).level, 'internal');
});

test('priority: fixable and reachable first', () => {
  const base = { status: 'done', counts: { critical: 1, high: 2, medium: 0, low: 0 }, fixableCounts: { critical: 1, high: 2 } };
  const pub = priorityOf({ ...base, exposure: { level: 'public' } });
  const internal = priorityOf({ ...base, exposure: { level: 'internal' } });
  assert.ok(pub > internal);
  const unfixed = priorityOf({ ...base, fixableCounts: {}, exposure: { level: 'public' } });
  assert.ok(unfixed < pub, 'nothing to do about unfixed findings yet, so they rank lower');
  assert.equal(priorityOf({ status: 'never' }), 0);
});

test('score: a clean setup is an A, problems cost points with diminishing returns', () => {
  assert.deepEqual(computeScore({}).score, 100);
  assert.equal(gradeOf(100), 'A');
  const one = computeScore({ checks: [{ title: 'Privileged', severity: 'high', containers: [{ name: 'x' }] }] });
  const many = computeScore({ checks: [{ title: 'Privileged', severity: 'high', containers: Array.from({ length: 40 }, (_, i) => ({ name: `x${i}` })) }] });
  assert.ok(one.score < 100 && one.score > 90);
  assert.ok(many.score >= 65, 'one part alone never takes more than its max');
  assert.equal(many.parts.find((p) => p.key === 'config').lost <= 35, true);
});

test('score: accepted findings are free; items say where points went and link to the fix', () => {
  const s = computeScore({
    checks: [{ title: 'Docker socket mounted', severity: 'high', containers: [{ name: 'portainer', ignored: true }] }],
    daemon: { findings: [{ title: 'Inter-container communication is unrestricted' }] },
    images: [
      { imageId: 'sha256:a', tags: ['redis:7'], status: 'done', counts: { critical: 1, high: 3 }, fixableCounts: { critical: 1, high: 3 }, exposure: { level: 'public' }, os: { family: 'alpine', name: '3.18', eosl: true } },
      { imageId: 'sha256:b', tags: ['app:1'], status: 'never', update: { status: 'done', newerBuild: true } },
    ],
  });
  assert.equal(s.parts.find((p) => p.key === 'config').lost, 0);
  const v = s.parts.find((p) => p.key === 'vulns').items[0];
  assert.match(v.detail, /1 critical, 3 high fixable, reachable from the network/);
  assert.deepEqual(v.to, ['security', 'vulns', 'sha256:a']);
  const upkeep = s.parts.find((p) => p.key === 'upkeep').items.map((i) => i.detail);
  assert.deepEqual(upkeep.sort(), ['a newer build is waiting', 'alpine 3.18 is end of life', 'not scanned']);
  assert.equal(s.fixFirst[0].part, 'vulns');
  assert.deepEqual(s.coverage, { images: 2, scanned: 1, oldScans: 0, updatesChecked: 0 });
});

test('history: one entry per day, persisted; change over a week', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-score-'));
  let t = Date.parse('2026-12-01T10:00:00Z');
  const h = createScoreHistory({ dataDir: dir, now: () => t });
  h.record(60);
  h.record(62);
  t += 8 * 86_400_000;
  const days = h.record(70);
  assert.deepEqual(days, [{ date: '2026-12-01', score: 62, v: SCORE_VERSION }, { date: '2026-12-09', score: 70, v: SCORE_VERSION }]);
  assert.deepEqual(changeOver(days, 7, t), { from: '2026-12-01', delta: 8 });
  const again = createScoreHistory({ dataDir: dir, now: () => t }).record(70);
  assert.equal(again.length, 2);
  assert.equal(changeOver([{ date: '2026-12-09', score: 70 }]), null);
  fs.rmSync(dir, { recursive: true });
});

test('fix first: links go to the one container, the check, or the Patch page when patching is the fix', () => {
  const s = computeScore({
    checks: [
      { check: 'db-port', title: 'Database port', severity: 'high', containers: [{ name: 'pg' }] },
      { check: 'no-limit', title: 'No memory limit', severity: 'medium', containers: [{ name: 'a' }, { name: 'b' }] },
    ],
    images: [
      { imageId: 'sha256:1', tags: ['x:1'], status: 'done', counts: { critical: 1, high: 0, medium: 0, low: 0 },
        fixableCounts: { critical: 1 }, patch: { available: true, plan: { ok: true } } },
      { imageId: 'sha256:2', tags: ['y:1'], status: 'done', counts: { critical: 1, high: 0, medium: 0, low: 0 },
        fixableCounts: { critical: 1 }, patch: { available: true, plan: { ok: true } },
        update: { status: 'done', newerBuild: true, candidates: {} } },
      { imageId: 'sha256:3', tags: ['z:1'], status: 'done', counts: { critical: 1, high: 0, medium: 0, low: 0 },
        fixableCounts: { critical: 1 }, patch: { available: false, plan: { ok: true } } },
    ],
  });
  const to = {};
  for (const i of s.fixFirst) if (i.to[0] !== 'security' || i.to[1] !== 'updates') to[i.label] ??= i.to.join('/');
  assert.equal(to['Database port'], 'security/config/db-port/pg');
  assert.equal(to['No memory limit'], 'security/config/no-limit');
  assert.equal(to['x:1'], 'patch/sha256:1');
  assert.equal(to['y:1'], 'security/vulns/sha256:2', 'a newer upstream build comes before patching');
  assert.equal(to['z:1'], 'security/vulns/sha256:3', 'copa unavailable');
});

test('canPatch and hasUpdate', () => {
  assert.equal(canPatch({ patch: { available: true, plan: { ok: true } } }), true);
  assert.equal(canPatch({ patch: { available: false, plan: { ok: true }, appPlan: { ok: true } } }), true);
  assert.equal(canPatch({ patch: { available: false, plan: { ok: true } } }), false);
  assert.equal(hasUpdate({ update: { status: 'done', candidates: { minor: '1.2' } } }), true);
  assert.equal(hasUpdate({ update: { status: 'done', candidates: { major: '2' } } }), false, 'a major version is a choice, not a fix');
  assert.equal(hasUpdate({ update: { status: 'done', newerBuild: true, inRegistry: false } }), false);
});

test('stopped containers cost nothing; an open Docker API costs more than other daemon findings', () => {
  const check = (stopped) => [{ check: 'privileged', title: 'Privileged', severity: 'high', containers: [{ name: 'x', stopped }] }];
  assert.equal(computeScore({ checks: check(true) }).score, 100);
  assert.ok(computeScore({ checks: check(false) }).score < 100);
  const d = (severity) => computeScore({ daemon: { findings: [{ title: 't', severity }] } }).score;
  assert.ok(d('high') < d('medium'));
});

const scannedImage = (over = {}) => ({
  imageId: 'sha256:a', tags: ['redis:7'], status: 'done', counts: { critical: 2, high: 5 }, fixableCounts: { critical: 2, high: 5 },
  exposure: { level: 'public' }, update: { status: 'done', newerBuild: true, checkedAt: 1 }, ...over,
});

test('scanning or checking an image again does not lift the score', () => {
  const before = computeScore({ images: [scannedImage()] });
  assert.ok(before.score < 100);
  for (const status of ['queued', 'scanning', 'error']) {
    const s = computeScore({ images: [scannedImage({ status })] });
    assert.deepEqual([s.score, s.coverage.scanned], [before.score, 1], status);
    assert.ok(priorityOf(scannedImage({ status })) > 0, status);
  }
  assert.equal(computeScore({ images: [scannedImage({ update: { status: 'checking', newerBuild: true, checkedAt: 1 } })] }).score, before.score);
  const first = computeScore({ images: [{ imageId: 'sha256:b', tags: ['x:1'], status: 'scanning' }] });
  assert.deepEqual(first.parts.find((p) => p.key === 'upkeep').items.map((i) => i.detail), ['not scanned']);
});

test('the items of a part add up to what it lost; fix first goes by urgency', () => {
  const s = computeScore({
    checks: [
      { check: 'privileged', title: 'Privileged', severity: 'high', containers: [{ name: 'a' }] },
      { check: 'port', title: 'Port', severity: 'medium', containers: [{ name: 'a' }, { name: 'b' }] },
      { check: 'root-user', title: 'Root', severity: 'low', containers: Array.from({ length: 20 }, (_, i) => ({ name: `c${i}` })) },
    ],
    images: Array.from({ length: 15 }, (_, i) => scannedImage({ imageId: `sha256:${i}`, tags: [`i:${i}`], update: null })),
  });
  for (const p of s.parts) {
    const sum = p.items.reduce((t, i) => t + i.points, 0);
    assert.ok(Math.abs(sum - p.lost) <= 0.05 * p.items.length + 0.05, `${p.key}: ${sum} and ${p.lost}`);
  }
  assert.equal(s.fixFirst[0].part, 'vulns', 'a crowded part does not push its urgent items down');
});

test('days scored another way are not compared', () => {
  const now = Date.parse('2026-12-31T10:00:00Z');
  const old = [{ date: '2026-12-22', score: 21 }, { date: '2026-12-29', score: 90 }];
  const v = SCORE_VERSION;
  const day1 = [...old, { date: '2026-12-30', score: 88, v }];
  assert.equal(changeOver(day1, 7, now), null);
  assert.equal(rescoredOn(day1), '2026-12-30');
  assert.deepEqual(changeOver([...day1, { date: '2026-12-31', score: 91, v }], 7, now), { from: '2026-12-30', delta: 3 });
  assert.equal(rescoredOn([{ date: '2026-12-30', score: 88, v }]), null);
  assert.equal(rescoredOn([]), null);
});

test('no A while a critical vulnerability can be reached from the network, fix or no fix', () => {
  const image = (level, over = {}) => ({
    imageId: `sha256:${level}`, tags: [`${level}:1`], status: 'done', counts: { critical: 1, high: 0 }, fixableCounts: {}, exposure: { level }, ...over,
  });
  for (const level of ['public', 'host']) {
    const s = computeScore({ images: [image(level), image('internal')] });
    assert.ok(s.score >= 90, 'the number stays');
    assert.deepEqual([s.grade, s.gradeLimit], ['B', { grade: 'B', images: [{ imageId: `sha256:${level}`, name: `${level}:1`, critical: 1 }] }]);
  }
  assert.equal(computeScore({ images: [image('public', { status: 'scanning' })] }).grade, 'B', 'not lifted by a rescan');
  for (const images of [[image('local'), image('internal')], [image('public', { counts: { critical: 0, high: 9 } })], [image('public', { counts: null, status: 'never' })]]) {
    const s = computeScore({ images });
    assert.deepEqual([s.grade, s.gradeLimit], ['A', null]);
  }
  // Already below an A: nothing to hold back, and never raised.
  const checks = [{ check: 'privileged', title: 'P', severity: 'high', containers: Array.from({ length: 30 }, (_, i) => ({ name: `x${i}` })) }];
  const low = computeScore({ checks, images: [image('public')] });
  assert.deepEqual([low.grade, low.gradeLimit], ['C', null]);
});

test('scans older than a week are counted, also while such an image is scanned again', () => {
  const now = Date.parse('2026-12-30T00:00:00Z');
  const at = (days, over) => scannedImage({ scannedAt: now - days * 86_400_000, ...over });
  const { coverage } = computeScore({ now, images: [at(1), at(6.9), at(7.1), at(20, { status: 'scanning' }), { imageId: 'x', status: 'never' }] });
  assert.deepEqual([coverage.scanned, coverage.oldScans], [4, 2]);
});
