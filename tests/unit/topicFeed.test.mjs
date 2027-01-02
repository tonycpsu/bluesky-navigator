import test from 'node:test';
import assert from 'node:assert/strict';
import { BlueskyAPI } from '../../src/api.js';
import { createTopicSource } from '../../src/topics/topicFeed.js';

const FEED_PREFIX = 'at://did:plc:qrz3lhbyuxbeilrc6nekdqme/app.bsky.feed.generator/';
const noGap = async () => true;

/** A clock whose timeouts run only when `advance` passes them. */
function makeTimers() {
  const queue = new Map();
  let nextId = 1;
  const timers = {
    t: 1000,
    setTimeout(fn, ms) {
      queue.set(nextId, { at: timers.t + ms, fn });
      return nextId++;
    },
    clearTimeout: (id) => queue.delete(id),
    now: () => timers.t,
    pending: () => queue.size,
    async advance(ms) {
      for (let i = 0; i < 20; i++) await Promise.resolve();
      timers.t += ms;
      for (const [id, { at, fn }] of [...queue]) {
        if (at > timers.t) continue;
        queue.delete(id);
        fn();
      }
    },
  };
  return timers;
}
const never = () => new Promise(() => {});

const view = (n, { viewer = { muted: false }, authorLabels, labels, ...extra } = {}) => ({
  post: {
    uri: `at://did:plc:a${n}/app.bsky.feed.post/p${n}`,
    author: {
      did: `did:plc:a${n}`,
      handle: `a${n}.test`,
      displayName: `Author ${n}`,
      avatar: `https://cdn.test/${n}.jpg`,
      ...(viewer && { viewer }),
      ...(authorLabels && { labels: authorLabels }),
    },
    record: { text: `post ${n}` },
    indexedAt: `2026-12-20T12:00:0${n}.000Z`,
    likeCount: n,
    ...(labels && { labels }),
    ...extra,
  },
});
/** What a topic's feed gives to search for when nothing in it was quoted, shared or answered. */
const NO_TARGETS = { quoted: [], urls: [], threads: [] };
const uris = (posts) => posts.map((p) => p.uri.split('/').pop());

const xrpcError = (status, error, message = error) =>
  Object.assign(new Error(message), { status, error });

/** Fails the test if the source ever uses it. */
const forbiddenFetch = () => assert.fail('fetch must not be used when an api is given');

/** A logged-in BlueskyAPI with a fake agent. `getFeed` and `getTrends` take the parameters. */
function loginSource({
  getFeed = () => ({ feed: [] }),
  getTrends = () => ({ trends: [] }),
  getProfiles = () => ({ profiles: [] }),
  searchPosts = () => ({ posts: [] }),
  login,
  session = { did: 'did:me' },
} = {}) {
  const api = new BlueskyAPI('https://pds.example', 'me', 'pw');
  const calls = [];
  const timers = makeTimers();
  const answer = (name, fn) => async (params, options) => {
    calls.push(options ? [name, params, options] : [name, params]);
    return { data: await fn(params) };
  };
  api.agent = {
    session,
    getProfiles: answer('getProfiles', getProfiles),
    login: login ?? (async () => (api.agent.session = { did: 'did:me' })),
    app: {
      bsky: {
        feed: {
          getFeed: answer('getFeed', getFeed),
          searchPostsV2: answer('searchPostsV2', searchPosts),
        },
        unspecced: { getTrends: answer('getTrends', getTrends) },
      },
    },
  };
  return { api, calls, timers, source: createTopicSource({ api, fetch: forbiddenFetch, timers }) };
}

/** A public source over a fake fetch; `respond(url)` gives `[status, body]` or throws. */
function publicSource(respond) {
  const calls = [];
  const timers = makeTimers();
  const fetch = async (url, options) => {
    calls.push({ url: new URL(url), options });
    const [status, body] = await respond(new URL(url));
    return { ok: status < 400, status, json: async () => body };
  };
  return { calls, timers, source: createTopicSource({ fetch, timers }) };
}

async function quietly(fn) {
  const original = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = original;
  }
}

test('login mode reads trends and both feed pages through the api, never fetch', async () => {
  const { source, calls } = loginSource({
    getTrends: () => ({ trends: [{ topic: 't1', displayName: 'One' }] }),
    getFeed: ({ cursor }) =>
      cursor ? { feed: [view(2)], cursor: 'more' } : { feed: [view(1)], cursor: 'c2' },
  });
  assert.equal(source.mode, 'login');
  assert.equal(await source.ready(), true);
  assert.equal((await source.getTrends())[0].topicId, 't1');
  let gaps = 0;
  const { status, posts, partial } = await source.getPosts('t1', async () => {
    gaps++;
    return true;
  });
  assert.equal(status, 'ok');
  assert.deepEqual(uris(posts), ['p1', 'p2']);
  assert.equal(partial, false);
  assert.equal(gaps, 1);
  assert.deepEqual(calls, [
    ['getTrends', { limit: 25 }],
    ['getFeed', { feed: `${FEED_PREFIX}t1`, limit: 100 }],
    ['getFeed', { feed: `${FEED_PREFIX}t1`, cursor: 'c2', limit: 100 }],
  ]);
});

