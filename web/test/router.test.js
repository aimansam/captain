import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeHref, DASHBOARD_PAGES, pageOf, href, SECURITY_PAGES, SETTINGS_PAGES, SYSTEM_PAGES } from '../src/router.js';
import { SETTINGS_TABS } from '../src/settings.js';

test('pageOf defaults to the dashboard', () => {
  assert.deepEqual(pageOf([]), { section: 'dashboard', tab: 'overview' });
  assert.deepEqual(pageOf(['dashboard']), { section: 'dashboard', tab: 'overview' });
  assert.deepEqual(pageOf(['bogus']), { section: 'dashboard', tab: 'overview' });
});

test('pageOf routes the ports section', () => {
  assert.deepEqual(pageOf(['ports']), { section: 'ports' });
});

test('pageOf routes security with an overview default', () => {
  assert.deepEqual(pageOf(['security']), { section: 'security', page: 'overview', imageId: null });
});

test('pageOf routes known security pages and defaults unknown ones', () => {
  assert.deepEqual(pageOf(['security', 'updates']), { section: 'security', page: 'updates', imageId: null });
  assert.deepEqual(pageOf(['security', 'config']), { section: 'security', page: 'config', imageId: null, check: null, container: null });
  assert.deepEqual(pageOf(['security', 'nope']), { section: 'security', page: 'overview', imageId: null });
});

test('pageOf captures the image id on the vulns and updates pages only', () => {
  assert.deepEqual(pageOf(['security', 'vulns', 'sha256:abc']), {
    section: 'security', page: 'vulns', imageId: 'sha256:abc',
  });
  assert.deepEqual(pageOf(['security', 'updates', 'x']), {
    section: 'security', page: 'updates', imageId: 'x',
  });
  assert.deepEqual(pageOf(['security', 'changes', 'x']), {
    section: 'security', page: 'changes', imageId: null,
  });
});

test('href builds hash paths', () => {
  assert.equal(href('security', 'vulns'), '#/security/vulns');
  assert.equal(href(''), '#/');
});

test('SECURITY_PAGES lists the five pages', () => {
  assert.deepEqual(SECURITY_PAGES, ['overview', 'vulns', 'updates', 'config', 'changes']);
});

test('compose editor routes carry an optional proposal and round-trip through composeHref', () => {
  const parse = (h) => h.replace(/^#\//, '').split('/').map(decodeURIComponent);
  assert.deepEqual(pageOf(['projects', 'shop', 'compose']), { section: 'compose', project: 'shop', fix: null, image: null });
  assert.deepEqual(pageOf(['projects', 'shop']), { section: 'dashboard', tab: 'overview' });
  const fix = { container: 'abc123', check: 'db-port-exposed', accept: true };
  assert.deepEqual(pageOf(parse(composeHref('shop', { fix }))).fix, fix);
  assert.equal(pageOf(parse(composeHref('shop', { fix: { ...fix, accept: false } }))).fix.accept, false);
  const image = { from: 'ghcr.io/acme/api:1.2', to: 'ghcr.io/acme/api:1.3' };
  assert.deepEqual(pageOf(parse(composeHref('shop', { image }))).image, image);
  assert.equal(composeHref('shop'), '#/projects/shop/compose');
});

test('the Compose tab lists projects and has a page for a new one', () => {
  assert.deepEqual(pageOf(['compose']), { section: 'compose', project: null, create: false, template: null });
  assert.deepEqual(pageOf(['compose', 'new']), { section: 'compose', project: null, create: true, template: null });
  assert.deepEqual(pageOf(['compose', 'whatever']), { section: 'compose', project: null, create: false, template: null });
});

test('a container opens in the drawer, with an overview default tab', () => {
  assert.deepEqual(pageOf(['containers']), { section: 'containers' });
  assert.deepEqual(pageOf(['containers', 'jellyfin']), { section: 'containers', container: 'jellyfin', tab: 'overview' });
  assert.deepEqual(pageOf(['containers', 'jellyfin', 'logs']), { section: 'containers', container: 'jellyfin', tab: 'logs' });
  assert.deepEqual(pageOf(['containers', 'jellyfin', 'nope']), { section: 'containers', container: 'jellyfin', tab: 'overview' });
  assert.equal(href('containers', 'my app', 'logs'), '#/containers/my%20app/logs');
});

test('a config check, and one container fix for it, have their own links', () => {
  assert.deepEqual(pageOf(['security', 'config', 'db-port']), { section: 'security', page: 'config', imageId: null, check: 'db-port', container: null });
  assert.deepEqual(pageOf(['security', 'config', 'db-port', 'shop-postgres']), {
    section: 'security', page: 'config', imageId: null, check: 'db-port', container: 'shop-postgres',
  });
});

test('the Dashboard and System tabs, and a new project from a template', () => {
  assert.deepEqual(DASHBOARD_PAGES.map((t) => pageOf(['dashboard', t]).tab), DASHBOARD_PAGES);
  assert.deepEqual(SYSTEM_PAGES.map((t) => pageOf(['system', t]).tab), SYSTEM_PAGES);
  assert.equal(pageOf(['dashboard', 'nope']).tab, 'overview');
  assert.equal(pageOf(['compose', 'new', 'postgres']).template, 'postgres');
});

test('the System page', () => {
  assert.deepEqual(pageOf(['system']), { section: 'system', tab: 'overview' });
  assert.deepEqual(pageOf(['system', 'anything']), { section: 'system', tab: 'overview' });
});

test('the Patch page, with one image open', () => {
  assert.deepEqual(pageOf(['patch']), { section: 'patch', imageId: null });
  assert.deepEqual(pageOf(['patch', 'sha256:abc']), { section: 'patch', imageId: 'sha256:abc' });
});

test('pageOf opens pages on a filter or panel, for links from the Dashboard', () => {
  assert.deepEqual(pageOf(['patch', 'attention']), { section: 'patch', imageId: null, view: 'attention' });
  assert.deepEqual(pageOf(['patch', 'sha256:abc']), { section: 'patch', imageId: 'sha256:abc' });
  assert.deepEqual(pageOf(['ports', 'conflicts']), { section: 'ports', filter: 'conflicts' });
  assert.deepEqual(pageOf(['ports', 'nope']), { section: 'ports' });
  assert.deepEqual(pageOf(['system', 'updates']), { section: 'system', tab: 'captain', focus: 'updates' });
  assert.deepEqual(pageOf(['system', 'activity', 'failed']), { section: 'system', tab: 'activity', group: 'failed' });
  assert.deepEqual(pageOf(['system', 'activity', 'bogus']), { section: 'system', tab: 'activity', group: 'all' });
  assert.deepEqual(pageOf(['system']), { section: 'system', tab: 'overview' });
});

test('pageOf routes the Settings tabs, General by default', () => {
  assert.deepEqual(pageOf(['settings']), { section: 'settings', tab: 'general' });
  assert.deepEqual(pageOf(['settings', 'container']), { section: 'settings', tab: 'container' });
  assert.deepEqual(pageOf(['settings', 'nope']), { section: 'settings', tab: 'general' });
  assert.deepEqual(SETTINGS_TABS.map((t) => t.key), SETTINGS_PAGES, 'every tab has a route');
});
