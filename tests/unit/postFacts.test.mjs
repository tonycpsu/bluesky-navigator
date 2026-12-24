import test from 'node:test';
import assert from 'node:assert/strict';
import { PostFacts } from '../../src/topics/PostFacts.js';
import { createPublicApi } from '../../src/topics/publicApi.js';

const SEC = 1000;
const MIN = 60 * SEC;
const T0 = Date.parse('2026-12-23T12:00:00.000Z');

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
    pending: () => queue.length,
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
const view = (name, rkey, { replyTo, ...record } = {}) => ({
  uri: uriOf(name, rkey),
  author: { did: didOf(name), handle: `${name}.test` },
  record: {
    $type: 'app.bsky.feed.post',
    text: '',
    ...record,
    ...(replyTo && { reply: { root: { uri: replyTo }, parent: { uri: replyTo } } }),
  },
});
const ref = (name, rkey) => ({ actor: `${name}.test`, rkey });
const range = (n) => Array.from({ length: n }, (_, i) => i);

/** Lookups over a fake api that knows every `*.test` handle and has `posts`. */
function setup({ posts = [], loggedIn = true, isWanted, isListed } = {}) {
  const timers = makeTimers();
  const visibility = makeVisibility();
  const s = {
    timers,
    visibility,
    requests: [],
    learned: [],
    unknownHandles: new Set(),
    posts: new Map(posts.map((post) => [post.uri, post])),
    // Set to make requests throw, or wait for a promise
    onRequest: async () => {},
    logins: 0,
    onLogin: async () => (s.api.agent.session = { did: didOf('me') }),
    limitedUntil: 0,
  };
  const request = async (name, items) => {
    s.requests.push([name, items]);
    await s.onRequest(name, items);
  };
  s.api = {
    agent: { session: loggedIn ? { did: didOf('me') } : undefined },
    login: () => {
      s.logins++;
      return s.onLogin();
    },
    isRateLimited: () => timers.now() < s.limitedUntil,
    getRateLimitRemaining: () => Math.max(0, Math.ceil((s.limitedUntil - timers.now()) / SEC)),
    async getProfiles(actors) {
      await request('profiles', actors);
      return actors
        .filter((actor) => !s.unknownHandles.has(actor))
        .map((handle) => ({ did: didOf(handle.replace(/\.test$/, '')), handle }));
    },
    async getPosts(uris) {
      await request('posts', uris);
      return uris.filter((uri) => s.posts.has(uri)).map((uri) => s.posts.get(uri));
    },
  };
  s.facts = new PostFacts({ api: s.api, timers, visibility, isWanted, isListed });
  s.facts.onLearned((uris) => s.learned.push(uris));
  s.names = () => s.requests.map(([name]) => name);
  return s;
}

test('looks a post up once, however often it is asked for', async () => {
  const s = setup({ posts: [view('ann', 'a1')] });
  s.facts.want(ref('ann', 'a1'));
  s.facts.want(ref('ann', 'a1'));
  s.facts.want({ actor: 'ANN.test', rkey: 'a1' });
  await s.timers.advance(99);
  assert.deepEqual(s.requests, []);
  await s.timers.advance(1);
  assert.deepEqual(s.requests, [
    ['profiles', ['ann.test']],
    ['posts', [uriOf('ann', 'a1')]],
  ]);
  assert.deepEqual(s.learned, [[uriOf('ann', 'a1')]]);
  assert.equal(s.facts.get(uriOf('ann', 'a1')).authorDid, didOf('ann'));
  assert.equal(s.facts.uriOf(ref('ann', 'a1')), uriOf('ann', 'a1'));

  s.facts.want(ref('ann', 'a1'));
  s.facts.want({ actor: didOf('ann'), rkey: 'a1' });
  await s.timers.advance(MIN);
  assert.equal(s.requests.length, 2);
});

