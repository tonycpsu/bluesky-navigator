import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PENDING_CLEARS_GM_KEY,
  PendingClears,
  UNDO_MARGIN_MS,
} from '../../src/bar/PendingClears.js';
import { TopicService } from '../../src/topics/TopicService.js';
import { createTopicWatch } from '../../src/topics/topicRecords.js';
import { muteAdapter } from '../../src/topics/topicMuteRemote.js';
import { topicAdapter } from '../../src/topics/topicRemote.js';
import { RecordStore } from '../../src/watch/RecordStore.js';
import { WatchService } from '../../src/watch/WatchService.js';
import { WatchStore } from '../../src/watch/WatchStore.js';
import { createWatch } from '../../src/watch/watchRecords.js';

const SEC = 1000;
const MIN = 60 * SEC;
const UNDO_MS = 10 * SEC;
const DUE_MS = UNDO_MS + UNDO_MARGIN_MS;
const T0 = Date.parse('2026-12-20T12:00:00.000Z');
const ANNOUNCED_KEY = 'bluesky_navigator_topic_announced';
const iso = (ms) => new Date(ms).toISOString();

/** A clock whose timers run as `advance` passes them; `sleep` moves it on without running any. */
function makeTimers() {
  let t = T0;
  let nextId = 1;
  const queue = new Map();
  return {
    setTimeout(fn, ms) {
      queue.set(nextId, { at: t + ms, fn });
      return nextId++;
    },
    clearTimeout: (id) => queue.delete(id),
    now: () => t,
    sleep: (ms) => (t += ms),
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const [next] = [...queue].filter(([, q]) => q.at <= end).sort((a, b) => a[1].at - b[1].at);
        if (!next) break;
        queue.delete(next[0]);
        t = Math.max(t, next[1].at);
        next[1].fn();
      }
      t = end;
    },
  };
}

const uriOf = (id) => `at://did:plc:bob/app.bsky.feed.post/${id}`;
const post = (id) => ({
  uri: uriOf(id),
  rkey: id,
  authorDid: 'did:plc:bob',
  authorHandle: 'bob.test',
  authorName: 'Bob',
  authorAvatar: '',
  text: id,
  indexedAt: iso(T0 - MIN),
});

function watchOf(postId, ids, reposters = []) {
  const info = { postId, url: `/profile/a.test/post/${postId}`, authorDid: 'did:plc:a' };
  return {
    ...createWatch({ ...info, authorHandle: 'a.test', snippet: postId }, iso(T0 - 60 * MIN)),
    baselined: true,
    known: ids.map(uriOf),
    unseen: ids.map(post),
    reposts: {
      count: reposters.length,
      known: reposters,
      unseen: reposters.map((did) => ({ did, foundAt: iso(T0 - MIN) })),
    },
  };
}

function topicOf(topicId, ids) {
  const trend = { topicId, name: topicId, category: 'other', link: '', status: 'trending' };
  return {
    ...createTopicWatch(trend, iso(T0 - 60 * MIN)),
    baselined: true,
    posts: ids.map((id) => ({ ...post(id), seenAt: null, reportedAt: iso(T0), likeCount: 0 })),
  };
}

const announced = (topicId, atMs = T0 - MIN) => ({
  topicId,
  name: topicId,
  link: '',
  at: iso(atMs),
});

/** GM storage with a watched thread, a watched topic and two announced topics. */
function seeded() {
  return {
    bluesky_navigator_watches: JSON.stringify({
      version: 1,
      watches: { a: watchOf('a', ['r1', 'r2'], ['did:plc:x']) },
    }),
    [topicAdapter.gmKey]: JSON.stringify({ version: 1, topics: { t: topicOf('t', ['p1', 'p2']) } }),
    [ANNOUNCED_KEY]: JSON.stringify({ version: 1, topics: [announced('m'), announced('n')] }),
  };
}

/**
 * One tab: both services and the list, over GM storage and a clock that tabs can share. `lagging` has
 * the old values it still reads, until it writes them itself; `services` stand in for its own.
 */
