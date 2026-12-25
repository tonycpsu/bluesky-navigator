import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createMute, removeMute } from '../../src/topics/topicMutes.js';
import { muteAdapter } from '../../src/topics/topicMuteRemote.js';
import { topicAdapter } from '../../src/topics/topicRemote.js';
import {
  MAX_KNOWN_POSTS,
  MAX_TOPIC_POSTS,
  createTopicWatch,
} from '../../src/topics/topicRecords.js';
import { RecordStore, UPSERT_CHUNK_BYTES } from '../../src/watch/RecordStore.js';
import { WatchStore } from '../../src/watch/WatchStore.js';
import { buildWatchUpsertStatements } from '../../src/watch/watchRemote.js';

const NOW = '2026-12-23T12:00:00.000Z';
const TIMERS = { now: () => Date.parse(NOW), setTimeout: () => 1, clearTimeout: () => {} };

/** An empty remote that logs requests; `fails(query)` makes an exec fail. */
function fakeRemote(fails = () => false) {
  const remote = {
    enabled: true,
    log: [],
    async queryAll(query) {
      remote.log.push(query);
      return [];
    },
    async exec(query) {
      remote.log.push(query);
      if (fails(query)) throw new Error('refused');
    },
    upserts: () => remote.log.filter((q) => q.startsWith('UPSERT')),
  };
  return remote;
}

function storage() {
  const values = {};
  return {
    getValue: (key, fallback) => values[key] ?? fallback,
    setValue: (key, value) => (values[key] = value),
  };
}

const topicStore = (remote) =>
  new RecordStore({ ...storage(), remote, timers: TIMERS, adapter: topicAdapter });

const topic = (topicId, extra = {}) => ({
  ...createTopicWatch({ topicId, name: topicId, category: 'other' }, NOW),
  ...extra,
});

/** A topic whose lists are full, with text in a script of three bytes a character. */
function fullTopic(topicId, textLength = 300) {
  const uri = (i) => `at://did:plc:${'a'.repeat(24)}/app.bsky.feed.post/${topicId}${i}`;
  return topic(topicId, {
    known: Array.from({ length: MAX_KNOWN_POSTS }, (_, i) => ({ uri: uri(i), at: NOW })),
    posts: Array.from({ length: MAX_TOPIC_POSTS }, (_, i) => ({
      uri: uri(i),
      authorDid: `did:plc:${'a'.repeat(24)}`,
      authorHandle: 'someone.bsky.social',
      authorName: 'Someone',
      authorAvatar: `https://cdn.bsky.app/img/avatar/plain/${'a'.repeat(90)}`,
      text: '日'.repeat(textLength),
      indexedAt: NOW,
      likeCount: 1,
      seenAt: null,
      reportedAt: null,
      unfiltered: false,
      hidden: false,
    })),
  });
}

const mapOf = (records) => Object.fromEntries(records.map((r) => [r.topicId ?? r.postId, r]));
const bytesOf = (query) => Buffer.byteLength(query, 'utf8');
const idsIn = (query) => [...query.matchAll(/UPSERT topicwatch:`(\w+)`/g)].map((m) => m[1]);

test('topics at the caps are pushed in requests of at most 500,000 bytes', async () => {
  const remote = fakeRemote();
  const store = topicStore(remote);
  const records = Array.from({ length: 12 }, (_, i) => fullTopic(`t${i}`, 50));
  store.save(mapOf(records));
  await store.pushPending();
  const pushes = remote.upserts();
  assert.deepEqual(
    pushes.flatMap(idsIn),
    records.map((r) => r.topicId)
  );
  for (const push of pushes) assert.ok(bytesOf(push) <= UPSERT_CHUNK_BYTES, `${bytesOf(push)}`);
  // Full, not one record each
  assert.ok(pushes.some((push) => idsIn(push).length > 1));
  // Counted in characters, these would be thought smaller than they are
  assert.ok(pushes.some((push) => push.length < bytesOf(push)));
});

test('a record over the size goes alone', async () => {
  const remote = fakeRemote();
  const store = topicStore(remote);
  store.save(mapOf([topic('a'), topic('b'), fullTopic('big', 1500), topic('c'), topic('d')]));
  await store.pushPending();
  const pushes = remote.upserts();
  assert.deepEqual(pushes.map(idsIn), [['a', 'b'], ['big'], ['c', 'd']]);
  assert.ok(bytesOf(pushes[1]) > UPSERT_CHUNK_BYTES);
});

