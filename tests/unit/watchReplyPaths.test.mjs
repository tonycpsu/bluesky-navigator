import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_PATHS,
  isPathComplete,
  learnPost,
  learnThread,
  onLearned,
  pathBelow,
  pathOf,
} from '../../src/watch/replyPaths.js';

let nextTest = 0;
/** URIs of posts no other test has used: what is learned stays. */
function names() {
  const n = nextTest++;
  return (name) => `at://did:plc:x/app.bsky.feed.post/${name}${n}`;
}

function post(uri, parent, root) {
  const reply = parent && { parent: { uri: parent }, root: { uri: root ?? parent } };
  return { uri, record: { text: '', ...(reply && { reply }) } };
}

const uris = (path) => path.map(({ uri }) => uri);

test('a post nothing is known of has no path', () => {
  const at = names();
  assert.deepEqual(pathOf(at('a')), []);
  assert.deepEqual(pathOf(undefined), []);
  learnPost(post(at('a')));
  assert.deepEqual(pathOf(at('a')), []);
});

test('learnThread learns the replies below at any depth, nearest last', () => {
  const at = names();
  const node = (name, parent, replies) => ({ post: post(at(name), at(parent), at('r')), replies });
  learnThread({
    post: post(at('r')),
    replies: [node('a', 'r', [node('b', 'a', [node('c', 'b')])]), node('d', 'r')],
  });
  assert.deepEqual(uris(pathOf(at('c'))), [at('r'), at('a'), at('b')]);
  assert.deepEqual(uris(pathOf(at('d'))), [at('r')]);
  assert.equal(pathOf(at('d'))[0].rkey, at('r').split('/').pop());
});

test('learnThread learns the parents above', () => {
  const at = names();
  learnThread({
    post: post(at('b'), at('a'), at('r')),
    parent: { post: post(at('a'), at('r')), parent: { post: post(at('r')) } },
  });
  assert.deepEqual(uris(pathOf(at('b'))), [at('r'), at('a')]);
});

test('the place in the thread is enough where a record says nothing', () => {
  const at = names();
  learnThread({
    post: { uri: at('a') },
    parent: { post: { uri: at('r') } },
    replies: [{ post: { uri: at('b') } }],
  });
  assert.deepEqual(uris(pathOf(at('b'))), [at('r'), at('a')]);
});

test('across a gap the root and the parent are known', () => {
  const at = names();
  // The post `gone` was deleted: its own parent isn't known
  learnThread({
    post: post(at('c'), at('gone'), at('r')),
    parent: { $type: 'app.bsky.feed.defs#notFoundPost', uri: at('gone'), notFound: true },
  });
  assert.deepEqual(uris(pathOf(at('c'))), [at('r'), at('gone')]);
});

test('unusable threads and posts are ignored', () => {
  for (const value of [null, undefined, {}, { notFound: true }, { post: {} }]) learnThread(value);
  for (const value of [null, undefined, {}, { uri: 5 }]) learnPost(value);
});

test('a loop ends', () => {
  const at = names();
  learnPost(post(at('a'), at('b')));
  learnPost(post(at('b'), at('a')));
  assert.ok(pathOf(at('a')).length <= 3);
});

test('the listener hears of news only', () => {
  const at = names();
  let told = 0;
  onLearned(() => told++);
  const thread = { post: post(at('r')), replies: [{ post: post(at('a'), at('r')) }] };
  learnThread(thread);
  assert.equal(told, 1);
  learnThread(thread);
  learnPost(thread.replies[0].post);
  assert.equal(told, 1);
  learnPost(post(at('b'), at('a'), at('r')));
  assert.equal(told, 2);
});

test('pathBelow says whether anything is missing on the way', () => {
  const at = names();
  const rkey = (name) => at(name).split('/').pop();
  learnPost(post(at('c'), at('b'), at('r')));
  assert.deepEqual(pathBelow(at('c'), rkey('r')), { path: [rkey('b')], isComplete: false });
  assert.equal(isPathComplete(at('c')), false);
  assert.equal(isPathComplete(at('r')), false);
  const place = (path, level, replyLevel) => ({ path, isComplete: true, level, replyLevel });
  // All by one author, who goes on with the thread
  assert.deepEqual(pathBelow(at('c'), rkey('b')), place([], 1, 1));
  assert.equal(pathBelow(at('c'), rkey('elsewhere')), null);
  learnPost(post(at('b'), at('r')));
  assert.equal(isPathComplete(at('c')), true);
  assert.deepEqual(pathBelow(at('c'), rkey('r')), place([rkey('b')], 1, 1));
});

test('what is looked up or learned again stays when others are pushed out', () => {
  const at = names();
  for (const name of ['old', 'used', 'again']) learnPost(post(at(name), at('r')));
  const fill = (part) => {
    for (let i = 0; i < MAX_PATHS / 2; i++) learnPost(post(at(`${part}-${i}-`), at('r')));
  };
  fill('first');
  pathOf(at('used'));
  learnPost(post(at('again'), at('r')));
  fill('second');
  assert.equal(pathOf(at('used')).length, 1);
  assert.equal(pathOf(at('again')).length, 1);
  assert.equal(pathOf(at('old')).length, 0);
});
