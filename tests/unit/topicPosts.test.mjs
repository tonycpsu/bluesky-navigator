import test from 'node:test';
import assert from 'node:assert/strict';
import { TopicPosts } from '../../src/topics/TopicPosts.js';

const MINUTE = 60_000;
const TREND = { name: 'Harbor bridge', description: 'The harbor bridge is closed', startedAt: '' };
const TRENDS = ['a', 'b', 'c'].map((topicId) => ({ ...TREND, topicId }));

const view = (topicId, n) => ({
  uri: `at://did:plc:${topicId}${n}/app.bsky.feed.post/p${n}`,
  author: { did: `did:plc:${topicId}${n}`, handle: `${topicId}${n}.test`, displayName: ' ' },
  record: {
    text: `The harbor bridge is closed, and number ${n} is ${'abcdefgh'[n].repeat(9)} about it all day`,
  },
  indexedAt: '2027-01-01T00:00:00Z',
  likeCount: 5 + n,
});
const settle = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};

function setup(over = {}, trends = TRENDS) {
  const calls = [];
  const state = { now: Date.parse('2027-01-01T01:00:00Z'), isHidden: false, isLimited: false };
  let onVisible;
  let reads = 0;
  const timedOut = new Set();
  const source = {
    ready: async () => true,
    isRateLimited: () => state.isLimited,
    getViews: async (topicId) => {
      calls.push(topicId);
      return Array.from({ length: 6 }, (_, n) => view(topicId, n));
    },
    getAccounts: async (dids) => {
      calls.push(dids.length);
      return new Map();
    },
    canShow: () => true,
    ...over,
  };
  const posts = new TopicPosts({
    source,
    getTrends: () => trends,
    earlierName: () => '',
    isTimedOut: (handle) => timedOut.has(handle),
    onRead: () => reads++,
    timers: { now: () => state.now },
    visibility: { isHidden: () => state.isHidden, onChange: (cb) => (onVisible = cb) },
  });
  return { posts, calls, state, timedOut, reads: () => reads, show: () => onVisible() };
}

test('only the topics wanted are read, one after the other, and then kept for 10 minutes', async () => {
  const { posts, calls, state, reads } = setup();
  posts.want(['a', 'b']);
  assert.deepEqual(posts.get('a'), []);
  await settle();
  assert.deepEqual(calls, ['a', 6, 'b', 6]);
  assert.equal(reads(), 2);
  const [first] = posts.get('a');
  assert.match(first.href, /^\/profile\/did:plc:a\d\/post\/p\d$/);
  assert.match(first.author, /^a\d\.test$/);
  state.now += 9 * MINUTE;
  posts.want(['a', 'b']);
  await settle();
  assert.equal(calls.length, 4);
  state.now += MINUTE;
  posts.want(['b']);
  await settle();
  assert.deepEqual(calls.slice(4), ['b', 6]);
});

test('nothing is read while the page is hidden or after a 429', async () => {
  const { posts, calls, state, show } = setup();
  state.isHidden = true;
  posts.want(['a']);
  await settle();
  assert.deepEqual(calls, []);
  state.isHidden = false;
  show();
  await settle();
  assert.deepEqual(calls, ['a', 6]);
  state.isLimited = true;
  posts.want(['b']);
  await settle();
  assert.equal(calls.length, 2);
});

test('a topic no longer wanted is given up after the request under way', async () => {
  let finish;
  const { posts, calls } = setup({
    getViews: (topicId) => {
      calls.push(topicId);
      return new Promise((resolve) => (finish = () => resolve([view(topicId, 1)])));
    },
  });
  posts.want(['a']);
  await settle();
  posts.want(['b']);
  finish();
  await settle();
  assert.deepEqual(calls, ['a', 'b']);
});

test('a failed read has no posts and is made again after a minute', async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    let count = 0;
    const { posts, state } = setup({
      getViews: async () => {
        count++;
        throw new Error('down');
      },
    });
    posts.want(['a']);
    await settle();
    posts.want(['a']);
    await settle();
    assert.equal(count, 1);
    assert.deepEqual(posts.get('a'), []);
    state.now += MINUTE;
    posts.want(['a']);
    await settle();
    assert.equal(count, 2);
  } finally {
    console.warn = warn;
  }
});

test('at most 4 requests ask for accounts; without them there are posts all the same', async () => {
  const sizes = [];
  const { posts } = setup({
    getViews: async (topicId) =>
      Array.from({ length: 130 }, (_, n) => ({
        ...view(topicId, n % 8),
        uri: `at://did:plc:x${n}/app.bsky.feed.post/p${n}`,
        author: { did: `did:plc:x${n}`, handle: `x${n}.test` },
      })),
    getAccounts: async (dids) => {
      sizes.push(dids.length);
      throw new Error('down');
    },
  });
  posts.want(['a']);
  await settle();
  assert.deepEqual(sizes, [25, 25, 25, 25]);
  assert.ok(posts.get('a').length > 0);
});

test('authors in a timeout and posts that must not be shown are left out, also later', async () => {
  const { posts, timedOut } = setup({ canShow: ({ author }) => author.handle !== 'a1.test' });
  timedOut.add('a2.test');
  posts.want(['a']);
  await settle();
  const handles = () => posts.get('a').map(({ handle }) => handle);
  assert.ok(handles().length > 0);
  assert.ok(!handles().includes('a1.test') && !handles().includes('a2.test'));
  const [gone] = handles();
  timedOut.add(gone);
  assert.ok(!handles().includes(gone));
});

test('a topic about something else now is read again, and keeps its posts until then', async () => {
  const trends = [{ ...TREND, topicId: 'a' }];
  const { posts, calls } = setup({}, trends);
  posts.want(['a']);
  await settle();
  trends[0] = { ...trends[0], name: 'Bridge in the harbor' };
  posts.want(['a']);
  await settle();
  assert.deepEqual(calls, ['a', 6]);
  trends[0] = { ...trends[0], name: 'Mayor resigns' };
  posts.want(['a']);
  assert.ok(posts.get('a').length > 0);
  await settle();
  assert.deepEqual(calls, ['a', 6, 'a', 6]);
  posts.want(['a']);
  await settle();
  assert.equal(calls.length, 4);
});
