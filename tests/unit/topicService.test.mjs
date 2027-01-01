import test from 'node:test';
import assert from 'node:assert/strict';
import { TOPICS_CHANGED_EVENT, TopicService, topicService } from '../../src/topics/TopicService.js';
import { createTopicWatch, listedPosts, unseenPosts } from '../../src/topics/topicRecords.js';
import { createMute } from '../../src/topics/topicMutes.js';
import { muteAdapter } from '../../src/topics/topicMuteRemote.js';
import { topicAdapter } from '../../src/topics/topicRemote.js';
import { RecordStore } from '../../src/watch/RecordStore.js';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-12-20T12:00:00.000Z');

const flush = async () => {
  for (let i = 0; i < 100; i++) await Promise.resolve();
};

function makeTimers() {
  let t = T0;
  let nextId = 1;
  const queue = [];
  return {
    setTimeout(fn, ms) {
      queue.push({ id: nextId, at: t + ms, fn });
      return nextId++;
    },
    clearTimeout(id) {
      const i = queue.findIndex((q) => q.id === id);
      if (i >= 0) queue.splice(i, 1);
    },
    now: () => t,
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        await flush();
        queue.sort((a, b) => a.at - b.at);
        if (!queue.length || queue[0].at > end) break;
        const next = queue.shift();
        t = Math.max(t, next.at);
        next.fn();
      }
      t = end;
      await flush();
    },
  };
}

function makeVisibility() {
  let hidden = false;
  const callbacks = new Set();
  return {
    isHidden: () => hidden,
    onChange(cb) {
      callbacks.add(cb);
      return () => callbacks.delete(cb);
    },
    set(value) {
      hidden = value;
      // Like the DOM, one removed by an earlier callback isn't called
      [...callbacks].forEach((cb) => callbacks.has(cb) && cb());
    },
  };
}

/** Remote table that answers selects and applies upserts. */
function fakeRemote() {
  const remote = {
    enabled: true,
    table: {},
    // The rows of the mutes' table
    mutes: {},
    selects: [],
    async queryAll(query) {
      remote.selects.push(query);
      if (query === 'SELECT * FROM topicmute;') return Object.values(remote.mutes);
      if (query.includes('topicmute')) {
        const mutedIds = [...query.matchAll(/topicmute:`(\w+)`/g)].map((m) => m[1]);
        return mutedIds.filter((id) => remote.mutes[id]).map((id) => remote.mutes[id]);
      }
      if (query === 'SELECT * FROM topicwatch;') return Object.values(remote.table);
      const ids = [...query.matchAll(/topicwatch:`(\w+)`/g)].map((m) => m[1]);
      return ids.filter((id) => remote.table[id]).map((id) => remote.table[id]);
    },
    async exec(query) {
      for (const m of query.matchAll(/UPSERT topicwatch:`(\w+)` CONTENT (.*?);(?= UPSERT |$)/g)) {
        remote.table[m[1]] = JSON.parse(m[2]);
      }
      for (const m of query.matchAll(/UPSERT topicmute:`(\w+)` CONTENT (.*?);(?= UPSERT |$)/g)) {
        remote.mutes[m[1]] = JSON.parse(m[2]);
      }
    },
  };
  return remote;
}

const iso = (ms) => new Date(ms).toISOString();
const trend = (topicId, rank = 1, extra = {}) => ({
  topicId,
  name: `Topic ${topicId}`,
  description: '',
  category: 'other',
  status: 'trending',
  link: `/topic/${topicId}`,
  postCount: 10,
  rank,
  ...extra,
});
const post = (id, atMs, extra = {}) => ({
  uri: `at://did:plc:bob/app.bsky.feed.post/${id}`,
  authorDid: 'did:plc:bob',
  authorHandle: 'bob.test',
  authorName: 'Bob',
  authorAvatar: null,
  text: `post ${id}`,
  indexedAt: iso(atMs),
  likeCount: 0,
  seenAt: null,
  reportedAt: null,
  unfiltered: false,
  ...extra,
});
const uriOf = (id) => post(id, T0).uri;
const watchedSince = (topicId, ms) => createTopicWatch(trend(topicId), iso(ms));
const feed = (posts, extra = {}) => ({
  status: 'ok',
  posts,
  hiddenAuthors: [],
  partial: false,
  ...extra,
});
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};

/**
 * One tab: the service over a real store and poller, with a fake source. Tabs share `values`
 * (GM storage), `timers` and `stored` (the saved settings). `tab.trends` and `tab.feeds[id]` (or a function) are what the
 * source returns; `records` seeds the stored topics. `tab.hidden` are the DIDs muted or blocked,
 * and `tab.checkAuthors` answers the checks, which `tab.checks` logs. `tab.found[via]` (or a function)
 * are the posts a search finds, and `tab.searches` logs the searches.
 */
function makeTab({
  records = [],
  trends = [],
  feeds = {},
  mode = 'login',
  remote = null,
  timers = makeTimers(),
  values = {},
  stored = {},
  ...options
} = {}) {
  const tab = { timers, values, remote, trends, feeds, toasts: [], changes: 0, requests: [] };
  tab.loggedIn = true;
  tab.visibility = makeVisibility();
  tab.hidden = new Set();
  tab.checks = [];
  tab.found = {};
  tab.searches = [];
  tab.checkAuthors = async (dids) => dids.filter((did) => tab.hidden.has(did));
  const getValue = (key, fallback) => values[key] ?? fallback;
  const setValue = (key, value) => (values[key] = value);
  tab.store = new RecordStore({ getValue, setValue, remote, timers, adapter: topicAdapter });
  tab.muteStore = new RecordStore({ getValue, setValue, remote, timers, adapter: muteAdapter });
  if (records.length > 0) {
    const topics = Object.fromEntries(records.map((r) => [r.topicId, r]));
    values[topicAdapter.gmKey] = JSON.stringify({ version: 1, topics });
  }
  const answer = (value) => (typeof value === 'function' ? value() : value);
  tab.source = {
    mode,
    ready: async () => tab.loggedIn,
    isRateLimited: () => false,
    async getTrends() {
      tab.requests.push('trends');
      return answer(tab.trends);
    },
    async getPosts(id) {
      tab.requests.push(id);
      return answer(tab.feeds[id] ?? feed([]));
    },
    async search(filter, via) {
      tab.searches.push(via);
      const posts = ((await answer(tab.found[via])) ?? []).map((p) => ({ ...p, via }));
      return { posts, hiddenAuthors: [], cursor: null, oldestAt: null };
    },
    getHiddenAuthors(dids, inTurn) {
      tab.checks.push(dids);
      return tab.checkAuthors(dids, inTurn);
    },
  };
  const defaults = {
    enabled: true,
    alertsOn: false,
    filters: { keywords: [], categories: [] },
    toastsOn: true,
  };
  Object.assign(stored, { ...defaults, ...stored, ...options });
  tab.service = new TopicService();
  tab.start = () =>
    tab.service.init({
      store: tab.store,
      muteStore: tab.muteStore,
      source: tab.source,
      ...stored,
      getSettings: () => stored,
      showToasts: (toasts) => tab.toasts.push(...toasts),
      notify: () => tab.changes++,
      getValue,
      setValue,
      timers,
      visibility: tab.visibility,
    });
  tab.configure = (changes) => {
    Object.assign(stored, changes);
    tab.service.applyConfig(stored);
  };
  tab.topic = (id) => tab.service.getTopics().find((t) => t.topicId === id);
  tab.reported = (id) => tab.topic(id).posts.filter((p) => p.reportedAt).length;
  tab.start();
  return tab;
}

const ANNOUNCED_KEY = 'bluesky_navigator_topic_announced';
const announcedIds = (tab) => tab.service.getAnnounced().map((t) => t.topicId);

test('exports the event name and the singleton', () => {
  assert.equal(TOPICS_CHANGED_EVENT, 'bsky-nav-topics-changed');
  assert.ok(topicService instanceof TopicService);
});

// Watching

test('watch checks the topic at once and shows no toast', async () => {
  const tab = makeTab();
  await tab.timers.advance(5 * SEC);
  tab.requests.length = 0;
  tab.feeds.a = () => feed([post('old', T0 - HOUR), post('p1', tab.timers.now() + 1)]);
  assert.deepEqual(tab.service.watch(trend('a')), { ok: true });
  assert.equal(tab.service.isWatched('a'), true);
  await tab.timers.advance(5 * SEC);
  assert.deepEqual(tab.requests, ['a']);
  assert.deepEqual(
    tab.topic('a').posts.map((p) => p.uri),
    [uriOf('p1')]
  );
  assert.deepEqual(tab.toasts, []);
});

test('watch says when it is off or the limit is reached', () => {
  const records = Array.from({ length: 20 }, (_, i) => watchedSince(`t${i}`, T0));
  const tab = makeTab({ records });
  assert.deepEqual(tab.service.watch(trend('a')), { ok: false, reason: 'limit' });
  assert.deepEqual(tab.service.watch(trend('t1')), { ok: true });
  tab.configure({ enabled: false });
  assert.deepEqual(tab.service.watch(trend('a')), { ok: false, reason: 'disabled' });
});

test('unwatch and an immediate rewatch both take effect', () => {
  const tab = makeTab();
  tab.service.watch(trend('a'));
  tab.service.unwatch('a');
  assert.equal(tab.service.isWatched('a'), false);
  assert.deepEqual(tab.service.getTopics(), []);
  tab.service.watch(trend('a'));
  assert.equal(tab.service.isWatched('a'), true);
  tab.service.unwatch('a');
  assert.equal(tab.service.isWatched('a'), false);
});

test('after a rewatch, a stale copy of the old watch brings nothing back', async () => {
  const remote = fakeRemote();
  const tab = makeTab({ remote, records: [watchedSince('a', T0 - 30 * MIN)] });
  tab.feeds.a = feed([post('old1', T0 - 10 * MIN), post('old2', T0 - 5 * MIN)]);
  await tab.timers.advance(5 * SEC);
  const stale = tab.topic('a');
  assert.equal(stale.posts.length, 2);

  tab.service.unwatch('a');
  await tab.timers.advance(MIN);
  tab.service.watch(trend('a'));
  remote.table.a = stale;
  await tab.store.pull(['a']);
  await tab.timers.advance(3 * HOUR);
  assert.deepEqual(tab.topic('a').posts, []);
  assert.ok(tab.topic('a').clearedAt);
  assert.deepEqual(tab.toasts, []);
});

// Digests of watched topics

test('three topics due in one round give one toast', async () => {
  const ids = ['a', 'b', 'c'];
  const tab = makeTab({
    records: ids.map((id) => watchedSince(id, T0 - 2 * HOUR)),
    feeds: Object.fromEntries(ids.map((id) => [id, feed([post(id, T0 - MIN)])])),
  });
  await tab.timers.advance(MIN);
  assert.equal(tab.toasts.length, 1);
  assert.equal(tab.toasts[0].kind, 'topic');
  for (const id of ids) assert.equal(tab.reported(id), 1);
  await tab.timers.advance(3 * HOUR);
  assert.equal(tab.toasts.length, 1);
});

test('a digest takes along a topic due in 20 minutes, not one due in 40', async () => {
  const tab = makeTab({
    records: [
      watchedSince('a', T0 - 2 * HOUR),
      watchedSince('b', T0 - 40 * MIN),
      watchedSince('c', T0 - 20 * MIN),
    ],
    feeds: {
      a: feed([post('a', T0 - MIN)]),
      b: feed([post('b', T0 - MIN)]),
      c: feed([post('c', T0 - MIN)]),
    },
  });
  await tab.timers.advance(MIN);
  assert.equal(tab.toasts.length, 1);
  assert.deepEqual([tab.reported('a'), tab.reported('b'), tab.reported('c')], [1, 1, 0]);
});

test('topics that could only join do not start a digest', async () => {
  const tab = makeTab({
    records: [watchedSince('b', T0 - 40 * MIN)],
    feeds: { b: feed([post('b', T0 - MIN)]) },
  });
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.toasts, []);
  await tab.timers.advance(20 * MIN);
  assert.equal(tab.toasts.length, 1);
});

test('every post a digest counts is marked reported, and pushed straight away', async () => {
  const remote = fakeRemote();
  const ids = ['a', 'b', 'c', 'd'];
  const tab = makeTab({
    remote,
    records: ids.map((id) => watchedSince(id, T0 - 2 * HOUR)),
    feeds: Object.fromEntries(
      ids.map((id) => [id, feed([post(`${id}1`, T0 - MIN), post(`${id}2`, T0 - MIN)])])
    ),
  });
  // The last feed is read at 8.1 s, so the usual 5 s delay would push at 13.1 s
  await tab.timers.advance(9 * SEC);
  assert.equal(tab.toasts.length, 1);
  for (const id of ids) {
    assert.equal(tab.reported(id), 2);
    assert.equal(remote.table[id].posts.filter((p) => p.reportedAt).length, 2);
  }
});

/** A remote copy of topic `a` whose post another device has reported. */
function reportedElsewhere() {
  return {
    ...watchedSince('a', T0 - 2 * HOUR),
    baselined: true,
    lastAlertAt: iso(T0 - 1),
    known: [{ uri: uriOf('p1'), at: iso(T0 - MIN) }],
    posts: [post('p1', T0 - MIN, { reportedAt: iso(T0 - 1) })],
  };
}

test('posts another device already reported give no toast', async () => {
  const remote = fakeRemote();
  remote.table.a = reportedElsewhere();
  const tab = makeTab({
    remote,
    records: [watchedSince('a', T0 - 2 * HOUR)],
    feeds: { a: feed([post('p1', T0 - MIN)]) },
  });
  await tab.timers.advance(MIN);
  assert.ok(remote.selects.some((q) => q.includes('topicwatch:`a`')));
  assert.deepEqual(tab.toasts, []);
  assert.equal(tab.reported('a'), 1);
});

test('the toast is shown anyway if the remote copy cannot be read', async (t) => {
  t.mock.method(console, 'error', () => {});
  const remote = fakeRemote();
  remote.queryAll = async () => {
    throw new Error('offline');
  };
  const tab = makeTab({
    remote,
    records: [watchedSince('a', T0 - 2 * HOUR)],
    feeds: { a: feed([post('p1', T0 - MIN)]) },
  });
  await tab.timers.advance(MIN);
  assert.equal(tab.toasts.length, 1);
});

test('a digest waits for the first sync, which may bring reports from other devices', async () => {
  const remote = fakeRemote();
  const { queryAll } = remote;
  const loaded = deferred();
  remote.queryAll = async (query) => {
    if (query === 'SELECT * FROM topicwatch;') await loaded.promise;
    return queryAll(query);
  };
  const tab = makeTab({
    remote,
    records: [watchedSince('a', T0 - 2 * HOUR)],
    feeds: { a: feed([post('p1', T0 - MIN)]) },
  });
  const synced = tab.service.startSync();
  await tab.timers.advance(8 * SEC);
  assert.deepEqual(tab.toasts, []);
  remote.table.a = reportedElsewhere();
  loaded.resolve();
  await synced;
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.toasts, []);
  assert.equal(tab.reported('a'), 1);
});

test('toasts turned off while the remote copy is read: nothing is shown, posts are reported', async () => {
  const remote = fakeRemote();
  const reading = deferred();
  remote.queryAll = () => reading.promise;
  const tab = makeTab({
    remote,
    records: [watchedSince('a', T0 - 2 * HOUR)],
    feeds: { a: feed([post('p1', T0 - MIN)]) },
  });
  await tab.timers.advance(4 * SEC);
  tab.configure({ toastsOn: false });
  reading.resolve([]);
  await flush();
  assert.deepEqual(tab.toasts, []);
  assert.equal(tab.reported('a'), 1);
});

