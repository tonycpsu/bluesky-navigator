import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_WATCHES,
  MAX_KNOWN_REPLIES,
  MAX_SKIPPED_REPLIES,
  MAX_UNSEEN_REPLIES,
  WATCH_EXPIRY_MS,
  WATCH_TOMBSTONE_TTL_MS,
  createWatch,
  isLive,
  liveWatches,
  canAddWatch,
  applyCheck,
  dismissEntries,
  markUnavailable,
  markRepostsSeen,
  markWatchSeen,
  removeWatch,
  restoreWatch,
  setWatchKinds,
  mergeWatch,
  mergeWatchMaps,
  changedIds,
  pruneWatches,
  unseenTotal,
  unseenCountFor,
  sortForList,
  takenPosts,
} from '../../src/watch/watchRecords.js';
import { setBranch } from '../../src/watch/branches.js';
import { isReported, setDepth } from '../../src/watch/reach.js';
import { applyEngagement, unseenBreakdown } from '../../src/watch/engagement.js';

const NOW = '2026-11-27T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const DAY = 24 * 60 * 60 * 1000;

function iso(ms) {
  return new Date(ms).toISOString();
}

function before(days) {
  return iso(NOW_MS - days * DAY);
}

function reply(n, indexedAt, authorDid = 'did:other') {
  return {
    uri: `at://${authorDid}/app.bsky.feed.post/r${n}`,
    rkey: `r${n}`,
    authorDid,
    authorHandle: 'someone.test',
    authorName: 'Someone',
    authorAvatar: null,
    text: `reply ${n}`,
    indexedAt,
  };
}

const info = {
  postId: 'post1',
  url: '/profile/alice.test/post/post1',
  authorDid: 'did:alice',
  authorHandle: 'alice.test',
  snippet: 'hello',
};

const r1 = reply(1, '2026-11-20T00:00:00.000Z');
const r2 = reply(2, '2026-11-21T00:00:00.000Z');
const r3 = reply(3, '2026-11-22T00:00:00.000Z');
const r4 = reply(4, '2026-11-23T00:00:00.000Z');

/** A stored `seenBatch`, as versions before the read marks wrote it. */
function batchOf(at, ...replies) {
  return { at, replies: replies.map(({ rkey, uri, indexedAt }) => ({ rkey, uri, indexedAt })) };
}

function live(postId, overrides = {}) {
  return {
    ...createWatch({ ...info, postId }, before(1)),
    baselined: true,
    ...overrides,
  };
}

function mapOf(records) {
  return Object.fromEntries(records.map((r) => [r.postId, r]));
}

test('constants have the owner-approved values', () => {
  assert.equal(MAX_WATCHES, 50);
  assert.equal(MAX_KNOWN_REPLIES, 2000);
  assert.equal(MAX_UNSEEN_REPLIES, 200);
  assert.equal(WATCH_EXPIRY_MS, 30 * DAY);
  assert.equal(WATCH_TOMBSTONE_TTL_MS, 30 * DAY);
});

test('createWatch starts unbaselined with empty sets', () => {
  const w = createWatch(info, NOW);
  assert.deepEqual(w, {
    postId: 'post1',
    url: '/profile/alice.test/post/post1',
    uri: 'at://did:alice/app.bsky.feed.post/post1',
    authorDid: 'did:alice',
    authorHandle: 'alice.test',
    snippet: 'hello',
    watchedAt: NOW,
    updatedAt: NOW,
    lastActivityAt: NOW,
    removedAt: null,
    baselined: false,
    knownBefore: null,
    known: [],
    unseen: [],
    unavailable: false,
  });
  assert.equal(isLive(w), true);
  assert.equal(createWatch({ ...info, authorDid: null }, NOW).uri, null);
});

test('first applyCheck baselines: all current replies known, none new', () => {
  const { record, newReplies } = applyCheck(createWatch(info, before(1)), [r1, r2], {
    nowIso: NOW,
  });
  assert.deepEqual(newReplies, []);
  assert.deepEqual(record.known, [r1.uri, r2.uri]);
  assert.equal(record.baselined, true);
  assert.deepEqual(record.unseen, []);
  assert.equal(record.updatedAt, NOW);
  assert.equal(record.lastActivityAt, before(1));
});

test('later applyCheck reports only unknown replies and records them unseen', () => {
  const start = createWatch(info, before(2));
  const first = applyCheck(start, [r1, r2], { nowIso: before(1) }).record;
  const frozen = JSON.stringify(first);
  const { record, newReplies } = applyCheck(first, [r1, r2, r3, r4], {
    nowIso: NOW,
    selfDid: 'did:me',
  });
  assert.deepEqual(newReplies, [r3, r4]);
  assert.deepEqual(record.known, [r1.uri, r2.uri, r3.uri, r4.uri]);
  assert.deepEqual(record.unseen, [r3, r4]);
  assert.equal(record.lastActivityAt, NOW);
  assert.equal(record.updatedAt, NOW);
  assert.equal(JSON.stringify(first), frozen, 'input is not mutated');
});

test('applyCheck with nothing new leaves updatedAt and lastActivityAt unchanged', () => {
  const first = applyCheck(createWatch(info, before(2)), [r1, r2], { nowIso: before(1) }).record;
  const { record, newReplies } = applyCheck(first, [r1, r2], { nowIso: NOW, selfDid: 'did:me' });
  assert.deepEqual(newReplies, []);
  assert.equal(record.updatedAt, before(1));
  assert.equal(record.lastActivityAt, before(2));
  assert.deepEqual(record, first);
});

test('unseen keeps the newest 200', () => {
  const base = applyCheck(createWatch(info, before(2)), [], { nowIso: before(1) }).record;
  const replies = Array.from({ length: 250 }, (_, i) => reply(i, iso(NOW_MS - DAY + i * 1000)));
  const { record, newReplies } = applyCheck(base, replies, { nowIso: NOW });
  assert.equal(newReplies.length, 250);
  assert.equal(record.unseen.length, 200);
  assert.deepEqual(record.unseen, replies.slice(50));
  assert.equal(record.known.length, 250);
});

test('overflow collapses known into knownBefore and nothing old reappears', () => {
  const replies = Array.from({ length: 2001 }, (_, i) => reply(i, iso(NOW_MS - DAY + i * 1000)));
  const newest = replies[2000].indexedAt;
  const first = applyCheck(createWatch(info, before(2)), replies, { nowIso: before(1) }).record;
  assert.ok(first.known.length <= 2000);
  assert.equal(first.knownBefore, newest);
  assert.equal(first.baselined, true);

  const newer = reply('new', iso(NOW_MS - 1000));
  const { record, newReplies } = applyCheck(first, [...replies, newer], { nowIso: NOW });
  assert.deepEqual(newReplies, [newer]);
  assert.deepEqual(record.unseen, [newer]);
  assert.equal(record.knownBefore, newest);
  assert.deepEqual(record.known, [newer.uri]);
});

test('overflow on a baselined watch leaves unseen entries untouched', () => {
  const old = Array.from({ length: 1999 }, (_, i) => reply(i, iso(NOW_MS - 2 * DAY + i * 1000)));
  const first = applyCheck(createWatch(info, before(3)), old, { nowIso: before(2) }).record;
  const a = reply('a', iso(NOW_MS - DAY));
  const b = reply('b', iso(NOW_MS - DAY + 1000));
  const { record, newReplies } = applyCheck(first, [...old, a, b], { nowIso: NOW });
  assert.deepEqual(newReplies, [a, b]);
  assert.deepEqual(record.unseen, [a, b]);
  assert.equal(record.knownBefore, b.indexedAt);
  assert.deepEqual(record.known, []);
  const again = applyCheck(record, [...old, a, b], { nowIso: NOW });
  assert.deepEqual(again.newReplies, []);
});

