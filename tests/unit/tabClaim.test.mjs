import test from 'node:test';
import assert from 'node:assert/strict';
import { createTabClaim } from '../../src/topics/tabClaim.js';

/** Two tabs' claims on one key, and timers that run when told. */
function setup() {
  const values = {};
  const waiting = [];
  const timers = { now: () => 5, setTimeout: (fn, ms) => waiting.push({ fn, ms }) };
  const claimOf = (tabId) =>
    createTabClaim({
      key: 'k',
      getValue: (key, fallback) => values[key] ?? fallback,
      setValue: (key, value) => (values[key] = value),
      timers,
      tabId,
    });
  return { values, waiting, a: claimOf('a'), b: claimOf('b') };
}

test('of two tabs claiming within the 100 ms, only the last has it', async () => {
  const { waiting, a, b } = setup();
  const first = a.take();
  // A real tab can still write its own claim before it sees this one
  assert.deepEqual(
    waiting.map(({ ms }) => ms),
    [100]
  );
  const second = b.take();
  waiting.forEach(({ fn }) => fn());
  assert.deepEqual(await Promise.all([first, second]), [false, true]);
  assert.deepEqual([a.isMine(), b.isMine()], [false, true]);
  assert.deepEqual(a.read(), { startedAt: 5, tabId: 'b' });
});

test('a claim can be lost after it was won', async () => {
  const { waiting, a, b } = setup();
  const first = a.take();
  waiting.shift().fn();
  assert.equal(await first, true);
  b.take();
  assert.equal(a.isMine(), false);
});

test("an unreadable claim is nobody's", () => {
  const { values, a } = setup();
  for (const junk of ['{', 'null', '"a"', '5']) {
    values.k = junk;
    assert.equal(a.isMine(), false);
  }
});