/** Topics `a` and `b`, both due, with the remote read before their digest held up. */
async function duringPull() {
  const remote = fakeRemote();
  const reading = deferred();
  remote.queryAll = () => reading.promise;
  const tab = makeTab({
    remote,
    records: [watchedSince('a', T0 - 2 * HOUR), watchedSince('b', T0 - 2 * HOUR)],
    feeds: { a: feed([post('a1', T0 - MIN)]), b: feed([post('b1', T0 - MIN)]) },
  });
  await tab.timers.advance(6 * SEC);
  assert.deepEqual(tab.toasts, []);
  return { tab, finish: () => reading.resolve([]) };
}

test('a round that ends during a slow pull does not repeat its digest', async () => {
  const { tab, finish } = await duringPull();
  await tab.timers.advance(11 * MIN);
  finish();
  await tab.timers.advance(MIN);
  assert.equal(tab.toasts.length, 1);
});

test('a topic unwatched during the pull is left out of the digest', async () => {
  const { tab, finish } = await duringPull();
  tab.service.unwatch('a');
  finish();
  await tab.timers.advance(SEC);
  assert.equal(tab.toasts.length, 1);
  assert.equal(tab.toasts[0].openTopicId, 'b');
  assert.equal(tab.toasts[0].action, "in a topic you're watching");
  assert.equal(tab.service.isWatched('a'), false);
});

test('posts listed during the pull are left out of the digest', async () => {
  const { tab, finish } = await duringPull();
  tab.service.markListed('a', [uriOf('a1')]);
  tab.service.markListed('b', [uriOf('b1')]);
  finish();
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.toasts, []);
});

test('posts already listed are not reported', async () => {
  const tab = makeTab({
    records: [watchedSince('a', T0 - 55 * MIN)],
    feeds: { a: feed([post('p1', T0 - MIN)]) },
  });
  await tab.timers.advance(MIN);
  tab.service.markListed('a', [uriOf('p1')]);
  const { changes } = tab;
  tab.service.markListed('a', [uriOf('p1')]);
  assert.equal(tab.changes, changes);
  await tab.timers.advance(2 * HOUR);
  assert.deepEqual(tab.toasts, []);
  assert.ok(tab.topic('a').posts[0].seenAt);
});

test('nothing is shown or marked while the page is hidden', async () => {
  const tab = makeTab({
    records: [watchedSince('a', T0 - 2 * HOUR)],
    feeds: {
      a: () => {
        tab.visibility.set(true);
        return feed([post('p1', T0 - MIN)]);
      },
    },
  });
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.toasts, []);
  assert.equal(tab.reported('a'), 0);
  tab.feeds.a = feed([post('p1', T0 - MIN)]);
  tab.visibility.set(false);
  await tab.timers.advance(10 * MIN);
  assert.equal(tab.toasts.length, 1);
});

test('with toasts off posts are reported and new topics taken, but nothing is shown', async () => {
  const tab = makeTab({
    toastsOn: false,
    alertsOn: true,
    filters: { keywords: ['match'], categories: [] },
    records: [watchedSince('a', T0 - 2 * HOUR)],
    trends: [trend('x')],
    feeds: { a: feed([post('p1', T0 - MIN)]) },
  });
  await tab.timers.advance(MIN);
  assert.equal(tab.reported('a'), 1);
  assert.ok(tab.topic('a').lastAlertAt);
  assert.deepEqual(announcedIds(tab), []);

  tab.trends = [trend('x'), trend('y', 2), trend('z', 3, { name: 'A match' })];
  await tab.timers.advance(10 * MIN);
  assert.deepEqual(announcedIds(tab), ['z'], 'a match is taken in its round');
  await tab.timers.advance(HOUR);
  assert.deepEqual(announcedIds(tab), ['z', 'y']);

  // What was taken isn't news once toasts are turned on
  tab.configure({ toastsOn: true });
  await tab.timers.advance(3 * HOUR);
  assert.deepEqual(tab.toasts, []);
});

test('with toasts off only one of two tabs reports and takes what is due', async () => {
  const timers = makeTimers();
  const values = roundJustRun();
  const options = { timers, values, toastsOn: false, alertsOn: true, trends: [trend('x')] };
  const tabs = [makeTab(options), makeTab(options)];
  let reports = 0;
  let taken = 0;
  for (const tab of tabs) {
    const push = tab.store.pushPending.bind(tab.store);
    tab.store.pushPending = () => {
      reports++;
      return push();
    };
    const write = tab.service.setValue;
    tab.service.setValue = (key, value) => {
      if (key === ANNOUNCED_KEY) taken++;
      write(key, value);
    };
  }
  await timers.advance(59 * SEC);
  tabs[0].store.save({ a: dueTopic() });
  await timers.advance(5 * MIN);
  assert.equal(reports, 1);
  assert.deepEqual(
    tabs.map((tab) => tab.reported('a')),
    [1, 1]
  );
  await timers.advance(5 * MIN);
  for (const tab of tabs) tab.trends = [trend('x'), trend('y', 2)];
  await timers.advance(2 * HOUR);
  assert.equal(taken, 1);
  assert.deepEqual(tabs.map(announcedIds), [['y'], ['y']]);
  assert.deepEqual([...tabs[0].toasts, ...tabs[1].toasts], []);
});

test('with toasts off a hidden page reports nothing', async () => {
  const tab = makeTab({ toastsOn: false, values: roundJustRun(), records: [dueTopic()] });
  tab.visibility.set(true);
  await tab.timers.advance(5 * MIN);
  assert.equal(tab.reported('a'), 0);
  tab.visibility.set(false);
  await tab.timers.advance(MIN);
  assert.equal(tab.reported('a'), 1);
});

// New trending topics

test('a match toasts in its round; other new topics wait for the hourly digest', async () => {
  const tab = makeTab({
    alertsOn: true,
    filters: { keywords: ['bridge'], categories: [] },
    trends: [trend('x')],
  });
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.toasts, []);
  tab.trends = [
    trend('x'),
    trend('m', 2, { name: 'Bridge closed' }),
    trend('n1', 3),
    trend('n2', 4),
    trend('n3', 5),
  ];
  await tab.timers.advance(10 * MIN);
  assert.deepEqual(
    tab.toasts.map((t) => t.author),
    ['Bridge closed']
  );
  await tab.timers.advance(35 * MIN);
  assert.equal(tab.toasts.length, 1);
  await tab.timers.advance(20 * MIN);
  assert.deepEqual(
    tab.toasts.map((t) => t.author),
    ['Bridge closed', '3 new trending topics']
  );
  await tab.timers.advance(2 * HOUR);
  assert.equal(tab.toasts.length, 2);
});

/**
 * A tab that was hidden while its second round read the trends, with `count` new matches and
 * one other new topic among them.
 */
async function hiddenWithMatches(count = 1, options = {}) {
  const tab = makeTab({
    alertsOn: true,
    filters: { keywords: ['bridge'], categories: [] },
    trends: [trend('x')],
    ...options,
  });
  await tab.timers.advance(MIN);
  const matches = Array.from({ length: count }, (_, i) =>
    trend(`m${i}`, i + 2, { name: `Bridge ${i}` })
  );
  tab.trends = () => {
    tab.visibility.set(true);
    return [trend('x'), ...matches, trend('n', 9)];
  };
  await tab.timers.advance(10 * MIN);
  assert.deepEqual(tab.toasts, []);
  tab.trends = [trend('x')];
  return tab;
}
const authors = (tab) => tab.toasts.map((t) => t.author);

test('matches found while hidden are toasted when the page is visible, once', async () => {
  const tab = await hiddenWithMatches(2);
  tab.visibility.set(false);
  await tab.timers.advance(SEC);
  assert.deepEqual(authors(tab), ['Bridge 0', 'Bridge 1']);
  tab.visibility.set(true);
  tab.visibility.set(false);
  await tab.timers.advance(3 * HOUR);
  assert.deepEqual(authors(tab), ['Bridge 0', 'Bridge 1', '1 new trending topic']);
});

test('more than three matches found while hidden make one toast', async () => {
  const tab = await hiddenWithMatches(4);
  tab.visibility.set(false);
  await tab.timers.advance(SEC);
  assert.deepEqual(authors(tab), ['4 new trending topics match your filters']);
});

test('a reload shows the matches found while hidden, without waiting for a round', async () => {
  const { values, timers } = await hiddenWithMatches();
  const reloaded = makeTab({
    values,
    timers,
    alertsOn: true,
    filters: { keywords: ['bridge'], categories: [] },
  });
  await timers.advance(SEC);
  assert.deepEqual(authors(reloaded), ['Bridge 0']);
});

test('two tabs that become visible together show held matches once', async () => {
  const one = await hiddenWithMatches();
  const { values, timers } = one;
  const two = makeTab({ values, timers, alertsOn: true });
  two.visibility.set(true);
  await timers.advance(SEC);
  assert.deepEqual(two.toasts, []);
  one.visibility.set(false);
  two.visibility.set(false);
  await timers.advance(SEC);
  assert.deepEqual([...authors(one), ...authors(two)], ['Bridge 0']);
});

test('held matches skip topics watched since', async () => {
  const tab = await hiddenWithMatches(2);
  tab.service.watch(trend('m0'));
  tab.visibility.set(false);
  await tab.timers.advance(SEC);
  assert.deepEqual(authors(tab), ['Bridge 1']);
});

test('matches held for over 24 hours go into the hourly digest', async () => {
  const tab = await hiddenWithMatches();
  await tab.timers.advance(25 * HOUR);
  tab.visibility.set(false);
  await tab.timers.advance(20 * MIN);
  // The other new topic is no longer news
  assert.deepEqual(authors(tab), ['1 new trending topic']);
});

test('with toasts off held matches are taken once the page is visible, without a toast', async () => {
  const tab = await hiddenWithMatches();
  tab.configure({ toastsOn: false });
  assert.deepEqual(announcedIds(tab), []);
  tab.visibility.set(false);
  await tab.timers.advance(MIN);
  assert.deepEqual(announcedIds(tab), ['m0']);
  tab.configure({ toastsOn: true });
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.toasts, []);
});

test('new topics give no toasts when their alerts are off, or for watched ones', async () => {
  const tab = makeTab({ trends: [trend('x')] });
  await tab.timers.advance(MIN);
  tab.trends = [trend('x'), trend('y', 2)];
  await tab.timers.advance(2 * HOUR);
  assert.deepEqual(tab.toasts, []);

  tab.configure({ alertsOn: true });
  tab.trends = [trend('x'), trend('z', 2)];
  tab.service.watch(trend('z'));
  await tab.timers.advance(2 * HOUR);
  assert.deepEqual(tab.toasts, []);
});

test('"New" means the topic appeared since the list was last opened', async () => {
  const tab = makeTab({ trends: [trend('x')] });
  await tab.timers.advance(MIN);
  assert.equal(tab.service.isNewSinceOpened('x'), false);
  tab.trends = [trend('x'), trend('y', 2)];
  await tab.timers.advance(10 * MIN);
  tab.service.trendsOpened();
  assert.equal(tab.service.isNewSinceOpened('x'), false);
  assert.equal(tab.service.isNewSinceOpened('y'), true);
  assert.equal(tab.service.isNewSinceOpened('unknown'), false);
  // One that arrives during the visit is new too
  tab.trends = [trend('x'), trend('y', 2), trend('z', 3)];
  await tab.timers.advance(10 * MIN);
  assert.equal(tab.service.isNewSinceOpened('y'), true);
  assert.equal(tab.service.isNewSinceOpened('z'), true);
  await tab.timers.advance(31 * MIN);
  tab.service.trendsOpened();
  assert.equal(tab.service.isNewSinceOpened('y'), false);
  assert.equal(tab.service.isNewSinceOpened('z'), true);
  await tab.timers.advance(31 * MIN);
  tab.service.trendsOpened();
  assert.equal(tab.service.isNewSinceOpened('z'), false);
});

test('opening the list again within 30 minutes, even after a reload, is the same visit', async () => {
  const first = makeTab({ trends: [trend('x')] });
  const { timers, values } = first;
  await timers.advance(MIN);
  first.service.trendsOpened();
  await timers.advance(40 * MIN);
  first.trends = [trend('x'), trend('y', 2)];
  await timers.advance(10 * MIN);
  first.service.trendsOpened();
  assert.equal(first.service.isNewSinceOpened('y'), true);
  // Each opening moves the 30 minutes along
  let tab;
  for (let i = 0; i < 8; i++) {
    await timers.advance(5 * MIN);
    tab = makeTab({ timers, values });
    tab.service.trendsOpened();
    assert.equal(tab.service.isNewSinceOpened('y'), true);
  }
  await timers.advance(31 * MIN);
  tab.service.trendsOpened();
  assert.equal(tab.service.isNewSinceOpened('y'), false);
});

// Topics over time

test('a watched topic that leaves the trending list stays and still reports', async () => {
  const tab = makeTab({ trends: [trend('a')] });
  await tab.timers.advance(MIN);
  tab.service.watch(trend('a'));
  await tab.timers.advance(MIN);
  tab.trends = [trend('x')];
  tab.feeds.a = feed([post('p1', T0 + 5 * MIN)]);
  await tab.timers.advance(2 * HOUR);
  assert.ok(tab.topic('a'));
  assert.equal(tab.toasts.length, 1);
  assert.equal(tab.toasts[0].openTopicId, 'a');
});

test('a topic whose feed is gone ends without a toast', async () => {
  const tab = makeTab({
    records: [watchedSince('a', T0 - 2 * HOUR)],
    feeds: { a: feed([], { status: 'gone' }) },
  });
  await tab.timers.advance(MIN);
  assert.ok(tab.topic('a').endedAt);
  assert.deepEqual(tab.toasts, []);
});

test('a check that missed a page does not end the topic', async () => {
  const tab = makeTab({
    records: [watchedSince('a', T0 - 3 * DAY)],
    feeds: { a: feed([post('p1', T0 - 2 * DAY)], { partial: true }) },
  });
  await tab.timers.advance(MIN);
  assert.equal(tab.topic('a').endedAt, null);
});

test('stored posts by an author now muted or blocked disappear', async () => {
  const tab = makeTab({
    records: [watchedSince('a', T0 - 30 * MIN)],
    feeds: { a: feed([post('p1', T0 - MIN)]) },
  });
  await tab.timers.advance(MIN);
  assert.equal(tab.topic('a').posts.length, 1);
  tab.feeds.a = feed([], { hiddenAuthors: ['did:plc:bob'] });
  await tab.timers.advance(2 * HOUR);
  assert.deepEqual(listedPosts(tab.topic('a'), tab.timers.now(), tab.service.postOptions()), []);
  assert.deepEqual(tab.toasts, []);
});

/** A post by its own author, `did:plc:<name>`. */
const postBy = (name, id = name) => post(id, T0 - MIN, { authorDid: `did:plc:${name}` });
const listed = (tab, id) =>
  listedPosts(tab.topic(id), tab.timers.now(), tab.service.postOptions()).map((p) => p.uri);

test('an author muted after a post was found is left out of the digest, for good', async () => {
  const tab = makeTab({
    records: [watchedSince('a', T0 - 55 * MIN)],
    feeds: { a: feed([postBy('bob'), postBy('eve')]) },
  });
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.toasts, []);
  assert.equal(tab.topic('a').posts.length, 2);
  // Bluesky leaves the posts out of the feed and says nothing about why
  tab.hidden.add('did:plc:eve');
  tab.feeds.a = feed([postBy('bob')]);
  await tab.timers.advance(10 * MIN);
  assert.deepEqual(
    tab.toasts.map((t) => t.author),
    ['Topic a: 1 new post']
  );
  assert.deepEqual(tab.checks.flat().sort(), ['did:plc:bob', 'did:plc:eve']);
  tab.hidden.clear();
  await tab.timers.advance(5 * HOUR);
  assert.equal(tab.toasts.length, 1);
  assert.deepEqual(listed(tab, 'a'), [uriOf('bob')]);
});

