import test from 'node:test';
import assert from 'node:assert/strict';
import {
  watchRecordId,
  buildWatchUpsertStatements,
  buildWatchSelectQuery,
  parseWatchRows,
  buildWatchCleanupQuery,
} from '../../src/watch/watchRemote.js';

const NOW = '2026-11-27T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const DAY = 24 * 60 * 60 * 1000;

function record(postId, overrides = {}) {
  return {
    postId,
    url: `/profile/alice.test/post/${postId}`,
    uri: null,
    authorDid: null,
    authorHandle: 'alice.test',
    snippet: 'Hello "world"',
    watchedAt: NOW,
    updatedAt: NOW,
    lastActivityAt: NOW,
    removedAt: null,
    baselined: false,
    knownBefore: null,
    known: [],
    unseen: [],
    unavailable: false,
    ...overrides,
  };
}

test('watchRecordId maps "-" and other characters to "_"', () => {
  assert.equal(watchRecordId('3k-a.b'), 'watch:3k_a_b');
  assert.equal(watchRecordId('3kabc'), 'watch:3kabc');
});

test('buildWatchUpsertStatements upserts valid records and skips invalid ids or timestamps', () => {
  const good = record('3kgood');
  const tomb = record('3ktomb', { removedAt: NOW });
  const { statements, skipped } = buildWatchUpsertStatements([
    good,
    tomb,
    record('bad id;'),
    record('3knowatch', { watchedAt: 'yesterday' }),
    record('3knoupdate', { updatedAt: undefined }),
    record('3kbadremoved', { removedAt: 'soon' }),
  ]);
  assert.deepEqual(statements, [
    `UPSERT watch:3kgood CONTENT ${JSON.stringify(good)};`,
    `UPSERT watch:3ktomb CONTENT ${JSON.stringify(tomb)};`,
  ]);
  assert.deepEqual(skipped, ['bad id;', '3knowatch', '3knoupdate', '3kbadremoved']);
});

test('buildWatchUpsertStatements writes no lone surrogates', () => {
  const broken = record('3kemoji', {
    snippet: 'cut \ud83d',
    unseen: [{ uri: 'u', text: '\ude00x' }],
  });
  const { statements } = buildWatchUpsertStatements([broken]);
  assert.equal(statements.length, 1);
  assert.doesNotMatch(statements[0], /\\ud[89a-f][0-9a-f]{2}/i);
  assert.equal(statements[0].isWellFormed(), true);
  const content = JSON.parse(statements[0].replace(/^UPSERT \S+ CONTENT /, '').replace(/;$/, ''));
  assert.equal(content.snippet, 'cut \ufffd');
  assert.equal(content.unseen[0].text, '\ufffdx');
  // A whole emoji is kept as is
  const ok = buildWatchUpsertStatements([record('3kok', { snippet: 'hi \u{1F600}' })]);
  assert.ok(ok.statements[0].includes('hi \u{1F600}'));
});

test('buildWatchUpsertStatements replaces lone surrogates without toWellFormed', () => {
  const original = String.prototype.toWellFormed;
  delete String.prototype.toWellFormed;
  try {
    const { statements } = buildWatchUpsertStatements([
      record('3kold', { snippet: 'a\ud83d b\ude00 c\u{1F600}' }),
    ]);
    const content = JSON.parse(statements[0].replace(/^UPSERT \S+ CONTENT /, '').replace(/;$/, ''));
    assert.equal(content.snippet, 'a\ufffd b\ufffd c\u{1F600}');
  } finally {
    String.prototype.toWellFormed = original;
  }
});

test('buildWatchSelectQuery selects all or only valid ids', () => {
  assert.equal(buildWatchSelectQuery(), 'SELECT * FROM watch;');
  assert.equal(
    buildWatchSelectQuery(['3k-a', 'bad id;', '3kb']),
    'SELECT * FROM watch:3k_a, watch:3kb;'
  );
  assert.equal(buildWatchSelectQuery(['bad id;']), null);
  assert.equal(buildWatchSelectQuery([]), null);
});

test('parseWatchRows drops id, invalid rows and fills missing arrays', () => {
  const full = record('3ka', { known: ['at://x/app.bsky.feed.post/r1'] });
  const rows = [
    { id: 'watch:3ka', ...full },
    { id: 'watch:3kb', ...record('3kb'), known: undefined, unseen: null },
    { id: 'watch:bad', ...record('bad id;') },
    { id: 'watch:none', url: '/x' },
    null,
  ];
  const map = parseWatchRows(rows);
  assert.deepEqual(Object.keys(map).sort(), ['3ka', '3kb']);
  assert.deepEqual(map['3ka'], full);
  assert.equal('id' in map['3kb'], false);
  assert.deepEqual(map['3kb'].known, []);
  assert.deepEqual(map['3kb'].unseen, []);
  assert.deepEqual(parseWatchRows(undefined), {});
});

test('parseWatchRows normalizes timestamps to toISOString form', () => {
  const rows = [
    {
      ...record('3kts'),
      watchedAt: '2026-11-27T12:00:00Z',
      updatedAt: '2026-11-27T12:00:00.5Z',
      lastActivityAt: '2026-11-27T13:00:00+01:00',
      removedAt: '2026-11-27T12:00:00Z',
      knownBefore: '2026-11-27T12:00:00Z',
      unseen: [{ uri: 'u', indexedAt: '2026-11-27T12:00:00Z' }],
    },
    { ...record('3knull'), removedAt: null, knownBefore: null },
  ];
  const map = parseWatchRows(rows);
  assert.equal(map['3kts'].watchedAt, NOW);
  assert.equal(map['3kts'].updatedAt, '2026-11-27T12:00:00.500Z');
  assert.equal(map['3kts'].lastActivityAt, NOW);
  assert.equal(map['3kts'].removedAt, NOW);
  assert.equal(map['3kts'].knownBefore, NOW);
  assert.equal(map['3kts'].unseen[0].indexedAt, NOW);
  assert.equal(map['3knull'].removedAt, null);
  assert.equal(map['3knull'].knownBefore, null);
});

