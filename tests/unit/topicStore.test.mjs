import test from 'node:test';
import assert from 'node:assert/strict';
import { RecordStore } from '../../src/watch/RecordStore.js';
import { topicAdapter } from '../../src/topics/topicRemote.js';

const GM_KEY = 'bluesky_navigator_topic_watches';
const NOW = '2026-12-23T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const EARLIER = '2026-12-23T10:00:00.000Z';

function record(topicId, overrides = {}) {
  return {
    topicId,
    name: `Topic ${topicId}`,
    category: 'politics',
    watchedAt: EARLIER,
    updatedAt: EARLIER,
    removedAt: null,
    clearedAt: null,
    endedAt: null,
    lastAlertAt: null,
    lastNewestAt: null,
    lastCheckedAt: null,
    searchedAt: null,
    baselined: true,
    knownBefore: null,
    known: [],
    posts: [],
    ...overrides,
  };
}

function withPost(topicId, reportedAt) {
  const uri = 'at://did:plc:bob/app.bsky.feed.post/p1';
  return record(topicId, {
    known: [{ uri, at: NOW }],
    posts: [
      {
        uri,
        authorDid: 'did:plc:bob',
        authorHandle: 'bob.test',
        authorName: 'Bob',
        authorAvatar: null,
        text: 'hi',
        indexedAt: NOW,
        likeCount: 3,
        seenAt: null,
        reportedAt,
        unfiltered: false,
        hidden: false,
      },
    ],
  });
}

/** Fake remote answering selects by id and applying upserts. */
function fakeRemote(records = []) {
  const table = Object.fromEntries(records.map((r) => [r.topicId, r]));
  const remote = {
    enabled: true,
    table,
    queries: [],
    execs: [],
    async queryAll(q) {
      remote.queries.push(q);
      if (q === 'SELECT * FROM topicwatch;') return Object.values(table);
      const ids = [...q.matchAll(/topicwatch:`(\w+)`/g)].map((m) => m[1]);
      return ids.filter((id) => table[id]).map((id) => table[id]);
    },
    async exec(q) {
      remote.execs.push(q);
      for (const m of q.matchAll(/UPSERT topicwatch:`(\w+)` CONTENT (.*?);(?= UPSERT |$)/g)) {
        table[m[1]] = JSON.parse(m[2]);
      }
    },
  };
  return remote;
}

function setup({ records = {}, remote = null } = {}) {
  const values = { [GM_KEY]: JSON.stringify({ version: 1, topics: records }) };
  const timeouts = new Map();
  const store = new RecordStore({
    getValue: (key, fallback) => values[key] ?? fallback,
    setValue: (key, value) => {
      values[key] = value;
    },
    remote,
    timers: {
      now: () => NOW_MS,
      setTimeout: (fn) => {
        timeouts.set(fn, fn);
        return fn;
      },
      clearTimeout: (id) => timeouts.delete(id),
    },
    adapter: topicAdapter,
  });
  return { store, values, timeouts };
}

/** Silence the expected errors of a test and return their messages. */
function quietErrors(t) {
  return t.mock.method(console, 'error', () => {}).mock;
}

test('two saves from stale maps keep both topics', () => {
  const { store, values } = setup();
  store.save({ aa: record('aa') });
  const merged = store.save({ bb: record('bb') });
  assert.deepEqual(merged, { aa: record('aa'), bb: record('bb') });
  assert.deepEqual(store.load(), merged);
  assert.deepEqual(JSON.parse(values[GM_KEY]), { version: 1, topics: merged });
});

test('a saved topic is pushed, and a sync brings in and pushes what differs', async () => {
  const remote = fakeRemote([record('cc')]);
  const { store } = setup({ records: { aa: record('aa') }, remote });
  store.save({ bb: record('bb') });
  await store.pushPending();
  assert.deepEqual(Object.keys(remote.table).sort(), ['bb', 'cc']);

  const merged = await store.syncRemote();
  assert.deepEqual(Object.keys(merged).sort(), ['aa', 'bb', 'cc']);
  assert.deepEqual(remote.table, merged);
  assert.match(remote.execs.at(-1), /^DELETE topicwatch WHERE/);

  // Nothing differs any more
  remote.execs.length = 0;
  await store.syncRemote();
  assert.equal(remote.execs.length, 1);
});

