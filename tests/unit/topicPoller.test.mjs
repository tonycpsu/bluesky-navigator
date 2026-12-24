import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROUND_GM_KEY,
  ROUND_INTERVAL_MS,
  TopicPoller,
  createRoundClaim,
} from '../../src/topics/TopicPoller.js';
import {
  applyTopicFeed,
  createTopicWatch,
  removeTopicWatch,
} from '../../src/topics/topicRecords.js';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const T0 = Date.parse('2026-12-20T12:00:00.000Z');

const flush = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};

function makeTimers() {
  let t = T0;
  let clockShift = 0;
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
    now: () => t + clockShift,
    shiftClock: (ms) => (clockShift += ms),
    pending: () => queue.length,
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        await flush();
        queue.sort((a, b) => a.at - b.at);
        if (!queue.length || queue[0].at > end) break;
        const q = queue.shift();
        t = Math.max(t, q.at);
        q.fn();
      }
      t = end;
      await flush();
    },
  };
}

function makeVisibility(hidden = false) {
  const v = {
    cbs: new Set(),
    isHidden: () => hidden,
    onChange(cb) {
      v.cbs.add(cb);
      return () => v.cbs.delete(cb);
    },
    set(value) {
      hidden = value;
      [...v.cbs].forEach((cb) => cb());
    },
  };
  return v;
}

function makeStore() {
  const data = {};
  return {
    data,
    getValue: (key, fallback) => (key in data ? data[key] : fallback),
    setValue: (key, value) => (data[key] = value),
  };
}

const error = (status, extra) => Object.assign(new Error(`HTTP ${status}`), { status, ...extra });
const topic = (topicId) => createTopicWatch({ topicId, name: topicId }, new Date(T0).toISOString());
const trend = (topicId) => ({ topicId, name: topicId });

/**
 * One tab: a poller over a fake source whose requests are logged as [seconds, name].
 * `answers[name]` is a function called for that request; it may throw.
 */
function makeTab({
  topics = [topic('a'), topic('b')],
  answers = {},
  timers = makeTimers(),
  store = makeStore(),
  tabId = 'tab1',
  hidden = false,
  mode = 'login',
  ready = async () => true,
  due = [],
} = {}) {
  const tab = { timers, store, topics, requests: [], events: [], limited: false };
  const request = async (name, fallback) => {
    tab.requests.push([(timers.now() - T0) / SEC, name]);
    return answers[name] ? answers[name]() : fallback;
  };
  tab.visibility = makeVisibility(hidden);
  tab.source = {
    mode,
    ready,
    isRateLimited: () => tab.limited,
    getTrends: () => request('trends', []),
    getPosts: (id) => request(id, { status: 'ok', posts: [] }),
  };
  tab.poller = new TopicPoller({
    source: tab.source,
    getTopics: () => tab.topics,
    getDueIds: () => new Set(due),
    onTrends: (trends) => tab.events.push(['trends', trends.length]),
    onFeed: (id, result) => tab.events.push(['feed', id, result]),
    onWatchedDone: () => tab.events.push(['watchedDone']),
    onStatus: (status) => tab.events.push(['status', status]),
    claim: createRoundClaim({ ...store, timers, tabId }),
    timers,
    visibility: tab.visibility,
  });
  tab.names = () => tab.requests.map(([, name]) => name);
  tab.eventNames = () => tab.events.map(([name]) => name);
  tab.statuses = () => tab.events.filter(([name]) => name === 'status').map(([, s]) => s);
  tab.round = async () => {
    const result = tab.poller.runRound();
    await timers.advance(5 * MIN);
    return result;
  };
  return tab;
}

let originalWarn;
test.beforeEach(() => {
  originalWarn = console.warn;
  console.warn = () => {};
});
test.afterEach(() => {
  console.warn = originalWarn;
});

test('a round reads the trends, then each topic, 2 seconds apart', async () => {
  const tab = makeTab({ answers: { trends: () => [trend('a')] } });
  assert.deepEqual(await tab.round(), { checked: 2 });
  assert.deepEqual(tab.requests, [
    [0.1, 'trends'],
    [2.1, 'a'],
    [4.1, 'b'],
  ]);
  assert.deepEqual(tab.events, [
    ['status', 'ok'],
    ['trends', 1],
    ['feed', 'a', { status: 'ok', posts: [] }],
    ['feed', 'b', { status: 'ok', posts: [] }],
    ['watchedDone'],
  ]);
});

test('public mode is reported as the status', async () => {
  const tab = makeTab({ mode: 'public' });
  await tab.round();
  assert.deepEqual(tab.statuses(), ['public']);
});

test('a failed login skips the round without using up the shared turn', async () => {
  const tab = makeTab({ ready: async () => false });
  assert.deepEqual(await tab.round(), { checked: 0, skipped: 'login' });
  assert.deepEqual(tab.requests, []);
  assert.deepEqual(tab.events, [['status', 'loginFailed']]);
  assert.deepEqual(tab.store.data, {});
});

test('a failed login is tried again a full interval later', async () => {
  let tries = 0;
  const tab = makeTab({
    ready: async () => {
      tries++;
      return tries > 1;
    },
  });
  tab.poller.start();
  await tab.timers.advance(ROUND_INTERVAL_MS - 1);
  assert.equal(tries, 1);
  await tab.timers.advance(MIN);
  assert.equal(tries, 2);
  assert.deepEqual(tab.statuses(), ['loginFailed', 'ok']);
});

