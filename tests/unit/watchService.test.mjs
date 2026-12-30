import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WatchService,
  watchService,
  WATCH_CHANGED_EVENT,
  OPEN_WATCHED_TAB_EVENT,
} from '../../src/watch/WatchService.js';
import { createWatch, liveWatches } from '../../src/watch/watchRecords.js';
import { WatchStore } from '../../src/watch/WatchStore.js';

const NOW_MS = Date.parse('2026-11-27T12:00:00.000Z');
const DID = 'did:plc:alice';

function makeStore(initial = {}) {
  let stored = initial;
  return {
    saves: 0,
    load() {
      return stored;
    },
    save(map) {
      this.saves++;
      stored = map;
      return map;
    },
    async syncRemote() {
      return null;
    },
  };
}

function makePollerFactory() {
  const created = [];
  const factory = (opts) => {
    const poller = {
      opts,
      starts: 0,
      stops: 0,
      intervals: [],
      checks: [],
      start() {
        this.starts++;
      },
      stop() {
        this.stops++;
      },
      setIntervalMs(ms) {
        this.intervals.push(ms);
      },
      checkNow(postId) {
        this.checks.push(postId);
        return Promise.resolve();
      },
    };
    created.push(poller);
    return poller;
  };
  factory.created = created;
  return factory;
}

function info(postId, authorDid = DID) {
  return {
    postId,
    url: `/profile/alice.test/post/${postId}`,
    authorDid,
    authorHandle: 'alice.test',
    snippet: `post ${postId}`,
  };
}

function reply(n, authorDid = 'did:plc:bob') {
  return {
    uri: `at://${authorDid}/app.bsky.feed.post/r${n}`,
    rkey: `r${n}`,
    authorDid,
    authorHandle: 'bob.test',
    authorName: 'Bob',
    authorAvatar: '',
    text: `reply ${n}`,
    indexedAt: new Date(NOW_MS - 60000 + n * 1000).toISOString(),
  };
}

function setup(options = {}) {
  const { initial = {}, enabled = true, selfDid = 'did:plc:me' } = options;
  const api = 'api' in options ? options.api : {};
  const store = makeStore(initial);
  const createPoller = makePollerFactory();
  const toasts = [];
  let notified = 0;
  const service = new WatchService();
  service.init({
    store,
    api,
    enabled,
    intervalMs: 180000,
    showToasts: (t) => toasts.push(t),
    selfDid: () => selfDid,
    notify: () => notified++,
    createPoller,
    now: () => NOW_MS,
  });
  return {
    service,
    store,
    createPoller,
    toasts,
    notifyCount: () => notified,
    poller: () => createPoller.created[0],
  };
}

function baselined(postId) {
  const record = createWatch(info(postId), new Date(NOW_MS - 3600000).toISOString());
  return { ...record, baselined: true };
}

test('exports the event names and the singleton', () => {
  assert.equal(WATCH_CHANGED_EVENT, 'bsky-nav-watch-changed');
  assert.equal(OPEN_WATCHED_TAB_EVENT, 'bsky-nav-open-watched-tab');
  assert.ok(watchService instanceof WatchService);
});

test('watch adds a record, saves, notifies and requests a baseline check', () => {
  const t = setup();
  assert.equal(t.poller().starts, 1);
  const result = t.service.watch(info('p1'));
  assert.deepEqual(result, { ok: true });
  assert.equal(t.service.isWatched('p1'), true);
  assert.equal(t.service.getWatch('p1').uri, `at://${DID}/app.bsky.feed.post/p1`);
  assert.equal(t.store.saves, 1);
  assert.equal(t.notifyCount(), 1);
  assert.deepEqual(t.poller().checks, ['p1']);
  assert.deepEqual(
    t.service.getWatches().map((w) => w.postId),
    ['p1']
  );
});

test('watch on an already-watched post changes nothing', () => {
  const t = setup();
  t.service.watch(info('p1'));
  assert.deepEqual(t.service.watch(info('p1')), { ok: true });
  assert.equal(t.store.saves, 1);
  assert.equal(t.notifyCount(), 1);
});

test('refuses past the limit', () => {
  const initial = {};
  for (let i = 0; i < 50; i++) initial[`p${i}`] = baselined(`p${i}`);
  const t = setup({ initial });
  const result = t.service.watch(info('p51'));
  assert.deepEqual(result, { ok: false, reason: 'limit' });
  assert.equal(t.service.isWatched('p51'), false);
  assert.equal(t.notifyCount(), 0);
  assert.equal(t.store.saves, 0);
});

test('toggle watches, then unwatches (tombstone, isWatched false)', () => {
  const t = setup();
  assert.deepEqual(t.service.toggle(info('p1')), { ok: true, watched: true, reason: undefined });
  assert.equal(t.service.isWatched('p1'), true);
  assert.deepEqual(t.service.toggle(info('p1')), { ok: true, watched: false });
  assert.equal(t.service.isWatched('p1'), false);
  assert.ok(t.service.getWatch('p1').removedAt, 'a tombstone is kept');
  assert.deepEqual(t.service.getWatches(), []);
  assert.equal(t.notifyCount(), 2);
});

test('toggle past the limit reports the refusal', () => {
  const initial = {};
  for (let i = 0; i < 50; i++) initial[`p${i}`] = baselined(`p${i}`);
  const t = setup({ initial });
  assert.deepEqual(t.service.toggle(info('p51')), { ok: false, watched: false, reason: 'limit' });
});

test('disabled service refuses to watch', () => {
  const t = setup({ enabled: false });
  assert.equal(t.service.isEnabled(), false);
  assert.equal(t.createPoller.created.length, 0);
  assert.deepEqual(t.service.watch(info('p1')), { ok: false, reason: 'disabled' });
  assert.equal(t.service.isWatched('p1'), false);
  assert.equal(t.notifyCount(), 0);
});

test('applyConfig stops, then restarts with the new interval (creating the poller lazily)', () => {
  const t = setup({ enabled: false });
  t.service.applyConfig({ enabled: true, intervalMs: 60000 });
  assert.equal(t.service.isEnabled(), true);
  const poller = t.poller();
  assert.deepEqual(poller.intervals, [60000]);
  assert.equal(poller.starts, 1);
  t.service.applyConfig({ enabled: false, intervalMs: 60000 });
  assert.equal(poller.stops, 1);
  assert.equal(t.createPoller.created.length, 1);
});

