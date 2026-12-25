/* global structuredClone */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addListed,
  mergeCollected,
  noteListed,
  pruneCollection,
} from '../../src/topics/topicCollection.js';

const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const uriOf = (id) => `at://did:plc:bob/app.bsky.feed.post/${id}`;
const post = (id, at = NOW, extra = {}) => ({
  uri: uriOf(id),
  quote: null,
  links: [],
  at,
  ...extra,
});
/** `count` posts, the first the newest, a second apart. */
const manyPosts = (prefix, count, newestAt = NOW) =>
  Array.from({ length: count }, (_, i) => post(`${prefix}${i}`, newestAt - i * 1000));
const idsOf = (topic) => topic.posts.map((p) => p.uri.split('/').pop());

const trend = (topicId, rank = 1, extra = {}) => ({
  topicId,
  name: `Topic ${topicId}`,
  description: `About ${topicId}`,
  category: 'news',
  status: 'hot',
  link: '/x',
  postCount: 9,
  rank,
  ...extra,
});

function topic(topicId, overrides = {}) {
  return {
    topicId,
    name: `Topic ${topicId}`,
    description: '',
    category: '',
    rank: 1,
    listedAt: NOW,
    updatedAt: NOW,
    readAt: NOW,
    posts: [],
    ...overrides,
  };
}

test('addListed starts a topic from a trend', () => {
  assert.deepEqual(addListed(undefined, trend('a', 4), [post('1')], NOW), {
    topicId: 'a',
    name: 'Topic a',
    description: 'About a',
    category: 'news',
    rank: 4,
    listedAt: null,
    updatedAt: NOW,
    readAt: NOW,
    posts: [post('1')],
  });
});

test('addListed starts a topic from a watched topic that is not trending', () => {
  const added = addListed(undefined, { topicId: 'w', name: 'W', category: 'sports' }, [], NOW);
  assert.deepEqual(
    [added.topicId, added.name, added.description, added.category, added.rank, added.listedAt],
    ['w', 'W', '', 'sports', null, null]
  );
});

test('addListed cannot start a topic from a name alone', () => {
  assert.throws(() => addListed(undefined, 'Only a name', [], NOW), TypeError);
});

test('addListed takes a name for a topic already collected and keeps the rest', () => {
  const before = topic('a', { rank: 7, description: 'About', category: 'news' });
  const after = addListed(before, 'New name', [], NOW + HOUR);
  assert.deepEqual(after, { ...before, name: 'New name', readAt: NOW + HOUR });
});

test('merging keeps each post once, newest first, and leaves its input alone', () => {
  const before = topic('a', { posts: [post('2', NOW - 2000), post('1', NOW - 3000)] });
  const copy = structuredClone(before);
  const after = addListed(
    before,
    trend('a'),
    [post('3', NOW - 1000), post('2', NOW - 2000), post('3', NOW - 1000)],
    NOW
  );
  assert.deepEqual(idsOf(after), ['3', '2', '1']);
  assert.deepEqual(before, copy);
});

test('a kept post has only the fields the collection needs', () => {
  const added = addListed(
    undefined,
    trend('a'),
    [post('1', NOW, { quote: uriOf('q'), links: ['x.test/a'], authorDid: 'did:plc:bob' })],
    NOW
  );
  assert.deepEqual(added.posts, [post('1', NOW, { quote: uriOf('q'), links: ['x.test/a'] })]);
});

test('the 501st post drops the oldest', () => {
  const full = topic('a', { posts: manyPosts('p', 500) });
  const after = addListed(full, trend('a'), [post('new', NOW + 1000)], NOW + 1000);
  assert.equal(after.posts.length, 500);
  assert.equal(idsOf(after)[0], 'new');
  assert.equal(idsOf(after).includes('p499'), false);
  assert.equal(idsOf(after).includes('p498'), true);
});

test('only a read that adds a post counts as an update', () => {
  const full = topic('a', { posts: manyPosts('p', 500) });
  const later = NOW + HOUR;
  const again = addListed(full, trend('a'), [post('p0')], later);
  assert.deepEqual([again.updatedAt, again.readAt], [NOW, later]);
  const tooOld = addListed(full, trend('a'), [post('old', NOW - DAY)], later);
  assert.deepEqual([tooOld.updatedAt, tooOld.readAt], [NOW, later]);
  const added = addListed(full, trend('a'), [post('new', later)], later);
  assert.deepEqual([added.updatedAt, added.readAt], [later, later]);
});

test('noteListed returns the listed topics, with new ones to be read', () => {
  const posts = [post('1')];
  const a = topic('a', { rank: 1, listedAt: NOW - HOUR, posts });
  const gone = topic('gone', { listedAt: NOW - HOUR });
  const listed = noteListed([a, gone], [trend('b', 1), trend('a', 2, { name: 'Renamed' })], NOW);
  assert.deepEqual(listed, [
    {
      topicId: 'b',
      name: 'Topic b',
      description: 'About b',
      category: 'news',
      rank: 1,
      listedAt: NOW,
      updatedAt: null,
      readAt: null,
      posts: [],
    },
    { ...a, name: 'Renamed', description: 'About a', category: 'news', rank: 2, listedAt: NOW },
  ]);
  assert.equal(a.rank, 1);
});