test('posts have the TopicPost shape', async () => {
  const { source } = loginSource({ getFeed: () => ({ feed: [view(1)] }) });
  assert.deepEqual((await source.getPosts('t1', noGap)).posts, [
    {
      uri: 'at://did:plc:a1/app.bsky.feed.post/p1',
      authorDid: 'did:plc:a1',
      authorHandle: 'a1.test',
      authorName: 'Author 1',
      authorAvatar: 'https://cdn.test/1.jpg',
      text: 'post 1',
      indexedAt: '2026-12-20T12:00:01.000Z',
      likeCount: 1,
      seenAt: null,
      reportedAt: null,
      unfiltered: false,
    },
  ]);
});

test('ready logs in when needed, and is false when the login fails', async () => {
  const good = loginSource({ session: null });
  assert.equal(await good.source.ready(), true);

  const bad = loginSource({
    session: null,
    login: async () => {
      throw xrpcError(401, 'AuthenticationRequired');
    },
  });
  assert.equal(await quietly(() => bad.source.ready()), false);
  assert.deepEqual(bad.calls, []);
});

test('login mode makes no request once its session is gone', async () => {
  const { source, api, calls } = loginSource();
  api.agent.session = null;
  await assert.rejects(source.getTrends(), { isNotLoggedIn: true });
  await assert.rejects(source.getPosts('t1', noGap), { isNotLoggedIn: true });
  assert.deepEqual(calls, []);
});

test('public mode asks the public API, without credentials or headers', async () => {
  const { source, calls } = publicSource((url) =>
    url.pathname.endsWith('getTrends')
      ? [200, { trends: [{ topic: 't1' }] }]
      : [200, { feed: [view(1)] }]
  );
  assert.equal(source.mode, 'public');
  assert.equal(await source.ready(), true);
  assert.equal((await source.getTrends())[0].topicId, 't1');
  const { posts } = await source.getPosts('t1', noGap);
  assert.equal(posts[0].unfiltered, true);

  const [trends, feed] = calls;
  const base = 'https://public.api.bsky.app/xrpc/';
  assert.equal(trends.url.href, `${base}app.bsky.unspecced.getTrends?limit=25`);
  assert.equal(feed.url.origin + feed.url.pathname, `${base}app.bsky.feed.getFeed`);
  assert.deepEqual(Object.fromEntries(feed.url.searchParams), {
    feed: `${FEED_PREFIX}t1`,
    limit: '100',
  });
  for (const { options } of calls) assert.deepEqual(options, { credentials: 'omit' });
});

test('posts by muted or blocked accounts are dropped', async () => {
  const uri = 'at://did:plc:me/app.bsky.graph.block/1';
  const { source } = loginSource({
    getFeed: () => ({
      feed: [
        view(1, { viewer: { muted: true } }),
        view(2, { viewer: { muted: false, mutedByList: { uri } } }),
        view(3, { viewer: { blocking: uri } }),
        view(4, { viewer: { blockingByList: { uri } } }),
        view(5, { viewer: { blockedBy: true } }),
        view(6, { viewer: { muted: false, blockedBy: false, following: uri } }),
      ],
    }),
  });
  const { posts, hiddenAuthors } = await source.getPosts('t1', noGap);
  assert.deepEqual(uris(posts), ['p6']);
  assert.deepEqual(
    hiddenAuthors,
    [1, 2, 3, 4, 5].map((n) => `did:plc:a${n}`)
  );
});

test('hidden authors are listed once, and never in public mode', async () => {
  const feed = [
    view(1, { viewer: { muted: true } }),
    view(1, { viewer: { muted: true }, uri: 'at://did:plc:a1/app.bsky.feed.post/other' }),
  ];
  const login = loginSource({ getFeed: () => ({ feed }) });
  assert.deepEqual((await login.source.getPosts('t1', noGap)).hiddenAuthors, ['did:plc:a1']);

  const labels = [{ val: '!no-unauthenticated' }];
  const open = publicSource(() => [200, { feed: [view(1, { labels })] }]);
  assert.deepEqual((await open.source.getPosts('t1', noGap)).hiddenAuthors, []);
});

test('a post whose author has no viewer is not confirmed by a login', async () => {
  const { source } = loginSource({
    getFeed: () => ({ feed: [view(1, { viewer: null }), view(2)] }),
  });
  const { posts } = await source.getPosts('t1', noGap);
  assert.deepEqual(
    posts.map((p) => p.unfiltered),
    [true, false]
  );
});