test('baseline result shows no toast', () => {
  const t = setup();
  t.service.watch(info('p1'));
  t.service.handleResult('p1', { status: 'ok', replies: [reply(1), reply(2)] });
  const record = t.service.getWatch('p1');
  assert.equal(record.baselined, true);
  assert.equal(record.known.length, 2);
  assert.equal(t.service.unseenCountFor('p1'), 0);
  t.poller().opts.onRoundDone();
  assert.deepEqual(t.toasts, []);
});

test('one round with new replies in two threads shows two toasts once', () => {
  const t = setup({ initial: { a: baselined('a'), b: baselined('b'), c: baselined('c') } });
  const { onResult, onRoundDone } = t.poller().opts;
  onResult('a', { status: 'ok', replies: [reply(1)] });
  onResult('b', { status: 'ok', replies: [reply(2), reply(3)] });
  onResult('c', { status: 'ok', replies: [] });
  assert.equal(t.store.saves, 2, 'each changed result is saved as it arrives; c had none');
  assert.equal(t.toasts.length, 0, 'no toasts until the round is done');
  onRoundDone();
  assert.equal(t.toasts.length, 1, 'showToasts is called once');
  assert.equal(t.toasts[0].length, 2);
  assert.deepEqual(t.toasts[0].map((x) => x.postId).sort(), ['a', 'b']);
  onRoundDone();
  assert.equal(t.toasts.length, 1, 'the collection is cleared after the round');
  assert.equal(t.service.unseenTotal(), 3);
});

test('own replies never toast or count as unseen', () => {
  const t = setup({ initial: { a: baselined('a') }, selfDid: 'did:plc:me' });
  t.service.handleResult('a', { status: 'ok', replies: [reply(1, 'did:plc:me')] });
  t.poller().opts.onRoundDone();
  assert.deepEqual(t.toasts, []);
  assert.equal(t.service.unseenCountFor('a'), 0);
  assert.equal(t.service.getWatch('a').known.length, 1);
});

test('notFound marks the watch unavailable and it is not polled again', () => {
  const t = setup({ initial: { a: baselined('a') } });
  t.service.handleResult('a', { status: 'notFound' });
  assert.equal(t.service.getWatch('a').unavailable, true);
  assert.equal(t.service.isWatched('a'), true);
  // WatchPoller skips unavailable watches; getWatches hands it the flag
  const polled = t
    .poller()
    .opts.getWatches()
    .filter((w) => !w.unavailable);
  assert.deepEqual(polled, []);
  t.service.handleResult('b', { status: 'blocked' });
  assert.equal(t.service.getWatch('b'), undefined, 'results for unknown posts are ignored');
});

test('markSeen clears unseen counts; markSeen with nothing unseen does not save', () => {
  const record = { ...baselined('a'), unseen: [reply(1), reply(2)] };
  const t = setup({ initial: { a: record } });
  assert.equal(t.service.unseenCountFor('a'), 2);
  t.service.markSeen('a');
  assert.equal(t.service.unseenCountFor('a'), 0);
  assert.equal(t.store.saves, 1);
  assert.equal(t.notifyCount(), 1);
  t.service.markSeen('a');
  assert.equal(t.store.saves, 1);
  assert.equal(t.notifyCount(), 1);
});

test('unseenTotal sums unseen replies of live watches', () => {
  const initial = {
    a: { ...baselined('a'), unseen: [reply(1)] },
    b: { ...baselined('b'), unseen: [reply(2), reply(3)] },
    c: { ...baselined('c'), unseen: [reply(4)], removedAt: new Date(NOW_MS).toISOString() },
  };
  const t = setup({ initial });
  assert.equal(t.service.unseenTotal(), 3);
});

test('resolveUri uses the record DID or resolves the handle and saves the URI', async () => {
  const resolved = [];
  const api = {
    async resolveHandleToDid(handle) {
      resolved.push(handle);
      return 'did:plc:resolved';
    },
  };
  const noDid = { ...baselined('a'), authorDid: null, uri: null };
  const t = setup({ initial: { a: noDid, b: baselined('b') }, api });
  const { resolveUri } = t.poller().opts;
  assert.equal(await resolveUri(t.service.getWatch('b')), `at://${DID}/app.bsky.feed.post/b`);
  assert.deepEqual(resolved, []);
  const uri = await resolveUri(t.service.getWatch('a'));
  assert.equal(uri, 'at://did:plc:resolved/app.bsky.feed.post/a');
  assert.deepEqual(resolved, ['alice.test']);
  assert.equal(t.service.getWatch('a').uri, uri);
  assert.equal(t.store.saves, 1);
});

test('without api, watch still works and nothing polls', () => {
  const t = setup({ api: undefined });
  assert.equal(t.service.hasApi(), false);
  assert.equal(t.createPoller.created.length, 0);
  assert.deepEqual(t.service.watch(info('p1')), { ok: true });
  assert.equal(t.service.isWatched('p1'), true);
  t.service.applyConfig({ enabled: true, intervalMs: 60000 });
  assert.equal(t.createPoller.created.length, 0);
});

test('startSync adopts the remote map and notifies', async () => {
  const t = setup();
  const remote = { r: baselined('r') };
  t.store.syncRemote = async () => remote;
  await t.service.startSync();
  assert.equal(t.service.isWatched('r'), true);
  assert.equal(t.notifyCount(), 1);
  t.store.syncRemote = async () => null;
  await t.service.startSync();
  assert.equal(t.service.isWatched('r'), true);
  assert.equal(t.notifyCount(), 1);
});

test('the 51st watch is refused when another tab added watches', () => {
  const gm = {};
  const timers = { setTimeout: () => 0, clearTimeout: () => {}, now: () => NOW_MS };
  const makeRealStore = () =>
    new WatchStore({
      getValue: (key, fallback) => (key in gm ? gm[key] : fallback),
      setValue: (key, value) => {
        gm[key] = value;
      },
      remote: null,
      timers,
    });
  const make = () => {
    const service = new WatchService();
    service.init({
      store: makeRealStore(),
      api: undefined,
      enabled: true,
      now: () => NOW_MS,
    });
    return service;
  };
  const tabA = make();
  for (let i = 0; i < 49; i++) assert.equal(tabA.watch(info(`p${i}`)).ok, true);
  const tabB = make();
  assert.deepEqual(tabB.watch(info('other')), { ok: true });
  assert.deepEqual(tabA.watch(info('p51')), { ok: false, reason: 'limit' });
  assert.equal(tabA.isWatched('p51'), false);
  const stored = makeRealStore().load();
  assert.equal(liveWatches(stored).length, 50);
  assert.equal(Object.values(stored).filter((r) => r.removedAt).length, 0, 'nothing is tombstoned');
});

