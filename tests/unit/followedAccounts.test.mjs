import test from 'node:test';
import assert from 'node:assert/strict';
import { FOLLOWS_GM_KEY, FollowedAccounts } from '../../src/followedAccounts.js';

/**
 * A fake BlueskyAPI logged in as `userDid` whose getMyFollowDids answers `answer()` (a list, or
 * throws). `api.user` can be changed to switch accounts.
 */
function fakeApi(answer, userDid = 'did:me') {
  const api = {
    calls: 0,
    user: userDid,
    async getSessionDid() {
      if (!api.user) throw new Error('Not logged in');
      return api.user;
    },
    async getMyFollowDids() {
      api.calls++;
      return answer();
    },
  };
  return api;
}

/** In-memory storage like GM_getValue / GM_setValue, with `values` to look at. */
function memoryStorage(values = {}) {
  return {
    values,
    get: (key) => values[key] ?? null,
    set: (key, value) => {
      values[key] = value;
    },
  };
}

const stored = (did, dids, fetchedAt) => JSON.stringify({ v: 1, did, dids, fetchedAt });

/** Let pending promise callbacks run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Silence console.warn for a test. */
const quiet = (t) => t.mock.method(console, 'warn', () => {});

test('unknown follows count as not followed', () => {
  const followed = new FollowedAccounts();
  assert.equal(followed.hasList(), false);
  assert.equal(followed.isFollowed('did:a'), false);
  assert.equal(followed.isFollowed(''), false);
});

test('load fetches the follow list once while fresh, and again after the TTL', async () => {
  let now = 0;
  let dids = ['did:a', 'did:b'];
  const api = fakeApi(() => dids);
  const followed = new FollowedAccounts({ now: () => now, ttlMs: 100, storage: null });
  const both = await Promise.all([followed.load(api), followed.load(api)]);
  assert.deepEqual(both, [true, true]);
  assert.equal(api.calls, 1);
  assert.equal(followed.isFollowed('did:a'), true);
  assert.equal(followed.isFollowed('did:c'), false);
  await followed.load(api);
  assert.equal(api.calls, 1);
  now = 100;
  dids = ['did:c'];
  await followed.load(api);
  assert.equal(api.calls, 2);
  assert.equal(followed.isFollowed('did:a'), false);
  assert.equal(followed.isFollowed('did:c'), true);
});

test('a failed load waits before retrying and keeps an older list', async (t) => {
  quiet(t);
  let now = 0;
  let fail = true;
  const api = fakeApi(() => {
    if (fail) throw new Error('Not logged in');
    return ['did:a'];
  });
  const followed = new FollowedAccounts({
    now: () => now,
    ttlMs: 1000,
    retryMs: 10,
    storage: null,
  });
  assert.equal(await followed.load(api), false);
  assert.equal(await followed.load(api), false);
  assert.equal(api.calls, 1);
  now = 10;
  fail = false;
  assert.equal(await followed.load(api), true);
  assert.equal(followed.isFollowed('did:a'), true);
  // A failed refresh keeps the copy it has
  now = 2000;
  fail = true;
  assert.equal(await followed.load(api), true);
  assert.equal(followed.isFollowed('did:a'), true);
});

test('load without an API resolves false without throwing', async () => {
  assert.equal(await new FollowedAccounts({ storage: null }).load(null), false);
});

test('load without a login resolves false and waits before retrying', async (t) => {
  quiet(t);
  const api = fakeApi(() => ['did:a'], null);
  const followed = new FollowedAccounts({ storage: null });
  assert.equal(await followed.load(api), false);
  assert.equal(await followed.load(api), false);
  assert.equal(api.calls, 0);
});

test('setFollowed records the script’s own follows and unfollows', () => {
  const followed = new FollowedAccounts({ storage: null });
  followed.setFollowed('did:a', true);
  assert.equal(followed.isFollowed('did:a'), true);
  followed.setFollowed('did:a', false);
  assert.equal(followed.isFollowed('did:a'), false);
});

test('a fetched list is stored with the user and the time', async () => {
  const storage = memoryStorage();
  const followed = new FollowedAccounts({ now: () => 500, storage });
  await followed.load(fakeApi(() => ['did:a']));
  assert.deepEqual(JSON.parse(storage.values[FOLLOWS_GM_KEY]), {
    v: 1,
    did: 'did:me',
    dids: ['did:a'],
    fetchedAt: 500,
  });
});

test('a fresh stored copy is used without asking the API', async () => {
  const storage = memoryStorage({ [FOLLOWS_GM_KEY]: stored('did:me', ['did:a'], 950) });
  const api = fakeApi(() => ['did:b']);
  const followed = new FollowedAccounts({ now: () => 1000, ttlMs: 100, storage });
  assert.equal(await followed.load(api), true);
  assert.equal(followed.isFollowed('did:a'), true);
  await settle();
  assert.equal(api.calls, 0);
});

