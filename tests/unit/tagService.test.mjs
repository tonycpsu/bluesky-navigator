/* global setImmediate */
import test from 'node:test';
import assert from 'node:assert/strict';
import { COLLECTION_DB_NAME, CollectionStore } from '../../src/topics/CollectionStore.js';
import { PostFacts } from '../../src/topics/PostFacts.js';
import { TAGS_CHANGED_EVENT, TagService, tagService } from '../../src/topics/TagService.js';
import { TopicService } from '../../src/topics/TopicService.js';
import { muteAdapter } from '../../src/topics/topicMuteRemote.js';
import { topicAdapter } from '../../src/topics/topicRemote.js';
import { RecordStore } from '../../src/watch/RecordStore.js';
import { FakeIndexedDb, fakeChannels } from './fakeIndexedDb.mjs';

const SEC = 1000;
const MIN = 60 * SEC;
const DAY = 24 * 60 * MIN;
const T0 = Date.parse('2026-12-23T12:00:00.000Z');

// The fake database answers in setImmediate callbacks
const flush = async () => {
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve));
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
    /** As while a computer sleeps: what was due in between runs once, at the end. */
    async jump(ms) {
      t += ms;
      await this.advance(0);
    },
  };
}

function makeVisibility() {
  let hidden = false;
  const callbacks = new Set();
  return {
    isHidden: () => hidden,
    onChange: (cb) => callbacks.add(cb),
    set(value) {
      hidden = value;
      callbacks.forEach((cb) => cb());
    },
  };
}

const didOf = (name) => `did:plc:${name}`;
const uriOf = (name, rkey) => `at://${didOf(name)}/app.bsky.feed.post/${rkey}`;
const quoteOf = (uri) => ({ embed: { $type: 'app.bsky.embed.record', record: { uri } } });
const cardOf = (uri) => ({ embed: { $type: 'app.bsky.embed.external', external: { uri } } });
const replyTo = (uri) => ({ reply: { root: { uri }, parent: { uri } } });
const view = (name, rkey, record = {}) => ({
  uri: uriOf(name, rkey),
  author: { did: didOf(name), handle: `${name}.test` },
  record: { $type: 'app.bsky.feed.post', text: '', ...record },
});
const ref = (name, rkey, extra = {}) => ({ actor: `${name}.test`, rkey, ...extra });
const listed = (uri, extra = {}) => ({ uri, quote: null, links: [], at: T0, ...extra });
const trend = (topicId, rank = 1) => ({
  topicId,
  name: `Topic ${topicId}`,
  description: `About ${topicId}`,
  category: 'other',
  rank,
});
const ARTICLE = 'news.test/a-very-long-title';
/** Listed posts by three accounts that share the article. */
const SHARERS = ['x', 'y', 'z'].map((name) =>
  listed(uriOf(name, `${name}1`), { links: [ARTICLE] })
);

/** What tabs share: the clock, the database, the stored setting and the muted topics. */
function makeBrowser({ enabled = true, ...settings } = {}) {
  return {
    timers: makeTimers(),
    indexedDB: new FakeIndexedDb(),
    channel: fakeChannels(),
    settings: { enabled, ...settings },
  };
}

async function openTab({
  browser = makeBrowser(),
  posts = [],
  trends = [trend('t1')],
  watched = [],
  hasApi = true,
  createStore,
} = {}) {
  const { timers, settings } = browser;
  const visibility = makeVisibility();
  const feedListeners = new Set();
  const trendsListeners = new Set();
  const tab = {
    browser,
    timers,
    settings,
    visibility,
    trends,
    watched,
    requests: [],
    stores: 0,
    loads: 0,
    notified: [],
    readsNow: [],
    onRequest: async () => {},
  };
  const known = new Map(posts.map((post) => [post.uri, post]));
  const request = async (name, items) => {
    tab.requests.push([name, items]);
    await tab.onRequest();
  };
  const api = {
    agent: { session: { did: didOf('me') } },
    isRateLimited: () => false,
    getRateLimitRemaining: () => 0,
    async getProfiles(actors) {
      await request('profiles', actors);
      return actors.map((handle) => ({ did: didOf(handle.replace(/\.test$/, '')), handle }));
    },
    async getPosts(uris) {
      await request('posts', uris);
      return uris.filter((uri) => known.has(uri)).map((uri) => known.get(uri));
    },
  };
  class CountedStore extends CollectionStore {
    load() {
      tab.loads++;
      return super.load();
    }
  }
  tab.service = new TagService();
  tab.service.init({
    createStore: () => {
      tab.stores++;
      if (createStore) return createStore();
      return new CountedStore({
        indexedDB: browser.indexedDB,
        channel: browser.channel(),
        timers,
      });
    },
    facts: new PostFacts({
      api: hasApi ? api : undefined,
      timers,
      visibility,
      isWanted: () => tab.service.isCollecting(),
      isListed: (uri) => tab.service.isListed(uri),
    }),
    topics: {
      getTrends: () => tab.trends,
      getTopics: () => tab.watched,
      isWatched: (topicId) => tab.watched.some((topic) => topic.topicId === topicId),
      onFeedRead: (cb) => feedListeners.add(cb),
      onTrendsRead: (cb) => trendsListeners.add(cb),
      // What the poller would be told to read at that moment
      readTagsNow: () => tab.readsNow.push(tab.service.getTagReads()),
    },
    badgesOn: settings.enabled,
    ...settings,
    getSettings: () => ({ ...settings }),
    notify: () => tab.notified.push(timers.now()),
    timers,
    visibility,
  });
  tab.readTrends = () => trendsListeners.forEach((cb) => cb(tab.trends));
  tab.readFeed = (topicId, facts, extra) =>
    feedListeners.forEach((cb) => cb(topicId, { status: 'ok', facts, partial: false, ...extra }));
  tab.reasons = (postRef) => tab.service.tagsFor(postRef).map((t) => [t.topicId, t.reason]);
  tab.stored = () => browser.indexedDB.stored(COLLECTION_DB_NAME, 'topics');
  await timers.advance(0);
  return tab;
}

/** A tab that has read topic t1, whose feed listed these posts. */
async function openWith(listedPosts, options) {
  const tab = await openTab(options);
  tab.readTrends();
  tab.readFeed('t1', listedPosts);
  await tab.timers.advance(11 * SEC);
  return tab;
}

test('exports the app singleton, which has no tags before it is set up', () => {
  assert.ok(tagService instanceof TagService);
  assert.equal(TAGS_CHANGED_EVENT, 'bsky-nav-tags-changed');
  assert.equal(tagService.isCollecting(), false);
  assert.deepEqual(tagService.tagsFor(ref('ann', 'a1')), []);
  assert.deepEqual(tagService.getTagReads(), []);
});

test('a listed post is tagged with no request', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))]);
  assert.deepEqual(tab.service.tagsFor(ref('ann', 'a1')), [
    { topicId: 't1', name: 'Topic t1', description: 'About t1', reason: 'listed', rank: 1 },
  ]);
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.requests, []);
  assert.deepEqual(tab.reasons({ actor: didOf('ann'), rkey: 'a1' }), [['t1', 'listed']]);
  assert.deepEqual(tab.reasons({ actor: didOf('bob'), rkey: 'a1' }), []);
});

test('other posts are looked up once and tagged after the event', async () => {
  const listedUri = uriOf('ann', 'a1');
  const tab = await openWith([listed(listedUri), ...SHARERS], {
    posts: [
      view('bob', 'reply', replyTo(listedUri)),
      view('bob', 'quote', quoteOf(listedUri)),
      view('bob', 'link', cardOf(`https://${ARTICLE}`)),
      view('bob', 'root', quoteOf(listedUri)),
      view('bob', 'own', replyTo(uriOf('bob', 'root'))),
      view('bob', 'none'),
    ],
  });
  const rkeys = ['reply', 'quote', 'link', 'own', 'none'];
  tab.notified.length = 0;
  for (const rkey of [...rkeys, ...rkeys]) assert.deepEqual(tab.reasons(ref('bob', rkey)), []);
  await tab.timers.advance(2 * SEC);
  assert.ok(tab.notified.length > 0);
  const reasons = rkeys.map((rkey) => tab.reasons(ref('bob', rkey)));
  assert.deepEqual(reasons, [
    [['t1', 'thread']],
    [['t1', 'quote']],
    [['t1', 'link']],
    [['t1', 'continues']],
    [],
  ]);
  await tab.timers.advance(5 * MIN);
  assert.deepEqual(tab.requests, [
    ['profiles', ['bob.test']],
    ['posts', rkeys.map((rkey) => uriOf('bob', rkey))],
    ['posts', [uriOf('bob', 'root')]],
  ]);
});

