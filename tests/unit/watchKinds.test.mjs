// Per-watch kinds (what a watch reports: replies, reposts, quotes): resolving them with the
// fallback to the global settings, changing them, merging copies, remote rows, the poller's
// requests and the service's results.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultKinds,
  hasAnyKind,
  mergeKinds,
  resolveKinds,
  storedKinds,
} from '../../src/watch/watchKinds.js';
import {
  applyCheck,
  changedIds,
  createWatch,
  mergeWatch,
  removeWatch,
  setWatchKinds,
} from '../../src/watch/watchRecords.js';
import { WatchPoller } from '../../src/watch/WatchPoller.js';
import { WatchService } from '../../src/watch/WatchService.js';
import { parseWatchRows } from '../../src/watch/watchRemote.js';

const NOW = '2026-06-01T12:00:00.000Z';
const minutes = (n) => new Date(Date.parse(NOW) + n * 60000).toISOString();
const POST_URI = 'at://did:plc:owner/app.bsky.feed.post/p1';
const ALL_OFF = { reposts: false, quotes: false };
const ALL_ON = { reposts: true, quotes: true };

const INFO = {
  postId: 'p1',
  url: '/profile/owner.test/post/p1',
  authorDid: 'did:plc:owner',
  authorHandle: 'owner.test',
  snippet: 'the post',
};

const reply = (n, at = minutes(n), did = 'did:plc:bob') => ({
  uri: `at://${did}/app.bsky.feed.post/r${n}`,
  rkey: `r${n}`,
  authorDid: did,
  authorHandle: 'bob.test',
  authorName: 'Bob',
  authorAvatar: '',
  text: `reply ${n}`,
  indexedAt: at,
});

const profile = (name) => ({ did: `did:plc:${name}`, handle: `${name}.test`, displayName: name });

/** A baselined watch record; `kinds` stored when given. */
function record(overrides = {}, kinds) {
  return { ...createWatch(INFO, NOW, kinds), baselined: true, ...overrides };
}

// ----- resolving -----

test('defaultKinds: replies always, reposts and quotes from the settings', () => {
  assert.deepEqual(defaultKinds(ALL_OFF), { replies: true, reposts: false, quotes: false });
  assert.deepEqual(defaultKinds({ reposts: true }), {
    replies: true,
    reposts: true,
    quotes: false,
  });
  assert.deepEqual(defaultKinds(undefined), { replies: true, reposts: false, quotes: false });
});

test('resolveKinds: a record without kinds follows the settings; one with kinds uses its own', () => {
  const old = record();
  assert.equal('kinds' in old, false);
  assert.deepEqual(resolveKinds(old, ALL_ON), { replies: true, reposts: true, quotes: true });
  assert.deepEqual(resolveKinds(old, ALL_OFF), { replies: true, reposts: false, quotes: false });

  const own = record({}, { replies: false, reposts: true, quotes: false });
  assert.deepEqual(resolveKinds(own, ALL_OFF), { replies: false, reposts: true, quotes: false });
  assert.deepEqual(resolveKinds(own, ALL_ON), { replies: false, reposts: true, quotes: false });
  assert.deepEqual(resolveKinds(undefined, ALL_ON), defaultKinds(ALL_ON));
});

test('storedKinds tolerates bad shapes (remote sync): unusable kinds fall back', () => {
  assert.equal(storedKinds({ kinds: null }), null);
  assert.equal(storedKinds({ kinds: [] }), null);
  assert.equal(storedKinds({ kinds: 'yes' }), null);
  assert.equal(storedKinds({ kinds: {} }), null);
  // Partial: replies default on, the others off
  assert.deepEqual(storedKinds({ kinds: { reposts: true } }), {
    replies: true,
    reposts: true,
    quotes: false,
  });
  assert.equal(hasAnyKind({ replies: false, reposts: false, quotes: false }), false);
  assert.equal(hasAnyKind({ quotes: true }), true);
});

