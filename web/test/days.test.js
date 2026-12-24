import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayLabel, groupByDay } from '../src/days.js';

const now = new Date(2026, 11, 24, 15, 0).getTime();
const at = (d, h = 12) => new Date(2026, 11, d, h).getTime();

test('day labels', () => {
  assert.equal(dayLabel(at(24, 1), now), 'Today');
  assert.equal(dayLabel(at(23, 23), now), 'Yesterday');
  assert.ok(!['Today', 'Yesterday'].includes(dayLabel(at(20), now)));
});

test('groups newest day first, newest item first, undated last', () => {
  const items = [{ id: 'a', t: at(23, 9) }, { id: 'b', t: at(24, 8) }, { id: 'c', t: at(24, 14) }, { id: 'd', t: null }];
  const g = groupByDay(items, (x) => x.t, now);
  assert.deepEqual(g.map((x) => [x.label, x.items.map((i) => i.id)]), [['Today', ['c', 'b']], ['Yesterday', ['a']], ['Earlier', ['d']]]);
});