test('an own reply in a listed thread is tagged without looking up the root', async () => {
  const root = uriOf('ann', 'root');
  const tab = await openWith([listed(root)], { posts: [view('ann', 'r1', replyTo(root))] });
  tab.reasons(ref('ann', 'r1'));
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.reasons(ref('ann', 'r1')), [['t1', 'thread']]);
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.requests, [
    ['profiles', ['ann.test']],
    ['posts', [uriOf('ann', 'r1')]],
  ]);

  // Handed over: no request at all
  tab.service.learn([view('ann', 'r2', replyTo(root))]);
  assert.deepEqual(tab.reasons(ref('ann', 'r2')), [['t1', 'thread']]);
  await tab.timers.advance(SEC);
  assert.equal(tab.requests.length, 2);
});

test('without an api only listed posts are tagged and nothing is requested', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))], { hasApi: false });
  assert.deepEqual(tab.reasons(ref('ann', 'a1')), [['t1', 'listed']]);
  assert.deepEqual(tab.reasons(ref('bob', 'b1')), []);
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.requests, []);
});

test('nothing is looked up before any listed post is known', async () => {
  const tab = await openTab();
  tab.reasons(ref('ann', 'a1'));
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.requests, []);
});

test('posts handed over are tagged with no request', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))]);
  tab.notified.length = 0;
  tab.service.learn([view('bob', 'b1', quoteOf(uriOf('ann', 'a1')))]);
  assert.deepEqual(tab.reasons(ref('bob', 'b1')), [['t1', 'quote']]);
  await tab.timers.advance(SEC);
  assert.equal(tab.notified.length, 1);
  assert.deepEqual(tab.requests, []);
});

test('newly listed posts tag known posts again with no request', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))], {
    posts: [view('bob', 'b1', quoteOf(uriOf('cat', 'c1')))],
    trends: [trend('t1'), trend('t2', 2)],
  });
  tab.reasons(ref('bob', 'b1'));
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.reasons(ref('bob', 'b1')), []);
  const before = tab.requests.length;
  tab.readFeed('t2', [listed(uriOf('cat', 'c1'))]);
  await tab.timers.advance(11 * SEC);
  assert.deepEqual(tab.reasons(ref('bob', 'b1')), [['t2', 'quote']]);
  assert.equal(tab.requests.length, before);
});

test('counts each Home post once under its first reason, by its current tags', async () => {
  const listedUri = uriOf('ann', 'a1');
  const tab = await openWith([listed(listedUri), ...SHARERS], {
    posts: [
      view('bob', 'reply', replyTo(listedUri)),
      view('bob', 'quote', quoteOf(listedUri)),
      view('bob', 'link', cardOf(`https://${ARTICLE}`)),
      view('bob', 'root', quoteOf(listedUri)),
      view('bob', 'own', replyTo(uriOf('bob', 'root'))),
      view('bob', 'none'),
      view('bob', 'profile', quoteOf(listedUri)),
    ],
  });
  const bobs = ['reply', 'quote', 'link', 'own', 'none'].map((rkey) => ref('bob', rkey));
  const home = [ref('ann', 'a1'), ...bobs];
  for (const post of [...home, ...home]) tab.service.tagsFor({ ...post, home: true });
  tab.service.tagsFor({ actor: didOf('bob'), rkey: 'quote', home: true });
  tab.service.tagsFor(ref('bob', 'profile'));
  await tab.timers.advance(SEC);
  const counts = { posts: 6, tagged: 5, listed: 1, thread: 2, quote: 1, link: 1 };
  assert.deepEqual(tab.service.counts(), counts);

  // Listed later: they move to another group without being asked about again
  tab.readFeed('t1', [listed(uriOf('bob', 'quote')), listed(uriOf('bob', 'none'))]);
  await tab.timers.advance(11 * SEC);
  assert.deepEqual(tab.service.counts(), { ...counts, tagged: 6, listed: 3, quote: 0 });
});

test('a Home post linked by handle and by DID counts once, also if the handle is unknown', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))]);
  tab.service.tagsFor(ref('ann', 'a1', { home: true }));
  tab.service.tagsFor({ actor: didOf('ann'), rkey: 'a1', home: true });
  assert.equal(tab.service.counts().posts, 1);
  // Also once the topic is no longer collected
  tab.trends = [trend('t2')];
  await tab.timers.advance(8 * DAY);
  tab.readTrends();
  await tab.timers.advance(11 * SEC);
  assert.equal(tab.service.topic('t1'), null);
  assert.equal(tab.service.counts().posts, 1);
});

test('the counts keep the group of a post whose facts were dropped', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))], {
    posts: [view('bob', 'b1', quoteOf(uriOf('ann', 'a1')))],
  });
  const bob = ref('bob', 'b1', { home: true });
  tab.service.tagsFor(bob);
  await tab.timers.advance(SEC);
  assert.equal(tab.service.counts().quote, 1);
  const learnMany = (name, n) =>
    tab.service.learn(Array.from({ length: n }, (_, i) => view(name, `${name}${i}`)));

  // Asked about in between, it outlasts posts learned later
  learnMany('cat', 3000);
  tab.service.tagsFor(bob);
  learnMany('dan', 3000);
  assert.deepEqual(tab.reasons(ref('bob', 'b1')), [['t1', 'quote']]);

  learnMany('eve', 5000);
  assert.deepEqual(tab.reasons(ref('bob', 'b1')), []);
  assert.equal(tab.service.counts().quote, 1);
  tab.service.applyConfig({ enabled: false, badgesOn: false });
  tab.service.applyConfig({ enabled: true, badgesOn: true });
  await tab.timers.advance(11 * SEC);
  assert.deepEqual(tab.service.counts().tagged, 0);
});

test('the collection is saved, and a new page starts with it', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))]);
  assert.equal(tab.stored().t1.readAt, T0);
  const later = await openTab({ browser: tab.browser });
  assert.deepEqual(later.reasons(ref('ann', 'a1')), [['t1', 'listed']]);
  assert.equal(later.service.topic('t1').description, 'About t1');
  assert.equal(later.service.topic('nope'), null);
});

test("another tab's reads are picked up, several with one load", async () => {
  const browser = makeBrowser();
  const [reader, other] = [await openTab({ browser }), await openTab({ browser })];
  await browser.timers.advance(5 * SEC);
  // The first load of a group comes at once, so make this one the start of a group
  reader.readTrends();
  await browser.timers.advance(SEC);
  other.loads = 0;
  reader.trends = [trend('t1'), trend('t2', 2)];
  reader.readTrends();
  reader.readFeed('t1', [listed(uriOf('ann', 'a1'))]);
  reader.readFeed('t2', [listed(uriOf('bob', 'b1'))]);
  await browser.timers.advance(5 * SEC);
  assert.deepEqual(other.reasons(ref('ann', 'a1')), [['t1', 'listed']]);
  assert.deepEqual(other.reasons(ref('bob', 'b1')), [['t2', 'listed']]);
  assert.equal(other.loads, 1);
});

test('many reads bring a retest every 10 seconds, and learned posts two events a second', async () => {
  const tab = await openTab();
  tab.notified.length = 0;
  for (let i = 0; i < 25; i++) {
    tab.readFeed('t1', [listed(uriOf('ann', `a${i}`))]);
    await tab.timers.advance(SEC);
    // The first posts ever are used at once
    if (i === 0) assert.deepEqual(tab.reasons(ref('ann', 'a0')), [['t1', 'listed']]);
  }
  await tab.timers.advance(11 * SEC);
  assert.ok(tab.notified.length >= 3 && tab.notified.length <= 5, `${tab.notified.length} events`);
  assert.deepEqual(tab.reasons(ref('ann', 'a24')), [['t1', 'listed']]);

  tab.notified.length = 0;
  for (let i = 0; i < 40; i++) {
    tab.service.learn([view('bob', `b${i}`)]);
    await tab.timers.advance(50);
  }
  await tab.timers.advance(SEC);
  assert.ok(tab.notified.length >= 3 && tab.notified.length <= 5, `${tab.notified.length} events`);
  tab.notified.slice(1).forEach((at, i) => assert.ok(at - tab.notified[i] >= 500));
});

