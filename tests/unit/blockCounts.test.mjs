import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCK_COUNT_MODES,
  BlockCounts,
  blockCountMatch,
  blockCountUrl,
  blockCountsNeeded,
  blockShare,
  followerCountUrl,
} from '../../src/blockCounts.js';

/** A fake request that answers from `answers(url)` once `release()` is called (or at once). */
function fakeRequest(answer, { held = false } = {}) {
  const calls = [];
  const waiting = [];
  const request = (url) => {
    calls.push(url);
    const response = typeof answer === 'function' ? answer(url) : answer;
    if (!held) return Promise.resolve(response);
    return new Promise((resolve) => waiting.push(() => resolve(response)));
  };
  const release = () => waiting.splice(0).forEach((go) => go());
  return { request, calls, release };
}

const ok = (total) => ({ status: 200, responseText: JSON.stringify({ total }) });

/** Silence console.warn for a test and count its calls. */
function captureWarnings(t) {
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  return warnings;
}

test('blockCountUrl asks Constellation for block records naming the DID', () => {
  const url = new URL(blockCountUrl('did:plc:abc'));
  assert.equal(url.origin + url.pathname, 'https://constellation.microcosm.blue/links/count');
  assert.equal(url.searchParams.get('target'), 'did:plc:abc');
  assert.equal(url.searchParams.get('collection'), 'app.bsky.graph.block');
  assert.equal(url.searchParams.get('path'), '.subject');
});

test('lookup caches the count until the TTL runs out', async () => {
  let now = 0;
  const { request, calls } = fakeRequest(ok(21439));
  const counts = new BlockCounts({ request, now: () => now, ttlMs: 1000 });
  assert.equal(counts.get('did:a'), undefined);
  assert.equal(await counts.lookup('did:a'), 21439);
  assert.equal(counts.get('did:a'), 21439);
  assert.equal(await counts.lookup('did:a'), 21439);
  assert.equal(calls.length, 1);
  now = 1000;
  assert.equal(counts.get('did:a'), undefined);
  await counts.lookup('did:a');
  assert.equal(calls.length, 2);
});

test('lookups for the same DID share one request', async () => {
  const { request, calls, release } = fakeRequest(ok(5), { held: true });
  const counts = new BlockCounts({ request });
  const both = Promise.all([counts.lookup('did:a'), counts.lookup('did:a')]);
  release();
  assert.deepEqual(await both, [5, 5]);
  assert.equal(calls.length, 1);
});

test('at most maxConcurrent requests run at once', async () => {
  const { request, calls, release } = fakeRequest(ok(1), { held: true });
  const counts = new BlockCounts({ request, maxConcurrent: 2 });
  const all = Promise.all(
    ['did:a', 'did:b', 'did:c', 'did:d', 'did:e'].map((d) => counts.lookup(d))
  );
  await Promise.resolve();
  assert.equal(calls.length, 2);
  while (calls.length < 5) {
    release();
    await new Promise((resolve) => setImmediate(resolve));
  }
  release();
  assert.deepEqual(await all, [1, 1, 1, 1, 1]);
});

test('a failure resolves to null, is cached for the failure TTL and warns once per run', async (t) => {
  const warnings = captureWarnings(t);
  let now = 0;
  let answer = { status: 404, responseText: '' };
  const counts = new BlockCounts({ request: async () => answer, now: () => now, failureTtlMs: 10 });
  assert.equal(await counts.lookup('did:a'), null);
  assert.equal(counts.get('did:a'), null);
  assert.equal(await counts.lookup('did:b'), null);
  answer = { status: 200, responseText: 'not json' };
  assert.equal(await counts.lookup('did:c'), null);
  answer = { status: 200, responseText: '{"other": 1}' };
  assert.equal(await counts.lookup('did:d'), null);
  assert.equal(warnings.length, 1);
  now = 10;
  assert.equal(counts.get('did:a'), undefined);
  // A success ends the run; the next failure warns again
  answer = ok(3);
  assert.equal(await counts.lookup('did:e'), 3);
  answer = { status: 404, responseText: '' };
  await counts.lookup('did:f');
  assert.equal(warnings.length, 2);
});