test('60 posts by 60 accounts take 3 requests for the accounts and 3 for the posts', async () => {
  const s = setup({ posts: range(60).map((i) => view(`u${i}`, `p${i}`)) });
  range(60).forEach((i) => s.facts.want(ref(`u${i}`, `p${i}`)));
  await s.timers.advance(SEC);
  assert.equal(s.names().filter((name) => name === 'profiles').length, 3);
  assert.equal(s.names().filter((name) => name === 'posts').length, 3);
  assert.ok(s.requests.every(([, items]) => items.length <= 25));
  assert.equal(s.learned.flat().length, 60);
});

test('an account is resolved once, and not at all when linked by DID', async () => {
  const s = setup({ posts: [view('ann', 'a1'), view('ann', 'a2'), view('bob', 'b1')] });
  s.facts.want({ actor: didOf('bob'), rkey: 'b1' });
  await s.timers.advance(SEC);
  assert.deepEqual(s.names(), ['posts']);
  s.facts.want(ref('ann', 'a1'));
  await s.timers.advance(SEC);
  s.facts.want(ref('ann', 'a2'));
  await s.timers.advance(SEC);
  assert.deepEqual(s.names(), ['posts', 'profiles', 'posts', 'posts']);
});

test("an author's own reply brings the post that starts the thread, once", async () => {
  const root = uriOf('ann', 'root');
  const s = setup({
    posts: [
      view('ann', 'root'),
      view('ann', 'r1', { replyTo: root }),
      view('ann', 'r2', { replyTo: root }),
      view('bob', 'b1', { replyTo: uriOf('cat', 'c1') }),
    ],
  });
  s.facts.want(ref('ann', 'r1'));
  s.facts.want(ref('bob', 'b1'));
  await s.timers.advance(SEC);
  s.facts.want(ref('ann', 'r2'));
  s.facts.want(ref('ann', 'r1'));
  await s.timers.advance(SEC);
  const asked = s.requests.flatMap(([, items]) => items);
  assert.equal(asked.filter((uri) => uri === root).length, 1);
  assert.ok(s.facts.get(root));
  assert.ok(!asked.includes(uriOf('cat', 'c1')));
});

test('learned posts need no request, but asking for a learned own reply brings its root', async () => {
  const root = uriOf('ann', 'root');
  const s = setup({ posts: [view('ann', 'root')] });
  s.facts.learn([view('ann', 'r1', { replyTo: root }), view('bob', 'b1')]);
  s.facts.learn([view('bob', 'b1')]);
  assert.deepEqual(s.learned, [[uriOf('ann', 'r1'), uriOf('bob', 'b1')]]);
  s.facts.want(ref('bob', 'b1'));
  await s.timers.advance(SEC);
  assert.deepEqual(s.requests, []);
  s.facts.want(ref('ann', 'r1'));
  await s.timers.advance(SEC);
  assert.deepEqual(s.requests, [['posts', [root]]]);
});

test('a listed root is not looked up, nor a post listed while it waited', async () => {
  const listed = new Set([uriOf('ann', 'root')]);
  const s = setup({
    posts: [view('ann', 'r1', { replyTo: uriOf('ann', 'root') }), view('bob', 'b1')],
    isListed: (uri) => listed.has(uri),
  });
  s.facts.want(ref('ann', 'r1'));
  await s.timers.advance(SEC);
  assert.deepEqual(s.requests.pop(), ['posts', [uriOf('ann', 'r1')]]);

  // Listed during the login that comes before the request
  s.requests.length = 0;
  s.api.agent.session = undefined;
  s.onLogin = async () => {
    listed.add(uriOf('bob', 'b1'));
    s.api.agent.session = { did: didOf('me') };
  };
  s.facts.want({ actor: didOf('bob'), rkey: 'b1' });
  await s.timers.advance(SEC);
  assert.equal(s.logins, 1);
  assert.deepEqual(s.requests, []);
});

