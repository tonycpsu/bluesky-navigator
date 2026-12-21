import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_SEEN_BATCHES,
  MemorySeenBatchStore,
  SEEN_BATCHES_KEY,
  SEEN_BATCH_TTL_MS,
  batchFromReplies,
  batchesForPage,
  isActiveBatch,
  newReplyKeys,
  pruneBatches,
  putBatch,
  rkeyOfUri,
  StorageSeenBatchStore,
} from '../../src/watch/seenBatch.js';
import { WatchService } from '../../src/watch/WatchService.js';
import { createWatch } from '../../src/watch/watchRecords.js';

const NOW_MS = Date.parse('2026-12-01T12:00:00.000Z');

function reply(n, minutesAgo = 10 - n) {
  return {
    uri: `at://did:plc:bob/app.bsky.feed.post/r${n}`,
    rkey: `r${n}`,
    authorDid: 'did:plc:bob',
    authorHandle: 'bob.test',
    text: `reply ${n}`,
    indexedAt: new Date(NOW_MS - minutesAgo * 60000).toISOString(),
  };
}

test('rkeyOfUri takes the record key of a post URI only', () => {
  assert.equal(rkeyOfUri('at://did:plc:bob/app.bsky.feed.post/3abc'), '3abc');
  assert.equal(rkeyOfUri('at://did:plc:bob/app.bsky.feed.like/3abc'), null);
  assert.equal(rkeyOfUri(''), null);
  assert.equal(rkeyOfUri(undefined), null);
});

test('batchFromReplies keeps each reply once, oldest first, with its time', () => {
  // Out of order, and r2 twice
  const batch = batchFromReplies([reply(3), reply(1), reply(2), reply(2)], NOW_MS);
  assert.equal(batch.at, NOW_MS);
  assert.deepEqual(
    batch.replies.map((r) => r.rkey),
    ['r1', 'r2', 'r3']
  );
  assert.equal(batch.replies[0].uri, reply(1).uri);
});

test('batchFromReplies falls back to the URI for the rkey and drops unusable entries', () => {
  const { rkey, ...noRkey } = reply(1);
  assert.equal(rkey, 'r1');
  const batch = batchFromReplies([noRkey, { text: 'no uri' }, null], NOW_MS);
  assert.deepEqual(
    batch.replies.map((r) => r.rkey),
    ['r1']
  );
  assert.equal(batchFromReplies([], NOW_MS), null);
  assert.equal(batchFromReplies(undefined, NOW_MS), null);
});

test('a batch expires after SEEN_BATCH_TTL_MS', () => {
  const batch = batchFromReplies([reply(1)], NOW_MS);
  assert.equal(isActiveBatch(batch, NOW_MS), true);
  assert.equal(isActiveBatch(batch, NOW_MS + SEEN_BATCH_TTL_MS - 1), true);
  assert.equal(isActiveBatch(batch, NOW_MS + SEEN_BATCH_TTL_MS), false);
  assert.equal(isActiveBatch({ at: NOW_MS, replies: [] }, NOW_MS), false);
  assert.equal(isActiveBatch({ at: 'soon', replies: [{}] }, NOW_MS), false);
  // A batch dated ahead of now (the clock went back) counts within the TTL, not past it
  assert.equal(isActiveBatch({ ...batch, at: NOW_MS + 60000 }, NOW_MS), true);
  assert.equal(isActiveBatch({ ...batch, at: NOW_MS + SEEN_BATCH_TTL_MS }, NOW_MS), false);
});

test('putBatch replaces the post batch, drops expired ones and keeps the newest', () => {
  const old = { at: NOW_MS - SEEN_BATCH_TTL_MS - 1, replies: [{ rkey: 'x' }] };
  let batches = { stale: old, p1: batchFromReplies([reply(1)], NOW_MS - 1000) };
  batches = putBatch(batches, 'p1', batchFromReplies([reply(2)], NOW_MS), NOW_MS);
  assert.deepEqual(Object.keys(batches), ['p1']);
  assert.deepEqual(
    batches.p1.replies.map((r) => r.rkey),
    ['r2']
  );
  // null adds nothing
  assert.deepEqual(putBatch(batches, 'p2', null, NOW_MS), batches);

  const many = {};
  for (let i = 0; i < MAX_SEEN_BATCHES + 5; i++) {
    many[`p${i}`] = { at: NOW_MS - i, replies: [{ rkey: `r${i}` }] };
  }
  const pruned = pruneBatches(many, NOW_MS);
  assert.equal(Object.keys(pruned).length, MAX_SEEN_BATCHES);
  assert.ok(pruned.p0);
  assert.equal(pruned[`p${MAX_SEEN_BATCHES}`], undefined);
  assert.deepEqual(pruneBatches(null, NOW_MS), {});
});

