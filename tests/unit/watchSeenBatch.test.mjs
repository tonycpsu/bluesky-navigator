import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEGACY_SEEN_BATCHES_KEY,
  MAX_BATCH_REPLIES,
  SEEN_BATCH_TTL_MS,
  activeBatches,
  batchFromReplies,
  batchesForPage,
  isActiveBatch,
  mergeSeenBatch,
  newReplyKeys,
  normalizeSeenBatch,
  removeLegacySeenBatches,
  postPathOfUri,
  rkeyOfUri,
} from '../../src/watch/seenBatch.js';
import { WatchService } from '../../src/watch/WatchService.js';
import {
  createWatch,
  markWatchSeen,
  mergeWatch,
  pruneWatches,
  removeWatch,
  setWatchKinds,
} from '../../src/watch/watchRecords.js';
import { buildWatchUpsertStatements, parseWatchRows } from '../../src/watch/watchRemote.js';

const NOW_MS = Date.parse('2026-12-01T12:00:00.000Z');
const NOW = new Date(NOW_MS).toISOString();
const MINUTE = 60000;
const iso = (ms) => new Date(ms).toISOString();

function reply(n, minutesAgo = 10 - n) {
  return {
    uri: `at://did:plc:bob/app.bsky.feed.post/r${n}`,
    rkey: `r${n}`,
    authorDid: 'did:plc:bob',
    authorHandle: 'bob.test',
    text: `reply ${n}`,
    indexedAt: new Date(NOW_MS - minutesAgo * MINUTE).toISOString(),
  };
}

function watched(postId, unseen, overrides = {}) {
  const record = createWatch(
    {
      postId,
      url: `/profile/alice.test/post/${postId}`,
      authorDid: 'did:plc:alice',
      authorHandle: 'alice.test',
    },
    new Date(NOW_MS - 3600000).toISOString()
  );
  return { ...record, baselined: true, unseen, ...overrides };
}

const keys = (batch) => batch.replies.map((r) => r.rkey);

test('the TTL is 24 hours', () => {
  assert.equal(SEEN_BATCH_TTL_MS, 24 * 60 * 60 * 1000);
});

test('rkeyOfUri takes the record key of a post URI only', () => {
  assert.equal(rkeyOfUri('at://did:plc:bob/app.bsky.feed.post/3abc'), '3abc');
  assert.equal(rkeyOfUri('at://did:plc:bob/app.bsky.feed.like/3abc'), null);
  assert.equal(rkeyOfUri(''), null);
  assert.equal(rkeyOfUri(undefined), null);
});

test('batchFromReplies keeps each reply once, oldest first, with its time', () => {
  // Out of order, and r2 twice
  const batch = batchFromReplies([reply(3), reply(1), reply(2), reply(2)], NOW);
  assert.equal(batch.at, NOW);
  assert.deepEqual(keys(batch), ['r1', 'r2', 'r3']);
  assert.deepEqual(batch.replies[0], {
    rkey: 'r1',
    uri: reply(1).uri,
    indexedAt: reply(1).indexedAt,
  });
});

test('batchFromReplies falls back to the URI for the rkey and drops unusable entries', () => {
  const { rkey, ...noRkey } = reply(1);
  assert.equal(rkey, 'r1');
  const batch = batchFromReplies([noRkey, { text: 'no uri' }, null], NOW);
  assert.deepEqual(keys(batch), ['r1']);
  assert.equal(batchFromReplies([], NOW), null);
  assert.equal(batchFromReplies(undefined, NOW), null);
});

test('batchFromReplies keeps the newest MAX_BATCH_REPLIES', () => {
  const many = Array.from({ length: MAX_BATCH_REPLIES + 5 }, (_, i) => reply(i, 1000 - i));
  const batch = batchFromReplies(many, NOW);
  assert.equal(batch.replies.length, MAX_BATCH_REPLIES);
  assert.equal(batch.replies[0].rkey, 'r5');
});