test('overflow keeps known URIs missing from a partial fetch', () => {
  const replies = Array.from({ length: 2100 }, (_, i) => reply(i, iso(NOW_MS - DAY + i * 1000)));
  const big = live('p', { known: replies.map((r) => r.uri), updatedAt: before(1) });
  const partial = applyCheck(big, replies.slice(0, 2050), { nowIso: NOW });
  assert.deepEqual(partial.newReplies, []);
  assert.equal(partial.record.knownBefore, replies[2049].indexedAt);
  assert.deepEqual(
    partial.record.known,
    replies.slice(2050).map((r) => r.uri)
  );
  const full = applyCheck(partial.record, replies, { nowIso: NOW });
  assert.deepEqual(full.newReplies, []);
});

test('overflow never collapses on an empty fetch', () => {
  const replies = Array.from({ length: 2100 }, (_, i) => reply(i, iso(NOW_MS - DAY + i * 1000)));
  const big = live('p', { known: replies.map((r) => r.uri), updatedAt: before(1) });
  const empty = applyCheck(big, [], { nowIso: NOW });
  assert.deepEqual(empty.newReplies, []);
  assert.deepEqual(empty.record.known, big.known);
  assert.equal(empty.record.knownBefore, null);
  const full = applyCheck(empty.record, replies, { nowIso: NOW });
  assert.deepEqual(full.newReplies, []);
});

test('own replies are added to known without becoming unseen', () => {
  const first = applyCheck(createWatch(info, before(2)), [r1], { nowIso: before(1) }).record;
  const mine = reply('mine', r2.indexedAt, 'did:me');
  const { record, newReplies } = applyCheck(first, [r1, mine], { nowIso: NOW, selfDid: 'did:me' });
  assert.deepEqual(newReplies, []);
  assert.deepEqual(record.unseen, []);
  assert.deepEqual(record.known, [r1.uri, mine.uri]);
  assert.equal(record.lastActivityAt, before(2));
  assert.equal(record.updatedAt, NOW);
});

test('markWatchSeen empties unseen; removeWatch makes a tombstone', () => {
  const w = live('p', { known: [r1.uri], unseen: [r1] });
  const seen = markWatchSeen(w, NOW);
  assert.deepEqual(seen.unseen, []);
  assert.deepEqual(seen.known, [r1.uri]);
  assert.equal(seen.updatedAt, NOW);
  assert.deepEqual(w.unseen, [r1], 'input is not mutated');

  const gone = removeWatch(w, NOW);
  assert.equal(gone.removedAt, NOW);
  assert.equal(gone.postId, 'p');
  assert.equal(isLive(gone), false);
  assert.deepEqual(gone.known, []);
  assert.deepEqual(gone.unseen, []);

  const unavailable = markUnavailable(w, NOW);
  assert.equal(unavailable.unavailable, true);
  assert.equal(unavailable.updatedAt, NOW);
  assert.equal(isLive(unavailable), true);
});

test('merge: tombstone newer than watchedAt wins over a stale live copy', () => {
  const a = live('p', { watchedAt: before(5), known: [r1.uri], unseen: [r1] });
  const t = removeWatch(a, before(2));
  const stale = { ...a, updatedAt: before(1), known: [r1.uri, r2.uri] };
  for (const merged of [mergeWatch(t, stale), mergeWatch(stale, t)]) {
    assert.equal(merged.removedAt, before(2));
    assert.equal(isLive(merged), false);
    assert.deepEqual(merged.unseen, []);
  }
  assert.equal(mergeWatch(undefined, a), a);
  assert.equal(mergeWatch(a, undefined), a);
});

test('merge: re-watch after the tombstone wins and ignores the pre-tombstone copy', () => {
  const old = live('p', { watchedAt: before(5), known: [r1.uri], unseen: [r1] });
  const t = removeWatch(old, before(4));
  const rewatch = live('p', { watchedAt: before(3), updatedAt: before(3), known: [r2.uri] });
  const merged = mergeWatch(mergeWatch(t, old), rewatch);
  assert.equal(isLive(merged), true);
  assert.equal(merged.watchedAt, before(3));
  assert.deepEqual(merged.known, [r2.uri]);
  assert.deepEqual(merged.unseen, []);

  // A three-way: tombstone + stale old copy + re-watch in any order.
  const other = mergeWatch(rewatch, mergeWatch(old, t));
  assert.deepEqual(other.known, [r2.uri]);
  assert.equal(other.removedAt, null);
});

test('merge: known sets are unioned', () => {
  const a = live('p', {
    known: [r1.uri, r2.uri],
    knownBefore: '2026-11-01T00:00:00.000Z',
    updatedAt: before(1),
    lastActivityAt: before(3),
    snippet: 'old',
    uri: null,
  });
  const b = live('p', {
    known: [r2.uri, r3.uri],
    knownBefore: '2026-11-05T00:00:00.000Z',
    updatedAt: NOW,
    lastActivityAt: before(4),
    snippet: 'new',
    baselined: false,
    unavailable: true,
    uri: 'at://did:alice/app.bsky.feed.post/p',
  });
  const m = mergeWatch(a, b);
  assert.deepEqual(m.known, [r1.uri, r2.uri, r3.uri]);
  assert.equal(m.knownBefore, '2026-11-05T00:00:00.000Z');
  assert.equal(m.baselined, true);
  assert.equal(m.unavailable, true);
  assert.equal(m.updatedAt, NOW);
  assert.equal(m.lastActivityAt, before(3));
  assert.equal(m.snippet, 'new');
  assert.equal(m.uri, 'at://did:alice/app.bsky.feed.post/p');
  assert.equal(m.removedAt, null);
});

test('merge: known union is not trimmed; the next check collapses it', () => {
  const replies = Array.from({ length: 3000 }, (_, i) => reply(i, iso(NOW_MS - DAY + i * 1000)));
  const ua = replies.slice(0, 1500).map((r) => r.uri);
  const ub = replies.slice(1500).map((r) => r.uri);
  const m = mergeWatch(live('p', { known: ua }), live('p', { known: ub }));
  assert.equal(m.known.length, 3000);
  assert.deepEqual(m.known, [...ua, ...ub]);

  const newer = reply('new', iso(NOW_MS - 1000));
  const { record, newReplies } = applyCheck(m, [...replies, newer], { nowIso: NOW });
  assert.deepEqual(newReplies, [newer]);
  assert.ok(record.known.length <= 2000);
  assert.equal(record.knownBefore, newer.indexedAt);
  const again = applyCheck(record, [...replies, newer], { nowIso: NOW });
  assert.deepEqual(again.newReplies, []);
});

test('applyCheck collapses a record already over 2,000 known even with nothing new', () => {
  const replies = Array.from({ length: 2001 }, (_, i) => reply(i, iso(NOW_MS - DAY + i * 1000)));
  const big = live('p', { known: replies.map((r) => r.uri), updatedAt: before(1) });
  const { record, newReplies } = applyCheck(big, replies, { nowIso: NOW });
  assert.deepEqual(newReplies, []);
  assert.ok(record.known.length <= 2000);
  assert.equal(record.knownBefore, replies[2000].indexedAt);
  assert.equal(record.updatedAt, NOW);
});

