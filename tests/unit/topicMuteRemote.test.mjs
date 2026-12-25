import test from 'node:test';
import assert from 'node:assert/strict';
import { TOPIC_MUTES_GM_KEY, muteAdapter } from '../../src/topics/topicMuteRemote.js';
import { RecordStore } from '../../src/watch/RecordStore.js';

const { buildUpserts, buildSelect, parseRows, buildCleanup, changedIds } = muteAdapter;

const NOW = '2026-12-23T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const DAY = 24 * 60 * 60 * 1000;

function record(topicId, overrides = {}) {
  return {
    topicId,
    name: `Topic ${topicId}`,
    description: 'What it is about',
    category: 'politics',
    mutedAt: NOW,
    updatedAt: NOW,
    removedAt: null,
    clearedAt: null,
    lastActiveAt: null,
    ...overrides,
  };
}

/** The JSON a statement writes. */
function contentOf(statement) {
  return JSON.parse(statement.replace(/^UPSERT \S+ CONTENT /, '').replace(/;$/, ''));
}

/** Fake remote answering selects by id and applying upserts. */
function fakeRemote() {
  const remote = {
    enabled: true,
    table: {},
    upserts: 0,
    async queryAll(query) {
      if (query === 'SELECT * FROM topicmute;') return Object.values(remote.table);
      const ids = [...query.matchAll(/topicmute:`(\w+)`/g)].map((m) => m[1]);
      return ids.filter((id) => remote.table[id]).map((id) => remote.table[id]);
    },
    async exec(query) {
      for (const m of query.matchAll(/UPSERT topicmute:`(\w+)` CONTENT (.*?);(?= UPSERT |$)/g)) {
        remote.table[m[1]] = JSON.parse(m[2]);
        remote.upserts++;
      }
    },
  };
  return remote;
}

function setup(remote = null) {
  const values = {};
  const timeouts = new Set();
  const store = new RecordStore({
    getValue: (key, fallback) => values[key] ?? fallback,
    setValue: (key, value) => (values[key] = value),
    remote,
    timers: {
      now: () => NOW_MS,
      setTimeout: (fn) => {
        timeouts.add(fn);
        return fn;
      },
      clearTimeout: (id) => timeouts.delete(id),
    },
    adapter: muteAdapter,
  });
  const runTimeouts = async () => {
    const due = [...timeouts];
    timeouts.clear();
    for (const fn of due) await fn();
  };
  return { store, values, timeouts, runTimeouts };
}

test('mutes have their own key and table', () => {
  assert.equal(TOPIC_MUTES_GM_KEY, 'bluesky_navigator_topic_mutes');
  assert.equal(muteAdapter.gmKey, TOPIC_MUTES_GM_KEY);
  assert.equal(muteAdapter.setupQuery, 'DEFINE TABLE IF NOT EXISTS topicmute;');
  assert.equal(buildSelect(), 'SELECT * FROM topicmute;');
  assert.equal(
    buildCleanup(NOW_MS),
    `DELETE topicmute WHERE removedAt != NONE AND removedAt != NULL AND removedAt < "${new Date(NOW_MS - 30 * DAY).toISOString()}";`
  );
});

test('a record survives the round trip through an upsert and parseRows', () => {
  const full = record('6a4e', { clearedAt: NOW, lastActiveAt: NOW });
  const tombstone = record('6a4f', { removedAt: NOW });
  const { statements, skipped } = buildUpserts([full, tombstone]);
  assert.deepEqual(skipped, []);
  assert.match(statements[0], /^UPSERT topicmute:`6a4e` CONTENT \{.*\};$/);
  const rows = statements.map((s, i) => ({ id: `topicmute:${i}`, ...contentOf(s) }));
  assert.deepEqual(parseRows(rows), { '6a4e': full, '6a4f': tombstone });
});

test('invalid ids and timestamps never reach a query', () => {
  const badIds = ['', 'a-b', 'a`;DELETE topicmute;', 7, undefined];
  const { statements, skipped } = buildUpserts([
    record('12e5'),
    ...badIds.map((id) => record(id)),
    record('aa', { mutedAt: 'yesterday' }),
  ]);
  assert.equal(statements.length, 1);
  assert.deepEqual(skipped, [...badIds, 'aa']);
  assert.equal(buildSelect(['12e5', ...badIds]), 'SELECT * FROM topicmute:`12e5`;');
  assert.equal(buildSelect(badIds), null);
});

test('parseRows drops malformed rows, fills in missing fields and normalizes times', () => {
  const map = parseRows([
    null,
    7,
    { name: 'no id' },
    record('a-b'),
    record('aa', { mutedAt: null }),
    record('bb', { updatedAt: 'x' }),
    record('cc', { removedAt: 'x' }),
    { topicId: 'dd', mutedAt: '2026-12-23T12:00:00Z', updatedAt: NOW },
    record('ee', { name: 7, description: {}, category: null, lastActiveAt: 'x', extra: 1 }),
    record('constructor'),
  ]);
  const bare = { name: '', description: '', category: '' };
  assert.deepEqual(map, {
    dd: record('dd', bare),
    ee: record('ee', bare),
    constructor: record('constructor'),
  });
  assert.deepEqual(parseRows(undefined), {});
});

test('any change is pushed, but lastActiveAt alone only from one day to the next', () => {
  const a = record('aa', { lastActiveAt: '2026-12-23T00:00:00.000Z' });
  const changed = (over) => [...changedIds({ aa: a }, { aa: { ...a, ...over } })];
  assert.deepEqual(changed({}), []);
  assert.deepEqual(changed({ lastActiveAt: '2026-12-23T23:59:59.999Z' }), []);
  assert.deepEqual(changed({ lastActiveAt: '2026-12-24T00:00:00.000Z' }), ['aa']);
  for (const over of [
    { name: 'Other' },
    { description: 'Other' },
    { mutedAt: '2026-12-23T12:00:01.000Z' },
    { removedAt: NOW },
    { clearedAt: NOW },
  ]) {
    assert.deepEqual(changed(over), ['aa']);
  }
  const named = { constructor: record('constructor') };
  assert.deepEqual([...changedIds({}, named)], ['constructor']);
});

test('reading a topic all day uploads its mute once', async () => {
  const remote = fakeRemote();
  const { store, timeouts, runTimeouts } = setup(remote);
  const activeAt = (time) => record('aa', { lastActiveAt: time });
  store.save({ aa: activeAt('2026-12-23T12:00:00.000Z') });
  await runTimeouts();
  assert.equal(remote.upserts, 1);

  for (const time of ['12:30', '18:00', '23:30']) {
    store.save({ aa: activeAt(`2026-12-23T${time}:00.000Z`) });
    assert.equal(timeouts.size, 0);
  }
  assert.equal(store.load().aa.lastActiveAt, '2026-12-23T23:30:00.000Z');

  store.save({ aa: activeAt('2026-12-24T00:30:00.000Z') });
  await runTimeouts();
  assert.equal(remote.upserts, 2);
  assert.equal(remote.table.aa.lastActiveAt, '2026-12-24T00:30:00.000Z');
});

test('two tabs that mute different topics keep both', () => {
  const { store } = setup();
  store.save({ aa: record('aa') });
  const merged = store.save({ bb: record('bb') });
  assert.deepEqual(merged, { aa: record('aa'), bb: record('bb') });
  assert.deepEqual(store.load(), merged);
});