test('no digest is shown if every post left is by a muted author', async () => {
  const tab = makeTab({
    records: [watchedSince('a', T0 - 2 * HOUR), watchedSince('b', T0 - 40 * MIN)],
    feeds: { a: feed([postBy('eve')]), b: feed([postBy('bob')]) },
  });
  tab.hidden.add('did:plc:eve');
  await tab.timers.advance(MIN);
  // Topic b could only have joined
  assert.deepEqual(tab.toasts, []);
  assert.equal(tab.reported('b'), 0);
});

test('a digest waits until its authors can be checked', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const tab = makeTab({
    records: [watchedSince('a', T0 - 2 * HOUR)],
    feeds: { a: feed([postBy('bob')]) },
  });
  const { checkAuthors } = tab;
  tab.checkAuthors = async () => {
    throw new Error('Bluesky is down');
  };
  await tab.timers.advance(5 * MIN);
  assert.deepEqual(tab.toasts, []);
  assert.equal(tab.reported('a'), 0);
  assert.ok(tab.checks.length > 1);
  tab.checkAuthors = checkAuthors;
  await tab.timers.advance(MIN);
  assert.equal(tab.toasts.length, 1);
});

test('posts that arrive while the authors are checked have theirs checked too', async () => {
  const answers = [deferred(), deferred()];
  const tab = makeTab({
    records: [{ ...watchedSince('a', T0 - 2 * HOUR), baselined: true, posts: [postBy('bob')] }],
    values: roundJustRun(),
  });
  tab.checkAuthors = async () => answers[tab.checks.length - 1].promise;
  await tab.timers.advance(10 * SEC);
  assert.deepEqual(tab.checks, [['did:plc:bob']]);
  tab.service._handleFeed('a', feed([postBy('bob'), postBy('eve')]));
  answers[0].resolve([]);
  await flush();
  assert.deepEqual(tab.checks[1], ['did:plc:eve']);
  assert.deepEqual(tab.toasts, []);
  answers[1].resolve(['did:plc:eve']);
  await flush();
  assert.equal(tab.toasts.length, 1);
  assert.equal(tab.toasts[0].author, 'Topic a: 1 new post');
});

test('posts listed one by one have their authors checked together while a check runs', async () => {
  const names = ['bob', 'eve', 'ann', 'eve2'];
  const tab = makeTab({
    records: [watchedSince('a', T0 - 10 * MIN)],
    feeds: { a: feed(names.map((name) => postBy(name.replace('2', ''), name))) },
  });
  await tab.timers.advance(MIN);
  const answers = [deferred(), deferred()];
  tab.checkAuthors = async () => answers[tab.checks.length - 1].promise;
  for (const name of names) tab.service.markListed('a', [uriOf(name)]);
  await flush();
  assert.deepEqual(tab.checks, [['did:plc:bob']]);
  answers[0].resolve([]);
  await flush();
  assert.deepEqual(tab.checks.slice(1), [['did:plc:eve', 'did:plc:ann']]);
  answers[1].resolve(['did:plc:eve']);
  await flush();
  assert.deepEqual(listed(tab, 'a').sort(), [uriOf('ann'), uriOf('bob')]);
  assert.equal(tab.checks.length, 2);
});

test('listing posts checks their authors, and hides them in every topic', async () => {
  const tab = makeTab({
    records: [watchedSince('a', T0 - 10 * MIN), watchedSince('b', T0 - 10 * MIN)],
    feeds: {
      a: feed([postBy('bob'), postBy('eve'), postBy('unlisted')]),
      b: feed([postBy('eve', 'other')]),
    },
  });
  await tab.timers.advance(MIN);
  tab.hidden.add('did:plc:eve');
  const answer = deferred();
  const { checkAuthors } = tab;
  tab.checkAuthors = async (dids) => {
    await answer.promise;
    return checkAuthors(dids);
  };
  tab.service.markListed('a', [uriOf('bob'), uriOf('eve')]);
  assert.deepEqual(listed(tab, 'a').sort(), [uriOf('bob'), uriOf('eve'), uriOf('unlisted')].sort());
  const { changes } = tab;
  answer.resolve();
  await flush();
  assert.deepEqual(tab.checks, [['did:plc:bob', 'did:plc:eve']]);
  assert.ok(tab.changes > changes);
  assert.deepEqual(listed(tab, 'a').sort(), [uriOf('bob'), uriOf('unlisted')].sort());
  assert.deepEqual(listed(tab, 'b'), []);
});

// Alerts between rounds

/** A topic found due by an earlier visit, with one unreported post. */
const dueTopic = (id = 'a') => ({
  ...watchedSince(id, T0 - 2 * HOUR),
  baselined: true,
  lastCheckedAt: iso(T0 - MIN),
  known: [{ uri: uriOf(id), at: iso(T0 - MIN) }],
  posts: [post(id, T0 - MIN)],
});
/** GM values that say another tab began a round some time ago. */
const roundRun = (agoMs) => ({
  bluesky_navigator_topic_round: JSON.stringify({ startedAt: T0 - agoMs, tabId: 'closed' }),
});
/** The last round is over, and the next one is due in 8 minutes. */
const roundJustRun = () => roundRun(2 * MIN);

test('a visit of a second gets the digest that is due, without a round', async () => {
  const tab = makeTab({ records: [dueTopic()], values: roundJustRun() });
  await tab.timers.advance(SEC);
  assert.equal(tab.toasts.length, 1);
  assert.deepEqual(tab.requests, []);
  assert.equal(tab.reported('a'), 1);
});

test('a page that becomes visible shows what is due at once', async () => {
  const tab = makeTab({ values: roundJustRun() });
  await tab.timers.advance(SEC);
  tab.visibility.set(true);
  tab.store.save({ a: dueTopic() });
  await tab.timers.advance(2 * MIN);
  assert.deepEqual(tab.toasts, []);
  tab.visibility.set(false);
  await tab.timers.advance(SEC);
  assert.equal(tab.toasts.length, 1);
  tab.visibility.set(true);
  tab.visibility.set(false);
  await tab.timers.advance(5 * MIN);
  assert.equal(tab.toasts.length, 1);
});

test('two visible tabs reaching the minute catch-up together show one digest', async () => {
  const timers = makeTimers();
  const values = roundJustRun();
  const one = makeTab({ timers, values });
  const two = makeTab({ timers, values });
  await timers.advance(59 * SEC);
  one.store.save({ a: dueTopic() });
  await timers.advance(SEC + 50);
  // Both have claimed the alerts, and neither has shown any
  assert.equal(one.toasts.length + two.toasts.length, 0);
  await timers.advance(50);
  assert.equal(one.toasts.length + two.toasts.length, 1);
  await timers.advance(5 * MIN);
  assert.equal(one.toasts.length + two.toasts.length, 1);
});

test('a tab whose claim is taken over during a slow pull leaves the digest to the other', async () => {
  const timers = makeTimers();
  const values = roundJustRun();
  const slow = fakeRemote();
  const reading = deferred();
  slow.queryAll = () => reading.promise;
  const one = makeTab({ timers, values, remote: slow, records: [dueTopic()] });
  await timers.advance(SEC);
  const two = makeTab({ timers, values });
  await timers.advance(50);
  // The second tab has claimed but not shown it yet
  reading.resolve([]);
  await flush();
  assert.equal(one.toasts.length + two.toasts.length, 0);
  await timers.advance(5 * MIN);
  assert.deepEqual([one.toasts.length, two.toasts.length], [0, 1]);
});

test('a round that ends while an alert waits for its claim adds to the same toast', async () => {
  const tab = makeTab({ values: roundJustRun(), records: [dueTopic()] });
  await tab.timers.advance(50);
  tab.service._handleFeed('a', feed([post('late', T0 - MIN)]));
  tab.service._handleRoundDone();
  assert.deepEqual(tab.toasts, []);
  await tab.timers.advance(5 * MIN);
  assert.deepEqual(
    tab.toasts.map((t) => t.author),
    ['Topic a: 2 new posts']
  );
});

test('a round that ends while an alert waits for a pull adds its topics to the same toast', async () => {
  const remote = fakeRemote();
  const reading = deferred();
  remote.queryAll = (query) => {
    remote.selects.push(query);
    return reading.promise;
  };
  const tab = makeTab({
    remote,
    records: [dueTopic('a'), watchedSince('b', T0 - 2 * HOUR)],
    values: roundJustRun(),
  });
  await tab.timers.advance(20 * SEC);
  assert.equal(remote.selects[0], 'SELECT * FROM topicwatch:`a`;');
  tab.service._handleFeed('b', feed([post('b', T0 - MIN)]));
  tab.service._handleRoundDone();
  reading.resolve([]);
  await tab.timers.advance(5 * MIN);
  assert.equal(tab.toasts.length, 1);
  assert.deepEqual([tab.reported('a'), tab.reported('b')], [1, 1]);
  assert.ok(remote.selects.includes('SELECT * FROM topicwatch:`b`;'));
});

test('a page hidden while its claim settles shows and marks nothing until it is back', async () => {
  const tab = makeTab({ values: roundJustRun(), records: [dueTopic()] });
  await tab.timers.advance(50);
  tab.visibility.set(true);
  await tab.timers.advance(5 * MIN);
  assert.deepEqual(tab.toasts, []);
  assert.equal(tab.reported('a'), 0);
  tab.visibility.set(false);
  await tab.timers.advance(SEC);
  assert.equal(tab.toasts.length, 1);
});

test('a page hidden and shown again while its claim settles still shows the digest once', async () => {
  const tab = makeTab({ values: roundJustRun(), records: [dueTopic()] });
  await tab.timers.advance(50);
  tab.visibility.set(true);
  tab.visibility.set(false);
  await tab.timers.advance(5 * MIN);
  assert.equal(tab.toasts.length, 1);
});

test('an alert asked for during one that then fails runs again at once', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const tab = makeTab({ values: roundJustRun(), records: [dueTopic()] });
  const { checkAuthors } = tab;
  let fail;
  tab.checkAuthors = () => new Promise((_, reject) => (fail = reject));
  await tab.timers.advance(SEC);
  assert.equal(tab.checks.length, 1);
  tab.checkAuthors = checkAuthors;
  tab.visibility.set(true);
  tab.visibility.set(false);
  // As when the page was hidden while a request waited for its turn
  fail(new Error('No requests can be made now'));
  await tab.timers.advance(SEC);
  assert.equal(tab.toasts.length, 1);
});

for (const outcome of ['settled', 'failed']) {
  test(`a digest due at start waits until the first sync has ${outcome}`, async (t) => {
    t.mock.method(console, 'error', () => {});
    const remote = fakeRemote();
    const syncing = deferred();
    const { queryAll } = remote;
    remote.queryAll = async (query) => {
      await syncing.promise;
      if (outcome === 'failed') throw new Error('offline');
      return queryAll(query);
    };
    const tab = makeTab({ remote, values: roundJustRun(), records: [dueTopic()] });
    tab.service.startSync();
    await tab.timers.advance(3 * MIN);
    assert.deepEqual(tab.toasts, []);
    syncing.resolve();
    await tab.timers.advance(SEC);
    assert.equal(tab.toasts.length, 1);
  });
}

test('the minute catch-up leaves a running round to make one toast of all its topics', async () => {
  const ids = Array.from({ length: 18 }, (_, i) => `t${i}`);
  const values = { ...roundJustRun() };
  const tab = makeTab({
    values,
    records: ids.map((id) => watchedSince(id, T0 - 2 * HOUR)),
    feeds: Object.fromEntries(ids.map((id) => [id, feed([post(id, T0 - MIN)])])),
  });
  // The round begins at 8 min and takes over 36 s; the catch-ups come 30 s into it
  await tab.timers.advance(7 * MIN + 30 * SEC);
  tab.visibility.set(true);
  tab.visibility.set(false);
  await tab.timers.advance(5 * MIN);
  assert.equal(tab.toasts.length, 1);
  assert.equal(tab.requests.length, 19);
});

// Alerts that wait for a round

/** Topic `a` after 15 hours away: one post stored, two more in the feed. */
const afterTimeAway = (options = {}) => ({
  records: [dueTopic()],
  values: roundRun(15 * HOUR),
  feeds: { a: feed(['a', 'b', 'c'].map((id) => post(id, T0 - MIN))) },
  ...options,
});
const headlines = (tab) => tab.toasts.map((t) => t.author);

test('after time away, one toast covers the stored posts and those the round finds', async () => {
  const tab = makeTab({ ...afterTimeAway(), values: roundRun(MIN), feeds: {} });
  tab.visibility.set(true);
  await tab.timers.advance(15 * HOUR);
  const nowMs = tab.timers.now();
  tab.feeds.a = feed([
    post('a', T0 - MIN),
    ...Array.from({ length: 100 }, (_, i) => post(`n${i}`, nowMs - i * MIN)),
  ]);
  tab.visibility.set(false);
  await tab.timers.advance(10 * SEC);
  assert.deepEqual(headlines(tab), ['Topic a: 101 new posts']);
  await tab.timers.advance(30 * MIN);
  assert.equal(tab.toasts.length, 1);
});

test('a page load with a round due waits for it too', async () => {
  const tab = makeTab(afterTimeAway());
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.toasts, []);
  await tab.timers.advance(9 * SEC);
  assert.deepEqual(headlines(tab), ['Topic a: 3 new posts']);
});

test('a round that takes over 25 seconds holds the stored posts back no longer', async () => {
  const slow = deferred();
  const tab = makeTab(afterTimeAway({ trends: () => slow.promise }));
  await tab.timers.advance(25 * SEC - 1);
  assert.deepEqual(tab.toasts, []);
  await tab.timers.advance(200);
  assert.deepEqual(headlines(tab), ['Topic a: 1 new post']);
});

for (const [what, spoil] of [
  ['refused at login', (tab) => (tab.loggedIn = false)],
  ['stuck at login', (tab) => (tab.source.ready = () => new Promise(() => {}))],
  ['rate limited', (tab) => (tab.source.isRateLimited = () => true)],
]) {
  test(`a round ${what} delays an alert by 25 seconds at most`, async (t) => {
    t.mock.method(console, 'warn', () => {});
    const tab = makeTab(afterTimeAway({ records: [] }));
    spoil(tab);
    // Checking authors needs the login as well, so what is due here is a new-topics digest
    tab.configure({ alertsOn: true });
    const seen = { firstSeenAt: iso(T0 - HOUR), lastSeenAt: iso(T0 - HOUR) };
    tab.values.bluesky_navigator_topic_memory = JSON.stringify({
      version: 1,
      ids: { x: seen },
      pending: [{ ...trend('x'), at: iso(T0 - HOUR) }],
      held: [],
      lastDigestAt: iso(T0 - 2 * HOUR),
    });
    await tab.timers.advance(25 * SEC - 1);
    assert.deepEqual(tab.toasts, []);
    await tab.timers.advance(200);
    assert.deepEqual(headlines(tab), ['1 new trending topic']);
  });
}

test('a round whose requests all fail does not hold the alert past its end', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const fail = () => {
    throw new Error('HTTP 502');
  };
  const tab = makeTab(afterTimeAway({ trends: fail, feeds: { a: fail } }));
  await tab.timers.advance(5 * SEC);
  assert.deepEqual(headlines(tab), ['Topic a: 1 new post']);
});

