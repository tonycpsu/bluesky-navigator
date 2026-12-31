import test from 'node:test';
import assert from 'node:assert/strict';
import { NewsService, POLL_MS } from '../../src/news/NewsService.js';
import { buildNewsToast } from '../../src/news/newsToast.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const T0 = Date.parse('2026-12-30T12:00:00.000Z');
const ME = 'did:plc:me';
const MINE = `at://${ME}/app.bsky.feed.post/mine`;
const iso = (ms) => new Date(ms).toISOString();
const ago = (ms) => iso(T0 - ms);

/** Let everything that waits only for promises go on. */
const settle = async () => {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
};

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
    async advance(ms) {
      const end = t + ms;
      await settle();
      for (;;) {
        const [next] = [...queue].filter(([, q]) => q.at <= end).sort((a, b) => a[1].at - b[1].at);
        if (!next) break;
        queue.delete(next[0]);
        t = Math.max(t, next[1].at);
        next[1].fn();
        await settle();
      }
      t = end;
    },
  };
}

function makeStorage() {
  const values = new Map();
  return {
    values,
    getValue: (key, fallback) => (values.has(key) ? values.get(key) : fallback),
    setValue: (key, value) => values.set(key, value),
    listValues: () => [...values.keys()],
  };
}

const COLLECTIONS = { like: 'feed.like', repost: 'feed.repost', follow: 'graph.follow' };

function note(reason, rkey, at, { subject = MINE, who = 'dan' } = {}) {
  const isPost = !(reason in COLLECTIONS);
  return {
    uri: `at://did:plc:${who}/app.bsky.${COLLECTIONS[reason] ?? 'feed.post'}/${rkey}`,
    author: { did: `did:plc:${who}`, handle: `${who}.test`, displayName: who, avatar: '' },
    reason,
    ...(reason !== 'follow' && { reasonSubject: subject }),
    record: isPost ? { text: `Text of ${rkey}` } : { subject: { uri: subject } },
    indexedAt: at,
  };
}

/** The account at Bluesky, shared by its tabs. */
function makeServer({ did = ME } = {}) {
  return {
    did,
    notifications: [],
    seenAt: ago(6 * HOUR),
    requests: [],
    extra: [],
    lookups: [],
    seen: [],
    logins: 0,
  };
}

function makeApi(server) {
  return {
    agent: { session: null },
    isRateLimited: () => false,
    async login() {
      server.logins += 1;
      if (server.loginError) throw server.loginError;
      this.agent.session = { did: server.did };
    },
    async getNotifications(limit, cursor = null, reasons = null) {
      server.requests.push(limit);
      if (reasons || cursor) server.extra.push(reasons ? 'answers' : 'page');
      if (server.error) throw server.error;
      if (server.extraError && (reasons || cursor)) throw server.extraError;
      if (server.reasonsError && reasons) throw server.reasonsError;
      const { seenAt } = server;
      const all = server.notifications.filter((n) => !reasons || reasons.includes(n.reason));
      const start = Number(cursor ?? 0);
      const end = start + limit;
      return {
        notifications: all.slice(start, end),
        seenAt,
        cursor: end < all.length ? String(end) : undefined,
      };
    },
    async getPosts(uris) {
      server.lookups.push(uris);
      if (server.lookupError) throw server.lookupError;
      return uris
        .filter((uri) => !uri.endsWith('gone'))
        .map((uri) => ({ uri, record: { text: `Post ${uri.split('/').pop()}` } }));
    },
    async markNotificationsSeen(at) {
      if (server.error) throw server.error;
      server.seen.push(at);
    },
  };
}

/** One tab, with what is shared with others given. */
async function openTab({
  timers = makeTimers(),
  storage = makeStorage(),
  server = makeServer(),
  settings = { repliesOn: true, likesOn: true, toastsOn: true },
  hidden = false,
  readTimes = {},
  taken = new Set(),
  hasApi = true,
  listed = null,
  isPageAccount = true,
  begun = false,
} = {}) {
  const service = new NewsService();
  const listeners = [];
  const tab = { service, timers, storage, server, settings, toasts: [], changes: 0, hidden };
  Object.assign(tab, { dismissed: [], badges: [] });
  const api = hasApi ? makeApi(server) : undefined;
  if (begun) {
    // As main.js does before it starts the news
    const { login } = api;
    api.pendingLogin = login.call(api).finally(() => (api.pendingLogin = null));
    api.login = () => api.pendingLogin ?? login.call(api);
  }
  service.init({
    api,
    getValue: storage.getValue,
    setValue: storage.setValue,
    listValues: storage.listValues,
    getSettings: () => tab.settings,
    readTimeOf: (postId) => readTimes[postId],
    takenPosts: (posts) => new Set(posts.map(({ uri }) => uri).filter((uri) => taken.has(uri))),
    showToasts: (toasts) => tab.toasts.push(...toasts.map(({ item }) => item.uri.split('/').pop())),
    notify: () => (tab.changes += 1),
    listedUnwatched: () => tab.releases ?? listed,
    dismissPosts: (uris) => tab.dismissed.push(...uris.map((uri) => uri.split('/').pop())),
    isPageAccount: () => isPageAccount,
    showUnread: (count) => tab.badges.push(count),
    timers,
    visibility: {
      isHidden: () => tab.hidden,
      onChange: (cb) => {
        listeners.push(cb);
        return () => {};
      },
    },
  });
  tab.setHidden = (isHidden) => {
    tab.hidden = isHidden;
    listeners.forEach((cb) => cb());
  };
  tab.listed = () => service.getNews().map(({ uri }) => uri.split('/').pop());
  await timers.advance(SECOND);
  return tab;
}

/** Collects what is warned about while `fn` runs. */
async function warningsOf(fn) {
  const { warn } = console;
  const found = [];
  console.warn = (...args) => found.push(args);
  try {
    await fn();
  } finally {
    console.warn = warn;
  }
  return found;
}

