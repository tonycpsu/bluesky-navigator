/* global EventTarget */
import test from 'node:test';
import assert from 'node:assert/strict';
import { POSTS_READ_EVENT, markPostsRead, savePostsRead } from '../../src/readPosts.js';
import { watchService } from '../../src/watch/WatchService.js';

/** Record what is done, in order, for the length of a test. */
function setup(t, seen) {
  const log = [];
  const stateManager = {
    state: { seen },
    updateState(change) {
      this.state = { ...this.state, ...change };
      log.push('state');
    },
  };
  t.mock.method(watchService, 'notePostsRead', (changes) => {
    log.push(['watches', [...changes], Object.keys(stateManager.state.seen)]);
  });
  const before = globalThis.document;
  globalThis.document = new EventTarget();
  t.after(() => (globalThis.document = before));
  document.addEventListener(POSTS_READ_EVENT, (event) => log.push(['page', event.detail.postIds]));
  return { log, stateManager };
}

const CHANGES = new Map([
  ['a', true],
  ['b', false],
]);

test('the read state is saved first, then the watches told once, then the page', (t) => {
  const seen = { b: '2026-01-01T00:00:00.000Z', c: '2026-01-01T00:00:00.000Z' };
  const { log, stateManager } = setup(t, seen);
  markPostsRead(stateManager, CHANGES);
  assert.deepEqual(log, [
    'state',
    [
      'watches',
      [
        ['a', true],
        ['b', false],
      ],
      ['c', 'a'],
    ],
    ['page', ['a', 'b']],
  ]);
  assert.ok(stateManager.state.lastUpdated);
  assert.deepEqual(Object.keys(seen), ['b', 'c'], 'the state before is left alone');
});

test('savePostsRead leaves the page to its caller', (t) => {
  const { log, stateManager } = setup(t, {});
  savePostsRead(stateManager, CHANGES);
  assert.equal(log.length, 2);
});
