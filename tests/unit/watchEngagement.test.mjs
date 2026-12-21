// New reposts and quotes of watched posts: the pure logic (src/watch/engagement.js), the
// poller's listing requests, the service's toasts, merging and remote parsing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_ENGAGEMENT_PAGES,
  applyEngagement,
  applyListing,
  needsListing,
  stopPaging,
} from '../../src/watch/engagement.js';
import { WatchPoller } from '../../src/watch/WatchPoller.js';
import { WatchService } from '../../src/watch/WatchService.js';
import {
  createWatch,
  markWatchSeen,
  mergeWatch,
  removeWatch,
  sortForList,
  unseenCountFor,
  unseenTotal,
  changedIds,
} from '../../src/watch/watchRecords.js';
import { parseWatchRows, buildWatchUpsertStatements } from '../../src/watch/watchRemote.js';
import {
  activitySummary,
  buildWatchToast,
  navBadgeContent,
  planRoundToasts,
  watchButtonLabel,
} from '../../src/watch/watchCopy.js';

const NOW = '2026-06-01T12:00:00.000Z';
const LATER = '2026-06-01T12:05:00.000Z';
const POST_URI = 'at://did:plc:owner/app.bsky.feed.post/p1';

const profile = (name) => ({
  did: `did:plc:${name}`,
  handle: `${name}.test`,
  displayName: name.toUpperCase(),
  avatar: `https://cdn.example/${name}.jpg`,
});

const quotePost = (rkey, name, indexedAt, text = `quote ${rkey}`) => ({
  uri: `at://did:plc:${name}/app.bsky.feed.post/${rkey}`,
  author: profile(name),
  record: { text },
  indexedAt,
});

const minutes = (n) => new Date(Date.parse(NOW) + n * 60000).toISOString();

function baseRecord(overrides = {}) {
  return {
    ...createWatch(
      {
        postId: 'p1',
        url: '/profile/owner.test/post/p1',
        authorDid: 'did:plc:owner',
        authorHandle: 'owner.test',
        snippet: 'the post',
      },
      NOW
    ),
    baselined: true,
    ...overrides,
  };
}

// ----- pure logic -----

test('needsListing: no request for a zero count, a baseline otherwise, then only on growth', () => {
  assert.equal(needsListing(undefined, 0), false);
  assert.equal(needsListing(undefined, undefined), false);
  assert.equal(needsListing(undefined, 4), true);
  assert.equal(needsListing({ count: 4, known: [], unseen: [] }, 4), false);
  assert.equal(needsListing({ count: 4, known: [], unseen: [] }, 3), false);
  assert.equal(needsListing({ count: 4, known: [], unseen: [] }, 5), true);
  // A sub-record from a newer version without a count still works
  assert.equal(needsListing({ known: [], unseen: [] }, 1), true);
});

test('stopPaging: a baseline takes one page; then stop at a known item, the end, or enough found', () => {
  const page = [profile('a'), profile('b')];
  assert.equal(
    stopPaging({ kind: 'reposts', state: undefined, page, cursor: 'c', found: 2, count: 9 }),
    true
  );
  const state = { count: 2, known: ['did:plc:z'], unseen: [] };
  assert.equal(
    stopPaging({ kind: 'reposts', state, page, cursor: 'c', found: 2, count: 9 }),
    false
  );
  assert.equal(
    stopPaging({ kind: 'reposts', state, page, cursor: undefined, found: 2, count: 9 }),
    true
  );
  assert.equal(stopPaging({ kind: 'reposts', state, page, cursor: 'c', found: 7, count: 9 }), true);
  const withKnown = [profile('a'), profile('z')];
  assert.equal(
    stopPaging({ kind: 'reposts', state, page: withKnown, cursor: 'c', found: 1, count: 9 }),
    true
  );
});

test('reposts baseline: existing reposters become known, none is reported', () => {
  const { state, found, changed } = applyListing(
    'reposts',
    undefined,
    { count: 2, listed: [profile('b'), profile('a')] },
    { nowIso: NOW }
  );
  assert.equal(changed, true);
  assert.deepEqual(found, []);
  assert.deepEqual(state, { count: 2, known: ['did:plc:a', 'did:plc:b'], unseen: [] });
});