test('a failing topic, or a throwing callback, does not stop the next one', async () => {
  const tab = makeTab({
    answers: {
      a: () => {
        throw error(500);
      },
    },
  });
  assert.deepEqual(await tab.round(), { checked: 1 });
  assert.deepEqual(tab.names(), ['trends', 'a', 'b']);

  const other = makeTab();
  other.poller.onFeed = () => {
    throw new Error('callback');
  };
  assert.deepEqual(await other.round(), { checked: 2 });
});

test('hiddenAuthors and partial are passed on', async () => {
  const result = { status: 'ok', posts: [], hiddenAuthors: ['did:plc:muted'], partial: true };
  const tab = makeTab({ topics: [topic('a')], answers: { a: () => result } });
  await tab.round();
  assert.deepEqual(
    tab.events.find(([name]) => name === 'feed'),
    ['feed', 'a', result]
  );
});

test('topics checked longest ago, or never, are read first', async () => {
  const checked = (id, ago) => ({
    ...topic(id),
    lastCheckedAt: new Date(T0 - ago).toISOString(),
  });
  const tab = makeTab({ topics: [checked('a', MIN), checked('b', HOUR), topic('c')] });
  await tab.round();
  assert.deepEqual(tab.names(), ['trends', 'c', 'b', 'a']);
});

/**
 * Watch 20 topics, t0 to t19, and make `visits` visits of `visitMs`, each to a due round.
 * Topics in `answers` answer as given; the others are read and stored as checked.
 */
async function visitRepeatedly({
  visits,
  visitMs,
  answers = () => ({}),
  due,
  apartMs = ROUND_INTERVAL_MS,
}) {
  const ids = Array.from({ length: 20 }, (_, i) => `t${i}`);
  const timers = makeTimers();
  const tab = makeTab({
    topics: ids.map(topic),
    hidden: true,
    timers,
    answers: answers(timers),
    due,
  });
  tab.read = [];
  tab.poller.onFeed = (id, { posts }) => {
    tab.read.push(id);
    tab.topics = tab.topics.map((t) =>
      t.topicId === id ? applyTopicFeed(t, posts, timers.now()) : t
    );
  };
  tab.poller.start();
  for (let visit = 0; visit < visits; visit++) {
    tab.visibility.set(false);
    await timers.advance(visitMs);
    tab.visibility.set(true);
    await timers.advance(apartMs);
  }
  return { tab, ids };
}

test('rounds that are always cut short still reach every topic', async () => {
  const { tab, ids } = await visitRepeatedly({ visits: 5, visitMs: 9 * SEC });
  assert.deepEqual(tab.read, ids);
});

test('a topic that always hangs does not keep the others from being read', async () => {
  const { tab, ids } = await visitRepeatedly({
    visits: 4,
    visitMs: 30 * SEC,
    answers: (timers) => ({
      t0: () =>
        new Promise((_, reject) => {
          timers.setTimeout(() => reject(new Error('Request timed out')), 30 * SEC);
        }),
    }),
  });
  assert.deepEqual(new Set(tab.read), new Set(ids.slice(1)));
});

test('topics that always fail do not keep the others from being read', async () => {
  const fail = () => {
    throw error(502);
  };
  const { tab, ids } = await visitRepeatedly({
    visits: 6,
    visitMs: 9 * SEC,
    answers: () => ({ t0: fail, t1: fail, t2: fail, t3: fail, t4: fail }),
  });
  assert.deepEqual(new Set(tab.read), new Set(ids.slice(5)));
});

test('topics that stay due do not keep the others from being read, failing or not', async () => {
  const due = ['t0', 't1', 't2', 't3', 't4'];
  const fail = () => {
    throw error(502);
  };
  const failing = Object.fromEntries(due.map((id) => [id, fail]));
  for (const answers of [() => ({}), () => failing]) {
    const { tab, ids } = await visitRepeatedly({ visits: 8, visitMs: 9 * SEC, answers, due });
    for (const id of ids.slice(5)) assert.ok(tab.read.includes(id), id);
  }
  // Nor with visits further apart, if they fail
  const { tab, ids } = await visitRepeatedly({
    visits: 8,
    visitMs: 9 * SEC,
    answers: () => failing,
    due,
    apartMs: HOUR,
  });
  for (const id of ids.slice(5)) assert.ok(tab.read.includes(id), id);
});

test('a failed checkNow counts as a try', async () => {
  const tab = makeTab({
    answers: {
      a: () => {
        throw error(502);
      },
    },
  });
  await tab.poller.checkNow('a');
  await tab.round();
  assert.deepEqual(tab.names(), ['a', 'trends', 'b', 'a']);
});

test('times left in the future by setting the clock back are ignored', async () => {
  const fail = () => {
    throw error(502);
  };
  const future = { ...topic('b'), lastCheckedAt: new Date(T0 + HOUR).toISOString() };
  const past = { ...topic('c'), lastCheckedAt: new Date(T0 - 5 * HOUR).toISOString() };
  const tab = makeTab({ topics: [past, topic('a'), future], answers: { a: fail } });
  await tab.poller.checkNow('a');
  tab.timers.shiftClock(-HOUR);
  await tab.round();
  assert.deepEqual(tab.names(), ['a', 'trends', 'a', 'b', 'c']);
});

test('tries are forgotten once a topic is no longer watched', async () => {
  const tab = makeTab();
  await tab.round();
  assert.deepEqual([...tab.poller.lastTriedAt.keys()], ['a', 'b']);
  tab.topics = [topic('b')];
  await tab.timers.advance(ROUND_INTERVAL_MS);
  await tab.round();
  assert.deepEqual([...tab.poller.lastTriedAt.keys()], ['b']);
});

