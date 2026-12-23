import test from 'node:test';
import assert from 'node:assert/strict';
import { topicAdapter } from '../../src/topics/topicRemote.js';

const { buildUpserts, buildSelect, parseRows, buildCleanup, changedIds } = topicAdapter;

const NOW = '2026-12-23T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const DAY = 24 * 60 * 60 * 1000;

function post(n, overrides = {}) {
  return {
    uri: `at://did:plc:bob/app.bsky.feed.post/p${n}`,
    authorDid: 'did:plc:bob',
    authorHandle: 'bob.test',
    authorName: 'Bob',
    authorAvatar: null,
    text: `post "${n}"`,
    indexedAt: NOW,
    likeCount: n,
    seenAt: null,
    reportedAt: null,
    unfiltered: false,
    hidden: false,
    ...overrides,
  };
}

function record(topicId, overrides = {}) {
  return {
    topicId,
    name: `Topic ${topicId}`,
    category: 'politics',
    watchedAt: NOW,
    updatedAt: NOW,
    removedAt: null,
    clearedAt: null,
    endedAt: null,
    lastAlertAt: null,
    lastNewestAt: NOW,
    lastCheckedAt: NOW,
    baselined: true,
    knownBefore: null,
    known: [{ uri: post(1).uri, at: NOW }],
    posts: [post(1)],
    ...overrides,
  };
}

/** The JSON a statement writes. */
function contentOf(statement) {
  return JSON.parse(statement.replace(/^UPSERT \S+ CONTENT /, '').replace(/;$/, ''));
}

test('a record survives the round trip through an upsert and parseRows', () => {
  const full = record('6a4e', {
    clearedAt: NOW,
    endedAt: NOW,
    lastAlertAt: NOW,
    knownBefore: NOW,
    posts: [post(1, { seenAt: NOW, reportedAt: NOW, unfiltered: true, hidden: true }), post(2)],
  });
  const tombstone = record('6a4f', { removedAt: NOW, known: [], posts: [] });
  const { statements, skipped } = buildUpserts([full, tombstone]);
  assert.deepEqual(skipped, []);
  assert.match(statements[0], /^UPSERT topicwatch:`6a4e` CONTENT \{.*\};$/);
  const rows = statements.map((s, i) => ({ id: `topicwatch:${i}`, ...contentOf(s) }));
  assert.deepEqual(parseRows(rows), { '6a4e': full, '6a4f': tombstone });
});

test('ids outside [a-zA-Z0-9] and bad timestamps are skipped, never rewritten', () => {
  const badIds = ['', 'a-b', 'a_b', 'a b', 'a`;DELETE topicwatch;', 'é', 'a\n', 7, undefined];
  const { statements, skipped } = buildUpserts([
    record('12e5'),
    ...badIds.map((id) => record(id)),
    record('aa', { watchedAt: 'yesterday' }),
    record('bb', { updatedAt: undefined }),
    record('cc', { removedAt: 'soon' }),
  ]);
  assert.equal(statements.length, 1);
  assert.deepEqual(skipped, [...badIds, 'aa', 'bb', 'cc']);
  assert.equal(
    buildSelect(['12e5', ...badIds, 'ff']),
    'SELECT * FROM topicwatch:`12e5`, topicwatch:`ff`;'
  );
  assert.equal(buildSelect(badIds), null);
  assert.equal(buildSelect([]), null);
  assert.equal(buildSelect(), 'SELECT * FROM topicwatch;');
  assert.deepEqual(parseRows(badIds.map((id) => record(id))), {});
});

test('upserts hold no lone surrogates', () => {
  const { statements } = buildUpserts([
    record('aa', { name: 'cut \ud83d', posts: [post(1, { text: '\ude00x \u{1F600}' })] }),
  ]);
  assert.doesNotMatch(statements[0], /\\ud[89a-f][0-9a-f]{2}/i);
  const content = contentOf(statements[0]);
  assert.equal(content.name, 'cut \ufffd');
  assert.equal(content.posts[0].text, '\ufffdx \u{1F600}');
});

