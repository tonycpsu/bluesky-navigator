/* global setImmediate */
import test from 'node:test';
import assert from 'node:assert/strict';
import { CollectionStore } from '../../src/topics/CollectionStore.js';
import { pruneCollection } from '../../src/topics/topicCollection.js';
import { FakeIndexedDb, fakeChannels } from './fakeIndexedDb.mjs';

const DB = 'bsky-nav-topics';
const STORE = 'topics';
const NOW = Date.parse('2026-12-23T12:00:00.000Z');

const post = (id, at = NOW) => ({
  uri: `at://did:plc:bob/app.bsky.feed.post/${id}`,
  quote: null,
  links: [],
  at,
});
const topic = (topicId, overrides = {}) => ({
  topicId,
  name: `Topic ${topicId}`,
  description: '',
  category: '',
  rank: 1,
  listedAt: NOW,
  updatedAt: NOW,
  readAt: NOW,
  posts: [],
  ...overrides,
});
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function settle() {
  for (let i = 0; i < 20; i++) await tick();
}
const idsOf = (topics) => topics.map((t) => t.topicId).sort();
const postIdsOf = (t) => t.posts.map((p) => p.uri.split('/').pop());

/** Collects console warnings instead of printing them. */
function catchWarnings(t) {
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args));
  return warnings;
}

/** Timers that fire only when told to. */
function manualTimers() {
  const pending = new Map();
  let lastId = 0;
  let nowMs = NOW;
  return {
    pending,
    now: () => nowMs,
    advance: (ms) => (nowMs += ms),
    setTimeout(fn, ms) {
      pending.set(++lastId, { fn, ms });
      return lastId;
    },
    clearTimeout: (id) => pending.delete(id),
    fire() {
      const due = [...pending.values()];
      pending.clear();
      for (const { fn } of due) fn();
    },
  };
}

function setup(t, options = {}) {
  const indexedDB = new FakeIndexedDb();
  const newChannel = fakeChannels();
  const warnings = catchWarnings(t);
  const newStore = (more) =>
    new CollectionStore({ indexedDB, channel: newChannel(), ...options, ...more });
  return { indexedDB, warnings, newStore, stored: () => indexedDB.stored(DB, STORE) };
}

test('nothing is opened until the store is used', async (t) => {
  const { indexedDB, newStore } = setup(t);
  const store = newStore();
  store.onChange(() => {});
  store.close();
  await settle();
  assert.equal(indexedDB.opens, 0);
});

test('put saves topics that another store loads', async (t) => {
  const { indexedDB, warnings, newStore } = setup(t);
  assert.deepEqual(await newStore().load(), []);
  await newStore().put([topic('a', { posts: [post('1')] }), topic('b')]);
  assert.deepEqual(await newStore().load(), [topic('a', { posts: [post('1')] }), topic('b')]);
  assert.deepEqual([...indexedDB.databases.keys()], [DB]);
  assert.deepEqual(warnings, []);
});

test('put writes only the topics given, and nothing for none', async (t) => {
  const { indexedDB, newStore, stored } = setup(t);
  const store = newStore();
  await store.put([topic('a'), topic('b')]);
  indexedDB.writes.length = 0;
  await store.put([topic('b', { rank: 5 })]);
  assert.equal(indexedDB.writes.length, 1);
  assert.deepEqual([stored().a.rank, stored().b.rank], [1, 5]);
  await store.put([]);
  await store.remove([]);
  assert.equal(indexedDB.writes.length, 1);
});

test('two stores writing at once keep the topics and posts of both', async (t) => {
  const { indexedDB, newStore, stored } = setup(t);
  const one = newStore();
  const two = newStore();
  await Promise.all([one.load(), two.load()]);
  indexedDB.writes.length = 0;
  await Promise.all([
    one.put([topic('a'), topic('both', { readAt: NOW + 5, posts: [post('1', NOW)] })]),
    two.put([topic('b'), topic('both', { listedAt: NOW + 9, posts: [post('2', NOW + 1)] })]),
  ]);
  assert.deepEqual(Object.keys(stored()).sort(), ['a', 'b', 'both']);
  assert.deepEqual(postIdsOf(stored().both), ['2', '1']);
  assert.deepEqual([stored().both.listedAt, stored().both.readAt], [NOW + 9, NOW + 5]);
  assert.equal(new Set(indexedDB.writes).size, 2, 'one transaction for each put');
});