test('reposts baseline with a zero count needs no listing', () => {
  const { state, found } = applyListing(
    'reposts',
    undefined,
    { count: 0, listed: null },
    { nowIso: NOW }
  );
  assert.deepEqual(state, { count: 0, known: [], unseen: [] });
  assert.deepEqual(found, []);
});

test('a new reposter is reported once, with who and when it was found; own reposts are not', () => {
  const state = { count: 1, known: ['did:plc:a'], unseen: [] };
  const { state: next, found } = applyListing(
    'reposts',
    state,
    { count: 3, listed: [profile('me'), profile('c'), profile('a')] },
    { nowIso: LATER, selfDid: 'did:plc:me' }
  );
  assert.deepEqual(found, [
    {
      did: 'did:plc:c',
      handle: 'c.test',
      name: 'C',
      avatar: 'https://cdn.example/c.jpg',
      foundAt: LATER,
    },
  ]);
  assert.deepEqual(next.known, ['did:plc:a', 'did:plc:c', 'did:plc:me']);
  assert.equal(next.count, 3);
  assert.equal(next.unseen.length, 1);

  // The same listing again finds nothing new and changes nothing
  const again = applyListing(
    'reposts',
    next,
    { count: 3, listed: [profile('c')] },
    { nowIso: LATER }
  );
  assert.equal(again.changed, false);
  assert.deepEqual(again.found, []);
});

test('an unchanged count without a listing changes nothing; a lower count is stored', () => {
  const state = { count: 3, known: [], unseen: [] };
  assert.equal(
    applyListing('reposts', state, { count: 3, listed: null }, { nowIso: NOW }).changed,
    false
  );
  const lower = applyListing('reposts', state, { count: 2, listed: null }, { nowIso: NOW });
  assert.equal(lower.changed, true);
  assert.equal(lower.state.count, 2);
});

test('quotes: baseline, then a new quote is reported with its text; knownBefore covers unlisted older ones', () => {
  const old1 = quotePost('q1', 'a', minutes(-30));
  const old2 = quotePost('q2', 'b', minutes(-20));
  // Listing newest first, with more pages left: older quotes than q1 predate the watch
  const base = applyListing(
    'quotes',
    undefined,
    { count: 9, listed: [old2, old1], more: true },
    { nowIso: NOW }
  );
  assert.deepEqual(base.found, []);
  assert.deepEqual(base.state.known, [old1.uri, old2.uri]);
  assert.equal(base.state.knownBefore, old1.indexedAt);

  const fresh = quotePost('q3', 'c', minutes(2), 'so true');
  const ancient = quotePost('q0', 'd', minutes(-60));
  const next = applyListing(
    'quotes',
    base.state,
    { count: 10, listed: [fresh, old2, ancient] },
    { nowIso: LATER }
  );
  assert.deepEqual(
    next.found.map((q) => [q.uri, q.text, q.authorHandle]),
    [[fresh.uri, 'so true', 'c.test']]
  );
  assert.equal(next.state.unseen.length, 1);
});

test('applyEngagement leaves kinds missing from the result alone and moves lastActivityAt on news', () => {
  const record = baseRecord({ reposts: { count: 1, known: ['did:plc:a'], unseen: [] } });
  const untouched = applyEngagement(record, {}, { nowIso: LATER });
  assert.equal(untouched.changed, false);
  assert.equal(untouched.record, record);

  const result = applyEngagement(
    record,
    { reposts: { count: 2, listed: [profile('b'), profile('a')] } },
    { nowIso: LATER }
  );
  assert.equal(result.newReposts.length, 1);
  assert.equal(result.record.lastActivityAt, LATER);
  assert.equal(result.record.updatedAt, LATER);
  assert.equal(result.record.quotes, undefined);
});

// ----- records: counts, seen, merge, remote -----

