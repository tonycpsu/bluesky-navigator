import test from 'node:test';
import assert from 'node:assert/strict';
import { GestureHandler } from '../../src/components/GestureHandler.js';
import { BottomSheet } from '../../src/components/BottomSheet.js';

// Marking on touch: tests/e2e-fake/mobile-mark-read.spec.ts. Here, a post no longer in the list.
const config = { get: () => undefined };

// jQuery, which the components use as a global: every method can be called, and does nothing
const jq = new Proxy({}, { get: () => () => jq });
globalThis.$ = () => jq;
globalThis.window = { matchMedia: () => ({ matches: false }), addEventListener: () => {} };

/** An item handler whose list no longer has the post touched; `calls` is what it was asked. */
function handlerWithoutPost() {
  const calls = [];
  return {
    calls,
    getIndexFromItem: () => -1,
    markItemRead: (...args) => calls.push(['markItemRead', ...args]),
    jumpToNextUnseenItem: () => calls.push(['jumpToNextUnseenItem']),
  };
}

test('swiping a post that is no longer in the list marks nothing and stays put', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const handler = handlerWithoutPost();
  const gestures = new GestureHandler(config, handler);
  gestures.activeElement = {};
  gestures.onSwipeLeft();
  t.mock.timers.tick(1000);
  assert.deepEqual(handler.calls, []);
});

test("the sheet's Mark as read does nothing for a post no longer in the list", () => {
  const handler = handlerWithoutPost();
  const sheet = new BottomSheet(config, handler);
  sheet.currentItem = {};
  sheet.executeAction('markRead');
  assert.deepEqual(handler.calls, []);
});
