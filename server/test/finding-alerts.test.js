import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFindingAlerts } from '../src/security/finding-alerts.js';

const DAY = 86_400_000;
const high = (check = 'privileged', items = []) => ({ check, severity: 'high', ignored: false, items });
const box = (name, findings = [], running = true) => ({ name, running, findings });

function setup(dataDir = null) {
  const sent = [];
  let t = 1_000_000_000_000;
  const make = () => createFindingAlerts({ dataDir, notify: (e) => sent.push(e), now: () => t });
  return { sent, make, wait: (ms) => { t += ms; } };
}

test('what is there at first is learned, not reported; a new high finding is reported once', () => {
  const { sent, make } = setup();
  const a = make();
  a.check([box('old', [high()])]);
  assert.equal(sent.length, 0);
  a.check([box('old', [high()]), box('new', [high('docker-sock', ['/run']), { check: 'root-user', severity: 'low', items: [] }])]);
  a.check([box('old', [high()]), box('new', [high('docker-sock', ['/run'])])]);
  assert.deepEqual(sent, [{
    type: 'config_findings',
    findings: [{ container: 'new', check: 'docker-sock', title: 'Can control Docker through a mount', severity: 'high', detail: '' }],
  }]);
});

test('a second database port on the same container is reported', () => {
  const { sent, make } = setup();
  const a = make();
  a.check([box('db', [high('db-port-exposed', ['5432'])])]);
  a.check([box('db', [high('db-port-exposed', ['5432', '6379'])])]);
  assert.deepEqual(sent.map((e) => e.findings.map((f) => f.detail)), [['6379']]);
});

test('recreated, stopped and backed-up containers are not reported again; a finding that returns is', () => {
  const { sent, make, wait } = setup();
  const a = make();
  a.check([box('x', [high()])]);
  a.check([]); // being recreated
  a.check([box('0123456789ab_x', [high()])]); // Compose's name for the old one
  wait(DAY);
  a.check([box('x', [high()], false)]);
  a.check([box('x', [high()])]);
  assert.equal(sent.length, 0);
  a.check([box('x', [])]); // fixed
  a.check([box('x', [high()])]);
  assert.equal(sent.length, 1);
});

test('a new stopped container is reported when it first runs; accepted findings never are', () => {
  const { sent, make } = setup();
  const a = make();
  a.check([]);
  a.check([box('x', [high()], false), box('ok', [{ ...high(), ignored: true }])]);
  assert.equal(sent.length, 0);
  a.check([box('x', [high()])]);
  assert.equal(sent.length, 1);
});

test('it remembers across restarts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-alerts-'));
  const { sent, make } = setup(dir);
  make().check([box('x', [high()])]);
  make().check([box('x', [high()]), box('y', [high()])]);
  make().check([box('x', [high()]), box('y', [high()])]);
  assert.deepEqual(sent.map((e) => e.findings.map((f) => f.container)), [['y']]);
});