test('createWatch stores the kinds it was given, with kindsUpdatedAt', () => {
  const r = createWatch(INFO, NOW, { replies: true, reposts: true, quotes: false });
  assert.deepEqual(r.kinds, { replies: true, reposts: true, quotes: false });
  assert.equal(r.kindsUpdatedAt, NOW);
  assert.equal('kinds' in createWatch(INFO, NOW), false);
});

// ----- changing -----

test('setWatchKinds: turning reposts off drops their baseline and unseen; replies off drops unseen replies', () => {
  const r = record(
    {
      unseen: [reply(1)],
      known: [reply(1).uri],
      reposts: { count: 2, known: ['did:plc:a'], unseen: [{ did: 'did:plc:b', foundAt: NOW }] },
      quotes: { count: 0, known: [], knownBefore: null, unseen: [] },
    },
    { replies: true, reposts: true, quotes: true }
  );
  const next = setWatchKinds(r, { replies: false, reposts: false, quotes: true }, minutes(5));
  assert.deepEqual(next.kinds, { replies: false, reposts: false, quotes: true });
  assert.equal(next.kindsUpdatedAt, minutes(5));
  assert.equal(next.updatedAt, minutes(5));
  assert.equal('reposts' in next, false);
  assert.deepEqual(next.quotes, r.quotes);
  assert.deepEqual(next.unseen, []);
  // Replies stay known, so turning them back on reports none of them
  assert.deepEqual(next.known, [reply(1).uri]);
});

test('applyCheck with report: false knows new replies without reporting them', () => {
  const r = record({ known: [reply(1).uri] });
  const silent = applyCheck(r, [reply(1), reply(2)], { nowIso: minutes(3), report: false });
  assert.deepEqual(silent.newReplies, []);
  assert.deepEqual(silent.record.unseen, []);
  assert.deepEqual(silent.record.known, [reply(1).uri, reply(2).uri]);
  assert.equal(silent.record.lastActivityAt, r.lastActivityAt);
  assert.equal(silent.record.updatedAt, minutes(3));
  // Back on: reply 2 is not new; reply 3 is
  const loud = applyCheck(silent.record, [reply(1), reply(2), reply(3)], { nowIso: minutes(4) });
  assert.deepEqual(
    loud.newReplies.map((x) => x.rkey),
    ['r3']
  );
});

// ----- merging -----

test('mergeKinds: the copy whose kinds changed last wins; a copy without kinds never does', () => {
  const a = record({ updatedAt: minutes(9) }, { replies: true, reposts: false, quotes: false });
  const b = {
    ...record({}, { replies: true, reposts: true, quotes: true }),
    kindsUpdatedAt: minutes(5),
    updatedAt: minutes(5),
  };
  // b's kinds are newer even though a was updated later (e.g. by a check)
  assert.deepEqual(mergeKinds([a, b], a).kinds, { replies: true, reposts: true, quotes: true });
  const old = record({ updatedAt: minutes(20) });
  assert.deepEqual(mergeKinds([old, a], old).kinds, a.kinds);
  assert.equal(mergeKinds([old, record()], old), null);
  // A tie goes to the copy updated last
  const c = { ...a, kinds: { replies: false, reposts: true, quotes: false } };
  assert.deepEqual(mergeKinds([a, c], c).kinds, c.kinds);
});

test('mergeWatch keeps the newest kinds and drops what they turn off from the other copy', () => {
  const here = record(
    {
      updatedAt: minutes(10),
      kindsUpdatedAt: minutes(10),
      kinds: { replies: false, reposts: false, quotes: true },
    },
    undefined
  );
  // Another device, before the change: still reporting replies and reposts
  const there = record(
    {
      updatedAt: minutes(12),
      known: [reply(1).uri],
      unseen: [reply(1)],
      reposts: { count: 1, known: ['did:plc:a'], unseen: [{ did: 'did:plc:a', foundAt: NOW }] },
    },
    { replies: true, reposts: true, quotes: false }
  );
  const merged = mergeWatch(here, there);
  assert.deepEqual(merged.kinds, { replies: false, reposts: false, quotes: true });
  assert.equal(merged.kindsUpdatedAt, minutes(10));
  assert.deepEqual(merged.unseen, []);
  assert.equal('reposts' in merged, false);
  assert.deepEqual(merged.known, [reply(1).uri]);
  // Order doesn't matter
  assert.deepEqual(mergeWatch(there, here), merged);
});