test('a 429, 5xx or network error pauses every lookup for the backoff time', async (t) => {
  captureWarnings(t);
  for (const status of [429, 503, 0]) {
    let now = 0;
    const calls = [];
    let answer = { status, responseText: '' };
    const request = async (url) => {
      calls.push(url);
      return answer;
    };
    const counts = new BlockCounts({ request, now: () => now, backoffMs: 100 });
    assert.equal(await counts.lookup('did:a'), null);
    assert.equal(await counts.lookup('did:b'), null);
    assert.equal(calls.length, 1, `status ${status}`);
    // Not cached while backing off, so it's asked again afterwards
    assert.equal(counts.get('did:b'), undefined);
    now = 100;
    answer = ok(7);
    assert.equal(await counts.lookup('did:b'), 7);
  }
});

test('a request that throws resolves to null', async () => {
  const counts = new BlockCounts({
    request: () => {
      throw new Error('boom');
    },
  });
  assert.equal(await counts.lookup('did:a'), null);
  assert.equal(await counts.lookup(''), null);
});

test('the cache drops the oldest entries past maxEntries', async () => {
  const counts = new BlockCounts({ request: async () => ok(1), maxEntries: 2 });
  for (const did of ['did:a', 'did:b', 'did:c']) await counts.lookup(did);
  assert.equal(counts.get('did:a'), undefined);
  assert.equal(counts.get('did:c'), 1);
});

const COUNT = {
  mode: BLOCK_COUNT_MODES.count,
  threshold: 1000,
  shareThreshold: 20,
  minBlocks: 100,
};
const SHARE = { ...COUNT, mode: BLOCK_COUNT_MODES.share };

/** A request answering block and follower counts from `{did: [blocks, followers]}`. */
function countsRequest(table) {
  const calls = [];
  const request = async (url) => {
    calls.push(url);
    const params = new URL(url).searchParams;
    const [blocks, followers] = table[params.get('target')];
    const follow = params.get('collection') === 'app.bsky.graph.follow';
    return ok(follow ? followers : blocks);
  };
  return { request, calls };
}

const isFollowerUrl = (url) =>
  new URL(url).searchParams.get('collection') === 'app.bsky.graph.follow';

test('followerCountUrl asks Constellation for follow records naming the DID', () => {
  const url = new URL(followerCountUrl('did:plc:abc'));
  assert.equal(url.origin + url.pathname, 'https://constellation.microcosm.blue/links/count');
  assert.equal(url.searchParams.get('target'), 'did:plc:abc');
  assert.equal(url.searchParams.get('collection'), 'app.bsky.graph.follow');
  assert.equal(url.searchParams.get('path'), '.subject');
});

test('blockShare is blocks / (blocks + followers)', () => {
  // The real counts for nytimes.com on 2026-12-08
  assert.equal(Math.round(blockShare(21439, 416340) * 100), 5);
  assert.equal(blockShare(1, 3), 0.25);
  assert.equal(blockShare(5, 0), 1);
  assert.equal(blockShare(0, 0), null);
  assert.equal(blockShare(5, null), null);
  assert.equal(blockShare(undefined, 5), null);
});

test('blockCountMatch in count mode compares blocks with the threshold', () => {
  assert.deepEqual(blockCountMatch(1000, undefined, COUNT), {
    blocks: 1000,
    followers: null,
    share: null,
  });
  assert.equal(blockCountMatch(999, 1, COUNT), null);
  assert.equal(blockCountMatch(null, 1, COUNT), null);
  assert.equal(blockCountMatch(undefined, 1, COUNT), null);
});

test('blockCountMatch in share mode compares the share with the percentage', () => {
  // 25 of 100: 25%
  assert.deepEqual(blockCountMatch(250, 750, SHARE), { blocks: 250, followers: 750, share: 0.25 });
  // Exactly the threshold counts
  assert.equal(blockCountMatch(200, 800, SHARE)?.share, 0.2);
  // 19.9%
  assert.equal(blockCountMatch(199, 801, SHARE), null);
  // A big account blocked many times but mostly followed: 5%
  assert.equal(blockCountMatch(21439, 416340, SHARE), null);
  // The follower count isn't known (or failed)
  assert.equal(blockCountMatch(500, undefined, SHARE), null);
  assert.equal(blockCountMatch(500, null, SHARE), null);
});

test('blockCountMatch in share mode ignores authors under the minimum blocks', () => {
  // 99 blocks, no followers: a 100% share, but under the floor
  assert.equal(blockCountMatch(99, 0, SHARE), null);
  assert.equal(blockCountMatch(100, 0, SHARE)?.share, 1);
  assert.equal(blockCountMatch(99, 0, { ...SHARE, minBlocks: 0 })?.share, 1);
});