test('an alert waits for a round in another tab, until 25 seconds after its start', async () => {
  const tab = makeTab(afterTimeAway({ values: roundRun(10 * SEC) }));
  await tab.timers.advance(5 * SEC);
  // What the other tab finds
  tab.store.save({ a: { ...dueTopic(), posts: ['a', 'b'].map((id) => post(id, T0 - MIN)) } });
  await tab.timers.advance(10 * SEC - 1);
  assert.deepEqual(tab.toasts, []);
  await tab.timers.advance(200);
  assert.deepEqual(tab.requests, []);
  assert.deepEqual(headlines(tab), ['Topic a: 2 new posts']);
});

test("the minute catch-up waits for another window's round too", async () => {
  const timers = makeTimers();
  const values = roundRun(9 * MIN + 5 * SEC);
  const records = ['a', 'b', 'c', 'd', 'e'].map((id) => watchedSince(id, T0 - 2 * HOUR));
  const feeds = Object.fromEntries(
    records.map(({ topicId }) => [topicId, feed([post(topicId, T0 - MIN)])])
  );
  const one = makeTab({ timers, values, records, feeds });
  const two = makeTab({ timers, values, feeds });
  await timers.advance(5 * MIN);
  // The round began at 55 s, and both catch-ups came at 60 s, with some topics read
  assert.equal(one.requests.length + two.requests.length, 6);
  assert.equal(one.toasts.length + two.toasts.length, 1);
});

test('a tab hidden during the wait and shown again shows one toast, with everything', async () => {
  const tab = makeTab(afterTimeAway());
  await tab.timers.advance(SEC);
  tab.visibility.set(true);
  await tab.timers.advance(500);
  tab.visibility.set(false);
  await tab.timers.advance(MIN);
  assert.deepEqual(headlines(tab), ['Topic a: 3 new posts']);
});

test('a tab hidden before its round could begin waits anew for it once shown again', async () => {
  const tab = makeTab(afterTimeAway());
  const { ready } = tab.source;
  const login = deferred();
  tab.source.ready = () => login.promise;
  await tab.timers.advance(5 * SEC);
  tab.visibility.set(true);
  await tab.timers.advance(19 * SEC);
  tab.source.ready = ready;
  login.resolve(true);
  await flush();
  tab.visibility.set(false);
  // The first wait would end while this round is still reading
  await tab.timers.advance(MIN);
  assert.deepEqual(headlines(tab), ['Topic a: 3 new posts']);
});

test('a tab hidden during the wait for longer shows nothing until it is back', async () => {
  const tab = makeTab(afterTimeAway());
  await tab.timers.advance(SEC);
  tab.visibility.set(true);
  await tab.timers.advance(HOUR);
  assert.deepEqual(tab.toasts, []);
  tab.visibility.set(false);
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.toasts, []);
  await tab.timers.advance(5 * SEC);
  assert.deepEqual(headlines(tab), ['Topic a: 3 new posts']);
});

test('a round reads the topics that are due for an alert first', async () => {
  const records = [
    ...['b', 'c'].map((id) => watchedSince(id, T0 - 30 * MIN)),
    { ...dueTopic(), lastCheckedAt: iso(T0 - HOUR) },
  ];
  const on = makeTab({ records });
  await on.timers.advance(MIN);
  assert.deepEqual(on.requests, ['trends', 'a', 'b', 'c']);
  const off = makeTab({ records, toastsOn: false });
  await off.timers.advance(MIN);
  assert.deepEqual(off.requests, ['trends', 'a', 'b', 'c'], 'also with toasts off');
});

test('an hourly digest that is due is shown on a short visit; a quiet hour is not used up', async () => {
  const setup = { alertsOn: true, trends: [trend('x')] };
  const first = makeTab(setup);
  const { timers, values } = first;
  await timers.advance(MIN);
  first.trends = [trend('x'), trend('y', 2)];
  await timers.advance(10 * MIN);
  first.visibility.set(true);
  await timers.advance(2 * HOUR);
  const claimRound = () =>
    (values.bluesky_navigator_topic_round = JSON.stringify({
      startedAt: timers.now() - 2 * MIN,
      tabId: 'closed',
    }));
  claimRound();
  const second = makeTab({ ...setup, timers, values });
  await timers.advance(SEC);
  assert.deepEqual(
    second.toasts.map((t) => t.author),
    ['1 new trending topic']
  );
  second.visibility.set(true);
  await timers.advance(2 * HOUR);
  // Nothing new yet at the start of this visit, but the round finds a topic
  const third = makeTab({ ...setup, timers, values, trends: [trend('x'), trend('z', 2)] });
  await timers.advance(5 * SEC);
  assert.deepEqual(
    third.toasts.map((t) => t.author),
    ['1 new trending topic']
  );
});

test('unconfirmed posts are alerted about only without a login', async () => {
  const unconfirmed = feed([post('p1', T0 - MIN, { unfiltered: true })]);
  const seed = () => ({
    records: [watchedSince('a', T0 - 2 * HOUR)],
    feeds: { a: unconfirmed },
  });
  const loggedIn = makeTab(seed());
  const loggedOut = makeTab({ ...seed(), mode: 'public' });
  await loggedIn.timers.advance(MIN);
  await loggedOut.timers.advance(MIN);
  assert.deepEqual(loggedIn.service.postOptions(), { includeUnfiltered: false });
  assert.deepEqual(loggedOut.service.postOptions(), { includeUnfiltered: true });
  assert.equal(loggedIn.toasts.length, 0);
  assert.equal(loggedOut.toasts.length, 1);
});

// Settings, status and other tabs

test('turning topics off stops the checks and keeps the records', async () => {
  const tab = makeTab({ records: [watchedSince('a', T0)] });
  await tab.timers.advance(MIN);
  tab.configure({ enabled: false });
  assert.equal(tab.service.isEnabled(), false);
  tab.requests.length = 0;
  await tab.timers.advance(HOUR);
  assert.deepEqual(tab.requests, []);
  assert.ok(tab.topic('a'));
  tab.configure({ enabled: true });
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.requests, ['trends', 'a']);
});

test('answers that arrive after topics are turned off are ignored', async () => {
  const trends = deferred();
  const first = makeTab({ alertsOn: true, trends: () => trends.promise });
  await first.timers.advance(SEC);
  first.configure({ enabled: false });
  trends.resolve([trend('x')]);
  await flush();
  assert.deepEqual(first.service.getTrends(), []);

  const posts = deferred();
  const second = makeTab({
    records: [watchedSince('a', T0 - 2 * HOUR)],
    feeds: { a: () => posts.promise },
  });
  await second.timers.advance(5 * SEC);
  assert.deepEqual(second.requests, ['trends', 'a']);
  second.configure({ enabled: false });
  posts.resolve(feed([post('p1', T0 - MIN)]));
  await flush();
  assert.deepEqual(second.topic('a').posts, []);
  assert.deepEqual(second.toasts, []);
});

test('status tells a failed login and the public API apart', async () => {
  const tab = makeTab();
  tab.loggedIn = false;
  await tab.timers.advance(MIN);
  assert.equal(tab.service.status(), 'loginFailed');
  tab.loggedIn = true;
  await tab.timers.advance(10 * MIN);
  assert.equal(tab.service.status(), 'ok');
  // What a tab with a login stored says nothing about one without
  assert.equal(makeTab({ mode: 'public', values: tab.values }).service.status(), 'public');
});

test('two tabs make one toast, and the other tab picks up what was read', async () => {
  const shared = { timers: makeTimers(), values: {} };
  const setup = {
    ...shared,
    trends: [trend('x')],
    feeds: { a: feed([post('p1', T0 - MIN)]) },
  };
  const one = makeTab({ ...setup, records: [watchedSince('a', T0 - 2 * HOUR)] });
  const two = makeTab(setup);
  await shared.timers.advance(MIN);
  assert.equal(one.toasts.length + two.toasts.length, 1);
  assert.equal(one.requests.length + two.requests.length, 2);
  const other = one.requests.length ? two : one;
  const { changes } = other;
  other.visibility.set(true);
  other.visibility.set(false);
  assert.equal(other.changes, changes + 1);
  for (const tab of [one, two]) {
    assert.deepEqual(
      tab.service.getTrends().map((t) => t.topicId),
      ['x']
    );
    assert.equal(tab.reported('a'), 1);
  }
});

/** Two tabs over the same storage and settings. */
async function twoTabs(options) {
  const stored = { ...options };
  const one = makeTab({ stored, trends: [trend('x')] });
  const { timers, values } = one;
  await timers.advance(MIN);
  const two = makeTab({ timers, values, stored, trends: [trend('x')] });
  return { one, two, timers };
}

test('a tab follows alerts turned on in another tab', async () => {
  const { one, two, timers } = await twoTabs();
  two.configure({ alertsOn: true });
  two.visibility.set(true);
  one.trends = [trend('x'), trend('y', 2)];
  await timers.advance(2 * HOUR);
  assert.deepEqual(
    one.toasts.map((t) => t.author),
    ['1 new trending topic']
  );
});

test('a tab follows filters changed in another tab', async () => {
  const { one, two, timers } = await twoTabs({ alertsOn: true });
  two.configure({ filters: { keywords: ['bridge'], categories: [] } });
  two.visibility.set(true);
  one.trends = [trend('x'), trend('y', 2, { name: 'Bridge closed' })];
  await timers.advance(11 * MIN);
  assert.deepEqual(
    one.toasts.map((t) => t.author),
    ['Bridge closed']
  );
});

test('a tab follows topics turned off, and on again, in another tab', async () => {
  const { one, two, timers } = await twoTabs();
  two.configure({ enabled: false });
  const before = one.requests.length;
  await timers.advance(HOUR);
  assert.equal(one.requests.length, before);
  assert.equal(one.service.isEnabled(), false);
  assert.deepEqual(one.service.watch(trend('a')), { ok: false, reason: 'disabled' });
  two.configure({ enabled: true });
  two.visibility.set(true);
  await timers.advance(11 * MIN);
  assert.ok(one.requests.length > before);
});

test('an answer that arrives after another tab turned topics off is ignored', async () => {
  const answer = deferred();
  const stored = {};
  const tab = makeTab({ stored, trends: () => answer.promise });
  await tab.timers.advance(SEC);
  stored.enabled = false;
  answer.resolve([trend('x')]);
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.service.getTrends(), []);
});

test('a second visible window redraws within a minute of new data, and only then', async () => {
  const timers = makeTimers();
  const values = {};
  const setup = { timers, values, trends: [trend('x')] };
  const one = makeTab(setup);
  const two = makeTab(setup);
  await timers.advance(2 * MIN);
  const other = one.requests.length > 0 ? two : one;
  assert.ok(other.changes > 0);
  const { changes } = other;
  await timers.advance(5 * MIN);
  assert.equal(other.changes, changes);
  const reader = other === one ? two : one;
  reader.service.watch(trend('x'));
  await timers.advance(MIN);
  assert.ok(other.changes > changes);
  assert.equal(other.service.isWatched('x'), true);
});

test('a topic id that names an object method is not watched', () => {
  const tab = makeTab();
  assert.equal(tab.service.isWatched('constructor'), false);
  tab.service.unwatch('constructor');
  tab.service.markListed('constructor', ['x']);
  assert.deepEqual(tab.service.getTopics(), []);
});

test('unreadable stored trends load as none', () => {
  const values = {};
  makeTab({ values });
  for (const text of ['{', '[]', '{"version":1,"trends":5}', '{"version":1,"trends":[null,{}]}']) {
    values.bluesky_navigator_topic_trending = text;
    assert.deepEqual(makeTab({ values }).service.getTrends(), []);
  }
});

// Tag reads: every trending topic, read after the watched ones

const tagIds = Array.from({ length: 25 }, (_, i) => `x${i}`);
const fact = (id) => ({ uri: uriOf(id), at: T0 });

test('a digest comes before the first tag read', async () => {
  const tab = makeTab({
    records: [watchedSince('a', T0 - 2 * HOUR)],
    feeds: { a: feed([post('p1', T0 - MIN)]) },
    getTagReads: () => tagIds,
  });
  let toastsAtFirst = null;
  tab.feeds.x0 = () => {
    toastsAtFirst = tab.toasts.length;
    return feed([]);
  };
  // As the real source does, in turn with the reads
  tab.checkAuthors = async (dids, inTurn) => {
    await inTurn(async () => {});
    return [];
  };
  await tab.timers.advance(2 * MIN);
  assert.equal(toastsAtFirst, 1);
  assert.deepEqual(tab.requests, ['trends', 'a', ...tagIds]);
});

test('the digest after time away is the same, and as soon, with 25 tag reads', async () => {
  const shownAt = [];
  for (const getTagReads of [() => [], () => tagIds]) {
    const tab = makeTab(afterTimeAway({ getTagReads }));
    while (tab.toasts.length === 0 && tab.timers.now() < T0 + MIN) await tab.timers.advance(100);
    shownAt.push(tab.timers.now() - T0);
    await tab.timers.advance(5 * MIN);
    assert.deepEqual(headlines(tab), ['Topic a: 3 new posts']);
  }
  assert.equal(shownAt[0], shownAt[1]);
  assert.ok(shownAt[0] < 10 * SEC);
});

test('the minute catch-up shows what is due during tag reads', async () => {
  const timers = makeTimers();
  const tab = makeTab({ timers, getTagReads: () => tagIds });
  await timers.advance(30 * SEC);
  tab.store.save({ a: dueTopic() });
  // Slow enough to go on past the catch-up
  tab.source.getPosts = () =>
    new Promise((resolve) => timers.setTimeout(() => resolve(feed([])), SEC));
  await tab.timers.advance(31 * SEC);
  assert.notEqual(tab.service.poller.round, null);
  assert.equal(tab.toasts.length, 1);
});

test('feed listeners get watched and tag reads alike, until they unsubscribe', async () => {
  const facts = [fact('p1')];
  const gone = { status: 'gone', posts: [], hiddenAuthors: [], facts: [], partial: false };
  const tab = makeTab({
    records: [watchedSince('a', T0)],
    feeds: { a: feed([], { facts }), x: feed([], { facts, partial: true }), y: gone },
    getTagReads: () => ['x', 'y'],
  });
  const reads = [];
  const off = tab.service.onFeedRead((...args) => reads.push(args));
  await tab.timers.advance(MIN);
  assert.deepEqual(reads, [
    ['a', { status: 'ok', facts, partial: false }],
    ['x', { status: 'ok', facts, partial: true }],
    ['y', { status: 'gone', facts: [], partial: false }],
  ]);
  assert.deepEqual(
    tab.service.getTopics().map((t) => t.topicId),
    ['a']
  );
  off();
  await tab.timers.advance(10 * MIN);
  assert.equal(reads.length, 3);
});

test('trends listeners hear of a read before the tag reads are chosen', async () => {
  let ids = [];
  const tab = makeTab({ trends: [trend('x'), trend('y')], getTagReads: () => ids });
  const off = tab.service.onTrendsRead((trends) => (ids = trends.map((t) => t.topicId)));
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.requests, ['trends', 'x', 'y']);
  off();
  ids = [];
  await tab.timers.advance(10 * MIN);
  assert.deepEqual(ids, []);
});

