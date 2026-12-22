import test from 'node:test';
import assert from 'node:assert/strict';
import { adjacentStop, sidecarStops, threadKeys } from '../../src/watch/newReplyTour.js';

/** A thread node: `node('a', [children])`. */
const node = (key, replies = []) => ({
  post: { uri: `at://did:plc:x/app.bsky.feed.post/${key}`, record: {} },
  replies,
});

// Shown on the page: root, a, a1, b. The rest is left out.
const tree = node('root', [
  node('a', [node('a1'), node('a2', [node('d1')]), node('a3')]),
  node('b', [node('b1')]),
]);
const page = new Map([
  ['root', 0],
  ['a', 1],
  ['a1', 2],
  ['b', 3],
]);
const names = (stops) => stops.map((stop) => stop.key);

test('sidecarStops keeps a conversation together, a level before the ones below it', () => {
  const stops = sidecarStops(tree, page, new Set(['b1', 'd1', 'a3', 'a2']), 'Default');
  assert.deepEqual(names(stops), ['a2', 'a3', 'd1', 'b1']);
  // After what the page shows of the conversation (a1, index 2), before b
  assert.deepEqual(
    stops.map((stop) => stop.at),
    [2.5, 2.5, 2.5, 3.5]
  );
  assert.deepEqual(
    stops.map((stop) => stop.anchorIndex),
    [1, 1, 1, 3]
  );
  assert.deepEqual(
    stops.map((stop) => stop.stack.map((n) => n.post.uri.split('/').pop())),
    [[], [], ['a2'], []]
  );
});

test('sidecarStops leaves out replies on the page, unknown ones, and any without an anchor', () => {
  assert.deepEqual(sidecarStops(tree, page, new Set(['a1', 'gone']), 'Default'), []);
  assert.deepEqual(sidecarStops(tree, new Map(), new Set(['a2']), 'Default'), []);
  assert.deepEqual(sidecarStops(null, page, new Set(['a2']), 'Default'), []);
});

test('threadKeys lists every post of the tree', () => {
  assert.deepEqual([...threadKeys(tree)].sort(), ['a', 'a1', 'a2', 'a3', 'b', 'b1', 'd1', 'root']);
  assert.equal(threadKeys(null).size, 0);
});

test('adjacentStop moves from a stop, or from the selected item, and stops at the ends', () => {
  const stops = [
    { key: 'a1', at: 2 },
    { key: 'a2', at: 2.5 },
    { key: 'b', at: 3 },
  ];
  assert.equal(adjacentStop(stops, { key: 'a1', index: 2 }, 1).key, 'a2');
  assert.equal(adjacentStop(stops, { key: 'a2', index: 1 }, 1).key, 'b');
  assert.equal(adjacentStop(stops, { key: 'b', index: 3 }, 1), undefined);
  assert.equal(adjacentStop(stops, { key: 'a1', index: 2 }, -1), undefined);
  assert.equal(adjacentStop(stops, { key: null, index: 0 }, 1).key, 'a1');
  assert.equal(adjacentStop(stops, { key: null, index: 3 }, -1).key, 'a2');
});
