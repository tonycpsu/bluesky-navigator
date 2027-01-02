import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTrends,
  parseFilterList,
  matchesFilters,
  noteTrends,
  takeHourlyDigest,
  holdMatches,
  takeHeldMatches,
} from '../../src/topics/topicTrends.js';

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const T0 = Date.parse('2026-12-20T12:00:00.000Z');
const NOW = new Date(T0).toISOString();

const trend = (topicId, over = {}) => ({
  topicId,
  name: topicId,
  description: '',
  category: 'other',
  status: 'trending',
  link: '',
  postCount: 1,
  rank: 1,
  ...over,
});
const ids = (trends) => trends.map((t) => t.topicId);
const kw = (...keywords) => ({ keywords, categories: [] });
const note = (memory, trends, over = {}) =>
  noteTrends(memory, trends, {
    nowMs: T0,
    filters: kw('iran'),
    excludedIds: new Set(),
    alertsOn: true,
    ...over,
  });
const baseline = (...trends) => note(undefined, trends.length ? trends : [trend('old')]).memory;

test('parseTrends maps fields and ranks by position', () => {
  const [a, b] = parseTrends({
    trends: [
      {
        topic: '1',
        displayName: 'One',
        description: 'd',
        category: 'politics',
        status: 'cooling',
        link: '/topic/1',
        startedAt: '2026-12-20T10:00:00.000Z',
        postCount: 5,
      },
      { topic: '2', displayName: 'Two', status: 'brand-new-status' },
    ],
  });
  assert.deepEqual(a, {
    topicId: '1',
    name: 'One',
    description: 'd',
    category: 'politics',
    status: 'cooling',
    link: '/topic/1',
    startedAt: '2026-12-20T10:00:00.000Z',
    postCount: 5,
    rank: 1,
  });
  assert.deepEqual(b, {
    topicId: '2',
    name: 'Two',
    description: '',
    category: '',
    status: 'brand-new-status',
    link: '',
    startedAt: '',
    postCount: 0,
    rank: 2,
  });
});

test('parseTrends drops trends without an id and copes with no data', () => {
  assert.deepEqual(ids(parseTrends({ trends: [{ displayName: 'x' }, null, { topic: '2' }] })), [
    '2',
  ]);
  assert.deepEqual(parseTrends(undefined), []);
  assert.deepEqual(parseTrends({}), []);
});

test('parseFilterList splits on commas and trims', () => {
  assert.deepEqual(parseFilterList(' iran, data center ,, C++ '), ['iran', 'data center', 'C++']);
  assert.deepEqual(parseFilterList(''), []);
  assert.deepEqual(parseFilterList(undefined), []);
});

test('keywords match whole words and phrases in name or description', () => {
  const named = (name, description = '') => trend('t', { name, description });
  assert.equal(matchesFilters(named('Iran war'), kw('iran')), true);
  assert.equal(matchesFilters(named('Tirana'), kw('iran')), false);
  assert.equal(matchesFilters(named('x', 'A new Data  Center.'), kw('data center')), true);
  assert.equal(matchesFilters(named('x', 'metadata centers'), kw('data center')), false);
});

test('keywords with symbols or spaceless scripts match literally', () => {
  const named = (name) => trend('t', { name });
  assert.equal(matchesFilters(named('Learning C++ today'), kw('C++')), true);
  assert.equal(matchesFilters(named('Learning C today'), kw('C++')), false);
  assert.equal(matchesFilters(named('ABC++'), kw('C++')), false);
  assert.equal(matchesFilters(named('今日の日本の話'), kw('日本')), true);
  assert.equal(matchesFilters(named('AIの未来'), kw('AI')), true);
  assert.equal(matchesFilters(named('Éclair'), kw('clair')), false);
  assert.doesNotThrow(() => matchesFilters(named('a (b'), kw('(')));
  assert.equal(matchesFilters(named('a (b'), kw('(')), true);
});

test('categories match ignoring case, and empty filters match nothing', () => {
  const t = trend('t', { category: 'Politics' });
  assert.equal(matchesFilters(t, { keywords: [], categories: ['politics'] }), true);
  assert.equal(matchesFilters(t, { keywords: [], categories: ['sports'] }), false);
  assert.equal(matchesFilters(t, { keywords: [], categories: [] }), false);
  assert.equal(matchesFilters(t, { keywords: [''], categories: [] }), false);
});

test('the first noteTrends gives no matches and no pending', () => {
  const { memory, matches } = note(undefined, [trend('iran'), trend('b')]);
  assert.deepEqual(matches, []);
  assert.deepEqual(memory.pending, []);
  assert.equal(memory.version, 1);
  assert.deepEqual(Object.keys(memory.ids), ['iran', 'b']);
});

test('an empty first round is not the baseline', () => {
  const first = note(undefined, []);
  assert.deepEqual(note(first.memory, [trend('iran')]).matches, []);
});

test('new topics are matched or collected, and watched ones are neither', () => {
  const { memory, matches } = note(baseline(), [trend('iran'), trend('b'), trend('iran watched')], {
    excludedIds: new Set(['iran watched']),
  });
  assert.deepEqual(ids(matches), ['iran']);
  assert.deepEqual(ids(memory.pending), ['b']);
  assert.ok(memory.ids['iran watched']);
});