test('no toasts after polling is disabled mid-round', () => {
  const t = setup({ initial: { a: baselined('a') } });
  const { onResult, onRoundDone } = t.poller().opts;
  onResult('a', { status: 'ok', replies: [reply(1)] });
  t.service.applyConfig({ enabled: false, intervalMs: 180000 });
  onRoundDone();
  assert.deepEqual(t.toasts, []);
  t.service.applyConfig({ enabled: true, intervalMs: 180000 });
  onRoundDone();
  assert.deepEqual(t.toasts, [], 'results collected before disabling are dropped');
});

test('handleRoundDone while disabled shows nothing and clears results', () => {
  const t = setup({ initial: { a: baselined('a') } });
  const { onResult, onRoundDone } = t.poller().opts;
  onResult('a', { status: 'ok', replies: [reply(1)] });
  t.service.enabled = false;
  onRoundDone();
  t.service.enabled = true;
  onRoundDone();
  assert.deepEqual(t.toasts, []);
});

test('unwatch then watch at the same instant leaves the post watched', () => {
  const t = setup();
  t.service.watch(info('p1'));
  t.service.unwatch('p1');
  assert.deepEqual(t.service.watch(info('p1')), { ok: true });
  assert.equal(t.service.isWatched('p1'), true);
  const record = t.service.getWatch('p1');
  assert.ok(Date.parse(record.watchedAt) > NOW_MS);
});

test('blocked marks a live watch unavailable', () => {
  const t = setup({ initial: { a: baselined('a') } });
  t.service.handleResult('a', { status: 'blocked' });
  assert.equal(t.service.getWatch('a').unavailable, true);
  assert.equal(t.service.isWatched('a'), true);
  assert.equal(t.store.saves, 1);
});

// Two tabs over one shared GM store

function sharedGm() {
  const gm = {};
  const timers = { setTimeout: () => 0, clearTimeout: () => {}, now: () => NOW_MS };
  const makeStore = (remote = null) =>
    new WatchStore({
      getValue: (key, fallback) => (key in gm ? gm[key] : fallback),
      setValue: (key, value) => {
        gm[key] = value;
      },
      remote,
      timers,
    });
  return { gm, makeStore };
}

function makeTab(store, extra = {}) {
  const toasts = [];
  const createPoller = makePollerFactory();
  let notified = 0;
  const service = new WatchService();
  service.init({
    store,
    api: {},
    enabled: true,
    selfDid: () => 'did:plc:me',
    showToasts: (t) => toasts.push(t),
    notify: () => notified++,
    createPoller,
    now: () => NOW_MS,
    ...extra,
  });
  const round = (postId, replies) => {
    service.handleResult(postId, { status: 'ok', replies });
    service.handleRoundDone();
  };
  return {
    service,
    toasts,
    round,
    notifyCount: () => notified,
    poller: () => createPoller.created[0],
  };
}

function seedBaselined(makeStore, postId) {
  makeStore().save({ [postId]: baselined(postId) });
}

test('a reply found and seen in tab A is not toasted when tab B checks', () => {
  const { makeStore } = sharedGm();
  seedBaselined(makeStore, 'p1');
  const tabA = makeTab(makeStore());
  const tabB = makeTab(makeStore());
  tabA.round('p1', [reply(1)]);
  assert.equal(tabA.toasts.length, 1);
  tabA.service.markSeen('p1');
  tabB.round('p1', [reply(1)]);
  assert.deepEqual(tabB.toasts, []);
  assert.equal(tabB.service.unseenCountFor('p1'), 0);
  assert.equal(makeStore().load().p1.unseen.length, 0);
});

test('markSeen in a stale tab clears the unseen replies in storage', () => {
  const { makeStore } = sharedGm();
  seedBaselined(makeStore, 'p1');
  const tabB = makeTab(makeStore());
  const tabA = makeTab(makeStore());
  tabA.round('p1', [reply(1)]);
  assert.equal(makeStore().load().p1.unseen.length, 1);
  tabB.service.markSeen('p1');
  assert.equal(makeStore().load().p1.unseen.length, 0);
  assert.equal(tabB.service.unseenCountFor('p1'), 0);
});

test('a thread unwatched in tab A is not toasted by tab B', () => {
  const { makeStore } = sharedGm();
  seedBaselined(makeStore, 'p1');
  const tabB = makeTab(makeStore());
  const tabA = makeTab(makeStore());
  tabA.service.unwatch('p1');
  tabB.round('p1', [reply(1)]);
  assert.deepEqual(tabB.toasts, []);
  assert.equal(tabB.service.isWatched('p1'), false);
  assert.ok(makeStore().load().p1.removedAt);
});

test('unwatch in a stale tab still removes a watch another tab added', () => {
  const { makeStore } = sharedGm();
  const tabB = makeTab(makeStore());
  const tabA = makeTab(makeStore());
  tabA.service.watch(info('p1'));
  tabB.service.unwatch('p1');
  assert.ok(makeStore().load().p1.removedAt);
});

test('startSync keeps a commit made while the sync was in flight', async () => {
  const { makeStore } = sharedGm();
  seedBaselined(makeStore, 'p1');
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const remote = { enabled: true, queryAll: async () => [], exec: () => gate };
  const tab = makeTab(makeStore(remote));
  const syncing = tab.service.startSync();
  // Let syncRemote load the remote table and write the merge; it now waits on the push
  await new Promise((resolve) => setTimeout(resolve, 0));
  tab.round('p1', [reply(1)]);
  assert.equal(tab.toasts.length, 1);
  release();
  await syncing;
  assert.equal(tab.service.unseenCountFor('p1'), 1, 'the in-flight commit is kept');
  tab.round('p1', [reply(1)]);
  assert.equal(tab.toasts.length, 1, 'the reply is not reported again');
});

