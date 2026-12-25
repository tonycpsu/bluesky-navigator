import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mutedCount, noteMuted, resetMuteCounts } from '../../src/topics/muteCounts.js';

beforeEach(resetMuteCounts);

test('a topic with nothing noted has none', () => {
  assert.equal(mutedCount('a'), 0);
  assert.equal(mutedCount('constructor'), 0);
});

test('each post counts once per topic', () => {
  noteMuted('a', 'orla.test/1');
  noteMuted('a', 'orla.test/2');
  noteMuted('a', 'orla.test/1');
  noteMuted('b', 'orla.test/1');
  assert.equal(mutedCount('a'), 2);
  assert.equal(mutedCount('b'), 1);
});

test('a reset forgets them all', () => {
  noteMuted('a', 'orla.test/1');
  resetMuteCounts();
  assert.equal(mutedCount('a'), 0);
});