test('remove and clear delete topics', async (t) => {
  const { newStore, stored } = setup(t);
  const store = newStore();
  await store.put([topic('a'), topic('b'), topic('c')]);
  await store.remove(['a', 'unknown']);
  assert.deepEqual(Object.keys(stored()).sort(), ['b', 'c']);
  await store.clear();
  assert.deepEqual(stored(), {});
  assert.deepEqual(await store.load(), []);
});

test('remove and clear spare the topics to keep, asked for once they run', async (t) => {
  const { indexedDB, newStore, stored } = setup(t);
  const [store, other] = [newStore(), newStore()];
  const heard = [];
  other.onChange((ids) => heard.push(ids));
  await store.put(['a', 'b', 'c', 'd'].map((id) => topic(id)));
  let kept = new Set();
  const except = () => kept;
  const letGo = indexedDB.hold(DB);
  const removing = store.remove(['a', 'b'], { except });
  await settle();
  kept = new Set(['a']);
  letGo();
  await removing;
  assert.deepEqual(Object.keys(stored()), ['a', 'c', 'd']);
  kept = new Set(['c', 'unknown']);
  await store.clear({ except });
  await settle();
  assert.deepEqual(Object.keys(stored()), ['c']);
  assert.deepEqual(heard, [['a', 'b', 'c', 'd'], ['b'], ['a', 'd']]);
});

test('remove and clear spare those topics in memory too', async (t) => {
  const { newStore } = setup(t, { indexedDB: null });
  const store = newStore();
  await store.put(['a', 'b', 'c', 'd'].map((id) => topic(id)));
  await store.remove(['a', 'b'], { except: () => new Set(['a']) });
  assert.deepEqual(idsOf(await store.load()), ['a', 'c', 'd']);
  await store.clear({ except: () => new Set(['c']) });
  assert.deepEqual(idsOf(await store.load()), ['c']);
});

test('a change is told to the other stores with its topic ids, not to its own', async (t) => {
  const { newStore } = setup(t);
  const one = newStore();
  const two = newStore();
  const heard = { one: [], two: [] };
  one.onChange((ids) => heard.one.push(ids));
  const stop = two.onChange((ids) => heard.two.push(ids));
  await one.put([topic('a'), topic('b')]);
  await one.remove(['a']);
  await one.clear();
  await settle();
  assert.deepEqual(heard, { one: [], two: [['a', 'b'], ['a'], ['b']] });
  stop();
  await one.put([topic('c')]);
  await settle();
  assert.equal(heard.two.length, 3);
});

test('messages in another form are ignored', async (t) => {
  const newChannel = fakeChannels();
  const { newStore } = setup(t);
  const store = newStore({ channel: newChannel() });
  const heard = [];
  store.onChange((ids) => heard.push(ids));
  const stranger = newChannel();
  for (const data of [null, 'a', { changedIds: 'a' }, { changedIds: [1] }]) {
    stranger.postMessage(data);
  }
  await settle();
  assert.deepEqual(heard, []);
});

test('without a channel the store still saves', async (t) => {
  const { warnings, newStore, stored } = setup(t);
  const store = newStore({ channel: null });
  store.onChange(() => {});
  await store.put([topic('a')]);
  store.close();
  assert.deepEqual(Object.keys(stored()), ['a']);
  assert.deepEqual(warnings, []);
});

/** Use a store whose database can't be used: it must work, from memory, after one warning. */
async function assertWorksInMemory(store, warnings) {
  await store.put([topic('x', { posts: [post('1')] }), topic('y')]);
  await store.put([topic('x', { posts: [post('2', NOW + 1)] })]);
  await store.remove(['y']);
  const loaded = await store.load();
  assert.deepEqual(postIdsOf(loaded.find((t) => t.topicId === 'x')), ['2', '1']);
  assert.equal(idsOf(loaded).includes('y'), false);
  assert.equal(warnings.length, 1);
}