test('lists the trending topics read 25 minutes ago or never, longest ago first', async () => {
  const tab = await openTab({ trends: ['t1', 't2', 't3', 't4'].map((id, i) => trend(id, i + 1)) });
  assert.deepEqual(tab.service.getTagReads(), ['t1', 't2', 't3', 't4']);
  tab.readTrends();
  tab.readFeed('t2', []);
  await tab.timers.advance(MIN);
  tab.readFeed('t1', []);
  await tab.timers.advance(MIN);
  // It has no feed any more, so it isn't asked for again soon either
  tab.readFeed('t3', [], { status: 'gone' });
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.service.getTagReads(), ['t4']);
  // 25 minutes, so that rounds 10 minutes apart read it every 30
  await tab.timers.advance(23 * MIN - SEC);
  assert.deepEqual(tab.service.getTagReads(), ['t4', 't2']);
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.service.getTagReads(), ['t4', 't2', 't1']);
  tab.trends = [trend('t1')];
  assert.deepEqual(tab.service.getTagReads(), ['t1']);
  tab.settings.enabled = false;
  assert.deepEqual(tab.service.getTagReads(), []);
});

test('a read in the future, from a clock since set back, counts as none', async () => {
  const tab = await openTab({ trends: [trend('t1'), trend('t2', 2)] });
  tab.readFeed('t1', []);
  tab.readFeed('t2', []);
  await tab.timers.advance(11 * SEC);
  assert.deepEqual(tab.service.getTagReads(), []);
  tab.service.topic('t2').readAt = tab.timers.now() + DAY;
  assert.deepEqual(tab.service.getTagReads(), ['t2']);
});

test('no topic is read for tags before the stored collection is known', async () => {
  const tab = await openWith([]);
  const visibility = makeVisibility();
  const service = new TagService();
  service.init({
    createStore: () => new CollectionStore({ indexedDB: tab.browser.indexedDB, channel: null }),
    facts: new PostFacts({ timers: tab.timers, visibility }),
    topics: { getTrends: () => tab.trends, onFeedRead() {}, onTrendsRead() {} },
    enabled: true,
    badgesOn: true,
    getSettings: () => ({ enabled: true }),
    notify() {},
    timers: tab.timers,
    visibility,
  });
  assert.deepEqual(service.getTagReads(), []);
  await tab.timers.advance(MIN);
  assert.deepEqual(service.getTagReads(), []);
  await tab.timers.advance(30 * MIN);
  assert.deepEqual(service.getTagReads(), ['t1']);
});

test('an empty first load, as from a slow database, is tried again with the next trends', async () => {
  const stored = {
    ...trend('t1'),
    listedAt: T0,
    updatedAt: T0,
    readAt: T0,
    posts: [listed(uriOf('ann', 'a1'))],
  };
  const answers = [[], [stored]];
  const createStore = () => ({
    load: async () => answers.shift(),
    put: async () => {},
    remove: async () => {},
    onChange() {},
    close() {},
  });
  const tab = await openTab({ createStore });
  await tab.timers.advance(11 * SEC);
  assert.deepEqual(tab.reasons(ref('ann', 'a1')), []);
  tab.readTrends();
  await tab.timers.advance(11 * SEC);
  assert.deepEqual(tab.reasons(ref('ann', 'a1')), [['t1', 'listed']]);
  assert.deepEqual(tab.service.getTagReads(), []);
});

test('each prune loads the stored topics first, so a removal that was missed is made again', async () => {
  const old = { ...trend('old'), listedAt: T0 - 8 * DAY, updatedAt: null, readAt: null, posts: [] };
  const removed = [];
  const createStore = () => ({
    load: async () => [old],
    put: async () => {},
    // As while the database is slow: it keeps the topic
    remove: async (ids) => removed.push(ids),
    onChange() {},
    close() {},
  });
  const tab = await openTab({ createStore });
  tab.readTrends();
  await tab.timers.advance(11 * SEC);
  tab.readTrends();
  await tab.timers.advance(11 * SEC);
  assert.deepEqual(removed, [['old'], ['old']]);
});

test('a watched topic off the list is collected too', async () => {
  const tab = await openTab({ trends: [] });
  tab.watched = [{ topicId: 'w1', name: 'Watched', category: 'other' }];
  tab.readFeed('w1', [listed(uriOf('ann', 'a1'))]);
  tab.readFeed('unknown', [listed(uriOf('bob', 'b1'))]);
  await tab.timers.advance(11 * SEC);
  assert.deepEqual(tab.reasons(ref('ann', 'a1')), [['w1', 'listed']]);
  assert.deepEqual(Object.keys(tab.stored()), ['w1']);
});

test('topics too old are removed from the store after the trends are read', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))]);
  tab.trends = [trend('t2')];
  await tab.timers.advance(8 * DAY);
  tab.readTrends();
  await tab.timers.advance(11 * SEC);
  assert.deepEqual(Object.keys(tab.stored()), ['t2']);
  assert.deepEqual(tab.reasons(ref('ann', 'a1')), []);
});

test('while off nothing touches the store or asks for anything', async () => {
  const tab = await openTab({ browser: makeBrowser({ enabled: false }) });
  tab.readTrends();
  tab.readFeed('t1', [listed(uriOf('ann', 'a1'))]);
  tab.service.learn([view('ann', 'a1')]);
  assert.deepEqual(tab.service.tagsFor(ref('ann', 'a1', { home: true })), []);
  assert.deepEqual(tab.service.getTagReads(), []);
  assert.equal(tab.service.topic('t1'), null);
  tab.visibility.set(true);
  tab.visibility.set(false);
  await tab.timers.advance(5 * MIN);
  assert.equal(tab.service.isCollecting(), false);
  assert.equal(tab.service.counts().posts, 0);
  assert.equal(tab.stores, 0);
  assert.equal(tab.browser.indexedDB.opens, 0);
  assert.deepEqual(tab.requests, []);
  assert.deepEqual(tab.notified, []);
});

test('turning the setting off here clears the tags and ignores late answers', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))], {
    posts: [view('bob', 'b1', quoteOf(uriOf('ann', 'a1')))],
  });
  let answer;
  tab.onRequest = () => new Promise((resolve) => (answer = resolve));
  tab.service.tagsFor(ref('bob', 'b1', { home: true }));
  await tab.timers.advance(SEC);
  tab.notified.length = 0;
  tab.settings.enabled = false;
  tab.service.applyConfig({ enabled: false, badgesOn: false });
  tab.readFeed('t1', [listed(uriOf('cat', 'c1'))]);
  assert.deepEqual(tab.reasons(ref('ann', 'a1')), []);
  const none = { posts: 0, tagged: 0, listed: 0, thread: 0, quote: 0, link: 0 };
  assert.deepEqual(tab.service.counts(), none);
  await tab.timers.advance(SEC);
  assert.equal(tab.notified.length, 1);
  answer();
  await tab.timers.advance(5 * MIN);
  assert.equal(tab.notified.length, 1);
  assert.equal(tab.requests.length, 1);
  assert.deepEqual(tab.stored(), {});

  // On again: a new store, which starts empty
  tab.onRequest = async () => {};
  tab.settings.enabled = true;
  tab.service.applyConfig({ enabled: true, badgesOn: true });
  await tab.timers.advance(11 * SEC);
  assert.equal(tab.stores, 2);
  assert.deepEqual(tab.reasons(ref('ann', 'a1')), []);
});

test('only the tab where the user turns badges off clears the collection', async () => {
  const browser = makeBrowser();
  const tab = await openWith([listed(uriOf('ann', 'a1'))], { browser });
  const other = await openTab({ browser });
  // Topics turned off, but not badges
  browser.settings.enabled = false;
  tab.service.applyConfig({ enabled: false, badgesOn: true });
  await browser.timers.advance(2 * MIN);
  assert.deepEqual(Object.keys(tab.stored()), ['t1']);
  assert.equal(other.service.areBadgesOn(), false);

  // A page that loads with badges off, or saves other settings then
  const late = await openTab({ browser });
  late.service.applyConfig({ enabled: false, badgesOn: false });
  await browser.timers.advance(MIN);
  assert.deepEqual(Object.keys(tab.stored()), ['t1']);
  assert.equal(late.stores, 0);

  tab.service.applyConfig({ enabled: false, badgesOn: false });
  await browser.timers.advance(MIN);
  assert.deepEqual(tab.stored(), {});
});

test('turning badges off clears the collection also if a post was asked about first', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))]);
  tab.settings.enabled = false;
  await tab.timers.advance(2 * SEC);
  // Notices the setting, and closes the store
  assert.deepEqual(tab.reasons(ref('ann', 'a1')), []);
  assert.deepEqual(Object.keys(tab.stored()), ['t1']);
  tab.service.applyConfig({ enabled: false, badgesOn: false });
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.stored(), {});
});

test('a read being saved as badges are turned off is cleared too', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))]);
  tab.readTrends();
  tab.readFeed('t1', [listed(uriOf('bob', 'b1'))]);
  tab.settings.enabled = false;
  tab.service.applyConfig({ enabled: false, badgesOn: false });
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.stored(), {});
});