test('unseen counts and list order include reposts and quotes; old records still count replies', () => {
  const old = baseRecord({ postId: 'old', unseen: [{ uri: 'r', indexedAt: minutes(-5) }] });
  const busy = baseRecord({
    postId: 'busy',
    reposts: {
      count: 1,
      known: ['did:plc:a'],
      unseen: [{ did: 'did:plc:a', foundAt: minutes(1) }],
    },
    quotes: {
      count: 1,
      known: ['q'],
      knownBefore: null,
      unseen: [{ uri: 'q', indexedAt: minutes(-1) }],
    },
  });
  const map = { old, busy };
  assert.equal(unseenCountFor(map, 'old'), 1);
  assert.equal(unseenCountFor(map, 'busy'), 2);
  assert.equal(unseenTotal(map), 3);
  assert.deepEqual(
    sortForList(map).map((r) => r.postId),
    ['busy', 'old']
  );
});

test('markWatchSeen clears unseen reposts and quotes but keeps what is known', () => {
  const record = baseRecord({
    reposts: { count: 1, known: ['did:plc:a'], unseen: [{ did: 'did:plc:a', foundAt: NOW }] },
    quotes: { count: 1, known: ['q'], knownBefore: null, unseen: [{ uri: 'q', indexedAt: NOW }] },
  });
  const seen = markWatchSeen(record, LATER);
  assert.deepEqual(seen.reposts, { count: 1, known: ['did:plc:a'], unseen: [] });
  assert.deepEqual(seen.quotes.unseen, []);
  assert.deepEqual(seen.quotes.known, ['q']);
  assert.equal(unseenCountFor({ p1: seen }, 'p1'), 0);
});

test('mergeWatch: a repost seen on one device stays seen; one found on another is kept', () => {
  const found = { did: 'did:plc:a', foundAt: NOW };
  const other = { did: 'did:plc:b', foundAt: LATER };
  const deviceA = baseRecord({
    updatedAt: LATER,
    reposts: { count: 2, known: ['did:plc:a'], unseen: [] }, // marked seen
  });
  const deviceB = baseRecord({
    updatedAt: NOW,
    reposts: { count: 3, known: ['did:plc:a', 'did:plc:b'], unseen: [found, other] },
  });
  const merged = mergeWatch(deviceA, deviceB);
  assert.deepEqual(merged.reposts.unseen, [other]);
  assert.deepEqual(merged.reposts.known.sort(), ['did:plc:a', 'did:plc:b']);
  assert.equal(merged.reposts.count, 2, 'the newer copy gives the count');
  assert.equal(merged.quotes, undefined);
});

test("mergeWatch with an older record (no reposts/quotes) keeps the other copy's", () => {
  const old = baseRecord({ updatedAt: LATER });
  const withQuotes = baseRecord({
    quotes: { count: 1, known: ['q'], knownBefore: minutes(-9), unseen: [] },
  });
  const merged = mergeWatch(old, withQuotes);
  assert.deepEqual(merged.quotes, { count: 1, known: ['q'], knownBefore: minutes(-9), unseen: [] });
  assert.equal('reposts' in merged, false);
  // Two old-shaped records merge to an old-shaped record
  const plain = mergeWatch(baseRecord(), baseRecord({ updatedAt: LATER }));
  assert.equal('reposts' in plain, false);
  assert.equal('quotes' in plain, false);
});

test('a tombstone drops reposts and quotes', () => {
  const record = baseRecord({ reposts: { count: 1, known: ['did:plc:a'], unseen: [] } });
  assert.equal(removeWatch(record, LATER).reposts, undefined);
});

test('changedIds compares known/unseen of reposts and quotes as sets', () => {
  const a = baseRecord({ reposts: { count: 2, known: ['x', 'y'], unseen: [] } });
  const b = baseRecord({ reposts: { count: 2, known: ['y', 'x'], unseen: [] } });
  assert.equal(changedIds({ p1: a }, { p1: b }).size, 0);
  const c = baseRecord({ reposts: { count: 3, known: ['y', 'x'], unseen: [] } });
  assert.deepEqual([...changedIds({ p1: a }, { p1: c })], ['p1']);
});