test('without IndexedDB the store works in memory', async (t) => {
  const { warnings, newStore } = setup(t);
  await assertWorksInMemory(newStore({ indexedDB: null }), warnings);
});

test('with an open that throws the store works in memory', async (t) => {
  const { warnings, newStore } = setup(t);
  const indexedDB = {
    open() {
      throw new Error('SecurityError');
    },
  };
  await assertWorksInMemory(newStore({ indexedDB }), warnings);
});

test('with an open that fails the store works in memory and asks once', async (t) => {
  const { indexedDB, warnings, newStore } = setup(t);
  indexedDB.failOpens = true;
  await assertWorksInMemory(newStore(), warnings);
  assert.equal(indexedDB.opens, 1);
});

for (const failure of ['failWrites', 'failCommits']) {
  test(`after a write that fails (${failure}) the store works in memory with what it had`, async (t) => {
    const { indexedDB, warnings, newStore, stored } = setup(t);
    await newStore().put([topic('a')]);
    const store = newStore();
    const other = newStore();
    const heard = [];
    other.onChange((ids) => heard.push(ids));
    await store.load();
    await store.put([topic('b')]);
    await settle();
    heard.length = 0;
    indexedDB[failure] = true;
    await assertWorksInMemory(store, warnings);
    assert.deepEqual(idsOf(await store.load()), ['a', 'b', 'x']);
    assert.deepEqual(Object.keys(stored()).sort(), ['a', 'b'], 'the failed write left nothing');
    await settle();
    assert.deepEqual(heard, [], 'changes only in memory are not told');
    await store.clear();
    assert.deepEqual(await store.load(), []);
  });
}

test('puts that fail at the same time are all kept in memory after one warning', async (t) => {
  const { indexedDB, warnings, newStore } = setup(t);
  indexedDB.failWrites = true;
  const store = newStore();
  await Promise.all([store.put([topic('a')]), store.put([topic('b')])]);
  assert.deepEqual(idsOf(await store.load()), ['a', 'b']);
  assert.equal(warnings.length, 1);
});

test('a load running while a put fails does not lose what was put', async (t) => {
  const { indexedDB, newStore } = setup(t);
  await newStore().put([topic('saved')]);
  const store = newStore();
  await store.load();
  indexedDB.failWrites = true;
  await Promise.all([store.put([topic('a')]), store.load()]);
  assert.deepEqual(idsOf(await store.load()), ['a', 'saved']);
});

test('an open that never settles is given up after 5 seconds', async (t) => {
  const timers = manualTimers();
  const { warnings, newStore } = setup(t, { timers });
  const store = newStore({ indexedDB: { open: () => ({}) } });
  let loaded = null;
  const loading = store.load().then((topics) => (loaded = topics));
  await settle();
  assert.equal(loaded, null);
  assert.deepEqual(
    [...timers.pending.values()].map(({ ms }) => ms),
    [5000]
  );
  timers.fire();
  await loading;
  assert.deepEqual(loaded, []);
  await assertWorksInMemory(store, warnings);
});

test('an open that works in time leaves no timer', async (t) => {
  const timers = manualTimers();
  const { newStore } = setup(t, { timers });
  await newStore().load();
  assert.equal(timers.pending.size, 0);
});

test('a blocked open is given up, and a connection that comes late is closed', async (t) => {
  const timers = manualTimers();
  const { indexedDB, warnings, newStore } = setup(t, { timers });
  // An older version, held open by a tab that ignores versionchange
  const old = await new Promise((resolve) => {
    const request = indexedDB.open(DB, 0.5);
    request.onsuccess = () => resolve(request.result);
  });
  const store = newStore();
  const loading = store.load();
  await settle();
  timers.fire();
  assert.deepEqual(await loading, []);
  old.close();
  await settle();
  assert.equal(indexedDB.databases.get(DB).connections.size, 0);
  assert.equal(warnings.length, 1);
});

