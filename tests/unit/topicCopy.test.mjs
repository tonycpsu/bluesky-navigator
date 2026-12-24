import test from 'node:test';
import assert from 'node:assert/strict';
import { createTopicWatch } from '../../src/topics/topicRecords.js';
import { topicDigestToast, matchToasts, newTopicsToast } from '../../src/topics/topicCopy.js';

const MIN = 60 * 1000;
const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

const post = (n, over = {}) => ({
  uri: `at://p/${n}`,
  text: `post ${n}`,
  likeCount: n,
  indexedAt: iso(NOW - n * MIN),
  seenAt: null,
  reportedAt: null,
  unfiltered: false,
  ...over,
});
const watch = (name, posts) => ({
  ...createTopicWatch({ topicId: `id-${name}`, name }, iso(NOW - 60 * MIN)),
  posts,
});
const trends = (n) =>
  Array.from({ length: n }, (_, i) => ({
    topicId: `${i + 1}`,
    name: `T${i + 1}`,
    description: `about ${i + 1}`,
    rank: i + 1,
  }));

test('one topic', () => {
  const record = watch(
    'Kerch Bridge attack',
    [1, 2, 3, 4, 5, 6].map((n) => post(n))
  );
  assert.deepEqual(topicDigestToast([record], NOW), {
    type: 'watch',
    kind: 'topic',
    openTopicId: 'id-Kerch Bridge attack',
    url: '/notifications#watched',
    author: 'Kerch Bridge attack: 6 new posts',
    handle: null,
    avatar: '',
    action: "in a topic you're watching",
    preview: 'post 6',
    time: '1m',
    indexedAt: '',
  });
});

test('several topics list three, then a count', () => {
  const records = ['A', 'B', 'C', 'D', 'E'].map((name) => watch(name, [post(1)]));
  const toast = topicDigestToast(records, NOW);
  assert.equal(toast.author, 'A: 1 new post');
  assert.equal(toast.action, 'B: 1 new post · C: 1 new post · and 2 more topics');
  assert.equal(toast.openTopicId, 'id-A');
  assert.match(topicDigestToast(records.slice(0, 4), NOW).action, /and 1 more topic$/);
});

test('the preview skips reported, unfiltered and textless posts', () => {
  const record = watch('A', [
    post(1),
    post(5),
    post(7, { text: '' }),
    post(8, { reportedAt: iso(NOW) }),
    post(9, { unfiltered: true }),
  ]);
  const toast = topicDigestToast([record], NOW);
  assert.equal(toast.author, 'A: 3 new posts');
  assert.equal(toast.preview, 'post 5');
  const all = topicDigestToast([record], NOW, { includeUnfiltered: true });
  assert.equal(all.author, 'A: 4 new posts');
  assert.equal(all.preview, 'post 9');
  assert.equal(topicDigestToast([watch('B', [post(1, { text: '' })])], NOW).preview, '');
});

test('found posts count, but a listed one with text is previewed if there is any', () => {
  const found = [post(8, { via: 'quote' }), post(9, { via: 'reply' })];
  const toast = topicDigestToast([watch('A', [...found, post(1), post(2)])], NOW);
  assert.equal(toast.author, 'A: 4 new posts');
  assert.equal(toast.preview, 'post 2');
  const textless = topicDigestToast([watch('A', [...found, post(10, { text: ' ' })])], NOW);
  assert.equal(textless.author, 'A: 3 new posts');
  assert.equal(textless.preview, 'post 9');
  assert.equal(topicDigestToast([watch('A', found)], NOW).preview, 'post 9');
});

test('topics with nothing to report are left out', () => {
  const empty = watch('A', []);
  assert.equal(topicDigestToast([empty, watch('B', [post(1)])], NOW).openTopicId, 'id-B');
  assert.equal(topicDigestToast([empty], NOW), null);
});

test('up to three matches get a toast each', () => {
  const toasts = matchToasts(trends(3), NOW);
  assert.equal(toasts.length, 3);
  assert.deepEqual(toasts[0], {
    type: 'watch',
    kind: 'topic',
    openTopicId: null,
    url: '/notifications#watched',
    author: 'T1',
    handle: null,
    avatar: '',
    action: 'New trending topic matching your filters',
    preview: 'about 1',
    time: 'now',
    indexedAt: '',
  });
  assert.deepEqual(matchToasts([], NOW), []);
});

test('four matches become one toast', () => {
  const toasts = matchToasts(trends(4), NOW);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].author, '4 new trending topics match your filters');
  assert.equal(toasts[0].action, 'T1 · T2 · T3 · T4');
});

test('the hourly toast names the five highest ranked, then a count', () => {
  const toast = newTopicsToast(trends(8).reverse(), NOW);
  assert.equal(toast.author, '8 new trending topics');
  assert.equal(toast.action, 'T1 · T2 · T3 · T4 · T5 · and 3 more');
  assert.equal(toast.openTopicId, null);
  assert.equal(newTopicsToast(trends(1), NOW).author, '1 new trending topic');
  assert.equal(newTopicsToast([], NOW), null);
});
