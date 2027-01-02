import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasTopicPosts,
  hasTopicsBar,
  nextTopicId,
  postPlaces,
  tickerPosts,
  tickerSeconds,
  tickerTopics,
} from '../../src/bar/tickerTopics.js';
import { TRENDING_DID } from '../../src/topics/topicTrends.js';

const trend = (topicId, rank, fields = {}) => ({
  topicId,
  name: `Topic ${topicId}`,
  description: `About ${topicId}`,
  category: 'other',
  link: `/profile/${TRENDING_DID}/feed/${topicId}`,
  rank,
  ...fields,
});
const list = (trends, { muted = [], fresh = [], watched = [] } = {}) =>
  tickerTopics(trends, {
    isHidden: (id) => muted.includes(id),
    isNew: (id) => fresh.includes(id),
    isWatched: (id) => watched.includes(id),
    earlierName: ({ topicId }) => (topicId === 'renamed' ? 'Before' : ''),
  });
const ids = (topics) => topics.map(({ topicId }) => topicId);

test('the new topics come first, each part by rank, without the muted ones', () => {
  const trends = [trend('c', 3), trend('a', 1), trend('e', 5), trend('d', 4), trend('b', 2)];
  const topics = list(trends, { muted: ['b'], fresh: ['e', 'd', 'b'] });
  assert.deepEqual(ids(topics), ['d', 'e', 'a', 'c']);
  assert.deepEqual(
    topics.map(({ isNew }) => isNew),
    [true, true, false, false]
  );
  assert.deepEqual(ids(trends), ['c', 'a', 'e', 'd', 'b']);
  assert.deepEqual(list([]), []);
  assert.deepEqual(list([trend('a', 1)], { muted: ['a'] }), []);
});

test('a watched topic stays in, and each has its trend for the buttons', () => {
  const trends = [trend('a', 1), trend('b', 2)];
  const topics = list(trends, { watched: ['b'] });
  assert.deepEqual(
    topics.map(({ isWatched }) => isWatched),
    [false, true]
  );
  assert.equal(topics[1].trend, trends[1]);
});

test('the text is the description, else the category, else nothing', () => {
  const texts = list([
    trend('a', 1),
    trend('b', 2, { description: '  ' }),
    trend('c', 3, { description: undefined, category: '' }),
    trend('d', 4, { name: '' }),
  ]).map(({ name, text }) => [name, text]);
  assert.deepEqual(texts, [
    ['Topic a', 'About a'],
    ['Topic b', 'other'],
    ['Topic c', ''],
    ['d', 'About d'],
  ]);
});

test('a link that leads elsewhere is replaced by the page of the topic', () => {
  const links = ['https://evil.test/', '//evil.test', 'javascript:alert(1)', ''];
  const topics = list([
    trend('a', 1, { link: '/profile/x/feed/y' }),
    ...links.map((link, i) => trend(`t${i}`, i + 2, { link })),
    trend('a b\\', 9, { link: '' }),
  ]);
  assert.deepEqual(
    topics.map(({ href }) => href),
    ['/profile/x/feed/y', ...links.map((_, i) => `/profile/${TRENDING_DID}/feed/t${i}`), '#']
  );
});

test('the next topic is the one after, around the end', () => {
  assert.equal(nextTopicId(['a', 'b', 'c'], 'a'), 'b');
  assert.equal(nextTopicId(['a', 'b', 'c'], 'c'), 'a');
  assert.equal(nextTopicId(['a'], 'a'), 'a');
  assert.equal(nextTopicId(['a', 'b'], null), 'a');
  assert.equal(nextTopicId([], null), null);
  assert.equal(nextTopicId([], 'a', ['a', 'b']), null);
});

test('after a topic that is gone comes the first one left of those that followed it', () => {
  const before = ['a', 'b', 'c', 'd'];
  assert.equal(nextTopicId(['a', 'c', 'd'], 'b', before), 'c');
  assert.equal(nextTopicId(['new', 'a', 'd'], 'b', before), 'd');
  assert.equal(nextTopicId(['new', 'a', 'b'], 'd', before), 'a');
  assert.equal(nextTopicId(['a', 'b'], 'x', before), 'a');
  assert.equal(nextTopicId(['x', 'y'], 'b', before), 'x');
  assert.equal(nextTopicId(['a', 'b'], 'x'), 'a');
});

test('the seconds per topic are kept within their limits', () => {
  const given = ['5', 7, '', 'x', undefined, '0', '1', '-3', '61', '2.5'];
  assert.deepEqual(given.map(tickerSeconds), [5, 7, 5, 5, 5, 5, 2, 2, 60, 2.5]);
});

test('there is a topics bar only with the trending topics on', () => {
  const config = (values) => ({ get: (key) => values[key] });
  assert.equal(hasTopicsBar(config({ topicsBar: true, trendingTopics: true })), true);
  assert.equal(hasTopicsBar(config({ topicsBar: true, trendingTopics: false })), false);
  assert.equal(hasTopicsBar(config({ trendingTopics: true })), false);
});

test('the posts per topic are a whole number from 1 to 5, and 3 without one', () => {
  const given = [0, '3', 2.9, 9, -1, '', undefined, 'x'];
  assert.deepEqual(given.map(tickerPosts), [3, 3, 2, 5, 1, 3, 3, 3]);
});

test('posts are shown only with the topics bar on, and where the settings have them', () => {
  const shown = (values) => hasTopicPosts({ get: (key) => values[key] });
  const on = { topicsBar: true, trendingTopics: true };
  for (const [place, hasPostLine, hasPreview] of [
    ['None', false, false],
    ['Below the topic', true, false],
    ['Right of the feed', false, true],
    ['Both', true, true],
    [undefined, false, false],
  ]) {
    assert.deepEqual(postPlaces(place), { hasPostLine, hasPreview });
    assert.equal(shown({ ...on, topicsBarPostsPlace: place }), hasPostLine || hasPreview);
    assert.equal(shown({ topicsBar: true, topicsBarPostsPlace: place }), false);
  }
});