test('it lists what the account has, and keeps it up to date every 30 seconds', async () => {
  const server = makeServer();
  server.notifications = [note('reply', 'a', ago(MINUTE))];
  const tab = await openTab({ server });
  assert.deepEqual(tab.listed(), ['a']);
  assert.deepEqual(server.requests, [100]);
  assert.equal(tab.changes, 1);

  await tab.timers.advance(POLL_MS);
  assert.equal(server.requests.length, 2);
  assert.equal(tab.changes, 1, 'nothing new, so nothing to tell');

  server.notifications.unshift(note('follow', 'b', iso(tab.timers.now())));
  await tab.timers.advance(POLL_MS);
  assert.deepEqual(tab.listed(), ['b', 'a']);
  assert.equal(tab.changes, 2);
});

test('it tells once what is stored can be listed, before it asks for more', async () => {
  const server = makeServer();
  const timers = makeTimers();
  const service = new NewsService();
  const seen = [];
  service.ready.then(() => seen.push(server.requests.length));
  await settle();
  assert.deepEqual(seen, []);
  service.init({
    ...{ api: makeApi(server), ...makeStorage(), timers },
    getSettings: () => ({ repliesOn: true, likesOn: true, toastsOn: false }),
    readTimeOf: () => undefined,
    takenPosts: () => new Set(),
    notify: () => {},
    visibility: { isHidden: () => false, onChange: () => {} },
  });
  await timers.advance(SECOND);
  assert.deepEqual(seen, [0]);
  assert.equal(server.requests.length, 1);
});

test('two tabs make one request in 30 seconds and show one toast', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage(), server: makeServer() };
  shared.server.notifications = [note('reply', 'a', ago(MINUTE))];
  const tabs = [await openTab(shared), await openTab(shared)];
  await shared.timers.advance(25 * SECOND);
  assert.equal(shared.server.requests.length, 1);
  assert.deepEqual(
    tabs.map((tab) => tab.listed()),
    [['a'], ['a']]
  );

  await shared.timers.advance(10 * MINUTE);
  assert.ok(shared.server.requests.length <= 21, `${shared.server.requests.length} requests`);
  assert.ok(shared.server.requests.length >= 15, `${shared.server.requests.length} requests`);

  shared.server.notifications.unshift(note('mention', 'b', iso(shared.timers.now())));
  await shared.timers.advance(POLL_MS + 15 * SECOND);
  assert.deepEqual(
    tabs.map((tab) => tab.listed()),
    [
      ['b', 'a'],
      ['b', 'a'],
    ]
  );
  assert.ok(
    tabs.every((tab) => tab.changes >= 2),
    'each tells its page'
  );
  assert.deepEqual(tabs.flatMap((tab) => tab.toasts).sort(), ['a', 'b']);
});

test('two tabs that start at the same moment make one request', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage(), server: makeServer() };
  await Promise.all([openTab(shared), openTab(shared)]);
  assert.equal(shared.server.requests.length, 1);
});

test('a hidden tab asks for nothing until it shows', async () => {
  const tab = await openTab({ hidden: true });
  await tab.timers.advance(5 * MINUTE);
  assert.deepEqual(tab.server.requests, []);
  tab.setHidden(false);
  await tab.timers.advance(SECOND);
  assert.equal(tab.server.requests.length, 1);
  tab.setHidden(true);
  await tab.timers.advance(5 * MINUTE);
  assert.equal(tab.server.requests.length, 1);
});

test('what comes in as the tab is hidden gets its toast once one shows', async () => {
  const server = makeServer();
  server.notifications = [note('reply', 'a', ago(MINUTE))];
  const tab = await openTab({ server, hidden: true });
  const { getNotifications } = tab.service.api;
  tab.service.api.getNotifications = async function (limit) {
    tab.hidden = true;
    return getNotifications.call(this, limit);
  };
  tab.setHidden(false);
  await tab.timers.advance(SECOND);
  assert.deepEqual(tab.listed(), ['a']);
  assert.deepEqual(tab.toasts, []);
  tab.service.api.getNotifications = getNotifications;
  tab.setHidden(false);
  await tab.timers.advance(POLL_MS);
  assert.deepEqual(tab.toasts, ['a']);
});

test('another account starts empty, and the first finds its own again', async () => {
  const storage = makeStorage();
  const server = makeServer();
  server.notifications = [note('reply', 'a', ago(MINUTE))];
  const timers = makeTimers();
  const first = await openTab({ storage, timers, server });
  first.setHidden(true);
  const other = await openTab({ storage, timers, server: makeServer({ did: 'did:plc:two' }) });
  assert.deepEqual(other.listed(), []);
  assert.deepEqual(other.toasts, []);
  assert.deepEqual(first.listed(), ['a']);
});

test('a failed fetch keeps the list, warns once and goes on trying', async () => {
  const server = makeServer();
  server.notifications = [note('reply', 'a', ago(MINUTE))];
  const tab = await openTab({ server });
  server.error = new Error('NetworkError');
  const warnings = await warningsOf(() => tab.timers.advance(5 * MINUTE));
  assert.equal(warnings.length, 1);
  assert.deepEqual(tab.listed(), ['a']);
  assert.ok(server.requests.length > 8);
  server.error = null;
  server.notifications.unshift(note('reply', 'b', iso(tab.timers.now())));
  await tab.timers.advance(POLL_MS);
  assert.deepEqual(tab.listed(), ['b', 'a']);
  server.error = new Error('Again');
  assert.equal((await warningsOf(() => tab.timers.advance(2 * MINUTE))).length, 1);
});

