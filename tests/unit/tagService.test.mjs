/* global setImmediate */
import test from 'node:test';
import assert from 'node:assert/strict';
import { COLLECTION_DB_NAME, CollectionStore } from '../../src/topics/CollectionStore.js';
import { PostFacts } from '../../src/topics/PostFacts.js';
import { TAGS_CHANGED_EVENT, TagService, tagService } from '../../src/topics/TagService.js';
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

/** What tabs share: the clock, the database and the stored setting. */
function makeBrowser({ enabled = true } = {}) {
  return {
    timers: makeTimers(),
    indexedDB: new FakeIndexedDb(),
    channel: fakeChannels(),
    settings: { enabled },
  };
}

async function openTab({
  browser = makeBrowser(),
  posts = [],
  trends = [trend('t1')],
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
    watched: [],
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
      isWanted: () => tab.service.isEnabled(),
      isListed: (uri) => tab.service.isListed(uri),
    }),
    topics: {
      getTrends: () => tab.trends,
      getTopics: () => tab.watched,
      onFeedRead: (cb) => feedListeners.add(cb),
      onTrendsRead: (cb) => trendsListeners.add(cb),
      // What the poller would be told to read at that moment
      readTagsNow: () => tab.readsNow.push(tab.service.getTagReads()),
    },
    enabled: settings.enabled,
    badgesOn: settings.enabled,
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
  assert.equal(tagService.isEnabled(), false);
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
  assert.equal(tab.service.isEnabled(), false);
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
  assert.equal(other.service.isEnabled(), false);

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
  assert.equal(tab.service.isEnabled(), true);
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