test('merge: a reply seen on either copy stays seen', () => {
  const a = live('p', { known: [r1.uri], unseen: [] });
  const b = live('p', { known: [r1.uri], unseen: [r1] });
  assert.deepEqual(mergeWatch(a, b).unseen, []);
  assert.deepEqual(mergeWatch(b, a).unseen, []);
  // Known through knownBefore counts as known too.
  const c = live('p', { known: [], knownBefore: r1.indexedAt, unseen: [] });
  assert.deepEqual(mergeWatch(b, c).unseen, []);
});

test('merge: a reply only one copy has discovered stays unseen', () => {
  const a = live('p', { known: [r1.uri], unseen: [] });
  const b = live('p', { known: [r1.uri, r2.uri], unseen: [r2] });
  assert.deepEqual(mergeWatch(a, b).unseen, [r2]);
  // Unseen on both copies stays unseen once.
  const c = live('p', { known: [r1.uri, r2.uri, r3.uri], unseen: [r2, r3] });
  assert.deepEqual(mergeWatch(b, c).unseen, [r2, r3]);
  // An overflowed copy still lists its unseen entry: it stays unseen.
  const d = live('p', { known: [], knownBefore: r2.indexedAt, unseen: [r2] });
  assert.deepEqual(mergeWatch(b, d).unseen, [r2]);
});

test('mergeWatchMaps keeps ids from both maps; changedIds lists only differing records', () => {
  const a1 = live('a', { known: [r1.uri] });
  const b1 = live('b');
  const c1 = live('c');
  const left = mapOf([a1, b1]);
  const right = mapOf([{ ...a1, known: [r2.uri] }, c1]);
  const merged = mergeWatchMaps(left, right);
  assert.deepEqual(Object.keys(merged).sort(), ['a', 'b', 'c']);
  assert.equal(merged.b, b1);
  assert.equal(merged.c, c1);
  assert.deepEqual(merged.a.known, [r1.uri, r2.uri]);

  assert.deepEqual(changedIds(left, merged), new Set(['a', 'c']));
  assert.deepEqual(changedIds(merged, merged), new Set());
  // Key order does not matter.
  const reordered = { b: { ...b1 }, a: Object.fromEntries(Object.entries(a1).reverse()) };
  assert.deepEqual(changedIds(left, reordered), new Set());
  assert.deepEqual(changedIds(left, { a: a1 }), new Set(['b']));
});

test('changedIds treats known and unseen as sets', () => {
  const x = live('x', { known: [r1.uri, r2.uri, r3.uri], unseen: [r2, r3] });
  const y = { ...x, known: [r3.uri, r1.uri, r2.uri], unseen: [r3, r2] };
  assert.deepEqual(changedIds({ x }, { x: y }), new Set());
  const z = { ...x, unseen: [r3] };
  assert.deepEqual(changedIds({ x }, { x: z }), new Set(['x']));
});

test('pruneWatches expires watches idle for 30 days and drops old tombstones', () => {
  const idle = live('idle', { lastActivityAt: before(31) });
  const active = live('active', { lastActivityAt: before(29) });
  const oldTomb = removeWatch(live('oldTomb', { watchedAt: before(40) }), before(31));
  const newTomb = removeWatch(live('newTomb', { watchedAt: before(40) }), before(29));
  const pruned = pruneWatches(mapOf([idle, active, oldTomb, newTomb]), NOW_MS);
  assert.deepEqual(Object.keys(pruned).sort(), ['active', 'idle', 'newTomb']);
  assert.equal(pruned.idle.removedAt, NOW);
  assert.equal(isLive(pruned.idle), false);
  assert.equal(pruned.active, active);
  assert.equal(pruned.newTomb, newTomb);
});

test('pruneWatches keeps at most 50 live watches', () => {
  const records = Array.from({ length: 53 }, (_, i) =>
    live(`p${i}`, { lastActivityAt: iso(NOW_MS - (i + 1) * 60 * 1000) })
  );
  const pruned = pruneWatches(mapOf(records), NOW_MS);
  assert.equal(liveWatches(pruned).length, 50);
  for (const id of ['p50', 'p51', 'p52']) {
    assert.equal(pruned[id].removedAt, NOW);
  }
  assert.equal(isLive(pruned.p49), true);
});

test('canAddWatch is false at 50 live watches, tombstones do not count', () => {
  const records = Array.from({ length: 49 }, (_, i) => live(`p${i}`));
  const tombs = Array.from({ length: 5 }, (_, i) => removeWatch(live(`t${i}`), NOW));
  const map = mapOf([...records, ...tombs]);
  assert.equal(canAddWatch(map), true);
  assert.equal(liveWatches(map).length, 49);
  map.p49 = live('p49');
  assert.equal(canAddWatch(map), false);
  assert.equal(canAddWatch({}), true);
});

test('sortForList puts unseen first, newest activity first, and omits tombstones', () => {
  const quietOld = live('quietOld', { lastActivityAt: before(5) });
  const quietNew = live('quietNew', { lastActivityAt: before(1) });
  const unseenOld = live('unseenOld', { lastActivityAt: before(3), unseen: [r1, r2] });
  const unseenNew = live('unseenNew', { lastActivityAt: before(4), unseen: [r3] });
  const tomb = removeWatch(live('tomb', { unseen: [r4] }), NOW);
  const list = sortForList(mapOf([quietOld, tomb, unseenOld, quietNew, unseenNew]));
  assert.deepEqual(
    list.map((r) => r.postId),
    ['unseenNew', 'unseenOld', 'quietNew', 'quietOld']
  );
});

test('unseenTotal and unseenCountFor count live watches only', () => {
  const a = live('a', { unseen: [r1, r2] });
  const b = live('b', { unseen: [r3] });
  const t = { ...live('t', { unseen: [r4] }), removedAt: NOW };
  const map = mapOf([a, b, t]);
  assert.equal(unseenTotal(map), 3);
  assert.equal(unseenCountFor(map, 'a'), 2);
  assert.equal(unseenCountFor(map, 't'), 0);
  assert.equal(unseenCountFor(map, 'missing'), 0);
  assert.equal(unseenTotal({}), 0);
});

test('hiddenAsRead: read hides unless watch is on with unseen replies', async () => {
  const { hiddenAsRead } = await import('../../src/watch/watchRecords.js');
  assert.equal(hiddenAsRead(true, true, 0), true);
  assert.equal(hiddenAsRead(true, true, 2), false);
  assert.equal(hiddenAsRead(true, false, 2), true);
  assert.equal(hiddenAsRead(false, true, 2), false);
  assert.equal(hiddenAsRead(undefined, true, 0), false);
});

test('applyCheck leaves updatedAt alone when an over-cap record has nothing to collapse', () => {
  // 2,100 known URIs the fetch no longer returns stay known by URI; the fetched replies are
  // already covered by knownBefore, so nothing changes
  const missing = Array.from({ length: 2100 }, (_, i) => `at://did:gone/app.bsky.feed.post/g${i}`);
  const fetched = [r1, r2, r3];
  const big = live('p', { known: missing, knownBefore: r3.indexedAt, updatedAt: before(1) });
  const { record, newReplies } = applyCheck(big, fetched, { nowIso: NOW });
  assert.deepEqual(newReplies, []);
  assert.equal(record.updatedAt, before(1));
  assert.equal(record.knownBefore, r3.indexedAt);
  assert.deepEqual(record.known, missing);
});