test('a topic unwatched during the round is skipped', async () => {
  const removed = removeTopicWatch(topic('b'), new Date(T0).toISOString());
  for (const left of [[], [removed]]) {
    const tab = makeTab({
      topics: [topic('a'), topic('b'), topic('c')],
      answers: {
        a: () => {
          tab.topics = [topic('a'), ...left, topic('c')];
          return { status: 'ok', posts: [] };
        },
      },
    });
    assert.deepEqual(await tab.round(), { checked: 2 });
    assert.deepEqual(tab.names(), ['trends', 'a', 'c']);
  }
});

test('setting the clock back does not hold up the next request', async () => {
  const tab = makeTab();
  await tab.round();
  tab.timers.shiftClock(-HOUR);
  tab.poller.checkNow('b');
  await tab.timers.advance(2 * SEC);
  assert.deepEqual(tab.names(), ['trends', 'a', 'b', 'b']);
});

test('a gone feed is passed on', async () => {
  const gone = { status: 'gone', posts: [], hiddenAuthors: [], partial: false };
  const tab = makeTab({ topics: [topic('a')], answers: { a: () => gone } });
  await tab.round();
  assert.deepEqual(
    tab.events.find(([name]) => name === 'feed'),
    ['feed', 'a', gone]
  );
});

test('a 429 or a lost session ends the round', async () => {
  for (const failure of [error(429), error(401, { isNotLoggedIn: true })]) {
    const fail = () => {
      throw failure;
    };
    const onTopic = makeTab({ answers: { a: fail } });
    await onTopic.round();
    assert.deepEqual(onTopic.names(), ['trends', 'a']);
    assert.equal(onTopic.eventNames().at(-1), 'watchedDone');

    const onTrends = makeTab({ answers: { trends: fail } });
    await onTrends.round();
    assert.deepEqual(onTrends.names(), ['trends']);
  }
});

test('a rate limit hit inside a successful read ends the round', async () => {
  const tab = makeTab({
    answers: {
      a: () => {
        tab.limited = true;
        return { status: 'ok', posts: [] };
      },
    },
  });
  assert.deepEqual(await tab.round(), { checked: 1 });
  assert.deepEqual(tab.names(), ['trends', 'a']);
});

test('a rate-limited round makes no requests and is retried', async () => {
  const tab = makeTab();
  tab.limited = true;
  tab.poller.start();
  await tab.timers.advance(30 * SEC);
  assert.deepEqual(tab.requests, []);
  tab.limited = false;
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.names(), ['trends', 'a', 'b']);
});

test('a failed getTrends still checks topics, using the last known trends', async () => {
  // Ended 8 days ago: only checked while it is trending
  const old = {
    ...applyTopicFeed(topic('old'), [], T0),
    endedAt: new Date(T0 - 8 * 24 * HOUR).toISOString(),
  };
  let broken = true;
  const trends = () => {
    if (broken) throw error(500);
    return [trend('old')];
  };
  const tab = makeTab({ topics: [topic('a'), old], answers: { trends } });
  await tab.round();
  assert.deepEqual(tab.names(), ['trends', 'a']);
  assert.ok(!tab.eventNames().includes('trends'));

  for (const state of [false, true]) {
    broken = state;
    tab.requests.length = 0;
    await tab.timers.advance(ROUND_INTERVAL_MS);
    await tab.round();
    assert.deepEqual(tab.names(), ['trends', 'old', 'a']);
  }
});

test('rounds repeat every 10 minutes until stopped', async () => {
  const tab = makeTab({ topics: [] });
  tab.poller.start();
  await tab.timers.advance(25 * MIN);
  assert.equal(tab.requests.length, 3);
  tab.poller.stop();
  assert.equal(tab.timers.pending(), 0);
  assert.equal(tab.visibility.cbs.size, 0);
  await tab.timers.advance(HOUR);
  assert.equal(tab.requests.length, 3);
});

test('stopping mid-round makes no more requests, even if started again at once', async () => {
  const tab = makeTab();
  tab.poller.start();
  await tab.timers.advance(3 * SEC);
  assert.deepEqual(tab.names(), ['trends', 'a']);
  tab.poller.stop();
  tab.poller.start();
  await tab.timers.advance(5 * MIN);
  assert.deepEqual(tab.names(), ['trends', 'a']);
  await tab.timers.advance(6 * MIN);
  assert.deepEqual(tab.names(), ['trends', 'a', 'trends', 'b', 'a']);
});

test('a hidden page makes no requests until it becomes visible', async () => {
  const tab = makeTab({ hidden: true });
  tab.poller.start();
  await tab.timers.advance(HOUR);
  assert.deepEqual(tab.requests, []);
  tab.visibility.set(false);
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.names(), ['trends', 'a', 'b']);
});

test('a page hidden mid-round stops there', async () => {
  const tab = makeTab();
  tab.poller.start();
  await tab.timers.advance(3 * SEC);
  tab.visibility.set(true);
  await tab.timers.advance(HOUR);
  assert.deepEqual(tab.names(), ['trends', 'a']);
});

test('becoming visible waits until the shared last round is 10 minutes old', async () => {
  const tab = makeTab({ hidden: true, topics: [] });
  // Another tab ran a round 4 minutes in
  tab.poller.start();
  await tab.timers.advance(4 * MIN);
  tab.store.setValue(ROUND_GM_KEY, JSON.stringify({ startedAt: T0 + 4 * MIN, tabId: 'tab2' }));
  await tab.timers.advance(MIN);
  tab.visibility.set(false);
  await tab.timers.advance(9 * MIN - 1);
  assert.deepEqual(tab.requests, []);
  await tab.timers.advance(SEC);
  assert.deepEqual(tab.names(), ['trends']);
});

