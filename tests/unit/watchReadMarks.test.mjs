import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HIDE_READ_AFTER_MS,
  REMOVE_READ_AFTER_MS,
  capUnseen,
  isReadExpired,
  isReadHidden,
  isUnread,
  mergeMarks,
  readNow,
  unreadNow,
  withRead,
} from '../../src/watch/readMarks.js';

const T1 = '2026-12-29T10:00:00.000Z';
const T2 = '2026-12-29T11:00:00.000Z';

test('an entry is unread until read, and again once marked unread later', () => {
  assert.equal(isUnread({}), true);
  assert.equal(isUnread({ readAt: T1 }), false);
  assert.equal(isUnread({ readAt: T1, unreadAt: T2 }), true);
  assert.equal(isUnread({ readAt: T1, unreadAt: T1 }), false);
});

test('withRead keeps the later read time, and the same object when nothing changes', () => {
  const entry = { uri: 'x', readAt: T2 };
  assert.equal(withRead(entry, T1), entry);
  assert.equal(withRead(entry, T2), entry);
  assert.equal(withRead(entry, undefined), entry);
  assert.deepEqual(withRead({ uri: 'x', readAt: T1 }, T2), entry);
  assert.deepEqual(withRead({ uri: 'x' }, T2), entry);
});

test("the reader's action wins over marks dated the same time or later", () => {
  assert.equal(isUnread(readNow({ unreadAt: T2 }, T1)), false);
  assert.equal(isUnread(unreadNow({ readAt: T1 }, T1)), true);
  assert.equal(isUnread(unreadNow({ readAt: T2 }, T1)), true);
});

test('a reader action dates its mark now, or just past the mark it has to beat', () => {
  assert.equal(readNow({}, T1).readAt, T1);
  assert.equal(readNow({ unreadAt: T2 }, T1).readAt, T2);
  assert.equal(unreadNow({}, T1).unreadAt, T1);
  assert.equal(unreadNow({ readAt: T1 }, T2).unreadAt, T2);
  assert.equal(unreadNow({ readAt: T2 }, T1).unreadAt, '2026-12-29T11:00:00.001Z');
});

test('a copied read time never undoes a later unread mark', () => {
  assert.equal(isUnread(withRead({ unreadAt: T2 }, T1)), true);
});

test('merging keeps the latest of each mark, either way round', () => {
  const a = { uri: 'x', readAt: T1 };
  const b = { uri: 'x', readAt: T2, unreadAt: T1 };
  for (const m of [mergeMarks(a, b), mergeMarks(b, a)]) {
    assert.equal(m.readAt, T2);
    assert.equal(m.unreadAt, T1);
  }
});

test('merging entries without marks adds none', () => {
  const a = { uri: 'x' };
  assert.equal(mergeMarks(a, { uri: 'x' }), a);
});

test('a read entry is hidden after 24 hours and expires after 7 days; an unread one never', () => {
  assert.equal(HIDE_READ_AFTER_MS, 24 * 60 * 60 * 1000);
  assert.equal(REMOVE_READ_AFTER_MS, 7 * HIDE_READ_AFTER_MS);
  const at = Date.parse(T1);
  for (const [isPast, after] of [
    [isReadHidden, HIDE_READ_AFTER_MS],
    [isReadExpired, REMOVE_READ_AFTER_MS],
  ]) {
    assert.equal(isPast({ readAt: T1 }, at + after - 1), false);
    assert.equal(isPast({ readAt: T1 }, at + after), true);
    assert.equal(isPast({}, at + after), false);
    assert.equal(isPast({ readAt: T1, unreadAt: T2 }, at + 2 * after), false);
  }
});

test('capUnseen drops read entries first, then the oldest unread ones, keeping the order', () => {
  const entries = [{ n: 1 }, { n: 2, readAt: T1 }, { n: 3 }, { n: 4, readAt: T1 }, { n: 5 }];
  const kept = (max) => capUnseen(entries, max).map((entry) => entry.n);
  assert.equal(capUnseen(entries, 5), entries);
  assert.deepEqual(kept(4), [1, 3, 4, 5]);
  assert.deepEqual(kept(3), [1, 3, 5]);
  assert.deepEqual(kept(2), [3, 5]);
});
