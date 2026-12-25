import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_MUTES,
  canAddMute,
  createMute,
  isMuted,
  liveMutes,
  mergeMute,
  mergeMuteMaps,
  noteMuteRead,
  pruneMutes,
  removeMute,
} from '../../src/topics/topicMutes.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-12-20T12:00:00.000Z');

const iso = (ms) => new Date(ms).toISOString();
const trend = (topicId, extra = {}) => ({
  topicId,
  name: `Topic ${topicId}`,
  description: 'What it is about',
  category: 'politics',
  rank: 1,
  ...extra,
});
const mutedAt = (ms, topicId = 'a') => createMute(trend(topicId), iso(ms));
const fact = (at) => ({ uri: `at://did:plc:bob/app.bsky.feed.post/${at}`, at });

test('createMute keeps only what a mute needs', () => {
  assert.deepEqual(createMute(trend('a'), iso(T0)), {
    topicId: 'a',
    name: 'Topic a',
    description: 'What it is about',
    category: 'politics',
    mutedAt: iso(T0),
    updatedAt: iso(T0),
    removedAt: null,
    clearedAt: null,
    lastActiveAt: null,
  });
  const { name, description, category } = createMute({ topicId: 'a' }, iso(T0));
  assert.deepEqual([name, description, category], ['', '', '']);
});

test('removeMute leaves a tombstone', () => {
  const record = { ...mutedAt(T0), lastActiveAt: iso(T0), clearedAt: iso(T0 - DAY) };
  const removed = removeMute(record, iso(T0 + HOUR));
  assert.deepEqual(removed, {
    ...mutedAt(T0),
    updatedAt: iso(T0 + HOUR),
    removedAt: iso(T0 + HOUR),
  });
  assert.deepEqual([record, removed, undefined].map(isMuted), [true, false, false]);
});

test('a mute removed on a device whose clock is behind still ends', () => {
  const record = mutedAt(T0);
  const removed = removeMute(record, iso(T0 - DAY));
  assert.equal(removed.removedAt, iso(T0));
  assert.equal(isMuted(mergeMute(record, removed)), false);
});

test('20 topics can be muted, not counting removed ones', () => {
  const ids = Array.from({ length: MAX_MUTES }, (_, i) => `t${i}`);
  const map = Object.fromEntries(ids.map((id) => [id, mutedAt(T0, id)]));
  assert.equal(MAX_MUTES, 20);
  assert.equal(canAddMute(map), false);
  assert.equal(canAddMute({ ...map, t0: removeMute(map.t0, iso(T0)) }), true);
  assert.equal(canAddMute({}), true);
});

test('liveMutes lists the newest first, and equally old ones in a fixed order', () => {
  const mutes = [mutedAt(T0, 'c'), mutedAt(T0 + 1, 'b'), mutedAt(T0, 'a')];
  const removed = removeMute(mutedAt(T0 + 2, 'd'), iso(T0 + 3));
  const map = Object.fromEntries([...mutes, removed].map((r) => [r.topicId, r]));
  assert.deepEqual(
    liveMutes(map).map((r) => r.topicId),
    ['b', 'a', 'c']
  );
});

// Reads of the feed

test('a read moves lastActiveAt to the newest post, never back, and not updatedAt', () => {
  const record = mutedAt(T0);
  const read = noteMuteRead(record, [fact(T0 - HOUR), fact(T0 + HOUR), fact(0)], T0 + DAY);
  assert.deepEqual(read, { ...record, lastActiveAt: iso(T0 + HOUR) });
  assert.equal(noteMuteRead(read, [fact(T0)], T0 + DAY), read);
  assert.equal(noteMuteRead(read, [], T0 + DAY), read);
});

test('posts without a usable time say nothing, and one from the future counts as from now', () => {
  const record = mutedAt(T0);
  assert.equal(noteMuteRead(record, [fact(0), fact(NaN), fact(undefined)], T0 + DAY), record);
  assert.equal(noteMuteRead(record, [fact(8.7e15)], T0 + DAY).lastActiveAt, iso(T0 + DAY));
});

test('a mute ends by a read once the newest post is 7 days old', () => {
  const record = mutedAt(T0);
  const nowMs = T0 + 30 * DAY;
  const kept = noteMuteRead(record, [fact(nowMs - 7 * DAY + 1)], nowMs);
  assert.equal(isMuted(kept), true);
  const ended = noteMuteRead(record, [fact(nowMs - 7 * DAY)], nowMs);
  assert.deepEqual(ended, removeMute(record, iso(nowMs)));
});

