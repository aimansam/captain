import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countChanges, diffLines, hunks, sideBySide } from '../src/lineDiff.js';

const kinds = (lines) => lines.map((l) => `${l.t === 'add' ? '+' : l.t === 'rem' ? '-' : ' '}${l.s}`);

test('a changed line shows as removed then added, with line numbers', () => {
  const d = diffLines('a\nb\nc', 'a\nB\nc');
  assert.deepEqual(kinds(d), [' a', '-b', '+B', ' c']);
  assert.deepEqual(d[1], { t: 'rem', s: 'b', a: 2 });
  assert.deepEqual(d[2], { t: 'add', s: 'B', b: 2 });
  assert.deepEqual(d[3], { t: 'ctx', s: 'c', a: 3, b: 3 });
});

test('insertions and deletions in the middle keep the common lines', () => {
  assert.deepEqual(kinds(diffLines('a\nb\nc\nd', 'a\nc\nx\nd')), [' a', '-b', ' c', '+x', ' d']);
  assert.deepEqual(countChanges(diffLines('', 'a\nb')), { added: 2, removed: 1 });
  assert.deepEqual(diffLines('same\n', 'same\n').every((l) => l.t === 'ctx'), true);
  assert.deepEqual(kinds(diffLines('a\r\nb', 'a\nb')), [' a', ' b'], 'line endings are not a change');
});

test('hunks keep context around changes and collapse the rest', () => {
  const before = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n');
  const after = before.replace('l10', 'L10');
  const h = hunks(diffLines(before, after), 2);
  assert.deepEqual(h[0], { t: 'gap', skipped: 8 });
  assert.deepEqual(kinds(h.slice(1, 7)), [' l8', ' l9', '-l10', '+L10', ' l11', ' l12']);
  assert.deepEqual(h.at(-1), { t: 'gap', skipped: 7 });
  assert.deepEqual(hunks(diffLines('a', 'a')), [], 'no changes, no hunks');
});

test('side by side: a changed line sits next to its replacement, extra lines get a blank side', () => {
  const rows = sideBySide(diffLines('a\nb\nc\nd', 'a\nB\nB2\nc\nd'));
  const show = (r) => (r.gap ? `gap ${r.gap}` : `${r.left ? `${r.left.n}${r.left.t[0]}` : '-'}|${r.right ? `${r.right.n}${r.right.t[0]}` : '-'}`);
  assert.deepEqual(rows.map(show), ['1c|1c', '2r|2a', '-|3a', '3c|4c', '4c|5c']);
});

test('side by side keeps the gaps of collapsed hunks', () => {
  const before = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n');
  const after = before.replace('l10', 'X');
  const rows = sideBySide(hunks(diffLines(before, after)));
  assert.equal(rows[0].gap, 7);
  assert.equal(rows.filter((r) => r.left?.t === 'rem' && r.right?.t === 'add').length, 1);
  assert.equal(rows.at(-1).gap, 6);
});