// The replies just seen (`seenBatch`, src/watch/seenBatch.js); more in watchSeenBatch.test.mjs

test('markWatchSeen writes no seenBatch, and leaves an existing one alone', () => {
  assert.equal('seenBatch' in markWatchSeen(live('p', { unseen: [r1] }), NOW), false);
  const seenBatch = batchOf(before(0.5), r2);
  assert.deepEqual(markWatchSeen(live('p', { unseen: [r1], seenBatch }), NOW).seenBatch, seenBatch);
});

test('merge: the later seenBatch wins, and a copy without one keeps the other', () => {
  const a = live('p', { seenBatch: batchOf(before(0.5), r1) });
  const b = live('p', { seenBatch: batchOf(before(0.25), r2) });
  for (const [x, y] of [
    [a, b],
    [b, a],
  ]) {
    assert.deepEqual(
      mergeWatch(x, y).seenBatch.replies.map((r) => r.rkey),
      ['r2']
    );
  }
  // An older version's copy, written later, has no seenBatch
  const { seenBatch, ...older } = { ...a, updatedAt: NOW };
  assert.deepEqual(mergeWatch(older, a).seenBatch, seenBatch);
  // changedIds sees a batch change
  assert.deepEqual([...changedIds({ p: older }, { p: a })], ['p']);
});

test('pruneWatches drops a batch only once it is 24 hours old', () => {
  const seen = live('p', { seenBatch: batchOf(NOW, r1), lastActivityAt: NOW });
  assert.ok(pruneWatches({ p: seen }, NOW_MS + DAY - 1).p.seenBatch);
  assert.equal('seenBatch' in pruneWatches({ p: seen }, NOW_MS + DAY).p, false);
});

// Read marks (src/watch/readMarks.js)

const q1 = reply(11, '2026-11-24T00:00:00.000Z');
const q2 = reply(12, '2026-11-25T00:00:00.000Z');
const read = (entry, at = NOW) => ({ ...entry, readAt: at });
const quoteState = (...unseen) => ({
  count: 2,
  known: [q1.uri, q2.uri],
  knownBefore: null,
  unseen,
});
const marked = (replies, quotes, overrides = {}) =>
  live('p', {
    known: [r1.uri, r2.uri],
    unseen: replies,
    quotes: quoteState(...quotes),
    lastActivityAt: NOW,
    ...overrides,
  });
const uris = (entries) => entries.map((e) => e.uri);

test('only unread replies and quotes are counted', () => {
  const record = marked([read(r1), r2], [read(q1), q2]);
  assert.deepEqual(unseenBreakdown(record), { replies: 1, reposts: 0, quotes: 1 });
});

test('mergeWatch keeps a reply and a quote read in either copy, either way round', () => {
  const a = marked([read(r1), r2], [read(q1), q2]);
  const b = marked([r1, r2], [q1, q2], { updatedAt: NOW });
  for (const merged of [mergeWatch(a, b), mergeWatch(b, a)]) {
    assert.deepEqual(merged.unseen, [read(r1), r2]);
    assert.deepEqual(merged.quotes.unseen, [read(q1), q2]);
  }
});

test('mergeWatch drops a reply one copy knows but no longer lists, read or not', () => {
  const a = marked([read(r1), r2], []);
  const b = marked([r2], []);
  assert.deepEqual(uris(mergeWatch(a, b).unseen), [r2.uri]);
  assert.deepEqual(uris(mergeWatch(b, a).unseen), [r2.uri]);
});

test('pruneWatches drops replies and quotes 7 days after they were read', () => {
  const record = marked([read(r1), r2], [read(q1), q2]);
  const kept = pruneWatches({ p: record }, NOW_MS + 7 * DAY - 60000).p;
  assert.deepEqual(uris(kept.unseen), [r1.uri, r2.uri]);
  assert.deepEqual(uris(kept.quotes.unseen), [q1.uri, q2.uri]);
  const pruned = pruneWatches({ p: record }, NOW_MS + 7 * DAY).p;
  assert.deepEqual(uris(pruned.unseen), [r2.uri]);
  assert.deepEqual(uris(pruned.quotes.unseen), [q2.uri]);
  assert.deepEqual(pruned.quotes.known, record.quotes.known);
  assert.equal(pruned.updatedAt, record.updatedAt);
  assert.deepEqual(uris(record.unseen), [r1.uri, r2.uri], 'input is not mutated');
});

test('an unread mark survives a device that read the post over a day ago and saves later', () => {
  const HOUR = DAY / 24;
  // What a device does to save: merge with the other copy, then prune
  const save = (copy, other, nowMs) => pruneWatches({ p: mergeWatch(copy, other) }, nowMs).p;
  const start = marked([r1, r2], [q1, q2], { updatedAt: before(1) });
  // Device A reads both, and device B, left open, gets that
  const readOnA = marked([read(r1), r2], [read(q1), q2], { updatedAt: NOW });
  const onB = save(start, readOnA, NOW_MS);
  // A marks them unread; B doesn't get that before it saves, over a day after the read
  const unreadAt = iso(NOW_MS + 8 * HOUR);
  const unread = (entry) => ({ ...read(entry), unreadAt });
  const onA = marked([unread(r1), r2], [unread(q1), q2], { updatedAt: unreadAt });
  const later = NOW_MS + 25 * HOUR;
  const stale = pruneWatches({ p: { ...onB, updatedAt: iso(later) } }, later).p;
  for (const merged of [save(stale, onA, later), save(onA, stale, later)]) {
    assert.deepEqual(merged.unseen, [unread(r1), r2]);
    assert.deepEqual(merged.quotes.unseen, [unread(q1), q2]);
    assert.deepEqual(unseenBreakdown(merged), { replies: 2, reposts: 0, quotes: 2 });
  }
});

test('sortForList ranks by unread entries only', () => {
  const allRead = live('allRead', { unseen: [read(r4)], lastActivityAt: before(1) });
  const quiet = live('quiet', { lastActivityAt: before(0.5) });
  const unread = live('unread', { unseen: [r3], lastActivityAt: before(3) });
  // Its newest reply is read, so it ranks by r2, below r3
  const partly = live('partly', { unseen: [r2, read(r4)], lastActivityAt: before(4) });
  const list = sortForList(mapOf([allRead, quiet, unread, partly]));
  assert.deepEqual(
    list.map((r) => r.postId),
    ['unread', 'partly', 'quiet', 'allRead']
  );
});

test('sortForList ranks by unread quotes only', () => {
  const unread = live('unread', { unseen: [r3] });
  // Its newest quote is read, so it ranks by the one as old as r2
  const quotes = { count: 2, known: [], unseen: [r2, read(r4)] };
  const partly = live('partly', { quotes });
  assert.deepEqual(
    sortForList(mapOf([partly, unread])).map((r) => r.postId),
    ['unread', 'partly']
  );
});

test('a check over the unseen cap drops read replies before unread ones', () => {
  const old = Array.from({ length: MAX_UNSEEN_REPLIES }, (_, i) =>
    reply(100 + i, '2026-11-19T00:00:00.000Z')
  );
  old[5] = read(old[5]);
  const record = live('p', { unseen: old, known: old.map((r) => r.uri) });
  const unseen = applyCheck(record, [r1], { nowIso: NOW }).record.unseen;
  assert.deepEqual(uris(unseen), uris([...old.filter((_, i) => i !== 5), r1]));
});