test('a batch expires after SEEN_BATCH_TTL_MS', () => {
  const batch = batchFromReplies([reply(1)], NOW);
  assert.equal(isActiveBatch(batch, NOW_MS), true);
  assert.equal(isActiveBatch(batch, NOW_MS + 30 * MINUTE), true, 'well past the old 30 minutes');
  assert.equal(isActiveBatch(batch, NOW_MS + SEEN_BATCH_TTL_MS - 1), true);
  assert.equal(isActiveBatch(batch, NOW_MS + SEEN_BATCH_TTL_MS), false);
  assert.equal(isActiveBatch({ at: NOW, replies: [] }, NOW_MS), false);
  assert.equal(isActiveBatch({ at: 'soon', replies: [{}] }, NOW_MS), false);
  assert.equal(isActiveBatch({ at: NOW_MS, replies: [{}] }, NOW_MS), false, 'at is an ISO time');
  // A batch dated ahead of now (the clock went back) counts within the TTL, not past it
  assert.equal(isActiveBatch({ ...batch, at: iso(NOW_MS + MINUTE) }, NOW_MS), true);
  assert.equal(isActiveBatch({ ...batch, at: iso(NOW_MS + SEEN_BATCH_TTL_MS) }, NOW_MS), false);
});

test('normalizeSeenBatch drops bad shapes and cleans up the rest', () => {
  for (const bad of [
    undefined,
    null,
    'x',
    [],
    {},
    { at: 'nope', replies: [reply(1)] },
    { at: NOW_MS, replies: [reply(1)] },
    { at: NOW },
    { at: NOW, replies: 'r1' },
    { at: NOW, replies: [] },
    { at: NOW, replies: [null, 3, 'r1', { uri: 'at://x/app.bsky.feed.like/1' }] },
  ]) {
    assert.equal(normalizeSeenBatch(bad), null, JSON.stringify(bad));
  }
  const cleaned = normalizeSeenBatch({
    at: '2026-12-01T12:00:00Z',
    extra: true,
    replies: [{ ...reply(2), text: 'dropped' }, { uri: reply(1).uri, indexedAt: 5 }, null],
  });
  assert.deepEqual(cleaned, {
    at: NOW,
    replies: [
      { rkey: 'r1', uri: reply(1).uri, indexedAt: '' },
      { rkey: 'r2', uri: reply(2).uri, indexedAt: reply(2).indexedAt },
    ],
  });
});

test('mergeSeenBatch: the later batch wins; a copy without one never wins', () => {
  const older = watched('p1', [], { seenBatch: batchFromReplies([reply(1)], iso(NOW_MS - 5000)) });
  const newer = watched('p1', [], { seenBatch: batchFromReplies([reply(2)], NOW) });
  const none = watched('p1', []);
  assert.deepEqual(keys(mergeSeenBatch([older, newer], older)), ['r2']);
  assert.deepEqual(keys(mergeSeenBatch([newer, older], newer)), ['r2']);
  assert.deepEqual(keys(mergeSeenBatch([none, older], none)), ['r1']);
  assert.equal(mergeSeenBatch([none, none], none), null);
  // A tie goes to the copy updated last
  const tieA = watched('p1', [], { seenBatch: batchFromReplies([reply(3)], NOW) });
  assert.deepEqual(keys(mergeSeenBatch([newer, tieA], tieA)), ['r3']);
  assert.deepEqual(keys(mergeSeenBatch([newer, tieA], newer)), ['r2']);
  // A bad batch counts as none
  const bad = watched('p1', [], { seenBatch: { at: iso(NOW_MS + MINUTE), replies: 'x' } });
  assert.deepEqual(keys(mergeSeenBatch([bad, older], bad)), ['r1']);
});