test('the 7 days count from the mute at the earliest', () => {
  const record = mutedAt(T0);
  const old = [fact(T0 - 20 * DAY)];
  assert.equal(isMuted(noteMuteRead(record, old, T0 + 7 * DAY - 1)), true);
  assert.equal(isMuted(noteMuteRead(record, old, T0 + 7 * DAY)), false);
});

test('a read of a feed that is gone counts from the last post known', () => {
  const record = { ...mutedAt(T0), lastActiveAt: iso(T0 + 5 * DAY) };
  assert.equal(noteMuteRead(record, [], T0 + 12 * DAY - 1), record);
  assert.equal(isMuted(noteMuteRead(record, [], T0 + 12 * DAY)), false);
});

test('a partial read ends nothing, but its posts count', () => {
  const record = mutedAt(T0);
  const nowMs = T0 + 30 * DAY;
  assert.equal(noteMuteRead(record, [], nowMs, { partial: true }), record);
  const read = noteMuteRead(record, [fact(T0 + DAY)], nowMs, { partial: true });
  assert.deepEqual(read, { ...record, lastActiveAt: iso(T0 + DAY) });
});

test('a read leaves a topic that is not muted as it is', () => {
  const removed = removeMute(mutedAt(T0), iso(T0));
  assert.equal(noteMuteRead(removed, [fact(T0 + DAY)], T0 + 30 * DAY), removed);
  assert.equal(noteMuteRead(undefined, [], T0), undefined);
});

// Merging

test('a mute made after a removal survives the tombstone, and remembers it', () => {
  const first = mutedAt(T0);
  const removed = removeMute(first, iso(T0 + HOUR));
  const again = mutedAt(T0 + 2 * HOUR);
  const merged = mergeMute(removed, again);
  assert.deepEqual(merged, { ...again, clearedAt: iso(T0 + HOUR) });
  // The old copy of a device that was offline
  assert.deepEqual(mergeMute(merged, first), merged);
});

test('a removed mute is not brought back by an old copy, however recently read', () => {
  const first = mutedAt(T0);
  const removed = removeMute(first, iso(T0 + HOUR));
  const stale = { ...first, lastActiveAt: iso(T0 + DAY) };
  assert.deepEqual(mergeMute(stale, removed), removed);
});

test('two live copies keep the later times', () => {
  const a = { ...mutedAt(T0), lastActiveAt: iso(T0 + DAY) };
  const b = { ...mutedAt(T0 + HOUR), name: 'Renamed', lastActiveAt: iso(T0 + HOUR) };
  assert.deepEqual(mergeMute(a, b), { ...b, lastActiveAt: iso(T0 + DAY) });
});

test('merging is commutative and idempotent', () => {
  const removed = removeMute(mutedAt(T0), iso(T0 + HOUR));
  const copies = [
    mutedAt(T0),
    { ...mutedAt(T0), name: 'Other', description: '', category: 'sports' },
    { ...mutedAt(T0), lastActiveAt: iso(T0 + DAY) },
    removed,
    removeMute(createMute(trend('a', { name: 'Other' }), iso(T0)), iso(T0 + HOUR)),
    removeMute(mutedAt(T0 + 2 * HOUR), iso(T0 + 3 * HOUR)),
    mutedAt(T0 + 2 * HOUR),
    mergeMute(removed, mutedAt(T0 + 2 * HOUR)),
    mutedAt(T0 + 4 * HOUR),
  ];
  for (const a of copies) {
    assert.deepEqual(mergeMute(a, a), a);
    assert.deepEqual(mergeMute(a, undefined), a);
    assert.deepEqual(mergeMute(undefined, a), a);
    for (const b of copies) {
      const merged = mergeMute(a, b);
      assert.deepEqual(mergeMute(b, a), merged);
      assert.deepEqual(mergeMute(merged, a), merged);
      assert.deepEqual(mergeMute(merged, b), merged);
    }
  }
});

test('mergeMuteMaps keeps the topics of both, also one named like an object method', () => {
  const a = { a: mutedAt(T0) };
  const b = { constructor: mutedAt(T0, 'constructor') };
  assert.deepEqual(mergeMuteMaps(a, b), { ...a, ...b });
  assert.deepEqual(mergeMuteMaps(undefined, a), a);
});

test('pruneMutes drops tombstones after 30 days and no mute', () => {
  const map = {
    old: mutedAt(T0, 'old'),
    gone: removeMute(mutedAt(T0, 'gone'), iso(T0)),
    kept: removeMute(mutedAt(T0, 'kept'), iso(T0 + 1)),
  };
  assert.deepEqual(Object.keys(pruneMutes(map, T0 + 30 * DAY + 1)), ['old', 'kept']);
  assert.deepEqual(pruneMutes(undefined, T0), {});
});