test('becoming visible reloads the map from storage and notifies', () => {
  const { makeStore } = sharedGm();
  seedBaselined(makeStore, 'p1');
  let hidden = true;
  let onChange = null;
  const visibility = {
    isHidden: () => hidden,
    onChange: (cb) => {
      onChange = cb;
      return () => {};
    },
  };
  const tabB = makeTab(makeStore(), { visibility });
  const tabA = makeTab(makeStore());
  tabA.round('p1', [reply(1)]);
  assert.equal(tabB.service.unseenCountFor('p1'), 0, 'tab B is stale while hidden');
  const before = tabB.notifyCount();
  onChange();
  assert.equal(tabB.notifyCount(), before, 'nothing happens while still hidden');
  hidden = false;
  onChange();
  assert.equal(tabB.service.unseenCountFor('p1'), 1);
  assert.equal(tabB.notifyCount(), before + 1);
});

test('an unchanged check result saves nothing and does not notify', () => {
  const known = { ...baselined('a'), known: [reply(1).uri] };
  const t = setup({ initial: { a: known, b: { ...baselined('b'), unavailable: true } } });
  t.service.handleResult('a', { status: 'ok', replies: [reply(1)] });
  t.service.handleResult('a', { status: 'ok', replies: [] });
  t.service.handleResult('b', { status: 'notFound' });
  assert.equal(t.store.saves, 0);
  assert.equal(t.notifyCount(), 0);
  t.service.handleResult('a', { status: 'ok', replies: [reply(1), reply(2)] });
  assert.equal(t.store.saves, 1, 'a real change is still saved');
  assert.equal(t.notifyCount(), 1);
});

// Read marks

const READ_AT = new Date(NOW_MS - 1000).toISOString();

/** A quote entry as a watch record keeps it. */
function quote(n) {
  return {
    uri: `at://did:plc:carol/app.bsky.feed.post/q${n}`,
    rkey: `q${n}`,
    authorDid: 'did:plc:carol',
    indexedAt: new Date(NOW_MS - 30000 + n * 1000).toISOString(),
  };
}

/** A quote as getQuotes lists it. */
function quoteView(n) {
  const { uri, indexedAt } = quote(n);
  return { uri, indexedAt, author: { did: 'did:plc:carol' }, record: { text: `quote ${n}` } };
}

/** A baselined watch with these unseen replies. */
function unreadWatch(postId, ...ns) {
  const replies = ns.map((n) => reply(n));
  return { ...baselined(postId), known: replies.map((r) => r.uri), unseen: replies };
}

function quotesState(...unseen) {
  return { count: unseen.length, known: unseen.map((q) => q.uri), knownBefore: null, unseen };
}

/** A service over a fake store, with `seen` standing in for the script's read state. */
function setupRead(initial, seen = {}, extra = {}) {
  const store = makeStore(initial);
  const createPoller = makePollerFactory();
  const toasts = [];
  let notified = 0;
  const service = new WatchService();
  service.init({
    store,
    api: {},
    enabled: true,
    follow: { quotes: true },
    selfDid: () => 'did:plc:me',
    showToasts: (t) => toasts.push(t),
    notify: () => notified++,
    createPoller,
    now: () => NOW_MS,
    readTimeOf: (postId) => seen[postId],
    ...extra,
  });
  return { service, store, seen, toasts, notifyCount: () => notified };
}

test('notePostRead reads one reply, saving only once', () => {
  const t = setupRead({ a: unreadWatch('a', 1, 2, 3, 4, 5) });
  t.service.notePostRead('r1', true);
  assert.equal(t.service.unseenCountFor('a'), 4);
  assert.equal(t.store.saves, 1);
  assert.equal(t.notifyCount(), 1);
  t.service.notePostRead('r1', true);
  assert.equal(t.store.saves, 1);
  assert.equal(t.notifyCount(), 1);
  t.service.notePostRead('r1', false);
  assert.equal(t.service.unseenCountFor('a'), 5);
  assert.equal(t.store.saves, 2);
  t.service.notePostRead('r1', false);
  assert.equal(t.store.saves, 2);
});

test('notePostRead clears a reply in every watch that lists it, quotes included', () => {
  const t = setupRead({
    a: unreadWatch('a', 1, 2),
    b: unreadWatch('b', 1),
    c: { ...baselined('c'), quotes: quotesState(quote(1)) },
    d: { ...unreadWatch('d', 1), removedAt: READ_AT },
  });
  t.service.notePostRead('r1', true);
  assert.equal(t.service.unseenCountFor('a'), 1);
  assert.equal(t.service.unseenCountFor('b'), 0);
  assert.equal(t.store.saves, 1);
  t.service.notePostRead('q1', true);
  assert.equal(t.service.unseenCountFor('c'), 0);
  assert.equal(t.store.saves, 2);
});

test('notePostRead for a post no watch lists saves and notifies nothing', () => {
  const t = setupRead({ a: unreadWatch('a', 1) });
  t.service.notePostRead('other', true);
  t.service.notePostRead('other', false);
  assert.equal(t.store.saves, 0);
  assert.equal(t.notifyCount(), 0);
});

test('notePostRead saves even when the read state was already copied into this tab', () => {
  const seen = {};
  const t = setupRead({ a: unreadWatch('a', 1) }, seen);
  // The script marks the post read, something reloads the map, then the service is told
  seen.r1 = READ_AT;
  t.service.markRepostsSeen('a');
  assert.equal(t.service.unseenCountFor('a'), 0);
  assert.equal(t.store.saves, 0);
  t.service.notePostRead('r1', true);
  assert.equal(t.store.saves, 1);
  assert.ok(t.store.load().a.unseen[0].readAt);
});

test('marking unread undoes a read time only this tab has copied', () => {
  const seen = { r1: READ_AT };
  const t = setupRead({ a: unreadWatch('a', 1) }, seen);
  assert.equal(t.service.unseenCountFor('a'), 0);
  delete seen.r1;
  t.service.notePostRead('r1', false);
  assert.equal(t.service.unseenCountFor('a'), 1);
  assert.equal(t.store.saves, 1);
});