test('activeBatches lists the live, unexpired batches of a watch map', () => {
  const map = {
    p1: watched('p1', [], { seenBatch: batchFromReplies([reply(1)], NOW) }),
    p2: watched('p2', [], {
      seenBatch: batchFromReplies([reply(2)], iso(NOW_MS - SEEN_BATCH_TTL_MS)),
    }),
    p3: watched('p3', [], { seenBatch: { at: NOW, replies: 'bad' } }),
    p4: watched('p4', []),
    p5: removeWatch(watched('p5', [], { seenBatch: batchFromReplies([reply(5)], NOW) }), NOW),
  };
  assert.deepEqual(Object.keys(activeBatches(map, NOW_MS)), ['p1']);
  assert.deepEqual(activeBatches(null, NOW_MS), {});
});

test("batchesForPage finds the watched post's batch, and the one holding a reply page", () => {
  const batches = {
    p1: batchFromReplies([reply(1), reply(2)], NOW),
    p2: batchFromReplies([reply(3)], NOW),
  };
  assert.deepEqual(batchesForPage(batches, 'p1'), [batches.p1]);
  assert.deepEqual(batchesForPage(batches, 'r3'), [batches.p2]);
  assert.deepEqual(batchesForPage(batches, 'other'), []);
  assert.deepEqual(batchesForPage(batches, null), []);
});

test('newReplyKeys lists the rkeys oldest first, once each', () => {
  const a = batchFromReplies([reply(2), reply(4)], NOW);
  const b = batchFromReplies([reply(1), reply(2)], NOW);
  assert.deepEqual(newReplyKeys([a, b]), ['r1', 'r2', 'r4']);
  assert.deepEqual(newReplyKeys([]), []);
});

test('removeLegacySeenBatches deletes the old localStorage key and survives no storage', () => {
  const removed = [];
  removeLegacySeenBatches(() => ({ removeItem: (key) => removed.push(key) }));
  assert.deepEqual(removed, [LEGACY_SEEN_BATCHES_KEY]);
  assert.equal(LEGACY_SEEN_BATCHES_KEY, 'bluesky_navigator_watch_seen_batches');
  removeLegacySeenBatches(() => undefined);
  removeLegacySeenBatches(() => {
    throw new Error('SecurityError');
  });
});

// Watch records

test('markWatchSeen keeps the unseen replies as the record batch', () => {
  const seen = markWatchSeen(watched('p1', [reply(3), reply(1), reply(2)]), NOW);
  assert.deepEqual(seen.unseen, []);
  assert.equal(seen.seenBatch.at, NOW);
  assert.deepEqual(keys(seen.seenBatch), ['r1', 'r2', 'r3']);
});

test('markWatchSeen with no unseen replies keeps the batch there is', () => {
  const first = markWatchSeen(watched('p1', [reply(1)]), iso(NOW_MS - MINUTE));
  // Only a repost unseen: the reply batch stays
  const withRepost = {
    ...first,
    reposts: { count: 1, known: [], unseen: [{ did: 'did:plc:carol', foundAt: NOW }] },
  };
  const again = markWatchSeen(withRepost, NOW);
  assert.deepEqual(again.seenBatch, first.seenBatch);
  assert.deepEqual(again.reposts.unseen, []);
});

test('a newer markSeen replaces the batch', () => {
  const first = markWatchSeen(watched('p1', [reply(1)]), iso(NOW_MS - MINUTE));
  const second = markWatchSeen({ ...first, unseen: [reply(2)] }, NOW);
  assert.deepEqual(keys(second.seenBatch), ['r2']);
});

test('mergeWatch: the copy marked seen last brings its batch, either way round', () => {
  const base = watched('p1', [reply(1), reply(2)]);
  const deviceA = markWatchSeen(base, iso(NOW_MS - MINUTE));
  const deviceB = markWatchSeen({ ...deviceA, unseen: [reply(3)] }, NOW);
  assert.deepEqual(keys(mergeWatch(deviceA, deviceB).seenBatch), ['r3']);
  assert.deepEqual(keys(mergeWatch(deviceB, deviceA).seenBatch), ['r3']);
});

