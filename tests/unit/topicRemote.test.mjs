import test from 'node:test';
import assert from 'node:assert/strict';
import { topicAdapter } from '../../src/topics/topicRemote.js';
import {
  applyFoundPosts,
  applyTopicFeed,
  createTopicWatch,
  mergeTopicWatch,
} from '../../src/topics/topicRecords.js';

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
    searchedAt: null,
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

test('parseRows keeps a valid via and drops any other', () => {
  const vias = ['quote', 'link', 'reply', 'feed', '', null, 7, ['quote'], 'constructor'];
  const posts = vias.map((via, i) => post(i, { via }));
  const parsed = parseRows([record('aa', { posts })]).aa.posts;
  assert.deepEqual(
    parsed,
    vias.map((via, i) => (i < 3 ? post(i, { via }) : post(i)))
  );
  const full = record('aa', { searchedAt: NOW, posts: [post(1, { via: 'link' }), post(2)] });
  const { statements } = buildUpserts([full]);
  assert.deepEqual(parseRows([contentOf(statements[0])]).aa, full);
});

test('parseRows normalizes searchedAt, and reads a row without a valid one as null', () => {
  const searchedAtOf = (row) => parseRows([row]).aa.searchedAt;
  assert.equal(searchedAtOf(record('aa', { searchedAt: '2026-12-23T12:00:00Z' })), NOW);
  assert.equal(searchedAtOf(record('aa', { searchedAt: 'soon' })), null);
  assert.equal(searchedAtOf(record('aa', { searchedAt: undefined })), null);
});

test('a change of searchedAt alone queues no upload, a change of via does', () => {
  const a = record('aa');
  const changed = (over) => [...changedIds({ aa: a }, { aa: { ...a, ...over } })];
  assert.deepEqual(changed({ searchedAt: NOW }), []);
  assert.deepEqual(changed({ searchedAt: undefined }), []);
  assert.deepEqual(changed({ posts: [post(1, { via: 'quote' })] }), ['aa']);
  const viaQuote = { aa: record('aa', { posts: [post(1, { via: 'quote' })] }) };
  const viaLink = { aa: record('aa', { posts: [post(1, { via: 'link' })] }) };
  assert.deepEqual([...changedIds(viaQuote, viaLink)], ['aa']);
  assert.deepEqual([...changedIds(viaQuote, { aa: a })], ['aa']);
});

test('known entries keep the valid state of a dropped post, and a change of it is pushed', () => {
  const uri = post(1).uri;
  const known = (state) => record('aa', { known: [{ uri, at: NOW, ...state }] });
  const parsed = (state) => parseRows([known(state)]).aa.known[0];
  const state = { hidden: true, seenAt: NOW, reportedAt: NOW };
  assert.deepEqual(parsed(state), { uri, at: NOW, ...state });
  assert.deepEqual(parsed({ seenAt: '2026-12-23T12:00:00Z' }), { uri, at: NOW, seenAt: NOW });
  assert.deepEqual(parsed({ hidden: 'yes', seenAt: 'soon', reportedAt: null }), { uri, at: NOW });
  for (const [field, value] of Object.entries(state)) {
    const after = { aa: known({ [field]: value }) };
    assert.deepEqual([...changedIds({ aa: known({}) }, after)], ['aa'], field);
  }
});

test('devices with different hidden authors settle at the cap', () => {
  const start = NOW_MS - DAY / 2;
  const feed = Array.from({ length: 260 }, (_, i) =>
    post(i, {
      authorDid: `did:plc:a${i % 9}`,
      indexedAt: new Date(start + 1000 + i).toISOString(),
    })
  );
  const watched = createTopicWatch({ topicId: 'aa' }, new Date(start).toISOString());
  const devices = [
    { muted: ['did:plc:a0'], feed: feed.slice(0, 200) },
    { muted: ['did:plc:a1'], feed: feed.slice(60) },
  ].map((d) => ({ ...d, record: watched }));
  let remote = watched;
  const uploads = [];
  for (let round = 0; round < 12; round++) {
    const device = devices[round % 2];
    const local = mergeTopicWatch(device.record, remote);
    const applied = applyTopicFeed(local, device.feed, NOW_MS + round, {
      hiddenAuthors: device.muted,
    });
    device.record = mergeTopicWatch(local, applied);
    if (changedIds({ aa: remote }, { aa: device.record }).size > 0) {
      remote = mergeTopicWatch(remote, device.record);
      uploads.push(round);
    }
  }
  // Round 2 is when the first device sees, and hides some of, the other one's posts
  assert.deepEqual(uploads, [0, 1, 2]);
  assert.equal(remote.posts.length, 200);
  const visible = remote.posts.filter((p) => !p.hidden).map((p) => p.authorDid);
  assert.ok(!visible.includes('did:plc:a0') && !visible.includes('did:plc:a1'));
});

test('devices that check at different times settle as seen posts expire at the cap', () => {
  const HOUR = DAY / 24;
  const start = NOW_MS - 3 * DAY;
  const at = (ms) => new Date(ms).toISOString();
  const watched = createTopicWatch({ topicId: 'aa' }, at(start));
  const old = Array.from({ length: 200 }, (_, i) => post(i, { indexedAt: at(start + 1000 + i) }));
  let shared = applyTopicFeed(watched, old, start + HOUR);
  // They stop being listed one after the other, from round 0 to round 7
  shared = {
    ...shared,
    posts: shared.posts.map((p, i) => ({ ...p, seenAt: at(NOW_MS - DAY + (i % 8) * HOUR - 1) })),
    updatedAt: at(NOW_MS - HOUR),
  };
  const devices = [0, 1].map((d) => ({
    record: shared,
    feed: [post(1000 + d, { indexedAt: at(NOW_MS - HOUR) })],
    found: Array.from({ length: 60 }, (_, i) =>
      post(2000 + 100 * d + i, { indexedAt: at(NOW_MS - HOUR + i), via: 'quote' })
    ),
  }));
  let remote = shared;
  const uploads = [];
  for (let round = 0; round < 24; round++) {
    const device = devices[round % 2];
    const nowMs = NOW_MS + round * HOUR * 0.5;
    const local = mergeTopicWatch(device.record, remote);
    const read = mergeTopicWatch(local, applyTopicFeed(local, device.feed, nowMs));
    device.record = mergeTopicWatch(read, applyFoundPosts(read, device.found, nowMs));
    if (changedIds({ aa: remote }, { aa: device.record }).size > 0) {
      remote = mergeTopicWatch(remote, device.record);
      uploads.push(round);
    }
  }
  assert.ok(uploads.length > 0 && uploads.at(-1) <= 3, `uploads in rounds ${uploads}`);
  for (const { record } of devices) {
    assert.equal(changedIds({ aa: remote }, { aa: record }).size, 0);
  }
  for (const n of [1000, 1001]) {
    assert.ok(remote.posts.some((p) => p.uri === post(n).uri));
  }
});