function makeTab({ values = seeded(), timers = makeTimers(), lagging = {}, services = {} } = {}) {
  const getValue = (key, fallback) => lagging[key] ?? values[key] ?? fallback;
  const setValue = (key, value) => {
    delete lagging[key];
    values[key] = value;
  };
  const storage = { getValue, setValue, remote: null, timers: { ...timers, setTimeout: () => 0 } };
  let hidden = false;
  const listeners = [];
  const visibility = {
    isHidden: () => hidden,
    onChange(cb) {
      listeners.push(cb);
      return () => {};
    },
  };
  const watchService = new WatchService();
  watchService.init({
    store: new WatchStore(storage),
    enabled: true,
    now: timers.now,
    visibility,
  });
  const topicService = new TopicService();
  topicService.init({
    store: new RecordStore({ ...storage, adapter: topicAdapter }),
    muteStore: new RecordStore({ ...storage, adapter: muteAdapter }),
    source: { mode: 'login', ready: () => new Promise(() => {}), isRateLimited: () => false },
    enabled: true,
    alertsOn: true,
    filters: { keywords: [], categories: [] },
    toastsOn: false,
    getSettings: () => ({ enabled: true, alertsOn: true, toastsOn: false }),
    showToasts: () => {},
    notify: () => {},
    getValue,
    setValue,
    timers: storage.timers,
    visibility,
  });
  const clears = new PendingClears();
  const start = () =>
    clears.start({
      getValue,
      setValue,
      watchService,
      topicService,
      timers,
      visibility,
      ...services,
    });
  start();
  const setHidden = (value) => {
    hidden = value;
    listeners.forEach((cb) => cb());
  };
  return { values, timers, lagging, watchService, topicService, clears, setHidden };
}

/** "Mark all" for everything the tab shows, as clearing.js holds it. */
function clearAll(tab) {
  const holds = [
    tab.watchService.holdDismissal(new Map([['a', new Set(['*'])]])),
    tab.topicService.holdSeen(new Map([['t', new Set([uriOf('p1'), uriOf('p2')])]])),
    tab.topicService.holdAnnounced(new Set(['m', 'n'])),
  ];
  const entry = tab.clears.add(Object.assign({}, ...holds.map((hold) => hold.pending)), UNDO_MS);
  return { holds, entry };
}

const list = (tab) => JSON.parse(tab.values[PENDING_CLEARS_GM_KEY] ?? '{"entries":[]}').entries;

/** What is stored as new, whatever a tab holds back. */
function storedNews({ values }) {
  const { a } = JSON.parse(values.bluesky_navigator_watches).watches;
  const { t } = JSON.parse(values[topicAdapter.gmKey]).topics;
  return {
    replies: a.unseen.map((reply) => reply.rkey),
    reposts: a.reposts.unseen.map((repost) => repost.did),
    posts: t.posts.filter((p) => !p.seenAt).map((p) => p.rkey),
    announced: JSON.parse(values[ANNOUNCED_KEY]).topics.map((topic) => topic.topicId),
  };
}
const ALL = {
  replies: ['r1', 'r2'],
  reposts: ['did:plc:x'],
  posts: ['p1', 'p2'],
  announced: ['m', 'n'],
};
const NONE = { replies: [], reposts: [], posts: [], announced: [] };

test('what is held is stored at once, and nothing else is', () => {
  const tab = makeTab();
  clearAll(tab);
  const [entry, ...others] = list(tab);
  assert.equal(others.length, 0);
  assert.equal(typeof entry.id, 'string');
  assert.equal(entry.dueAt, T0 + DUE_MS);
  assert.deepEqual(entry.watches.reposts, { a: ['repost:did:plc:x'] });
  assert.deepEqual(entry.watches.posts.sort(), [
    `quote:${uriOf('r1')}`,
    `quote:${uriOf('r2')}`,
    `reply:${uriOf('r1')}`,
    `reply:${uriOf('r2')}`,
  ]);
  assert.deepEqual(entry.topics, [uriOf('p1'), uriOf('p2')]);
  assert.deepEqual(entry.announced, [
    { topicId: 'm', at: iso(T0 - MIN) },
    { topicId: 'n', at: iso(T0 - MIN) },
  ]);
  assert.deepEqual(storedNews(tab), ALL);
});

test('another tab saves it once it is due, not before, and only once', () => {
  const tab = makeTab();
  const other = makeTab({ values: tab.values });
  clearAll(tab);
  // The first tab has closed; the other one has a clock of its own here, so that only it goes on
  other.timers.advance(DUE_MS - 1);
  other.setHidden(false);
  assert.deepEqual(storedNews(other), ALL);
  assert.equal(list(other).length, 1);
  other.timers.advance(1);
  other.setHidden(false);
  assert.deepEqual(storedNews(other), NONE);
  assert.deepEqual(list(other), []);
  assert.equal(other.watchService.unseenTotal(), 0);
  const before = JSON.stringify(other.values);
  other.timers.advance(3 * MIN);
  assert.equal(JSON.stringify(other.values), before);
});