test('quote posts by accounts muted for quotes only are dropped, their other posts are not', async () => {
  const quoted = { uri: 'at://did:plc:q/app.bsky.feed.post/q' };
  const viewer = { muted: false, mutedOnlyQuoteposts: true };
  const recordView = (record) => ({ $type: 'app.bsky.embed.record#view', record });
  const { source } = loginSource({
    getFeed: () => ({
      feed: [
        view(1, { viewer, embed: recordView(quoted) }),
        view(2, {
          viewer,
          embed: { $type: 'app.bsky.embed.recordWithMedia#view', record: { record: quoted } },
        }),
        view(3, { viewer }),
        view(4, { viewer, embed: { $type: 'app.bsky.embed.images#view', images: [] } }),
        view(5, {
          viewer,
          embed: recordView({ uri: 'at://did:plc:q/app.bsky.feed.generator/cats' }),
        }),
        view(6, { embed: recordView(quoted) }),
      ],
    }),
  });
  const { posts, hiddenAuthors } = await source.getPosts('t1', noGap);
  assert.deepEqual(uris(posts), ['p3', 'p4', 'p5', 'p6']);
  assert.deepEqual(hiddenAuthors, []);
});

test('a request that never settles fails after 30 seconds, in both modes', async () => {
  for (const make of [
    () => loginSource({ getTrends: never, getFeed: never }),
    () => publicSource(never),
  ]) {
    const { source, timers } = make();
    for (const read of [() => source.getTrends(), () => source.getPosts('t1', noGap)]) {
      let failure = null;
      const reading = read().catch((error) => (failure = error));
      await timers.advance(29_999);
      assert.equal(failure, null);
      await timers.advance(1);
      await reading;
      assert.match(failure.message, /timed out/i);
      assert.equal(failure.status, undefined);
    }
  }
});

test('a second page that never settles keeps the first', async () => {
  const { source, timers } = publicSource((url) =>
    url.searchParams.has('cursor') ? never() : [200, { feed: [view(1)], cursor: 'c2' }]
  );
  const reading = quietly(() => source.getPosts('t1', noGap));
  await timers.advance(30_000);
  const { posts, partial } = await reading;
  assert.deepEqual(uris(posts), ['p1']);
  assert.equal(partial, true);
});

test('a login that never settles counts as failed after 30 seconds', async () => {
  const { source, timers } = loginSource({ session: null, login: never });
  const ready = quietly(() => source.ready());
  await timers.advance(30_000);
  assert.equal(await ready, false);
});

test('a finished request leaves no timeout behind', async () => {
  const { source, timers } = publicSource(() => [200, { feed: [] }]);
  await source.getPosts('t1', noGap);
  assert.equal(timers.pending(), 0);
});

test('!no-unauthenticated posts are dropped in public mode only', async () => {
  const label = [{ val: '!no-unauthenticated' }];
  const feed = [
    view(1, { labels: label }),
    view(2, { authorLabels: label }),
    view(3, { labels: [{ val: 'spam' }] }),
  ];
  const open = publicSource(() => [200, { feed }]);
  assert.deepEqual(uris((await open.source.getPosts('t1', noGap)).posts), ['p3']);
  const login = loginSource({ getFeed: () => ({ feed }) });
  assert.deepEqual(uris((await login.source.getPosts('t1', noGap)).posts), ['p1', 'p2', 'p3']);
});

test('a missing feed is gone, in both modes', async () => {
  const errors = [
    ['UnknownFeed', 'Feed not found'],
    ['InvalidRequest', 'could not find feed'],
  ];
  for (const [error, message] of errors) {
    const login = loginSource({
      getFeed: () => {
        throw xrpcError(400, error, message);
      },
    });
    const open = publicSource(() => [400, { error, message }]);
    for (const { source } of [login, open]) {
      assert.deepEqual(await source.getPosts('t1', noGap), {
        status: 'gone',
        posts: [],
        hiddenAuthors: [],
        facts: [],
        partial: false,
        targets: NO_TARGETS,
      });
    }
  }
});

test('server errors, network errors and unreadable answers throw', async () => {
  const offline = () => {
    throw new TypeError('Failed to fetch');
  };
  const down = () => {
    throw xrpcError(500, 'InternalServerError');
  };
  await assert.rejects(loginSource({ getFeed: down }).source.getPosts('t1', noGap), {
    status: 500,
  });
  await assert.rejects(loginSource({ getFeed: offline }).source.getPosts('t1', noGap), TypeError);
  await assert.rejects(loginSource({ getFeed: () => ({}) }).source.getPosts('t1', noGap));
  await assert.rejects(publicSource(() => [500, {}]).source.getPosts('t1', noGap), {
    status: 500,
  });
  await assert.rejects(publicSource(offline).source.getPosts('t1', noGap), TypeError);
});

