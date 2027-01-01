import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addAnnounced,
  currentAnnounced,
  markMatches,
  withoutEntries,
} from '../../src/topics/announcedTopics.js';

const HOUR = 60 * 60 * 1000;
const T0 = Date.parse('2026-12-20T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const trend = (topicId, extra = {}) => ({
  topicId,
  name: `Topic ${topicId}`,
  description: 'About it',
  link: `/topic/${topicId}`,
  rank: 1,
  ...extra,
});
const entry = (topicId, atMs = T0) => ({
  topicId,
  name: `Topic ${topicId}`,
  link: `/topic/${topicId}`,
  description: 'About it',
  at: iso(atMs),
});

test('added topics keep only what the bar shows, after those already there', () => {
  const first = addAnnounced(null, [trend('a')], T0);
  assert.deepEqual(currentAnnounced(first, T0), [entry('a')]);
  const both = addAnnounced(first, [trend('b'), trend('c')], T0 + HOUR);
  assert.deepEqual(currentAnnounced(both, T0 + HOUR), [
    entry('a'),
    entry('b', T0 + HOUR),
    entry('c', T0 + HOUR),
  ]);
});

test('a topic announced again is listed once, as of then', () => {
  const stored = addAnnounced(addAnnounced(null, [trend('a')], T0), [trend('a')], T0 + HOUR);
  assert.deepEqual(currentAnnounced(stored, T0 + HOUR), [entry('a', T0 + HOUR)]);
});

test('topics are dropped after 24 hours, from storage with the next addition', () => {
  const stored = addAnnounced(null, [trend('a')], T0);
  assert.equal(currentAnnounced(stored, T0 + 24 * HOUR - 1).length, 1);
  assert.deepEqual(currentAnnounced(stored, T0 + 24 * HOUR), []);
  const later = addAnnounced(stored, [trend('b')], T0 + 24 * HOUR);
  assert.equal(JSON.stringify(later).includes('Topic a'), false);
});

test('excluded topics are left out', () => {
  const stored = addAnnounced(null, [trend('a'), trend('b')], T0);
  assert.deepEqual(currentAnnounced(stored, T0, new Set(['a'])), [entry('b')]);
});

test('stored values of another shape are left out', () => {
  const { version } = addAnnounced(null, [], T0);
  const good = entry('a');
  const bad = [null, 'a', { ...good, topicId: 1 }, { ...good, name: undefined }];
  bad.push({ ...good, link: 5 }, { ...good, at: 'soon' });
  assert.deepEqual(currentAnnounced({ version, topics: [...bad, good] }, T0), [good]);
  for (const stored of [null, undefined, 'x', [], { version, topics: {} }]) {
    assert.deepEqual(currentAnnounced(stored, T0), []);
  }
  assert.deepEqual(currentAnnounced({ version: version + 1, topics: [good] }, T0), []);
});

test('descriptions and categories are cut to 200 characters, and left out if there are none', () => {
  const long = trend('a', { description: '🌍'.repeat(300), category: 'x'.repeat(300) });
  const [first] = addAnnounced(null, [long], T0).topics;
  assert.deepEqual([first.description, first.category], ['🌍'.repeat(200), 'x'.repeat(200)]);
  const [bare] = addAnnounced(null, [trend('b', { description: '', category: null })], T0).topics;
  assert.deepEqual(Object.keys(bare).sort(), ['at', 'link', 'name', 'topicId']);
});

test('withoutEntries keeps a topic announced again since', () => {
  const before = [entry('a'), entry('b')];
  const now = [entry('b'), entry('c'), entry('a', T0 + HOUR)];
  assert.deepEqual(withoutEntries(now, before), [entry('c'), entry('a', T0 + HOUR)]);
  assert.deepEqual(withoutEntries(now, []), now);
});

test('a match is marked, and stays one however often it is announced', () => {
  const others = addAnnounced(null, [trend('a'), trend('b')], T0);
  assert.equal(JSON.stringify(others).includes('isMatch'), false);
  const match = { ...entry('a', T0 + HOUR), isMatch: true };
  const both = addAnnounced(others, [trend('a', { isMatch: true })], T0 + HOUR);
  assert.deepEqual(both.topics, [entry('b'), match]);
  const again = addAnnounced(both, [trend('a')], T0 + 2 * HOUR);
  assert.deepEqual(again.topics[1], { ...match, at: iso(T0 + 2 * HOUR) });
});

test('markMatches marks those that match only now, as the same entries', () => {
  const topics = [entry('a'), entry('b')];
  const marked = markMatches(topics, new Set(['b', 'gone']));
  assert.deepEqual(marked, [entry('a'), { ...entry('b'), isMatch: true }]);
  assert.deepEqual(withoutEntries(marked, topics), []);
  assert.equal(markMatches(marked, new Set(['b'])), null);
});