test('a stale stored copy is used at once and refreshed once in the background', async () => {
  const storage = memoryStorage({ [FOLLOWS_GM_KEY]: stored('did:me', ['did:a'], 800) });
  let release;
  const api = fakeApi(() => new Promise((resolve) => (release = () => resolve(['did:b']))));
  const followed = new FollowedAccounts({ now: () => 1000, ttlMs: 100, storage });
  assert.equal(await followed.load(api), true);
  // The old copy answers while the refresh is out
  assert.equal(followed.isFollowed('did:a'), true);
  assert.equal(await followed.load(api), true);
  await settle();
  assert.equal(api.calls, 1);
  release();
  await settle();
  assert.equal(followed.isFollowed('did:a'), false);
  assert.equal(followed.isFollowed('did:b'), true);
  assert.deepEqual(JSON.parse(storage.values[FOLLOWS_GM_KEY]).dids, ['did:b']);
  assert.equal(JSON.parse(storage.values[FOLLOWS_GM_KEY]).fetchedAt, 1000);
});

test('a failed background refresh keeps the stale stored copy and waits to retry', async (t) => {
  quiet(t);
  let now = 1000;
  const storage = memoryStorage({ [FOLLOWS_GM_KEY]: stored('did:me', ['did:a'], 800) });
  const api = fakeApi(() => {
    throw new Error('rate limited');
  });
  const followed = new FollowedAccounts({ now: () => now, ttlMs: 100, retryMs: 10, storage });
  assert.equal(await followed.load(api), true);
  await settle();
  assert.equal(followed.isFollowed('did:a'), true);
  assert.equal(await followed.load(api), true);
  assert.equal(api.calls, 1);
  now = 1010;
  await followed.load(api);
  await settle();
  assert.equal(api.calls, 2);
});

test("another account's stored list isn't used", async () => {
  const storage = memoryStorage({ [FOLLOWS_GM_KEY]: stored('did:other', ['did:a'], 990) });
  const api = fakeApi(() => ['did:b']);
  const followed = new FollowedAccounts({ now: () => 1000, ttlMs: 100, storage });
  assert.equal(await followed.load(api), true);
  assert.equal(api.calls, 1);
  assert.equal(followed.isFollowed('did:a'), false);
  assert.equal(followed.isFollowed('did:b'), true);
  assert.equal(JSON.parse(storage.values[FOLLOWS_GM_KEY]).did, 'did:me');
});

test('switching accounts drops the old list', async () => {
  let now = 0;
  const api = fakeApi(() => (api.user === 'did:me' ? ['did:a'] : ['did:b']));
  const followed = new FollowedAccounts({ now: () => now, ttlMs: 100, storage: memoryStorage() });
  await followed.load(api);
  assert.equal(followed.isFollowed('did:a'), true);
  now = 100;
  api.user = 'did:other';
  await followed.load(api);
  assert.equal(followed.isFollowed('did:a'), false);
  assert.equal(followed.isFollowed('did:b'), true);
});

test('a corrupt, malformed or oversized stored value is ignored and the list fetched', async () => {
  const values = [
    'not json',
    'null',
    '[]',
    JSON.stringify({ v: 2, did: 'did:me', dids: ['did:a'], fetchedAt: 990 }),
    JSON.stringify({ v: 1, did: 'did:me', dids: 'did:a', fetchedAt: 990 }),
    JSON.stringify({ v: 1, did: 'did:me', dids: [42], fetchedAt: 990 }),
    JSON.stringify({ v: 1, did: 'did:me', dids: ['did:a'] }),
    // From the future
    JSON.stringify({ v: 1, did: 'did:me', dids: ['did:a'], fetchedAt: 5000 }),
    stored('did:me', ['did:a', 'did:x', 'did:y'], 990),
    stored('did:me', ['did:a'], 990) + ' '.repeat(100),
  ];
  for (const value of values) {
    const storage = memoryStorage({ [FOLLOWS_GM_KEY]: value });
    const api = fakeApi(() => ['did:b']);
    const followed = new FollowedAccounts({
      now: () => 1000,
      ttlMs: 100,
      storage,
      maxDids: 2,
      maxStoredChars: 100,
    });
    assert.equal(await followed.load(api), true, value);
    assert.equal(api.calls, 1, value);
    assert.equal(followed.isFollowed('did:a'), false, value);
    assert.equal(followed.isFollowed('did:b'), true, value);
  }
});

test('setFollowed updates the stored copy', async () => {
  const storage = memoryStorage();
  const followed = new FollowedAccounts({ now: () => 500, storage });
  await followed.load(fakeApi(() => ['did:a']));
  followed.setFollowed('did:b', true);
  followed.setFollowed('did:a', false);
  const saved = JSON.parse(storage.values[FOLLOWS_GM_KEY]);
  assert.deepEqual(saved.dids, ['did:b']);
  assert.equal(saved.fetchedAt, 500);
  // A new page load picks it up without fetching
  const api = fakeApi(() => ['did:c']);
  const next = new FollowedAccounts({ now: () => 510, storage });
  await next.load(api);
  assert.equal(next.isFollowed('did:b'), true);
  assert.equal(api.calls, 0);
});
