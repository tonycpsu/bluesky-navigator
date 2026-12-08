import test from 'node:test';
import assert from 'node:assert/strict';
import { BlockCounts, blockCountUrl } from '../../src/blockCounts.js';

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