test('a failing second page keeps the first', async () => {
  const { source } = publicSource((url) =>
    url.searchParams.has('cursor') ? [500, {}] : [200, { feed: [view(1)], cursor: 'c2' }]
  );
  const { status, posts, partial } = await quietly(() => source.getPosts('t1', noGap));
  assert.equal(status, 'ok');
  assert.equal(partial, true);
  assert.deepEqual(uris(posts), ['p1']);
});

test('the second page is not requested when the gap says to stop', async () => {
  const { source, calls } = publicSource(() => [200, { feed: [view(1)], cursor: 'c2' }]);
  const { posts, partial } = await source.getPosts('t1', async () => false);
  assert.deepEqual(uris(posts), ['p1']);
  assert.equal(partial, true);
  assert.equal(calls.length, 1);
});

test('a post on both pages is listed once', async () => {
  const { source } = publicSource(() => [200, { feed: [view(1)], cursor: 'c' }]);
  assert.deepEqual(uris((await source.getPosts('t1', noGap)).posts), ['p1']);
});

test('an empty feed is ok', async () => {
  const { source } = publicSource(() => [200, { feed: [] }]);
  assert.deepEqual(await source.getPosts('t1', noGap), {
    status: 'ok',
    posts: [],
    hiddenAuthors: [],
    facts: [],
    partial: false,
    targets: NO_TARGETS,
  });
});

test('public mode pauses for 60 seconds after a 429', async () => {
  let status = 429;
  const { source, calls, timers } = publicSource(() => [status, { trends: [] }]);
  assert.equal(source.isRateLimited(), false);
  await assert.rejects(source.getTrends(), { status: 429 });
  status = 200;
  timers.t += 59_999;
  assert.equal(source.isRateLimited(), true);
  await assert.rejects(source.getTrends(), { status: 429, isRateLimitCooldown: true });
  assert.equal(calls.length, 1);
  timers.t += 1;
  assert.equal(source.isRateLimited(), false);
  assert.deepEqual(await source.getTrends(), []);
});

test('setting the clock back ends the public pause', async () => {
  const { source, timers } = publicSource(() => [429, {}]);
  await assert.rejects(source.getTrends(), { status: 429 });
  timers.t -= 3_600_000;
  assert.equal(source.isRateLimited(), false);
});

test('login mode shares the api rate-limit pause', async () => {
  const { source, calls } = loginSource({
    getTrends: () => {
      throw xrpcError(429, 'RateLimitExceeded');
    },
  });
  await quietly(() => assert.rejects(source.getTrends(), { status: 429 }));
  assert.equal(source.isRateLimited(), true);
  await assert.rejects(source.getPosts('t1', noGap), { isRateLimitCooldown: true });
  assert.equal(calls.length, 1);
});

const inTurn = (request) => request();
const didsOf = (from, to) =>
  Array.from({ length: to - from + 1 }, (_, i) => `did:plc:a${from + i}`);
/** Answers getProfiles; `viewers` gives the accounts that aren't plain ones. */
const profilesOf =
  (viewers = {}) =>
  ({ actors }) => ({
    profiles: actors.map((did) => ({ did, viewer: viewers[did] ?? { muted: false } })),
  });
const askedOf = (calls) =>
  calls.filter(([name]) => name === 'getProfiles').map(([, { actors }]) => actors);

test('getHiddenAuthors asks for 25 accounts at a time and applies the same viewer rules', async () => {
  const uri = 'at://did:plc:me/app.bsky.graph.block/1';
  const { source, calls } = loginSource({
    getProfiles: profilesOf({
      'did:plc:a1': { muted: true },
      'did:plc:a2': { muted: false, mutedByList: { uri } },
      'did:plc:a3': { blocking: uri },
      'did:plc:a4': { blockingByList: { uri } },
      'did:plc:a30': { blockedBy: true },
      'did:plc:a31': { muted: false, mutedOnlyQuoteposts: true },
    }),
  });
  let turns = 0;
  const hidden = await source.getHiddenAuthors([...didsOf(1, 60), 'did:plc:a1'], (request) => {
    turns++;
    return request();
  });
  assert.deepEqual(hidden, [...didsOf(1, 4), 'did:plc:a30']);
  assert.deepEqual(askedOf(calls), [didsOf(1, 25), didsOf(26, 50), didsOf(51, 60)]);
  assert.equal(turns, 3);
});