test('a request that never ends does not stop the others', async () => {
  const tab = await openTab();
  const { api } = tab.service;
  const { getNotifications } = api;
  api.getNotifications = () => new Promise(() => {});
  await warningsOf(() => tab.timers.advance(MINUTE + SECOND));
  api.getNotifications = getNotifications;
  const before = tab.server.requests.length;
  await tab.timers.advance(MINUTE + SECOND);
  assert.ok(tab.server.requests.length > before);
});

test('without an app password, or with a login that fails, nothing is asked for', async () => {
  const none = await openTab({ hasApi: false });
  await none.timers.advance(MINUTE);
  assert.deepEqual(none.server.requests, []);
  assert.deepEqual(none.listed(), []);
  assert.equal(none.service.subjectOf(MINE), undefined);
  none.service.clear(['x']);
  none.service.notePostsRead(new Map([['x', true]]));
  none.service.noteWatches();
  none.service.applyConfig();
  assert.equal(none.storage.values.size, 0);

  const server = makeServer();
  server.loginError = new Error('No such account');
  const warnings = await warningsOf(async () => {
    const tab = await openTab({ server });
    await tab.timers.advance(5 * MINUTE);
    assert.deepEqual(tab.listed(), []);
  });
  assert.deepEqual(server.requests, []);
  assert.equal(warnings.length, 1);
});

// Settings

test('with replies, likes and toasts all off nothing is fetched; one is enough', async () => {
  const off = { repliesOn: false, likesOn: false, toastsOn: false };
  const tab = await openTab({ settings: off });
  await tab.timers.advance(MINUTE);
  assert.deepEqual(tab.server.requests, []);
  for (const name of Object.keys(off)) {
    const other = await openTab({ settings: { ...off, [name]: true } });
    assert.equal(other.server.requests.length, 1, name);
  }
  tab.settings = { ...off, likesOn: true };
  tab.service.applyConfig();
  await tab.timers.advance(SECOND);
  assert.equal(tab.server.requests.length, 1, 'at once when it is turned on');
});

test('each kind is listed as its setting says, and toasts go by theirs', async () => {
  const server = makeServer();
  const kinds = ['like', 'repost', 'follow', 'reply', 'mention', 'quote'];
  server.notifications = kinds.map((kind, i) => note(kind, kind, ago((i + 1) * MINUTE)));
  const settings = { repliesOn: true, likesOn: false, toastsOn: true };
  const tab = await openTab({ server, settings });
  assert.deepEqual(tab.listed(), ['reply', 'mention', 'quote']);
  // Those that need the liked post come once that is looked up
  assert.deepEqual(tab.toasts, ['follow', 'reply', 'mention', 'quote', 'like', 'repost']);
  tab.settings = { repliesOn: false, likesOn: true, toastsOn: false };
  tab.service.applyConfig();
  assert.deepEqual(tab.listed(), ['like', 'repost', 'follow']);
  assert.equal(tab.changes, 2);
});

test('turning toasts on brings none for what came while they were off', async () => {
  const server = makeServer();
  server.notifications = [note('reply', 'a', ago(MINUTE))];
  const settings = { repliesOn: true, likesOn: true, toastsOn: false };
  const tab = await openTab({ server, settings });
  tab.settings = { ...settings, toastsOn: true };
  tab.service.applyConfig();
  await tab.timers.advance(MINUTE);
  assert.deepEqual(tab.toasts, []);
});

// Toasts

test('no toast for what was read, dismissed, seen on Bluesky or taken in by a watch', async () => {
  const server = makeServer();
  server.notifications = ['read', 'watched', 'new'].map((k, i) => note('reply', k, ago(i * 1000)));
  server.notifications.push(note('reply', 'seen', ago(7 * HOUR)));
  const taken = new Set([server.notifications[1].uri]);
  const tab = await openTab({ server, readTimes: { read: iso(T0) }, taken });
  assert.deepEqual(tab.toasts, ['new']);
  taken.clear();
  await tab.timers.advance(MINUTE);
  assert.deepEqual(tab.toasts, ['new'], 'nor later, once the watch is stopped');
});

test('a toast is not repeated after a reload', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage(), server: makeServer() };
  shared.server.notifications = [note('like', 'a', ago(MINUTE))];
  const first = await openTab(shared);
  assert.deepEqual(first.toasts, ['a']);
  first.setHidden(true);
  const again = await openTab(shared);
  await shared.timers.advance(2 * MINUTE);
  assert.deepEqual(again.toasts, []);
  assert.deepEqual(again.listed(), ['a']);
});

test('of very many at once only the newest 20 get a toast, the rest never', async () => {
  const server = makeServer();
  server.notifications = Array.from({ length: 60 }, (_, i) =>
    note('follow', `f${i}`, ago((i + 1) * SECOND), { who: `p${i}` })
  );
  const tab = await openTab({ server });
  assert.equal(tab.toasts.length, 20);
  assert.equal(tab.toasts[0], 'f0');
  await tab.timers.advance(MINUTE);
  assert.equal(tab.toasts.length, 20);
});

test('a toast comes also when the liked post can not be looked up', async () => {
  const server = makeServer();
  server.notifications = [note('like', 'a', ago(MINUTE))];
  server.lookupError = new Error('Down');
  let tab;
  await warningsOf(async () => (tab = await openTab({ server })));
  assert.deepEqual(tab.toasts, ['a']);
});

test('the text of a toast', () => {
  const item = {
    ...{ kind: 'like', reason: 'like-via-repost', snippet: '', at: ago(5 * MINUTE) },
    author: { did: 'did:plc:dan', handle: 'dan.test', name: '', avatar: 'https://cdn/a' },
  };
  assert.deepEqual(buildNewsToast(item, { record: { text: 'x'.repeat(150) } }, T0), {
    type: 'like',
    kind: 'news',
    author: 'dan.test',
    handle: 'dan.test',
    avatar: 'https://cdn/a',
    action: 'liked your repost',
    preview: 'x'.repeat(100),
    time: '5m',
  });
  const reply = { ...item, kind: 'reply', reason: 'reply', snippet: 'Its own words' };
  const toast = buildNewsToast(reply, null, T0);
  assert.equal(toast.preview, 'Its own words');
  assert.equal(toast.action, 'replied to your post');
});

