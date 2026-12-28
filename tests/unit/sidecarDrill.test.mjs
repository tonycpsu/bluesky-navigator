import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authorThreadNodes,
  getLevelReplies,
  getThreadReplies,
  isAuthorThreadCutOff,
  needsFetch,
  hasChildReplies,
  markRepliesFetched,
} from '../../src/sidecarDrill.js';

const mk = (id, likeCount = 0) => ({
  post: {
    uri: `at://did:plc:x/app.bsky.feed.post/${id}`,
    likeCount,
    repostCount: 0,
    replyCount: 0,
    record: { createdAt: '2026-01-01T00:00:00Z' },
  },
});
const notFound = { $type: 'app.bsky.feed.defs#notFoundPost' };
const blocked = { $type: 'app.bsky.feed.defs#blockedPost' };

test('getLevelReplies skips not-found and blocked nodes', () => {
  const a = mk('a');
  const b = mk('b');
  const result = getLevelReplies({ replies: [a, notFound, blocked, b] }, { sortOrder: 'Default' });
  assert.deepEqual(result, [a, b]);
});

test('getLevelReplies excludes unrolled post ids', () => {
  const a = mk('a');
  const b = mk('b');
  const result = getLevelReplies(
    { replies: [a, b] },
    { sortOrder: 'Default', excludePostIds: new Set(['a']) }
  );
  assert.deepEqual(result, [b]);
});

test('getLevelReplies sorts by Most Liked First', () => {
  const a = mk('a', 1);
  const b = mk('b', 5);
  const c = mk('c', 3);
  const node = { replies: [a, b, c] };
  assert.deepEqual(getLevelReplies(node, { sortOrder: 'Most Liked First' }), [b, c, a]);
  assert.deepEqual(getLevelReplies(node, { sortOrder: 'Default' }), [a, b, c]);
});

test('getLevelReplies returns [] when replies missing', () => {
  assert.deepEqual(getLevelReplies({ post: mk('a').post }, { sortOrder: 'Default' }), []);
});

test('needsFetch', () => {
  assert.equal(needsFetch({ post: { replyCount: 2 } }), true);
  assert.equal(needsFetch({ post: { replyCount: 2 }, replies: [mk('a')] }), false);
  assert.equal(needsFetch({ post: { replyCount: 0 } }), false);
});

test('needsFetch with empty replies refetches until a fetch is recorded', () => {
  const node = { post: { replyCount: 2 }, replies: [] };
  assert.equal(needsFetch(node), true);
  markRepliesFetched(node);
  assert.equal(needsFetch(node), false);
  // The marker doesn't show up as data on the node
  assert.deepEqual(Object.keys(node), ['post', 'replies']);
});

test('hasChildReplies', () => {
  assert.equal(hasChildReplies({ post: { replyCount: 1 } }), true);
  assert.equal(hasChildReplies({ post: { replyCount: 0 } }), false);
});

// An author's thread, op 1-4, with other accounts' replies to op 2 (x) and op 4 (y, z)
const by = (did, id, replies = [], likeCount = 0) => {
  const node = mk(id, likeCount);
  node.post.author = { did };
  node.post.replyCount = replies.length;
  node.replies = replies;
  return node;
};
const opThread = () => {
  const x = by('ann', 'x', [by('op', 'answer')], 1);
  const y = by('ann', 'y', [], 5);
  const z = by('bob', 'z', [], 3);
  const op4 = by('op', 'op4', [y, z]);
  const op3 = by('op', 'op3', [op4]);
  const op2 = by('op', 'op2', [x, op3]);
  const op1 = by('op', 'op1', [op2]);
  return { op1, op2, op3, op4, x, y, z };
};
const listed = (entries) =>
  entries.map(({ node, target }) => [node.post.uri.split('/').pop(), target?.number ?? null]);

test('authorThreadNodes follows only the author replying to itself', () => {
  const { op1, op2, op3, op4, x } = opThread();
  assert.deepEqual(authorThreadNodes(op1), [op1, op2, op3, op4]);
  assert.deepEqual(authorThreadNodes(x), [x]);
  assert.deepEqual(authorThreadNodes(undefined), []);
});

test("getThreadReplies lists the replies to the author's later posts, with the post answered", () => {
  const { op1 } = opThread();
  assert.deepEqual(listed(getThreadReplies(op1, { sortOrder: 'Default' })), [
    ['op2', null],
    ['x', 2],
    ['y', 4],
    ['z', 4],
  ]);
  // Unrolled: the thread's own posts are shown already
  const excludePostIds = new Set(['op2', 'op3', 'op4']);
  assert.deepEqual(listed(getThreadReplies(op1, { sortOrder: 'Default', excludePostIds })), [
    ['x', 2],
    ['y', 4],
    ['z', 4],
  ]);
});

test('getThreadReplies numbers posts from the top of the thread, and sorts across posts', () => {
  const { op1, op2, op3 } = opThread();
  op3.parent = { post: op2.post, parent: { post: op1.post } };
  assert.deepEqual(listed(getThreadReplies(op3, { sortOrder: 'Default' })), [
    ['op4', null],
    ['y', 4],
    ['z', 4],
  ]);
  assert.deepEqual(
    listed(
      getThreadReplies(op1, { sortOrder: 'Most Liked First', excludePostIds: new Set(['op2']) })
    ),
    [
      ['y', 4],
      ['z', 4],
      ['x', 2],
    ]
  );
});

test('getThreadReplies covers the whole thread when it is shown from its first post', () => {
  const { op1, op4 } = opThread();
  const excludePostIds = new Set(['op2', 'op3', 'op4']);
  assert.deepEqual(
    listed(getThreadReplies(op4, { sortOrder: 'Default', excludePostIds, top: op1 })),
    [
      ['x', 2],
      ['y', 4],
      ['z', 4],
    ]
  );
});

test('getThreadReplies of a post not continued is its direct replies, unmarked', () => {
  const { op4, x } = opThread();
  assert.deepEqual(listed(getThreadReplies(op4, { sortOrder: 'Default' })), [
    ['y', null],
    ['z', null],
  ]);
  assert.deepEqual(listed(getThreadReplies(x, { sortOrder: 'Default' })), [['answer', null]]);
  assert.deepEqual(getThreadReplies({ post: mk('a').post }, { sortOrder: 'Default' }), []);
});

test("isAuthorThreadCutOff only minds the author's own posts", () => {
  const { op1, op4, y } = opThread();
  delete y.replies;
  y.post.replyCount = 3;
  assert.equal(isAuthorThreadCutOff(op1), false);
  delete op4.replies;
  assert.equal(isAuthorThreadCutOff(op1), true);
});