test('pending keeps the latest rank and name, and drops topics now watched', () => {
  const first = note(baseline(), [trend('b'), trend('c')]).memory;
  const second = note(first, [trend('b', { name: 'B2', rank: 7 })]).memory;
  assert.deepEqual(
    second.pending.map((t) => [t.topicId, t.name, t.rank]),
    [
      ['b', 'B2', 7],
      ['c', 'c', 1],
    ]
  );
  const third = note(second, [], { excludedIds: new Set(['c']) }).memory;
  assert.deepEqual(ids(third.pending), ['b']);
});

test('a returning topic is new only after 30 days from when it was last seen', () => {
  const seen = note(baseline(trend('iran')), [trend('iran')], { nowMs: T0 + 10 * DAY }).memory;
  assert.deepEqual(note(seen, [trend('iran')], { nowMs: T0 + 39 * DAY }).matches, []);
  const back = note(seen, [trend('iran')], { nowMs: T0 + 41 * DAY });
  assert.deepEqual(ids(back.matches), ['iran']);
  assert.equal(back.memory.ids.iran.firstSeenAt, new Date(T0 + 41 * DAY).toISOString());
});

test('pending topics that left the list over 24 hours ago are dropped', () => {
  const first = note(baseline(), [trend('gone'), trend('stays')]).memory;
  const at = (nowMs, memory) => note(memory, [trend('stays')], { nowMs }).memory;
  const nearly = at(T0 + DAY, first);
  assert.deepEqual(ids(nearly.pending), ['gone', 'stays']);
  const later = at(T0 + DAY + MIN, nearly);
  assert.deepEqual(ids(later.pending), ['stays']);
  // Nor are they in a digest that comes before the next list
  assert.deepEqual(ids(takeHourlyDigest(nearly, T0 + DAY + MIN).topics), ['stays']);
});

test('with alerts off, ids are recorded but nothing is matched or pending', () => {
  const withPending = note(baseline(), [trend('b')]).memory;
  const { memory, matches } = note(withPending, [trend('iran'), trend('c')], { alertsOn: false });
  assert.deepEqual(matches, []);
  assert.deepEqual(memory.pending, []);
  assert.ok(memory.ids.iran && memory.ids.c);
});

test('takeHourlyDigest waits an hour, then returns pending topics by rank', () => {
  const memory = note(baseline(), [trend('b', { rank: 9 }), trend('c', { rank: 2 })]).memory;
  const early = takeHourlyDigest(memory, T0 + 59 * MIN);
  assert.deepEqual(early.topics, []);
  assert.equal(early.memory.pending.length, 2);
  const due = takeHourlyDigest(memory, T0 + 60 * MIN);
  assert.deepEqual(ids(due.topics), ['c', 'b']);
  assert.deepEqual(due.memory.pending, []);
  assert.equal(due.memory.lastDigestAt, new Date(T0 + 60 * MIN).toISOString());
});

test('takeHourlyDigest leaves out watched topics', () => {
  const memory = note(baseline(), [trend('b'), trend('c')]).memory;
  const due = takeHourlyDigest(memory, T0 + 60 * MIN, new Set(['b']));
  assert.deepEqual(ids(due.topics), ['c']);
  assert.deepEqual(due.memory.pending, []);
});

test('an hour with nothing pending sends nothing and starts the next hour', () => {
  const quiet = takeHourlyDigest(baseline(), T0 + 90 * MIN);
  assert.deepEqual(quiet.topics, []);
  const later = note(quiet.memory, [trend('b')], { nowMs: T0 + 100 * MIN }).memory;
  assert.deepEqual(takeHourlyDigest(later, T0 + 149 * MIN).topics, []);
  assert.deepEqual(ids(takeHourlyDigest(later, T0 + 150 * MIN).topics), ['b']);
  assert.deepEqual(takeHourlyDigest(undefined, T0).topics, []);
});

const unusable = {
  'no ids': { version: 1 },
  'null id entry': { version: 1, ids: { a: null }, pending: [] },
  'null pending': { version: 1, ids: {}, pending: null },
  'other version': { version: 2 },
  'array ids': { version: 1, ids: [], pending: [] },
  string: 'junk',
  array: [],
  number: 5,
  null: null,
};

for (const [label, bad] of Object.entries(unusable)) {
  test(`unusable memory is replaced by a silent baseline: ${label}`, () => {
    const noted = note(bad, [trend('iran'), trend('b')]);
    assert.deepEqual(noted.matches, []);
    assert.deepEqual(noted.memory.pending, []);
    assert.deepEqual(Object.keys(noted.memory.ids), ['iran', 'b']);

    const taken = takeHourlyDigest(bad, T0);
    assert.deepEqual(taken.topics, []);
    // The replacement is usable, and the next list is still only recorded
    assert.deepEqual(takeHourlyDigest(taken.memory, T0 + 60 * MIN).topics, []);
    const next = note(taken.memory, [trend('iran'), trend('b')]);
    assert.deepEqual(next.matches, []);
    assert.deepEqual(next.memory.pending, []);
  });
}