test('a tab that is only left open saves it within a minute of that', () => {
  const tab = makeTab();
  const other = makeTab({ values: tab.values });
  clearAll(tab);
  other.timers.advance(DUE_MS + MIN);
  assert.deepEqual(storedNews(other), NONE);
});

test('a page saves it as it loads, if it is due', () => {
  const tab = makeTab();
  clearAll(tab);
  const early = makeTimers();
  early.sleep(DUE_MS - 1);
  makeTab({ values: tab.values, timers: early });
  assert.deepEqual(storedNews(tab), ALL);
  const late = makeTimers();
  late.sleep(24 * 60 * MIN - 2 * MIN);
  makeTab({ values: tab.values, timers: late });
  assert.deepEqual(storedNews(tab), NONE);
});

test('a hidden page that comes back saves it; one being hidden does not', () => {
  const tab = makeTab();
  const other = makeTab({ values: tab.values });
  clearAll(tab);
  other.timers.sleep(DUE_MS);
  other.setHidden(true);
  assert.deepEqual(storedNews(tab), ALL);
  other.setHidden(false);
  assert.deepEqual(storedNews(tab), NONE);
});

test('Undo takes it out, for every tab', () => {
  const tab = makeTab();
  const other = makeTab({ values: tab.values, timers: tab.timers });
  const { holds, entry } = clearAll(tab);
  assert.equal(entry.undo(), true);
  holds.forEach((hold) => hold.cancel());
  assert.deepEqual(list(tab), []);
  tab.timers.advance(5 * MIN);
  assert.deepEqual(storedNews(other), ALL);
});

test('while the message stays open no tab saves it, also a throttled or sleeping owner', () => {
  const tab = makeTab();
  const other = makeTab({ values: tab.values, timers: tab.timers });
  const { holds, entry } = clearAll(tab);
  tab.timers.advance(4 * SEC);
  entry.closesIn(null);
  for (let i = 0; i < 10; i++) {
    tab.timers.advance(MIN);
    other.setHidden(false);
  }
  assert.deepEqual(storedNews(tab), ALL);
  // The pointer has left: 6 of the 10 seconds were left
  entry.closesIn(6 * SEC);
  assert.equal(list(tab)[0].dueAt, tab.timers.now() + 6 * SEC + UNDO_MARGIN_MS);
  assert.equal(entry.undo(), true);
  holds.forEach((hold) => hold.cancel());
  tab.timers.advance(5 * MIN);
  assert.deepEqual(storedNews(tab), ALL);
});

test('its own tab leaves it to the message, even once it is due', () => {
  const tab = makeTab();
  const { holds, entry } = clearAll(tab);
  tab.timers.sleep(DUE_MS + MIN);
  tab.setHidden(false);
  assert.deepEqual(storedNews(tab), ALL);
  assert.equal(list(tab).length, 1);
  holds.forEach((hold) => hold.commit());
  entry.remove();
  assert.deepEqual(storedNews(tab), NONE);
  assert.deepEqual(list(tab), []);
});

test('saved while leaving, the entry stays, and applying it again changes nothing', () => {
  const tab = makeTab();
  const other = makeTab({ values: tab.values });
  const { holds, entry } = clearAll(tab);
  holds.forEach((hold) => hold.commit());
  entry.release();
  assert.deepEqual(storedNews(tab), NONE);
  assert.equal(list(tab).length, 1);
  // All but the two keys of the list itself
  const records = () =>
    Object.entries(tab.values).filter(([key]) => !/_(pending|settled)_clears$/.test(key));
  const before = records();
  other.timers.advance(DUE_MS + MIN);
  assert.deepEqual(list(tab), []);
  assert.deepEqual(records(), before);
});

test('a page that comes back after it was left takes its own entry out', () => {
  const tab = makeTab();
  const { holds, entry } = clearAll(tab);
  holds.forEach((hold) => hold.commit());
  entry.release();
  tab.timers.sleep(DUE_MS);
  tab.setHidden(false);
  assert.deepEqual(list(tab), []);
});

