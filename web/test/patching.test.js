import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attentionOf, bestFix, canPatch, patchBusy, patchFixes, patchGroups, patchSource } from '../src/patching.js';

const scanned = (over = {}) => ({
  imageId: `sha256:${over.name || 'x'}`, tags: [`${over.name || 'x'}:1`], status: 'done', fixable: 5, priority: 1,
  patch: { available: true, plan: { ok: true, fixable: 4 }, appPlan: null, result: null },
  ...over,
});

test('what a patch fixes counts system and app findings that can be patched now', () => {
  assert.equal(patchFixes(scanned()), 4);
  assert.equal(patchFixes(scanned({ patch: { available: true, plan: { ok: true, fixable: 4 }, appPlan: { ok: true, fixable: 2 } } })), 6);
  assert.equal(patchFixes(scanned({ patch: { available: false, plan: { ok: true, fixable: 4 }, appPlan: { ok: true, fixable: 2 } } })), 2);
  assert.equal(canPatch(scanned({ patch: { available: false, plan: { ok: true } } })), false);
});

test('busy covers queued, running, app builds and switching, not a finished switch', () => {
  const r = (result) => scanned({ patch: { available: true, plan: { ok: true }, result } });
  assert.equal(patchBusy(r({ status: 'queued' })), true);
  assert.equal(patchBusy(r({ status: 'done', autoApply: true, applyDone: false })), true);
  assert.equal(patchBusy(r({ status: 'done', appPatch: { status: 'running' } })), true);
  assert.equal(patchBusy(r({ status: 'done', autoApply: true, applyDone: true })), false);
  assert.equal(patchBusy(r({ status: 'done', autoApply: true, applyError: 'x' })), false);
});

test('the switch source is the app build when there is one', () => {
  assert.equal(patchSource(scanned()), 'os');
  assert.equal(patchSource(scanned({ patch: { available: true, plan: { ok: true }, result: { appPatch: { status: 'done' } } } })), 'app');
  assert.equal(patchSource(scanned({ patch: { available: false, plan: { ok: false }, appPlan: { ok: true } } })), 'app');
});

test('attention: stale, still on old layers, failed, switch failed, built but unused', () => {
  const kinds = (i) => attentionOf(i).map((a) => a.kind);
  assert.deepEqual(kinds(scanned({ patchState: { ageDays: 41, maxAgeDays: 30, expired: true, upstreamNewer: true } })), ['stale']);
  const newer = { status: 'done', newerBuild: true, candidates: {} };
  assert.deepEqual(kinds(scanned({ patchState: { ageDays: 0, upstreamNewer: true }, update: newer })), ['stale']);
  assert.deepEqual(kinds(scanned({ patchState: { ageDays: 0, upstreamNewer: true }, update: { status: 'done', candidates: { major: '24' } } })), [],
    'only a new major version: not stale');
  assert.match(attentionOf(scanned({ patchState: { ageDays: 41, maxAgeDays: 30, expired: true, upstreamNewer: false } }))[0].text, /41 days ago \(over 30\)/);
  assert.deepEqual(kinds(scanned({ patchState: { ageDays: 3, expired: false, upstreamNewer: false } })), []);
  assert.deepEqual(kinds(scanned({ pendingRecreate: ['web'] })), ['recreate']);
  const withResult = (result, extra = {}) => scanned({ patch: { available: true, plan: { ok: true }, result }, ...extra });
  assert.deepEqual(kinds(withResult({ status: 'failed', error: 'disk full' })), ['failed']);
  assert.deepEqual(kinds(withResult({ status: 'done', autoApply: true, applyError: 'no compose dir' })), ['switch']);
  assert.deepEqual(kinds(withResult({ status: 'done', output: 'x:1-patched' })), ['ready']);
  assert.deepEqual(kinds(withResult({ status: 'done', applyDone: true }, { patchState: { ageDays: 0 } })), []);
});

test('groups: each image lands where a person would look for it', () => {
  const g = patchGroups([
    scanned({ name: 'a', priority: 1 }),
    scanned({ name: 'b', priority: 5 }),
    scanned({ name: 'clean', fixable: 0 }),
    scanned({ name: 'blocked', patch: { available: true, plan: { ok: false, reason: 'distroless' } } }),
    scanned({ name: 'busy', patch: { available: true, plan: { ok: true }, result: { status: 'running' } } }),
    scanned({ name: 'patched', patchState: { ageDays: 2, expired: false, upstreamNewer: false } }),
    scanned({ name: 'stale', patchState: { ageDays: 40, maxAgeDays: 30, expired: true, upstreamNewer: false } }),
    { imageId: 'sha256:u', tags: ['u:1'], status: 'never' },
    scanned({ name: 'orig', backup: true }),
  ]);
  const names = (list) => list.map((i) => (i.image || i).tags[0]);
  assert.deepEqual(names(g.patchable), ['b:1', 'a:1'], 'highest priority first');
  assert.deepEqual(names(g.progress), ['busy:1']);
  assert.deepEqual(names(g.patched), ['patched:1', 'stale:1']);
  assert.deepEqual(names(g.attention), ['stale:1']);
  assert.deepEqual(names(g.blocked), ['blocked:1']);
  assert.deepEqual(names(g.unscanned), ['u:1']);
  assert.deepEqual(names(g.clean), ['clean:1']);
});

test('best fix prefers a newer upstream image over patching', () => {
  assert.equal(bestFix({ status: 'never' }).key, 'unscanned');
  assert.equal(bestFix(scanned({ fixable: 0 })).key, 'none');
  assert.deepEqual(bestFix(scanned({ name: 'p' })), { key: 'patch', label: 'Patchable · 4', to: ['patch', 'sha256:p'] });
  assert.equal(bestFix(scanned({ update: { status: 'done', newerBuild: true, candidates: {} } })).key, 'update');
  assert.equal(bestFix(scanned({ update: { status: 'done', candidates: { major: '9' } } })).key, 'patch', 'a major version is not offered as the fix');
  assert.equal(bestFix(scanned({ patch: { available: false, plan: { ok: true } } })).key, 'wait');
  assert.equal(bestFix(scanned({ patchState: { ageDays: 40, expired: true } })).key, 'stale');
  assert.equal(bestFix(scanned({ patchState: { ageDays: 1, upstreamNewer: true }, update: { status: 'done', candidates: { major: '2' } } })).key, 'patched');
  assert.equal(bestFix(scanned({ patchState: { ageDays: 3 } })).label, 'Patched · 3 d');
});