test('blockCountsNeeded asks for followers only in share mode at or over the floor', () => {
  assert.equal(blockCountsNeeded(undefined, undefined, COUNT), true);
  assert.equal(blockCountsNeeded(5000, undefined, COUNT), false);
  assert.equal(blockCountsNeeded(undefined, undefined, SHARE), true);
  assert.equal(blockCountsNeeded(5000, undefined, SHARE), true);
  assert.equal(blockCountsNeeded(5000, 10, SHARE), false);
  assert.equal(blockCountsNeeded(5000, null, SHARE), false);
  assert.equal(blockCountsNeeded(99, undefined, SHARE), false);
  assert.equal(blockCountsNeeded(null, undefined, SHARE), false);
});

test('lookupFor in count mode never asks for followers', async () => {
  const { request, calls } = countsRequest({ 'did:a': [5000, 10] });
  const counts = new BlockCounts({ request });
  assert.deepEqual(await counts.lookupFor('did:a', COUNT), { blocks: 5000, followers: undefined });
  assert.equal(calls.length, 1);
  assert.equal(calls.filter(isFollowerUrl).length, 0);
});

test('lookupFor in share mode asks for followers too, and caches both under the DID', async () => {
  const { request, calls } = countsRequest({ 'did:a': [4356, 13068] });
  const counts = new BlockCounts({ request });
  assert.deepEqual(await counts.lookupFor('did:a', SHARE), { blocks: 4356, followers: 13068 });
  assert.equal(calls.length, 2);
  assert.equal(counts.get('did:a'), 4356);
  assert.equal(counts.getFollowers('did:a'), 13068);
  assert.equal(counts.cache.size, 1);
  // Both cached: no more requests
  await counts.lookupFor('did:a', SHARE);
  assert.equal(calls.length, 2);
});

test('lookupFor in share mode skips the follower request under the minimum blocks', async () => {
  const { request, calls } = countsRequest({ 'did:a': [99, 0] });
  const counts = new BlockCounts({ request });
  assert.deepEqual(await counts.lookupFor('did:a', SHARE), { blocks: 99, followers: undefined });
  assert.equal(calls.length, 1);
  assert.equal(calls.filter(isFollowerUrl).length, 0);
});

test('lookupFor after a count-mode lookup only adds the follower request', async () => {
  const { request, calls } = countsRequest({ 'did:a': [500, 500] });
  const counts = new BlockCounts({ request });
  await counts.lookupFor('did:a', COUNT);
  await counts.lookupFor('did:a', SHARE);
  assert.equal(calls.length, 2);
  assert.ok(isFollowerUrl(calls[1]));
});

test('follower requests share the queue, dedupe and backoff with block requests', async (t) => {
  captureWarnings(t);
  const { request, calls, release } = fakeRequest(ok(1), { held: true });
  const counts = new BlockCounts({ request, maxConcurrent: 1 });
  const both = Promise.all([
    counts.lookup('did:a'),
    counts.lookupFollowers('did:a'),
    counts.lookupFollowers('did:a'),
  ]);
  await Promise.resolve();
  // One at a time: the follower request waits for the block one
  assert.equal(calls.length, 1);
  while (calls.length < 2) {
    release();
    await new Promise((resolve) => setImmediate(resolve));
  }
  release();
  assert.deepEqual(await both, [1, 1, 1]);
  assert.equal(calls.length, 2);

  // A 429 on a follower request pauses block requests too
  let now = 0;
  let answer = { status: 429, responseText: '' };
  const seen = [];
  const paused = new BlockCounts({
    request: async (url) => {
      seen.push(url);
      return answer;
    },
    now: () => now,
    backoffMs: 100,
  });
  assert.equal(await paused.lookupFollowers('did:a'), null);
  assert.equal(await paused.lookup('did:b'), null);
  assert.equal(seen.length, 1);
  now = 100;
  answer = ok(2);
  assert.equal(await paused.lookup('did:b'), 2);
});

test('a block count and a follower count expire on their own', async () => {
  let now = 0;
  const { request } = countsRequest({ 'did:a': [500, 500] });
  const counts = new BlockCounts({ request, now: () => now, ttlMs: 100 });
  await counts.lookup('did:a');
  now = 50;
  await counts.lookupFollowers('did:a');
  now = 100;
  assert.equal(counts.get('did:a'), undefined);
  assert.equal(counts.getFollowers('did:a'), 500);
  now = 150;
  assert.equal(counts.getFollowers('did:a'), undefined);
  assert.equal(counts.cache.size, 0);
});