test('the newest one can be had for the test mode, seen or not', async () => {
  const server = makeServer();
  server.notifications = [note('like', 'a', ago(9 * HOUR))];
  const tab = await openTab({ server });
  const { item, subject } = await tab.service.fetchLatest();
  assert.equal(item.uri, server.notifications[0].uri);
  assert.equal(subject.record.text, 'Post mine');
  server.notifications = [];
  assert.equal(await tab.service.fetchLatest(), null);
});

// The posts that were liked

test('liked posts are asked for together, 25 at a time, once each, and only if needed', async () => {
  const server = makeServer();
  const settings = { repliesOn: true, likesOn: true, toastsOn: false };
  const uris = Array.from({ length: 30 }, (_, i) => `at://${ME}/app.bsky.feed.post/p${i}`);
  server.notifications = uris.map((subject, i) => note('like', `l${i}`, ago(MINUTE), { subject }));
  const tab = await openTab({ server, settings });
  assert.deepEqual(server.lookups, []);
  const before = tab.changes;
  for (const uri of [...uris, ...uris]) assert.equal(tab.service.subjectOf(uri), undefined);
  await settle();
  assert.deepEqual(
    server.lookups.map(({ length }) => length),
    [25, 5]
  );
  assert.equal(tab.service.subjectOf(uris[29]).record.text, 'Post p29');
  assert.ok(tab.changes > before);
  await settle();
  assert.equal(server.lookups.length, 2);
});

test('a liked post that is gone is null, and one that failed is asked for again later', async () => {
  const tab = await openTab();
  const gone = `at://${ME}/app.bsky.feed.post/gone`;
  tab.service.subjectOf(gone);
  await settle();
  assert.equal(tab.service.subjectOf(gone), null);

  tab.server.lookupError = new Error('Down');
  const warnings = await warningsOf(async () => {
    for (let i = 0; i < 3; i += 1) {
      assert.equal(tab.service.subjectOf(MINE), undefined);
      await settle();
    }
  });
  assert.equal(warnings.length, 1);
  assert.equal(tab.server.lookups.length, 2);
  tab.server.lookupError = null;
  await tab.timers.advance(MINUTE);
  tab.service.subjectOf(MINE);
  await settle();
  assert.equal(tab.service.subjectOf(MINE).record.text, 'Post mine');
});

// What the reader does

async function tabWith(rkeys, options) {
  const server = makeServer();
  server.notifications = rkeys.map((rkey, i) => note('reply', rkey, ago((i + 1) * MINUTE)));
  return openTab({ server, ...options });
}

test('clearing is final, in every tab', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage() };
  const tab = await tabWith(['a', 'b'], shared);
  const other = await openTab({ ...shared, server: tab.server });
  tab.service.clear([tab.server.notifications[0].uri]);
  assert.deepEqual(tab.listed(), ['b']);
  assert.deepEqual(other.listed(), ['b']);
  assert.equal(tab.changes, 2);
  await shared.timers.advance(MINUTE);
  assert.deepEqual(tab.listed(), ['b']);
});

test('what is held for Undo is hidden in this tab only, until it is given back or cleared', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage() };
  const tab = await tabWith(['a', 'b'], shared);
  const other = await openTab({ ...shared, server: tab.server });
  const [a, b] = tab.server.notifications.map(({ uri }) => uri);
  const hold = tab.service.hold([a]);
  assert.deepEqual(hold.pending, { news: { did: ME, ids: [a] } });
  assert.deepEqual(tab.listed(), ['b']);
  assert.deepEqual(other.listed(), ['a', 'b']);
  hold.cancel();
  hold.commit();
  assert.deepEqual(tab.listed(), ['a', 'b']);
  assert.equal(tab.changes, 3);

  const second = tab.service.hold([b]);
  second.commit();
  second.cancel();
  assert.deepEqual(tab.listed(), ['a']);
  assert.deepEqual(other.listed(), ['a']);
  other.service.applyPending({ did: ME, ids: [a] });
  assert.deepEqual(tab.listed(), []);
});

test('what was held for one account is cleared for that one only', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage() };
  const tab = await tabWith(['a'], shared);
  const { uri } = tab.server.notifications[0];
  const server = makeServer({ did: 'did:plc:two' });
  server.notifications = tab.server.notifications;
  const other = await openTab({ ...shared, server });
  assert.deepEqual(other.listed(), ['a']);
  other.service.applyPending({ did: ME, ids: [uri] });
  assert.deepEqual(other.listed(), ['a']);
  assert.deepEqual(tab.listed(), []);
});

test('reading and marking unread reach the list', async () => {
  const readTimes = {};
  const tab = await tabWith(['a', 'b'], { readTimes });
  const isRead = () => tab.service.getNews().map((item) => item.isRead);
  readTimes.a = iso(tab.timers.now());
  tab.service.notePostsRead(new Map([['a', true]]));
  assert.deepEqual(isRead(), [true, false]);
  assert.equal(tab.changes, 2);
  delete readTimes.a;
  tab.service.notePostsRead(new Map([['a', false]]));
  assert.deepEqual(isRead(), [false, false]);
  const text = JSON.stringify([...tab.storage.values]);
  tab.service.notePostsRead(new Map([['other', true]]));
  assert.equal(JSON.stringify([...tab.storage.values]), text);
});

test('a reply that a watch takes in leaves for good, also once the watch is stopped', async () => {
  const taken = new Set();
  const tab = await tabWith(['a', 'b'], { taken });
  taken.add(tab.server.notifications[0].uri);
  tab.service.noteWatches();
  assert.deepEqual(tab.listed(), ['b']);
  assert.equal(tab.changes, 2);
  taken.clear();
  tab.service.noteWatches();
  await tab.timers.advance(MINUTE);
  assert.deepEqual(tab.listed(), ['b']);
});