test('a later version can upgrade while the store is open, which then works in memory', async (t) => {
  const { indexedDB, warnings, newStore, stored } = setup(t);
  const store = newStore();
  await store.put([topic('a')]);
  const upgraded = await new Promise((resolve) => {
    const request = indexedDB.open(DB, 99);
    request.onsuccess = () => resolve(request.result);
  });
  assert.ok(upgraded);
  await store.put([topic('b')]);
  assert.deepEqual(idsOf(await store.load()), ['a', 'b']);
  assert.deepEqual(Object.keys(stored()), ['a']);
  assert.equal(warnings.length, 1);
});

test('a connection the browser closed is opened again', async (t) => {
  const { indexedDB, warnings, newStore, stored } = setup(t);
  const store = newStore();
  await store.put([topic('a')]);
  const [connection] = indexedDB.databases.get(DB).connections;
  connection.close();
  connection.onclose({});
  await store.put([topic('b')]);
  assert.deepEqual(Object.keys(stored()).sort(), ['a', 'b']);
  assert.deepEqual(warnings, []);
});

test('close lets the database go, and later calls do not open it again', async (t) => {
  const { indexedDB, warnings, newStore, stored } = setup(t);
  const store = newStore();
  await store.load();
  const heard = [];
  store.onChange((ids) => heard.push(ids));
  store.close();
  store.close();
  await settle();
  assert.equal(indexedDB.databases.get(DB).connections.size, 0);
  await store.put([topic('late')]);
  await newStore().put([topic('a')]);
  await settle();
  assert.deepEqual(Object.keys(stored()), ['a']);
  assert.deepEqual(heard, []);
  assert.equal(indexedDB.opens, 2);
  assert.deepEqual(warnings, []);
});

test('close during an open leaves no connection behind', async (t) => {
  const { indexedDB, warnings, newStore } = setup(t);
  const store = newStore();
  const loading = store.load();
  // The fake answers in a later task, so the open is still running after these
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(indexedDB.opens, 1);
  store.close();
  assert.deepEqual(await loading, []);
  await settle();
  assert.equal(indexedDB.databases.get(DB).connections.size, 0);
  assert.deepEqual(warnings, []);
});

const BAD_RECORDS = {
  'only an id': { topicId: 'bad' },
  'posts that are not a list': topic('bad', { posts: {} }),
  'a missing time': topic('bad', { updatedAt: undefined }),
  'a time that is not a number': topic('bad', { listedAt: NaN }),
  'a time in another format': topic('bad', { readAt: '2026-12-23T12:00:00.000Z' }),
  'a name that is not text': topic('bad', { name: null }),
  'the id of another topic': topic('other'),
  'no record at all': null,
};

for (const [what, record] of Object.entries(BAD_RECORDS)) {
  test(`a stored record with ${what} is skipped by load and replaced by put`, async (t) => {
    const { indexedDB, warnings, newStore, stored } = setup(t);
    await newStore().put([topic('good', { posts: [post('1')] })]);
    indexedDB.setStored(DB, STORE, 'bad', record);

    const store = newStore();
    const loaded = await store.load();
    assert.ok(loaded.some((x) => x.topicId === 'good'));
    assert.equal(
      loaded.some((x) => x.topicId === 'bad'),
      false
    );
    assert.doesNotThrow(() => pruneCollection(loaded, NOW));

    await store.put([
      topic('bad', { posts: [post('new')] }),
      topic('good', { posts: [post('2', NOW + 1)] }),
    ]);
    assert.deepEqual(stored().bad, topic('bad', { posts: [post('new')] }));
    assert.deepEqual(postIdsOf(stored().good), ['2', '1']);
    assert.deepEqual(warnings, []);
  });
}

test('malformed posts of a stored topic are left out and the rest kept', async (t) => {
  const { indexedDB, warnings, newStore } = setup(t);
  await newStore().put([topic('good')]);
  const posts = [
    null,
    'text',
    { ...post('noUri'), uri: undefined },
    { ...post('noTime'), at: undefined },
    { ...post('nanTime'), at: NaN },
    { ...post('badLinks'), links: 'x.test/a' },
    { ...post('badLink'), links: [1] },
    { ...post('badQuote'), quote: {} },
    post('fine'),
  ];
  indexedDB.setStored(DB, STORE, 'mixed', topic('mixed', { posts }));
  const loaded = await newStore().load();
  assert.deepEqual(postIdsOf(loaded.find((x) => x.topicId === 'mixed')), ['fine']);
  await newStore().put([topic('mixed', { posts: [post('new', NOW + 1)] })]);
  assert.deepEqual(postIdsOf(indexedDB.stored(DB, STORE).mixed), ['new', 'fine']);
  assert.deepEqual(warnings, []);
});