test("mergeWatch: a copy without a batch (another device, an older version) doesn't drop it", () => {
  const seen = markWatchSeen(watched('p1', [reply(1)]), iso(NOW_MS - MINUTE));
  // The other device later found nothing new but wrote the record (newer updatedAt)
  const { seenBatch, ...withoutBatch } = { ...seen, updatedAt: NOW };
  assert.ok(seenBatch);
  const merged = mergeWatch(withoutBatch, seen);
  assert.deepEqual(merged.seenBatch, seen.seenBatch);
  assert.deepEqual(mergeWatch(seen, withoutBatch).seenBatch, seen.seenBatch);
  // Neither has one: none appears
  assert.equal('seenBatch' in mergeWatch(withoutBatch, withoutBatch), false);
});

test('second device: opening the thread there after sync keeps the batch', () => {
  const service = new WatchService();
  // Device B's storage after sync: unseen already empty, the batch from device A
  const fromA = markWatchSeen(watched('p1', [reply(1), reply(2)]), iso(NOW_MS - MINUTE));
  let stored = { p1: fromA };
  service.init({
    store: {
      load: () => stored,
      save: (map) => {
        stored = map;
        return map;
      },
      syncRemote: async () => null,
    },
    enabled: true,
    now: () => NOW_MS,
    visibility: { isHidden: () => false, onChange: () => () => {} },
  });
  service.markSeen('p1');
  assert.deepEqual(stored.p1.seenBatch, fromA.seenBatch);
  assert.deepEqual(keys(service.recentlySeenBatches().p1), ['r1', 'r2']);
});

test('stopping the watch drops its batch, and a merge with the tombstone keeps it gone', () => {
  const seen = markWatchSeen(watched('p1', [reply(1)]), iso(NOW_MS - MINUTE));
  const stopped = removeWatch(seen, NOW);
  assert.equal('seenBatch' in stopped, false);
  assert.equal('seenBatch' in mergeWatch(seen, stopped), false);
  assert.equal('seenBatch' in mergeWatch(stopped, seen), false);
});

test('turning replies off drops the batch', () => {
  const seen = markWatchSeen(watched('p1', [reply(1)]), iso(NOW_MS - MINUTE));
  const off = setWatchKinds(seen, { replies: false, reposts: true, quotes: false }, NOW);
  assert.equal('seenBatch' in off, false);
});

test('pruneWatches drops expired batches and keeps live ones', () => {
  const fresh = markWatchSeen(watched('p1', [reply(1)]), NOW);
  const old = markWatchSeen(watched('p2', [reply(2)]), NOW);
  const pruned = pruneWatches({ p1: fresh, p2: old }, NOW_MS + SEEN_BATCH_TTL_MS - 1);
  assert.ok(pruned.p1.seenBatch);
  const later = pruneWatches({ p1: fresh }, NOW_MS + SEEN_BATCH_TTL_MS);
  assert.equal('seenBatch' in later.p1, false);
  // Everything else about the record stays
  assert.equal(later.p1.postId, 'p1');
  assert.equal(later.p1.removedAt, null);
});

// Remote

test('the batch round-trips through the remote table', () => {
  const seen = markWatchSeen(watched('p1', [reply(2), reply(1)]), NOW);
  const { statements } = buildWatchUpsertStatements([seen]);
  const content = JSON.parse(statements[0].replace(/^UPSERT \S+ CONTENT /, '').replace(/;$/, ''));
  assert.deepEqual(content.seenBatch, seen.seenBatch);
  const parsed = parseWatchRows([{ id: 'watch:p1', ...content }]).p1;
  assert.deepEqual(parsed.seenBatch, seen.seenBatch);
  assert.deepEqual(parsed, seen);
});