test('two tabs share one round every 10 minutes', async () => {
  const timers = makeTimers();
  const store = makeStore();
  const tabs = ['tab1', 'tab2'].map((tabId) => makeTab({ timers, store, tabId, topics: [] }));
  tabs.forEach((tab) => tab.poller.start());
  await timers.advance(5 * MIN);
  const total = () => tabs[0].requests.length + tabs[1].requests.length;
  assert.equal(total(), 1);
  await timers.advance(6 * MIN);
  assert.equal(total(), 2);
});

test('two claims at the same time: exactly one wins', async () => {
  const timers = makeTimers();
  const store = makeStore();
  const claims = ['x', 'y'].map((tabId) => createRoundClaim({ ...store, timers, tabId }));
  const results = Promise.all(claims.map((c) => c.claim()));
  await timers.advance(SEC);
  assert.equal((await results).filter(Boolean).length, 1);

  // The later of two overlapping claims finds the first one's
  const late = claims[0].claim();
  await timers.advance(SEC);
  assert.equal(await late, false);
});

test('two tabs that both read before either writes: exactly one wins', async () => {
  const timers = makeTimers();
  const store = makeStore();
  const stale = { getValue: (key, fallback) => fallback, setValue: store.setValue };
  let first = true;
  const racing = {
    ...store,
    getValue: (...args) => {
      const read = first ? stale.getValue : store.getValue;
      first = false;
      return read(...args);
    },
  };
  const a = createRoundClaim({ ...store, timers, tabId: 'a' }).claim();
  const b = createRoundClaim({ ...racing, timers, tabId: 'b' }).claim();
  await timers.advance(SEC);
  assert.deepEqual(await Promise.all([a, b]), [false, true]);
});

test('an abandoned, future or unreadable claim does not block for longer than 10 minutes', async () => {
  const timers = makeTimers();
  const store = makeStore();
  const { claim, lastStartedAt } = createRoundClaim({ ...store, timers, tabId: 'me' });
  const attempt = async (value) => {
    store.setValue(ROUND_GM_KEY, value);
    const result = claim();
    await timers.advance(SEC);
    return result;
  };
  const left = (ago) => JSON.stringify({ startedAt: timers.now() - ago, tabId: 'closed' });
  assert.equal(await attempt(left(ROUND_INTERVAL_MS - 1)), false);
  assert.equal(await attempt(left(ROUND_INTERVAL_MS)), true);
  assert.equal(await attempt(left(-HOUR)), true);
  for (const junk of ['{not json', 'null', '{"startedAt":"soon"}']) {
    store.setValue(ROUND_GM_KEY, junk);
    assert.equal(lastStartedAt(), null);
    assert.equal(await attempt(junk), true);
  }
});

test('author checks keep the gap to a round and fit between its requests', async () => {
  const tab = makeTab();
  const sent = [];
  tab.source.getHiddenAuthors = async (dids, inTurn) => {
    for (const did of dids) {
      await inTurn(async () => sent.push([(tab.timers.now() - T0) / SEC, did]));
    }
    return ['x'];
  };
  tab.poller.runRound();
  await tab.timers.advance(SEC);
  const checking = tab.poller.hiddenAuthors(['x', 'y']);
  await tab.timers.advance(MIN);
  assert.deepEqual(await checking, ['x']);
  assert.deepEqual(tab.names(), ['trends', 'a', 'b']);
  const times = [...tab.requests, ...sent].map(([at]) => at).sort((a, b) => a - b);
  times.slice(1).forEach((at, i) => assert.ok(at - times[i] >= 1.999, `${times}`));
  // The check goes first, then they take turns
  assert.deepEqual(
    [...tab.requests, ...sent].sort(([a], [b]) => a - b).map(([, name]) => name),
    ['trends', 'x', 'a', 'y', 'b']
  );
});

test('author checks fail when hidden, rate limited or stopped', async () => {
  for (const setUp of [
    (tab) => tab.visibility.set(true),
    (tab) => (tab.limited = true),
    (tab) => tab.poller.stop(),
  ]) {
    const tab = makeTab();
    let sent = 0;
    tab.source.getHiddenAuthors = async (dids, inTurn) => {
      await inTurn(async () => sent++);
      await inTurn(async () => sent++);
    };
    const failure = assert.rejects(tab.poller.hiddenAuthors(['x']));
    await tab.timers.advance(SEC);
    setUp(tab);
    await tab.timers.advance(MIN);
    await failure;
    assert.equal(sent, 1);
  }
});

test('author checks do not try a failed login again within 10 minutes', async () => {
  let tries = 0;
  const tab = makeTab({
    ready: async () => {
      tries++;
      return false;
    },
  });
  for (let i = 0; i < 5; i++) {
    await assert.rejects(tab.poller.hiddenAuthors(['x']));
    await tab.timers.advance(MIN);
  }
  assert.equal(tries, 1);
  await tab.timers.advance(ROUND_INTERVAL_MS);
  await assert.rejects(tab.poller.hiddenAuthors(['x']));
  assert.equal(tries, 2);
});

test('checkNow reads one topic without a claim', async () => {
  const tab = makeTab();
  tab.store.setValue(ROUND_GM_KEY, JSON.stringify({ startedAt: T0, tabId: 'tab2' }));
  await tab.poller.checkNow('b');
  assert.deepEqual(tab.requests, [[0, 'b']]);
  assert.deepEqual(tab.eventNames(), ['status', 'feed']);
});