test('malformed id and pending entries are skipped', () => {
  const good = baseline();
  const bad = {
    ...good,
    ids: { ...good.ids, a: null, b: 'x', c: {} },
    pending: [null, 'x', {}, trend('undated'), trend('p', { rank: 3, at: NOW })],
  };
  const noted = note(bad, [trend('a')]);
  assert.deepEqual(ids(noted.memory.pending), ['p', 'a']);
  assert.deepEqual(Object.keys(noted.memory.ids), ['old', 'a']);
  assert.deepEqual(ids(takeHourlyDigest(bad, T0 + 60 * MIN).topics), ['p']);
});

test('an expired topic that matches again leaves pending', () => {
  const waiting = note(baseline(), [trend('b')]).memory;
  const { memory, matches } = note(waiting, [trend('b', { name: 'Iran b' })], {
    nowMs: T0 + 31 * DAY,
  });
  assert.deepEqual(ids(matches), ['b']);
  assert.deepEqual(memory.pending, []);
});

test('curly and straight apostrophes match each other', () => {
  const named = (name) => trend('t', { name });
  assert.equal(matchesFilters(named('Trump’s tariffs'), kw("Trump's")), true);
  assert.equal(matchesFilters(named("Trump's tariffs"), kw('Trump’s')), true);
  assert.equal(matchesFilters(named('‘Dune’ sequel'), kw("'dune'")), true);
});

test('keywords match inside text in scripts that attach words together', () => {
  const named = (name) => trend('t', { name });
  for (const [keyword, text] of [
    ['일본', '일본은 오늘'],
    ['ລາວ', 'ປະເທດລາວໃໝ່'],
    ['ខ្មែរ', 'ភាសាខ្មែរថ្មី'],
    ['မြန်မာ', 'ဗမာမြန်မာပြည်'],
  ]) {
    assert.equal(matchesFilters(named(text), kw(keyword)), true, keyword);
  }
});

const take = (memory, over = {}) =>
  takeHeldMatches(memory, { nowMs: T0, excludedIds: new Set(), ...over });

test('held matches survive later lists and are taken once', () => {
  const held = holdMatches(baseline(), [trend('a'), trend('b')], T0);
  const later = note(held, [trend('c')], { nowMs: T0 + 10 * MIN }).memory;
  const taken = take(later, { nowMs: T0 + DAY });
  assert.deepEqual(ids(taken.matches), ['a', 'b']);
  assert.deepEqual(ids(taken.memory.pending), ['c']);
  assert.deepEqual(take(taken.memory).matches, []);
});

test('held matches that are now watched are left out', () => {
  const held = holdMatches(baseline(), [trend('a'), trend('b')], T0);
  const taken = take(held, { excludedIds: new Set(['a']) });
  assert.deepEqual(ids(taken.matches), ['b']);
  assert.deepEqual(taken.memory.pending, []);
});

test('matches held for over 24 hours join the hourly digest', () => {
  const first = holdMatches(baseline(), [trend('a')], T0);
  const held = holdMatches(first, [trend('b')], T0 + MIN);
  const taken = take(held, { nowMs: T0 + DAY + MIN });
  assert.deepEqual(ids(taken.matches), ['b']);
  assert.deepEqual(ids(taken.memory.pending), ['a']);
});

test('turning alerts off drops held matches', () => {
  const held = holdMatches(baseline(), [trend('a')], T0);
  const { memory } = note(held, [trend('a')], { alertsOn: false });
  assert.deepEqual(take(memory).matches, []);
});

test('memory without held matches, or with malformed ones, has none to take', () => {
  const memory = baseline();
  delete memory.held;
  for (const held of [undefined, 5, [null, {}, { at: 'x', trend: trend('a') }]]) {
    const stored = { ...memory, held };
    assert.deepEqual(take(stored).matches, []);
    assert.deepEqual(ids(take(holdMatches(stored, [trend('b')], T0)).matches), ['b']);
  }
  assert.deepEqual(take(null), { memory: null, matches: [] });
});

test('a pending topic that matches by then, or once did, is marked until the digest', () => {
  const found = note(baseline(), [trend('a', { name: 'Iran a' })]);
  const held = holdMatches(found.memory, found.matches, T0);
  const late = take(held, { nowMs: T0 + DAY + MIN }).memory;
  const waiting = note(late, [trend('a'), trend('b'), trend('c')], { nowMs: T0 + DAY + 2 * MIN });
  const renamed = [trend('a'), trend('b', { name: 'Iran b' }), trend('c')];
  const { memory, matches } = note(waiting.memory, renamed, { nowMs: T0 + DAY + 12 * MIN });
  // No alert of their own: they are not new any more
  assert.deepEqual(matches, []);
  const { topics } = takeHourlyDigest(memory, T0 + DAY + 70 * MIN);
  assert.deepEqual(
    topics.map((t) => [t.topicId, Boolean(t.isMatch)]),
    [
      ['a', true],
      ['b', true],
      ['c', false],
    ]
  );
});