test('markWatchSeen empties replies, reposts and quotes', () => {
  const reposts = { count: 1, known: ['did:a'], unseen: [{ did: 'did:a', foundAt: NOW }] };
  const seen = markWatchSeen(marked([read(r1), r2], [read(q1), q2], { reposts }), NOW);
  assert.deepEqual(seen.unseen, []);
  assert.deepEqual(seen.reposts.unseen, []);
  assert.deepEqual(seen.quotes.unseen, []);
});

test('markRepostsSeen empties reposts only', () => {
  const reposts = { count: 1, known: ['did:a'], unseen: [{ did: 'did:a', foundAt: NOW }] };
  const record = marked([read(r1), r2], [q1], { reposts, updatedAt: before(1) });
  const seen = markRepostsSeen(record, NOW);
  assert.deepEqual(seen.reposts, { ...reposts, unseen: [] });
  assert.equal(seen.unseen, record.unseen);
  assert.equal(seen.quotes, record.quotes);
  assert.equal(seen.updatedAt, NOW);
  assert.equal(markRepostsSeen(seen, NOW), seen);
  const none = marked([r1], []);
  assert.equal(markRepostsSeen(none, NOW), none);
});

test('changedIds lists a record when only a mark changed', () => {
  const a = marked([r1], [q1]);
  assert.deepEqual([...changedIds({ p: a }, { p: marked([read(r1)], [q1]) })], ['p']);
  assert.deepEqual([...changedIds({ p: a }, { p: marked([r1], [read(q1)]) })], ['p']);
});

test('applyCheck applies read times to new replies before capping', () => {
  const old = Array.from({ length: MAX_UNSEEN_REPLIES }, (_, i) =>
    reply(100 + i, '2026-11-19T00:00:00.000Z')
  );
  const record = live('p', { unseen: old, known: old.map((r) => r.uri) });
  const readTimeOf = (rkey) => (rkey === 'r1' ? NOW : undefined);
  const result = applyCheck(record, [r1], { nowIso: NOW, readTimeOf });
  assert.deepEqual(uris(result.record.unseen), uris(old));
  assert.equal(result.newReplies[0].readAt, NOW);
});

// Dismissing single entries

const repostBy = (did) => ({ did, foundAt: before(1) });

/** A watch with replies 1-3, one quote (of the same post as reply 3) and two reposts. */
function withEntries() {
  const unseen = [r1, r2, r3];
  return live('p', {
    known: unseen.map((r) => r.uri),
    unseen,
    quotes: { count: 1, known: [r3.uri], knownBefore: null, unseen: [r3] },
    reposts: { count: 2, known: ['did:a', 'did:b'], unseen: ['did:a', 'did:b'].map(repostBy) },
  });
}

test('dismissEntries removes one reply, which stays known and stays gone in merges', () => {
  const record = withEntries();
  const next = dismissEntries(record, new Set([`reply:${r1.uri}`]), NOW);
  assert.deepEqual(next, { ...record, unseen: [r2, r3], updatedAt: NOW });
  assert.ok(next.known.includes(r1.uri));
  for (const merged of [mergeWatch(record, next), mergeWatch(next, record)]) {
    assert.deepEqual(merged.unseen, [r2, r3]);
  }
});

test('dismissEntries tells the kinds apart', () => {
  const record = withEntries();
  const next = dismissEntries(record, new Set([`quote:${r3.uri}`, 'repost:did:a']), NOW);
  assert.deepEqual(next.unseen, record.unseen);
  assert.deepEqual(next.quotes, { ...record.quotes, unseen: [] });
  assert.deepEqual(next.reposts, { ...record.reposts, unseen: [repostBy('did:b')] });
  const merged = mergeWatch(record, next);
  assert.deepEqual(unseenBreakdown(merged), { replies: 3, reposts: 1, quotes: 0 });
});

test('dismissEntries with * removes every entry, read ones too', () => {
  const record = { ...withEntries(), unseen: [r1, { ...r2, readAt: before(1) }] };
  const next = dismissEntries(record, new Set(['*']), NOW);
  assert.deepEqual([next.unseen, next.quotes.unseen, next.reposts.unseen], [[], [], []]);
});

test('dismissEntries returns the same record when nothing matches', () => {
  const record = withEntries();
  assert.equal(dismissEntries(record, new Set(['reply:other', 'repost:did:c']), NOW), record);
  assert.equal(dismissEntries(record, new Set(), NOW), record);
  const bare = live('p');
  assert.equal(dismissEntries(bare, new Set(['*']), NOW), bare);
});

const OFF = { on: false, at: NOW };
const ON = { on: true, at: NOW };
const at = (path, r) => ({ ...r, path });

test('applyCheck only notes new replies below one that is off', () => {
  const record = {
    ...createWatch(info, before(1)),
    baselined: true,
    branches: { r1: OFF, r3: ON },
  };
  const replies = [
    at([], reply(1, before(0.9))),
    at(['r1'], reply(2, before(0.8))),
    at(['r1', 'r2', 'r3'], reply(4, before(0.7))),
    at([], reply(5, before(0.6))),
  ];
  const checked = applyCheck(record, replies, { nowIso: NOW, selfDid: 'did:me' });
  assert.deepEqual(
    checked.newReplies.map((r) => r.rkey),
    ['r1', 'r4', 'r5']
  );
  assert.deepEqual(
    checked.record.unseen.map((r) => r.rkey),
    ['r1', 'r4', 'r5']
  );
  assert.equal(checked.record.known.length, 3);
  assert.deepEqual(checked.record.skipped, [{ uri: replies[1].uri, indexedAt: before(0.8) }]);
  // Turning it on again reports none of them
  const later = { ...checked.record, branches: {} };
  assert.deepEqual(applyCheck(later, replies, { nowIso: NOW }).newReplies, []);
});

test('applyCheck gives entries stored without a path theirs, once', () => {
  const stored = reply(2, before(0.8));
  const record = {
    ...createWatch(info, before(1)),
    baselined: true,
    known: [stored.uri],
    unseen: [{ ...stored, readAt: before(0.5) }],
  };
  const { record: next, newReplies } = applyCheck(record, [at(['r1'], stored)], { nowIso: NOW });
  assert.deepEqual(next.unseen, [{ ...stored, readAt: before(0.5), path: ['r1'] }]);
  assert.equal(next.updatedAt, NOW);
  assert.deepEqual(newReplies, []);
  const again = applyCheck(next, [at(['r1'], stored)], { nowIso: iso(NOW_MS + DAY) });
  assert.equal(again.record.updatedAt, NOW);
});

test('the limit drops replies that are hidden before ones that show', () => {
  const entries = Array.from({ length: MAX_UNSEEN_REPLIES }, (_, i) =>
    at(i < 10 ? [] : ['off'], reply(i, iso(NOW_MS - DAY + i)))
  );
  const record = {
    ...createWatch(info, before(2)),
    baselined: true,
    known: entries.map((r) => r.uri),
    unseen: entries,
    branches: { off: OFF },
  };
  const fresh = [at([], reply(900, NOW)), at([], reply(901, NOW))];
  const { record: next } = applyCheck(record, fresh, { nowIso: NOW });
  const kept = next.unseen.map((r) => r.rkey);
  assert.equal(kept.length, MAX_UNSEEN_REPLIES);
  assert.ok(['r0', 'r9', 'r900', 'r901'].every((rkey) => kept.includes(rkey)));
  assert.ok(!kept.includes('r10') && !kept.includes('r11'));
});