test('checkNow waits for a running round, and for another checkNow', async () => {
  const tab = makeTab();
  tab.poller.runRound();
  await tab.timers.advance(SEC); // the round has listed its topics
  tab.topics = [...tab.topics, topic('c'), topic('d')];
  tab.poller.checkNow('c');
  tab.poller.checkNow('d');
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.requests, [
    [0.1, 'trends'],
    [2.1, 'a'],
    [4.1, 'b'],
    [6.1, 'c'],
    [8.1, 'd'],
  ]);
});

test('checkNow makes no request when hidden, rate limited, logged out, stopped or unwatched', async () => {
  const cases = [
    { setUp: () => {}, options: { hidden: true } },
    { setUp: (tab) => (tab.limited = true) },
    { setUp: () => {}, options: { ready: async () => false } },
    { setUp: (tab) => tab.poller.stop(), after: true },
    { setUp: (tab) => (tab.topics = []) },
    { setUp: (tab) => (tab.topics = [removeTopicWatch(topic('a'), new Date(T0).toISOString())]) },
  ];
  for (const { setUp, options, after } of cases) {
    const tab = makeTab(options);
    if (!after) setUp(tab);
    const check = tab.poller.checkNow('a');
    if (after) setUp(tab);
    await check;
    assert.deepEqual(tab.requests, []);
  }
});

// Tag reads: trending topics read after the watched ones

/** A tab whose rounds read `ids` for tags until `tab.tagIds` changes. */
function makeTagTab(ids, options = {}) {
  const tab = makeTab(options);
  tab.tagIds = ids;
  tab.poller.getTagReads = () => tab.tagIds;
  tab.poller.onTagFeed = (id, result) => tab.events.push(['tagFeed', id, result]);
  return tab;
}
const failWith = (failure) => () => {
  throw failure;
};

test('without tag reads, a round makes the same requests and ends as soon', async () => {
  const plain = makeTab();
  const tab = makeTagTab([]);
  assert.deepEqual(await tab.round(), await plain.round());
  assert.deepEqual(tab.requests, plain.requests);
  assert.deepEqual(tab.eventNames(), ['status', 'trends', 'feed', 'feed', 'watchedDone']);
});

test('tag reads come after the watched topics, 2 seconds apart, in the order given', async () => {
  const tab = makeTagTab(['y', 'x']);
  assert.deepEqual(await tab.round(), { checked: 2 });
  assert.deepEqual(tab.requests, [
    [0.1, 'trends'],
    [2.1, 'a'],
    [4.1, 'b'],
    [6.1, 'y'],
    [8.1, 'x'],
  ]);
  assert.deepEqual(tab.events.slice(4), [
    ['watchedDone'],
    ['tagFeed', 'y', { status: 'ok', posts: [] }],
    ['tagFeed', 'x', { status: 'ok', posts: [] }],
  ]);
});

test('only the watched part counts as reading watched topics', async () => {
  const tab = makeTagTab(['x', 'y']);
  const running = () => [tab.poller.round !== null, tab.poller.watchedPartRunning];
  tab.poller.runRound();
  await tab.timers.advance(3 * SEC);
  assert.deepEqual(running(), [true, true]);
  await tab.timers.advance(3 * SEC);
  assert.deepEqual(running(), [true, false]);
  await tab.timers.advance(MIN);
  assert.deepEqual(running(), [false, false]);
});

test('no topic is read twice in a round, whichever way it is read first', async () => {
  const tab = makeTagTab(['a', 'x', 'b', 'x'], { answers: { b: failWith(error(500)) } });
  await tab.round();
  assert.deepEqual(tab.names(), ['trends', 'a', 'b', 'x']);

  // The next round starts afresh
  await tab.timers.advance(ROUND_INTERVAL_MS);
  tab.requests.length = 0;
  await tab.round();
  assert.deepEqual(tab.names().sort(), ['a', 'b', 'trends', 'x']);
});

test('a tag read of a topic watched since the round began is its check', async () => {
  const tab = makeTagTab(['x', 'c'], {
    topics: [topic('a')],
    answers: {
      x: () => {
        tab.topics = [topic('a'), topic('c')];
        return { status: 'ok', posts: [] };
      },
    },
  });
  await tab.round();
  assert.deepEqual(
    tab.events.filter(([name]) => /feed/i.test(name)).map(([name, id]) => [name, id]),
    [
      ['feed', 'a'],
      ['tagFeed', 'x'],
      ['feed', 'c'],
    ]
  );
  assert.deepEqual([...tab.poller.lastTriedAt.keys()], ['a', 'c']);
});

test('checkNow goes ahead of the tag reads that are left, several in a row too', async () => {
  // During the gap before a tag read, and during a read
  for (const askedAt of [5 * SEC, 6 * SEC + 500]) {
    const tab = makeTagTab(['x', 'y', 'c'], {
      answers: {
        x: () =>
          new Promise((resolve) => {
            tab.timers.setTimeout(() => resolve({ status: 'ok', posts: [] }), SEC);
          }),
      },
    });
    tab.poller.runRound();
    await tab.timers.advance(askedAt);
    tab.topics = [...tab.topics, topic('c'), topic('d')];
    tab.poller.checkNow('c');
    await tab.timers.advance(SEC);
    tab.poller.checkNow('d');
    await tab.timers.advance(MIN);
    const expected = askedAt < 6 * SEC ? ['c', 'd', 'x', 'y'] : ['x', 'c', 'd', 'y'];
    assert.deepEqual(tab.names(), ['trends', 'a', 'b', ...expected]);
    const times = tab.requests.map(([at]) => at);
    times.slice(1).forEach((at, i) => assert.ok(at - times[i] >= 1.999, `${times}`));
  }
});

