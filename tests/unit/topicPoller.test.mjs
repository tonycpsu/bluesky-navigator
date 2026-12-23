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
    onRoundDone: () => tab.events.push(['done']),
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
    ['done'],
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
    assert.equal(onTopic.eventNames().at(-1), 'done');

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