test('notePostRead in a stale tab reads a reply another tab found', () => {
  const { makeStore: make } = sharedGm();
  seedBaselined(make, 'p1');
  const seen = {};
  const tabB = makeTab(make(), { readTimeOf: (postId) => seen[postId] });
  const tabA = makeTab(make());
  tabA.round('p1', [reply(1)]);
  seen.r1 = READ_AT;
  tabB.service.notePostRead('r1', true);
  assert.ok(make().load().p1.unseen[0].readAt);
  assert.equal(tabB.service.unseenCountFor('p1'), 0);
});

test('read times are copied on init, on startSync and when the page becomes visible', async () => {
  let onChange = null;
  const visibility = {
    isHidden: () => false,
    onChange: (cb) => {
      onChange = cb;
      return () => {};
    },
  };
  const seen = { r1: READ_AT };
  const t = setupRead({ a: unreadWatch('a', 1, 2, 3) }, seen, { visibility });
  assert.equal(t.service.unseenCountFor('a'), 2);
  assert.equal(t.store.saves, 0);
  seen.r2 = READ_AT;
  t.store.syncRemote = async () => t.store.load();
  await t.service.startSync();
  assert.equal(t.service.unseenCountFor('a'), 1);
  seen.r3 = READ_AT;
  onChange();
  assert.equal(t.service.unseenCountFor('a'), 0);
});

test('a reply whose mark an older version dropped is still read after a refresh', () => {
  const seen = {};
  const t = setupRead({ a: unreadWatch('a', 1, 2) }, seen);
  seen.r1 = READ_AT;
  // The older version wrote the record back without any marks
  t.store.save({ a: unreadWatch('a', 1, 2) });
  t.service.markRepostsSeen('a');
  assert.equal(t.service.unseenCountFor('a'), 1);
});

test('the toast counts only replies not read yet', () => {
  const t = setupRead({ a: baselined('a') }, { r1: READ_AT });
  t.service.handleResult('a', { status: 'ok', replies: [reply(1), reply(2)] });
  t.service.handleRoundDone();
  assert.equal(t.toasts.length, 1);
  assert.deepEqual(
    t.toasts[0].map((toast) => toast.url),
    ['/profile/bob.test/post/r2']
  );
  assert.equal(t.service.unseenCountFor('a'), 1);
  assert.equal(t.store.load().a.unseen[0].readAt, READ_AT, 'the mark is saved with the reply');
});

test('no toast when every reply found was already read', () => {
  const t = setupRead({ a: baselined('a') }, { r1: READ_AT, r2: READ_AT });
  t.service.handleResult('a', { status: 'ok', replies: [reply(1), reply(2)] });
  t.service.handleRoundDone();
  assert.deepEqual(t.toasts, []);
});

test('the toast counts only quotes not read yet', () => {
  const watch = () => ({ ...baselined('a'), quotes: quotesState() });
  const result = {
    status: 'ok',
    replies: [],
    quotes: { count: 2, listed: [quoteView(2), quoteView(1)] },
  };
  const one = setupRead({ a: watch() }, { q1: READ_AT });
  one.service.handleResult('a', result);
  one.service.handleRoundDone();
  assert.equal(one.toasts.length, 1);
  assert.deepEqual(
    one.toasts[0].map((toast) => toast.url),
    ['/profile/did:plc:carol/post/q2']
  );
  const both = setupRead({ a: watch() }, { q1: READ_AT, q2: READ_AT });
  both.service.handleResult('a', result);
  both.service.handleRoundDone();
  assert.deepEqual(both.toasts, []);
});

test('isListedPost and isReadPost look at every live watch listing the post', () => {
  const read = { ...reply(1), readAt: READ_AT };
  const t = setupRead({
    a: { ...baselined('a'), unseen: [read, reply(2)] },
    b: { ...baselined('b'), unseen: [reply(1)], quotes: quotesState(quote(1)) },
    c: { ...unreadWatch('c', 3), removedAt: READ_AT },
  });
  assert.equal(t.service.isListedPost('r1'), true);
  assert.equal(t.service.isListedPost('q1'), true);
  assert.equal(t.service.isListedPost('r3'), false);
  assert.equal(t.service.isReadPost('r1'), false, 'unread in b');
  assert.equal(t.service.isReadPost('other'), false);
  t.service.notePostRead('r1', true);
  assert.equal(t.service.isReadPost('r1'), true);
  assert.equal(t.service.isListedPost('r1'), true);
});

test('reading a reply again a day after it was read leaves it hidden', () => {
  const readAt = new Date(NOW_MS - 2 * 24 * 3600000).toISOString();
  const old = { ...reply(1), readAt };
  const t = setupRead({ a: { ...unreadWatch('a', 2), unseen: [old, reply(2)] } }, { r1: READ_AT });
  t.service.notePostRead('r1', true);
  t.service.notePostRead('r2', true);
  assert.equal(t.store.load().a.unseen[0].readAt, readAt);

  // An unread mark still brings it back, and reading it then counts
  t.service.notePostRead('r1', false);
  assert.equal(t.service.unseenCountFor('a'), 1);
  t.service.notePostRead('r1', true);
  assert.equal(t.service.unseenCountFor('a'), 0);
  assert.equal(t.store.load().a.unseen[0].readAt, new Date(NOW_MS).toISOString());
});

test('while disabled the thread page sees no new replies, but reading is still recorded', () => {
  const read = { ...reply(2), readAt: READ_AT };
  const t = setupRead(
    { a: { ...baselined('a'), unseen: [reply(1), read] } },
    {},
    { enabled: false }
  );
  assert.deepEqual(t.service.newReplyBatches(), {});
  assert.equal(t.service.isListedPost('r1'), false);
  assert.equal(t.service.isReadPost('r2'), false);
  t.service.notePostRead('r1', true);

  // Turned on again: it isn't new
  t.service.applyConfig({ enabled: true });
  assert.deepEqual(Object.keys(t.service.newReplyBatches()), ['a']);
  assert.equal(t.service.isReadPost('r1'), true);
  assert.equal(t.service.isReadPost('r2'), true);
  assert.equal(t.service.unseenCountFor('a'), 0);
});