test('mergeWatch of records without kinds (older versions) has none, as before', () => {
  const a = record({ updatedAt: minutes(1) });
  const b = record({ updatedAt: minutes(2), known: [reply(1).uri] });
  const merged = mergeWatch(a, b);
  assert.equal('kinds' in merged, false);
  assert.equal('kindsUpdatedAt' in merged, false);
  // With kinds on one side only, they are kept
  const withKinds = record({}, { replies: true, reposts: true, quotes: false });
  assert.deepEqual(mergeWatch(withKinds, b).kinds, withKinds.kinds);
});

test('a tombstone has no kinds; a re-watch starts from the defaults again', () => {
  const r = record({}, { replies: false, reposts: true, quotes: false });
  const gone = removeWatch(r, minutes(1));
  assert.equal('kinds' in gone, false);
});

test('changedIds sees a kinds change', () => {
  const r = record({}, { replies: true, reposts: false, quotes: false });
  const next = { ...r, kinds: { replies: true, reposts: true, quotes: false } };
  assert.deepEqual([...changedIds({ p1: r }, { p1: next })], ['p1']);
  assert.deepEqual([...changedIds({ p1: r }, { p1: { ...r } })], []);
});

test('remote rows: kinds round-trip with a normalized kindsUpdatedAt; a bad shape is dropped', () => {
  const r = record({}, { replies: false, reposts: true, quotes: false });
  const [parsed] = Object.values(
    parseWatchRows([{ id: 'watch:p1', ...r, kindsUpdatedAt: '2026-06-01T12:00:00Z' }])
  );
  assert.deepEqual(parsed.kinds, r.kinds);
  assert.equal(parsed.kindsUpdatedAt, NOW);
  const [bad] = Object.values(parseWatchRows([{ ...r, kinds: 'all' }]));
  assert.equal('kinds' in bad, false);
  assert.equal('kindsUpdatedAt' in bad, false);
});

// ----- the poller -----

const flush = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};

const instantTimers = {
  setTimeout: (fn) => {
    Promise.resolve().then(fn);
    return 0;
  },
  clearTimeout: () => {},
  now: () => 0,
};

function makeApi() {
  const api = {
    calls: [],
    agent: { session: { did: 'did:plc:me' } },
    isRateLimited: () => false,
    login: async () => {},
    getThread: async (uri) => {
      api.calls.push('getThread');
      return { post: { uri, repostCount: 2, quoteCount: 2 }, replies: [] };
    },
    getRepostedBy: async () => {
      api.calls.push('getRepostedBy');
      return { repostedBy: [profile('a')] };
    },
    getQuotes: async () => {
      api.calls.push('getQuotes');
      return { posts: [] };
    },
  };
  return api;
}

function makePoller(api, watches, follow) {
  const results = {};
  const poller = new WatchPoller({
    api,
    getWatches: () => watches,
    resolveUri: async () => POST_URI,
    onResult: (id, result) => (results[id] = result),
    onRoundDone: () => {},
    getOptions: () => follow,
    timers: instantTimers,
    visibility: { isHidden: () => false, onChange: () => () => {} },
  });
  return { poller, results };
}

