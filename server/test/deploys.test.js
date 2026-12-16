import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDeployStore } from '../src/deploy/deploys.js';

test('deploy store keeps latest record per project and persists', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captain-deploys-'));
  const store = createDeployStore({ dataDir: dir });
  assert.equal(store.get('shop'), null);
  store.set('shop', { status: 'deploying', previous: [{ ref: 'nginx:1', imageId: 'sha256:' + 'a'.repeat(64) }], current: [] });
  store.set('shop', { ...store.get('shop'), status: 'healthy', current: [{ ref: 'nginx:1', imageId: 'sha256:' + 'b'.repeat(64) }] });
  store.set('other', { status: 'healthy', previous: [], current: [] });
  assert.equal(store.list().length, 2);
  const again = createDeployStore({ dataDir: dir });
  assert.equal(again.get('shop').status, 'healthy');
  assert.equal(again.get('other').project, 'other');
  assert.equal(again.get('shop').previous.length, 1);
});