test('author checks go ahead of tag reads', async () => {
  const tab = makeTagTab(['x', 'y']);
  tab.source.getHiddenAuthors = async (dids, inTurn) => {
    for (const did of dids) {
      await inTurn(async () => {
        tab.requests.push([(tab.timers.now() - T0) / SEC, did]);
        await new Promise((resolve) => tab.timers.setTimeout(resolve, 3 * SEC));
      });
    }
    return [];
  };
  tab.poller.onWatchedDone = () => tab.poller.hiddenAuthors(['did1', 'did2', 'did3']);
  await tab.round();
  assert.deepEqual(tab.names(), ['trends', 'a', 'b', 'did1', 'did2', 'did3', 'x', 'y']);
});

test('a failing or gone tag read, or a throwing callback, does not stop the next', async () => {
  const gone = { status: 'gone', posts: [], hiddenAuthors: [], facts: [], partial: false };
  const tab = makeTagTab(['x', 'y', 'z'], {
    answers: { x: failWith(error(500)), y: () => gone },
  });
  await tab.round();
  assert.deepEqual(tab.names(), ['trends', 'a', 'b', 'x', 'y', 'z']);
  assert.deepEqual(
    tab.events.filter(([name]) => name === 'tagFeed').map(([, id, { status }]) => [id, status]),
    [
      ['y', 'gone'],
      ['z', 'ok'],
    ]
  );

  const other = makeTagTab(['x', 'y']);
  other.poller.onTagFeed = failWith(new Error('callback'));
  other.poller.onWatchedDone = failWith(new Error('callback'));
  await other.round();
  assert.deepEqual(other.names(), ['trends', 'a', 'b', 'x', 'y']);
  assert.equal(other.poller.round, null);
});

test('a rate-limited tag read ends the round; the next one reads watched topics as usual', async () => {
  const tab = makeTagTab(['x', 'y'], { answers: { x: failWith(error(429)) } });
  await tab.round();
  assert.deepEqual(tab.names(), ['trends', 'a', 'b', 'x']);
  assert.equal(tab.poller.round, null);
  await tab.timers.advance(ROUND_INTERVAL_MS);
  tab.requests.length = 0;
  assert.deepEqual(await tab.round(), { checked: 2 });
  assert.deepEqual(tab.names(), ['trends', 'a', 'b', 'x']);
});

test('a round cut short in its watched part makes no tag reads', async () => {
  for (const name of ['trends', 'a']) {
    for (const failure of [error(429), error(401, { isNotLoggedIn: true })]) {
      const tab = makeTagTab(['x'], { answers: { [name]: failWith(failure) } });
      await tab.round();
      assert.equal(tab.names().at(-1), name);
      assert.equal(tab.eventNames().at(-1), 'watchedDone');
      assert.equal(tab.poller.round, null);
    }
  }
});

test('hiding the page or stopping ends the tag reads', async () => {
  for (const end of [(tab) => tab.visibility.set(true), (tab) => tab.poller.stop()]) {
    const tab = makeTagTab(['x', 'y', 'z']);
    tab.poller.runRound();
    await tab.timers.advance(7 * SEC);
    end(tab);
    await tab.timers.advance(5 * MIN);
    assert.deepEqual(tab.names(), ['trends', 'a', 'b', 'x']);
    assert.equal(tab.poller.round, null);
  }
});

test('what to read for tags is asked again before each read', async () => {
  const tab = makeTagTab(['x', 'y'], {
    answers: {
      x: () => {
        tab.tagIds = ['z'];
        return { status: 'ok', posts: [] };
      },
    },
  });
  tab.poller.runRound();
  await tab.timers.advance(9 * SEC);
  assert.deepEqual(tab.names(), ['trends', 'a', 'b', 'x', 'z']);

  // Turned off during the gap
  const off = makeTagTab(['x', 'y']);
  off.poller.runRound();
  await off.timers.advance(7 * SEC);
  off.tagIds = [];
  await off.timers.advance(MIN);
  assert.deepEqual(off.names(), ['trends', 'a', 'b', 'x']);
  assert.equal(off.poller.round, null);
});

test('a throwing getTagReads ends the round normally', async () => {
  const tab = makeTagTab([]);
  tab.poller.getTagReads = failWith(new Error('storage'));
  assert.deepEqual(await tab.round(), { checked: 2 });
  assert.equal(tab.eventNames().at(-1), 'watchedDone');
  assert.equal(tab.poller.round, null);
});

test('slow tag reads give way once the next round is due', async () => {
  const ids = Array.from({ length: 25 }, (_, i) => `x${i}`);
  const tab = makeTagTab(ids, { topics: [topic('a')] });
  const slowly = () =>
    new Promise((resolve, reject) => {
      tab.timers.setTimeout(() => reject(new Error('Request timed out')), 30 * SEC);
    });
  const getPosts = tab.source.getPosts;
  tab.source.getPosts = (id) => {
    const answer = getPosts(id);
    return id === 'a' ? answer : slowly();
  };
  tab.poller.start();
  await tab.timers.advance(12 * MIN);
  const checks = tab.requests.filter(([, name]) => name === 'a').map(([at]) => at);
  assert.equal(checks.length, 2);
  assert.ok(checks[1] < 11.7 * 60, `${checks}`);
});

/** A tab started and left in the middle of its first tag read, of x, which `answer` ends. */
async function leaveDuringTagRead() {
  let answer;
  const pending = new Promise((resolve) => (answer = resolve));
  const tab = makeTagTab(['x', 'y'], { answers: { x: () => pending } });
  tab.poller.start();
  await tab.timers.advance(7 * SEC);
  assert.deepEqual(tab.names(), ['trends', 'a', 'b', 'x']);
  tab.requests.length = 0;
  tab.visibility.set(true);
  return { tab, answer: () => answer({ status: 'ok', posts: [] }) };
}