test("pull picks up another device's reportedAt", async () => {
  const remote = fakeRemote([withPost('aa', NOW), record('cc')]);
  const { store } = setup({ records: { aa: withPost('aa', null), bb: record('bb') }, remote });
  const merged = await store.pull(['aa']);
  assert.deepEqual(remote.queries, ['SELECT * FROM topicwatch:`aa`;']);
  assert.equal(merged.aa.posts[0].reportedAt, NOW);
  assert.deepEqual(Object.keys(merged), ['aa', 'bb']);
  assert.deepEqual(store.load(), merged);
  assert.deepEqual(remote.execs, ['DEFINE TABLE IF NOT EXISTS topicwatch;']);
});

test('pull keeps what another tab saved while it was reading', async () => {
  const remote = fakeRemote([withPost('aa', NOW)]);
  const { store } = setup({ records: { aa: withPost('aa', null) }, remote });
  const pulling = store.pull(['aa']);
  store.save({ bb: record('bb') });
  assert.deepEqual(Object.keys(await pulling).sort(), ['aa', 'bb']);
});

test('a failed pull returns null, leaves local data alone and keeps the remote on', async (t) => {
  const errors = quietErrors(t);
  const remote = fakeRemote([withPost('aa', NOW)]);
  const { store, values } = setup({ records: { aa: withPost('aa', null) }, remote });
  const before = values[GM_KEY];
  const { queryAll } = remote;
  remote.queryAll = async () => {
    throw new Error('remote down');
  };
  assert.equal(await store.pull(['aa']), null);
  assert.equal(values[GM_KEY], before);
  assert.equal(store.remoteFailed, false);
  assert.equal(errors.callCount(), 1);

  remote.queryAll = queryAll;
  assert.equal((await store.pull(['aa'])).aa.posts[0].reportedAt, NOW);
});

test('pull returns null with the remote off or no valid id', async () => {
  assert.equal(await setup().store.pull(['aa']), null);
  const remote = fakeRemote();
  assert.equal(await setup({ remote }).store.pull(['a-b']), null);
  assert.equal(await setup({ remote }).store.pull([]), null);
  assert.equal(await setup({ remote: { ...remote, enabled: false } }).store.pull(['aa']), null);
  assert.deepEqual(remote.queries, []);
});

test('pull returns null while syncRemote is in flight', async () => {
  const remote = fakeRemote([record('aa')]);
  const { store } = setup({ remote });
  const syncing = store.syncRemote();
  assert.equal(await store.pull(['aa']), null);
  await syncing;
  assert.deepEqual(remote.queries, ['SELECT * FROM topicwatch;']);
  assert.ok(await store.pull(['aa']));
});

for (const id of ['constructor', 'toString', 'valueOf']) {
  test(`a topic with the id "${id}" is stored and synced like any other`, async (t) => {
    const errors = quietErrors(t);
    // From the remote, beside a normal topic
    const remote = fakeRemote([withPost(id, NOW), withPost('aa', NOW)]);
    const { store } = setup({ records: { bb: record('bb') }, remote });
    assert.deepEqual(Object.keys(await store.syncRemote()).sort(), ['aa', 'bb', id].sort());
    assert.deepEqual(Object.keys(remote.table).sort(), ['aa', 'bb', id].sort());

    // Saved here, then pushed to a remote that lacks it
    const remote2 = fakeRemote();
    const { store: store2 } = setup({ remote: remote2 });
    store2.save({ [id]: withPost(id, null), aa: withPost('aa', null) });
    assert.deepEqual([...store2.pending].sort(), ['aa', id].sort());
    await store2.pushPending();
    assert.deepEqual(remote2.table[id], withPost(id, null));
    assert.deepEqual(remote2.table.aa, withPost('aa', null));

    // Pulled by a device that lacks it
    const { store: store3 } = setup({ remote: remote2 });
    assert.deepEqual(await store3.pull([id]), { [id]: withPost(id, null) });
    assert.equal(errors.callCount(), 0);
  });
}

test('an old tombstone with the id "constructor" is pruned without queuing a push', () => {
  const removedAt = '2026-10-01T00:00:00.000Z';
  const records = { constructor: record('constructor', { watchedAt: removedAt, removedAt }) };
  const { store } = setup({ records, remote: fakeRemote() });
  assert.deepEqual(Object.keys(store.save({ aa: record('aa') })), ['aa']);
  assert.deepEqual([...store.pending], ['aa']);
});

test('a stored topic without known or posts does not block the sync', async () => {
  const { known, posts, ...broken } = record('aa');
  assert.deepEqual([known, posts], [[], []]);
  const remote = fakeRemote([withPost('aa', NOW), record('bb')]);
  const { store } = setup({ records: { aa: broken }, remote });
  const merged = await store.syncRemote();
  assert.deepEqual(Object.keys(merged).sort(), ['aa', 'bb']);
  assert.deepEqual(merged.aa.posts, withPost('aa', NOW).posts);
});