test('a listener that throws stops neither the others nor the round', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const tab = makeTab({ records: [watchedSince('a', T0)], getTagReads: () => ['x'] });
  tab.feeds.a = feed([post('p1', T0 + 1)]);
  const heard = [];
  for (const listen of ['onFeedRead', 'onTrendsRead']) {
    tab.service[listen](() => {
      throw new Error('listener');
    });
    tab.service[listen](() => heard.push(listen));
  }
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.requests, ['trends', 'a', 'x']);
  assert.deepEqual(heard, ['onTrendsRead', 'onFeedRead', 'onFeedRead']);
  assert.equal(tab.topic('a').posts.length, 1);
});

test('topics turned off in another tab end the tag reads, and late answers are not passed on', async () => {
  const stored = {};
  const slow = deferred();
  const tab = makeTab({ stored, feeds: { x1: () => slow.promise }, getTagReads: () => tagIds });
  const reads = [];
  tab.service.onFeedRead((id) => reads.push(id));
  await tab.timers.advance(5 * SEC);
  assert.deepEqual(tab.requests, ['trends', 'x0', 'x1']);
  stored.enabled = false;
  slow.resolve(feed([]));
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.requests, ['trends', 'x0', 'x1']);
  assert.deepEqual(reads, ['x0']);
});

test('topics turned off in another tab between tag reads stop the next one', async () => {
  const stored = {};
  const tab = makeTab({ stored, getTagReads: () => tagIds });
  await tab.timers.advance(3 * SEC);
  assert.deepEqual(tab.requests, ['trends', 'x0']);
  stored.enabled = false;
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.requests, ['trends', 'x0']);
});

for (const stored of [true, false]) {
  for (const answers of [true, false]) {
    const what = `${stored ? 'a' : 'no'} stored post, an old tag read ${answers ? 'ending' : 'hanging'}`;
    test(`one full digest within 10 seconds of 15 hours away: ${what}`, async () => {
      const old = deferred();
      const tab = makeTab({
        records: [watchedSince('a', T0 - 2 * HOUR)],
        feeds: { x0: () => old.promise },
        getTagReads: () => tagIds,
      });
      await tab.timers.advance(5 * SEC);
      assert.deepEqual(tab.requests, ['trends', 'a', 'x0']);
      tab.visibility.set(true);
      if (stored) tab.store.save({ a: dueTopic() });
      await tab.timers.advance(15 * HOUR);
      const found = ['b', 'c'].map((id) => post(id, tab.timers.now() - HOUR));
      tab.feeds.a = feed([...(stored ? [post('a', T0 - MIN)] : []), ...found]);
      tab.visibility.set(false);
      await tab.timers.advance(100);
      if (answers) old.resolve(feed([]));
      await tab.timers.advance(10 * SEC);
      assert.deepEqual(headlines(tab), [`Topic a: ${stored ? 3 : 2} new posts`]);
      await tab.timers.advance(5 * MIN);
      assert.equal(tab.toasts.length, 1);
    });
  }
}

test('readTagsNow reads for tags at once, reading the trends first only if none are known', async () => {
  for (const known of [true, false]) {
    let on = false;
    const tab = makeTab({
      trends: known ? [trend('x')] : [],
      areTagsOn: () => on,
      getTagReads: () => (on ? tab.service.getTrends().map((t) => t.topicId) : []),
    });
    await tab.timers.advance(MIN);
    tab.requests.length = 0;
    tab.trends = [trend('x')];
    tab.service.readTagsNow();
    await tab.timers.advance(5 * SEC);
    assert.deepEqual(tab.requests, []);

    on = true;
    tab.service.readTagsNow();
    await tab.timers.advance(5 * SEC);
    assert.deepEqual(tab.requests, known ? ['x'] : ['trends', 'x']);
  }
});

test('readTagsNow does nothing while topics are off', async () => {
  const tab = makeTab({ areTagsOn: () => true, getTagReads: () => ['x'] });
  await tab.timers.advance(MIN);
  tab.requests.length = 0;
  tab.configure({ enabled: false });
  tab.service.readTagsNow();
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.requests, []);
});

// Posts found by search

/** A feed that gives a post to search quotes of, a link and a thread. */
const searchable = (posts) =>
  feed(posts, {
    targets: {
      quoted: [uriOf('root')],
      urls: ['https://news.test/story'],
      threads: [{ uri: uriOf('root'), replyCount: 3 }],
    },
  });
const viaOf = (tab, id) => tab.topic('a').posts.find((p) => p.uri === uriOf(id))?.via;

test('a digest does not wait for searches; the next one shows what they found', async () => {
  const quotes = deferred();
  const tab = makeTab({
    searchOn: true,
    records: [watchedSince('a', T0 - 2 * HOUR)],
    feeds: { a: searchable([post('p1', T0 - MIN)]) },
  });
  tab.found.quote = () => quotes.promise;
  await tab.timers.advance(10 * SEC);
  assert.deepEqual(tab.searches, ['quote']);
  assert.deepEqual(headlines(tab), ['Topic a: 1 new post']);

  const { changes } = tab;
  quotes.resolve([post('q1', T0 - MIN), post('q2', T0 - MIN)]);
  await flush();
  assert.equal(viaOf(tab, 'q1'), 'quote');
  assert.ok(tab.changes > changes);
  assert.equal(tab.topic('a').searchedAt, null);
  await tab.timers.advance(10 * SEC);
  assert.deepEqual(tab.searches, ['quote', 'link']);
  const searchedAt = Date.parse(tab.topic('a').searchedAt);
  assert.ok(searchedAt > T0 && searchedAt < T0 + 10 * SEC);

  await tab.timers.advance(50 * MIN);
  assert.equal(tab.toasts.length, 1);
  await tab.timers.advance(20 * MIN);
  assert.deepEqual(headlines(tab), ['Topic a: 1 new post', 'Topic a: 2 new posts']);
});

test('found posts are ignored for a topic stopped meanwhile and while topics are off', async () => {
  const stored = {};
  const shared = { timers: makeTimers(), values: {}, stored };
  const records = [watchedSince('a', T0), watchedSince('b', T0)];
  const one = makeTab({ ...shared, records });
  const two = makeTab(shared);
  await one.timers.advance(MIN);
  const found = {
    posts: [post('q1', T0 + 1, { via: 'quote' })],
    hiddenAuthors: [],
    searchedAt: iso(T0 + 1),
  };

  two.service.unwatch('a');
  const { changes } = one;
  one.service._handleFound('a', found);
  one.service._handleFound('never', found);
  assert.equal(one.changes, changes);
  assert.equal(one.service.isWatched('a'), false);

  stored.enabled = false;
  one.service._handleFound('b', found);
  assert.deepEqual(one.topic('b').posts, []);
  assert.equal(one.topic('b').searchedAt, null);
  stored.enabled = true;
  one.service._handleFound('b', found);
  assert.equal(one.topic('b').posts.length, 1);
});

test('a search page that brings nothing new saves nothing and notifies nobody', async () => {
  const tab = makeTab({ records: [watchedSince('a', T0)] });
  await tab.timers.advance(MIN);
  let saves = 0;
  const save = tab.store.save.bind(tab.store);
  tab.store.save = (map) => {
    saves++;
    return save(map);
  };
  const { changes } = tab;
  const page = {
    posts: [post('q1', T0 + 1, { via: 'quote' })],
    hiddenAuthors: [],
    searchedAt: null,
  };
  tab.service._handleFound('a', page);
  assert.deepEqual([saves, tab.changes - changes], [1, 1]);
  tab.service._handleFound('a', page);
  tab.service._handleFound('a', { ...page, posts: [] });
  assert.deepEqual([saves, tab.changes - changes], [1, 1]);
  tab.service._handleFound('a', { ...page, searchedAt: iso(tab.timers.now()) });
  assert.deepEqual([saves, tab.changes - changes], [2, 2]);
  assert.deepEqual(listed(tab, 'a'), [uriOf('q1')]);
});

test('authors a search shows to be muted or blocked have their stored posts hidden', async () => {
  const tab = makeTab({
    records: [watchedSince('a', T0 - 10 * MIN)],
    feeds: { a: feed([postBy('bob'), postBy('eve')]) },
  });
  await tab.timers.advance(MIN);
  tab.service._handleFound('a', { posts: [], hiddenAuthors: ['did:plc:eve'], searchedAt: null });
  assert.deepEqual(listed(tab, 'a'), [uriOf('bob')]);
});

for (const [settings, searches] of [
  [{ searchOn: true, repliesOn: true }, ['quote', 'link', 'reply']],
  [{ searchOn: true, repliesOn: false }, ['quote', 'link']],
  [{ searchOn: false, repliesOn: true }, ['reply']],
  [{ searchOn: false, repliesOn: false }, []],
]) {
  test(`searches made with ${JSON.stringify(settings)}`, async () => {
    const tab = makeTab({
      ...settings,
      records: [watchedSince('a', T0)],
      feeds: { a: searchable([]) },
    });
    await tab.timers.advance(MIN);
    assert.deepEqual(tab.searches, searches);
  });
}

test('search settings saved in another tab apply to the next request', async () => {
  const stored = { searchOn: true, repliesOn: false };
  const quotes = deferred();
  const tab = makeTab({
    stored,
    records: [watchedSince('a', T0)],
    feeds: { a: searchable([]) },
  });
  tab.found.quote = () => quotes.promise;
  await tab.timers.advance(10 * SEC);
  assert.deepEqual(tab.searches, ['quote']);
  Object.assign(stored, { searchOn: false, repliesOn: true });
  quotes.resolve([]);
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.searches, ['quote', 'reply']);
});

test('topics turned off in another tab end the searches', async () => {
  const stored = { searchOn: true, repliesOn: true };
  const tab = makeTab({
    stored,
    records: [watchedSince('a', T0)],
    feeds: { a: searchable([]) },
  });
  while (tab.searches.length === 0 && tab.timers.now() < T0 + MIN) await tab.timers.advance(100);
  assert.deepEqual(tab.searches, ['quote']);
  stored.enabled = false;
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.searches, ['quote']);
  assert.equal(tab.service.isEnabled(), false);
});

test('feed listeners are not told about found posts', async () => {
  const tab = makeTab({
    searchOn: true,
    records: [watchedSince('a', T0)],
    feeds: { a: searchable([]) },
  });
  tab.found.quote = [post('q1', T0 + 1)];
  const reads = [];
  tab.service.onFeedRead((id) => reads.push(id));
  await tab.timers.advance(MIN);
  assert.equal(viaOf(tab, 'q1'), 'quote');
  assert.deepEqual(reads, ['a']);
});

test('a digest checks the authors of found posts for mutes too', async () => {
  const tab = makeTab({
    searchOn: true,
    records: [watchedSince('a', T0 - 55 * MIN)],
    feeds: { a: searchable([postBy('bob')]) },
  });
  tab.found.quote = [postBy('eve')];
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.toasts, []);
  assert.equal(viaOf(tab, 'eve'), 'quote');
  tab.hidden.add('did:plc:eve');
  tab.found.quote = [];
  await tab.timers.advance(10 * MIN);
  assert.deepEqual(tab.checks.flat().sort(), ['did:plc:bob', 'did:plc:eve']);
  assert.deepEqual(headlines(tab), ['Topic a: 1 new post']);
  assert.deepEqual(listed(tab, 'a'), [uriOf('bob')]);
});

// The least time between two digests

/** The digests shown so far, and the ms of each, collected every second for `ms`. */
async function digestTimes(tabs, ms) {
  const { timers } = tabs[0];
  const count = () => tabs.reduce((sum, tab) => sum + tab.toasts.length, 0);
  const times = [];
  for (const end = timers.now() + ms; timers.now() < end; ) {
    await timers.advance(SEC);
    while (times.length < count()) times.push(timers.now() - T0);
  }
  return times;
}

test('what searches find over some minutes gives one digest, and the rest one more', async () => {
  const ids = Array.from({ length: 20 }, (_, i) => `t${i}`);
  const tab = makeTab({
    searchOn: true,
    records: ids.map((id) => watchedSince(id, T0 - 2 * HOUR)),
    feeds: Object.fromEntries(ids.map((id) => [id, searchable([])])),
  });
  let finds = 0;
  // Each topic's search finds one post
  tab.found.quote = () => (finds < 20 ? [post(`q${finds++}`, T0 - MIN)] : []);
  const times = await digestTimes([tab], 40 * MIN);
  assert.equal(finds, 20);
  assert.equal(times.length, 2, `digests at ${times}`);
  assert.ok(times[0] < 3 * MIN);
  assert.ok(times[1] - times[0] >= 9 * MIN && times[1] - times[0] <= 11 * MIN, `${times}`);
  for (const id of ids) assert.equal(tab.reported(id), 1);
});

test('a digest held back is shown within a minute of its time, without a round', async () => {
  const tab = makeTab({
    records: [dueTopic(), { ...watchedSince('b', T0 - DAY), lastAlertAt: iso(T0 - 6 * MIN) }],
    values: roundJustRun(),
  });
  assert.deepEqual(await digestTimes([tab], 3 * MIN - SEC), []);
  const [shownAt] = await digestTimes([tab], 2 * MIN);
  assert.ok(shownAt >= 3 * MIN && shownAt <= 4 * MIN + SEC, `shown at ${shownAt}`);
  assert.deepEqual(tab.requests, []);
  assert.equal(tab.reported('a'), 1);
});

test('a last alert in the future holds no digest back', async () => {
  const future = { ...watchedSince('b', T0 - DAY), lastAlertAt: iso(T0 + DAY) };
  const tab = makeTab({ records: [dueTopic(), future], values: roundJustRun() });
  await tab.timers.advance(SEC);
  assert.equal(tab.toasts.length, 1);

  // Nor does it hide a recent one
  const recent = { ...watchedSince('c', T0 - DAY), lastAlertAt: iso(T0 - MIN) };
  const held = makeTab({ records: [dueTopic(), future, recent], values: roundJustRun() });
  await held.timers.advance(5 * MIN);
  assert.deepEqual(held.toasts, []);
});

test('a second tab waits after a digest of the first, and both show the next one once', async () => {
  const shared = { timers: makeTimers(), values: roundJustRun() };
  const one = makeTab({ ...shared, records: [dueTopic()] });
  await one.timers.advance(SEC);
  assert.equal(one.toasts.length, 1);
  const two = makeTab(shared);
  two.store.save({ ...two.store.load(), b: dueTopic('b') });
  const times = await digestTimes([one, two], 20 * MIN);
  // The first digest is counted in the first second
  assert.equal(times.length, 2);
  assert.ok(times[1] >= 9 * MIN && times[1] <= 11 * MIN, `${times}`);
  assert.equal(two.reported('b'), 1);
});

test('a digest on another device, found while reading the synced copies, holds the rest back', async () => {
  const remote = fakeRemote();
  const tab = makeTab({ remote, records: [dueTopic(), dueTopic('b')], values: roundJustRun() });
  await tab.service.startSync();
  remote.table.a = { ...dueTopic(), lastAlertAt: iso(T0 - MIN), updatedAt: iso(T0 - MIN) };
  remote.table.a.posts = [post('a', T0 - MIN, { reportedAt: iso(T0 - MIN) })];
  await tab.timers.advance(5 * MIN);
  assert.deepEqual(tab.toasts, []);
  await tab.timers.advance(6 * MIN);
  assert.deepEqual(headlines(tab), ['Topic b: 1 new post']);
});

test('a due topic whose digest is held back is still read first', async () => {
  const tab = makeTab({
    records: [
      { ...watchedSince('b', T0 - DAY), lastAlertAt: iso(T0 - MIN) },
      { ...dueTopic(), lastCheckedAt: iso(T0 - HOUR) },
    ],
  });
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.requests, ['trends', 'a', 'b']);
  assert.deepEqual(tab.toasts, []);
});