test('answers about authors, also those that came with a feed, are used for 10 minutes', async () => {
  const { source, calls, timers } = loginSource({
    getFeed: () => ({
      feed: [view(1), view(2, { viewer: { muted: true } }), view(3, { viewer: null })],
    }),
    getProfiles: profilesOf({ 'did:plc:a4': { muted: true } }),
  });
  await source.getPosts('t1', noGap);
  const ask = () => source.getHiddenAuthors(didsOf(1, 4), inTurn);
  assert.deepEqual((await ask()).sort(), ['did:plc:a2', 'did:plc:a4']);
  assert.deepEqual(askedOf(calls), [didsOf(3, 4)]);
  await timers.advance(10 * 60 * 1000);
  assert.deepEqual((await ask()).sort(), ['did:plc:a2', 'did:plc:a4']);
  assert.equal(askedOf(calls).length, 1);
  await timers.advance(1);
  assert.deepEqual(await ask(), ['did:plc:a4']);
  assert.deepEqual(askedOf(calls)[1], didsOf(1, 4));
});

test('a failed author check throws, and keeps what it learned', async () => {
  let failing = true;
  const { source, calls } = loginSource({
    getProfiles: (params) => {
      if (failing && params.actors.includes('did:plc:a26')) throw xrpcError(502, 'Down');
      return profilesOf()(params);
    },
  });
  await assert.rejects(source.getHiddenAuthors(didsOf(1, 30), inTurn), { status: 502 });
  failing = false;
  calls.length = 0;
  assert.deepEqual(await source.getHiddenAuthors(didsOf(1, 30), inTurn), []);
  assert.deepEqual(askedOf(calls), [didsOf(26, 30)]);
});

test('an author check fails if profiles come without a viewer, or the session is gone', async () => {
  const { source, api } = loginSource({
    getProfiles: ({ actors }) => ({ profiles: actors.map((did) => ({ did })) }),
  });
  await assert.rejects(source.getHiddenAuthors(['did:plc:a1'], inTurn), /Unreadable/);
  api.agent.session = null;
  await assert.rejects(source.getHiddenAuthors(['did:plc:a1'], inTurn), { isNotLoggedIn: true });
});

test('an account that getProfiles leaves out counts as not hidden', async () => {
  const { source } = loginSource();
  assert.deepEqual(await source.getHiddenAuthors(['did:plc:gone'], inTurn), []);
});

test('an author check that never settles fails after 30 seconds', async () => {
  const { source, timers } = loginSource({ getProfiles: never });
  const failure = assert.rejects(source.getHiddenAuthors(['did:plc:a1'], inTurn), /timed out/i);
  await timers.advance(30_000);
  await failure;
});

test('public mode checks no authors', async () => {
  const { source, calls } = publicSource(() => assert.fail('no request expected'));
  assert.deepEqual(await source.getHiddenAuthors(['did:plc:a1'], inTurn), []);
  assert.deepEqual(calls, []);
});

test('facts cover every post read once, also those that must not be shown', async () => {
  const quoted = 'at://did:plc:q/app.bsky.feed.post/q';
  const muted = view(1, {
    viewer: { muted: true },
    embed: { $type: 'app.bsky.embed.record#view', record: { uri: quoted } },
  });
  const loggedInOnly = view(2, { labels: [{ val: '!no-unauthenticated' }] });
  const getFeed = (cursor) =>
    cursor ? { feed: [loggedInOnly, view(3)] } : { feed: [muted, loggedInOnly], cursor: 'c2' };
  const login = loginSource({ getFeed: ({ cursor }) => getFeed(cursor) });
  const open = publicSource((url) => [200, getFeed(url.searchParams.get('cursor'))]);
  for (const { source } of [login, open]) {
    const { facts } = await source.getPosts('t1', noGap);
    assert.deepEqual(uris(facts), ['p1', 'p2', 'p3']);
    assert.deepEqual(facts[0], {
      uri: 'at://did:plc:a1/app.bsky.feed.post/p1',
      authorDid: 'did:plc:a1',
      replyRoot: null,
      replyParent: null,
      quote: quoted,
      links: [],
      at: Date.parse('2026-12-20T12:00:01.000Z'),
    });
  }
  assert.deepEqual(uris((await login.source.getPosts('t1', noGap)).posts), ['p2', 'p3']);
});

const uriOf = (n) => `at://did:plc:a${n}/app.bsky.feed.post/p${n}`;
const card = (uri) => ({ $type: 'app.bsky.embed.external#view', external: { uri } });
const quoteEmbed = {
  $type: 'app.bsky.embed.record#view',
  record: { uri: 'at://did:plc:q/app.bsky.feed.post/q' },
};
/** Post views as a search returns them, from arguments for `view`. */
const found = (...args) => args.map((arg) => view(...arg).post);