test('poller: a watch with reposts on is listed while the settings are off; one without kinds follows the settings', async () => {
  const api = makeApi();
  const own = { ...record({}, { replies: true, reposts: true, quotes: false }), postId: 'p1' };
  const old = { ...record(), postId: 'p2' };
  const { poller, results } = makePoller(api, [own, old], ALL_OFF);
  await poller.checkNow('p1');
  await flush();
  assert.deepEqual(api.calls, ['getThread', 'getRepostedBy']);
  assert.ok(results.p1.reposts);
  assert.equal('quotes' in results.p1, false);

  api.calls = [];
  await poller.checkNow('p2');
  assert.deepEqual(api.calls, ['getThread']);
  assert.equal('reposts' in results.p2, false);
});

test('poller: a watch with reposts and quotes off is not listed while the settings are on', async () => {
  const api = makeApi();
  const own = record({}, { replies: true, reposts: false, quotes: false });
  const { poller, results } = makePoller(api, [own], ALL_ON);
  await poller.checkNow('p1');
  assert.deepEqual(api.calls, ['getThread']);
  assert.equal('reposts' in results.p1, false);
  assert.equal('quotes' in results.p1, false);
});

// ----- the service -----

function makeService({ follow }) {
  let stored = {};
  const store = {
    load: () => JSON.parse(JSON.stringify(stored)),
    save: (map) => {
      stored = JSON.parse(JSON.stringify(map));
      return JSON.parse(JSON.stringify(map));
    },
    syncRemote: async () => null,
  };
  const toasts = [];
  const checks = [];
  const service = new WatchService();
  let clock = Date.parse(NOW);
  service.init({
    store,
    api: {},
    enabled: true,
    follow,
    showToasts: (t) => toasts.push(...t),
    selfDid: () => 'did:plc:me',
    createPoller: () => ({
      start() {},
      stop() {},
      setIntervalMs() {},
      checkNow: async (postId) => checks.push(postId),
    }),
    now: () => clock,
    visibility: { isHidden: () => false, onChange: () => () => {} },
  });
  return { service, toasts, checks, tick: () => (clock += 60000) };
}

test('service: a new watch stores the default kinds from the settings', () => {
  const { service } = makeService({ follow: { reposts: true, quotes: false } });
  service.watch(INFO);
  assert.deepEqual(service.getWatch('p1').kinds, { replies: true, reposts: true, quotes: false });
  assert.deepEqual(service.getKinds('p1'), { replies: true, reposts: true, quotes: false });
  // Not watched: what a new watch would get
  assert.deepEqual(service.getKinds('other'), { replies: true, reposts: true, quotes: false });
});

test('service: setKind on an unwatched post watches it for that kind only', () => {
  const { service } = makeService({ follow: ALL_ON });
  const result = service.setKind(INFO, 'reposts', true);
  assert.deepEqual(result, { ok: true, watched: true, reason: undefined });
  assert.deepEqual(service.getKinds('p1'), { replies: false, reposts: true, quotes: false });
  // Turning a kind off on an unwatched post changes nothing
  service.unwatch('p1');
  assert.deepEqual(service.setKind(INFO, 'quotes', false), { ok: true, watched: false });
  assert.equal(service.isWatched('p1'), false);
});

test('service: turning reposts on checks the post right away; turning every kind off stops watching', async () => {
  const { service, checks } = makeService({ follow: ALL_OFF });
  service.watch(INFO);
  await flush();
  checks.length = 0;
  service.setKind(INFO, 'reposts', true);
  await flush();
  assert.deepEqual(checks, ['p1']);
  assert.deepEqual(service.getKinds('p1'), { replies: true, reposts: true, quotes: false });

  // Replies off: no new check needed
  checks.length = 0;
  service.setKind(INFO, 'replies', false);
  await flush();
  assert.deepEqual(checks, []);

  const result = service.setKind(INFO, 'reposts', false);
  assert.deepEqual(result, { ok: true, watched: false });
  assert.equal(service.isWatched('p1'), false);
});