test('markRepostsSeen clears reposts only, and saves only when there are some', () => {
  const reposts = { count: 1, known: ['did:a'], unseen: [{ did: 'did:a', foundAt: READ_AT }] };
  const t = setupRead({
    a: { ...unreadWatch('a', 1), reposts, quotes: quotesState(quote(1)) },
    b: unreadWatch('b', 2),
  });
  t.service.markRepostsSeen('a');
  assert.deepEqual(t.service.unseenBreakdownFor('a'), { replies: 1, reposts: 0, quotes: 1 });
  assert.equal(t.store.saves, 1);
  assert.equal(t.notifyCount(), 1);
  t.service.markRepostsSeen('a');
  t.service.markRepostsSeen('b');
  t.service.markRepostsSeen('missing');
  assert.equal(t.store.saves, 1);
});

/** Replies 1..n as read: false, filling a watch's unseen list. */
const replyRange = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => reply(from + i));

test('a found reply already read pushes no unread one over the cap', () => {
  const unseen = replyRange(1, 200);
  const record = { ...baselined('a'), known: unseen.map((r) => r.uri), unseen };
  const t = setupRead({ a: record }, { r201: READ_AT });
  t.service.handleResult('a', { status: 'ok', replies: [reply(201)] });
  assert.equal(t.service.unseenCountFor('a'), 200);
});

test('a read reply dropped by the cap is not toasted', () => {
  const t = setupRead({ a: baselined('a') }, { r1: READ_AT });
  t.service.handleResult('a', { status: 'ok', replies: replyRange(1, 201) });
  t.service.handleRoundDone();
  const [toast] = t.toasts[0];
  assert.equal(toast.replyUris.length, 200);
  assert.equal(toast.replyUris.includes(reply(1).uri), false);
});

test('unread replies dropped by the cap are still toasted', () => {
  const t = setupRead({ a: baselined('a') });
  t.service.handleResult('a', { status: 'ok', replies: replyRange(1, 201) });
  t.service.handleRoundDone();
  assert.equal(t.toasts[0][0].replyUris.length, 201);
});

test('a found quote already read pushes no unread one over the cap, nor is it toasted', () => {
  const unseen = Array.from({ length: 200 }, (_, i) => quote(i + 1));
  const t = setupRead(
    { a: { ...baselined('a'), quotes: quotesState(...unseen) } },
    { q201: READ_AT }
  );
  t.service.handleResult('a', {
    status: 'ok',
    replies: [],
    quotes: { count: 201, listed: [quoteView(201)] },
  });
  t.service.handleRoundDone();
  assert.equal(t.service.unseenCountFor('a'), 200);
  assert.deepEqual(t.toasts, []);
});

test('marking unread holds against another tab with the old read time', () => {
  const { makeStore: make } = sharedGm();
  make().save({ p1: unreadWatch('p1', 1) });
  const seen = {};
  const tabA = makeTab(make(), { readTimeOf: (postId) => seen[postId] });
  const tabB = makeTab(make(), { readTimeOf: () => READ_AT });
  // Neither the stored copy nor tab A has a read time; tab B holds one it never saved
  tabA.service.notePostRead('r1', false);
  assert.ok(make().load().p1.unseen[0].unreadAt);
  tabB.service.markRepostsSeen('p1');
  assert.equal(tabB.service.unseenCountFor('p1'), 1);
  const notified = tabA.notifyCount();
  tabA.service.notePostRead('r1', false);
  assert.equal(tabA.notifyCount(), notified, 'a repeat saves nothing');
});

test('a stale tab does not re-date a mark already saved', () => {
  const { makeStore: make } = sharedGm();
  make().save({ p1: unreadWatch('p1', 1) });
  let now = NOW_MS;
  const stale = makeTab(make(), { now: () => now });
  const other = makeTab(make());
  other.service.notePostRead('r1', true);
  const before = make().load().p1;
  now += 5000;
  stale.service.notePostRead('r1', true);
  assert.deepEqual(make().load().p1, before);
  assert.equal(stale.service.unseenCountFor('p1'), 0);
});

test('reading or unreading an entry sets updatedAt', () => {
  let now = NOW_MS;
  const t = setupRead({ a: unreadWatch('a', 1), b: unreadWatch('b', 2) }, {}, { now: () => now });
  const untouched = t.service.getWatch('b').updatedAt;
  t.service.notePostRead('r1', true);
  assert.equal(t.service.getWatch('a').updatedAt, new Date(NOW_MS).toISOString());
  now += 1000;
  t.service.notePostRead('r1', false);
  assert.equal(t.service.getWatch('a').updatedAt, new Date(now).toISOString());
  assert.equal(t.service.getWatch('b').updatedAt, untouched);
});

test('saving a read post also copies other read times', () => {
  const seen = {};
  const t = setupRead({ a: unreadWatch('a', 1, 2) }, seen);
  seen.r1 = READ_AT;
  seen.r2 = READ_AT;
  t.service.notePostRead('r1', true);
  assert.equal(t.service.unseenCountFor('a'), 0);
  assert.equal(t.store.load().a.unseen[1].readAt, READ_AT);
});

test('notePostsRead saves and notifies once for all the posts', () => {
  const t = setupRead({ a: unreadWatch('a', 1, 2), b: unreadWatch('b', 3, 4) });
  let loads = 0;
  const load = t.store.load.bind(t.store);
  t.store.load = () => {
    loads++;
    return load();
  };
  t.service.notePostsRead(
    new Map([
      ['r1', true],
      ['r2', true],
      ['r3', true],
      ['other', true],
    ])
  );
  assert.equal(t.service.unseenTotal(), 1);
  assert.equal(loads, 1);
  assert.equal(t.store.saves, 1);
  assert.equal(t.notifyCount(), 1);
  t.service.notePostsRead(
    new Map([
      ['r1', false],
      ['r4', true],
    ])
  );
  assert.equal(t.service.unseenCountFor('a'), 1);
  assert.equal(t.service.unseenCountFor('b'), 0);
  assert.equal(t.store.saves, 2);
  t.service.notePostsRead(new Map([['other', true]]));
  t.service.notePostsRead(new Map());
  assert.equal(t.store.saves, 2);
  assert.equal(t.notifyCount(), 2);
});