test('remote rows: reposts/quotes round-trip, old rows have none, bad shapes are dropped', () => {
  const record = baseRecord({
    reposts: { count: 1, known: ['did:plc:a'], unseen: [{ did: 'did:plc:a', foundAt: NOW }] },
    quotes: { count: 1, known: ['q'], knownBefore: null, unseen: [{ uri: 'q', indexedAt: NOW }] },
  });
  const { statements } = buildWatchUpsertStatements([record]);
  assert.equal(statements.length, 1);
  const json = JSON.parse(statements[0].replace(/^UPSERT \S+ CONTENT /, '').replace(/;$/, ''));
  const parsed = parseWatchRows([{ id: 'watch:p1', ...json }]).p1;
  assert.deepEqual(parsed, record);
  assert.equal(changedIds({ p1: record }, { p1: parsed }).size, 0);

  // A server that returns datetimes in its own format still compares equal
  const reformatted = parseWatchRows([
    {
      ...json,
      reposts: { ...json.reposts, unseen: [{ did: 'did:plc:a', foundAt: '2026-06-01T12:00:00Z' }] },
    },
  ]).p1;
  assert.equal(reformatted.reposts.unseen[0].foundAt, NOW);

  const old = parseWatchRows([{ ...baseRecord() }]).p1;
  assert.equal('reposts' in old, false);
  const bad = parseWatchRows([{ ...baseRecord(), reposts: 'nope', quotes: { count: 1 } }]).p1;
  assert.equal('reposts' in bad, false);
  assert.deepEqual(bad.quotes, { count: 1, known: [], unseen: [] });
});

// ----- copy -----

test('activitySummary labels each kind', () => {
  assert.equal(
    activitySummary({ replies: 3, reposts: 2, quotes: 1 }),
    '3 new replies, 2 reposts, 1 quote'
  );
  assert.equal(activitySummary({ reposts: 1 }), '1 new repost');
  assert.equal(activitySummary({ quotes: 2 }), '2 new quotes');
  assert.equal(activitySummary({ replies: 1 }), '1 new reply');
  assert.equal(activitySummary({}), '');
});

test('toasts: one repost, one quote, and a mix', () => {
  const record = baseRecord();
  const repost = { did: 'did:plc:a', handle: 'a.test', name: 'A', avatar: 'av', foundAt: NOW };
  const quote = {
    uri: 'at://did:plc:b/app.bsky.feed.post/q1',
    rkey: 'q1',
    authorDid: 'did:plc:b',
    authorHandle: 'b.test',
    authorName: 'B',
    text: 'quoting',
    indexedAt: NOW,
  };
  const nowMs = Date.parse(LATER);
  const r = buildWatchToast(record, [], nowMs, { newReposts: [repost] });
  assert.equal(r.author, 'A');
  assert.equal(r.action, "reposted a post you're watching");
  assert.equal(r.url, record.url);
  assert.equal(r.postId, 'p1');

  const q = buildWatchToast(record, [], nowMs, { newQuotes: [quote] });
  assert.equal(q.action, "quoted a post you're watching");
  assert.equal(q.url, '/profile/b.test/post/q1');
  assert.equal(q.preview, 'quoting');

  const mixed = buildWatchToast(record, [], nowMs, {
    newReposts: [repost, { ...repost, did: 'x' }],
    newQuotes: [quote],
  });
  assert.equal(mixed.author, '2 new reposts, 1 quote');
  assert.equal(mixed.url, record.url);

  const toasts = planRoundToasts(
    [{ record, newReplies: [], newReposts: [repost], newQuotes: [] }],
    nowMs
  );
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].kind, 'watch');
});

test('bell title and nav badge label name reposts and quotes; reply-only wording is unchanged', () => {
  assert.equal(
    watchButtonLabel({
      watched: true,
      unseen: 3,
      hasApi: true,
      breakdown: { replies: 1, reposts: 1, quotes: 1 },
    }).title,
    'Stop watching · 1 new reply, 1 repost, 1 quote'
  );
  assert.equal(
    watchButtonLabel({
      watched: true,
      unseen: 2,
      hasApi: true,
      breakdown: { replies: 2, reposts: 0, quotes: 0 },
    }).title,
    'Stop watching · 2 new replies'
  );
  assert.equal(
    navBadgeContent(2, { replies: 0, reposts: 2, quotes: 0 }).label,
    'Watched threads: 2 new reposts'
  );
  assert.equal(
    navBadgeContent(2, { replies: 2, reposts: 0, quotes: 0 }).label,
    '2 unseen watched replies'
  );
});

