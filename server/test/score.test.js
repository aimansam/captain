import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  canPatch, changeOver, computeScore, containerExposure, createScoreHistory, hasUpdate, imageExposure, priorityOf, rescoredOn, SCORE_VERSION,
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

const high = (names, over = {}) => ({ check: 'privileged', title: 'Privileged', severity: 'high', containers: names.map((name) => ({ name })), ...over });
const many = (k) => Array.from({ length: k }, (_, i) => `x${i}`);

test('score: a clean setup is a full 100, and one serious problem is no A', () => {
  assert.deepEqual([computeScore({}).score, computeScore({}).grade], [100, 'A']);
  const of = (o) => computeScore(o);
  assert.deepEqual([of({ checks: [high(['x'])] }).score, of({ checks: [high(['x'])] }).grade], [85, 'B']);
  const three = of({ checks: ['a', 'b', 'c'].map((check) => high(['x'], { check })) });
  assert.deepEqual([three.score, three.grade], [61, 'C']);
  const api = of({ daemon: { findings: [{ title: 'Docker API open', severity: 'high' }] } });
  assert.deepEqual([api.score, api.grade], [40, 'F']);
});

test('score: one more problem always costs something, but each of a kind less than the last', () => {
  const at = [0, 1, 2, 3, 10, 40].map((k) => computeScore({ checks: k ? [high(many(k))] : [] }).score);
  for (let i = 1; i < at.length; i += 1) assert.ok(at[i] < at[i - 1], at.join());
  assert.ok(at[0] - at[1] > at[1] - at[2]);
  // Whatever the mix, adding a small problem never raises the score.
  const img = (critical) => ({ imageId: `sha256:${critical}`, tags: ['i:1'], counts: { critical, high: 0 }, fixableCounts: { critical }, exposure: { level: 'internal' } });
  assert.ok(computeScore({ images: [img(50), img(1)] }).score < computeScore({ images: [img(50), img(0)] }).score);
  // Advice adds up to a tenth at most, and healthy containers don't hide a bad one.
  const lows = computeScore({ checks: [high(many(500), { severity: 'low' })] });
  assert.equal(lows.score, 90);
  const clean = Array.from({ length: 50 }, () => img(0));
  assert.equal(computeScore({ checks: [high(['x'])], images: clean }).score, 85);
});

test('score: what can be reached from the network costs more, and so does what can be fixed', () => {
  const port = [{ host: 80, hostEnd: 80, proto: 'tcp', bind: 'all' }];
  const setting = (ports) => computeScore({ checks: [high(['x'])], containers: [{ name: 'x', ports }] });
  assert.deepEqual([setting([]).score, setting(port).score], [85, 80]);
  assert.match(setting(port).fixFirst[0].detail, /reachable from the network/);
  const vuln = (level, fixable, critical = 5) => computeScore({
    images: [{ imageId: 'sha256:a', tags: ['a:1'], counts: { critical, high: 0 }, fixableCounts: { critical: fixable ? critical : 0 }, exposure: { level } }],
  });
  assert.ok(vuln('public', true).score < vuln('local', true).score && vuln('local', true).score < vuln('internal', true).score);
  assert.ok(vuln('public', true).score < vuln('public', false).score);
  assert.ok(vuln('public', true, 50).score < vuln('public', true, 5).score, '50 are worse than 5');
  assert.deepEqual([vuln('public', false).fixFirst[0].noFix, vuln('public', true).fixFirst[0].noFix], [true, false]);
  assert.match(vuln('public', false).fixFirst[0].detail, /5 critical without a fix, reachable from the network/);
});

test('score: not scanning costs by the share of images', () => {
  const images = (k) => Array.from({ length: 10 }, (_, i) => ({ imageId: `sha256:${i}`, tags: [`i:${i}`], ...(i < k ? {} : { counts: { critical: 0 } }) }));
  assert.deepEqual([0, 1, 3, 10].map((k) => computeScore({ images: images(k) }).score), [100, 96, 88, 60]);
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
  assert.equal(s.parts.find((p) => p.key === 'config').risk, 0);
  const v = s.parts.find((p) => p.key === 'vulns').items[0];
  assert.match(v.detail, /1 critical, 3 high fixable, reachable from the network/);
  assert.deepEqual(v.to, ['security', 'vulns', 'sha256:a']);
  const upkeep = s.parts.find((p) => p.key === 'upkeep').items.map((i) => i.detail);
  assert.deepEqual(upkeep.sort(), ['a newer build is waiting', 'alpine 3.18 is end of life', 'not scanned, 1 of 2']);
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
  assert.deepEqual(first.parts.find((p) => p.key === 'upkeep').items.map((i) => i.detail), ['not scanned, 1 of 1']);
});

test('the items multiply out to their part, and the parts to the score; fix first goes by urgency', () => {
  const s = computeScore({
    checks: [
      high(['a']),
      { check: 'port', title: 'Port', severity: 'medium', containers: [{ name: 'a' }, { name: 'b' }] },
      { check: 'root-user', title: 'Root', severity: 'low', containers: Array.from({ length: 20 }, (_, i) => ({ name: `c${i}` })) },
    ],
    images: Array.from({ length: 15 }, (_, i) => scannedImage({ imageId: `sha256:${i}`, tags: [`i:${i}`], update: null })),
  });
  const left = (list) => list.reduce((k, x) => k * (1 - x.risk / 100), 100);
  for (const p of s.parts) assert.ok(Math.abs(left(p.items) - (100 - p.risk)) < 0.6, `${p.key}: ${left(p.items)} and ${p.risk}`);
  assert.ok(Math.abs(left(s.parts) - s.score) < 0.6);
  assert.equal(s.fixFirst[0].part, 'vulns', 'a crowded part does not push its urgent items down');
  const risks = s.fixFirst.map((i) => i.risk);
  assert.deepEqual(risks, [...risks].sort((a, b) => b - a));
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
  for (const level of ['public', 'host']) assert.equal(computeScore({ images: [image(level), image('internal')] }).grade, 'B');
  assert.equal(computeScore({ images: [image('public', { status: 'scanning' })] }).grade, 'B', 'not lifted by a rescan');
  for (const images of [[image('local'), image('internal')], [image('public', { counts: { critical: 0, high: 9 } })]]) {
    assert.equal(computeScore({ images }).grade, 'A');
  }
  const old = image('public', { counts: { critical: 0 }, os: { family: 'debian', name: '9', eosl: true } });
  assert.equal(computeScore({ images: [old] }).grade, 'B', 'nor with a reachable base that gets no fixes');
});

test('scans older than a week are counted, also while such an image is scanned again', () => {
  const now = Date.parse('2026-12-30T00:00:00Z');
  const at = (days, over) => scannedImage({ scannedAt: now - days * 86_400_000, ...over });
  const { coverage } = computeScore({ now, images: [at(1), at(6.9), at(7.1), at(20, { status: 'scanning' }), { imageId: 'x', status: 'never' }] });
  assert.deepEqual([coverage.scanned, coverage.oldScans], [4, 2]);
});