test('a due round starts at once when the page is back, whatever became of a tag read', async () => {
  for (const answers of [true, false]) {
    const { tab, answer } = await leaveDuringTagRead();
    await tab.timers.advance(15 * HOUR);
    const backAt = (tab.timers.now() - T0) / SEC;
    tab.visibility.set(false);
    await tab.timers.advance(100);
    if (answers) answer();
    // Before the new round gets to x, the late answer is not passed on
    await tab.timers.advance(5 * SEC);
    assert.ok(!tab.eventNames().includes('tagFeed'));
    await tab.timers.advance(15 * SEC);
    assert.deepEqual(tab.names().slice(0, 3), ['trends', 'a', 'b']);
    assert.ok(tab.requests[0][0] - backAt < 3, `${tab.requests[0][0] - backAt}`);
    assert.equal(tab.eventNames().filter((name) => name === 'watchedDone').length, 2);
  }
});

test('a short absence gives up only the pending tag read; the round goes on', async () => {
  const { tab, answer } = await leaveDuringTagRead();
  const asked = [];
  const getPosts = tab.source.getPosts;
  tab.source.getPosts = (id, sleep) => {
    asked.push(id);
    return getPosts(id, sleep);
  };
  await tab.timers.advance(5 * SEC);
  tab.visibility.set(false);
  await tab.timers.advance(5 * SEC);
  answer();
  await tab.timers.advance(MIN);
  assert.deepEqual(asked, ['y']);
  assert.deepEqual(
    tab.events.filter(([name]) => name === 'tagFeed').map(([, id]) => id),
    ['y']
  );
});

test('an abandoned tag read does not ask for its second page', async () => {
  const pages = [];
  let firstPage;
  const tab = makeTagTab(['x']);
  tab.source.getPosts = async (id, sleep) => {
    if (id === 'x') {
      await new Promise((resolve) => (firstPage = resolve));
      pages.push(await sleep());
    }
    return { status: 'ok', posts: [] };
  };
  tab.poller.runRound();
  await tab.timers.advance(7 * SEC);
  tab.poller.start();
  tab.visibility.set(true);
  tab.visibility.set(false);
  firstPage();
  await tab.timers.advance(MIN);
  assert.deepEqual(pages, [false]);
});

test('an author check that hangs does not keep a due round behind the tag reads', async () => {
  const tab = makeTagTab(['x', 'y']);
  tab.source.getHiddenAuthors = () => new Promise(() => {});
  tab.poller.start();
  await tab.timers.advance(5 * SEC);
  tab.poller.hiddenAuthors(['did1']);
  await tab.timers.advance(ROUND_INTERVAL_MS + 5 * SEC);
  assert.deepEqual(tab.names(), ['trends', 'a', 'b', 'trends', 'a', 'b']);
});

test('a round due while a tag read runs starts as soon as that read ends', async () => {
  const tab = makeTagTab(['x', 'y'], {
    answers: {
      x: () =>
        new Promise((resolve) => {
          tab.timers.setTimeout(() => resolve({ status: 'ok', posts: [] }), 10 * MIN);
        }),
    },
  });
  tab.poller.start();
  await tab.timers.advance(10 * MIN + 30 * SEC);
  // x was asked for after 6.1 s
  const [at, name] = tab.requests[4];
  assert.equal(name, 'trends');
  assert.ok(at >= 606 && at < 610, `${at}`);
});

test('tag reads end once another tab has begun a round', async () => {
  const timers = makeTimers();
  const store = makeStore();
  const one = makeTagTab(['x', 'y', 'z'], {
    timers,
    store,
    answers: {
      x: () =>
        new Promise((resolve) => {
          timers.setTimeout(() => resolve({ status: 'ok', posts: [] }), 11 * MIN);
        }),
    },
  });
  const two = makeTab({ timers, store, tabId: 'tab2' });
  one.poller.start();
  await timers.advance(SEC);
  two.poller.start();
  await timers.advance(15 * MIN);
  assert.deepEqual(two.names(), ['trends', 'a', 'b']);
  assert.deepEqual(one.names(), ['trends', 'a', 'b', 'x']);
});

test('a round waiting behind a tag read does not outlive a stop, but a restart gets one', async () => {
  for (const restart of [false, true]) {
    let answer;
    const pending = new Promise((resolve) => (answer = resolve));
    const tab = makeTagTab(['x', 'y'], { answers: { x: () => pending } });
    tab.poller.start();
    await tab.timers.advance(ROUND_INTERVAL_MS + MIN);
    assert.deepEqual(tab.names(), ['trends', 'a', 'b', 'x']);
    const waiting = tab.poller.runRound();
    await tab.timers.advance(SEC);
    tab.poller.stop();
    if (restart) tab.poller.start();
    await tab.timers.advance(SEC);
    tab.requests.length = 0;
    answer({ status: 'ok', posts: [] });
    await tab.timers.advance(5 * MIN);
    assert.deepEqual(await waiting, { checked: 0, skipped: 'stopped' });
    assert.deepEqual(tab.names(), restart ? ['trends', 'a', 'b', 'x', 'y'] : []);
  }
});

// Reading for tags at once, when they are turned on

/** A started tab with tags off whose first round is over; `tab.requests` starts empty. */
async function afterRound(options = {}) {
  const tab = makeTagTab([], options);
  tab.poller.start();
  await tab.timers.advance(MIN);
  tab.requests.length = 0;
  tab.events.length = 0;
  return tab;
}

