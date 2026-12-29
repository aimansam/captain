import test from 'node:test';
import assert from 'node:assert/strict';
import { inlineParts, noteBlocks } from '../src/releaseNotes.js';
import { notesTitle } from '../src/selfUpdate.js';

test('noteBlocks reads lists, wrapped lines, headings and paragraphs', () => {
  assert.deepEqual(noteBlocks('Intro\nmore\n\n## Fixes\n- one\n  goes on\n* two\n\nEnd'), [
    { type: 'text', text: 'Intro more' }, { type: 'head', text: 'Fixes' },
    { type: 'list', items: ['one goes on', 'two'] }, { type: 'text', text: 'End' },
  ]);
  assert.deepEqual(noteBlocks(null), []);
});

test('inlineParts reads bold, code and web links, and leaves the rest as text', () => {
  assert.deepEqual(inlineParts('a **`X` is gone** in [docs](https://x.y/z).'), [
    { type: 'text', text: 'a ' },
    { type: 'bold', text: '`X` is gone', parts: [{ type: 'code', text: 'X' }, { type: 'text', text: ' is gone' }] },
    { type: 'text', text: ' in ' }, { type: 'link', text: 'docs', href: 'https://x.y/z' }, { type: 'text', text: '.' },
  ]);
  const bad = '[x](javascript:alert(1)) <img src=x onerror=alert(1)> 2 * 3 ** 4';
  assert.deepEqual(inlineParts(bad), [{ type: 'text', text: bad }]);
});

test('notesTitle says when an update skips versions', () => {
  assert.equal(notesTitle({ current: '0.1.0', notes: [{}] }), 'What the update changes:');
  assert.match(notesTitle({ current: '0.1.0', notes: [{}, {}] }), /over 2 versions since 0\.1\.0/);
});