test('targets are the listed posts with quotes or replies, and the links 3 accounts share', async () => {
  const story = 'https://www.news.test/story/';
  const feed = [
    view(1, { quoteCount: 2, replyCount: 0, embed: card(story) }),
    view(2, { quoteCount: 0, replyCount: 7, embed: card(story) }),
    view(3, { quoteCount: 1, replyCount: 1, embed: card('http://news.test/story') }),
    view(4),
  ];
  const expected = {
    quoted: [uriOf(1), uriOf(3)],
    urls: [story, 'http://news.test/story'],
    threads: [
      { uri: uriOf(2), replyCount: 7 },
      { uri: uriOf(3), replyCount: 1 },
    ],
  };
  const login = loginSource({ getFeed: () => ({ feed }) });
  const open = publicSource(() => [200, { feed }]);
  for (const { source } of [login, open]) {
    assert.deepEqual((await source.getPosts('t1', noGap)).targets, expected);
  }
});

test('targets leave out posts that must not be shown', async () => {
  const counts = { quoteCount: 5, replyCount: 5, embed: card('https://news.test/story') };
  const feed = [
    view(1, { ...counts, viewer: { muted: true } }),
    view(2, { ...counts, viewer: { blockedBy: true } }),
    view(3, { ...counts, labels: [{ val: '!no-unauthenticated' }] }),
    view(4, counts),
  ];
  const login = loginSource({ getFeed: () => ({ feed }) });
  const { targets } = await login.source.getPosts('t1', noGap);
  assert.deepEqual(targets.quoted, [uriOf(3), uriOf(4)]);
  assert.deepEqual(
    targets.threads.map(({ uri }) => uri),
    [uriOf(3), uriOf(4)]
  );
  assert.deepEqual(targets.urls, []);

  const open = publicSource(() => [200, { feed }]);
  assert.deepEqual((await open.source.getPosts('t1', noGap)).targets.quoted, [1, 2, 4].map(uriOf));
});

test('replies are no threads to search, but can be quoted', async () => {
  const other = { uri: uriOf(9) };
  const counts = { quoteCount: 1, replyCount: 3 };
  const replying = (reply) => ({ ...counts, record: { text: 'Reply', reply } });
  const feed = [
    view(1, replying({ root: other, parent: other })),
    view(2, replying({ root: other })),
    view(3, replying({ parent: other })),
    view(4, counts),
  ];
  const { source } = loginSource({ getFeed: () => ({ feed }) });
  const { targets } = await source.getPosts('t1', noGap);
  assert.deepEqual(targets.threads, [{ uri: uriOf(4), replyCount: 3 }]);
  assert.deepEqual(targets.quoted, [1, 2, 3, 4].map(uriOf));
});

/** How long values are in a request's address, with the parameter's name, `=` and `&` for each. */
const encodedLength = (name, values) =>
  values.reduce((sum, value) => sum + `&${name}=${encodeURIComponent(value)}`.length, 0);

test('quoted posts are cut to what fits in a request, the most quoted first', async () => {
  // Out of order: 7 and 100 have no common factor
  const counts = Array.from({ length: 100 }, (_, i) => ((i * 7) % 100) + 1);
  const feed = counts.map((quoteCount) => view(quoteCount, { quoteCount }));
  const { source } = loginSource({ getFeed: () => ({ feed }) });
  const { quoted } = (await source.getPosts('t1', noGap)).targets;
  assert.deepEqual(
    quoted,
    quoted.map((_, i) => uriOf(100 - i))
  );
  assert.ok(quoted.length < 100);
  assert.ok(encodedLength('embeddedAtUris', quoted) <= 6500);
  const oneMore = [...quoted, uriOf(100 - quoted.length)];
  assert.ok(encodedLength('embeddedAtUris', oneMore) > 6500);
});

test('shared links are cut to what fits in a request, the most shared first', async () => {
  // Long only once encoded
  const tooLong = `https://news.test/long?q=${'%C3%A9'.repeat(700)}`;
  assert.ok(tooLong.length < 6500);
  const pages = Array.from(
    { length: 60 },
    (_, i) => `https://news.test/${i}?q=${'%26'.repeat(30)}`
  );
  const facets = (uris) =>
    uris.map((uri) => ({ features: [{ $type: 'app.bsky.richtext.facet#link', uri }] }));
  // The last page is shared by one more account than the others, the one too long by two more
  const sharedBy = [
    [...pages, tooLong],
    [...pages, tooLong],
    [...pages, tooLong],
  ];
  sharedBy.push([pages[59], tooLong], [tooLong]);
  const feed = sharedBy.map((uris, i) => view(i, { record: { text: '', facets: facets(uris) } }));
  const { source } = loginSource({ getFeed: () => ({ feed }) });
  const { urls } = (await source.getPosts('t1', noGap)).targets;
  assert.deepEqual(urls, [pages[59], ...pages.slice(0, urls.length - 1)]);
  assert.ok(urls.length > 1 && urls.length < 60);
  assert.ok(encodedLength('urls', urls) <= 6500);
  assert.ok(encodedLength('urls', [...urls, pages[urls.length - 1]]) > 6500);
});

