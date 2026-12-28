import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addressFor, containerBody, containerDirty, containerForm, countdown, dirtyTabs, draftChanges, fieldValue, groupItems, groupsOnTab, randomToken,
  sourceLabel, tabOfGroup,
} from '../src/settings.js';
import { pageOf } from '../src/router.js';

const items = [
  { key: 'SCAN_INTERVAL_HOURS', group: 'scanning', type: 'int', value: '0' },
  { key: 'UPDATE_CHECK', group: 'updates', type: 'bool', value: 'true' },
  { key: 'TRUST_PROXY', group: 'access', type: 'text', value: '' },
  { key: 'CAPTAIN_ADMIN_TOKEN', group: 'tokens', type: 'secret', set: true },
];

test('settings are grouped in the server’s order, empty groups left out', () => {
  const g = groupItems(items, [{ key: 'updates', label: 'U' }, { key: 'scanning', label: 'S' }, { key: 'activity', label: 'A' }]);
  assert.deepEqual(g.map((x) => [x.key, x.items.length]), [['updates', 1], ['scanning', 1]]);
});

test('only edited fields that differ are saved; a secret only once typed or cleared', () => {
  assert.equal(fieldValue(items[1]), true);
  assert.equal(fieldValue(items[3]), '');
  assert.deepEqual(draftChanges(items, {}), {});
  assert.deepEqual(draftChanges(items, { SCAN_INTERVAL_HOURS: '0', UPDATE_CHECK: true, CAPTAIN_ADMIN_TOKEN: '  ' }), {});
  assert.deepEqual(draftChanges(items, { SCAN_INTERVAL_HOURS: ' 24 ', UPDATE_CHECK: false, TRUST_PROXY: '1', CAPTAIN_ADMIN_TOKEN: 'abc' }),
    { SCAN_INTERVAL_HOURS: '24', UPDATE_CHECK: false, TRUST_PROXY: '1', CAPTAIN_ADMIN_TOKEN: 'abc' });
  assert.deepEqual(draftChanges(items, { CAPTAIN_ADMIN_TOKEN: null }), { CAPTAIN_ADMIN_TOKEN: '' });
});

test('source badges and tokens', () => {
  assert.equal(sourceLabel({ source: 'captain' }).text, 'set here');
  assert.equal(sourceLabel({ source: 'env' }).text, '.env');
  assert.equal(sourceLabel({ source: 'default' }).text, 'default');
  const t = randomToken();
  assert.match(t, /^[A-Za-z0-9_-]{32}$/);
  assert.notEqual(t, randomToken());
  assert.equal(randomToken(3, (a) => a.fill(255)), '____');
});

test('the new address follows the page’s host unless Captain listens on one address', () => {
  assert.equal(addressFor({ protocol: 'http:', hostname: 'nas.lan', bind: '', port: 9000 }), 'http://nas.lan:9000');
  assert.equal(addressFor({ hostname: 'nas.lan', bind: '127.0.0.1', port: 9000 }), 'http://localhost:9000');
  assert.equal(addressFor({ hostname: 'nas.lan', bind: '192.168.1.5', port: 80 }), 'http://192.168.1.5:80');
  assert.equal(addressFor({ hostname: 'nas.lan', bind: 'fd00::5', port: 80 }), 'http://[fd00::5]:80');
});

test('the container form round-trips the settings and knows when it changed', () => {
  const config = { port: 8787, bind: '', stacks: 'auto', composeRoot: '/srv/stacks', composeEdit: true };
  const f = containerForm(config, ['/srv/a']);
  assert.deepEqual(containerBody(f), { port: 8787, bind: '', stacks: 'auto', composeRoot: '/srv/stacks', composeEdit: true, https: false });
  assert.equal(containerDirty(f, config, ['/srv/a']), false);
  assert.deepEqual(f.chosen, ['/srv/a'], 'choosing starts from what was found');
  assert.equal(containerDirty({ ...f, port: '9000' }, config, ['/srv/a']), true);
  const custom = containerForm({ ...config, bind: '10.0.0.2', stacks: ['/srv/b'] });
  assert.deepEqual([custom.bindChoice, custom.bindCustom, custom.stacksMode], ['custom', '10.0.0.2', 'chosen']);
  assert.deepEqual(containerBody({ ...custom, stacksMode: 'none' }).stacks, 'none');
});

