import test from 'node:test';
import assert from 'node:assert/strict';
import { createNewsAnnouncer } from '../../src/bar/newsAnnouncer.js';

function setup() {
  let t = 0;
  let timer = null;
  const said = [];
  const note = createNewsAnnouncer({
    announce: (text) => said.push(text),
    timers: {
      setTimeout: (fn, ms) => (timer = { fn, at: t + ms }),
      clearTimeout: () => (timer = null),
      now: () => t,
    },
  });
  const advance = (ms) => {
    t += ms;
    if (!timer || timer.at > t) return;
    const { fn } = timer;
    timer = null;
    fn();
  };
  return { note, said, advance };
}

test('a rise is said once, with the whole count; the first count, falls and repeats are not', () => {
  const { note, said, advance } = setup();
  for (const count of [0, 0, 5, 5]) note(count);
  advance(1);
  assert.deepEqual(said, ['5 new']);
  advance(60_000);
  for (const count of [5, 4, 3, 3]) note(count);
  advance(60_000);
  assert.deepEqual(said, ['5 new']);
  note(5);
  advance(1);
  assert.deepEqual(said, ['5 new', '5 new']);
});

test('news there when the page loads is not said', () => {
  const { note, said, advance } = setup();
  note(7);
  advance(60_000);
  assert.deepEqual(said, []);
});

test('what the page load brings late is not said, but a rise waiting for its turn still is', () => {
  const { note, said, advance } = setup();
  note(2);
  note(7, { isLoading: true });
  advance(60_000);
  assert.deepEqual(said, []);
  note(8);
  note(9, { isLoading: true });
  advance(1);
  assert.deepEqual(said, ['9 new']);
});

test('several rises within a few seconds are said together', () => {
  const { note, said, advance } = setup();
  note(0);
  note(1);
  advance(1);
  for (const count of [2, 3, 4]) {
    note(count);
    advance(500);
  }
  assert.deepEqual(said, ['1 new']);
  advance(5000);
  assert.deepEqual(said, ['1 new', '4 new']);
});

test('a rise that is gone before its turn is not said', () => {
  const { note, said, advance } = setup();
  for (const count of [0, 3]) note(count);
  advance(1);
  note(5);
  note(3);
  advance(10_000);
  assert.deepEqual(said, ['3 new']);
});

test('a rise after a fall is said, though the count is no higher than before both', () => {
  const { note, said, advance } = setup();
  for (const count of [0, 3]) note(count);
  advance(1);
  for (const count of [5, 2, 3]) note(count);
  advance(10_000);
  assert.deepEqual(said, ['3 new', '3 new']);
});