test('a tab that shows again tells its page what others changed', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage() };
  const tab = await tabWith(['a'], shared);
  const other = await openTab({ ...shared, server: tab.server });
  other.setHidden(true);
  tab.service.clear([tab.server.notifications[0].uri]);
  const before = other.changes;
  other.setHidden(false);
  assert.equal(other.changes, before + 1);
});

test('marking all seen on Bluesky never goes back, and is for its own account', async () => {
  const tab = await tabWith(['a']);
  const at = ago(MINUTE);
  await tab.service.markAllSeen(at, ME);
  assert.deepEqual(tab.server.seen, [at]);
  await tab.service.markAllSeen(ago(7 * HOUR), ME);
  assert.deepEqual(tab.server.seen, [at], 'Bluesky has a later time');
  tab.server.seenAt = ago(0);
  await tab.service.markAllSeen(ago(SECOND), ME);
  assert.deepEqual(tab.server.seen, [at], 'also if that is newer than the last fetch');
  await assert.rejects(tab.service.markAllSeen(at, 'did:plc:two'));
  tab.server.error = new Error('Down');
  await assert.rejects(tab.service.markAllSeen(at, ME));
});

test('an answer that comes once another account is logged in stays with its own', async () => {
  const server = makeServer();
  server.notifications = [note('reply', 'secret', ago(MINUTE))];
  const tab = await openTab({ server, hidden: true });
  const { api } = tab.service;
  let answer;
  const { getNotifications } = api;
  api.getNotifications = () => new Promise((resolve) => (answer = resolve));
  tab.setHidden(false);
  await tab.timers.advance(SECOND);
  const fetched = await getNotifications.call(api, 100);
  api.getNotifications = getNotifications;
  api.agent.session = { did: 'did:plc:two' };
  answer(fetched);
  await settle();
  assert.deepEqual(tab.listed(), []);
  assert.deepEqual(tab.toasts, []);
  server.notifications = [];
  await tab.timers.advance(POLL_MS);
  assert.ok([...tab.storage.values.keys()].some((key) => key.endsWith('claim_did:plc:two')));
  api.agent.session = { did: ME };
  assert.deepEqual(tab.listed(), ['secret']);
});

test('a slow lookup of the liked post holds up no reply, and the like only shortly', async () => {
  const server = makeServer();
  server.notifications = [note('like', 'l', ago(SECOND)), note('reply', 'r', ago(MINUTE))];
  const tab = await openTab({ server, hidden: true });
  tab.service.api.getPosts = () => new Promise(() => {});
  tab.setHidden(false);
  await tab.timers.advance(SECOND);
  assert.deepEqual(tab.toasts, ['r']);
  await tab.timers.advance(4 * SECOND);
  assert.deepEqual(tab.toasts, ['r', 'l']);
});

test('each of two tabs warns once until a fetch works in either', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage(), server: makeServer() };
  await openTab(shared);
  await openTab(shared);
  const failFor = (ms) => {
    shared.server.error = new Error('Down');
    return warningsOf(() => shared.timers.advance(ms));
  };
  assert.equal((await failFor(HOUR)).length, 2);
  shared.server.error = null;
  await shared.timers.advance(MINUTE);
  assert.equal((await failFor(HOUR)).length, 2);
});

test('the page is told of changes also when this tab fetches nothing', async () => {
  const tab = await tabWith(['a']);
  tab.settings = { repliesOn: false, likesOn: false, toastsOn: false };
  await tab.timers.advance(MINUTE);
  assert.deepEqual(tab.listed(), []);
  assert.equal(tab.changes, 2);

  const shared = { timers: makeTimers(), storage: makeStorage(), server: makeServer() };
  const limited = await openTab(shared);
  await openTab(shared);
  limited.service.api.isRateLimited = () => true;
  shared.server.notifications = [note('reply', 'b', iso(shared.timers.now()))];
  await shared.timers.advance(MINUTE);
  assert.deepEqual(limited.listed(), ['b']);
  assert.equal(limited.changes, 1);
});

test('a lookup that failed is tried again by itself while the like is listed', async () => {
  const server = makeServer();
  server.notifications = [note('like', 'l', ago(MINUTE))];
  const settings = { repliesOn: true, likesOn: true, toastsOn: false };
  const tab = await openTab({ server, settings });
  server.lookupError = new Error('Down');
  const warnings = await warningsOf(async () => {
    tab.service.subjectOf(MINE);
    await tab.timers.advance(5 * MINUTE);
  });
  assert.equal(warnings.length, 1);
  const { length } = server.lookups;
  assert.ok(length >= 4 && length <= 6, `${length} lookups`);

  tab.setHidden(true);
  await warningsOf(() => tab.timers.advance(5 * MINUTE));
  assert.equal(server.lookups.length, length, 'not in a hidden tab');
  server.lookupError = null;
  tab.setHidden(false);
  const before = tab.changes;
  await tab.timers.advance(MINUTE + SECOND);
  assert.equal(tab.changes, before + 1);
  assert.equal(tab.service.subjectOf(MINE).record.text, 'Post mine');
});

test('it is not tried again once the like is gone', async () => {
  const server = makeServer();
  server.notifications = [note('like', 'l', ago(MINUTE))];
  const settings = { repliesOn: true, likesOn: true, toastsOn: false };
  const tab = await openTab({ server, settings });
  server.lookupError = new Error('Down');
  await warningsOf(async () => {
    tab.service.subjectOf(MINE);
    await settle();
    tab.service.clear([server.notifications[0].uri]);
    await tab.timers.advance(5 * MINUTE);
  });
  assert.equal(server.lookups.length, 1);
});