test('a malformed topic given to put is left out and the others saved', async (t) => {
  const { warnings, newStore, stored } = setup(t);
  await newStore().put([{ topicId: 'bad' }, null, topic('good')]);
  assert.deepEqual(Object.keys(stored()), ['good']);
  assert.deepEqual(warnings, []);
});

test('no call rejects when a write fails beside a bad record', async (t) => {
  const { indexedDB, warnings, newStore } = setup(t);
  await newStore().put([topic('good')]);
  indexedDB.setStored(DB, STORE, 'bad', { topicId: 'bad' });
  const store = newStore();
  await store.load();
  indexedDB.failWrites = true;
  await Promise.all([store.put([topic('bad'), topic('new')]), store.load(), store.remove(['new'])]);
  assert.deepEqual(idsOf(await store.load()), ['bad', 'good']);
  assert.equal(warnings.length, 1);
});

for (const [name, drop] of [
  ['removed', (store) => store.remove(['a'])],
  ['cleared', (store) => store.clear()],
]) {
  test(`a late load does not bring back topics ${name} after a fallback`, async (t) => {
    const { indexedDB, newStore } = setup(t);
    await newStore().put([topic('a')]);
    const store = newStore();
    await store.load();
    indexedDB.failWrites = true;
    const failing = store.put([topic('x')]);
    const loading = store.load();
    const dropping = drop(store);
    await Promise.all([failing, loading, dropping]);
    await settle();
    assert.equal(idsOf(await store.load()).includes('a'), false);
  });

  test(`topics ${name} by the call that fails stay away when a load is waiting`, async (t) => {
    const { indexedDB, newStore } = setup(t);
    await newStore().put([topic('a')]);
    const store = newStore();
    await store.load();
    indexedDB.failWrites = true;
    const [, loaded] = await Promise.all([drop(store), store.load()]);
    assert.deepEqual(loaded, []);
    assert.deepEqual(await store.load(), []);
  });
}

test('a listener that throws does not stop the others', async (t) => {
  const { warnings, newStore } = setup(t);
  const store = newStore();
  const heard = [];
  store.onChange(() => {
    throw new Error('broken');
  });
  store.onChange((ids) => heard.push(ids));
  await newStore().put([topic('a')]);
  await settle();
  assert.deepEqual(heard, [['a']]);
  assert.equal(warnings.length, 1);
});

/** A connection to a fake database with one saved topic, `a`. */
async function fakeConnection() {
  const indexedDB = new FakeIndexedDb();
  const db = await new Promise((resolve) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
  });
  indexedDB.setStored(DB, STORE, 'a', topic('a'));
  return { db, stored: () => indexedDB.stored(DB, STORE) };
}

test('the fake rolls back and aborts when a handler throws', async () => {
  const { db, stored } = await fakeConnection();
  const transaction = db.transaction(STORE, 'readwrite');
  const events = [];
  transaction.oncomplete = () => events.push('complete');
  transaction.onabort = () => events.push(transaction.error.name);
  transaction.objectStore(STORE).put(topic('b')).onsuccess = () => {
    throw new Error('in the handler');
  };
  await settle();
  assert.deepEqual(events, ['AbortError']);
  assert.deepEqual(Object.keys(stored()), ['a']);
});

test('the fake takes requests only in its creating task and its callbacks', async () => {
  const { db, stored } = await fakeConnection();
  const inactive = { name: 'TransactionInactiveError' };

  const early = db.transaction(STORE, 'readwrite').objectStore(STORE);
  await Promise.resolve();
  early.put(topic('microtask')).onsuccess = async () => {
    await Promise.resolve();
    early.put(topic('callback'));
    await tick();
    assert.throws(() => early.put(topic('late')), inactive);
  };
  await settle();
  assert.deepEqual(Object.keys(stored()).sort(), ['a', 'callback', 'microtask']);

  const idle = db.transaction(STORE, 'readwrite').objectStore(STORE);
  await tick();
  assert.throws(() => idle.put(topic('late')), inactive);
});