test('markWatchSeen leaves what is hidden, for when it is turned on again', () => {
  const record = {
    ...createWatch(info, before(1)),
    unseen: [at([], reply(1, NOW)), at(['r1'], reply(2, NOW))],
    branches: { r1: OFF },
  };
  assert.deepEqual(
    markWatchSeen(record, NOW).unseen.map((r) => r.rkey),
    ['r2']
  );
});

test('mergeWatch keeps branches and paths of the copy that has them, in either order', () => {
  const plain = reply(2, before(0.5));
  const base = { ...createWatch(info, before(1)), baselined: true, known: [plain.uri] };
  const withFields = { ...base, unseen: [at(['r1'], plain)], branches: { r1: OFF } };
  // Written later by a version without the fields
  const older = { ...base, unseen: [{ ...plain, readAt: NOW }], updatedAt: NOW };
  for (const merged of [mergeWatch(withFields, older), mergeWatch(older, withFields)]) {
    assert.deepEqual(merged.branches, { r1: OFF });
    assert.deepEqual(merged.unseen, [{ ...plain, readAt: NOW, path: ['r1'] }]);
  }
});

test('mergeWatch: a branch turned off stays off when an older copy has found a reply below', () => {
  const found = at(['r1'], reply(2, NOW));
  const base = { ...createWatch(info, before(1)), baselined: true };
  const turnedOff = { ...base, branches: { r1: OFF }, updatedAt: NOW };
  const checked = applyCheck(base, [found], { nowIso: iso(NOW_MS + 1000) }).record;
  for (const merged of [mergeWatch(turnedOff, checked), mergeWatch(checked, turnedOff)]) {
    assert.deepEqual(merged.branches, { r1: OFF });
  }
});

test('a stopped watch has no branches, nor has the one that follows', () => {
  const record = { ...createWatch(info, before(2)), branches: { r1: OFF } };
  const stopped = removeWatch(record, before(1));
  assert.equal('branches' in stopped, false);
  assert.equal('branches' in mergeWatch(record, stopped), false);
  const renewed = createWatch(info, NOW);
  assert.equal(mergeWatch(mergeWatch(record, stopped), renewed).branches, undefined);
});

/** Merge both ways: the result must not depend on the order. */
function mergeBoth(a, b) {
  const merged = mergeWatch(a, b);
  assert.deepEqual(changedIds({ x: merged }, { x: mergeWatch(b, a) }), new Set());
  return merged;
}

test('mergeWatch: a live copy from before a stop brings none of its branches to the new watch', () => {
  const old = { ...createWatch(info, before(3)), branches: { r1: { on: false, at: before(2) } } };
  const renewed = { ...createWatch(info, before(1)), branches: { r2: OFF } };
  assert.deepEqual(mergeBoth(old, renewed).branches, { r2: OFF });
  assert.equal(mergeBoth(old, createWatch(info, before(1))).branches, undefined);
});

/** The rkeys a record lists, and those it has skipped. */
const listedIn = (record) => (record.unseen || []).map((r) => r.rkey).sort();
const skippedIn = (record) => (record.skipped || []).map((r) => r.uri.split('/').pop()).sort();
const checkOf = (record, replies, nowIso = NOW) =>
  applyCheck(record, replies, { nowIso, selfDid: 'did:me' });

/** A watch of two days, checked, with r1 on or off since a time. */
const branched = (on, since, more = {}) => ({
  ...createWatch(info, before(2)),
  baselined: true,
  branches: { r1: { on, at: since } },
  ...more,
});

test('a reply skipped by a device that had not heard of "on" is reported by the one that had', () => {
  const x = at(['r1'], reply(2, before(0.5)));
  const deviceOn = branched(true, before(1));
  const deviceOff = checkOf(branched(false, before(1.5)), [x]).record;
  assert.deepEqual([skippedIn(deviceOff), deviceOff.known], [['r2'], []]);
  // It syncs first: not reported yet, and not taken for dismissed
  const row = mergeBoth(deviceOn, deviceOff);
  assert.deepEqual([listedIn(row), skippedIn(row)], [[], ['r2']]);
  const checked = checkOf(row, [x]);
  assert.deepEqual(listedIn({ unseen: checked.newReplies }), ['r2']);
  assert.deepEqual([listedIn(checked.record), skippedIn(checked.record)], [['r2'], []]);
  assert.deepEqual(checked.record.known, [x.uri]);
  // It has checked first, and then the row or the other device comes
  const listing = checkOf(deviceOn, [x]).record;
  for (const other of [row, deviceOff]) {
    const merged = mergeBoth(listing, other);
    assert.deepEqual([listedIn(merged), skippedIn(merged)], [['r2'], []]);
  }
  // Dismissed there it stays gone
  const dismissed = dismissEntries(listing, new Set([`reply:${x.uri}`]), NOW);
  for (const other of [row, deviceOff, listing]) {
    const merged = mergeBoth(dismissed, other);
    assert.deepEqual([listedIn(merged), skippedIn(merged)], [[], []]);
    assert.deepEqual(checkOf(merged, [x]).newReplies, []);
  }
});

test('nothing from the time a branch was off is reported once it is on', () => {
  const fromThen = Array.from({ length: 700 }, (_, i) =>
    at(['r1'], reply(i + 10, iso(NOW_MS - DAY + i * 1000)))
  );
  let record = branched(false, before(1.5));
  for (const count of [300, 700, 700]) record = checkOf(record, fromThen.slice(0, count)).record;
  // Over the limit the oldest are known for good
  assert.equal(record.skipped.length, MAX_SKIPPED_REPLIES);
  assert.equal(record.known.length, fromThen.length - MAX_SKIPPED_REPLIES);
  const { updatedAt } = record;
  assert.equal(checkOf(record, fromThen, iso(NOW_MS + DAY)).record.updatedAt, updatedAt);
  for (const branches of [
    { r1: ON },
    { r1: { on: null, at: NOW } },
    // Lost, as at the limit of settings
    {},
  ]) {
    const late = at(['r1'], reply(5, iso(NOW_MS + 1000)));
    const checked = checkOf({ ...record, branches }, [...fromThen, late]);
    assert.deepEqual(listedIn({ unseen: checked.newReplies }), ['r5']);
    assert.equal(mergeBoth(checked.record, record).unseen.length, 1);
  }
});

test('skipped replies: collapsing, dismissing and turning replies off keep them quiet', () => {
  const x = at(['r1'], reply(2, before(0.5)));
  const known = Array.from({ length: MAX_KNOWN_REPLIES + 1 }, (_, i) => `gone${i}`);
  const collapsed = checkOf(branched(false, before(1), { known }), [
    x,
    at([], reply(3, NOW)),
  ]).record;
  assert.equal(collapsed.knownBefore, NOW);
  assert.deepEqual(skippedIn(collapsed), ['r2']);
  // Known by date in a copy that never skipped it: it is known for good
  const byDate = branched(true, before(1), { knownBefore: NOW });
  assert.deepEqual(skippedIn(mergeBoth(collapsed, byDate)), []);
  assert.deepEqual(listedIn(checkOf(mergeBoth(collapsed, byDate), [x]).record), []);

  // Removed from another watch that lists it
  const off = checkOf(branched(false, before(1)), [x]).record;
  const dismissed = dismissEntries(off, new Set([`reply:${x.uri}`]), NOW);
  assert.deepEqual([skippedIn(dismissed), dismissed.known], [[], [x.uri]]);

  const quotesOnly = setWatchKinds(off, { replies: false, reposts: false, quotes: true }, NOW);
  assert.deepEqual([skippedIn(quotesOnly), quotesOnly.known], [[], [x.uri]]);
  assert.equal('skipped' in checkOf(branched(true, before(1)), [x]).record, false);
});

