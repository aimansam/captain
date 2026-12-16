import test from 'node:test';
import assert from 'node:assert/strict';
import { orderServices } from '../src/deploy/rebuild.js';

test('compose services are ordered by depends_on', () => {
  const cfg = {
    services: {
      web: { depends_on: { api: {} } },
      api: { depends_on: { db: {} } },
      db: {},
      worker: { depends_on: { api: {}, db: {} } },
    },
  };
  const order = orderServices(cfg);
  assert.ok(order.indexOf('db') < order.indexOf('api'));
  assert.ok(order.indexOf('api') < order.indexOf('web'));
  assert.ok(order.indexOf('api') < order.indexOf('worker'));
  assert.equal(order.length, 4);
  assert.deepEqual(orderServices({}), []);
});