test('service: reposts reported for the post that turned them on, with the settings off', async () => {
  const { service, toasts, tick } = makeService({ follow: ALL_OFF });
  service.watch(INFO);
  service.watch({ ...INFO, postId: 'p2', url: '/profile/owner.test/post/p2' });
  service.setKind(INFO, 'reposts', true);
  // Let the immediate checks (which never toast) settle
  await flush();
  const listing = (names) => ({
    count: names.length,
    listed: names.map(profile).reverse(),
  });
  // Baselines (silent)
  service.handleResult('p1', { status: 'ok', replies: [], reposts: listing(['a']) });
  service.handleResult('p2', { status: 'ok', replies: [], reposts: listing(['a']) });
  service.handleRoundDone();
  assert.equal('reposts' in service.getWatch('p1'), true);
  // p2 doesn't report reposts: a listing that slipped through is ignored
  assert.equal('reposts' in service.getWatch('p2'), false);

  tick();
  service.handleResult('p1', { status: 'ok', replies: [], reposts: listing(['a', 'b']) });
  service.handleResult('p2', { status: 'ok', replies: [], reposts: listing(['a', 'b']) });
  service.handleRoundDone();
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].postId, 'p1');
  assert.deepEqual(service.unseenBreakdownFor('p1'), { replies: 0, reposts: 1, quotes: 0 });
  assert.deepEqual(service.unseenBreakdownFor('p2'), { replies: 0, reposts: 0, quotes: 0 });
});

test('service: with replies off, new replies are not reported (nor reported later)', async () => {
  const { service, toasts, tick } = makeService({ follow: ALL_OFF });
  service.watch(INFO);
  service.handleResult('p1', { status: 'ok', replies: [reply(1)] });
  service.setKind(INFO, 'reposts', true);
  service.setKind(INFO, 'replies', false);
  await flush();
  tick();
  service.handleResult('p1', { status: 'ok', replies: [reply(1), reply(2)] });
  service.handleRoundDone();
  assert.equal(toasts.length, 0);
  assert.equal(service.unseenCountFor('p1'), 0);
  assert.ok(service.getWatch('p1').known.includes(reply(2).uri));

  service.setKind(INFO, 'replies', true);
  tick();
  service.handleResult('p1', { status: 'ok', replies: [reply(1), reply(2), reply(3)] });
  service.handleRoundDone();
  assert.equal(toasts.length, 1);
  assert.deepEqual(
    service.getWatch('p1').unseen.map((r) => r.rkey),
    ['r3']
  );
});

test('service: quotes on by the setting take a silent baseline, also in a watch without kinds', async () => {
  const { service, toasts, tick } = makeService({ follow: ALL_OFF });
  service.watch(INFO);
  await flush();
  // From a version whose watches had no kinds of their own, and follow the settings
  const { kinds, kindsUpdatedAt, ...older } = service.map.p1;
  assert.ok(kinds && kindsUpdatedAt);
  service.map = { p1: older };
  service.store.save = (map) => map;
  service.store.load = () => ({});
  service.handleResult('p1', { status: 'ok', replies: [] });
  service.applyConfig({ enabled: true, follow: { reposts: false, quotes: true } });
  const quoteBy = (name, n) => ({
    uri: `at://did:plc:${name}/app.bsky.feed.post/q${n}`,
    author: { did: `did:plc:${name}`, handle: `${name}.test` },
    record: { text: 'a quote' },
    indexedAt: minutes(n),
  });
  const quotes = (...listed) => ({ count: listed.length, listed });
  tick();
  service.handleResult('p1', { status: 'ok', replies: [], quotes: quotes(quoteBy('bob', 1)) });
  service.handleRoundDone();
  assert.deepEqual(service.unseenBreakdownFor('p1'), { replies: 0, reposts: 0, quotes: 0 });
  assert.deepEqual(toasts, []);
  tick();
  const both = quotes(quoteBy('ann', 2), quoteBy('bob', 1));
  service.handleResult('p1', { status: 'ok', replies: [], quotes: both });
  service.handleRoundDone();
  assert.deepEqual(service.unseenBreakdownFor('p1'), { replies: 0, reposts: 0, quotes: 1 });
  assert.equal(toasts.length, 1);
});
