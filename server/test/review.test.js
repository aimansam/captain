import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createReviewStore, diffFindings, openFindings } from '../src/security/review.js';

test('open findings leave out accepted ones', () => {
  const report = { checks: [
    { check: 'privileged', containers: [{ name: 'a', ignored: false }, { name: 'b', ignored: true }] },
    { check: 'root-user', containers: [{ name: 'a', ignored: false }] },
  ] };
  assert.deepEqual(openFindings(report), ['a|privileged', 'a|root-user']);
});

test('changes since the review name the container and the check', () => {
  const d = diffFindings(['a|privileged', 'b|root-user'], ['b|root-user', 'c|db-port-exposed']);
  assert.deepEqual(d.fixed, [{ name: 'a', check: 'privileged', title: 'Privileged container', severity: 'high', detail: '' }]);
  assert.deepEqual(d.added.map((x) => [x.name, x.check, x.severity]), [['c', 'db-port-exposed', 'high']]);
});

test('the first look sets the baseline; marking reviewed moves it; it survives a restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-review-'));
  const store = createReviewStore({ dataDir: dir });
  const first = store.changes(['a|privileged']);
  assert.deepEqual([first.fixed, first.added], [[], []]);
  const later = store.changes(['b|root-user']);
  assert.deepEqual([later.fixed.length, later.added.length], [1, 1]);

  const reloaded = createReviewStore({ dataDir: dir });
  assert.equal(reloaded.changes(['b|root-user']).fixed.length, 1, 'baseline kept across restarts');
  reloaded.review(['b|root-user']);
  const after = reloaded.changes(['b|root-user']);
  assert.deepEqual([after.fixed, after.added], [[], []]);
  assert.ok(after.since >= first.since);
});

test('one more open port on a container is a change', () => {
  const report = (items) => ({ checks: [{ check: 'port-all-interfaces', containers: [{ name: 'web', ignored: false, items }] }] });
  const d = diffFindings(openFindings(report(['80'])), openFindings(report(['80', '22'])));
  assert.deepEqual([d.fixed, d.added.map((x) => [x.name, x.check, x.detail])], [[], [['web', 'port-all-interfaces', '22']]]);
});

test('a baseline from before findings had items is brought up to date without listing them as new', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-review-'));
  fs.writeFileSync(path.join(dir, 'config-review.json'), JSON.stringify({ at: 1000, open: ['web|port-all-interfaces', 'old|db-port-exposed', 'web|root-user'] }));
  const store = createReviewStore({ dataDir: dir });
  const first = store.changes(['web|port-all-interfaces|80', 'web|root-user']);
  assert.equal(first.since, 1000, 'the review date stays');
  assert.deepEqual([first.added, first.fixed.map((x) => x.name)], [[], ['old']]);
  assert.deepEqual(store.changes(['web|port-all-interfaces|80', 'web|port-all-interfaces|22', 'web|root-user']).added.map((x) => x.detail), ['22']);
  fs.rmSync(dir, { recursive: true });
});