test('a digest held back does not hold back the hourly one for new trending topics', async () => {
  const tab = makeTab({ alertsOn: true, records: [dueTopic()], trends: [trend('x')] });
  const b = watchedSince('b', T0 - DAY);
  tab.store.save({ ...tab.store.load(), b: { ...b, lastAlertAt: iso(T0) } });
  // `b` is alerted about again and again, in another tab
  for (let minute = 1; minute <= 75; minute++) {
    await tab.timers.advance(MIN);
    if (minute === 5) tab.trends = [trend('x'), trend('n', 2)];
    tab.store.save({ ...tab.store.load(), b: { ...b, lastAlertAt: iso(tab.timers.now()) } });
  }
  assert.deepEqual(headlines(tab), ['1 new trending topic']);
  assert.equal(tab.reported('a'), 0);
});

// Muted topics

const mutedIds = (tab) => tab.service.getMutes().map((m) => m.topicId);
/** What GM storage holds, to tell whether anything was written. */
const storedOf = (tab) => JSON.stringify(tab.values);
const factAt = (atMs) => ({ uri: uriOf('p1'), at: atMs });
const goneFeed = { status: 'gone', posts: [], hiddenAuthors: [], facts: [], partial: false };

test('mute and unmute take effect at once and tell the page', () => {
  const tab = makeTab();
  const { changes } = tab;
  assert.equal(tab.service.mute(trend('a')).ok, true);
  assert.equal(tab.service.isMuted('a'), true);
  assert.equal(tab.changes, changes + 1);
  tab.service.unmute('a');
  assert.equal(tab.service.isMuted('a'), false);
  assert.deepEqual(tab.service.getMutes(), []);
  assert.equal(tab.changes, changes + 2);
  tab.service.unmute('a');
  assert.equal(tab.changes, changes + 2);
  // In the same millisecond as the removal
  tab.service.mute(trend('a'));
  assert.equal(tab.service.isMuted('a'), true);
  tab.service.unmute('a');
  assert.equal(tab.service.isMuted('a'), false);
});

test('getMutes gives the newest first', async () => {
  const tab = makeTab();
  for (const id of ['a', 'b', 'c']) {
    tab.service.mute(trend(id));
    await tab.timers.advance(SEC);
  }
  assert.deepEqual(mutedIds(tab), ['c', 'b', 'a']);
  assert.equal(tab.service.getMutes()[0].name, 'Topic c');
});

test('a refused mute changes nothing: a watched topic stays watched', () => {
  const tab = makeTab({ records: [watchedSince('w', T0 - HOUR)] });
  for (let i = 0; i < 20; i++) assert.equal(tab.service.mute(trend(`t${i}`)).ok, true);
  const before = storedOf(tab);
  assert.deepEqual(tab.service.mute(trend('w')), { ok: false, reason: 'limit' });
  assert.equal(storedOf(tab), before);
  // One already muted isn't one more
  assert.equal(tab.service.mute(trend('t3')).ok, true);
  tab.service.unmute('t0');
  assert.equal(tab.service.isWatched('w'), true);
  tab.configure({ enabled: false });
  assert.deepEqual(tab.service.mute(trend('w')), { ok: false, reason: 'disabled' });
  assert.equal(tab.service.isWatched('w'), true);
  assert.equal(tab.service.isMuted('w'), false);
});

test('a refused watch leaves a muted topic muted', () => {
  const records = Array.from({ length: 20 }, (_, i) => watchedSince(`t${i}`, T0));
  const tab = makeTab({ records });
  tab.service.mute(trend('a'));
  assert.deepEqual(tab.service.watch(trend('a')), { ok: false, reason: 'limit' });
  assert.equal(tab.service.isMuted('a'), true);
});

test('watching a muted topic unmutes it, and muting it again stops the watch', () => {
  const tab = makeTab();
  tab.service.mute(trend('a'));
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(tab.service.watch(trend('a')), { ok: true });
    assert.deepEqual([tab.service.isWatched('a'), tab.service.isMuted('a')], [true, false]);
    assert.equal(tab.service.mute(trend('a')).ok, true);
    assert.deepEqual([tab.service.isWatched('a'), tab.service.isMuted('a')], [false, true]);
  }
  // Nothing comes back from storage either
  const reloaded = makeTab({ values: tab.values, timers: tab.timers });
  assert.deepEqual([reloaded.service.isWatched('a'), reloaded.service.isMuted('a')], [false, true]);
});

/** A tab that watches `a` with one post seen, one reported and one neither. */
function watchingTab(options) {
  const record = {
    ...watchedSince('a', T0 - 2 * HOUR),
    baselined: true,
    lastAlertAt: iso(T0 - MIN),
    known: ['p1', 'p2', 'p3'].map((id) => ({ uri: uriOf(id), at: iso(T0 - HOUR) })),
    posts: [
      post('p1', T0 - HOUR, { seenAt: iso(T0 - MIN), hidden: false }),
      post('p2', T0 - HOUR, { reportedAt: iso(T0 - MIN), hidden: false }),
      post('p3', T0 - HOUR, { hidden: false }),
    ],
  };
  const tab = makeTab({ records: [record], values: roundJustRun(), ...options });
  return { tab, record };
}

test('muting a watched topic leaves a tombstone; undo restores the watch and removes the mute', async () => {
  const { tab, record } = watchingTab();
  const { changes } = tab;
  const muted = tab.service.mute(trend('a'));
  assert.equal(tab.changes, changes + 1);
  assert.deepEqual([tab.service.isWatched('a'), tab.service.isMuted('a')], [false, true]);
  const tombstone = tab.store.load().a;
  assert.ok(tombstone.removedAt);
  assert.deepEqual(tombstone.posts, []);

  await tab.timers.advance(5 * SEC);
  muted.undo();
  assert.equal(tab.changes, changes + 2);
  assert.deepEqual([tab.service.isWatched('a'), tab.service.isMuted('a')], [true, false]);
  const restored = tab.store.load().a;
  assert.deepEqual(restored.posts, record.posts);
  assert.deepEqual(restored.known, record.known);
  assert.equal(restored.lastAlertAt, record.lastAlertAt);
  assert.ok(restored.watchedAt > tombstone.removedAt);

  // A second click does nothing
  tab.service.unwatch('a');
  const before = storedOf(tab);
  muted.undo();
  assert.equal(storedOf(tab), before);
});

test('a stopped topic comes back as it was, once, and not over a later mute or watch', async () => {
  const { tab, record } = watchingTab();
  const undo = tab.service.unwatch('a');
  assert.equal(tab.service.isWatched('a'), false);
  assert.equal(tab.service.unwatch('a'), undefined);
  await tab.timers.advance(5 * SEC);
  assert.equal(undo(), true);
  const restored = tab.store.load().a;
  assert.deepEqual(restored.posts, record.posts);
  assert.deepEqual(restored.known, record.known);
  // A second time there is nothing to do
  const before = storedOf(tab);
  assert.equal(undo(), true);
  assert.equal(storedOf(tab), before);

  const again = tab.service.unwatch('a');
  tab.service.mute(trend('a'));
  assert.equal(again(), false);
  assert.deepEqual([tab.service.isWatched('a'), tab.service.isMuted('a')], [false, true]);
});

test('undo without a former watch only removes the mute', () => {
  const tab = makeTab();
  tab.service.mute(trend('a')).undo();
  assert.deepEqual([tab.service.isWatched('a'), tab.service.isMuted('a')], [false, false]);
});

test('a restored watch outlives old copies of it on another device', async () => {
  const remote = fakeRemote();
  const { tab, record } = watchingTab({ remote });
  const { undo } = tab.service.mute(trend('a'));
  await tab.timers.advance(6 * SEC);
  assert.ok(remote.table.a.removedAt);
  assert.equal(remote.mutes.a.removedAt, null);
  undo();
  remote.table.a = record;
  await tab.timers.advance(6 * SEC);
  assert.deepEqual(remote.table.a.posts, record.posts);
  assert.equal(remote.table.a.removedAt, null);
  assert.ok(remote.mutes.a.removedAt);
  assert.equal(tab.service.isWatched('a'), true);
});

test('undo works after a sync or another tab wrote in between', async () => {
  const { tab, record } = watchingTab();
  const { undo } = tab.service.mute(trend('a'));
  await tab.timers.advance(SEC);
  // Another device muted the topic too, a little later, and another tab muted a second one
  const nowIso = iso(tab.timers.now());
  tab.muteStore.save({ a: createMute(trend('a', 1, { name: 'Renamed' }), nowIso) });
  tab.muteStore.save({ b: createMute(trend('b'), nowIso) });
  tab.store.save({ c: watchedSince('c', tab.timers.now()) });
  await tab.timers.advance(SEC);
  undo();
  assert.deepEqual(mutedIds(tab), ['b']);
  assert.deepEqual(tab.topic('a').posts, record.posts);
  assert.equal(tab.service.isWatched('c'), true);
});

test('undo does nothing if the mute was removed meanwhile, also if it was made again', async () => {
  for (const again of [false, true]) {
    const { tab } = watchingTab();
    const { undo } = tab.service.mute(trend('a'));
    await tab.timers.advance(SEC);
    const other = makeTab({ values: tab.values, timers: tab.timers });
    other.service.unmute('a');
    if (again) other.service.mute(trend('a'));
    const before = storedOf(tab);
    undo();
    assert.equal(storedOf(tab), before);
    assert.deepEqual([tab.service.isWatched('a'), tab.service.isMuted('a')], [false, again]);
  }
});

test('undo of a mute that was there already leaves it', () => {
  const tab = makeTab();
  tab.service.mute(trend('a'));
  tab.service.mute(trend('a')).undo();
  assert.equal(tab.service.isMuted('a'), true);
});

test('a mute says whether it is new, and its undo whether it worked', async () => {
  const tab = makeTab();
  const first = tab.service.mute(trend('a'));
  assert.equal(first.isNew, true);
  const again = tab.service.mute(trend('a'));
  assert.deepEqual([again.ok, again.isNew, again.undo()], [true, false, false]);
  assert.equal(first.undo(), true);
  assert.equal(first.undo(), false);

  // Removed and made again in another tab
  const { undo } = tab.service.mute(trend('a'));
  await tab.timers.advance(SEC);
  const other = makeTab({ values: tab.values, timers: tab.timers });
  other.service.unmute('a');
  other.service.mute(trend('a'));
  assert.equal(undo(), false);
  // A mute that this tab hasn't heard of isn't new either
  other.service.mute(trend('b'));
  assert.equal(tab.service.mute(trend('b')).isNew, false);
});

test('a topic muted on one device and watched on another keeps what was done last', async () => {
  for (const [muted, watched] of [
    [T0 - MIN, T0 - HOUR],
    [T0 - HOUR, T0 - MIN],
  ]) {
    const remote = fakeRemote();
    remote.mutes.a = createMute(trend('a'), iso(muted));
    const tab = makeTab({ remote, records: [watchedSince('a', watched)] });
    await tab.service.startSync();
    const isMuteLast = muted > watched;
    assert.equal(tab.service.isMuted('a'), isMuteLast);
    assert.equal(tab.service.isWatched('a'), !isMuteLast);
    await tab.timers.advance(MIN);
    assert.equal(Boolean(remote.mutes.a.removedAt), !isMuteLast);
    assert.equal(Boolean(remote.table.a.removedAt), isMuteLast);
  }
});

/** A tab that muted `a` before its first sync brought the watch that another device made. */
async function mutedBeforeSync() {
  const { record } = watchingTab();
  const remote = fakeRemote();
  remote.table.a = record;
  const { queryAll } = remote;
  const loaded = deferred();
  remote.queryAll = async (query) => {
    if (query === 'SELECT * FROM topicwatch;') await loaded.promise;
    return queryAll(query);
  };
  const tab = makeTab({ remote });
  const synced = tab.service.startSync();
  await flush();
  const { undo } = tab.service.mute(trend('a'));
  await tab.timers.advance(SEC);
  loaded.resolve();
  await synced;
  await tab.timers.advance(6 * SEC);
  assert.deepEqual([tab.service.isWatched('a'), tab.service.isMuted('a')], [false, true]);
  assert.ok(remote.table.a.removedAt);
  return { tab, remote, record, undo };
}

test('undo restores a watch that a sync brought only after the mute', async () => {
  const { tab, remote, record, undo } = await mutedBeforeSync();
  undo();
  assert.deepEqual([tab.service.isWatched('a'), tab.service.isMuted('a')], [true, false]);
  assert.deepEqual(tab.topic('a').posts, record.posts);
  await tab.timers.advance(6 * SEC);
  assert.equal(remote.table.a.removedAt, null);
  assert.deepEqual(remote.table.a.posts, record.posts);
  assert.ok(remote.mutes.a.removedAt);
});

test('a watch ended by an earlier mute is not restored by the undo of a later one', async () => {
  for (const unmutedHere of [true, false]) {
    const { tab, undo } = await mutedBeforeSync();
    const unmuter = unmutedHere ? tab : makeTab({ values: tab.values, timers: tab.timers });
    unmuter.service.unmute('a');
    const later = tab.service.mute(trend('a'));
    undo();
    assert.equal(tab.service.isMuted('a'), true);
    later.undo();
    assert.deepEqual([tab.service.isWatched('a'), tab.service.isMuted('a')], [false, false]);
  }
});

test('a watch or mute that ended by an old one of the other kind stays ended', async () => {
  for (const isMuteLast of [true, false]) {
    // Around 30 days, after which tombstones are deleted
    for (const days of [29, 30, 40]) {
      const [older, newer] = [T0 - (days + 10) * DAY, T0 - days * DAY + SEC];
      const remote = fakeRemote();
      remote.mutes.a = createMute(trend('a'), iso(isMuteLast ? newer : older));
      const tab = makeTab({ remote, records: [watchedSince('a', isMuteLast ? older : newer)] });
      await tab.service.startSync();
      await tab.timers.advance(MIN);
      const loser = isMuteLast ? remote.table.a : remote.mutes.a;
      assert.ok(loser.removedAt, `${days} days, mute last: ${isMuteLast}`);

      if (isMuteLast) tab.service.unmute('a');
      else tab.service.unwatch('a');
      await tab.timers.advance(MIN);
      const { values, timers } = tab;
      const reloaded = makeTab({ remote, values, timers });
      await reloaded.service.startSync();
      const { service } = reloaded;
      assert.deepEqual([service.isWatched('a'), service.isMuted('a')], [false, false]);
    }
  }
});

test('startSync brings and sends mutes, and tells the page', async () => {
  const remote = fakeRemote();
  remote.mutes.b = createMute(trend('b'), iso(T0 - MIN));
  const tab = makeTab({ remote });
  tab.service.mute(trend('a'));
  const { changes } = tab;
  await tab.service.startSync();
  assert.deepEqual(mutedIds(tab), ['a', 'b']);
  assert.ok(tab.changes > changes);
  assert.deepEqual(Object.keys(remote.mutes).sort(), ['a', 'b']);
});

/** A remote that logs the requests about muted topics in `muteLog`. */
function loggedRemote() {
  const remote = fakeRemote();
  remote.muteLog = [];
  for (const name of ['queryAll', 'exec']) {
    const send = remote[name];
    remote[name] = (query) => {
      if (query.includes('topicmute')) remote.muteLog.push(query);
      return send(query);
    };
  }
  return remote;
}
const MUTE_REQUESTS = ['DEFINE TABLE IF NOT EXISTS topicmute;', 'SELECT * FROM topicmute;'];

test('with nothing muted, a page load reads the synced mutes and stores nothing', async () => {
  const remote = loggedRemote();
  const tab = makeTab({ remote });
  await tab.service.startSync();
  assert.deepEqual(remote.muteLog, MUTE_REQUESTS);
  assert.equal(tab.values[muteAdapter.gmKey], undefined);
});