test('tells when a known post can be found by its handle too', async () => {
  const byDid = (name, rkey) => ({ ...view(name, rkey), author: { did: didOf(name) } });
  const s = setup();
  s.facts.learn([byDid('ann', 'a1'), byDid('bob', 'b1')]);
  s.learned.length = 0;
  s.facts.want(ref('ann', 'a1'));
  await s.timers.advance(SEC);
  assert.deepEqual(s.names(), ['profiles']);
  assert.deepEqual(s.learned, [[uriOf('ann', 'a1')]]);
  s.facts.learn([view('bob', 'b1')]);
  assert.deepEqual(s.learned[1], [uriOf('bob', 'b1')]);
  s.facts.learn([view('bob', 'b1')]);
  assert.equal(s.learned.length, 2);
});

test('views without the post, and the shared handle of accounts without one, teach nothing', () => {
  const s = setup();
  s.facts.learn([
    null,
    { uri: uriOf('ann', 'gone'), notFound: true },
    { ...view('ann', 'a1'), author: { did: didOf('ann'), handle: 'handle.invalid' } },
  ]);
  assert.deepEqual(s.learned, [[uriOf('ann', 'a1')]]);
  assert.equal(s.facts.uriOf({ actor: 'handle.invalid', rkey: 'x' }), null);
});

test('a failed lookup is tried again when asked for after a minute', async (t) => {
  t.mock.method(console, 'warn', () => {});
  for (const failing of ['profiles', 'posts']) {
    const s = setup({ posts: [view('ann', 'a1')] });
    s.onRequest = async (name) => {
      if (name === failing) throw new Error('HTTP 500');
    };
    s.facts.want(ref('ann', 'a1'));
    await s.timers.advance(SEC);
    const failed = () => s.names().filter((name) => name === failing).length;
    assert.equal(failed(), 1);
    s.facts.want(ref('ann', 'a1'));
    await s.timers.advance(2 * MIN);
    assert.equal(failed(), 1, 'not by itself, nor when asked within the minute');
    s.onRequest = async () => {};
    s.facts.want(ref('ann', 'a1'));
    await s.timers.advance(SEC);
    assert.ok(s.facts.get(uriOf('ann', 'a1')));
  }
});

test('a request that never ends counts as failed after 30 seconds', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const s = setup({ posts: [view('ann', 'a1'), view('bob', 'b1')] });
  s.onRequest = () => new Promise(() => {});
  s.facts.want({ actor: didOf('ann'), rkey: 'a1' });
  await s.timers.advance(31 * SEC);
  s.onRequest = async () => {};
  s.facts.want({ actor: didOf('bob'), rkey: 'b1' });
  await s.timers.advance(SEC);
  assert.ok(s.facts.get(uriOf('bob', 'b1')));
});

test('a deleted post and an unknown handle are not asked for again', async () => {
  const s = setup();
  s.unknownHandles.add('nobody.test');
  const ask = () => {
    s.facts.want(ref('ann', 'deleted'));
    s.facts.want(ref('nobody', 'n1'));
  };
  ask();
  await s.timers.advance(SEC);
  assert.deepEqual(s.names(), ['profiles', 'posts']);
  await s.timers.advance(60 * MIN);
  ask();
  await s.timers.advance(60 * MIN);
  assert.equal(s.requests.length, 2);
});

test('what is no post address is never sent, since it would fail the whole request', async () => {
  const s = setup();
  s.facts.want({ actor: 'not a handle', rkey: 'x' });
  s.facts.want({ actor: 'did:', rkey: 'x' });
  s.facts.want({ actor: 'ann.test', rkey: 'a/b' });
  s.facts.want({ actor: undefined, rkey: undefined });
  await s.timers.advance(SEC);
  assert.deepEqual(s.requests, []);
});