test('readTagsNow reads what is listed, watched topics too, without a claim or a round', async () => {
  const tab = await afterRound();
  const claim = tab.store.data[ROUND_GM_KEY];
  tab.tagIds = ['a', 'x', 'y'];
  tab.poller.readTagsNow();
  tab.poller.readTagsNow();
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.requests, [
    [60, 'a'],
    [62, 'x'],
    [64, 'y'],
  ]);
  assert.deepEqual(tab.eventNames(), ['status', 'feed', 'tagFeed', 'tagFeed']);
  assert.equal(tab.store.data[ROUND_GM_KEY], claim);

  // The next round comes when it would have
  tab.requests.length = 0;
  await tab.timers.advance(ROUND_INTERVAL_MS - 2 * MIN + SEC);
  assert.equal(tab.requests[0][1], 'trends');
});

test('readTagsNow does nothing with tags off, hidden, stopped, rate limited or a round due', async () => {
  for (const [ids, spoil] of [
    [[], () => {}],
    [['x'], (tab) => tab.visibility.set(true)],
    [['x'], (tab) => tab.poller.stop()],
    [['x'], (tab) => (tab.limited = true)],
    [['x'], (tab) => delete tab.store.data[ROUND_GM_KEY]],
  ]) {
    const tab = await afterRound();
    tab.tagIds = ids;
    spoil(tab);
    await tab.poller.readTagsNow();
    await tab.timers.advance(30 * SEC);
    assert.deepEqual(tab.requests, []);
    assert.deepEqual(tab.events, []);
  }
});

test('readTagsNow needs the login', async () => {
  let works = true;
  const tab = await afterRound({ ready: async () => works });
  tab.tagIds = ['x'];
  works = false;
  await tab.poller.readTagsNow();
  assert.deepEqual(tab.requests, []);
  assert.equal(tab.poller.round, null);
});

test('readTagsNow first reads the trends if none are known', async () => {
  for (const [failure, expected] of [
    [null, ['trends', 'x', 'y']],
    [error(429), ['trends']],
  ]) {
    const tab = await afterRound({
      answers: {
        trends: () => {
          if (tab.known === undefined) return [];
          if (failure) throw failure;
          tab.known = true;
          tab.tagIds = ['x', 'y'];
          return [trend('x'), trend('y')];
        },
      },
    });
    tab.known = false;
    tab.poller.needsTrends = () => !tab.known;
    tab.poller.readTagsNow();
    await tab.timers.advance(MIN);
    assert.deepEqual(tab.names(), expected);
  }
});

test('readTagsNow leaves the work to a running round, unless that one cannot run', async () => {
  const tab = makeTagTab([]);
  tab.poller.start();
  await tab.timers.advance(3 * SEC);
  tab.tagIds = ['x', 'y'];
  tab.poller.readTagsNow();
  await tab.timers.advance(MIN);
  assert.deepEqual(tab.names(), ['trends', 'a', 'b', 'x', 'y']);

  const other = makeTagTab(['x']);
  other.poller.start();
  await other.timers.advance(50);
  // Another tab takes the round while this one's claim settles
  const claimed = JSON.stringify({ startedAt: T0 + 50, tabId: 'tab2' });
  other.store.setValue(ROUND_GM_KEY, claimed);
  other.poller.readTagsNow();
  await other.timers.advance(MIN);
  assert.deepEqual(other.names(), ['x']);
});

test('checkNow and author checks go ahead of readTagsNow, and hiding ends it', async () => {
  const tab = await afterRound();
  tab.source.getHiddenAuthors = (dids, inTurn) =>
    inTurn(async () => tab.requests.push([(tab.timers.now() - T0) / SEC, 'did1']));
  tab.tagIds = ['x', 'y', 'z'];
  tab.poller.readTagsNow();
  await tab.timers.advance(SEC);
  tab.poller.checkNow('b');
  tab.poller.hiddenAuthors(['did1']);
  await tab.timers.advance(6 * SEC);
  assert.equal(tab.names()[0], 'x');
  assert.deepEqual(tab.names().slice(1, 3).sort(), ['b', 'did1']);
  assert.equal(tab.names()[3], 'y');
  tab.visibility.set(true);
  await tab.timers.advance(MIN);
  assert.equal(tab.requests.length, 4);
});

test('a round that becomes due waits only for the read that readTagsNow is making', async () => {
  for (const known of [true, false]) {
    let answer;
    const pending = () => new Promise((resolve) => (answer = resolve));
    const tab = await afterRound({ answers: { x: pending } });
    const { getTrends } = tab.source;
    if (known) tab.tagIds = ['x', 'y'];
    else {
      tab.poller.needsTrends = () => true;
      tab.source.getTrends = () => {
        tab.source.getTrends = getTrends;
        tab.requests.push([(tab.timers.now() - T0) / SEC, 'old trends']);
        return pending();
      };
    }
    tab.poller.readTagsNow();
    await tab.timers.advance(SEC);
    assert.equal(tab.requests.length, 1);
    tab.visibility.set(true);
    await tab.timers.advance(15 * HOUR);
    tab.requests.length = 0;
    tab.events.length = 0;
    const backAt = (tab.timers.now() - T0) / SEC;
    tab.visibility.set(false);
    // The late answer isn't passed on
    answer(known ? { status: 'ok', posts: [] } : [trend('old')]);
    await tab.timers.advance(8 * SEC);
    assert.deepEqual(tab.names().slice(0, 3), ['trends', 'a', 'b']);
    assert.ok(tab.requests[0][0] - backAt < 3);
    assert.deepEqual(tab.events.filter(([name]) => name === 'trends')[0], ['trends', 0]);
    assert.ok(!tab.eventNames().slice(0, 4).includes('tagFeed'));
  }
});