test('parseWatchRows normalizes the batch time and drops bad batches', () => {
  const seen = markWatchSeen(watched('p1', [reply(1)]), NOW);
  // The server may hand back another datetime format
  const row = { ...seen, seenBatch: { ...seen.seenBatch, at: '2026-12-01T12:00:00Z' } };
  assert.equal(parseWatchRows([row]).p1.seenBatch.at, NOW);
  for (const bad of [null, 'x', [], { at: 'never', replies: [reply(1)] }, { at: NOW }]) {
    const parsed = parseWatchRows([{ ...seen, seenBatch: bad }]).p1;
    assert.equal('seenBatch' in parsed, false, JSON.stringify(bad));
    assert.deepEqual(parsed.unseen, []);
  }
});

test('records without a batch (older versions) parse and merge as before', () => {
  const old = watched('p1', [reply(1)]);
  const parsed = parseWatchRows([old]).p1;
  assert.equal('seenBatch' in parsed, false);
  assert.deepEqual(parsed, old);
  const merged = mergeWatch(old, parsed);
  assert.equal('seenBatch' in merged, false);
  assert.deepEqual(
    merged.unseen.map((r) => r.rkey),
    ['r1']
  );
});

// WatchService

function serviceWith(record, now = () => NOW_MS) {
  let stored = { [record.postId]: record };
  const store = {
    load: () => stored,
    save: (map) => {
      stored = map;
      return map;
    },
    syncRemote: async () => null,
  };
  const service = new WatchService();
  service.init({
    store,
    api: undefined,
    enabled: true,
    now,
    visibility: { isHidden: () => false, onChange: () => () => {} },
  });
  return { service, stored: () => stored };
}

test('markSeen keeps the unseen replies as the record batch before clearing them', () => {
  const { service, stored } = serviceWith(watched('p1', [reply(3), reply(1), reply(2)]));
  assert.deepEqual(service.recentlySeenBatches(), {});
  service.markSeen('p1');
  assert.equal(service.unseenCountFor('p1'), 0);
  const batches = service.recentlySeenBatches();
  assert.deepEqual(keys(batches.p1), ['r1', 'r2', 'r3']);
  // Saved with the record (so it syncs), not anywhere else
  assert.deepEqual(stored().p1.seenBatch, batches.p1);
  // Nothing unseen the second time: the batch stays as it was
  service.markSeen('p1');
  assert.deepEqual(service.recentlySeenBatches(), batches);
});

test('a kept batch is gone once it expires', () => {
  let now = NOW_MS;
  const { service } = serviceWith(watched('p1', [reply(1)]), () => now);
  service.markSeen('p1');
  assert.ok(service.recentlySeenBatches().p1);
  now += 23 * 60 * MINUTE;
  assert.ok(service.recentlySeenBatches().p1, 'still there 23 hours later');
  now = NOW_MS + SEEN_BATCH_TTL_MS;
  assert.deepEqual(service.recentlySeenBatches(), {});
});

test('markSeen with only reposts or quotes unseen keeps no batch', () => {
  const record = {
    ...watched('p1', []),
    reposts: { count: 1, known: [], unseen: [{ did: 'did:plc:carol', foundAt: 'x' }] },
  };
  const { service } = serviceWith(record);
  service.markSeen('p1');
  assert.deepEqual(service.recentlySeenBatches(), {});
});

test('unwatching drops the batch from recentlySeenBatches', () => {
  const { service } = serviceWith(watched('p1', [reply(1)]));
  service.markSeen('p1');
  assert.ok(service.recentlySeenBatches().p1);
  service.unwatch('p1');
  assert.deepEqual(service.recentlySeenBatches(), {});
});

test('postPathOfUri gives the app path of a post, or null', () => {
  assert.equal(
    postPathOfUri('at://did:plc:abc/app.bsky.feed.post/3k2a'),
    '/profile/did:plc:abc/post/3k2a'
  );
  assert.equal(postPathOfUri(''), null);
  assert.equal(postPathOfUri('at://did:plc:abc/app.bsky.feed.like/3k2a'), null);
});