test('buildWatchCleanupQuery uses a 30-day cutoff', () => {
  const cutoff = new Date(NOW_MS - 30 * DAY).toISOString();
  assert.equal(
    buildWatchCleanupQuery(NOW_MS),
    `DELETE watch WHERE removedAt != NONE AND removedAt != NULL AND removedAt < "${cutoff}";`
  );
});

test('parseWatchRows keeps a valid seenBatch (normalized) and drops bad ones', () => {
  const batch = {
    at: '2026-11-27T12:00:00Z',
    replies: [{ rkey: 'r1', uri: 'at://did:bob/app.bsky.feed.post/r1', indexedAt: NOW }],
  };
  const good = parseWatchRows([{ id: 'watch:p', ...record('p'), seenBatch: batch }]).p;
  assert.deepEqual(good.seenBatch, { ...batch, at: NOW });
  // Round trip: what is upserted parses back to the same record
  const { statements } = buildWatchUpsertStatements([good]);
  const content = JSON.parse(statements[0].replace(/^UPSERT \S+ CONTENT /, '').replace(/;$/, ''));
  assert.deepEqual(parseWatchRows([content]).p, good);
  for (const bad of [null, 7, 'x', [], { replies: batch.replies }, { at: NOW, replies: [] }]) {
    const parsed = parseWatchRows([{ ...record('p'), seenBatch: bad }]).p;
    assert.equal('seenBatch' in parsed, false, JSON.stringify(bad));
  }
  // Older records have none
  assert.equal('seenBatch' in parseWatchRows([record('p')]).p, false);
});

test('parseWatchRows normalizes read marks and drops invalid ones', () => {
  const entry = { uri: 'at://did:bob/app.bsky.feed.post/r1', indexedAt: NOW };
  const marks = { ...entry, readAt: '2026-12-29T10:00:00Z', unreadAt: '2026-12-29T11:00:00Z' };
  const bad = { ...entry, readAt: 'never', unreadAt: 7 };
  const parsed = parseWatchRows([
    {
      ...record('p'),
      unseen: [marks, bad],
      quotes: { count: 2, known: [], unseen: [marks, bad] },
    },
  ]).p;
  const cleaned = {
    ...entry,
    readAt: '2026-12-29T10:00:00.000Z',
    unreadAt: '2026-12-29T11:00:00.000Z',
  };
  assert.deepEqual(parsed.unseen, [cleaned, entry]);
  assert.deepEqual(parsed.quotes.unseen, [cleaned, entry]);
});

test('parseWatchRows keeps valid branches and paths, and drops the rest', () => {
  const off = { on: false, at: '2026-11-27T12:00:00Z' };
  const unseen = [
    { uri: 'at://a/p/1', path: ['x', 'y'], to: 'b.test' },
    { uri: 'at://a/p/2', path: [], to: 5 },
    { uri: 'at://a/p/3', path: 'x', to: '' },
    { uri: 'at://a/p/4', path: ['x', 5] },
  ];
  const map = parseWatchRows([
    record('p1', { branches: { a: off, b: { on: 1, at: NOW } }, unseen }),
    record('p2', { branches: [] }),
  ]);
  assert.deepEqual(map.p1.branches, { a: { on: false, at: NOW } });
  assert.deepEqual(
    map.p1.unseen.map((entry) => entry.path),
    [['x', 'y'], [], undefined, undefined]
  );
  assert.equal(map.p1.unseen[0].to, 'b.test');
  assert.ok(map.p1.unseen.slice(1).every((entry) => !('to' in entry)));
  assert.equal('branches' in map.p2, false);
});

test('parseWatchRows keeps valid skipped replies only', () => {
  const good = { uri: 'at://a/app.bsky.feed.post/1', indexedAt: '2026-11-27T12:00:00Z' };
  const map = parseWatchRows([
    record('p1', { skipped: [good, { uri: good.uri }, { indexedAt: NOW }, null, 'x'] }),
    record('p2', { skipped: 'x' }),
    record('p3', { skipped: [] }),
  ]);
  assert.deepEqual(map.p1.skipped, [{ uri: good.uri, indexedAt: NOW }]);
  assert.equal('skipped' in map.p2, false);
  assert.equal('skipped' in map.p3, false);
});

test('parseWatchRows keeps valid times of the first check only', () => {
  const quotes = { count: 0, known: [], unseen: [] };
  const map = parseWatchRows([
    record('p1', { baselinedAt: '2026-11-27T12:00:00Z', quotes: { ...quotes, baselinedAt: NOW } }),
    record('p2', { baselinedAt: 'x', quotes: { ...quotes, baselinedAt: 5 } }),
  ]);
  assert.equal(map.p1.baselinedAt, NOW);
  assert.equal(map.p1.quotes.baselinedAt, NOW);
  assert.equal('baselinedAt' in map.p2, false);
  assert.equal('baselinedAt' in map.p2.quotes, false);
});