/** Random numbers that are the same in every run. */
function seeded(seed) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

test('merges of three copies that went their own ways are the same in any order and grouping', () => {
  const random = seeded(20261230);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const HOUR = DAY / 24;
  const paths = [[], ['r1'], ['r1', 'r2'], ['r3']];
  let skipped = 0;
  let depths = 0;
  for (let round = 0; round < 400; round++) {
    const thread = Array.from({ length: 6 }, (_, i) =>
      at(paths[i % 4], {
        ...reply(i + 1, iso(NOW_MS - DAY + i * 3 * HOUR)),
        level: paths[i % 4].length + 1,
      })
    );
    // Some watches are from before there were depths
    const base = {
      ...createWatch(info, before(2), undefined, pick([undefined, 1, 1, 2])),
      baselined: true,
    };
    // The first is an older version's, and the others met the author under different names
    const names = [undefined, 'b.test', round % 2 ? 'a.test' : 'did:plc:a'];
    const copies = names.map((to) => {
      const found = thread.map((r) => {
        if (to) return r.path.length > 0 ? { ...r, to } : r;
        const bare = { ...r };
        delete bare.level;
        return bare;
      });
      let record = base;
      for (let step = 0; step < 5; step++) {
        const nowMs = NOW_MS - DAY + (step * 4 + random() * 4) * HOUR;
        const nowIso = iso(nowMs);
        const listed = (record.unseen || []).map((r) => `reply:${r.uri}`);
        const act = pick(['check', 'check', 'set', 'set', 'depth', 'depth', 'dismiss', 'seen']);
        if (act === 'check') {
          record = checkOf(
            record,
            found.filter((r) => r.indexedAt <= nowIso),
            nowIso
          ).record;
        } else if (act === 'set') {
          record = setBranch(record, pick(['r1', 'r2', 'r3']), pick([true, false, null]), nowIso);
        } else if (act === 'depth' && to) {
          record = setDepth(record, pick([1, 2, 3]), nowIso);
        } else if (act === 'dismiss' && listed.length > 0) {
          record = dismissEntries(record, new Set([pick(listed)]), nowIso);
        } else if (act === 'seen') {
          record = markWatchSeen(record, nowIso);
        }
      }
      return record;
    });
    // At times the older version has written the record without what it doesn't know
    if (round % 3 === 0) {
      for (const field of ['depth', 'depthAt', 'branches', 'skipped']) delete copies[0][field];
    }
    const [a, b, c] = copies;
    const results = [
      [a, b, c],
      [a, c, b],
      [b, c, a],
    ].flatMap(([x, y, z]) => [
      mergeWatch(mergeWatch(x, y), z),
      mergeWatch(z, mergeWatch(x, y)),
      mergeWatch(z, mergeWatch(y, x)),
    ]);
    for (const result of results) {
      assert.deepEqual(changedIds({ x: results[0] }, { x: result }), new Set(), `round ${round}`);
    }
    // What each copy knows of a reply; the most any of them knows holds
    const levelIn = (record, { uri }) => {
      if (record.known.includes(uri)) return record.unseen.some((r) => r.uri === uri) ? 2 : 3;
      return (record.skipped || []).some((r) => r.uri === uri) ? 1 : 0;
    };
    for (const r of thread) {
      assert.equal(levelIn(results[0], r), Math.max(...copies.map((copy) => levelIn(copy, r))));
    }
    skipped += (results[0].skipped || []).length;
    const last = copies
      .filter((copy) => copy.depth)
      .sort((x, y) => (x.depthAt < y.depthAt ? 1 : -1))[0];
    assert.deepEqual([results[0].depth, results[0].depthAt], [last?.depth, last?.depthAt]);
    if (last && last.depthAt !== base.depthAt) depths += 1;
    // The next check reports only what came since it is reported, and then all is settled
    const nextIso = iso(NOW_MS + HOUR);
    const { record: next, newReplies } = checkOf(results[0], thread, nextIso);
    const wasSkipped = new Set((results[0].skipped || []).map((r) => r.uri));
    for (const r of newReplies) {
      assert.ok(isReported(results[0], r));
      if (wasSkipped.has(r.uri) && r.level > 1 && last) assert.ok(r.indexedAt > last.depthAt);
    }
    assert.equal(checkOf(next, thread, iso(NOW_MS + 2 * HOUR)).record.updatedAt, next.updatedAt);
    for (const copy of [...copies, ...results]) {
      assert.deepEqual(changedIds({ x: next }, { x: mergeBoth(next, copy) }), new Set());
    }
  }
  assert.ok(depths > 100, 'and about depths');
  assert.ok(skipped > 50, 'the test is about skipped ones too');
});

test('mergeWatch: of differing paths the longer wins, else always the same', () => {
  const base = { ...createWatch(info, before(2)), baselined: true };
  const lists = (path) => ({ ...base, unseen: [{ ...reply(2, NOW), ...(path && { path }) }] });
  const pathOfMerge = (a, b) => mergeBoth(lists(a), lists(b)).unseen[0].path;
  assert.deepEqual(pathOfMerge(['a'], ['b', 'a']), ['b', 'a']);
  assert.deepEqual(pathOfMerge(['a', 'c'], ['b', 'c']), ['a', 'c']);
  assert.deepEqual(pathOfMerge([], ['b']), ['b']);
  assert.deepEqual(pathOfMerge(undefined, []), []);
});

test('mergeWatch: an entry without a path joins a record whose branch above it is off', () => {
  const plain = reply(2, before(0.5));
  const base = { ...createWatch(info, before(2)), baselined: true };
  const older = { ...base, known: [plain.uri], unseen: [plain] };
  const merged = mergeBoth({ ...base, branches: { r1: OFF } }, older);
  assert.deepEqual(merged.branches, { r1: OFF });
  assert.deepEqual(merged.unseen, [plain]);
  // The next check gives it its path, which hides it
  const { record } = applyCheck(merged, [at(['r1'], plain)], { nowIso: NOW });
  assert.deepEqual(record.unseen[0].path, ['r1']);
});

test('applyCheck gives entries stored without it whom they answer, once', () => {
  const stored = at(['r1'], reply(2, before(0.8)));
  const record = {
    ...createWatch(info, before(1)),
    baselined: true,
    known: [stored.uri],
    unseen: [stored],
  };
  const check = (from, to) => applyCheck(from, [{ ...stored, to }], { nowIso: NOW }).record;
  const next = check(record, 'erin.test');
  assert.deepEqual(next.unseen, [{ ...stored, to: 'erin.test' }]);
  assert.equal(next.updatedAt, NOW);
  // A new handle doesn't change it: a merge could take the old one again, at every check
  const again = check({ ...next, updatedAt: before(0.5) }, 'renamed.test');
  assert.deepEqual(again.unseen, next.unseen);
  assert.equal(again.updatedAt, before(0.5));
});