test('a login searches through the appview, a page at a time', async () => {
  const { source, calls } = loginSource({
    searchPosts: ({ cursor }) => ({ posts: found([1]), ...(!cursor && { cursor: 'c2' }) }),
  });
  const filter = { embeddedAtUris: [uriOf(8), uriOf(9)] };
  const first = await source.search(filter, 'quote');
  assert.equal(first.cursor, 'c2');
  assert.equal((await source.search(filter, 'quote', first.cursor)).cursor, null);
  const options = { headers: { 'atproto-proxy': 'did:web:api.bsky.app#bsky_appview' } };
  assert.deepEqual(calls, [
    ['searchPostsV2', { ...filter, sort: 'recent', limit: 100 }, options],
    ['searchPostsV2', { ...filter, sort: 'recent', limit: 100, cursor: 'c2' }, options],
  ]);
});

test('public mode searches at api.bsky.app, for the first page only', async () => {
  const { source, calls } = publicSource(() => [200, { posts: found([1]), cursor: 'c2' }]);
  const urls = ['https://news.test/a?b=1&c=2', 'http://news.test/d'];
  assert.equal((await source.search({ urls }, 'link')).cursor, null);
  await source.search({ threadRootUri: uriOf(9) }, 'reply');
  const [{ url, options }, thread] = calls;
  assert.equal(url.origin + url.pathname, 'https://api.bsky.app/xrpc/app.bsky.feed.searchPostsV2');
  assert.deepEqual(
    [...url.searchParams],
    [
      ['urls', urls[0]],
      ['urls', urls[1]],
      ['sort', 'recent'],
      ['limit', '100'],
    ]
  );
  assert.equal(thread.url.searchParams.get('threadRootUri'), uriOf(9));
  assert.deepEqual(options, { credentials: 'omit' });
});

test('found posts are TopicPosts marked with how they were found', async () => {
  const views = found([1], [2, { viewer: null }]);
  const { source } = loginSource({
    getFeed: () => ({ feed: views.map((post) => ({ post })) }),
    searchPosts: () => ({ posts: views }),
  });
  const { posts: listed } = await source.getPosts('t1', noGap);
  assert.deepEqual(
    listed.map((post) => 'via' in post),
    [false, false]
  );
  const { posts } = await source.search({ threadRootUri: uriOf(9) }, 'reply');
  assert.deepEqual(
    posts,
    listed.map((post) => ({ ...post, via: 'reply' }))
  );
});

test('a search drops posts that must not be shown, and still counts them in oldestAt', async () => {
  const labels = [{ val: '!no-unauthenticated' }];
  const views = found(
    [5],
    [4, { labels }],
    [3, { viewer: { muted: false, mutedOnlyQuoteposts: true }, embed: quoteEmbed }],
    [2, { viewer: { blockedBy: true } }],
    [1, { viewer: { muted: true } }]
  );
  const filter = { embeddedAtUris: [quoteEmbed.record.uri] };
  const login = loginSource({ searchPosts: () => ({ posts: views }) });
  const signedIn = await login.source.search(filter, 'quote');
  assert.deepEqual(uris(signedIn.posts), ['p5', 'p4']);
  assert.deepEqual(signedIn.hiddenAuthors, ['did:plc:a2', 'did:plc:a1']);
  assert.equal(signedIn.oldestAt, Date.parse('2026-12-20T12:00:01.000Z'));

  const open = publicSource(() => [200, { posts: views.slice(0, 2) }]);
  const signedOut = await open.source.search(filter, 'quote');
  assert.deepEqual(uris(signedOut.posts), ['p5']);
  assert.deepEqual(signedOut.hiddenAuthors, []);
  assert.equal(signedOut.oldestAt, Date.parse('2026-12-20T12:00:04.000Z'));
});

test("a search leaves out the user's own posts and those not worth listing", async () => {
  const views = found(
    [1],
    [2, { record: { text: '' } }],
    [3, { record: { text: '' }, viewer: { muted: true } }]
  );
  const { source } = loginSource({
    session: { did: 'did:plc:a1' },
    searchPosts: () => ({ posts: views }),
  });
  const byLink = await source.search({ urls: ['https://news.test/story'] }, 'link');
  assert.deepEqual(byLink.posts, []);
  assert.deepEqual(byLink.hiddenAuthors, ['did:plc:a3']);
  assert.equal(byLink.oldestAt, Date.parse('2026-12-20T12:00:01.000Z'));
  const byQuote = await source.search({ embeddedAtUris: [uriOf(9)] }, 'quote');
  assert.deepEqual(uris(byQuote.posts), ['p2']);
});