// ----- the poller's requests -----

const flush = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};

/** Timers whose sleeps resolve at once (the poller's gaps are tested in watchPoller.test.mjs). */
const instantTimers = {
  setTimeout: (fn) => {
    Promise.resolve().then(fn);
    return 0;
  },
  clearTimeout: () => {},
  now: () => 0,
};

function makeApi({ repostCount = 0, quoteCount = 0, reposters = [], quotes = [], pageSize } = {}) {
  const api = {
    calls: [],
    agent: { session: { did: 'did:plc:me' } },
    isRateLimited: () => false,
    login: async () => {},
    post: { repostCount, quoteCount },
    reposters,
    quotes,
    getThread: async (uri) => {
      api.calls.push('getThread');
      return { post: { uri, ...api.post }, replies: [] };
    },
    async getRepostedBy(uri, { cursor, limit }) {
      api.calls.push(`getRepostedBy:${cursor ?? ''}`);
      return page(api.reposters, cursor, pageSize ?? limit, 'repostedBy');
    },
    async getQuotes(uri, { cursor, limit }) {
      api.calls.push(`getQuotes:${cursor ?? ''}`);
      return page(api.quotes, cursor, pageSize ?? limit, 'posts');
    },
  };
  return api;
}

function page(items, cursor, size, key) {
  const start = cursor ? Number(cursor) : 0;
  const slice = items.slice(start, start + size);
  const next = start + size < items.length ? String(start + size) : undefined;
  return { [key]: slice, ...(next && { cursor: next }) };
}

function makePoller(api, record, options) {
  const results = [];
  const poller = new WatchPoller({
    api,
    getWatches: () => [record],
    resolveUri: async () => POST_URI,
    onResult: (id, result) => results.push(result),
    onRoundDone: () => {},
    getOptions: () => options,
    timers: instantTimers,
    visibility: { isHidden: () => false, onChange: () => () => {} },
  });
  return { poller, results };
}

test('settings off: only getPostThread is requested and the result has no reposts or quotes', async () => {
  const api = makeApi({ repostCount: 5, quoteCount: 5, reposters: [profile('a')] });
  const { poller, results } = makePoller(api, baseRecord(), { reposts: false, quotes: false });
  await poller.checkNow('p1');
  await flush();
  assert.deepEqual(api.calls, ['getThread']);
  assert.equal('reposts' in results[0], false);
  assert.equal('quotes' in results[0], false);
});

test('baseline lists one page; an unchanged count makes no extra request', async () => {
  const api = makeApi({ repostCount: 2, reposters: [profile('b'), profile('a')] });
  const record = baseRecord();
  const { poller, results } = makePoller(api, record, { reposts: true, quotes: true });
  await poller.checkNow('p1');
  assert.deepEqual(api.calls, ['getThread', 'getRepostedBy:']);
  assert.deepEqual(results[0].reposts, {
    count: 2,
    listed: [profile('b'), profile('a')],
    more: false,
  });
  // Quote count 0: baselined without a request
  assert.deepEqual(results[0].quotes, { count: 0, listed: null });

  record.reposts = { count: 2, known: ['did:plc:a', 'did:plc:b'], unseen: [] };
  record.quotes = { count: 0, known: [], knownBefore: null, unseen: [] };
  api.calls = [];
  await poller.checkNow('p1');
  assert.deepEqual(api.calls, ['getThread']);
  assert.deepEqual(results[1].reposts, { count: 2, listed: null });
});

