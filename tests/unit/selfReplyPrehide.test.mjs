import test from 'node:test';
import assert from 'node:assert/strict';
import {
  didOfUri,
  selfRepliesToPrehide,
  selfThreadHead,
} from '../../src/handlers/selfReplyPrehide.js';
import { orderFeedRows } from '../../src/handlers/viewFullThread.js';

const ORLA = 'did:plc:orla';
const TOBIAS = 'did:plc:tobias';
const uri = (did, rkey) => `at://${did}/app.bsky.feed.post/${rkey}`;

// A thread by Orla: A <- B <- C <- D, each replying to the one before
const A = uri(ORLA, 'a');
const B = uri(ORLA, 'b');
const C = uri(ORLA, 'c');
const D = uri(ORLA, 'd');
const OTHER = uri(TOBIAS, 'x');

const post = (u, parent, extra = {}) => ({
  uri: u,
  authorDid: didOfUri(u),
  replyRootUri: parent ? A : null,
  replyParentUri: parent,
  read: false,
  hidden: false,
  ...extra,
});
const ROOT = post(A, null);
const REPLY_B = post(B, A);
const REPLY_C = post(C, B);
const REPLY_D = post(D, C);
const ON = { unrollThreads: true };
const hidden = (result) => [...result.keys()].sort();

test('didOfUri reads the DID of a DID-form URI only', () => {
  assert.equal(didOfUri(A), ORLA);
  assert.equal(didOfUri('at://orla.test/app.bsky.feed.post/a'), null);
  assert.equal(didOfUri(null), null);
});

test("selfThreadHead walks up the author's own replies", () => {
  const infos = new Map([ROOT, REPLY_B, REPLY_C].map((p) => [p.uri, p]));
  assert.equal(
    selfThreadHead(C, (u) => infos.get(u)),
    A
  );
  assert.equal(
    selfThreadHead(A, (u) => infos.get(u)),
    A
  );
  // A post on the way is unknown: no answer
  assert.equal(
    selfThreadHead(D, (u) => infos.get(u)),
    null
  );
});

test('hides later self-replies whose thread start is an earlier, unread item', () => {
  const result = selfRepliesToPrehide([ROOT, REPLY_B, REPLY_C], ON);
  assert.deepEqual(hidden(result), [B, C].sort());
  assert.equal(result.get(B), A);
  assert.equal(result.get(C), A);
});

test('nothing is hidden with unroll threads off', () => {
  assert.equal(selfRepliesToPrehide([ROOT, REPLY_B, REPLY_C], {}).size, 0);
  assert.equal(selfRepliesToPrehide([ROOT, REPLY_B], { unrollThreads: false }).size, 0);
});

test('a self-reply whose thread start is not loaded stays', () => {
  assert.equal(selfRepliesToPrehide([REPLY_B, REPLY_C], ON).size, 0);
});

test('a self-reply before its thread start is hidden while the start is still ahead', () => {
  // REPLY_C's head A comes after it: nothing is selected yet, so the reader will reach A
  const items = [REPLY_C, ROOT, REPLY_B, REPLY_D];
  assert.deepEqual(hidden(selfRepliesToPrehide(items, ON)), [B, C, D].sort());
  // The selection is on C itself: A is ahead, but C is selected and stays; B and D still go
  assert.deepEqual(hidden(selfRepliesToPrehide(items, { ...ON, selectedIndex: 0 })), [B, D].sort());
});

test('a thread start after the reply counts only until the reader passes it', () => {
  const p = post(uri(TOBIAS, 'p'), null);
  const posts = new Map([[B, REPLY_B]]);
  // Selection on P, before C and its head A: the reader will reach A, so C goes
  const ahead = [p, REPLY_C, ROOT];
  assert.deepEqual(hidden(selfRepliesToPrehide(ahead, { ...ON, posts, selectedIndex: 0 })), [C]);
  // Selection on A itself: not passed yet (it is being read), C goes
  const onHead = [REPLY_B, p, ROOT, REPLY_C];
  assert.deepEqual(
    hidden(selfRepliesToPrehide(onHead, { ...ON, posts, selectedIndex: 2, firstNewHideIndex: 0 })),
    [B, C].sort()
  );
  // Selection past A (on P): A was passed, so C before it, newly seen, stays
  const passed = [REPLY_C, ROOT, p];
  assert.equal(
    selfRepliesToPrehide(passed, { ...ON, posts, selectedIndex: 2, firstNewHideIndex: 0 }).size,
    0
  );
});

test('a self-reply stays when its thread start is read', () => {
  assert.equal(selfRepliesToPrehide([{ ...ROOT, read: true }, REPLY_B], ON).size, 0);
});

test('a self-reply stays when its thread start is hidden for another reason', () => {
  assert.equal(selfRepliesToPrehide([{ ...ROOT, hidden: true }, REPLY_B], ON).size, 0);
});

