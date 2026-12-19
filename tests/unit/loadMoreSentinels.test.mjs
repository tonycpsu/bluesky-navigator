import test from 'node:test';
import assert from 'node:assert/strict';
import { LoadMoreSentinelRegistry, pickLoadMoreTarget } from '../../src/loadMoreSentinels.js';

// Stand-in elements: `pos` is the document order, `shown` whether rendered
const el = (name, pos, shown = true, isConnected = true) => ({ name, pos, shown, isConnected });
const opts = { isShown: (s) => s.shown, isAfter: (ref, s) => s.pos > ref.pos };
const cand = (sentinel) => ({ sentinel, callback: () => sentinel.name });
const pick = (sentinels, after) =>
  pickLoadMoreTarget(sentinels.map(cand), after, opts)?.sentinel.name;

test('nothing observed: no target', () => {
  assert.equal(pickLoadMoreTarget([], null, opts), null);
});

test('the nearest rendered sentinel after the last post wins over a more recent one', () => {
  const lastPost = el('post', 10);
  // Most recent first: a hidden tab's tail, a later screen's tail, then this list's tail
  const sentinels = [el('hiddenTab', 30, false), el('laterList', 40), el('tail', 20)];
  assert.equal(pick(sentinels, lastPost), 'tail');
});

test('a sentinel before the last post (a list header detector) is skipped', () => {
  assert.equal(pick([el('header', 5), el('tail', 20)], el('post', 10)), 'tail');
});

test('without a last post: the most recent rendered sentinel', () => {
  assert.equal(pick([el('hiddenTab', 30, false), el('tail', 20)], null), 'tail');
});

test('nothing rendered follows the last post: the most recent rendered one', () => {
  assert.equal(pick([el('hidden', 30, false), el('header', 5)], el('post', 10)), 'header');
});

test('nothing rendered at all: the most recent, as before', () => {
  assert.equal(pick([el('a', 30, false), el('b', 20, false)], el('post', 10)), 'a');
});

test('the registry lists the most recent first and drops removed sentinels', () => {
  const registry = new LoadMoreSentinelRegistry();
  const a = el('a', 1);
  const b = el('b', 2);
  const c = el('c', 3);
  const cb = () => {};
  registry.add(a, cb);
  registry.add(b, cb);
  registry.add(c, cb);
  registry.add(a, cb); // observed again
  assert.deepEqual(
    registry.candidates().map((x) => x.sentinel.name),
    ['a', 'c', 'b']
  );
  b.isConnected = false;
  assert.deepEqual(
    registry.candidates().map((x) => x.sentinel.name),
    ['a', 'c']
  );
  registry.remove(c, () => {}); // another observer's unobserve leaves it
  registry.remove(a, cb);
  assert.deepEqual(
    registry.candidates().map((x) => x.sentinel.name),
    ['c']
  );
});
