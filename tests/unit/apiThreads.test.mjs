import test from 'node:test';
import assert from 'node:assert/strict';
import { BlueskyAPI } from '../../src/api.js';

const AUTHOR = 'did:plc:author';
const OTHER = 'did:plc:other';

/** An API whose agent answers resolveHandle and getPostThread from the given tables. */
const apiWith = ({ handles = {}, threads = {} } = {}) => {
  const api = new BlueskyAPI('https://pds.example');
  const calls = { resolveHandle: [], getPostThread: [] };
  api.agent = {
    resolveHandle: async ({ handle }) => {
      calls.resolveHandle.push(handle);
      if (!handles[handle]) throw new Error('Unable to resolve handle');
      return { data: { did: handles[handle] } };
    },
    getPostThread: async ({ uri }) => {
      calls.getPostThread.push(uri);
      if (!threads[uri]) throw new Error(`Post not found: ${uri}`);
      return { data: { thread: threads[uri] } };
    },
  };
  return { api, calls };
};

test('getAtprotoUri resolves a handle-form post URL', async () => {
  const { api, calls } = apiWith({ handles: { 'alice.test': AUTHOR } });
  assert.equal(
    await api.getAtprotoUri('https://bsky.app/profile/alice.test/post/3abc'),
    `at://${AUTHOR}/app.bsky.feed.post/3abc`
  );
  assert.deepEqual(calls.resolveHandle, ['alice.test']);
});

test('getAtprotoUri takes the DID of a DID-form post URL as it is', async () => {
  const { api, calls } = apiWith();
  assert.equal(
    await api.getAtprotoUri(`https://bsky.app/profile/${AUTHOR}/post/3abc`),
    `at://${AUTHOR}/app.bsky.feed.post/3abc`
  );
  assert.deepEqual(calls.resolveHandle, []);
});

test('getAtprotoUri leaves out the query string and fragment', async () => {
  const { api } = apiWith({ handles: { 'alice.test': AUTHOR } });
  const query = '?ref_src=embed&amp;ref_url=https%253A%252F%252Fdisqus.com%252F#x';
  for (const who of ['alice.test', AUTHOR]) {
    assert.equal(
      await api.getAtprotoUri(`https://bsky.app/profile/${who}/post/3abc${query}`),
      `at://${AUTHOR}/app.bsky.feed.post/3abc`
    );
  }
});

const uri = (did, rkey) => `at://${did}/app.bsky.feed.post/${rkey}`;
const node = (did, rkey, { replies, replyCount = replies?.length ?? 0 } = {}) => ({
  $type: 'app.bsky.feed.defs#threadViewPost',
  post: { uri: uri(did, rkey), author: { did }, replyCount },
  ...(replies && { replies }),
});

test('unrollThread collects the author self-reply chain, fetching only its cut-off posts', async () => {
  // The chain a -> b -> c -> d by the author; the fetched thread stops at c (its replies left
  // out, as past the API's depth), and other accounts' replies have cut-off subtrees too.
  const otherSubtree = (rkey) => node(OTHER, rkey, { replyCount: 5 });
  const top = node(AUTHOR, 'a', {
    replies: [
      otherSubtree('x1'),
      node(AUTHOR, 'b', { replies: [otherSubtree('x2'), node(AUTHOR, 'c', { replyCount: 2 })] }),
      otherSubtree('x3'),
    ],
  });
  const { api, calls } = apiWith({
    threads: {
      [uri(AUTHOR, 'c')]: node(AUTHOR, 'c', {
        replies: [otherSubtree('x4'), node(AUTHOR, 'd')],
      }),
    },
  });

  const posts = await api.unrollThread(top);

  assert.deepEqual(
    posts.map((p) => p.uri),
    ['a', 'b', 'c', 'd'].map((rkey) => uri(AUTHOR, rkey))
  );
  assert.deepEqual(calls.getPostThread, [uri(AUTHOR, 'c')]);
});

test('unrollThread skips replies that are not posts (blocked, not found)', async () => {
  const top = node(AUTHOR, 'a', {
    replies: [
      { $type: 'app.bsky.feed.defs#blockedPost', uri: uri(OTHER, 'z'), blocked: true },
      node(AUTHOR, 'b'),
    ],
  });
  const { api } = apiWith();
  assert.deepEqual(
    (await api.unrollThread(top)).map((p) => p.uri),
    [uri(AUTHOR, 'a'), uri(AUTHOR, 'b')]
  );
});