test("the user's own posts stay out when the session ends during the search", async () => {
  const { source, api } = loginSource({
    session: { did: 'did:plc:a1' },
    searchPosts: () => {
      api.agent.session = null;
      return { posts: found([1], [2]) };
    },
  });
  const { posts } = await source.search({ threadRootUri: uriOf(9) }, 'reply');
  assert.deepEqual(uris(posts), ['p2']);
});

test('an empty search is a page without an oldest time', async () => {
  const { source } = loginSource();
  assert.deepEqual(await source.search({ threadRootUri: uriOf(9) }, 'reply'), {
    posts: [],
    hiddenAuthors: [],
    cursor: null,
    oldestAt: null,
  });
});

test('a search throws on an unreadable answer, a server error or a lost session', async () => {
  const filter = { threadRootUri: uriOf(9) };
  await assert.rejects(
    loginSource({ searchPosts: () => ({}) }).source.search(filter, 'reply'),
    /Unreadable/
  );
  await assert.rejects(publicSource(() => [200, {}]).source.search(filter, 'reply'), /Unreadable/);
  await assert.rejects(publicSource(() => [500, {}]).source.search(filter, 'reply'), {
    status: 500,
  });
  const { source, api, calls } = loginSource();
  api.agent.session = null;
  await assert.rejects(source.search(filter, 'reply'), { isNotLoggedIn: true });
  assert.deepEqual(calls, []);
});

test('a search that never settles fails after 30 seconds, in both modes', async () => {
  for (const { source, timers } of [loginSource({ searchPosts: never }), publicSource(never)]) {
    const failure = assert.rejects(
      source.search({ threadRootUri: uriOf(9) }, 'reply'),
      /timed out/i
    );
    await timers.advance(30_000);
    await failure;
  }
});

test('a 429 on a search pauses the other requests too, in both modes', async () => {
  const login = loginSource({
    searchPosts: () => {
      throw xrpcError(429, 'RateLimitExceeded');
    },
  });
  const open = publicSource(() => [429, {}]);
  for (const { source, calls } of [login, open]) {
    const search = () => source.search({ threadRootUri: uriOf(9) }, 'reply');
    await quietly(() => assert.rejects(search(), { status: 429 }));
    assert.equal(source.isRateLimited(), true);
    await assert.rejects(source.getPosts('t1', noGap), { isRateLimitCooldown: true });
    await assert.rejects(search(), { isRateLimitCooldown: true });
    assert.equal(calls.length, 1);
  }
});

test('getViews gives the posts of one page, without those that must not be shown', async () => {
  const feed = [view(1), view(1), view(2, { viewer: { muted: true } })];
  const login = loginSource({ getFeed: () => ({ feed, cursor: 'more' }) });
  assert.deepEqual(uris(await login.source.getViews('t1')), ['p1']);
  assert.equal(login.calls.length, 1);

  const labels = [{ val: '!no-unauthenticated' }];
  const open = publicSource(() => [200, { feed: [view(1), view(3, { authorLabels: labels })] }]);
  assert.deepEqual(uris(await open.source.getViews('t1')), ['p1']);

  const gone = publicSource(() => [400, { error: 'UnknownFeed' }]);
  assert.deepEqual(await gone.source.getViews('t1'), []);
  await assert.rejects(publicSource(() => [500, {}]).source.getViews('t1'), { status: 500 });
});

test('a quoted post is shown only once its author is known not to be hidden', async () => {
  const quoted = (n, viewer) => view(n, { viewer }).post;
  const { source } = loginSource({
    getProfiles: () => ({
      profiles: [
        { did: 'did:plc:a1', followersCount: 7, viewer: { following: 'at://x' } },
        { did: 'did:plc:a2', viewer: { blockedBy: true } },
      ],
    }),
  });
  assert.equal(source.canShow(quoted(1, null)), false);
  assert.equal(source.canShow(quoted(3, { muted: false })), true);
  assert.equal(source.canShow(quoted(3, { muted: true })), false);
  const accounts = await source.getAccounts(['did:plc:a1', 'did:plc:a2']);
  assert.deepEqual(accounts.get('did:plc:a1'), { followers: 7, isFollowed: true });
  assert.equal(source.canShow(quoted(1, null)), true);
  assert.equal(source.canShow(quoted(2, null)), false);
  // What the profile says is newer than what came with the quote
  assert.equal(source.canShow(quoted(2, { muted: false })), false);

  const open = publicSource(() => [200, {}]).source;
  assert.equal(open.canShow(quoted(1, null)), true);
  const labels = [{ val: '!no-unauthenticated' }];
  assert.equal(open.canShow(view(1, { authorLabels: labels }).post), false);
});