test('a clear that fails is logged, and the store is closed all the same', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const calls = [];
  const createStore = () => ({
    load: async () => [],
    put: async () => {},
    remove: async () => {},
    async clear() {
      calls.push('clear');
      throw new Error('Blocked');
    },
    onChange() {},
    close: () => calls.push('close'),
  });
  const tab = await openTab({ createStore });
  tab.settings.enabled = false;
  tab.service.applyConfig({ enabled: false, badgesOn: false });
  await tab.timers.advance(SEC);
  assert.deepEqual(calls, ['clear', 'close']);
  assert.equal(warn.mock.callCount(), 1);
});

test('turning the setting on here reads the topics at once, when the collection is loaded', async () => {
  const tab = await openTab({ browser: makeBrowser({ enabled: false }) });
  tab.settings.enabled = true;
  tab.service.applyConfig({ enabled: true, badgesOn: true });
  assert.deepEqual(tab.readsNow, []);
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.readsNow, [['t1']]);
  // Saving other settings
  tab.service.applyConfig({ enabled: true, badgesOn: true });
  await tab.timers.advance(MIN);
  assert.equal(tab.readsNow.length, 1);
  tab.settings.enabled = false;
  tab.service.applyConfig({ enabled: false, badgesOn: false });
  tab.settings.enabled = true;
  tab.service.applyConfig({ enabled: true, badgesOn: true });
  await tab.timers.advance(SEC);
  assert.equal(tab.readsNow.length, 2);
});

test('it does so too if a post was asked about between saving the setting and applying it', async () => {
  const tab = await openTab({ browser: makeBrowser({ enabled: false }) });
  await tab.timers.advance(5 * SEC);
  tab.settings.enabled = true;
  tab.service.tagsFor(ref('ann', 'a1'));
  tab.service.applyConfig({ enabled: true, badgesOn: true });
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.readsNow, [['t1']]);
});

test('a page load reads at once what an earlier page left unread, and nothing read lately', async () => {
  const trends = [trend('t1'), trend('t2')];
  const first = await openTab({ trends });
  first.readTrends();
  first.readFeed('t1', [listed(uriOf('ann', 'a1'))]);
  await first.timers.advance(MIN);
  const later = await openTab({ browser: first.browser, trends });
  await later.timers.advance(SEC);
  assert.deepEqual(later.readsNow, [['t2']]);
});

test('topics are not read at once for another tab, or if turned off again', async () => {
  const tab = await openTab();
  await tab.timers.advance(MIN);
  tab.readsNow.length = 0;
  tab.settings.enabled = false;
  await tab.timers.advance(MIN);
  tab.settings.enabled = true;
  await tab.timers.advance(MIN + SEC);
  assert.equal(tab.service.areBadgesOn(), true);
  tab.service.applyConfig({ enabled: false, badgesOn: false });
  tab.service.applyConfig({ enabled: true, badgesOn: true });
  tab.settings.enabled = false;
  tab.service.applyConfig({ enabled: false, badgesOn: false });
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.readsNow, []);
});

test('a database that never answers holds the first reads up only until it is given up', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const browser = makeBrowser({ enabled: false });
  browser.indexedDB.open = () => ({});
  const tab = await openTab({ browser });
  tab.settings.enabled = true;
  tab.service.applyConfig({ enabled: true, badgesOn: true });
  await tab.timers.advance(4 * SEC);
  assert.deepEqual(tab.readsNow, []);
  await tab.timers.advance(2 * SEC);
  assert.deepEqual(tab.readsNow, [['t1']]);
});

test('turning the setting off and on in another tab takes effect here', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))]);
  tab.notified.length = 0;
  tab.settings.enabled = false;
  await tab.timers.advance(MIN);
  assert.equal(tab.notified.length, 1);
  assert.deepEqual(tab.reasons(ref('ann', 'a1')), []);
  tab.settings.enabled = true;
  await tab.timers.advance(MIN + 11 * SEC);
  assert.deepEqual(tab.reasons(ref('ann', 'a1')), [['t1', 'listed']]);

  // At once when the page is shown
  tab.visibility.set(true);
  tab.settings.enabled = false;
  tab.visibility.set(false);
  assert.deepEqual(tab.reasons(ref('ann', 'a1')), []);

  // Within a second when asked for tags
  tab.settings.enabled = true;
  await tab.timers.advance(SEC);
  tab.reasons(ref('ann', 'a1'));
  await tab.timers.advance(0);
  assert.deepEqual(tab.reasons(ref('ann', 'a1')), [['t1', 'listed']]);
});

test('no lookup starts once another tab has turned the setting off', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))]);
  tab.service.tagsFor(ref('bob', 'b1'));
  tab.settings.enabled = false;
  await tab.timers.advance(5 * SEC);
  assert.deepEqual(tab.requests, []);
});

test('a hidden page puts off loading what other tabs change', async () => {
  const browser = makeBrowser();
  const [reader, other] = [await openTab({ browser }), await openTab({ browser })];
  await browser.timers.advance(5 * SEC);
  other.visibility.set(true);
  other.loads = 0;
  reader.readFeed('t1', [listed(uriOf('ann', 'a1'))]);
  await browser.timers.advance(5 * MIN);
  assert.equal(other.loads, 0);
  other.visibility.set(false);
  await browser.timers.advance(SEC);
  assert.deepEqual(other.reasons(ref('ann', 'a1')), [['t1', 'listed']]);
});

// Muted topics

const mute = (topicId) => ({
  topicId,
  name: `Muted ${topicId}`,
  description: `On ${topicId}`,
  category: 'news',
  mutedAt: new Date(T0).toISOString(),
});
/** Mute these topics and no others, as stored for every tab. */
const storeMutes = (tab, ...ids) => (tab.settings.mutes = ids.map(mute));
/** The same in this tab, whose topic service tells about it. */
function setMutes(tab, ...ids) {
  storeMutes(tab, ...ids);
  tab.service.topicsChanged();
}
/** Badges off, trending topics on, and these topics muted. */
const muting = (...ids) =>
  makeBrowser({ enabled: false, badgesOn: false, topicsOn: true, mutes: ids.map(mute) });
/** Badges and trending topics on, and these topics muted. */
const badged = (...ids) => makeBrowser({ badgesOn: true, topicsOn: true, mutes: ids.map(mute) });
/** Turn badges on or off in this tab's settings dialog. */
function setBadges(tab, on) {
  Object.assign(tab.settings, { enabled: on, badgesOn: on });
  tab.service.applyConfig({ ...tab.settings });
}
const mutedReasons = (tab, postRef) =>
  tab.service.muteInfoFor(postRef).tags.map((t) => [t.topicId, t.reason]);
const storedIds = (tab) => Object.keys(tab.stored()).sort();
const collected = (topicId, uri, times = {}) => ({
  ...trend(topicId),
  listedAt: T0,
  updatedAt: T0,
  readAt: T0,
  posts: [listed(uri)],
  ...times,
});
/** Put topics in the database as an earlier page left them. */
async function leaveStored(browser, topics) {
  const store = new CollectionStore({
    indexedDB: browser.indexedDB,
    channel: null,
    timers: browser.timers,
  });
  await store.put(topics);
  store.close();
}

test('with badges off and nothing muted, nothing is read, looked up or stored', async () => {
  const tab = await openTab({ browser: muting() });
  let settingReads = 0;
  tab.service._getSettings = () => {
    settingReads++;
    return { ...tab.settings };
  };
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(tab.service.muteInfoFor(ref('ann', `a${i}`)).tags, []);
    await tab.timers.advance(2 * SEC);
  }
  assert.equal(settingReads, 0, 'a post costs no look at the setting');
  tab.readTrends();
  tab.readFeed('t1', [listed(uriOf('ann', 'a1'))]);
  tab.service.learn([view('ann', 'a1')]);
  tab.service.topicsChanged();
  assert.deepEqual(tab.service.getTagReads(), []);
  await tab.timers.advance(5 * MIN);
  assert.equal(tab.service.isCollecting(), false);
  assert.equal(tab.stores, 0);
  assert.equal(tab.browser.indexedDB.opens, 0);
  assert.deepEqual([tab.requests, tab.notified, tab.readsNow], [[], [], []]);
});

test('a mute with badges off reads that topic at once, and later only muted ones', async () => {
  const tab = await openTab({ browser: muting(), trends: [trend('t1'), trend('t2', 2)] });
  setMutes(tab, 't2');
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.readsNow, [['t2']]);
  tab.readTrends();
  tab.readFeed('t2', [listed(uriOf('ann', 'a1'))]);
  // Stopped being watched during its read
  tab.readFeed('t1', [listed(uriOf('bob', 'b1'))]);
  await tab.timers.advance(SEC);
  assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), [['t2', 'listed']]);
  assert.deepEqual(storedIds(tab), ['t2']);
  assert.deepEqual(tab.service.getTagReads(), []);
  await tab.timers.advance(25 * MIN);
  assert.deepEqual(tab.service.getTagReads(), ['t2']);
  assert.equal(tab.readsNow.length, 1);
});