test("batchesForPage finds the watched post's batch, and the one holding a reply page", () => {
  const batches = {
    p1: batchFromReplies([reply(1), reply(2)], NOW_MS),
    p2: batchFromReplies([reply(3)], NOW_MS),
  };
  assert.deepEqual(batchesForPage(batches, 'p1'), [batches.p1]);
  assert.deepEqual(batchesForPage(batches, 'r3'), [batches.p2]);
  assert.deepEqual(batchesForPage(batches, 'other'), []);
  assert.deepEqual(batchesForPage(batches, null), []);
});

test('newReplyKeys lists the rkeys oldest first, once each', () => {
  const a = batchFromReplies([reply(2), reply(4)], NOW_MS);
  const b = batchFromReplies([reply(1), reply(2)], NOW_MS);
  assert.deepEqual(newReplyKeys([a, b]), ['r1', 'r2', 'r4']);
  assert.deepEqual(newReplyKeys([]), []);
});

test('StorageSeenBatchStore round-trips through one storage item and ignores bad values', () => {
  const values = {};
  const store = new StorageSeenBatchStore({
    getItem: (key) => (key in values ? values[key] : null),
    setItem: (key, value) => {
      values[key] = value;
    },
  });
  assert.deepEqual(store.load(), {});
  const batches = { p1: batchFromReplies([reply(1)], NOW_MS) };
  store.save(batches);
  assert.equal(typeof values[SEEN_BATCHES_KEY], 'string');
  assert.deepEqual(store.load(), batches);
  values[SEEN_BATCHES_KEY] = '{not json';
  assert.deepEqual(store.load(), {});
  values[SEEN_BATCHES_KEY] = JSON.stringify({ version: 99, batches });
  assert.deepEqual(store.load(), {});
});

// WatchService: markSeen keeps the replies it clears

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
  const seenBatches = new MemorySeenBatchStore();
  const service = new WatchService();
  service.init({
    store,
    api: undefined,
    enabled: true,
    now,
    seenBatches,
    visibility: { isHidden: () => false, onChange: () => () => {} },
  });
  return { service, seenBatches };
}

function watched(postId, unseen) {
  const record = createWatch(
    {
      postId,
      url: `/profile/alice.test/post/${postId}`,
      authorDid: 'did:plc:alice',
      authorHandle: 'alice.test',
    },
    new Date(NOW_MS - 3600000).toISOString()
  );
  return { ...record, baselined: true, unseen };
}

test('markSeen keeps the unseen replies as a batch before clearing them', () => {
  const { service } = serviceWith(watched('p1', [reply(3), reply(1), reply(2)]));
  assert.deepEqual(service.recentlySeenBatches(), {});
  service.markSeen('p1');
  assert.equal(service.unseenCountFor('p1'), 0);
  const batches = service.recentlySeenBatches();
  assert.deepEqual(
    batches.p1.replies.map((r) => r.rkey),
    ['r1', 'r2', 'r3']
  );
  // Nothing unseen the second time: the batch stays as it was
  service.markSeen('p1');
  assert.deepEqual(service.recentlySeenBatches(), batches);
});

test('a kept batch is gone once it expires', () => {
  let now = NOW_MS;
  const { service } = serviceWith(watched('p1', [reply(1)]), () => now);
  service.markSeen('p1');
  assert.ok(service.recentlySeenBatches().p1);
  now += SEEN_BATCH_TTL_MS;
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

test('a failing batch store never stops markSeen', () => {
  const { service } = serviceWith(watched('p1', [reply(1)]));
  service.seenBatches = {
    load: () => {
      throw new Error('storage gone');
    },
    save: () => {},
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    service.markSeen('p1');
  } finally {
    console.warn = warn;
  }
  assert.equal(service.unseenCountFor('p1'), 0);
  assert.deepEqual(service.recentlySeenBatches(), {});
});