test('mergeCollected takes the later times, the later list and the posts of both', () => {
  const stored = topic('a', {
    name: 'New',
    rank: 2,
    listedAt: NOW,
    updatedAt: NOW - HOUR,
    readAt: null,
    posts: [post('1', NOW - 2000), post('2', NOW - 1000)],
  });
  const incoming = topic('a', {
    name: 'Old',
    rank: 9,
    listedAt: NOW - HOUR,
    updatedAt: NOW,
    readAt: NOW - HOUR,
    posts: [post('2', NOW - 1000), post('3')],
  });
  const expected = {
    ...stored,
    updatedAt: NOW,
    readAt: NOW - HOUR,
    posts: [post('3'), post('2', NOW - 1000), post('1', NOW - 2000)],
  };
  assert.deepEqual(mergeCollected(stored, incoming), expected);
  assert.deepEqual(mergeCollected(incoming, stored), expected);
  assert.deepEqual(mergeCollected(undefined, incoming), incoming);
});

test('mergeCollected keeps the 500 newest posts', () => {
  const merged = mergeCollected(
    topic('a', { posts: manyPosts('old', 400, NOW - DAY) }),
    topic('a', { posts: manyPosts('new', 400) })
  );
  assert.equal(merged.posts.length, 500);
  assert.equal(idsOf(merged).filter((id) => id.startsWith('new')).length, 400);
});

test('a topic goes 7 days after the later of being listed and updated', () => {
  const limit = NOW - 7 * DAY;
  const { topics, removedIds } = pruneCollection(
    [
      topic('listed', { listedAt: limit, updatedAt: null }),
      topic('updated', { listedAt: null, updatedAt: limit }),
      topic('stale', { listedAt: limit - 1, updatedAt: limit - DAY }),
      topic('stale2', { listedAt: null, updatedAt: limit - 1 }),
    ],
    NOW
  );
  assert.deepEqual(
    topics.map((t) => t.topicId),
    ['listed', 'updated']
  );
  assert.deepEqual(removedIds, ['stale', 'stale2']);
});

test('a collection within the limits comes back as it was', () => {
  const all = Array.from({ length: 40 }, (_, i) =>
    topic(`t${i}`, { posts: manyPosts(`t${i}-`, 500) })
  );
  const { topics, removedIds } = pruneCollection(all, NOW);
  assert.deepEqual(removedIds, []);
  topics.forEach((t, i) => assert.equal(t, all[i]));
});

test('over 20,000, unlisted topics go whole, longest unlisted first, and only as many as needed', () => {
  const listed = Array.from({ length: 38 }, (_, i) =>
    topic(`t${i}`, { posts: manyPosts(`t${i}-`, 500, NOW - DAY) })
  );
  const unlisted = (id, hours) =>
    topic(id, { listedAt: NOW - hours * HOUR, posts: manyPosts(id, 500) });
  const { topics, removedIds } = pruneCollection(
    [unlisted('h1', 1), unlisted('h9', 9), ...listed, unlisted('h5', 5), unlisted('h2', 2)],
    NOW
  );
  assert.deepEqual(removedIds.sort(), ['h5', 'h9']);
  assert.equal(
    topics.reduce((sum, t) => sum + t.posts.length, 0),
    20000
  );
});

test('25 listed and 20 watched topics, all full, stay within 20,000 by dropping whole topics', () => {
  const listed = Array.from({ length: 25 }, (_, i) =>
    topic(`t${i}`, { posts: manyPosts(`t${i}-`, 500) })
  );
  const watched = Array.from({ length: 20 }, (_, i) =>
    topic(`w${i}`, { listedAt: i ? NOW - i * HOUR : null, posts: manyPosts(`w${i}-`, 500) })
  );
  const { topics } = pruneCollection([...watched, ...listed], NOW);
  assert.equal(
    topics.reduce((sum, t) => sum + t.posts.length, 0),
    20000
  );
  listed.forEach((t) => assert.ok(topics.includes(t)));
});

test('topics to keep go neither for their age nor for the limit of posts', () => {
  const old = (id) => topic(id, { listedAt: NOW - 9 * DAY, updatedAt: NOW - 8 * DAY });
  const aged = pruneCollection([old('muted'), old('other')], NOW, { keepIds: new Set(['muted']) });
  assert.deepEqual(aged.removedIds, ['other']);
  assert.deepEqual(
    aged.topics.map((t) => t.topicId),
    ['muted']
  );

  const full = Array.from({ length: 39 }, (_, i) =>
    topic(`t${i}`, { posts: manyPosts(`t${i}-`, 500) })
  );
  const unlisted = (id, hours) =>
    topic(id, { listedAt: NOW - hours * HOUR, posts: manyPosts(id, 500) });
  // Its posts still count, so another topic goes in its place
  const { removedIds } = pruneCollection(
    [...full, unlisted('muted', 9), unlisted('h5', 5), unlisted('h1', 1)],
    NOW,
    { keepIds: new Set(['muted']) }
  );
  assert.deepEqual(removedIds, ['h5', 'h1']);
});