test('what was found after the press is not saved with it', () => {
  const tab = makeTab();
  const other = makeTab({ values: tab.values });
  clearAll(tab);
  const key = 'bluesky_navigator_watches';
  const { watches } = JSON.parse(tab.values[key]);
  watches.a.unseen.push(post('r3'));
  watches.a.known.push(uriOf('r3'));
  watches.a.reposts.unseen.push({ did: 'did:plc:y', foundAt: iso(T0 + SEC) });
  watches.a.updatedAt = iso(T0 + SEC);
  tab.values[key] = JSON.stringify({ version: 1, watches });
  const { topics } = JSON.parse(tab.values[topicAdapter.gmKey]);
  topics.t.posts.push({ ...post('p3'), seenAt: null, reportedAt: iso(T0), likeCount: 0 });
  topics.t.updatedAt = iso(T0 + SEC);
  tab.values[topicAdapter.gmKey] = JSON.stringify({ version: 1, topics });
  // One of them announced anew
  tab.values[ANNOUNCED_KEY] = JSON.stringify({
    version: 1,
    topics: [announced('n'), announced('m', T0 + SEC)],
  });
  other.timers.advance(DUE_MS + MIN);
  assert.deepEqual(storedNews(tab), {
    replies: ['r3'],
    reposts: ['did:plc:y'],
    posts: ['p3'],
    announced: ['m'],
  });
});

test('several entries are kept apart', () => {
  const tab = makeTab();
  const one = tab.clears.add({ topics: [uriOf('p1')] }, UNDO_MS);
  tab.clears.add({ topics: [uriOf('p2')] }, UNDO_MS);
  assert.equal(new Set(list(tab).map((entry) => entry.id)).size, 2);
  one.undo();
  assert.deepEqual(
    list(tab).map((entry) => entry.topics),
    [[uriOf('p2')]]
  );
  makeTab({ values: tab.values }).timers.advance(DUE_MS + MIN);
  assert.deepEqual(storedNews(tab).posts, ['p1']);
});

test('what is stored is checked: nothing broken is applied, and no key means "all"', () => {
  const past = { dueAt: T0 - 1 };
  const broken = [
    null,
    'x',
    { ...past },
    { id: 7, ...past, topics: [uriOf('p1')] },
    { id: 'no time', topics: [uriOf('p1')] },
    { id: 'text', dueAt: 'soon', topics: [uriOf('p1')] },
    { id: 'all', ...past, watches: { posts: ['*'], reposts: { a: ['*'] } } },
    { id: 'shapes', ...past, watches: { posts: 'r1', reposts: ['a'] }, topics: {}, announced: 1 },
    { id: 'items', ...past, watches: { posts: [1, null] }, topics: [2], announced: [null, {}] },
    { id: 'none', ...past, watches: null },
  ];
  for (const text of ['', 'nope', 'null', '[]', '{"version":1}', '{"version":2,"entries":[]}']) {
    const tab = makeTab({ values: { ...seeded(), [PENDING_CLEARS_GM_KEY]: text } });
    assert.deepEqual(storedNews(tab), ALL);
    clearAll(tab);
    assert.equal(list(tab).length, 1);
  }
  const good = { id: 'good', ...past, topics: [uriOf('p2')] };
  const text = JSON.stringify({ version: 1, entries: [...broken, good] });
  const tab = makeTab({ values: { ...seeded(), [PENDING_CLEARS_GM_KEY]: text } });
  assert.deepEqual(storedNews(tab), { ...ALL, posts: ['p1'] });
});

test('an entry from a clock since set back is not kept for good', () => {
  const entries = [{ id: 'far', dueAt: T0 + 24 * 60 * MIN, topics: [uriOf('p1')] }];
  const text = JSON.stringify({ version: 1, entries });
  const tab = makeTab({ values: { ...seeded(), [PENDING_CLEARS_GM_KEY]: text } });
  assert.deepEqual(storedNews(tab).posts, ['p2']);
  assert.deepEqual(list(tab), []);
});

test('an undone entry that another tab writes back is dropped, not applied', () => {
  const tab = makeTab();
  const other = makeTab({ values: tab.values, timers: tab.timers });
  const { holds, entry } = clearAll(tab);
  // The other tab doesn't see the Undo yet, and adds an entry of its own to the list it reads
  other.lagging[PENDING_CLEARS_GM_KEY] = tab.values[PENDING_CLEARS_GM_KEY];
  assert.equal(entry.undo(), true);
  holds.forEach((hold) => hold.cancel());
  other.clears.add({ topics: [uriOf('nothing')] }, UNDO_MS).remove();
  assert.equal(list(tab).length, 1, 'it is back');
  // Whichever tab looks, also one opened days later
  const late = makeTimers();
  late.sleep(3 * 24 * 60 * MIN);
  const values = { ...tab.values };
  makeTab({ values, timers: late });
  assert.deepEqual(storedNews({ values }), { ...ALL });
  assert.deepEqual(list({ values }), []);
  tab.timers.advance(5 * MIN);
  assert.deepEqual(storedNews(tab), ALL);
  assert.deepEqual(list(tab), []);
});

