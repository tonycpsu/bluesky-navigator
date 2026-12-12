import test from 'node:test';
import assert from 'node:assert/strict';
import { ProfileFollowerCounts } from '../../src/profileFollowerCounts.js';
import { blockCountTitle } from '../../src/blockCounts.js';

const API = {};

/** Timers that run only when `tick()` is called. */
function fakeTimers() {
  let next = 1;
  const timers = new Map();
  return {
    setTimer: (fn, ms) => {
      const id = next++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
    pending: () => [...timers.values()],
    tick: () => {
      const due = [...timers.values()];
      timers.clear();
      due.forEach(({ fn }) => fn());
    },
  };
}

/** A fetch that answers `count(did)` for every DID (undefined leaves the DID out). */
function fakeFetch(count = () => 100) {
  const calls = [];
  const fetch = async (dids, api) => {
    calls.push({ dids: [...dids], api });
    return new Map(dids.flatMap((did) => (count(did) === undefined ? [] : [[did, count(did)]])));
  };
  return { fetch, calls };
}

/** Silence console.warn for a test and count its calls. */
function captureWarnings(t) {
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  return warnings;
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('DIDs asked for within the window go out in one request', async () => {
  const timers = fakeTimers();
  const { fetch, calls } = fakeFetch((did) => did.length);
  const counts = new ProfileFollowerCounts({ fetch, ...timers });
  const a = counts.lookup('did:a', API);
  const b = counts.lookup('did:bb', API);
  assert.equal(calls.length, 0);
  assert.deepEqual(
    timers.pending().map((timer) => timer.ms),
    [200]
  );
  timers.tick();
  assert.deepEqual(await Promise.all([a, b]), [5, 6]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].dids, ['did:a', 'did:bb']);
  assert.equal(calls[0].api, API);
});

test('at most 25 DIDs per request: the 25th sends a batch at once', async () => {
  const timers = fakeTimers();
  const { fetch, calls } = fakeFetch();
  const counts = new ProfileFollowerCounts({ fetch, ...timers });
  const lookups = Array.from({ length: 30 }, (_, i) => counts.lookup(`did:${i}`, API));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].dids.length, 25);
  // The other 5 wait for their own window
  assert.equal(timers.pending().length, 1);
  timers.tick();
  await Promise.all(lookups);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].dids.length, 5);
});

test('lookups for the same DID share one request', async () => {
  const timers = fakeTimers();
  const { fetch, calls } = fakeFetch(() => 7);
  const counts = new ProfileFollowerCounts({ fetch, ...timers });
  const first = counts.lookup('did:a', API);
  const second = counts.lookup('did:a', API);
  assert.equal(first, second);
  timers.tick();
  assert.equal(await first, 7);
  assert.deepEqual(calls[0].dids, ['did:a']);
});

test('a count is cached until the TTL runs out', async () => {
  let now = 0;
  const timers = fakeTimers();
  const { fetch, calls } = fakeFetch(() => 44740);
  const counts = new ProfileFollowerCounts({ fetch, ...timers, now: () => now, ttlMs: 1000 });
  assert.equal(counts.get('did:a'), undefined);
  const lookup = counts.lookup('did:a', API);
  timers.tick();
  assert.equal(await lookup, 44740);
  assert.equal(counts.get('did:a'), 44740);
  assert.equal(await counts.lookup('did:a', API), 44740);
  assert.equal(calls.length, 1);
  now = 1000;
  assert.equal(counts.get('did:a'), undefined);
  counts.lookup('did:a', API);
  timers.tick();
  await settle();
  assert.equal(calls.length, 2);
});

test('an account the API leaves out is cached as null for the failure TTL', async () => {
  let now = 0;
  const timers = fakeTimers();
  const { fetch, calls } = fakeFetch((did) => (did === 'did:gone' ? undefined : 3));
  const counts = new ProfileFollowerCounts({
    fetch,
    ...timers,
    now: () => now,
    failureTtlMs: 100,
  });
  const lookups = [counts.lookup('did:gone', API), counts.lookup('did:here', API)];
  timers.tick();
  assert.deepEqual(await Promise.all(lookups), [null, 3]);
  assert.equal(counts.get('did:gone'), null);
  now = 100;
  assert.equal(counts.get('did:gone'), undefined);
  assert.equal(counts.get('did:here'), 3);
  assert.equal(calls.length, 1);
});

test('a failed request resolves to null without throwing and warns once per run', async (t) => {
  const warnings = captureWarnings(t);
  let now = 0;
  let fail = true;
  const timers = fakeTimers();
  const fetch = async (dids) => {
    if (fail) throw new Error('Not logged in to Bluesky API');
    return new Map(dids.map((did) => [did, 1]));
  };
  const counts = new ProfileFollowerCounts({
    fetch,
    ...timers,
    now: () => now,
    failureTtlMs: 10,
  });
  const lookups = [counts.lookup('did:a', API), counts.lookup('did:b', API)];
  timers.tick();
  assert.deepEqual(await Promise.all(lookups), [null, null]);
  assert.equal(counts.get('did:a'), null);
  // Cached: no new request (and no new warning) until the failure TTL runs out
  assert.equal(await counts.lookup('did:a', API), null);
  const another = counts.lookup('did:c', API);
  timers.tick();
  assert.equal(await another, null);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Not logged in/);
  // A success ends the run; the next failure warns again
  now = 10;
  fail = false;
  const ok = counts.lookup('did:a', API);
  timers.tick();
  assert.equal(await ok, 1);
  fail = true;
  const again = counts.lookup('did:d', API);
  timers.tick();
  assert.equal(await again, null);
  assert.equal(warnings.length, 2);
});

test('a fetch that throws synchronously or answers nothing still resolves', async (t) => {
  captureWarnings(t);
  const timers = fakeTimers();
  const counts = new ProfileFollowerCounts({
    fetch: () => {
      throw new Error('boom');
    },
    ...timers,
  });
  const lookup = counts.lookup('did:a', API);
  timers.tick();
  assert.equal(await lookup, null);
  const empty = new ProfileFollowerCounts({ fetch: async () => undefined, ...timers });
  const none = empty.lookup('did:a', API);
  timers.tick();
  assert.equal(await none, null);
});

test('without an API or a DID nothing is asked', async () => {
  const timers = fakeTimers();
  const { fetch, calls } = fakeFetch();
  const counts = new ProfileFollowerCounts({ fetch, ...timers });
  assert.equal(await counts.lookup('did:a', null), null);
  assert.equal(await counts.lookup('', API), null);
  assert.equal(timers.pending().length, 0);
  assert.equal(calls.length, 0);
  assert.equal(counts.get('did:a'), undefined);
});

test('blockCountTitle gives the count, the share and the share using all followers', () => {
  assert.equal(blockCountTitle(21439, null), 'Blocked by 21,439 accounts');
  assert.equal(blockCountTitle(6108, 0.2382), 'Blocked by 6,108 accounts · 24% block share');
  assert.equal(blockCountTitle(6108, 0.2382, null), 'Blocked by 6,108 accounts · 24% block share');
  assert.equal(
    blockCountTitle(6108, 0.2382, 44740),
    'Blocked by 6,108 accounts · 24% block share (12% using all 44,740 followers)'
  );
  // Count mode never adds it
  assert.equal(blockCountTitle(6108, null, 44740), 'Blocked by 6,108 accounts');
});