test('a grown count lists until a known reposter shows up, and never past the page limit', async () => {
  const many = Array.from({ length: 10 }, (_, i) => profile(`n${i}`));
  const api = makeApi({ repostCount: 12, reposters: [...many, profile('a')], pageSize: 2 });
  const record = baseRecord({ reposts: { count: 1, known: ['did:plc:a'], unseen: [] } });
  const { poller, results } = makePoller(api, record, { reposts: true, quotes: false });
  await poller.checkNow('p1');
  assert.equal(api.calls.filter((c) => c.startsWith('getRepostedBy')).length, MAX_ENGAGEMENT_PAGES);
  assert.equal(results[0].reposts.listed.length, 2 * MAX_ENGAGEMENT_PAGES);

  // A known reposter on the first page stops paging there
  api.reposters = [profile('new'), profile('a'), ...many];
  api.calls = [];
  await poller.checkNow('p1');
  assert.deepEqual(api.calls, ['getThread', 'getRepostedBy:']);
});

test('a failed listing leaves that kind out so the next check tries again', async () => {
  const api = makeApi({ repostCount: 3, quoteCount: 1, quotes: [quotePost('q', 'b', NOW)] });
  api.getRepostedBy = async () => {
    throw Object.assign(new Error('boom'), { status: 500 });
  };
  const { poller, results } = makePoller(api, baseRecord(), { reposts: true, quotes: true });
  const warn = console.warn;
  console.warn = () => {};
  try {
    await poller.checkNow('p1');
  } finally {
    console.warn = warn;
  }
  assert.equal('reposts' in results[0], false);
  assert.equal(results[0].quotes.listed.length, 1);
  assert.equal(results[0].status, 'ok');
});

// ----- the service, end to end with a fake poller -----

function makeService({ follow }) {
  let stored = {};
  const store = {
    load: () => JSON.parse(JSON.stringify(stored)),
    save: (map) => {
      stored = JSON.parse(JSON.stringify(map));
      return JSON.parse(JSON.stringify(map));
    },
    syncRemote: async () => null,
  };
  const toasts = [];
  const service = new WatchService();
  let clock = Date.parse(NOW);
  service.init({
    store,
    api: {},
    enabled: true,
    follow,
    showToasts: (t) => toasts.push(...t),
    selfDid: () => 'did:plc:me',
    createPoller: () => ({ start() {}, stop() {}, setIntervalMs() {}, checkNow: async () => {} }),
    now: () => clock,
    visibility: { isHidden: () => false, onChange: () => () => {} },
  });
  return { service, toasts, tick: () => (clock += 60000) };
}

test('service: baseline is silent, a new reposter and quote toast once and count on the bell', async () => {
  const { service, toasts, tick } = makeService({ follow: { reposts: true, quotes: true } });
  service.watch({ postId: 'p1', url: '/profile/owner.test/post/p1', authorDid: 'did:plc:owner' });
  // Let the watch's own check (which never toasts) settle
  await flush();
  service.handleResult('p1', {
    status: 'ok',
    replies: [],
    reposts: { count: 1, listed: [profile('a')] },
    quotes: { count: 0, listed: null },
  });
  service.handleRoundDone();
  assert.equal(toasts.length, 0);
  assert.equal(service.unseenCountFor('p1'), 0);

  tick();
  service.handleResult('p1', {
    status: 'ok',
    replies: [],
    reposts: { count: 2, listed: [profile('b'), profile('a')] },
    quotes: { count: 1, listed: [quotePost('q1', 'c', minutes(1))] },
  });
  service.handleRoundDone();
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].author, '1 new repost, 1 quote');
  assert.deepEqual(service.unseenBreakdownFor('p1'), { replies: 0, reposts: 1, quotes: 1 });
  assert.equal(service.unseenTotal(), 2);

  service.markSeen('p1');
  assert.equal(service.unseenTotal(), 0);
  assert.deepEqual(service.getWatch('p1').reposts.known, ['did:plc:a', 'did:plc:b']);
});

test('service: an old record without reposts/quotes and results without them behave as before', () => {
  const { service, toasts } = makeService({ follow: { reposts: false, quotes: false } });
  service.watch({ postId: 'p1', url: '/profile/owner.test/post/p1', authorDid: 'did:plc:owner' });
  service.handleResult('p1', { status: 'ok', replies: [] });
  const record = service.getWatch('p1');
  assert.equal('reposts' in record, false);
  assert.equal('quotes' in record, false);
  service.handleResult('p1', { status: 'ok', replies: [] });
  service.handleRoundDone();
  assert.equal(toasts.length, 0);
});