test('a reply or quote read before the round ends is not toasted', () => {
  const seen = {};
  const t = setupRead({ a: { ...baselined('a'), quotes: quotesState() } }, seen);
  t.service.handleResult('a', {
    status: 'ok',
    replies: [reply(1), reply(2)],
    quotes: { count: 1, listed: [quoteView(1)] },
  });
  seen.r1 = READ_AT;
  t.service.notePostRead('r1', true);
  // Read in the read state only, not yet told to the service
  seen.q1 = READ_AT;
  t.service.handleRoundDone();
  assert.deepEqual(t.toasts[0][0].replyUris, [reply(2).uri]);
});

test('a thread marked seen before the round ends shows no toast', () => {
  const reposter = { did: 'did:a', handle: 'a.test' };
  const reposts = { count: 0, known: [], unseen: [] };
  const t = setupRead({ a: { ...baselined('a'), reposts } }, {}, { follow: { reposts: true } });
  t.service.handleResult('a', {
    status: 'ok',
    replies: [reply(1)],
    reposts: { count: 1, listed: [reposter] },
  });
  t.service.markSeen('a');
  t.service.handleRoundDone();
  assert.deepEqual(t.toasts, []);
});

test('reposts seen before the round ends are not toasted', () => {
  const reposts = { count: 0, known: [], unseen: [] };
  const t = setupRead({ a: { ...baselined('a'), reposts } }, {}, { follow: { reposts: true } });
  t.service.handleResult('a', {
    status: 'ok',
    replies: [],
    reposts: { count: 1, listed: [{ did: 'did:a', handle: 'a.test' }] },
  });
  t.service.markRepostsSeen('a');
  t.service.handleRoundDone();
  assert.deepEqual(t.toasts, []);
});

// Dismissing and Undo

const replyKey = (n) => `reply:${reply(n).uri}`;
/** A selection for `dismiss` and `holdDismissal`: post id -> entry keys. */
const select = (byPost) =>
  new Map(Object.entries(byPost).map(([postId, keys]) => [postId, new Set(keys)]));
const unseenKeys = (record) => record.unseen.map((r) => r.rkey);
const repostsOf = (...dids) => ({
  count: dids.length,
  known: dids,
  unseen: dids.map((did) => ({ did, foundAt: READ_AT })),
});

test('one dismiss over two watches saves and notifies once', () => {
  const t = setupRead({ a: unreadWatch('a', 1, 2), b: unreadWatch('b', 3, 4) });
  t.service.dismiss(select({ a: [replyKey(1)], b: ['*'] }));
  assert.deepEqual(unseenKeys(t.store.load().a), ['r2']);
  assert.deepEqual(unseenKeys(t.store.load().b), []);
  assert.equal(t.store.saves, 1);
  assert.equal(t.notifyCount(), 1);
  // Nothing left to dismiss
  t.service.dismiss(select({ a: [replyKey(1)], b: ['*'], missing: ['*'] }));
  assert.equal(t.store.saves, 1);
  assert.equal(t.notifyCount(), 1);
});

test('dismissing a post in one watch removes it from every watch listing it', () => {
  const quoted = { ...baselined('c'), quotes: quotesState(reply(1), quote(1)) };
  const initial = () => ({ a: unreadWatch('a', 1), b: unreadWatch('b', 1, 2), c: quoted });
  for (const key of [replyKey(1), '*']) {
    const t = setupRead(initial());
    t.service.dismiss(select({ a: [key] }));
    const stored = t.store.load();
    assert.deepEqual([unseenKeys(stored.a), unseenKeys(stored.b)], [[], ['r2']]);
    assert.deepEqual(
      stored.c.quotes.unseen.map((q) => q.rkey),
      ['q1']
    );
  }
});

test('dismissing a repost leaves the same account in other watches', () => {
  const t = setupRead({
    a: { ...baselined('a'), reposts: repostsOf('did:x', 'did:y') },
    b: { ...baselined('b'), reposts: repostsOf('did:x') },
  });
  t.service.dismiss(select({ a: ['repost:did:x'] }));
  assert.equal(t.service.unseenBreakdownFor('a').reposts, 1);
  assert.equal(t.service.unseenBreakdownFor('b').reposts, 1);
});

/** Every query that shows entries, as the page would see it. */
function shownBy(service) {
  return {
    watches: service.getWatches(),
    watch: service.getWatch('a'),
    total: service.unseenTotal(),
    count: service.unseenCountFor('a'),
    breakdown: service.unseenBreakdownFor('a'),
    breakdownTotal: service.unseenBreakdownTotal(),
    batches: service.newReplyBatches(),
    listed: ['r1', 'r2', 'q1'].map((id) => service.isListedPost(id)),
    read: ['r1', 'r2', 'q1'].map((id) => service.isReadPost(id)),
  };
}

test('a held dismissal is left out of every query, saves nothing, and cancel undoes it', () => {
  const read = { ...reply(2), readAt: READ_AT };
  const a = {
    ...unreadWatch('a', 1),
    unseen: [reply(1), read],
    quotes: quotesState(quote(1)),
    reposts: repostsOf('did:x'),
  };
  const t = setupRead({ a, b: unreadWatch('b', 1, 3) });
  const before = shownBy(t.service);
  const stored = JSON.stringify(t.store.load());
  const hold = t.service.holdDismissal(select({ a: ['*'] }));
  assert.equal(t.notifyCount(), 1);

  const none = { replies: 0, reposts: 0, quotes: 0 };
  const held = shownBy(t.service);
  assert.deepEqual(
    held.watches.map((w) => [w.postId, unseenKeys(w)]),
    [
      ['b', ['r3']],
      ['a', []],
    ]
  );
  assert.deepEqual([held.watch.quotes.unseen, held.watch.reposts.unseen], [[], []]);
  assert.equal(held.total, 1);
  assert.equal(held.count, 0);
  assert.deepEqual(held.breakdown, none);
  assert.deepEqual(held.breakdownTotal, { ...none, replies: 1 });
  assert.deepEqual(Object.keys(held.batches), ['b']);
  assert.deepEqual(newReplyIds(held.batches.b), ['r3']);
  assert.deepEqual(held.listed, [false, false, false]);
  assert.deepEqual(held.read, [false, false, false]);
  assert.equal(t.store.saves, 0);
  assert.equal(JSON.stringify(t.store.load()), stored);

  hold.cancel();
  assert.deepEqual(shownBy(t.service), before);
  assert.equal(t.notifyCount(), 2);
  hold.cancel();
  hold.commit();
  assert.equal(t.store.saves, 0);
  assert.equal(t.notifyCount(), 2);
  assert.deepEqual(shownBy(t.service), before);
});

