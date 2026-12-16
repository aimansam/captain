import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotifier } from '../src/core/notify.js';

test('notifier posts JSON events to the configured webhook and stays silent without one', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    return { ok: true, status: 204 };
  };
  const notify = createNotifier({ url: 'https://hooks.example/captain', fetchImpl });
  assert.equal(await notify({ type: 'job_failed', target: 'shop', error: 'boom' }), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://hooks.example/captain');
  assert.equal(calls[0].opts.method, 'POST');
  assert.equal(calls[0].body.type, 'job_failed');
  assert.ok(calls[0].body.at);

  const off = createNotifier({ url: '', fetchImpl });
  assert.equal(await off({ type: 'rollback' }), false);
  assert.equal(calls.length, 1);

  const failing = createNotifier({ url: 'https://x', fetchImpl: async () => ({ ok: false, status: 500 }) });
  assert.equal(await failing({ type: 'rollback' }), false);
});