test('it can tell which posts had a toast', async () => {
  const tab = await tabWith(['a']);
  assert.equal(tab.service.wasToasted(tab.server.notifications[0].uri), true);
  assert.equal(tab.service.wasToasted('at://other'), false);
  const none = await openTab({ hasApi: false });
  assert.equal(none.service.wasToasted('at://other'), false);
});

// Telling Bluesky

/** Presses the top "Mark all", which covers everything listed. */
const holdAll = (tab) =>
  tab.service.hold(
    tab.service.getNews().map(({ id }) => id),
    { isAll: true }
  );

test('the top "Mark all" tells Bluesky once Undo has ended, up to the newest then', async () => {
  const tab = await tabWith(['a', 'b']);
  const hold = holdAll(tab);
  const until = iso(T0 - MINUTE + 1);
  assert.equal(hold.pending.news.seenUntil, until, 'what is as old as the time stays unseen');
  tab.server.notifications.unshift(note('reply', 'late', iso(tab.timers.now())));
  await tab.timers.advance(POLL_MS);
  assert.deepEqual(tab.server.seen, []);
  hold.commit();
  await tab.timers.advance(SECOND);
  assert.deepEqual(tab.server.seen, [until]);
  assert.deepEqual(tab.badges, [1], 'the late one');
  await tab.timers.advance(5 * MINUTE);
  assert.deepEqual(tab.server.seen, [until]);
  assert.deepEqual(tab.listed(), ['late']);
});

test('neither Undo nor "Mark all" on a group tells Bluesky anything', async () => {
  const tab = await tabWith(['a', 'b']);
  holdAll(tab).cancel();
  const hold = tab.service.hold([tab.server.notifications[0].uri]);
  assert.equal(hold.pending.news.seenUntil, undefined);
  hold.commit();
  await tab.timers.advance(MINUTE);
  assert.deepEqual(tab.server.seen, []);
  assert.deepEqual(tab.badges, []);
});

test('with none of it listed by the settings "Mark all" tells nothing', async () => {
  const tab = await tabWith(['a']);
  tab.settings = { repliesOn: false, likesOn: false, toastsOn: true };
  const hold = holdAll(tab);
  assert.equal(hold.pending.news.seenUntil, undefined);
  tab.settings = { repliesOn: false, likesOn: true, toastsOn: true };
  assert.equal(holdAll(tab).pending.news.seenUntil, iso(T0 - MINUTE + 1));
});

test('a request that fails is made again until it works, also after a reload', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage() };
  const tab = await tabWith(['a'], shared);
  const { server } = tab;
  const hold = holdAll(tab);
  server.error = new Error('Down');
  const warnings = await warningsOf(async () => {
    hold.commit();
    await shared.timers.advance(3 * MINUTE);
  });
  assert.equal(warnings.filter(([text]) => /seen/.test(text)).length, 1);
  assert.deepEqual(server.seen, []);
  assert.deepEqual(tab.badges, []);
  tab.setHidden(true);
  server.error = null;
  const next = await openTab({ ...shared, server });
  await shared.timers.advance(2 * MINUTE);
  assert.deepEqual(server.seen, [iso(T0 - MINUTE + 1)]);
  assert.deepEqual(next.badges, [0]);
});

test('of two tabs that both have to tell it one does', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage() };
  const tab = await tabWith(['a'], shared);
  const other = await openTab({ ...shared, server: tab.server });
  const hold = holdAll(tab);
  hold.commit();
  other.service.applyPending(hold.pending.news);
  await shared.timers.advance(3 * MINUTE);
  assert.equal(tab.server.seen.length, 1);
  other.service.applyPending(hold.pending.news);
  await shared.timers.advance(3 * MINUTE);
  assert.equal(tab.server.seen.length, 1);
});

test('a tab applies it before its own login is there, and not for another account', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage() };
  const tab = await tabWith(['a'], shared);
  const { pending } = holdAll(tab);
  const second = makeServer({ did: 'did:plc:two' });
  const other = await openTab({ ...shared, server: second });
  other.service.applyPending(pending.news);
  await shared.timers.advance(SECOND);
  assert.deepEqual([second.seen, tab.server.seen], [[], []]);
  await shared.timers.advance(MINUTE);
  assert.deepEqual([second.seen.length, tab.server.seen.length], [0, 1]);
});

// The Notifications page

function reactions(server) {
  server.notifications = [
    note('like', 'l', ago(MINUTE)),
    note('follow', 'f', ago(2 * MINUTE)),
    note('reply', 'r', ago(3 * MINUTE)),
  ];
  return server;
}

test("Bluesky's list clears likes and follows at once, for the page's account only", async () => {
  const tab = await openTab({ server: reactions(makeServer()) });
  tab.service.setNotificationsPage('list');
  assert.deepEqual(tab.listed(), ['r']);
  assert.deepEqual(tab.server.seen, []);
  const other = await openTab({ server: reactions(makeServer()), isPageAccount: false });
  other.service.setNotificationsPage('list');
  assert.deepEqual(other.listed(), ['l', 'f', 'r']);
});

test('a page loaded there clears what was stored once its login is there', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage() };
  const server = reactions(makeServer());
  const first = await openTab({ ...shared, server });
  first.setHidden(true);
  const tab = await openTab({ ...shared, server, hidden: true });
  tab.service.setNotificationsPage('list');
  tab.setHidden(false);
  await shared.timers.advance(SECOND);
  assert.deepEqual(tab.listed(), ['r']);
});

test('what comes while the list shows goes as Bluesky marks it seen, not at the next poll', async () => {
  const tab = await openTab();
  tab.service.setNotificationsPage('list');
  const { server } = tab;
  server.notifications = [note('like', 'l', iso(tab.timers.now()))];
  await tab.timers.advance(POLL_MS);
  assert.deepEqual(tab.listed(), ['l']);
  const { length } = server.requests;
  server.seenAt = iso(tab.timers.now() + 1);
  tab.service.noteAllSeen();
  await tab.timers.advance(SECOND);
  assert.deepEqual(tab.listed(), []);
  assert.equal(server.requests.length, length + 1);
  tab.service.noteAllSeen();
  await tab.timers.advance(SECOND);
  assert.equal(server.requests.length, length + 1, 'nothing left to ask about');
});