test('mutes are synced once topics are turned on, and only once', async () => {
  const remote = loggedRemote();
  remote.mutes.b = createMute(trend('b'), iso(T0 - MIN));
  const tab = makeTab({ remote, enabled: false });
  await tab.service.startSync();
  await tab.timers.advance(HOUR);
  assert.deepEqual(remote.muteLog, []);

  const { changes } = tab;
  tab.configure({ enabled: true });
  await tab.timers.advance(SEC);
  assert.deepEqual(remote.muteLog, MUTE_REQUESTS);
  assert.deepEqual(mutedIds(tab), ['b']);
  assert.ok(tab.changes > changes);

  tab.configure({ enabled: false });
  tab.configure({ enabled: true });
  await tab.timers.advance(MIN);
  assert.deepEqual(remote.muteLog, MUTE_REQUESTS);
});

test('mutes are synced once a tab notices that another one turned topics on again', async () => {
  const remote = loggedRemote();
  remote.mutes.b = createMute(trend('b'), iso(T0 - MIN));
  const stored = {};
  const tab = makeTab({ remote, stored });
  // Turned off elsewhere while this page loaded
  stored.enabled = false;
  tab.visibility.set(false);
  await tab.service.startSync();
  await tab.timers.advance(5 * MIN);
  assert.deepEqual(remote.muteLog, []);

  stored.enabled = true;
  await tab.timers.advance(MIN);
  assert.deepEqual(remote.muteLog, MUTE_REQUESTS);
  assert.deepEqual(mutedIds(tab), ['b']);
});

test('matches held while topics are off wait for the sync of the mutes', async () => {
  const { values, timers } = await hiddenWithMatches(2);
  const remote = fakeRemote();
  remote.mutes.m0 = createMute(trend('m0'), iso(timers.now()));
  const { queryAll } = remote;
  const loaded = deferred();
  remote.queryAll = async (query) => {
    if (query === 'SELECT * FROM topicmute;') await loaded.promise;
    return queryAll(query);
  };
  const tab = makeTab({ values, timers, remote, alertsOn: true, enabled: false });
  await tab.service.startSync();
  tab.configure({ enabled: true });
  await timers.advance(5 * SEC);
  assert.deepEqual(tab.toasts, []);
  loaded.resolve();
  await timers.advance(SEC);
  assert.deepEqual(authors(tab), ['Bridge 1']);
});

test('the page is told of synced mutes that were asked about before the sync ended', async () => {
  const remote = fakeRemote();
  remote.mutes.b = createMute(trend('b'), iso(T0 - MIN));
  const [selected, pushed] = [deferred(), deferred()];
  const { queryAll, exec } = remote;
  remote.queryAll = async (query) => {
    if (query === 'SELECT * FROM topicmute;') await selected.promise;
    return queryAll(query);
  };
  let isPushing = false;
  remote.exec = async (query) => {
    if (query.startsWith('UPSERT topicmute')) {
      isPushing = true;
      await pushed.promise;
    }
    return exec(query);
  };
  const tab = makeTab({ remote });
  tab.service.mute(trend('a'));
  const synced = tab.service.startSync();
  // The watched topics are through
  await flush();
  const { changes } = tab;
  selected.resolve();
  await flush();
  assert.equal(isPushing, true);
  // As the tag service does when it looks at the settings
  assert.deepEqual(mutedIds(tab), ['a', 'b']);
  assert.equal(tab.changes, changes);
  pushed.resolve();
  await synced;
  assert.equal(tab.changes, changes + 1);
});

test('a visible second window picks up a mute within a minute', async () => {
  const one = makeTab({ values: roundJustRun() });
  const two = makeTab({ values: one.values, timers: one.timers });
  await one.timers.advance(SEC);
  one.service.mute(trend('a'));
  two.service.mute(trend('b'));
  const { changes } = one;
  await one.timers.advance(MIN);
  assert.ok(one.changes > changes);
  for (const tab of [one, two]) {
    assert.deepEqual([tab.service.isMuted('a'), tab.service.isMuted('b')], [true, true]);
  }
});

test('a topic id that names an object method can be muted, and is not before', () => {
  const tab = makeTab();
  assert.equal(tab.service.isMuted('constructor'), false);
  tab.service.unmute('constructor');
  tab.service.mute(trend('constructor')).undo();
  assert.equal(tab.service.isMuted('constructor'), false);
  tab.service.mute(trend('constructor'));
  assert.deepEqual(mutedIds(tab), ['constructor']);
});

// Muted topics and alerts

test('a muted topic gives no match toast and is not in the hourly digest', async () => {
  const tab = makeTab({
    alertsOn: true,
    filters: { keywords: ['bridge'], categories: [] },
    trends: [trend('x')],
  });
  await tab.timers.advance(MIN);
  tab.service.mute(trend('m'));
  tab.service.mute(trend('n'));
  tab.trends = [
    trend('x'),
    trend('m', 2, { name: 'Bridge closed' }),
    trend('n', 3),
    trend('o', 4),
    trend('p', 5),
  ];
  await tab.timers.advance(11 * MIN);
  assert.deepEqual(tab.toasts, []);
  // Muted while waiting for the digest
  tab.service.mute(trend('o'));
  await tab.timers.advance(2 * HOUR);
  assert.deepEqual(authors(tab), ['1 new trending topic']);
});

test('a topic muted after the last read of the trends is left out of the hourly digest', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const tab = makeTab({ alertsOn: true, trends: [trend('x')] });
  await tab.timers.advance(MIN);
  tab.trends = [trend('x'), trend('n', 2), trend('o', 3)];
  await tab.timers.advance(10 * MIN);
  tab.trends = () => {
    throw new Error('offline');
  };
  const other = makeTab({ values: tab.values, timers: tab.timers });
  other.visibility.set(true);
  other.service.mute(trend('n'));
  await tab.timers.advance(HOUR);
  assert.deepEqual(authors(tab), ['1 new trending topic']);
});

test('a topic that was muted when it first appeared is not announced once unmuted', async () => {
  const tab = makeTab({ alertsOn: true, trends: [trend('x')] });
  await tab.timers.advance(MIN);
  tab.service.mute(trend('n'));
  tab.trends = [trend('x'), trend('n', 2)];
  await tab.timers.advance(10 * MIN);
  tab.service.unmute('n');
  await tab.timers.advance(2 * HOUR);
  assert.deepEqual(tab.toasts, []);
});

test('a topic muted in another tab after its match was held is not announced', async () => {
  const tab = await hiddenWithMatches(2);
  const other = makeTab({ values: tab.values, timers: tab.timers, alertsOn: true });
  other.visibility.set(true);
  other.service.mute(trend('m0'));
  tab.visibility.set(false);
  await tab.timers.advance(SEC);
  assert.deepEqual(authors(tab), ['Bridge 1']);
});

test('matches wait for the first sync, which may bring a mute from another device', async () => {
  const { values, timers } = await hiddenWithMatches(2);
  const remote = fakeRemote();
  remote.mutes.m0 = createMute(trend('m0'), iso(timers.now()));
  const { queryAll } = remote;
  const loaded = deferred();
  remote.queryAll = async (query) => {
    if (query === 'SELECT * FROM topicmute;') await loaded.promise;
    return queryAll(query);
  };
  const tab = makeTab({ values, timers, remote, alertsOn: true });
  tab.service.startSync();
  await timers.advance(5 * SEC);
  assert.deepEqual(tab.toasts, []);
  loaded.resolve();
  await timers.advance(SEC);
  assert.deepEqual(authors(tab), ['Bridge 1']);
});

// The end of a mute

/** A tab that muted `a` and is then away for `days`, with that feed answering afterwards. */
async function backAfter(days, answer) {
  const tab = makeTab({ getTagReads: () => ['a'] });
  tab.feeds.a = feed([], { facts: [factAt(T0 - HOUR)] });
  tab.service.mute(trend('a'));
  await tab.timers.advance(MIN);
  tab.visibility.set(true);
  await tab.timers.advance(days * DAY);
  assert.equal(tab.service.isMuted('a'), true);
  tab.feeds.a = answer(tab.timers.now());
  tab.visibility.set(false);
  // Being back is not enough, only a read can tell
  assert.equal(tab.service.isMuted('a'), true);
  await tab.timers.advance(MIN);
  return tab;
}

test('a read that finds nothing newer than 7 days ends a mute, also if the feed is gone', async () => {
  for (const answer of [
    (nowMs) => feed([], { facts: [factAt(nowMs - 8 * DAY)] }),
    () => feed([], { facts: [] }),
    () => goneFeed,
  ]) {
    const tab = await backAfter(20, answer);
    assert.equal(tab.service.isMuted('a'), false);
    assert.ok(tab.muteStore.load().a.removedAt);
  }
});

test('a mute outlasts any time away, and reads that fail, miss a page or find a newer post', async (t) => {
  t.mock.method(console, 'warn', () => {});
  for (const answer of [
    (nowMs) => feed([], { facts: [factAt(nowMs - 6 * DAY)] }),
    () => feed([], { facts: [], partial: true }),
    () => () => {
      throw new Error('offline');
    },
  ]) {
    const tab = await backAfter(20, answer);
    assert.equal(tab.service.isMuted('a'), true);
  }
  const tab = await backAfter(6, () => goneFeed);
  assert.equal(tab.service.isMuted('a'), true);
});

test('a read as watched that ends after the topic was muted counts for the mute', async () => {
  const answer = deferred();
  const tab = makeTab({
    records: [watchedSince('a', T0 - HOUR)],
    feeds: { a: () => answer.promise },
  });
  await tab.timers.advance(3 * SEC);
  assert.deepEqual(tab.requests, ['trends', 'a']);
  // The poller takes the topic as watched until this tab reads what the other one stored
  const other = makeTab({ values: tab.values, timers: tab.timers });
  other.service.mute(trend('a'));
  answer.resolve(feed([post('p1', T0)], { facts: [factAt(T0)] }));
  await tab.timers.advance(SEC);
  assert.equal(tab.service.isWatched('a'), false);
  assert.equal(tab.service.getMutes()[0].lastActiveAt, iso(T0));
});

test('reads after topics are turned off do nothing to a mute', async () => {
  const answer = deferred();
  const stored = {};
  const tab = makeTab({ stored, getTagReads: () => ['a'], feeds: { a: () => answer.promise } });
  tab.service.mute(trend('a'));
  await tab.timers.advance(3 * SEC);
  stored.enabled = false;
  answer.resolve(feed([], { facts: [factAt(T0)] }));
  await tab.timers.advance(SEC);
  assert.equal(tab.service.getMutes()[0].lastActiveAt, null);
});

// Announced topics

/** A tab that has just announced `y` (hourly) and `m` (a match). */
async function withAnnounced(options = {}) {
  const tab = makeTab({
    alertsOn: true,
    filters: { keywords: ['bridge'], categories: [] },
    trends: [trend('x')],
    ...options,
  });
  await tab.timers.advance(55 * MIN);
  tab.trends = [trend('x'), trend('y', 2), trend('m', 3, { name: 'Bridge closed' })];
  await tab.timers.advance(10 * MIN);
  return tab;
}

test('topics taken for toasts are announced, with what the bar shows of them', async () => {
  const tab = await withAnnounced();
  assert.deepEqual(authors(tab), ['Bridge closed', '1 new trending topic']);
  const [m, y] = tab.service.getAnnounced();
  assert.deepEqual(Object.keys(m).sort(), ['at', 'category', 'isMatch', 'link', 'name', 'topicId']);
  assert.equal(y.isMatch, undefined);
  assert.deepEqual([m.topicId, m.name, m.link], ['m', 'Bridge closed', '/topic/m']);
  assert.equal(y.topicId, 'y');
  assert.ok(Date.parse(m.at) > T0 + 55 * MIN && Date.parse(m.at) <= tab.timers.now());
});

test('the page is told when topics are announced', async () => {
  let atLastChange = [];
  const tab = makeTab({ alertsOn: true, trends: [trend('x')] });
  tab.service.notify = () => (atLastChange = announcedIds(tab));
  await tab.timers.advance(MIN);
  tab.trends = [trend('x'), trend('y', 2)];
  await tab.timers.advance(2 * HOUR);
  assert.deepEqual(atLastChange, ['y']);
});

for (const clear of ['trendsOpened', 'dismissAnnounced']) {
  test(`${clear} empties the announced topics, telling the page only if there were any`, async () => {
    const tab = await withAnnounced();
    const { changes } = tab;
    tab.service[clear]();
    assert.deepEqual(tab.service.getAnnounced(), []);
    assert.equal(tab.changes, changes + 1);
    tab.service[clear]();
    assert.equal(tab.changes, changes + 1);
    const reloaded = makeTab({ timers: tab.timers, values: tab.values, alertsOn: true });
    assert.deepEqual(reloaded.service.getAnnounced(), []);
  });
}

test('announced topics are dropped after 24 hours', async () => {
  const tab = await withAnnounced();
  const reloaded = makeTab({ timers: tab.timers, values: tab.values, alertsOn: true });
  assert.deepEqual(announcedIds(reloaded), ['m', 'y']);
  await tab.timers.advance(24 * HOUR);
  assert.deepEqual(announcedIds(tab), []);
});

test('announced topics since watched or muted are left out', async () => {
  const tab = await withAnnounced();
  tab.service.watch(trend('m'));
  assert.deepEqual(announcedIds(tab), ['y']);
  tab.service.mute(trend('y'));
  assert.deepEqual(announcedIds(tab), []);
});

test('one watched is kept if asked for, but not once it is muted or dismissed', async () => {
  const tab = await withAnnounced();
  const kept = (...ids) => tab.service.getAnnounced(new Set(ids)).map((t) => t.topicId);
  tab.service.watch(trend('m'));
  assert.deepEqual(kept(), ['y']);
  assert.deepEqual(kept('m'), ['m', 'y']);
  const { undo } = tab.service.mute(trend('m'));
  assert.deepEqual(kept('m'), ['y']);
  undo();
  assert.deepEqual(kept('m'), ['m', 'y']);
  tab.service.dismissAnnounced(new Set(['m', 'gone']));
  assert.deepEqual(kept('m'), ['y']);
  assert.deepEqual(storedAnnounced(tab), ['y']);
});

test('with matchesOnly the others are left out, and back once it is off', async () => {
  const tab = await withAnnounced({ matchesOnly: true });
  assert.deepEqual(authors(tab), ['Bridge closed', '1 new trending topic'], 'toasts stay the same');
  assert.deepEqual(announcedIds(tab), ['m']);
  // Closing the list and "Mark all" take nothing that isn't listed
  tab.service.settleAnnounced();
  tab.service.holdAnnounced(new Set(announcedIds(tab))).commit();
  assert.deepEqual(announcedIds(tab), []);
  tab.configure({ matchesOnly: false });
  assert.deepEqual(announcedIds(tab), ['y']);
});

test('with matchesOnly a watched topic is kept only if it is a match', async () => {
  const tab = await withAnnounced({ matchesOnly: true });
  for (const id of ['m', 'y']) tab.service.watch(trend(id));
  assert.deepEqual(
    tab.service.getAnnounced(new Set(['m', 'y'])).map((t) => t.topicId),
    ['m']
  );
});

test('an announced topic that matches later becomes a match, without another toast', async () => {
  const tab = await withAnnounced({ matchesOnly: true });
  const toasts = tab.toasts.length;
  tab.trends = tab.trends.map((t) =>
    t.topicId === 'y' ? { ...t, description: 'A bridge is closed' } : t
  );
  await tab.timers.advance(11 * MIN);
  assert.deepEqual(announcedIds(tab).sort(), ['m', 'y']);
  assert.equal(tab.toasts.length, toasts);
});