test('a call still waiting when the store closes does not touch the database', async (t) => {
  const { indexedDB, newStore, stored } = setup(t);
  const store = newStore();
  await store.load();
  const loading = store.load();
  const putting = store.put([topic('late')]);
  await Promise.resolve();
  store.close();
  await Promise.all([loading, putting]);
  await settle();
  assert.deepEqual(stored(), {});
  assert.equal(indexedDB.opens, 1);
});

/** A store that has loaded topic `a`, on a database that then lets no transaction start. */
async function setupHeld(t) {
  const timers = manualTimers();
  const context = setup(t, { timers });
  await context.newStore().put([topic('a')]);
  const store = context.newStore();
  await store.load();
  const letGo = context.indexedDB.hold(DB);
  return { ...context, timers, store, letGo };
}

test('a transaction that never starts is given up after 5 seconds, with the calls behind it', async (t) => {
  const { warnings, timers, store, letGo, stored } = await setupHeld(t);
  let isDone = false;
  const calls = Promise.all([store.put([topic('b')]), store.remove(['a']), store.load()]);
  calls.then(() => (isDone = true));
  await settle();
  assert.equal(isDone, false);
  assert.deepEqual(
    [...timers.pending.values()].map(({ ms }) => ms),
    [5000]
  );
  timers.fire();
  assert.deepEqual(idsOf((await calls)[2]), ['b']);
  assert.equal(warnings.length, 1);
  assert.equal(timers.pending.size, 0);
  letGo();
  await settle();
  assert.deepEqual(Object.keys(stored()), ['a'], 'the transaction was aborted');
  assert.deepEqual(idsOf(await store.load()), ['b']);
});

test('close ends a call whose transaction never starts, and the calls behind it', async (t) => {
  const { indexedDB, warnings, timers, store, letGo, stored } = await setupHeld(t);
  const calls = Promise.all([store.put([topic('b')]), store.put([topic('c')]), store.load()]);
  await settle();
  store.close();
  assert.deepEqual(idsOf((await calls)[2]), ['a', 'b', 'c']);
  assert.equal(timers.pending.size, 0);
  assert.deepEqual(warnings, []);
  letGo();
  await settle();
  assert.deepEqual(Object.keys(stored()), ['a', 'b'], 'only the running put reached the database');
  assert.equal(indexedDB.databases.get(DB).connections.size, 1, 'the first store is still open');
});

test('close ends a wait for the open, and a late connection is closed unused', async (t) => {
  const timers = manualTimers();
  const { indexedDB, warnings, newStore, stored } = setup(t, { timers });
  const old = await new Promise((resolve) => {
    const request = indexedDB.open(DB, 0.5);
    request.onsuccess = () => resolve(request.result);
  });
  const store = newStore();
  const calls = Promise.all([store.put([topic('a')]), store.load()]);
  await settle();
  store.close();
  assert.deepEqual(idsOf((await calls)[1]), ['a']);
  assert.equal(timers.pending.size, 0);
  assert.deepEqual(warnings, []);
  old.close();
  await settle();
  assert.equal(indexedDB.databases.get(DB).connections.size, 0);
  assert.deepEqual(stored(), {});
});

test('no timer is left after calls that work or fail', async (t) => {
  const timers = manualTimers();
  const { indexedDB, newStore } = setup(t, { timers });
  const store = newStore();
  await store.put([topic('a')]);
  await store.load();
  assert.equal(timers.pending.size, 0);
  indexedDB.failWrites = true;
  await store.put([topic('b')]);
  assert.equal(timers.pending.size, 0);
  await newStore({
    indexedDB: {
      open() {
        throw new Error('SecurityError');
      },
    },
  }).load();
  assert.equal(timers.pending.size, 0);
});

