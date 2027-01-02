import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewSpot } from '../../src/bar/topicPreviewSpot.js';

const PAGE = { columnRight: 1000, windowRight: 1440, pageTop: 0, headerEnd: 101, hadRoom: false };
const spot = (options) => previewSpot({ ...PAGE, ...options });

test('it is beside the feed, as far from it as the sidecar, and ends with the header', () => {
  assert.deepEqual(spot(), {
    left: 1016,
    top: 8,
    width: 408,
    end: 101,
    taken: 0,
    isJoined: false,
    isToEdge: false,
  });
});

test('below the topics bar at the top of the page it goes from the feed to the edge', () => {
  const { left, top, width, end, taken, isJoined, isToEdge } = spot({
    pageTop: 53,
    headerEnd: 153.4,
  });
  assert.deepEqual([left, top, width, end, taken], [1000, 0, 440, 153, 440]);
  assert.deepEqual([isJoined, isToEdge], [true, true]);
});

test('it gets no wider than is good to read', () => {
  assert.equal(spot({ windowRight: 2500 }).width, 560);
  const joined = spot({ windowRight: 2500, pageTop: 27 });
  assert.deepEqual([joined.width, joined.taken, joined.isToEdge], [592, 1500, false]);
});

test('a low header leaves it some height', () => {
  assert.equal(spot({ headerEnd: 64 }).end, 96);
  assert.equal(spot({ headerEnd: 117, pageTop: 53 }).end, 149);
});

test('there has to be room, and a bit less will do once it is there', () => {
  assert.equal(spot({ windowRight: 1281 }), null);
  assert.equal(spot({ windowRight: 1282 }).width, 250);
  assert.equal(spot({ windowRight: 1267, hadRoom: true }).width, 235);
  assert.equal(spot({ windowRight: 1261, hadRoom: true }), null);
  assert.equal(spot({ columnRight: 390, windowRight: 390 }), null);
});