test('topics listed in the topics bar are new no longer, and only the matches stay announced', async () => {
  const tab = await withAnnounced({ matchesOnly: true });
  assert.equal(tab.service.isNewSinceOpened('y'), true);
  const { changes } = tab;
  tab.service.topicsListed(['x', 'y', 'm']);
  assert.equal(tab.changes, changes + 1);
  for (const id of ['y', 'm']) assert.equal(tab.service.isNewSinceOpened(id), false);
  assert.deepEqual(announcedIds(tab), ['m']);
  tab.configure({ matchesOnly: false });
  assert.deepEqual(announcedIds(tab), ['m'], 'the other one counts as seen');

  // What comes later is new, also after a reload and after a long while
  tab.trends = [...tab.trends, trend('z', 4)];
  await tab.timers.advance(11 * MIN);
  for (const wait of [0, 2 * HOUR]) {
    await tab.timers.advance(wait);
    const reloaded = makeTab({ timers: tab.timers, values: tab.values, alertsOn: true });
    assert.equal(reloaded.service.isNewSinceOpened('y'), false);
    assert.equal(reloaded.service.isNewSinceOpened('z'), true);
  }
});

test('a topic seen in the list before its digest has its toast, but is not announced', async () => {
  const tab = makeTab({ alertsOn: true, trends: [trend('x')] });
  await tab.timers.advance(5 * MIN);
  tab.trends = [trend('x'), trend('y', 2)];
  await tab.timers.advance(10 * MIN);
  assert.equal(tab.service.isNewSinceOpened('y'), true);
  tab.service.topicsListed(['x', 'y']);
  tab.trends = [...tab.trends, trend('z', 3)];
  await tab.timers.advance(2 * HOUR);
  assert.deepEqual(announcedIds(tab), ['z']);
  assert.ok(authors(tab).length > 0);
});

test('a visit to the trending list after that keeps what the topics bar had listed', async () => {
  const tab = await withAnnounced();
  tab.service.topicsListed(['y']);
  tab.service.trendsOpened();
  assert.equal(tab.service.isNewSinceOpened('y'), false);
  assert.deepEqual(announcedIds(tab), []);
});

// Dismissed topics

const DISMISSED_KEY = 'bluesky_navigator_topic_dismissed';

test('a dismissed topic is announced no longer, in any tab, and its watch goes on', async () => {
  const tab = await withAnnounced();
  const two = makeTab({ timers: tab.timers, values: tab.values, alertsOn: true });
  tab.service.watch(trend('m'));
  const { changes } = tab;
  tab.service.dismissTopic('m');
  assert.equal(tab.changes, changes + 1);
  assert.deepEqual(
    tab.service.getAnnounced(new Set(['m'])).map((t) => t.topicId),
    ['y'],
    'not even kept as watched'
  );
  assert.equal(tab.service.isWatched('m'), true);
  assert.equal(tab.service.isMuted('m'), false);
  tab.service.unwatch('m');
  assert.deepEqual(announcedIds(tab), ['y']);
  assert.equal(two.service.isDismissed('m'), true);
  two.service.dismissTopic('y');
  assert.deepEqual([tab, two].map(announcedIds), [[], []]);
  assert.equal(tab.service.isDismissed('m'), true, 'the other tab keeps what this one stored');
});

test('clearing, opening and listing topics dismiss none', async () => {
  const tab = await withAnnounced();
  tab.service.holdAnnounced(new Set(['y'])).commit();
  tab.service.topicsListed(['m', 'y']);
  tab.service.dismissAnnounced(new Set(['m']));
  tab.service.trendsOpened();
  assert.equal(tab.values[DISMISSED_KEY], undefined);
});

test('a second tab redraws once a topic is dismissed in the first', async () => {
  const tab = await withAnnounced();
  const two = makeTab({ timers: tab.timers, values: tab.values, trends: tab.trends });
  await tab.timers.advance(2 * MIN);
  const { changes } = two;
  tab.service.dismissTopic('x');
  await tab.timers.advance(MIN);
  assert.ok(two.changes > changes);
});

test('a topic dismissed while it waits has no toast and is not announced', async () => {
  const filters = { keywords: ['bridge'], categories: [] };
  const tab = makeTab({ alertsOn: true, filters, trends: [trend('x')] });
  await tab.timers.advance(5 * MIN);
  tab.trends = [trend('x'), trend('y', 2), trend('z', 3)];
  await tab.timers.advance(10 * MIN);
  tab.service.dismissTopic('y');
  tab.service.dismissTopic('b');
  // Once it is new on the list, as another tab had listed it before
  tab.trends = [...tab.trends, trend('b', 4, { name: 'Bridge closed' })];
  await tab.timers.advance(2 * HOUR);
  assert.deepEqual(announcedIds(tab), ['z']);
  assert.deepEqual(authors(tab), ['1 new trending topic']);
});

test('a dismissal lasts while the topic trends and for 7 days after that', async () => {
  const DAY = 24 * HOUR;
  const tab = makeTab({ trends: [trend('x'), trend('y', 2)] });
  await tab.timers.advance(MIN);
  tab.service.dismissTopic('y');
  await tab.timers.advance(9 * DAY);
  assert.equal(tab.service.isDismissed('y'), true);
  tab.trends = [trend('x')];
  await tab.timers.advance(6 * DAY);
  assert.equal(tab.service.isDismissed('y'), true);
  await tab.timers.advance(2 * DAY);
  assert.equal(tab.service.isDismissed('y'), false);
  tab.trends = [trend('x'), trend('y', 2)];
  await tab.timers.advance(HOUR);
  assert.equal(tab.service.isDismissed('y'), false);
  assert.deepEqual(JSON.parse(tab.values[DISMISSED_KEY]).topics, []);
});

test('no topic is announced while their alerts, or topics, are off', async () => {
  const off = await withAnnounced({ alertsOn: false, toastsOn: false });
  await off.timers.advance(2 * HOUR);
  assert.equal(off.values[ANNOUNCED_KEY], undefined);

  const tab = await withAnnounced();
  tab.configure({ alertsOn: false });
  assert.deepEqual(announcedIds(tab), []);
  tab.configure({ alertsOn: true, enabled: false });
  assert.deepEqual(announcedIds(tab), []);
});

test('a second window redraws once topics announced elsewhere are dismissed', async () => {
  const tab = await withAnnounced();
  const two = makeTab({
    timers: tab.timers,
    values: tab.values,
    alertsOn: true,
    trends: tab.trends,
  });
  await tab.timers.advance(2 * MIN);
  const { changes } = two;
  tab.service.dismissAnnounced();
  await tab.timers.advance(MIN);
  assert.equal(two.changes, changes + 1);
});

test('held announced topics are left out and stay stored; cancel brings them back', async () => {
  const tab = await withAnnounced();
  const { changes } = tab;
  const before = tab.service.getAnnounced();
  const stored = storedOf(tab);
  const ids = new Set(['m']);
  const hold = tab.service.holdAnnounced(ids);
  ids.add('y');
  assert.deepEqual(announcedIds(tab), ['y']);
  assert.equal(tab.changes, changes + 1);
  assert.equal(storedOf(tab), stored);
  hold.cancel();
  assert.deepEqual(tab.service.getAnnounced(), before);
  assert.equal(tab.changes, changes + 2);
  hold.cancel();
  hold.commit();
  assert.deepEqual(tab.service.getAnnounced(), before);
  assert.equal(tab.changes, changes + 2);
  assert.equal(storedOf(tab), stored);
});

/** What is stored in the announced list, whatever a hold hides. */
const storedAnnounced = (tab) => JSON.parse(tab.values[ANNOUNCED_KEY]).topics.map((t) => t.topicId);

test('committing held announced topics removes them at once, and only them', async () => {
  const tab = await withAnnounced();
  const hold = tab.service.holdAnnounced(new Set(['m', 'y']));
  // Another tab announces one meanwhile
  const other = makeTab({ timers: tab.timers, values: tab.values, alertsOn: true });
  other.service._announce([trend('n')]);
  assert.deepEqual(announcedIds(tab), ['n']);
  assert.deepEqual(storedAnnounced(tab), ['m', 'y', 'n']);
  const { changes } = tab;
  hold.commit();
  assert.deepEqual(storedAnnounced(tab), ['n']);
  assert.equal(tab.changes, changes + 1);
  hold.commit();
  hold.cancel();
  assert.equal(tab.changes, changes + 1);
  assert.deepEqual(announcedIds(tab), ['n']);
});

test('a topic announced again during a hold shows, and survives the commit', async () => {
  const tab = await withAnnounced();
  const hold = tab.service.holdAnnounced(new Set(['m', 'y']));
  await tab.timers.advance(SEC);
  tab.service._announce([trend('m')]);
  assert.deepEqual(announcedIds(tab), ['m']);
  hold.commit();
  assert.deepEqual(announcedIds(tab), ['m']);
  assert.deepEqual(storedAnnounced(tab), ['m']);
});

test('opening the trending list during a hold clears everything; both ends still notify', async () => {
  for (const end of ['commit', 'cancel']) {
    const tab = await withAnnounced();
    const hold = tab.service.holdAnnounced(new Set(['m']));
    tab.service.trendsOpened();
    assert.deepEqual(storedAnnounced(tab), []);
    const { changes } = tab;
    hold[end]();
    assert.deepEqual(announcedIds(tab), []);
    assert.equal(tab.changes, changes + 1);
  }
});

test('holds of announced topics and of posts end on their own', () => {
  const tab = withPosts();
  tab.configure({ alertsOn: true });
  tab.service._announce([trend('m')]);
  const announced = tab.service.holdAnnounced(new Set(['m']));
  const posts = tab.service.holdSeen(new Map([['a', new Set([uriOf('a1')])]]));
  announced.cancel();
  assert.deepEqual(announcedIds(tab), ['m']);
  assert.deepEqual(tab.unseen('a'), [uriOf('a2')]);
  posts.commit();
  assert.deepEqual(announcedIds(tab), ['m']);
  assert.deepEqual(tab.unseen('a'), [uriOf('a2')]);
});

// Marking seen with Undo

/** Topics `a` (posts a1 and a2) and `b` (b1), with their stored text and saves counted. */
function withPosts() {
  const found = (id, ids) => ({
    ...watchedSince(id, T0 - 30 * MIN),
    baselined: true,
    posts: ids.map((postId) => post(postId, T0 - MIN, { reportedAt: iso(T0) })),
  });
  const tab = makeTab({
    values: roundJustRun(),
    records: [found('a', ['a1', 'a2']), found('b', ['b1'])],
  });
  tab.saves = 0;
  const save = tab.store.save.bind(tab.store);
  tab.store.save = (map) => {
    tab.saves++;
    return save(map);
  };
  tab.unseen = (id) => unseenPosts(tab.topic(id)).map((p) => p.uri);
  tab.stored = () => tab.values[topicAdapter.gmKey];
  return tab;
}

test('posts held as seen are so in getTopics only; cancel brings them back', () => {
  const tab = withPosts();
  const { changes } = tab;
  const before = tab.service.getTopics();
  const stored = tab.stored();
  const hold = tab.service.holdSeen(new Map([['a', new Set([uriOf('a1'), uriOf('a2')])]]));
  assert.equal(tab.changes, changes + 1);
  assert.deepEqual(tab.unseen('a'), []);
  assert.deepEqual(tab.unseen('b'), [uriOf('b1')]);
  assert.deepEqual(
    tab.service.getTopics().map((t) => t.topicId),
    ['b', 'a'],
    'the one with unseen posts first'
  );
  assert.equal(tab.stored(), stored);

  hold.cancel();
  assert.deepEqual(tab.service.getTopics(), before);
  assert.equal(tab.changes, changes + 2);
  hold.cancel();
  hold.commit();
  assert.equal(tab.changes, changes + 2);
  assert.equal(tab.saves, 0);
  assert.equal(tab.stored(), stored);
});

test('committing posts held as seen saves and notifies once, at once', () => {
  const tab = withPosts();
  const selection = new Map([
    ['a', new Set([uriOf('a1')])],
    ['b', new Set([uriOf('b1')])],
    ['gone', new Set([uriOf('b1')])],
  ]);
  const hold = tab.service.holdSeen(selection);
  const { changes } = tab;
  hold.commit();
  const { a, b } = tab.store.load();
  assert.deepEqual(
    [...a.posts, ...b.posts].filter((p) => p.seenAt).map((p) => p.uri),
    [uriOf('a1'), uriOf('b1')]
  );
  assert.equal(tab.saves, 1);
  assert.equal(tab.changes, changes + 1);
  hold.commit();
  hold.cancel();
  assert.equal(tab.saves, 1);
  assert.equal(tab.changes, changes + 1);
  assert.deepEqual(tab.unseen('a'), [uriOf('a2')]);
});

test('a post found during a hold is unseen, saves nothing held, and survives the commit', () => {
  const tab = withPosts();
  const uris = new Set([uriOf('a1'), uriOf('a2')]);
  const hold = tab.service.holdSeen(new Map([['a', uris]]));
  uris.add(uriOf('a3'));
  tab.service._handleFeed('a', feed(['a1', 'a2', 'a3'].map((id) => post(id, T0 - MIN))));
  assert.deepEqual(tab.unseen('a'), [uriOf('a3')]);
  assert.equal(tab.store.load().a.posts.filter((p) => p.seenAt).length, 0);
  hold.commit();
  assert.deepEqual(tab.unseen('a'), [uriOf('a3')]);
  assert.equal(tab.store.load().a.posts.filter((p) => p.seenAt).length, 2);
});

test('several topic holds end on their own', () => {
  const tab = withPosts();
  const one = tab.service.holdSeen(new Map([['a', new Set([uriOf('a1')])]]));
  const two = tab.service.holdSeen(new Map([['a', new Set([uriOf('a2')])]]));
  assert.deepEqual(tab.unseen('a'), []);
  one.commit();
  assert.deepEqual(tab.unseen('a'), []);
  two.cancel();
  assert.deepEqual(tab.unseen('a'), [uriOf('a2')]);
});

/** Topics `a` and `b`, which both list the post `both`. */
function withSharedPost() {
  const tab = withPosts();
  const { a, b } = tab.store.load();
  const shared = post('both', T0 - MIN, { reportedAt: iso(T0) });
  tab.store.save({
    a: { ...a, posts: [...a.posts, shared] },
    b: { ...b, posts: [...b.posts, shared] },
  });
  tab.saves = 0;
  return tab;
}

test('a post listed in one topic is seen in every watched topic that has it, with one save', () => {
  const tab = withSharedPost();
  const { changes } = tab;
  tab.service.markListed('a', [uriOf('both')]);
  assert.deepEqual(tab.unseen('a').sort(), [uriOf('a1'), uriOf('a2')]);
  assert.deepEqual(tab.unseen('b'), [uriOf('b1')]);
  assert.equal(tab.saves, 1);
  assert.equal(tab.changes, changes + 1);
});

test('a post held as seen in one topic is so in the other, until cancel or for good', () => {
  const tab = withSharedPost();
  const selection = new Map([['a', new Set([uriOf('both')])]]);
  const hold = tab.service.holdSeen(selection);
  assert.deepEqual(tab.unseen('b'), [uriOf('b1')]);
  assert.equal(tab.saves, 0);
  hold.cancel();
  assert.equal(tab.unseen('b').length, 2);
  tab.service.holdSeen(selection).commit();
  assert.deepEqual(tab.unseen('b'), [uriOf('b1')]);
  assert.equal(tab.saves, 1);
});
