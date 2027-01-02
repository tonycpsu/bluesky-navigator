import test from 'node:test';
import assert from 'node:assert/strict';
import { showWhenMatches } from '../../src/showWhen.js';

const lookup = (values) => (key) => values[key];

test('showWhenMatches requires every key to match', () => {
  const showWhen = { a: true, b: false };
  assert.equal(showWhenMatches(showWhen, lookup({ a: true, b: false })), true);
  assert.equal(showWhenMatches(showWhen, lookup({ a: false, b: false })), false);
  assert.equal(showWhenMatches(showWhen, lookup({ a: true, b: true })), false);
});

test('showWhenMatches handles single-key conditions', () => {
  assert.equal(showWhenMatches({ mode: 'Advanced' }, lookup({ mode: 'Advanced' })), true);
  assert.equal(showWhenMatches({ mode: 'Advanced' }, lookup({ mode: 'Basic' })), false);
  assert.equal(showWhenMatches({ on: true }, lookup({})), false);
});

test('of several values one is enough', () => {
  const showWhen = { bar: true, place: ['Below', 'Both'] };
  const shown = (values) => showWhenMatches(showWhen, (key) => values[key]);
  assert.equal(shown({ bar: true, place: 'Both' }), true);
  assert.equal(shown({ bar: true, place: 'None' }), false);
  assert.equal(shown({ bar: true }), false);
  assert.equal(shown({ bar: false, place: 'Below' }), false);
});
