import test from 'node:test';
import assert from 'node:assert/strict';
import { environmentOf, parseEnvironments } from '../src/deploy/environments.js';

test('project environment labels are parsed safely', () => {
  const spec = 'prod:shop, api; staging:dev-shop;bad; prod:../etc,other';
  assert.equal(environmentOf('shop', spec), 'prod');
  assert.equal(environmentOf('api', spec), 'prod');
  assert.equal(environmentOf('dev-shop', spec), 'staging');
  assert.equal(environmentOf('other', spec), 'prod');
  assert.equal(environmentOf('../etc', spec), null);
  assert.equal(environmentOf('missing', spec), null);
  assert.equal(parseEnvironments('').size, 0);
});