test('the first posts of a topic just muted are used at once, not 10 seconds later', async () => {
  const tab = await openTab({ browser: muting('t1') });
  tab.readFeed('t1', [listed(uriOf('ann', 'a1'))]);
  await tab.timers.advance(3 * SEC);
  setMutes(tab, 't1', 'm2');
  await tab.timers.advance(2 * SEC);
  tab.notified.length = 0;
  tab.readFeed('m2', [listed(uriOf('bob', 'b1'))]);
  await tab.timers.advance(SEC);
  assert.deepEqual(mutedReasons(tab, ref('bob', 'b1')), [['m2', 'listed']]);
  assert.equal(tab.notified.length, 1);
});

test('badges stay hidden while only muting collects', async () => {
  const tab = await openTab({ browser: muting('t1') });
  tab.readFeed('t1', [listed(uriOf('ann', 'a1'))]);
  await tab.timers.advance(SEC);
  assert.equal(tab.service.isCollecting(), true);
  assert.equal(tab.service.areBadgesOn(), false);
  assert.deepEqual(tab.service.tagsFor(ref('ann', 'a1', { home: true })), []);
  assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), [['t1', 'listed']]);
  setBadges(tab, true);
  assert.equal(tab.service.counts().posts, 0, 'nothing was counted');
});

test('a muted topic known nowhere else is collected under the name of the mute', async () => {
  const tab = await openTab({ browser: muting('m1'), trends: [] });
  assert.deepEqual(tab.readsNow, [['m1']]);
  tab.readFeed('m1', [listed(uriOf('ann', 'a1'))]);
  await tab.timers.advance(SEC);
  const { name, description, category, rank } = tab.stored().m1;
  assert.deepEqual([name, description, category, rank], ['Muted m1', 'On m1', 'news', null]);
});

test('muted topics are read first, also when off the list', async () => {
  const trends = ['t1', 't2', 't3'].map((id, i) => trend(id, i + 1));
  const tab = await openTab({ browser: badged('m1', 't3'), trends });
  assert.deepEqual(tab.service.getTagReads(), ['m1', 't3', 't1', 't2']);
  tab.readFeed('t2', []);
  await tab.timers.advance(MIN);
  tab.readFeed('t3', []);
  await tab.timers.advance(MIN);
  tab.readFeed('m1', [], { status: 'gone' });
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.service.getTagReads(), ['t1']);
  await tab.timers.advance(30 * MIN);
  assert.deepEqual(tab.service.getTagReads(), ['t3', 'm1', 't1', 't2']);
});

test('a muted topic outlasts the 7 days, and goes with the others once unmuted', async () => {
  for (const browser of [badged('old'), muting('old')]) {
    const tab = await openTab({ browser });
    tab.readFeed('old', [listed(uriOf('ann', 'a1'))]);
    await tab.timers.advance(SEC);
    await tab.timers.jump(8 * DAY);
    tab.readTrends();
    await tab.timers.advance(11 * SEC);
    assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), [['old', 'listed']]);
    assert.ok(tab.stored().old);
    setMutes(tab);
    tab.readTrends();
    await tab.timers.advance(11 * SEC);
    assert.equal(tab.stored().old, undefined);
  }
});

test('muteInfoFor gives tags in muted topics, unless one is in a watched topic', async () => {
  const uri = uriOf('ann', 'a1');
  const tab = await openWith([listed(uri)], {
    browser: badged('t1', 't3'),
    trends: ['t1', 't2', 't3'].map((id, i) => trend(id, i + 1)),
  });
  tab.readFeed('t2', [listed(uri), listed(uriOf('bob', 'b1'))]);
  tab.readFeed('t3', [listed(uri)]);
  await tab.timers.advance(11 * SEC);
  const both = [
    ['t1', 'listed'],
    ['t3', 'listed'],
  ];
  assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), both);
  assert.deepEqual(mutedReasons(tab, ref('bob', 'b1')), []);
  assert.equal(tab.reasons(ref('ann', 'a1')).length, 3);

  tab.notified.length = 0;
  tab.watched = [trend('t2')];
  tab.service.topicsChanged();
  assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), []);
  await tab.timers.advance(SEC);
  assert.equal(tab.notified.length, 1, 'watching a topic can bring a post back');
  tab.service.topicsChanged();
  await tab.timers.advance(SEC);
  assert.equal(tab.notified.length, 1);
});

test('muteInfoFor tells a post in a watched topic from one in no muted topic', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))], {
    browser: badged('t1'),
    trends: ['t1', 't2'].map((id, i) => trend(id, i + 1)),
  });
  tab.readFeed('t2', [listed(uriOf('ann', 'a1')), listed(uriOf('bob', 'b1'))]);
  await tab.timers.advance(11 * SEC);
  const info = (postRef) => {
    const { tags, isWatched } = tab.service.muteInfoFor(postRef);
    return [tags.map((t) => t.topicId), isWatched];
  };
  assert.deepEqual(info(ref('ann', 'a1')), [['t1'], false]);
  assert.deepEqual(info(ref('bob', 'b1')), [[], false]);

  tab.watched = [trend('t2')];
  tab.service.topicsChanged();
  assert.deepEqual(info(ref('ann', 'a1')), [[], true]);
  assert.deepEqual(info(ref('bob', 'b1')), [[], true]);
  assert.deepEqual(info(ref('eve', 'e1')), [[], false]);
});

test('muteInfoFor has posts looked up, and the event follows', async () => {
  const listedUri = uriOf('ann', 'a1');
  const tab = await openTab({
    browser: muting('t1'),
    posts: [view('bob', 'b1', quoteOf(listedUri))],
  });
  tab.readFeed('t1', [listed(listedUri)]);
  await tab.timers.advance(SEC);
  tab.notified.length = 0;
  assert.deepEqual(mutedReasons(tab, ref('bob', 'b1')), []);
  await tab.timers.advance(SEC);
  assert.ok(tab.notified.length > 0);
  assert.deepEqual(mutedReasons(tab, ref('bob', 'b1')), [['t1', 'quote']]);
  tab.service.learn([view('cat', 'c1', quoteOf(listedUri))]);
  assert.deepEqual(mutedReasons(tab, ref('cat', 'c1')), [['t1', 'quote']]);
  await tab.timers.advance(MIN);
  assert.equal(tab.requests.length, 2);
});

test('asking about many posts reads the stored mutes at most once a second', async () => {
  const tab = await openTab({ browser: muting('t1') });
  tab.readFeed('t1', [listed(uriOf('ann', 'a1'))]);
  await tab.timers.advance(5 * SEC);
  let settingReads = 0;
  tab.service._getSettings = () => {
    settingReads++;
    return { ...tab.settings };
  };
  for (let i = 0; i < 100; i++) tab.service.muteInfoFor(ref('ann', `a${i}`));
  assert.equal(settingReads, 1);
});

test('TAGS_CHANGED_EVENT follows a mute and an unmute, with badges on or off', async () => {
  for (const browser of [badged(), muting('t2')]) {
    const tab = await openTab({ browser });
    tab.readTrends();
    tab.readFeed('t1', [listed(uriOf('ann', 'a1'))]);
    await tab.timers.advance(11 * SEC);
    const others = tab.settings.mutes.map((m) => m.topicId);
    tab.notified.length = 0;
    setMutes(tab, 't1', ...others);
    await tab.timers.advance(SEC);
    assert.ok(tab.notified.length > 0);
    tab.notified.length = 0;
    setMutes(tab, ...others);
    assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), []);
    await tab.timers.advance(SEC);
    assert.ok(tab.notified.length > 0);
  }
});

test("turning badges off keeps the muted topics' posts and deletes the rest", async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))], {
    browser: badged('t1'),
    trends: [trend('t1'), trend('t2', 2)],
  });
  tab.readFeed('t2', [listed(uriOf('bob', 'b1'))]);
  await tab.timers.advance(11 * SEC);
  assert.deepEqual(tab.reasons(ref('bob', 'b1')), [['t2', 'listed']]);
  tab.service.tagsFor(ref('ann', 'a1', { home: true }));
  tab.readsNow.length = 0;
  tab.notified.length = 0;
  setBadges(tab, false);
  assert.equal(tab.service.areBadgesOn(), false);
  assert.deepEqual(tab.reasons(ref('ann', 'a1')), []);
  assert.equal(tab.service.counts().posts, 0);
  await tab.timers.advance(SEC);
  assert.ok(tab.notified.length > 0);
  assert.deepEqual(storedIds(tab), ['t1']);
  assert.equal(tab.service.topic('t2'), null);
  assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), [['t1', 'listed']]);
  assert.equal(tab.stores, 1);

  // On again: what is left is used, and the rest read at once
  setBadges(tab, true);
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.reasons(ref('ann', 'a1')), [['t1', 'listed']]);
  assert.deepEqual(tab.readsNow, [['t2']]);
});