test('keeps the 5,000 posts learned last, and can look a dropped one up again', async () => {
  const s = setup({ posts: [view('ann', 'first')] });
  s.facts.want(ref('ann', 'first'));
  await s.timers.advance(SEC);
  s.facts.learn(range(5000).map((i) => view('bob', `b${i}`)));
  assert.equal(s.facts.get(uriOf('ann', 'first')), undefined);
  assert.ok(s.facts.get(uriOf('bob', 'b0')));
  const before = s.requests.length;
  s.facts.want(ref('ann', 'first'));
  await s.timers.advance(SEC);
  assert.equal(s.requests.length, before + 1);
  assert.ok(s.facts.get(uriOf('ann', 'first')));
});

test('more posts on the page than are kept do not make lookups go on forever', async () => {
  const s = setup({ posts: range(5010).map((i) => view('ann', `a${i}`)) });
  // Like the page: every post is asked about again at each change
  const askAll = () =>
    range(5010).forEach((i) => {
      s.facts.use(uriOf('ann', `a${i}`));
      s.facts.want({ actor: didOf('ann'), rkey: `a${i}` });
    });
  const settle = async () => {
    for (let count = -1; count !== s.requests.length; ) {
      count = s.requests.length;
      await s.timers.advance(SEC);
    }
  };
  askAll();
  await settle();
  assert.equal(s.requests.length, Math.ceil(5010 / 25));
  for (let i = 0; i < 5; i++) {
    askAll();
    await settle();
  }
  const before = s.requests.length;
  for (let i = 0; i < 5; i++) {
    askAll();
    await settle();
  }
  assert.equal(s.requests.length, before);
});

test('the posts used longest ago are dropped first', () => {
  const s = setup();
  s.facts.learn(range(5000).map((i) => view('bob', `b${i}`)));
  assert.ok(s.facts.use(uriOf('bob', 'b0')));
  assert.equal(s.facts.use(uriOf('bob', 'nope')), undefined);
  s.facts.learn([view('ann', 'a1')]);
  assert.ok(s.facts.get(uriOf('bob', 'b0')));
  assert.equal(s.facts.get(uriOf('bob', 'b1')), undefined);
});

test('waits while the page is hidden and carries on after', async () => {
  const s = setup({ posts: range(30).map((i) => view('ann', `a${i}`)) });
  s.visibility.set(true);
  s.facts.want(ref('ann', 'a0'));
  await s.timers.advance(10 * MIN);
  assert.deepEqual(s.requests, []);
  assert.equal(s.timers.pending(), 0);
  s.visibility.set(false);
  await s.timers.advance(SEC);
  assert.ok(s.facts.get(uriOf('ann', 'a0')));

  // Hidden between two requests
  s.onRequest = async () => s.visibility.set(true);
  range(30).forEach((i) => s.facts.want(ref('ann', `a${i}`)));
  await s.timers.advance(MIN);
  assert.equal(s.learned.flat().length, 26);
  s.onRequest = async () => {};
  s.visibility.set(false);
  await s.timers.advance(SEC);
  assert.equal(s.learned.flat().length, 30);
});

test('waits out a rate limit, and asks again for what it stopped', async () => {
  const s = setup({ posts: [view('ann', 'a1')] });
  s.onRequest = async () => {
    s.limitedUntil = s.timers.now() + MIN;
    throw Object.assign(new Error('Too many'), { status: 429 });
  };
  s.facts.want(ref('ann', 'a1'));
  await s.timers.advance(30 * SEC);
  s.facts.want(ref('ann', 'a1'));
  await s.timers.advance(20 * SEC);
  assert.equal(s.requests.length, 1);
  s.onRequest = async () => {};
  await s.timers.advance(20 * SEC);
  assert.deepEqual(s.names(), ['profiles', 'profiles', 'posts']);
});

test('logs in first, and tries a failed login again only after 10 minutes', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const s = setup({ posts: [view('ann', 'a1')], loggedIn: false });
  const login = s.onLogin;
  s.onLogin = async () => {
    throw new Error('Wrong password');
  };
  s.facts.want(ref('ann', 'a1'));
  await s.timers.advance(5 * MIN);
  s.facts.want(ref('ann', 'a1'));
  await s.timers.advance(4 * MIN);
  assert.equal(s.logins, 1);
  assert.deepEqual(s.requests, []);
  s.onLogin = login;
  await s.timers.advance(2 * MIN);
  assert.equal(s.logins, 2);
  assert.ok(s.facts.get(uriOf('ann', 'a1')));
});