test('parseRows drops malformed rows and entries and fills in missing fields', () => {
  const map = parseRows([
    null,
    7,
    { name: 'no id' },
    record('aa', { watchedAt: null }),
    record('bb', { updatedAt: 'x' }),
    record('cc', { removedAt: 'x' }),
    { topicId: 'dd', watchedAt: NOW, updatedAt: NOW },
    record('ee', {
      known: [null, 'x', { uri: 'u' }, { at: NOW }, { uri: 'ok', at: NOW }],
      posts: [null, { uri: 'u' }, post(1, { indexedAt: 'x' }), { uri: 'ok', indexedAt: NOW }],
    }),
  ]);
  assert.deepEqual(Object.keys(map), ['dd', 'ee']);
  assert.deepEqual(map.dd, {
    ...record('dd'),
    name: '',
    category: '',
    lastNewestAt: null,
    lastCheckedAt: null,
    baselined: false,
    known: [],
    posts: [],
  });
  assert.deepEqual(map.ee.known, [{ uri: 'ok', at: NOW }]);
  assert.deepEqual(map.ee.posts, [
    post(0, {
      uri: 'ok',
      authorDid: null,
      authorHandle: null,
      authorName: null,
      text: '',
    }),
  ]);
  assert.deepEqual(parseRows(undefined), {});
});

test('parseRows normalizes every timestamp', () => {
  const short = '2026-12-23T12:00:00Z';
  const offset = '2026-12-23T13:00:00+01:00';
  const times = {
    watchedAt: short,
    updatedAt: offset,
    removedAt: short,
    clearedAt: short,
    endedAt: short,
    lastAlertAt: offset,
    lastNewestAt: short,
    lastCheckedAt: short,
    knownBefore: short,
  };
  const row = record('aa', {
    ...times,
    known: [{ uri: post(1).uri, at: short }],
    posts: [post(1, { indexedAt: offset, seenAt: short, reportedAt: short })],
  });
  const expected = record('aa', {
    ...Object.fromEntries(Object.keys(times).map((k) => [k, NOW])),
    posts: [post(1, { seenAt: NOW, reportedAt: NOW })],
  });
  assert.deepEqual(parseRows([row]).aa, expected);
});

test('changedIds compares known and posts as sets, whatever the key order', () => {
  const known = [1, 2].map((n) => ({ uri: post(n).uri, at: NOW }));
  const a = record('aa', { known, posts: [post(1), post(2)] });
  const reversedKeys = (o) => Object.fromEntries(Object.entries(o).reverse());
  const b = reversedKeys({
    ...a,
    known: [...known].reverse().map(reversedKeys),
    posts: [post(2), post(1)].map(reversedKeys),
  });
  assert.deepEqual([...changedIds({ aa: a }, { aa: b })], []);
  // The same time in another format, or just another check, is no change
  const recheck = { ...a, watchedAt: '2026-12-23T12:00:00Z', lastCheckedAt: null };
  assert.deepEqual([...changedIds({ aa: a }, { aa: recheck })], []);

  // Nor are likes and the authors' profiles, which change all the time
  const busier = { likeCount: 99, authorHandle: 'b.test', authorName: 'B', authorAvatar: 'x' };
  assert.deepEqual(
    [...changedIds({ aa: a }, { aa: { ...a, posts: [post(1, busier), post(2)] } })],
    []
  );

  for (const change of [
    { posts: [post(1, { reportedAt: NOW }), post(2)] },
    { posts: [post(1, { seenAt: NOW }), post(2)] },
    { posts: [post(1, { hidden: true }), post(2)] },
    { posts: [post(1)] },
    { known: known.slice(1) },
    { lastAlertAt: NOW },
    { removedAt: NOW },
    { clearedAt: NOW },
  ]) {
    assert.deepEqual([...changedIds({ aa: a }, { aa: { ...a, ...change } })], ['aa']);
  }
  assert.deepEqual([...changedIds({ aa: a }, { bb: a })].sort(), ['aa', 'bb']);
  assert.deepEqual([...changedIds(undefined, {})], []);
});

test('a post without `hidden` reads as not hidden, and compares equal to one that is not', () => {
  const { hidden, ...older } = post(1);
  assert.equal(hidden, false);
  const row = record('aa', { posts: [older] });
  assert.equal(parseRows([row]).aa.posts[0].hidden, false);
  assert.deepEqual([...changedIds({ aa: row }, { aa: record('aa') })], []);
});

test('buildCleanup deletes tombstones older than 30 days', () => {
  const cutoff = new Date(NOW_MS - 30 * DAY).toISOString();
  assert.equal(
    buildCleanup(NOW_MS),
    `DELETE topicwatch WHERE removedAt != NONE AND removedAt != NULL AND removedAt < "${cutoff}";`
  );
});