test('Undo says so if another tab has saved it already, not if the entry was only lost', () => {
  const tab = makeTab();
  const other = makeTab({ values: tab.values });
  const { entry } = clearAll(tab);
  other.timers.advance(DUE_MS + MIN);
  assert.deepEqual(storedNews(tab), NONE);
  assert.equal(entry.undo(), false);

  const lost = makeTab();
  const again = clearAll(lost);
  lost.values[PENDING_CLEARS_GM_KEY] = JSON.stringify({ version: 1, entries: [] });
  assert.equal(again.entry.undo(), true);
});

test('an entry is saved when it is due, without waiting for the next check', () => {
  const tab = makeTab();
  const { entry } = clearAll(tab);
  entry.release();
  const reloaded = makeTab({ values: tab.values });
  reloaded.timers.advance(DUE_MS - 1);
  assert.deepEqual(storedNews(tab), ALL);
  reloaded.timers.advance(1);
  assert.deepEqual(storedNews(tab), NONE);
});

test('an entry that fails stops neither the others, the start nor the later checks', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const entries = ['bad', 'good'].map((id) => ({ id, dueAt: T0 - 1, topics: [uriOf(id)] }));
  const text = JSON.stringify({ version: 1, entries });
  const applied = [];
  let isBroken = true;
  const topicService = {
    applyPending({ topics: [uri] }) {
      if (isBroken && uri === uriOf('bad')) throw new Error('broken');
      applied.push(uri);
    },
  };
  const tab = makeTab({
    values: { ...seeded(), [PENDING_CLEARS_GM_KEY]: text },
    services: { topicService },
  });
  assert.deepEqual(applied, [uriOf('good')]);
  assert.deepEqual(
    list(tab).map(({ id }) => id),
    ['bad']
  );
  assert.equal(warn.mock.callCount(), 1);
  isBroken = false;
  tab.timers.advance(MIN);
  assert.deepEqual(applied, [uriOf('good'), uriOf('bad')]);
  assert.deepEqual(list(tab), []);
});

test('storage that fails breaks nothing, and is tried again', (t) => {
  t.mock.method(console, 'warn', () => {});
  const tab = makeTab();
  clearAll(tab);
  const timers = makeTimers();
  timers.sleep(DUE_MS);
  let isBroken = true;
  const clears = new PendingClears();
  clears.start({
    getValue: (key, fallback) => {
      if (isBroken) throw new Error('no storage');
      return tab.values[key] ?? fallback;
    },
    setValue: (key, value) => {
      if (isBroken) throw new Error('no storage');
      tab.values[key] = value;
    },
    watchService: tab.watchService,
    topicService: tab.topicService,
    timers,
    visibility: { isHidden: () => false, onChange: () => () => {} },
  });
  assert.doesNotThrow(() => clears.add({ topics: [] }, UNDO_MS).remove());
  assert.deepEqual(storedNews(tab), ALL);
  isBroken = false;
  timers.advance(MIN);
  assert.deepEqual(storedNews(tab), NONE);
});

test("Bluesky's notifications are kept with the rest and applied for their account", () => {
  const applied = [];
  const services = { newsService: { applyPending: (news) => applied.push(news) } };
  const tab = makeTab({ services });
  const other = makeTab({ values: tab.values, services });
  const news = { did: 'did:plc:me', ids: ['at://x'], seenUntil: iso(T0) };
  tab.clears.add({ news }, UNDO_MS);
  tab.clears.add({ news: { did: 'did:plc:me', ids: ['at://y', 5], seenUntil: 'soon' } }, UNDO_MS);
  tab.clears.add({ news: { ids: ['at://z'] } }, UNDO_MS);
  tab.clears.add({ news }, UNDO_MS).undo();
  other.timers.advance(DUE_MS);
  other.setHidden(false);
  assert.deepEqual(applied, [news, { did: 'did:plc:me', ids: ['at://y'] }]);
  other.timers.advance(5 * MIN);
  assert.equal(applied.length, 2);
});