test('posts left from an earlier time with badges on give no tags and are deleted', async () => {
  const browser = muting('t1');
  await leaveStored(browser, [
    collected('t1', uriOf('ann', 'a1')),
    collected('t2', uriOf('bob', 'b1')),
  ]);
  const tab = await openTab({ browser, posts: [view('cat', 'c1', quoteOf(uriOf('bob', 'b1')))] });
  await tab.timers.advance(SEC);
  assert.deepEqual(storedIds(tab), ['t1']);
  assert.equal(tab.service.isListed(uriOf('bob', 'b1')), false);
  assert.equal(tab.service.isListed(uriOf('ann', 'a1')), true);
  assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), [['t1', 'listed']]);
  assert.deepEqual(tab.readsNow, [[]]);
});

test('an unmute with badges off deletes that topic, and the last one closes the store', async () => {
  const tab = await openTab({ browser: muting('t1', 'm2') });
  tab.readFeed('t1', [listed(uriOf('ann', 'a1'))]);
  tab.readFeed('m2', [listed(uriOf('bob', 'b1'))]);
  await tab.timers.advance(SEC);
  assert.deepEqual(storedIds(tab), ['m2', 't1']);
  setMutes(tab, 'm2');
  await tab.timers.advance(SEC);
  assert.deepEqual(storedIds(tab), ['m2']);
  assert.deepEqual(mutedReasons(tab, ref('bob', 'b1')), [['m2', 'listed']]);

  const { opens } = tab.browser.indexedDB;
  // Read just before the unmute, and not saved after the deletion
  tab.readFeed('m2', [listed(uriOf('bob', 'b2'))]);
  setMutes(tab);
  assert.equal(tab.service.isCollecting(), false);
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.stored(), {});
  const [database] = tab.browser.indexedDB.databases.values();
  assert.equal(database.connections.size, 0);
  tab.readTrends();
  tab.readFeed('t1', [listed(uriOf('ann', 'a1'))]);
  await tab.timers.advance(5 * MIN);
  assert.equal(tab.browser.indexedDB.opens, opens);
});

test('with badges on an unmute deletes nothing', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))], { browser: badged('t1') });
  setMutes(tab);
  await tab.timers.advance(11 * SEC);
  assert.deepEqual(tab.reasons(ref('ann', 'a1')), [['t1', 'listed']]);
  assert.deepEqual(storedIds(tab), ['t1']);
});

test('a mute made in another tab starts collecting here, and its unmute stops it', async () => {
  const browser = muting();
  const [tab, other] = [await openTab({ browser }), await openTab({ browser })];
  setMutes(other, 't1');
  other.readFeed('t1', [listed(uriOf('ann', 'a1'))]);
  await browser.timers.advance(MIN + SEC);
  assert.equal(tab.stores, 1);
  assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), [['t1', 'listed']]);
  assert.deepEqual(tab.readsNow, [[]], 'the other tab has read it');
  storeMutes(tab);
  await browser.timers.advance(MIN + SEC);
  assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), []);
  assert.equal(tab.service.isCollecting(), false);
  assert.deepEqual(tab.stored(), {});
});

test('turning trending topics off keeps the posts of muted topics, and stops', async () => {
  const tab = await openTab({ browser: muting('t1') });
  tab.readFeed('t1', [listed(uriOf('ann', 'a1'))]);
  await tab.timers.advance(SEC);
  tab.settings.topicsOn = false;
  tab.service.applyConfig({ ...tab.settings });
  assert.equal(tab.service.isCollecting(), false);
  assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), []);
  await tab.timers.advance(MIN);
  assert.deepEqual(storedIds(tab), ['t1']);
  tab.settings.topicsOn = true;
  tab.service.applyConfig({ ...tab.settings });
  await tab.timers.advance(SEC);
  assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), [['t1', 'listed']]);
});

test('turning badges off while trending topics are off keeps the muted topics too', async () => {
  const browser = makeBrowser({
    enabled: false,
    badgesOn: true,
    topicsOn: false,
    mutes: [mute('t1')],
  });
  await leaveStored(browser, [
    collected('t1', uriOf('ann', 'a1')),
    collected('t2', uriOf('bob', 'b1')),
  ]);
  const tab = await openTab({ browser });
  assert.equal(tab.stores, 0);
  setBadges(tab, false);
  await tab.timers.advance(SEC);
  assert.deepEqual(storedIds(tab), ['t1']);
});

test('a deletion spares a topic another tab mutes before it runs', async () => {
  // Badges turned off, with nothing or something else muted, or the last unmute
  for (const [browser, act] of [
    [badged(), (tab) => setBadges(tab, false)],
    [badged('t2'), (tab) => setBadges(tab, false)],
    [muting('t2'), (tab) => setMutes(tab)],
  ]) {
    const tab = await openTab({ browser });
    tab.readFeed('t2', [listed(uriOf('bob', 'b1'))]);
    await tab.timers.advance(11 * SEC);
    const letGo = browser.indexedDB.hold(COLLECTION_DB_NAME);
    act(tab);
    await tab.timers.advance(SEC);
    // The other tab mutes the topic and saves its posts while the deletion waits
    storeMutes(tab, 't1');
    browser.indexedDB.setStored(
      COLLECTION_DB_NAME,
      'topics',
      't1',
      collected('t1', uriOf('ann', 'a1'))
    );
    letGo();
    await tab.timers.advance(2 * SEC);
    assert.deepEqual(storedIds(tab), ['t1']);
  }
});

test('turning trending topics off with badges on and a topic muted deletes nothing', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))], { browser: badged('m1') });
  tab.readFeed('m1', [listed(uriOf('bob', 'b1'))]);
  await tab.timers.advance(11 * SEC);
  Object.assign(tab.settings, { enabled: false, topicsOn: false });
  tab.service.applyConfig({ ...tab.settings });
  await tab.timers.advance(MIN);
  assert.deepEqual(storedIds(tab), ['m1', 't1']);
});

test('muted topics are read at once when trending topics are turned on', async () => {
  const browser = muting('m1');
  browser.settings.topicsOn = false;
  const tab = await openTab({ browser });
  await tab.timers.advance(MIN);
  assert.deepEqual([tab.stores, tab.readsNow], [0, []]);
  tab.settings.topicsOn = true;
  tab.service.applyConfig({ ...tab.settings });
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.readsNow, [['m1']]);
});

test('badges turned off elsewhere and on here have the topics read, also while muting', async () => {
  const tab = await openTab({ browser: badged('m1') });
  Object.assign(tab.settings, { enabled: false, badgesOn: false });
  await tab.timers.advance(MIN + SEC);
  assert.equal(tab.service.areBadgesOn(), false);
  tab.readsNow.length = 0;
  setBadges(tab, true);
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.readsNow, [['m1', 't1']]);
});

test('with badges off only muted and watched topics are saved or indexed, whatever is stored', async () => {
  const saved = [];
  const topics = [collected('m1', uriOf('ann', 'a1')), collected('t1', uriOf('bob', 'b1'))];
  let tellChange;
  const createStore = () => ({
    load: async () => topics,
    put: async (given) => saved.push(...given.map((topic) => topic.topicId)),
    // As while the database is slow: it keeps the topic
    remove: async () => {},
    onChange: (cb) => (tellChange = cb),
    close() {},
  });
  const tab = await openTab({
    browser: muting('m1'),
    trends: [trend('m1'), trend('t1')],
    createStore,
  });
  tab.readTrends();
  await tab.timers.advance(11 * SEC);
  tellChange(['t1']);
  await tab.timers.advance(11 * SEC);
  assert.deepEqual(saved, ['m1']);
  assert.equal(tab.service.isListed(uriOf('ann', 'a1')), true);
  assert.equal(tab.service.isListed(uriOf('bob', 'b1')), false);
});

test('a prune asks for the mutes again when the topics are deleted', async () => {
  const old = (topicId) => ({ ...trend(topicId), listedAt: 0, updatedAt: 0, readAt: 0, posts: [] });
  const removed = [];
  const createStore = () => ({
    load: async () => [old('a'), old('b')],
    put: async () => {},
    async remove(ids, { except }) {
      storeMutes(tab, 'a');
      removed.push(ids.filter((id) => !except().has(id)));
    },
    onChange() {},
    close() {},
  });
  const tab = await openTab({ browser: badged(), createStore });
  tab.readTrends();
  await tab.timers.advance(SEC);
  assert.deepEqual(removed, [['b']]);
});