test('a minute after a time limit the database is used again and gets the puts it missed', async (t) => {
  const { indexedDB, warnings, timers, store, letGo, stored, newStore } = await setupHeld(t);
  const other = newStore();
  const heard = [];
  other.onChange((ids) => heard.push(...ids));
  const putting = store.put([topic('b', { posts: [post('1')] })]);
  await settle();
  timers.fire();
  await putting;
  letGo();
  await store.remove(['a']);
  await store.put([topic('gone')]);
  await store.remove(['gone']);
  await other.put([topic('b', { posts: [post('2', NOW + 1)] }), topic('others')]);
  heard.length = 0;

  timers.advance(59 * 1000);
  const { opens } = indexedDB;
  assert.deepEqual(idsOf(await store.load()), ['b']);
  assert.equal(indexedDB.opens, opens);

  timers.advance(1000);
  const loaded = await store.load();
  assert.equal(indexedDB.opens, opens + 1);
  assert.deepEqual(idsOf(loaded), ['a', 'b', 'others'], 'the missed removal of a is dropped');
  assert.deepEqual(postIdsOf(loaded.find((x) => x.topicId === 'b')), ['2', '1']);
  assert.deepEqual(Object.keys(stored()).sort(), ['a', 'b', 'others']);
  await settle();
  assert.deepEqual(heard, ['b']);
  await store.put([topic('c')]);
  assert.ok(stored().c);
  assert.equal(warnings.length, 1);
});

for (const [name, drop] of [
  ['removal', (store) => store.remove(['a'])],
  ['clear', (store) => store.clear()],
]) {
  test(`a ${name} the database missed holds in memory, then spares what another tab saved`, async (t) => {
    const { timers, store, letGo, newStore, stored } = await setupHeld(t);
    const dropping = drop(store);
    await settle();
    timers.fire();
    await dropping;
    letGo();
    assert.deepEqual(await store.load(), []);
    const fresh = topic('a', { updatedAt: NOW + 5, posts: [post('fresh')] });
    await newStore().put([fresh]);
    await store.put([topic('b')]);

    timers.advance(60 * 1000);
    assert.deepEqual(await store.load(), [fresh, topic('b')]);
    assert.deepEqual(stored(), { a: fresh, b: topic('b') });
  });
}

test('an old topic whose removal was missed is back after recovery until it is removed again', async (t) => {
  const { timers, store, letGo, stored } = await setupHeld(t);
  const removing = store.remove(['a']);
  await settle();
  timers.fire();
  await removing;
  letGo();
  timers.advance(60 * 1000);
  assert.deepEqual(idsOf(await store.load()), ['a']);
  await store.remove(['a']);
  assert.deepEqual(stored(), {});
  assert.deepEqual(await store.load(), []);
});

test('a database that is still stuck a minute later pauses again and loses nothing', async (t) => {
  const { warnings, timers, store, letGo, stored } = await setupHeld(t);
  for (const id of ['b', 'c']) {
    const putting = store.put([topic(id)]);
    await settle();
    assert.equal(timers.pending.size, 1);
    timers.fire();
    await putting;
    timers.advance(60 * 1000);
  }
  letGo();
  assert.deepEqual(idsOf(await store.load()), ['a', 'b', 'c']);
  assert.deepEqual(Object.keys(stored()).sort(), ['a', 'b', 'c']);
  assert.equal(warnings.length, 1);
});

test('after an open that took too long the database is tried again a minute later', async (t) => {
  const timers = manualTimers();
  const { indexedDB, newStore, stored } = setup(t, { timers });
  const old = await new Promise((resolve) => {
    const request = indexedDB.open(DB, 0.5);
    request.onsuccess = () => resolve(request.result);
  });
  const store = newStore();
  const putting = store.put([topic('a')]);
  await settle();
  timers.fire();
  await putting;
  old.close();
  await settle();
  timers.advance(60 * 1000);
  await store.put([topic('b')]);
  assert.deepEqual(Object.keys(stored()).sort(), ['a', 'b']);
});

test('after a failure that is not a time limit the database is not tried again', async (t) => {
  const timers = manualTimers();
  const { indexedDB, newStore } = setup(t, { timers });
  indexedDB.failOpens = true;
  const store = newStore();
  await store.load();
  timers.advance(60 * 60 * 1000);
  await store.load();
  assert.equal(indexedDB.opens, 1);
});
