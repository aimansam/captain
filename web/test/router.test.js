import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageOf, href, SECURITY_PAGES } from '../src/router.js';

test('pageOf defaults to containers', () => {
  assert.deepEqual(pageOf([]), { section: 'containers' });
  assert.deepEqual(pageOf(['bogus']), { section: 'containers' });
});

test('pageOf routes the ports section', () => {
  assert.deepEqual(pageOf(['ports']), { section: 'ports' });
});

test('pageOf routes security with an overview default', () => {
  assert.deepEqual(pageOf(['security']), { section: 'security', page: 'overview', imageId: null });
});

test('pageOf routes known security pages and defaults unknown ones', () => {
  assert.deepEqual(pageOf(['security', 'updates']), { section: 'security', page: 'updates', imageId: null });
  assert.deepEqual(pageOf(['security', 'nope']), { section: 'security', page: 'overview', imageId: null });
});

test('pageOf captures the image id only on the vulns page', () => {
  assert.deepEqual(pageOf(['security', 'vulns', 'sha256:abc']), {
    section: 'security', page: 'vulns', imageId: 'sha256:abc',
  });
  assert.deepEqual(pageOf(['security', 'updates', 'x']), {
    section: 'security', page: 'updates', imageId: null,
  });
});

test('href builds hash paths', () => {
  assert.equal(href('security', 'vulns'), '#/security/vulns');
  assert.equal(href(''), '#/');
});

test('SECURITY_PAGES lists the five pages', () => {
  assert.deepEqual(SECURITY_PAGES, ['overview', 'config', 'vulns', 'updates', 'changes']);
});