test('the event for a mute does not wait for the database', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))], { browser: badged() });
  const letGo = tab.browser.indexedDB.hold(COLLECTION_DB_NAME);
  tab.notified.length = 0;
  // Made in another tab, and noticed when the setting is next looked at
  storeMutes(tab, 't1');
  tab.service.isCollecting();
  assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), [['t1', 'listed']]);
  await tab.timers.advance(SEC);
  assert.equal(tab.notified.length, 1);
  letGo();
});

test('the counts start over when badges go off and on while muting', async () => {
  const tab = await openWith([listed(uriOf('ann', 'a1'))], {
    browser: badged('m1'),
    posts: [view('bob', 'b1', quoteOf(uriOf('ann', 'a1')))],
  });
  tab.service.tagsFor(ref('bob', 'b1', { home: true }));
  await tab.timers.advance(SEC);
  assert.equal(tab.service.counts().quote, 1);
  // So many that the facts of the first post are dropped
  tab.service.learn(Array.from({ length: 5000 }, (_, i) => view('eve', `e${i}`)));
  assert.equal(tab.service.counts().quote, 1);
  setBadges(tab, false);
  setBadges(tab, true);
  await tab.timers.advance(SEC);
  assert.equal(tab.service.counts().tagged, 0);
});

// Watched topics, which are collected with the muted ones while badges are off

/** Watch these topics and no others, and tell this tab. */
function setWatched(tab, ...ids) {
  tab.watched = ids.map((topicId) => trend(topicId));
  tab.service.topicsChanged();
}

test('with badges off, a post also in a watched topic is not muted, however each side matches', async () => {
  const [mutedUri, watchedUri] = [uriOf('ann', 'm'), uriOf('ann', 'w')];
  const both = uriOf('ann', 'both');
  const tab = await openTab({
    browser: muting('m1'),
    posts: [
      view('bob', 'plain', quoteOf(mutedUri)),
      view('bob', 'signals', { ...quoteOf(mutedUri), ...replyTo(watchedUri) }),
      view('bob', 'mutedListed', replyTo(watchedUri)),
      view('bob', 'watchedListed', quoteOf(mutedUri)),
    ],
  });
  setWatched(tab, 'w1');
  tab.readFeed('m1', [listed(mutedUri), listed(both), listed(uriOf('bob', 'mutedListed'))]);
  tab.readFeed('w1', [listed(watchedUri), listed(both), listed(uriOf('bob', 'watchedListed'))]);
  await tab.timers.advance(SEC);
  // In the feed of a topic that is only trending
  tab.readFeed('t1', [listed(mutedUri)]);
  const asked = [
    ref('ann', 'm'),
    ref('ann', 'both'),
    ...['plain', 'signals', 'mutedListed', 'watchedListed'].map((rkey) => ref('bob', rkey)),
  ];
  asked.forEach((post) => tab.service.muteInfoFor(post));
  // What the page has loaded is handed over
  tab.service.learn([view('bob', 'mutedListed', replyTo(watchedUri))]);
  await tab.timers.advance(2 * SEC);
  assert.deepEqual(
    asked.map((post) => mutedReasons(tab, post)),
    [[['m1', 'listed']], [], [['m1', 'quote']], [], [], []]
  );
  assert.deepEqual(storedIds(tab), ['m1', 'w1']);
  assert.equal(tab.service.areBadgesOn(), false);
  assert.deepEqual(tab.service.tagsFor(ref('ann', 'both')), []);
});

test('watched topics are not read for muting', async () => {
  const tab = await openTab({ browser: muting('m1'), trends: [trend('w1')] });
  setWatched(tab, 'w1', 'w2');
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.service.getTagReads(), ['m1']);
  assert.deepEqual(tab.readsNow, [['m1']]);
});

test('with badges off, watching or unwatching a topic updates what is muted', async () => {
  const uri = uriOf('ann', 'a1');
  const tab = await openTab({ browser: muting('m1') });
  tab.readFeed('m1', [listed(uri)]);
  await tab.timers.advance(SEC);
  assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), [['m1', 'listed']]);

  setWatched(tab, 'w1');
  await tab.timers.advance(2 * SEC);
  tab.notified.length = 0;
  tab.readFeed('w1', [listed(uri)]);
  await tab.timers.advance(SEC);
  assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), []);
  assert.equal(tab.notified.length, 1);

  tab.notified.length = 0;
  setWatched(tab);
  await tab.timers.advance(SEC);
  assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), [['m1', 'listed']]);
  assert.ok(tab.notified.length > 0);
  assert.deepEqual(storedIds(tab), ['m1']);
  assert.equal(tab.service.topic('w1'), null);
});

test("turning badges off while muting keeps the watched topics' posts too", async () => {
  const uri = uriOf('ann', 'a1');
  const tab = await openWith([listed(uriOf('bob', 'b1'))], { browser: badged('m1') });
  setWatched(tab, 'w1');
  tab.readFeed('m1', [listed(uri)]);
  tab.readFeed('w1', [listed(uri)]);
  await tab.timers.advance(11 * SEC);
  setBadges(tab, false);
  await tab.timers.advance(SEC);
  assert.deepEqual(storedIds(tab), ['m1', 'w1']);
  assert.deepEqual(mutedReasons(tab, ref('ann', 'a1')), []);

  // The last unmute deletes them
  setMutes(tab);
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.stored(), {});
});

test('nothing is collected for watched topics with badges off and nothing muted', async () => {
  const tab = await openTab({ browser: muting() });
  setWatched(tab, 'w1');
  tab.readFeed('w1', [listed(uriOf('ann', 'a1'))]);
  await tab.timers.advance(5 * MIN);
  assert.equal(tab.service.isCollecting(), false);
  assert.equal(tab.browser.indexedDB.opens, 0);

  // Nor kept when badges are turned off then
  const other = await openWith([listed(uriOf('ann', 'a1'))], { browser: badged() });
  setWatched(other, 't1');
  setBadges(other, false);
  await other.timers.advance(SEC);
  assert.deepEqual(other.stored(), {});
});

test('a watched topic goes after 7 days, with badges on or off, while a muted one stays', async () => {
  for (const make of [badged, muting]) {
    const browser = make('m1');
    const times = { listedAt: T0 - 8 * DAY, updatedAt: T0 - 8 * DAY };
    await leaveStored(browser, [
      collected('m1', uriOf('ann', 'a1'), times),
      collected('w1', uriOf('ann', 'a2'), times),
      collected('w2', uriOf('ann', 'a3'), { ...times, updatedAt: T0 - 6 * DAY }),
    ]);
    const tab = await openTab({ browser, trends: [], watched: [trend('w1'), trend('w2')] });
    tab.readTrends();
    await tab.timers.advance(11 * SEC);
    assert.deepEqual(storedIds(tab), ['m1', 'w2']);
  }
});

test('a deletion spares a topic another tab begins to watch before it runs', async () => {
  const tab = await openTab({ browser: badged('m1') });
  tab.readFeed('m1', [listed(uriOf('ann', 'a1'))]);
  tab.readFeed('t1', [listed(uriOf('bob', 'b1'))]);
  await tab.timers.advance(11 * SEC);
  const letGo = tab.browser.indexedDB.hold(COLLECTION_DB_NAME);
  setBadges(tab, false);
  await tab.timers.advance(SEC);
  tab.watched = [trend('t1')];
  letGo();
  await tab.timers.advance(SEC);
  assert.deepEqual(storedIds(tab), ['m1', 't1']);
});

test('that is also asked at the very moment of the deletion', async () => {
  const removed = [];
  const createStore = () => ({
    load: async () => ['m1', 'a', 'b'].map((id) => collected(id, uriOf('ann', id))),
    put: async () => {},
    async remove(ids, { except }) {
      tab.watched = [trend('a')];
      removed.push(ids.filter((id) => !except().has(id)));
    },
    onChange() {},
    close() {},
  });
  const tab = await openTab({ browser: badged('m1'), createStore });
  setBadges(tab, false);
  await tab.timers.advance(SEC);
  assert.deepEqual(removed, [['b']]);
});

test('turning badges off while trending topics are off keeps watched topics if any is muted', async () => {
  for (const [mutes, left] of [
    [['m1'], ['m1', 'w1']],
    [[], []],
  ]) {
    const browser = badged(...mutes);
    Object.assign(browser.settings, { enabled: false, topicsOn: false });
    await leaveStored(
      browser,
      ['m1', 'w1', 't1'].map((id) => collected(id, uriOf('ann', id)))
    );
    const tab = await openTab({ browser, watched: [trend('w1')] });
    setBadges(tab, false);
    await tab.timers.advance(SEC);
    assert.deepEqual(storedIds(tab), left);
  }
});