test('a login made elsewhere meanwhile is used at the next ask', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const s = setup({ posts: [view('ann', 'a1'), view('bob', 'b1')], loggedIn: false });
  s.onLogin = async () => {
    throw new Error('Offline');
  };
  s.facts.want(ref('ann', 'a1'));
  await s.timers.advance(MIN);
  s.api.agent.session = { did: didOf('me') };
  s.facts.want(ref('bob', 'b1'));
  await s.timers.advance(SEC);
  assert.equal(s.learned.flat().length, 2);
  assert.equal(s.logins, 1);
});

test('without an api nothing is asked for, but posts can be learned', () => {
  const timers = makeTimers();
  const facts = new PostFacts({ api: undefined, timers, visibility: makeVisibility() });
  facts.want(ref('ann', 'a1'));
  assert.equal(timers.pending(), 0);
  facts.learn([view('ann', 'a1')]);
  assert.ok(facts.get(uriOf('ann', 'a1')));
});

test('cancel drops what waits and the answers on their way; later asks work', async () => {
  const s = setup({ posts: [view('ann', 'a1')] });
  let answer;
  s.onRequest = () => new Promise((resolve) => (answer = resolve));
  s.facts.want({ actor: didOf('ann'), rkey: 'a1' });
  await s.timers.advance(SEC);
  s.facts.want(ref('bob', 'b1'));
  s.facts.cancel();
  answer();
  await s.timers.advance(MIN);
  assert.equal(s.requests.length, 1);
  assert.deepEqual(s.learned, []);
  s.onRequest = async () => {};
  s.facts.want({ actor: didOf('ann'), rkey: 'a1' });
  await s.timers.advance(SEC);
  assert.equal(s.learned.length, 1);
});

test('asks whether lookups are still wanted before each request', async () => {
  let wanted = true;
  const s = setup({ posts: [view('ann', 'a1')], isWanted: () => wanted });
  s.onRequest = async () => (wanted = false);
  s.facts.want(ref('ann', 'a1'));
  await s.timers.advance(MIN);
  assert.deepEqual(s.names(), ['profiles']);
  wanted = true;
  await s.timers.advance(MIN);
  assert.equal(s.requests.length, 1);
});

test('the public API is asked without a login, and its pause after a 429 is waited out', async () => {
  const s = setup({ posts: [view('ann', 'a1')] });
  const urls = [];
  let status = 429;
  const fetch = async (href, options) => {
    const url = new URL(href);
    urls.push([url.pathname.split('.').at(-1), url.searchParams.getAll('uris').length]);
    assert.equal(options.credentials, 'omit');
    const body = url.pathname.endsWith('getProfiles')
      ? { profiles: await s.api.getProfiles(url.searchParams.getAll('actors')) }
      : { posts: await s.api.getPosts(url.searchParams.getAll('uris')) };
    return { ok: status === 200, status, json: async () => body };
  };
  const { timers, visibility } = s;
  const facts = new PostFacts({ api: createPublicApi({ fetch, timers }), timers, visibility });
  facts.want(ref('ann', 'a1'));
  await timers.advance(SEC);
  assert.deepEqual(urls, [['getProfiles', 0]]);
  status = 200;
  await timers.advance(50 * SEC);
  assert.equal(urls.length, 1);
  await timers.advance(15 * SEC);
  assert.deepEqual(urls.slice(1), [
    ['getProfiles', 0],
    ['getPosts', 1],
  ]);
  assert.equal(facts.get(uriOf('ann', 'a1')).uri, uriOf('ann', 'a1'));
  assert.equal(s.logins, 0);
});