test('countdown and the settings route', () => {
  assert.equal(countdown(125), '2m 05s');
  assert.equal(countdown(-3), '0m 00s');
  assert.deepEqual(pageOf(['settings']), { section: 'settings', tab: 'general' });
});

test('each setting group is on one tab; an unknown group shows on General', () => {
  assert.equal(tabOfGroup('patching'), 'patching');
  assert.equal(tabOfGroup('tokens'), 'access');
  assert.equal(tabOfGroup('notifications'), 'notifications');
  assert.equal(tabOfGroup('scanning'), 'general');
  assert.equal(tabOfGroup('something-new'), 'general');
  const groups = [{ key: 'scanning' }, { key: 'access' }, { key: 'something-new' }, { key: 'tokens' }];
  assert.deepEqual(groupsOnTab(groups, 'general').map((g) => g.key), ['scanning', 'something-new']);
  assert.deepEqual(groupsOnTab(groups, 'access').map((g) => g.key), ['access', 'tokens']);
  assert.deepEqual(groupsOnTab(groups, 'container'), []);
});

test('the tabs with unsaved changes', () => {
  const changes = draftChanges(items, { SCAN_INTERVAL_HOURS: '6', CAPTAIN_ADMIN_TOKEN: 'abc' });
  assert.deepEqual([...dirtyTabs(items, changes)].sort(), ['access', 'general']);
  assert.equal(dirtyTabs(items, {}).size, 0);
});

test('https: the address scheme, the form field and the certificate names', async () => {
  const { certificateNames, coversHost, TRUST_STEPS } = await import('../src/settings.js');
  assert.equal(addressFor({ protocol: 'http:', hostname: 'nas.lan', port: 8787, https: true }), 'https://nas.lan:8787');
  assert.equal(addressFor({ protocol: 'https:', hostname: 'nas.lan', port: 8787, https: false }), 'http://nas.lan:8787');
  assert.equal(addressFor({ protocol: 'https:', hostname: 'nas.lan', port: 8787 }), 'https://nas.lan:8787', 'unchanged when not given');
  const f = containerForm({ port: 8787, bind: '', stacks: 'auto', composeRoot: '', composeEdit: false, https: true });
  assert.equal(containerBody(f).https, true);
  assert.equal(containerBody(containerForm({ port: 8787, bind: '', stacks: 'auto', composeRoot: '', composeEdit: false })).https, false, 'off when .env has none');
  const names = certificateNames({ dns: ['localhost', 'nas.lan', '*.home.arpa'], ips: ['127.0.0.1', '192.168.1.5'] });
  assert.deepEqual(names, ['localhost', 'nas.lan', '*.home.arpa', '127.0.0.1', '192.168.1.5']);
  assert.equal(coversHost(names, '192.168.1.5'), true);
  assert.equal(coversHost(names, 'NAS.lan'), true);
  assert.equal(coversHost(names, 'captain.home.arpa'), true);
  assert.equal(coversHost(names, 'a.b.home.arpa'), false, 'a wildcard covers one level');
  assert.equal(coversHost(names, '192.168.1.6'), false);
  assert.deepEqual(TRUST_STEPS.map(([os]) => os), ['Windows', 'macOS', 'Linux', 'iPhone and iPad', 'Android']);
});

test('the HTTPS-only cookie counts as on with Captain’s own HTTPS, whatever is saved', async () => {
  const { alwaysOn } = await import('../src/settings.js');
  const cookie = { key: 'SECURE_COOKIE', value: 'false' };
  assert.equal(alwaysOn(cookie, { on: true }), true);
  assert.equal(alwaysOn(cookie, { on: false }), false, 'behind a proxy the saved value counts');
  assert.equal(alwaysOn(cookie, undefined), false);
  assert.equal(alwaysOn({ key: 'UPDATE_CHECK' }, { on: true }), false);
});