test('the Watched tab clears nothing, whatever Bluesky marks seen behind it', async () => {
  const tab = await openTab({ server: reactions(makeServer()) });
  tab.service.setNotificationsPage('watched');
  tab.server.seenAt = iso(tab.timers.now());
  await tab.timers.advance(5 * MINUTE);
  assert.deepEqual(tab.listed(), ['l', 'f', 'r']);
  tab.service.setNotificationsPage(null);
  await tab.timers.advance(5 * MINUTE);
  assert.deepEqual(tab.listed(), ['l', 'f', 'r']);
  tab.server.seenAt = iso(tab.timers.now());
  await tab.timers.advance(MINUTE);
  assert.deepEqual(tab.listed(), ['r'], 'seen on another device');
});

// Watches

test('what is cleared here is dismissed for its watch, also if that finds it later', async () => {
  const tab = await tabWith(['a', 'b']);
  tab.server.notifications.push(note('like', 'l', ago(MINUTE)));
  tab.service.clear(tab.server.notifications.slice(0, 1).map(({ uri }) => uri));
  assert.deepEqual([...new Set(tab.dismissed)], ['a']);
  tab.dismissed.length = 0;
  tab.service.noteWatches();
  assert.deepEqual(tab.dismissed, ['a']);
  assert.equal(tab.service.wasToasted(tab.server.notifications[0].uri), true);
});

test('with watching off the news list what the watches did', async () => {
  const taken = new Set();
  const tab = await tabWith(['a', 'b', 'c'], { taken });
  const [a, b] = tab.server.notifications.map(({ uri }) => uri);
  taken.add(a).add(b);
  tab.service.noteWatches();
  assert.deepEqual(tab.listed(), ['c']);
  taken.clear();
  tab.releases = new Set([a]);
  tab.service.applyConfig();
  await tab.timers.advance(MINUTE);
  assert.deepEqual(tab.listed(), ['a', 'c'], 'not what was dismissed there');
});

test('answers get the 20 toasts first, and one without a toast is news to its watch', async () => {
  const server = makeServer();
  const many = (reason, count) =>
    Array.from({ length: count }, (_, i) =>
      note(reason, `${reason}${i}`, ago((i + 1) * SECOND), { who: `p${i}` })
    );
  server.notifications = [
    ...many('follow', 15),
    ...many('like', 15),
    ...many('reply', 18).map((n) => ({ ...n, indexedAt: ago(HOUR) })),
  ];
  const tab = await openTab({ server });
  const kinds = tab.toasts.map((name) => name.replace(/\d+$/, ''));
  assert.equal(kinds.filter((kind) => kind === 'reply').length, 18);
  assert.equal(kinds.length, 20);

  server.notifications = many('reply', 25).map((n, i) => ({
    ...n,
    uri: `${n.uri}-late`,
    indexedAt: iso(tab.timers.now() - i),
  }));
  tab.toasts.length = 0;
  await tab.timers.advance(MINUTE);
  assert.equal(tab.toasts.length, 20);
  assert.deepEqual(
    server.notifications.map(({ uri }) => tab.service.wasToasted(uri)),
    Array.from({ length: 25 }, (_, i) => i < 20)
  );
});

test('the toast of a liked feed says so, and no post is looked up for it', async () => {
  const server = makeServer();
  const subject = `at://${ME}/app.bsky.feed.generator/cats`;
  server.notifications = [note('like', 'l', ago(MINUTE), { subject })];
  const tab = await openTab({ server });
  assert.deepEqual(tab.toasts, ['l']);
  assert.deepEqual(server.lookups, []);
  const [item] = tab.service.getNews();
  assert.equal(buildNewsToast(item, undefined, T0).action, 'liked your feed');
});

test('a toast has no blank name and no invalid handle', () => {
  const item = {
    ...{ kind: 'reply', reason: 'reply', snippet: 'Hi', subjectUri: MINE, at: ago(MINUTE) },
    author: { did: 'did:plc:dan', handle: 'dan.test', name: '  ', avatar: '' },
  };
  assert.equal(buildNewsToast(item, null, T0).author, 'dan.test');
  const nobody = { ...item, author: { ...item.author, handle: 'handle.invalid' } };
  assert.deepEqual(
    [buildNewsToast(nobody, null, T0).author, buildNewsToast(nobody, null, T0).handle],
    ['', '']
  );
});

// More than one request gives

const manyLikes = (count, newestMs, stepMs = SECOND) =>
  Array.from({ length: count }, (_, i) =>
    note('like', `l${i}-${newestMs}`, iso(newestMs - i * stepMs), { who: `p${i}` })
  );

for (const [count, extra] of [
  [120, ['page']],
  [450, ['page', 'page', 'answers']],
]) {
  test(`a reply below ${count} likes is found, on the first run and later`, async () => {
    const server = makeServer();
    server.notifications = [...manyLikes(count, T0), note('reply', 'first', ago(HOUR))];
    const tab = await openTab({ server });
    assert.ok(tab.listed().includes('first'));
    assert.ok(tab.toasts.includes('first'));
    assert.deepEqual(server.extra, extra);
    await tab.timers.advance(5 * MINUTE);
    assert.deepEqual(server.extra, extra, 'not at each poll');

    const nowMs = tab.timers.now();
    const later = [...manyLikes(count, nowMs, 1), note('mention', 'second', iso(nowMs - count))];
    server.notifications.unshift(...later);
    await tab.timers.advance(POLL_MS);
    assert.ok(tab.listed().includes('second'));
    assert.ok(tab.listed().includes('first'));
    assert.ok(tab.toasts.includes('second'));
    assert.deepEqual(server.extra, [...extra, ...extra]);
  });
}