test('respects the reading order of both sort directions', () => {
  // Feed rows as bsky.app shows them, newest first: a slice for the thread start (with the
  // newest reply D below it in the same slice, same sort index), then an older lone reply B
  const rows = [
    { item: ROOT, sortIndex: 0, itemIndex: 0 },
    { item: REPLY_D, sortIndex: 0, itemIndex: 1 },
    { item: { ...post(uri(TOBIAS, 'p'), null) }, sortIndex: 1, itemIndex: 2 },
    { item: REPLY_B, sortIndex: 2, itemIndex: 3 },
  ];
  const posts = new Map([[C, REPLY_C]]);
  const inOrder = (reversed) => orderFeedRows(rows, [], reversed).order.map((row) => row.item);

  // Newest first: A comes first, so B (below) and D (its own slice) are hidden
  const newest = inOrder(false);
  assert.deepEqual(hidden(selfRepliesToPrehide(newest, { ...ON, posts })), [B, D].sort());
  // Oldest first: B comes before A, which the reader hasn't reached yet: both hidden
  const oldest = inOrder(true);
  assert.deepEqual(oldest[0], REPLY_B);
  assert.deepEqual(hidden(selfRepliesToPrehide(oldest, { ...ON, posts })), [B, D].sort());
  // Oldest first with the selection on the other post (index 1): B was passed and stays,
  // A is ahead, so D (after it) still goes
  assert.deepEqual(hidden(selfRepliesToPrehide(oldest, { ...ON, posts, selectedIndex: 1 })), [D]);
});

test('walks a chain of self-replies through posts that are not items', () => {
  const posts = new Map([REPLY_B, REPLY_C].map((p) => [p.uri, p]));
  const result = selfRepliesToPrehide([ROOT, REPLY_D], { ...ON, posts });
  assert.deepEqual(hidden(result), [D]);
  // Without the posts in between the chain can't be followed
  assert.equal(selfRepliesToPrehide([ROOT, REPLY_D], ON).size, 0);
});

test("a reply to someone else's post stays", () => {
  const toOther = post(uri(ORLA, 'r'), OTHER);
  const other = post(OTHER, null);
  assert.equal(selfRepliesToPrehide([other, toOther], ON).size, 0);
});

test("a self-reply whose parent is another account's reply stays", () => {
  // A <- Tobias's reply <- Orla's reply: Orla's reply is not in A's unroll
  const tobiasReply = post(uri(TOBIAS, 't'), A);
  const orlaAnswer = post(uri(ORLA, 'answer'), tobiasReply.uri);
  assert.equal(selfRepliesToPrehide([ROOT, tobiasReply, orlaAnswer], ON).size, 0);
});

test('quote posts are not replies and stay', () => {
  // Orla quoting her own post: no reply parent
  const quote = post(uri(ORLA, 'q'), null, { quoteUri: A });
  assert.equal(selfRepliesToPrehide([ROOT, quote], ON).size, 0);
});

test('an item whose post is still unknown stays', () => {
  const unknown = { uri: B, authorDid: ORLA, replyParentUri: undefined };
  assert.equal(selfRepliesToPrehide([ROOT, unknown], ON).size, 0);
});

test('never newly hides the selected item or those before it', () => {
  const items = [ROOT, REPLY_B, REPLY_C];
  // Selected: B (index 1). Only C, after it, may be hidden.
  assert.deepEqual(hidden(selfRepliesToPrehide(items, { ...ON, firstNewHideIndex: 2 })), [C]);
  assert.deepEqual(hidden(selfRepliesToPrehide(items, { ...ON, keepVisible: new Set([C]) })), [B]);
});

test('hiding is sticky while the thread start stays, read or not', () => {
  const previous = selfRepliesToPrehide([ROOT, REPLY_B], ON);
  const readRoot = { ...ROOT, read: true };
  // Read since, and the selection has moved past B: B stays hidden
  const again = selfRepliesToPrehide([readRoot, REPLY_B], {
    ...ON,
    previous,
    firstNewHideIndex: 5,
  });
  assert.deepEqual(hidden(again), [B]);
  // The thread start is hidden by a rule now: B shows again
  assert.equal(
    selfRepliesToPrehide([{ ...ROOT, hidden: true }, REPLY_B], { ...ON, previous }).size,
    0
  );
  // The thread start is gone from the feed: B shows again
  assert.equal(selfRepliesToPrehide([REPLY_B], { ...ON, previous }).size, 0);
});

test('excluded items are never hidden', () => {
  assert.deepEqual(
    hidden(selfRepliesToPrehide([ROOT, REPLY_B, REPLY_C], { ...ON, exclude: new Set([B]) })),
    [C]
  );
});

test('a hidden self-reply does not count as a thread start for later replies', () => {
  // B is hidden under A; C (a reply to B) has head A as well, never B
  const result = selfRepliesToPrehide([ROOT, REPLY_B, REPLY_C], ON);
  assert.equal(result.get(C), A);
});

test('another copy of the thread start (e.g. a repost) still ahead counts', () => {
  // A's own item is read; an unread repost of A after B will unroll the thread
  const items = [{ ...ROOT, read: true }, REPLY_B, ROOT];
  assert.deepEqual(hidden(selfRepliesToPrehide(items, ON)), [B]);
  // Both copies read: B stays
  const read = [{ ...ROOT, read: true }, REPLY_B, { ...ROOT, read: true }];
  assert.equal(selfRepliesToPrehide(read, ON).size, 0);
});
