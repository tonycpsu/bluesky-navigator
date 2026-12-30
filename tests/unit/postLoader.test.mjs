import test from 'node:test';
import assert from 'node:assert/strict';
import { PostLoader } from '../../src/bar/PostLoader.js';

const uri = (n) => `at://did:plc:bob/app.bsky.feed.post/p${n}`;
const uris = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => uri(from + i));
const view = (postUri, more = {}) => ({ uri: postUri, likeCount: 2, repostCount: 1, ...more });

/** A loader whose requests are kept in `requests`, answered at once by `answer`. */
function setup(answer = (asked) => asked.map((u) => view(u)), options = {}) {
  const requests = [];
  const getPosts = async (asked) => {
    requests.push(asked);
    return answer(asked, requests.length);
  };
  return { requests, loader: new PostLoader({ getPosts, ...options }) };
}

test('a post comes with the next three, in one request', async () => {
  const { requests, loader } = setup();
  assert.equal((await loader.load(uri(1), uris(2, 9))).uri, uri(1));
  assert.deepEqual(requests, [uris(1, 4)]);
});

test('a remembered post is not asked for, and more come once the next one is missing', async () => {
  const { requests, loader } = setup();
  await loader.load(uri(1), uris(2, 9));
  await loader.load(uri(2), uris(3, 9));
  await loader.load(uri(3), uris(4, 9));
  assert.equal(requests.length, 1);
  await loader.load(uri(4), uris(5, 9));
  assert.deepEqual(requests[1], uris(5, 7));
  // Back, with everything around it remembered
  await loader.load(uri(1), uris(2, 9));
  assert.equal(requests.length, 2);
});

test('a post on its way is not asked for again', async () => {
  let answer;
  const { requests, loader } = setup(() => new Promise((resolve) => (answer = resolve)));
  const loads = [loader.load(uri(1), [uri(2)]), loader.load(uri(1), [uri(2)]), loader.load(uri(2))];
  assert.equal(requests.length, 1);
  answer(uris(1, 2).map((u) => view(u)));
  const found = await Promise.all(loads);
  assert.deepEqual(
    found.map((post) => post.uri),
    [uri(1), uri(1), uri(2)]
  );
});

test('a post that is gone is null, and stays so', async () => {
  const { requests, loader } = setup((asked) => asked.slice(1).map((u) => view(u)));
  assert.equal(await loader.load(uri(1), [uri(2)]), null);
  assert.equal(await loader.load(uri(1), [uri(2)]), null);
  assert.equal(requests.length, 1);
});

test('a failed request rejects, and the next visit asks again', async () => {
  const { requests, loader } = setup((asked, count) => {
    if (count === 1) throw new Error('offline');
    return asked.map((u) => view(u));
  });
  await assert.rejects(loader.load(uri(1), [uri(2)]), /offline/);
  assert.equal((await loader.load(uri(1), [uri(2)])).uri, uri(1));
  assert.deepEqual(requests[1], uris(1, 2));
});

test('only posts ahead failing is no error, and they are asked for when reached', async () => {
  const { requests, loader } = setup((asked, count) => {
    if (count === 2) throw new Error('offline');
    return asked.map((u) => view(u));
  });
  await loader.load(uri(1));
  // An unhandled rejection of the second request would fail this test
  assert.equal((await loader.load(uri(1), [uri(2)])).uri, uri(1));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal((await loader.load(uri(2))).uri, uri(2));
  assert.equal(requests.length, 3);
});

test('only so many are remembered: those visited longest ago go first', async () => {
  const { requests, loader } = setup(undefined, { limit: 3 });
  for (const n of [1, 2, 3, 1, 4]) await loader.load(uri(n));
  assert.equal(requests.length, 4);
  await loader.load(uri(1));
  assert.equal(requests.length, 4);
  await loader.load(uri(2));
  assert.deepEqual(requests[4], [uri(2)]);
});

test('likes and reposts made meanwhile are remembered, counted once', async () => {
  const { loader } = setup();
  await loader.load(uri(1));
  loader.noteAction({ action: 'like', postId: 'p1', on: true, recordUri: '' });
  loader.noteAction({ action: 'like', postId: 'p1', on: true, recordUri: 'at://like/1' });
  loader.noteAction({ action: 'repost', postId: 'p1', on: true, recordUri: '' });
  loader.noteAction({ action: 'like', postId: 'other', on: true, recordUri: '' });
  const liked = await loader.load(uri(1));
  assert.equal(liked.likeCount, 3);
  assert.equal(liked.viewer.like, 'at://like/1');
  assert.equal(liked.repostCount, 2);
  // By whom it was sent, the record's address isn't always known
  assert.equal(liked.viewer.repost, true);
  loader.noteAction({ action: 'like', postId: 'p1', on: false, recordUri: '' });
  const unliked = await loader.load(uri(1));
  assert.equal(unliked.likeCount, 2);
  assert.ok(!unliked.viewer.like);
});