test('older ones that can not be had are asked for again, and never told as seen', async () => {
  const server = makeServer();
  server.notifications = [...manyLikes(450, T0), note('reply', 'r', ago(HOUR))];
  server.extraError = new Error('Down');
  let tab;
  const warnings = await warningsOf(async () => {
    tab = await openTab({ server });
    await tab.timers.advance(2 * MINUTE);
  });
  assert.equal(warnings.length, 1);
  assert.equal(tab.listed().length, 100);
  assert.equal(holdAll(tab).pending.news.seenUntil, undefined);
  assert.equal(server.extra.length, 1, 'not at each poll');
  server.extraError = null;
  await tab.timers.advance(5 * MINUTE);
  assert.ok(tab.listed().includes('r'));
});

test('"Mark all" covers no more than its page was told of', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage() };
  const tab = await tabWith(['a'], shared);
  const other = await openTab({ ...shared, server: tab.server });
  tab.setHidden(true);
  await shared.timers.advance(SECOND);
  tab.server.notifications.unshift(note('like', 'late', iso(shared.timers.now())));
  await shared.timers.advance(POLL_MS);
  assert.ok(other.listed().includes('late'));
  assert.equal(holdAll(tab).pending.news.seenUntil, iso(T0 - MINUTE + 1));
  tab.setHidden(false);
  assert.notEqual(holdAll(tab).pending.news.seenUntil, iso(T0 - MINUTE + 1));
});

test("what was seen in Bluesky's list doesn't come back with the Watched tab", async () => {
  const tab = await openTab();
  const { server } = tab;
  tab.service.setNotificationsPage('list');
  await tab.timers.advance(5 * SECOND);
  server.notifications = [note('like', 'l', iso(tab.timers.now()))];
  server.seenAt = iso(tab.timers.now() + 1);
  await tab.timers.advance(5 * SECOND);
  tab.service.setNotificationsPage('watched');
  await tab.timers.advance(MINUTE);
  assert.deepEqual(tab.listed(), []);
  assert.deepEqual(tab.toasts, []);
});

test("another account's page says nothing about what is seen here", async () => {
  const tab = await openTab({ server: reactions(makeServer()), isPageAccount: false });
  tab.service.setNotificationsPage('list');
  const { length } = tab.server.requests;
  tab.service.noteAllSeen();
  await tab.timers.advance(SECOND);
  assert.equal(tab.server.requests.length, length);
});

test('as the script starts it drops what is older than 7 days, of every account', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage() };
  const server = makeServer({ did: 'did:plc:two' });
  server.notifications = [note('reply', 'a', ago(MINUTE))];
  const first = await openTab({ ...shared, server });
  first.setHidden(true);
  shared.storage.values.set('other', 'x');
  await shared.timers.advance(6 * 24 * HOUR);
  await openTab({ ...shared, hasApi: false });
  assert.ok([...shared.storage.values.keys()].some((key) => key.includes('did:plc:two')));
  await shared.timers.advance(2 * 24 * HOUR);
  await openTab({ ...shared, hasApi: false });
  const news = [...shared.storage.values].filter(([key]) => key.includes('did:'));
  assert.equal(news.length, 2);
  assert.ok(news.every(([, value]) => value === 'null'));
  assert.equal(shared.storage.values.get('other'), 'x');
  shared.storage.setValue = (key) => assert.fail(`wrote ${key} again`);
  await openTab({ ...shared, hasApi: false });
});

test('a refused login is tried less and less often, by all tabs together', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage(), server: makeServer() };
  const { server } = shared;
  server.loginError = Object.assign(new Error('Invalid password'), { status: 401 });
  await warningsOf(async () => {
    await openTab(shared);
    await openTab(shared);
    assert.equal(server.logins, 1);
    await shared.timers.advance(HOUR);
    assert.ok(server.logins >= 5 && server.logins <= 8, `${server.logins} in an hour`);
    const before = server.logins;
    await shared.timers.advance(10 * HOUR);
    const more = server.logins - before;
    assert.ok(more >= 9 && more <= 12, `${more} in ten hours`);
  });
  // The password has been changed: the script logs in as a page loads, and the news go along
  server.loginError = null;
  const { logins } = server;
  const changed = await openTab({ ...shared, begun: true });
  assert.equal(server.logins, logins + 1);
  assert.equal(server.requests.length, 1);
  changed.setHidden(true);
  // That has ended the waiting for the other tabs too
  await shared.timers.advance(MINUTE);
  assert.equal(server.logins, logins + 3);
});

test('a login that fails for want of a connection is tried on as before', async () => {
  const server = makeServer();
  server.loginError = new Error('Failed to fetch');
  const tab = await openTab({ server });
  await warningsOf(() => tab.timers.advance(10 * MINUTE));
  assert.ok(server.logins >= 10, `${server.logins}`);
});

test('of older ones the pages that came are kept, and the rest is asked for now and then', async () => {
  const shared = { timers: makeTimers(), storage: makeStorage(), server: makeServer() };
  const { server } = shared;
  server.notifications = [...manyLikes(450, T0), note('reply', 'r', ago(HOUR))];
  server.reasonsError = new Error('Refused');
  await warningsOf(async () => {
    const tab = await openTab(shared);
    await openTab(shared);
    // As many as are kept
    assert.equal(tab.listed().length, 200);
    await shared.timers.advance(HOUR);
    assert.equal(holdAll(tab).pending.news.seenUntil, undefined);
  });
  assert.ok(server.requests.length < 170, `${server.requests.length} requests in an hour`);
  const tries = server.extra.filter((kind) => kind === 'answers').length;
  assert.ok(tries >= 6 && tries <= 13, `${tries} tries in an hour`);
});