test('mergeWatch: a copy without whom a reply answers never wins, and a handle wins over a DID', () => {
  const base = { ...createWatch(info, before(2)), baselined: true };
  const lists = (to, path) => ({
    ...base,
    unseen: [{ ...reply(2, NOW), ...(path && { path }), ...(to && { to }) }],
  });
  const toOf = (a, b) => mergeBoth(a, b).unseen[0].to;
  assert.equal(toOf(lists('b.test', ['x']), lists(undefined, ['y', 'x'])), 'b.test');
  assert.equal(toOf(lists('b.test'), lists('a.test')), 'a.test');
  assert.equal(toOf(lists('z.test'), lists('did:plc:a')), 'z.test');
  assert.equal('to' in mergeBoth(lists(), lists()).unseen[0], false);
});

test('applyCheck corrects a path that differs', () => {
  const stored = at(['gap'], reply(2, before(0.5)));
  const record = {
    ...createWatch(info, before(1)),
    baselined: true,
    known: [stored.uri],
    unseen: [stored],
  };
  const found = [at(['r1', 'gap'], stored)];
  const { record: next } = applyCheck(record, found, { nowIso: NOW });
  assert.deepEqual(next.unseen[0].path, ['r1', 'gap']);
  assert.equal(next.updatedAt, NOW);
});

test('restoreWatch wins over the tombstone, with its branches and unread items', () => {
  const branches = {
    r1: { on: false, at: before(1) },
    r3: { on: null, at: before(1) },
    ahead: { on: true, at: iso(NOW_MS + DAY) },
  };
  const record = {
    ...createWatch(info, before(2)),
    baselined: true,
    known: ['x'],
    unseen: [at([], reply(1, NOW))],
    branches,
  };
  const stopped = removeWatch(record, NOW);
  // In the same millisecond
  const restored = restoreWatch(record, stopped, NOW);
  for (const merged of [
    mergeBoth(stopped, restored),
    mergeWatch(mergeWatch(record, restored), stopped),
    mergeWatch(mergeWatch(record, stopped), restored),
  ]) {
    assert.equal(merged.removedAt, null);
    assert.deepEqual(merged.unseen, record.unseen);
    assert.deepEqual(merged.branches, {
      r1: { on: false, at: merged.watchedAt },
      r3: { on: null, at: merged.watchedAt },
      ahead: branches.ahead,
    });
  }
});

test('a stop wins over a watch that a device with its clock ahead began', () => {
  const ahead = new Date(Date.parse(NOW) + 5 * 60 * 1000).toISOString();
  const live = createWatch(info, ahead);
  const stopped = removeWatch(live, NOW);
  assert.equal(isLive(mergeWatch(live, stopped)), false);
  assert.equal(isLive(mergeWatch(stopped, live)), false);
});

// Which posts belong to a watch, for Bluesky's own notifications of them

const post = ({ uri, indexedAt }) => ({ uri, at: indexedAt });
const quoteView = (n, indexedAt) => ({
  uri: reply(n, indexedAt).uri,
  author: { did: 'did:other', handle: 'someone.test' },
  record: { text: `quote ${n}` },
  indexedAt,
});

test('a watch has taken in what it lists, and what arrived since its first check', () => {
  const [listed, dismissed, quote, oldQuote, other] = [1, 2, 3, 4, 5].map((n) =>
    reply(n, before(1))
  );
  const record = live('p', {
    baselinedAt: before(2),
    known: [listed.uri, dismissed.uri],
    unseen: [listed],
    quotes: {
      ...{ count: 2, baselinedAt: before(2) },
      ...{ known: [quote.uri, oldQuote.uri], unseen: [quote] },
    },
  });
  const posts = [listed, dismissed, quote, oldQuote, other].map(post);
  assert.deepEqual(
    takenPosts({ p: record }, posts),
    new Set(posts.slice(0, 4).map(({ uri }) => uri))
  );
  assert.deepEqual(takenPosts({ p: removeWatch(record, NOW) }, posts), new Set());
  assert.equal('taken' in removeWatch(record, NOW), false);
  // Stored before the time of the first check was: only what is listed is sure
  const older = { ...record };
  delete older.baselinedAt;
  older.quotes = { ...record.quotes, baselinedAt: undefined };
  assert.deepEqual(takenPosts({ p: older }, posts), new Set([listed.uri, quote.uri]));
});

test('what a late first check finds is not taken in', () => {
  const late = reply(1, before(2));
  const created = live('p', { watchedAt: before(3), baselined: false });
  const { record } = applyCheck(created, [late], { nowIso: before(1) });
  assert.deepEqual(record.unseen, []);
  assert.equal(record.baselinedAt, before(1));
  assert.deepEqual(takenPosts({ p: record }, [post(late)]), new Set());

  const quote = quoteView(2, before(2));
  const engaged = applyEngagement(
    record,
    { quotes: { count: 1, listed: [quote], more: false } },
    { nowIso: before(1) }
  ).record;
  assert.deepEqual(engaged.quotes.known, [quote.uri]);
  assert.deepEqual(takenPosts({ p: engaged }, [post(quote)]), new Set());

  const next = reply(3, before(0.5));
  const found = applyCheck(engaged, [late, next], { nowIso: NOW }).record;
  const seen = markWatchSeen(found, NOW);
  assert.deepEqual(takenPosts({ p: seen }, [late, next].map(post)), new Set([next.uri]));
});

test('replies that only got skipped, or came while none were reported, are not taken in', () => {
  const [skipped, silent] = [reply(1, before(1)), reply(2, before(2))];
  const kinds = { replies: false, reposts: false, quotes: true };
  const started = { watchedAt: before(3), baselinedAt: before(3) };
  const records = {
    p: live('p', { ...started, skipped: [{ uri: skipped.uri, indexedAt: before(1) }] }),
    q: live('q', { ...started, known: [silent.uri], kinds, kindsUpdatedAt: before(3) }),
  };
  const posts = [skipped, silent].map(post);
  assert.deepEqual(takenPosts(records, posts), new Set());
  const on = setWatchKinds(records.q, { ...kinds, replies: true }, NOW);
  assert.deepEqual(takenPosts({ q: on }, posts), new Set());
  assert.deepEqual(takenPosts({ q: removeWatch(on, NOW) }, posts), new Set());
});

test('merge: the later first check counts, and none if a copy with one does not tell when', () => {
  const quotes = (baselinedAt) => ({
    ...{ count: 0, known: [], knownBefore: null, unseen: [] },
    ...(baselinedAt && { baselinedAt }),
  });
  const copy = (at, more) =>
    live('p', { ...(at && { baselinedAt: at }), quotes: quotes(at), ...more });
  const [early, late, older] = [copy(before(3)), copy(before(1)), copy(null)];
  const unchecked = live('p', { baselined: false });
  const timesOf = (a, b) => {
    const merged = mergeWatch(a, b);
    return [merged.baselinedAt, merged.quotes.baselinedAt];
  };
  for (const [a, b, expected] of [
    [early, late, before(1)],
    [early, older, undefined],
    [early, unchecked, before(3)],
  ]) {
    assert.deepEqual(timesOf(a, b), [expected, expected]);
    assert.deepEqual(timesOf(b, a), [expected, expected]);
  }
});