const newReplyIds = (batch) => batch.replies.map((r) => r.rkey);

test('committing saves and notifies once, at once', () => {
  const t = setupRead({ a: unreadWatch('a', 1, 2), b: unreadWatch('b', 1, 3) });
  const hold = t.service.holdDismissal(select({ a: [replyKey(1)], b: [replyKey(3)] }));
  hold.commit();
  assert.deepEqual(unseenKeys(t.store.load().a), ['r2']);
  assert.deepEqual(unseenKeys(t.store.load().b), []);
  assert.equal(t.store.saves, 1);
  assert.equal(t.notifyCount(), 2);
  hold.commit();
  hold.cancel();
  assert.equal(t.store.saves, 1);
  assert.equal(t.notifyCount(), 2);
});

test('a reply found during a hold is counted and survives the commit', () => {
  const t = setupRead({ a: unreadWatch('a', 1) });
  const keys = new Set(['*']);
  const hold = t.service.holdDismissal(new Map([['a', keys]]));
  keys.add(replyKey(2));
  t.service.handleResult('a', { status: 'ok', replies: [reply(1), reply(2)] });
  assert.deepEqual(unseenKeys(t.store.load().a), ['r1', 'r2'], 'the held one is still stored');
  assert.equal(t.service.unseenCountFor('a'), 1);
  hold.commit();
  assert.equal(t.service.unseenCountFor('a'), 1);
  assert.deepEqual(unseenKeys(t.store.load().a), ['r2']);
});

test('* in a hold leaves out a reply only another tab knows of so far', () => {
  const { makeStore: make } = sharedGm();
  make().save({ a: unreadWatch('a', 1) });
  const tab = makeTab(make());
  makeTab(make()).round('a', [reply(1), reply(2)]);
  tab.service.holdDismissal(select({ a: ['*'] })).commit();
  assert.deepEqual(unseenKeys(make().load().a), ['r2']);
  assert.equal(tab.service.unseenCountFor('a'), 1);
});

test('other changes saved during a hold do not save it', () => {
  const t = setupRead({ a: unreadWatch('a', 1, 2) });
  const hold = t.service.holdDismissal(select({ a: [replyKey(1)] }));
  t.service.notePostRead('r2', true);
  assert.deepEqual(unseenKeys(t.store.load().a), ['r1', 'r2']);
  assert.equal(t.service.unseenCountFor('a'), 0);
  hold.cancel();
  assert.equal(t.service.unseenCountFor('a'), 1);
});

test('several holds end on their own', () => {
  const t = setupRead({ a: unreadWatch('a', 1, 2, 3) });
  const one = t.service.holdDismissal(select({ a: [replyKey(1)] }));
  const rest = t.service.holdDismissal(select({ a: ['*'] }));
  assert.equal(t.service.unseenCountFor('a'), 0);
  one.cancel();
  assert.deepEqual(unseenKeys(t.service.getWatch('a')), ['r1'], '* named only what was shown');
  rest.commit();
  assert.deepEqual(unseenKeys(t.store.load().a), ['r1']);
});

test('a hold over a watch stopped meanwhile commits without a save', () => {
  const t = setupRead({ a: unreadWatch('a', 1) });
  const hold = t.service.holdDismissal(select({ a: ['*'] }));
  t.service.unwatch('a');
  const { saves } = t.store;
  hold.commit();
  assert.equal(t.store.saves, saves);
  assert.ok(t.store.load().a.removedAt);
});

test('a reply held before its round ends is not toasted', () => {
  const t = setupRead({ a: baselined('a') });
  t.service.handleResult('a', { status: 'ok', replies: [reply(1), reply(2)] });
  t.service.holdDismissal(select({ a: [replyKey(1)] }));
  t.service.handleRoundDone();
  assert.deepEqual(t.toasts[0][0].replyUris, [reply(2).uri]);
});

test('a hold lasts across the first sync, which can bring more', async () => {
  const { makeStore: make } = sharedGm();
  make().save({ a: unreadWatch('a', 1) });
  const remote = {
    enabled: true,
    queryAll: async () => [unreadWatch('a', 1, 2)],
    exec: async () => {},
  };
  const tab = makeTab(make(remote));
  const hold = tab.service.holdDismissal(select({ a: ['*'] }));
  await tab.service.startSync();
  assert.deepEqual(unseenKeys(make().load().a), ['r1', 'r2'], 'the sync saves nothing held');
  assert.deepEqual(unseenKeys(tab.service.getWatch('a')), ['r2']);
  hold.commit();
  assert.deepEqual(unseenKeys(make().load().a), ['r2']);
});

test('after "Mark seen" during a hold, cancel brings nothing back', () => {
  const t = setupRead({ a: unreadWatch('a', 1, 2), b: unreadWatch('b', 3) });
  const hold = t.service.holdDismissal(select({ a: [replyKey(1)], b: [replyKey(3)] }));
  t.service.markSeen('a');
  assert.deepEqual(unseenKeys(t.store.load().a), []);
  hold.cancel();
  assert.equal(t.service.unseenCountFor('a'), 0);
  assert.equal(t.service.unseenCountFor('b'), 1, 'the other thread is not touched');
});

test("a reply saved by another tab's check during a hold shows, and survives the commit", () => {
  const { makeStore: make } = sharedGm();
  make().save({ a: unreadWatch('a', 1) });
  const tab = makeTab(make());
  const other = makeTab(make());
  const hold = tab.service.holdDismissal(select({ a: ['*'] }));
  other.round('a', [reply(1), reply(2)]);
  // This tab's own check reads what the other one stored
  tab.round('a', [reply(1), reply(2)]);
  assert.deepEqual(unseenKeys(make().load().a), ['r1', 'r2']);
  assert.deepEqual(unseenKeys(tab.service.getWatch('a')), ['r2']);
  hold.commit();
  assert.deepEqual(unseenKeys(make().load().a), ['r2']);
  // The other tab still lists r1 until it reads storage again, and doesn't bring it back
  other.service.notePostRead('r2', true);
  assert.deepEqual(unseenKeys(make().load().a), ['r2']);
});