/**
 * A tab with the real topic service and poller: `log` has the requests as [seconds, name], and each
 * feed lists one post by ann, whose id is the topic's. Each search takes `searchMs`, if given.
 */
async function openReal({ browser = muting(), trends = [], searchMs = null, feeds = {} } = {}) {
  const { timers, settings } = browser;
  const tab = { browser, timers, settings, log: [], notified: [], loads: 0 };
  const seconds = () => (timers.now() - T0) / SEC;
  const values = {};
  const storage = {
    getValue: (key, fallback) => values[key] ?? fallback,
    setValue: (key, value) => (values[key] = value),
    timers,
  };
  const visibility = makeVisibility();
  const topics = new TopicService();
  const service = new TagService();
  const topicSettings = () => ({
    enabled: settings.topicsOn,
    alertsOn: false,
    filters: { keywords: [], categories: [] },
    toastsOn: false,
    searchOn: searchMs !== null,
  });
  const tagSettings = () => ({ ...settings, mutes: topics.getMutes() });
  topics.init({
    ...storage,
    store: new RecordStore({ ...storage, remote: null, adapter: topicAdapter }),
    muteStore: new RecordStore({ ...storage, remote: null, adapter: muteAdapter }),
    source: {
      mode: 'login',
      ready: async () => true,
      isRateLimited: () => false,
      getTrends: async () => trends,
      async getPosts(id) {
        tab.log.push([seconds(), id]);
        if (feeds[id]) return feeds[id]();
        const uri = uriOf('ann', id);
        const targets = { quoted: [uri], urls: ['https://news.test/x'], threads: [] };
        const facts = [listed(uri, { at: timers.now() })];
        return { status: 'ok', posts: [], hiddenAuthors: [], partial: false, facts, targets };
      },
      async search() {
        tab.log.push([seconds(), 'search']);
        await new Promise((resolve) => timers.setTimeout(resolve, searchMs));
        return { posts: [], hiddenAuthors: [], cursor: null, oldestAt: null };
      },
      getHiddenAuthors: async () => [],
    },
    ...topicSettings(),
    getSettings: topicSettings,
    getTagReads: () => service.getTagReads(),
    areTagsOn: () => service.areBadgesOn(),
    showToasts() {},
    // As main.js wires it
    notify: () => service.topicsChanged(),
    visibility,
  });
  class CountedStore extends CollectionStore {
    load() {
      tab.loads++;
      return super.load();
    }
  }
  service.init({
    createStore: () =>
      new CountedStore({ indexedDB: browser.indexedDB, channel: browser.channel(), timers }),
    facts: new PostFacts({ timers, visibility }),
    topics,
    ...tagSettings(),
    getSettings: tagSettings,
    notify: () => tab.notified.push(seconds()),
    timers,
    visibility,
  });
  tab.topics = topics;
  tab.service = service;
  tab.isMuted = (id) =>
    service.muteInfoFor(ref('ann', id, { actor: didOf('ann') })).tags.length > 0;
  tab.names = () => tab.log.map(([, name]) => name);
  await timers.advance(0);
  return tab;
}

test('a watched topic muted during the round that read it is read again in that round', async () => {
  const tab = await openReal({ searchMs: 20 * SEC });
  tab.topics.watch(trend('w1'));
  tab.topics.watch(trend('w2'));
  // Into the searches of the second round
  await tab.timers.advance(10 * MIN + 10 * SEC);
  assert.deepEqual(tab.names().slice(-3), ['w1', 'w2', 'search']);
  tab.log.length = 0;
  tab.topics.mute(trend('w1'));
  await tab.timers.advance(20 * SEC);
  assert.equal(tab.isMuted('w1'), true);
  await tab.timers.advance(5 * MIN);
  assert.equal(tab.names().filter((name) => name === 'w1').length, 1);
});

test('a topic muted, undone and muted again in one round is read again in it', async () => {
  const tab = await openReal({ searchMs: 20 * SEC, trends: [trend('t1')] });
  tab.topics.watch(trend('w1'));
  await tab.timers.advance(10 * MIN + 5 * SEC);
  assert.equal(tab.names().at(-1), 'search');
  tab.log.length = 0;
  const { undo } = tab.topics.mute(trend('t1'));
  await tab.timers.advance(23 * SEC);
  assert.deepEqual(tab.names(), ['t1']);
  undo();
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.browser.indexedDB.stored(COLLECTION_DB_NAME, 'topics'), {});
  assert.equal(tab.names().at(-1), 'search', 'the round goes on');
  tab.topics.mute(trend('t1'));
  await tab.timers.advance(25 * SEC);
  assert.equal(tab.isMuted('t1'), true);
  assert.equal(tab.names().filter((name) => name === 't1').length, 2);
});

test('the feed of a topic just muted is tried once more in the round, not in a loop, if it fails', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const failing = async () => {
    throw new Error('Down');
  };
  const tab = await openReal({ searchMs: 20 * SEC, feeds: { w1: failing } });
  tab.topics.watch(trend('w1'));
  tab.topics.watch(trend('w2'));
  await tab.timers.advance(10 * MIN + 10 * SEC);
  tab.log.length = 0;
  tab.topics.mute(trend('w1'));
  await tab.timers.advance(9 * MIN);
  assert.equal(tab.names().filter((name) => name === 'w1').length, 1);
});

test('watched topics read for the first time after a mute share the 10-second wait', async () => {
  const tab = await openReal();
  for (let i = 0; i < 20; i++) tab.topics.watch(trend(`w${i}`));
  await tab.timers.advance(5 * MIN);
  tab.topics.mute(trend('m1'));
  await tab.timers.advance(MIN);
  assert.equal(tab.isMuted('m1'), true);
  tab.notified.length = 0;
  // The next round reads the 20, 2 seconds apart
  await tab.timers.advance(5 * MIN);
  assert.ok(tab.notified.length >= 3 && tab.notified.length <= 6, `${tab.notified.length} events`);
});

test('the wait ends once for a topic just muted, and only when a read brings posts', async () => {
  const tab = await openTab({ browser: muting('t1') });
  const read = async (id, rkeys) => {
    tab.notified.length = 0;
    tab.readFeed(
      id,
      rkeys.map((rkey) => listed(uriOf('ann', rkey)))
    );
    await tab.timers.advance(SEC);
    return tab.notified.length;
  };
  await read('t1', ['a1']);
  setMutes(tab, 't1', 'm2');
  await tab.timers.advance(SEC);
  assert.equal(await read('m2', []), 0);
  assert.equal(await read('m2', ['b1']), 1);
  assert.equal(await read('m2', ['b2']), 0);
  // Muted when the page was loaded
  const later = await openTab({ browser: muting('t1', 'm3') });
  later.readFeed('t1', [listed(uriOf('ann', 'a1'))]);
  await later.timers.advance(SEC);
  later.notified.length = 0;
  later.readFeed('m3', [listed(uriOf('ann', 'c1'))]);
  await later.timers.advance(SEC);
  assert.equal(later.notified.length, 0);
});

test('an unrelated change of the topics brings no load and no event, also the first', async () => {
  const tab = await openTab({ browser: muting('m1'), watched: [trend('w1')] });
  tab.readFeed('m1', [listed(uriOf('ann', 'a1'))]);
  await tab.timers.advance(11 * SEC);
  tab.loads = 0;
  tab.notified.length = 0;
  tab.service.topicsChanged();
  await tab.timers.advance(11 * SEC);
  assert.deepEqual([tab.loads, tab.notified], [0, []]);
});

test('a deletion that waits keeps everything if badges are on again by then', async () => {
  // Turned off with nothing or something muted, or the last unmute
  for (const [browser, act] of [
    [badged(), (tab) => setBadges(tab, false)],
    [badged('m1'), (tab) => setBadges(tab, false)],
    [muting('m1'), (tab) => setMutes(tab)],
  ]) {
    const tab = await openTab({ browser });
    tab.readFeed(browser.settings.enabled ? 't1' : 'm1', [listed(uriOf('ann', 'a1'))]);
    await tab.timers.advance(11 * SEC);
    const before = storedIds(tab);
    assert.equal(before.length, 1);
    const letGo = browser.indexedDB.hold(COLLECTION_DB_NAME);
    act(tab);
    await tab.timers.advance(SEC);
    // In another tab
    Object.assign(tab.settings, { enabled: true, badgesOn: true });
    letGo();
    await tab.timers.advance(2 * SEC);
    assert.deepEqual(storedIds(tab), before);
  }
});
