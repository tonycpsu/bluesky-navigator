import test from 'node:test';
import assert from 'node:assert/strict';
import { addDismissed, currentDismissed, noteDismissed } from '../../src/topics/dismissedTopics.js';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-12-20T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const ids = (stored, nowMs) => currentDismissed(stored, nowMs).map((t) => t.topicId);

test('a topic is dismissed until it has been off the list for 7 days', () => {
  const stored = addDismissed(addDismissed(null, 'a', T0), 'b', T0);
  assert.deepEqual(ids(stored, T0 + 7 * DAY - 1), ['a', 'b']);
  assert.deepEqual(ids(stored, T0 + 7 * DAY), []);
  const later = noteDismissed(stored, new Set(['a', 'x']), T0 + 6 * DAY);
  assert.deepEqual(later.topics, [
    { topicId: 'a', at: iso(T0 + 6 * DAY) },
    { topicId: 'b', at: iso(T0) },
  ]);
  assert.deepEqual(ids(later, T0 + 8 * DAY), ['a']);
});

test('one dismissed again is there once', () => {
  const stored = addDismissed(addDismissed(null, 'a', T0), 'a', T0 + DAY);
  assert.deepEqual(stored.topics, [{ topicId: 'a', at: iso(T0 + DAY) }]);
});

test('nothing is stored if none of them trends; one off the list too long goes, trending or not', () => {
  const stored = addDismissed(null, 'a', T0);
  assert.equal(noteDismissed(stored, new Set(['x']), T0 + DAY), null);
  assert.equal(noteDismissed(null, new Set(['x']), T0), null);
  for (const trending of [[], ['a']]) {
    assert.deepEqual(noteDismissed(stored, new Set(trending), T0 + 8 * DAY).topics, []);
  }
});

test('stored values of another shape are left out', () => {
  const good = { topicId: 'a', at: iso(T0) };
  const bad = [null, 'a', {}, { topicId: 1, at: iso(T0) }, { topicId: 'b', at: 'soon' }];
  const mixed = { version: 1, topics: [...bad, good] };
  assert.deepEqual(currentDismissed(mixed, T0), [good]);
  assert.deepEqual(noteDismissed(mixed, new Set(), T0).topics, [good]);
  for (const stored of [
    undefined,
    'x',
    5,
    [],
    { version: 1, topics: {} },
    { version: 2, topics: [good] },
  ]) {
    assert.deepEqual(currentDismissed(stored, T0), []);
    assert.equal(noteDismissed(stored, new Set(['a']), T0), null);
    assert.deepEqual(ids(addDismissed(stored, 'c', T0), T0), ['c']);
  }
});
