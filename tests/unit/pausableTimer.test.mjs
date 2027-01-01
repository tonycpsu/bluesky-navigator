import test from 'node:test';
import assert from 'node:assert/strict';
import { PausableTimer } from '../../src/bar/PausableTimer.js';

function setup(ms) {
  let now = 0;
  let waiting = null;
  let done = 0;
  const timer = new PausableTimer(
    {
      setTimeout: (fn, delay) => (waiting = { fn, at: now + delay }),
      clearTimeout: () => (waiting = null),
      now: () => now,
    },
    () => done++
  );
  timer.reset(ms);
  const advance = (by) => {
    now += by;
    if (!waiting || waiting.at > now) return;
    const { fn } = waiting;
    waiting = null;
    fn();
  };
  return { timer, advance, done: () => done };
}

test('it goes on from where it was paused, and is done once', () => {
  const { timer, advance, done } = setup(1000);
  advance(5000);
  assert.equal(done(), 0);
  timer.resume();
  advance(600);
  timer.pause();
  advance(5000);
  timer.resume();
  timer.resume();
  advance(399);
  assert.equal(done(), 0);
  advance(1);
  assert.equal(done(), 1);
  assert.equal(timer.isDone, true);
  timer.resume();
  advance(5000);
  assert.equal(done(), 1);
});

test('another duration counts the time that has passed', () => {
  const { timer, advance, done } = setup(1000);
  timer.resume();
  advance(600);
  timer.setDuration(2000);
  advance(1399);
  assert.equal(done(), 0);
  advance(1);
  assert.equal(done(), 1);

  // Longer than what has passed: not done any more, but it runs only when told to
  timer.setDuration(3000);
  assert.equal(timer.isDone, false);
  advance(5000);
  assert.equal(done(), 1);
  timer.resume();
  advance(1000);
  assert.equal(done(), 2);

  timer.reset(1000);
  timer.resume();
  advance(600);
  timer.setDuration(500);
  advance(0);
  assert.equal(done(), 3);
});
