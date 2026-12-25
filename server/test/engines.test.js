import { test } from 'node:test';
import assert from 'node:assert/strict';
import { satisfies } from '../src/security/engines.js';
import { refineReport } from '../src/security/scanner.js';

test('satisfies reads npm engines ranges', () => {
  const cases = [
    ['16.13.1', '>=20', false], ['20.0.0', '>=20', true], ['22.11.0', '>= 18', true],
    ['16.13.1', '>=20.19.0', false], ['20.19.0', '>=20.19.0', true],
    ['18.20.4', '^18.17.0 || >=20.5.0', true], ['20.1.0', '^18.17.0 || >=20.5.0', false], ['21.0.0', '^18.17.0 || >=20.5.0', true],
    ['16.13.1', '14 || 16 || >=18', true], ['15.0.0', '14 || 16 || >=18', false],
    ['16.13.1', '>=12.22.0 <13 || >=14.17', true], ['13.1.0', '>=12.22.0 <13 || >=14.17', false],
    ['16.13.1', '14 - 16', true], ['17.0.0', '14 - 16', false], ['16.2.0', '14.1 - 16.1', false],
    ['16.13.9', '~16.13.1', true], ['16.14.0', '~16.13.1', false], ['16.20.0', '16.x', true], ['17.0.0', '16.x', false],
    ['0.2.9', '^0.2.3', true], ['0.3.0', '^0.2.3', false], ['0.0.4', '^0.0.3', false],
    ['16.13.1', '*', true], ['16.13.1', '', true], ['v16.13.1', '>16.13.0', true], ['16.13.1', '<=16.13', true],
    ['16.14.0', '<=16.13', false], ['16.13.1', '=16.13.1', true], ['20.0.0-pre', '>=20', true],
  ];
  for (const [v, range, want] of cases) assert.equal(satisfies(v, range), want, `${v} ${range}`);
});

test('satisfies gives null when the version or range cannot be read', () => {
  assert.equal(satisfies('16', '>=20'), null, 'a major alone is not a version');
  assert.equal(satisfies('', '>=20'), null);
  assert.equal(satisfies('16.13.1', 'node >= 20'), null);
  assert.equal(satisfies('16.13.1', { node: '>=20' }), null);
});

const npmPkg = (pkg, fixedIn) => ({
  pkg, kind: 'app', type: 'node-pkg', fixedIn, actionable: true, count: 2,
  severities: { critical: 0, high: 2, medium: 0, low: 0, unknown: 0 },
});
const report = (nodeVersion, packages) => ({
  nodeVersion, packages, fixable: 2 * packages.length,
  byKind: { os: { total: 0, fixable: 0 }, app: { total: 2 * packages.length, fixable: 2 * packages.length } },
});
const registry = (engines, seen = []) => async (url) => {
  seen.push(url);
  const name = decodeURIComponent(new URL(url).pathname.split('/')[1]);
  if (!(name in engines)) return { ok: false, status: 404 };
  return { ok: true, json: async () => ({ name, engines: engines[name] }) };
};

test('npm fixes whose engines.node rules out the image Node are not fixable', async () => {
  const seen = [];
  const r = await refineReport(report('20.11.1', [npmPkg('whatwg-url', '15.1.0'), npmPkg('ws', '8.17.1'), npmPkg('@scope/old', '1.0.0')]), {
    fetchImpl: registry({ 'whatwg-url': { node: '>=22' }, ws: { node: '>=10.0.0' }, '@scope/old': undefined }, seen),
  });
  const by = Object.fromEntries(r.packages.map((p) => [p.pkg, p]));
  assert.equal(by['whatwg-url'].actionable, false);
  assert.match(by['whatwg-url'].note, /whatwg-url 15\.1\.0 needs Node >=22; this image runs Node 20\.11\.1/);
  assert.equal(by.ws.actionable, true);
  assert.equal(by['@scope/old'].actionable, true, 'no engines declared');
  assert.equal(r.fixable, 4);
  assert.equal(r.byKind.app.fixable, 4);
  assert.ok(seen.includes('https://registry.npmjs.org/@scope%2Fold/1.0.0'), seen.join(' '));
});

test('the engines check leaves npm fixes alone when it cannot tell', async () => {
  let calls = 0;
  const offline = async () => { calls += 1; throw new Error('offline'); };
  const r = await refineReport(report('22.1.0', [npmPkg('not-cached-a', '2.0.0')]), { fetchImpl: offline });
  assert.equal(r.packages[0].actionable, true, 'registry unreachable');
  const unknown = await refineReport(report(null, [npmPkg('not-cached-b', '2.0.0')]), { fetchImpl: offline });
  assert.equal(unknown.packages[0].actionable, true, 'Node version unknown');
  assert.equal(calls, 1, 'no lookup without a Node version');
  const odd = await refineReport(report('22.1.0', [npmPkg('not-cached-c', '2.0.0')]), { fetchImpl: registry({ 'not-cached-c': { node: 'latest please' } }) });
  assert.equal(odd.packages[0].actionable, true, 'unreadable range');
});