test('a chunk that fails queues only its own records again', async (t) => {
  t.mock.method(console, 'error', () => {});
  const remote = fakeRemote((query) => idsIn(query).includes('big'));
  const store = topicStore(remote);
  store.save(mapOf([topic('a'), fullTopic('big', 1500), topic('c')]));
  await store.pushPending();
  assert.deepEqual([...store.pending], ['big']);
});

test('thread watches are pushed ten at a time, with no other requests than before', async () => {
  const remote = fakeRemote();
  const store = new WatchStore({ ...storage(), remote, timers: TIMERS });
  const watches = Array.from({ length: 23 }, (_, i) => ({
    postId: `w${i}`,
    watchedAt: NOW,
    updatedAt: NOW,
    lastActivityAt: NOW,
    removedAt: null,
    known: [],
    unseen: [],
  }));
  store.save(mapOf(watches));
  await store.pushPending();
  const { statements } = buildWatchUpsertStatements(watches);
  assert.match(remote.log[0], /^SELECT \* FROM watch:w0, /);
  assert.deepEqual(remote.log.slice(1), [
    statements.slice(0, 10).join(' '),
    statements.slice(10, 20).join(' '),
    statements.slice(20).join(' '),
  ]);

  const fresh = fakeRemote();
  await new WatchStore({ ...storage(), remote: fresh, timers: TIMERS }).syncRemote();
  assert.equal(fresh.log.length, 2);
  assert.equal(fresh.log[0], 'SELECT * FROM watch;');
  assert.match(fresh.log[1], /^DELETE watch WHERE/);
});

const DEFINE = 'DEFINE TABLE IF NOT EXISTS topicwatch;';

test('the topic table is defined once, before the first select', async () => {
  const remote = fakeRemote();
  const store = topicStore(remote);
  await store.syncRemote();
  await store.pull(['a']);
  await Promise.all([store.pull(['b']), store.pull(['c'])]);
  assert.deepEqual(remote.log.slice(0, 2), [DEFINE, 'SELECT * FROM topicwatch;']);
  assert.equal(remote.log.filter((q) => q === DEFINE).length, 1);
});

test('a table that cannot be defined is logged, and the select still runs', async (t) => {
  const errors = t.mock.method(console, 'error', () => {}).mock;
  const remote = fakeRemote((query) => query === DEFINE);
  const store = topicStore(remote);
  assert.deepEqual(await store.syncRemote(), {});
  assert.equal(errors.callCount(), 1);
  assert.equal(store.remoteFailed, false);
  assert.equal(remote.log[1], 'SELECT * FROM topicwatch;');
});

const MUTE_REQUESTS = ['DEFINE TABLE IF NOT EXISTS topicmute;', 'SELECT * FROM topicmute;'];
const DAY = 24 * 60 * 60 * 1000;

/** A store of muted topics whose remote table holds these rows. */
function muteStore(rows = []) {
  const remote = fakeRemote();
  const { queryAll } = remote;
  remote.queryAll = async (query) => {
    await queryAll(query);
    return rows;
  };
  const { getValue, setValue } = storage();
  const writes = [];
  const store = new RecordStore({
    getValue,
    setValue: (key, value) => {
      writes.push(key);
      setValue(key, value);
    },
    remote,
    timers: TIMERS,
    adapter: muteAdapter,
  });
  return { store, remote, writes };
}

/** A mute removed this long ago. */
function removedMute(topicId, agoMs) {
  const at = new Date(Date.parse(NOW) - agoMs).toISOString();
  return removeMute(createMute({ topicId, name: topicId }, at), at);
}

test('the mutes table is cleaned up only if an old enough tombstone was read', async () => {
  const live = createMute({ topicId: 'live', name: 'live' }, NOW);
  for (const [rows, isCleaned] of [
    [[], false],
    [[live, removedMute('recent', 30 * DAY)], false],
    [[live, removedMute('old', 30 * DAY + 1)], true],
  ]) {
    const { store, remote } = muteStore(rows);
    await store.syncRemote();
    assert.deepEqual(remote.log.slice(0, 2), MUTE_REQUESTS);
    const others = remote.log.slice(2);
    assert.equal(others.length, isCleaned ? 1 : 0);
    if (isCleaned) assert.match(others[0], /^DELETE topicmute WHERE/);
  }
});

test('an empty map is written only over a stored one', async () => {
  const { store, writes } = muteStore();
  assert.deepEqual(await store.syncRemote(), {});
  assert.deepEqual(writes, []);

  const old = removedMute('old', 31 * DAY);
  const { getValue, setValue } = store;
  setValue(muteAdapter.gmKey, JSON.stringify({ version: 1, mutes: { old } }));
  await store.syncRemote();
  assert.deepEqual(JSON.parse(getValue(muteAdapter.gmKey)), { version: 1, mutes: {} });
});
