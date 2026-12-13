import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeLikeOn, nativeRepostOn, planToggle, postIdOfUri } from '../../src/sidecarActions.js';
import { replyLabel } from '../../src/handlers/postFormatting.js';

test("nativeLikeOn reads bsky.app's like button name", () => {
  assert.equal(nativeLikeOn('Like (3 likes)'), false);
  assert.equal(nativeLikeOn('Unlike (4 likes)'), true);
  assert.equal(nativeLikeOn('Like'), false);
  assert.equal(nativeLikeOn('Likes on this post'), null);
  assert.equal(nativeLikeOn(''), null);
  assert.equal(nativeLikeOn(null), null);
});

test("nativeRepostOn reads the repost menu's first item", () => {
  assert.equal(nativeRepostOn('Repost'), false);
  assert.equal(nativeRepostOn('Undo repost'), true);
  // The button itself says the same either way
  assert.equal(nativeRepostOn('Repost or quote post'), false);
  assert.equal(nativeRepostOn('Quote post'), null);
  assert.equal(nativeRepostOn(undefined), null);
});

test('planToggle without a bsky.app copy goes through the API', () => {
  assert.equal(planToggle(false, null), 'api');
  assert.equal(planToggle(true, null), 'api');
});

test("planToggle presses bsky.app's button when its copy agrees", () => {
  assert.equal(planToggle(false, false), 'native');
  assert.equal(planToggle(true, true), 'native');
});

test('planToggle asks the server when the copies disagree', () => {
  assert.equal(planToggle(true, false), 'check');
  assert.equal(planToggle(false, true), 'check');
  // The server still has the old state: bsky.app is stale, the API sends the new one
  assert.equal(planToggle(true, false, true), 'api');
  assert.equal(planToggle(false, true, false), 'api');
  // The server has the new state already: only the footer was stale
  assert.equal(planToggle(true, false, false), 'none');
  assert.equal(planToggle(false, true, true), 'none');
});

test('postIdOfUri is the record key', () => {
  assert.equal(postIdOfUri('at://did:plc:abc/app.bsky.feed.post/3mnadth2z2222'), '3mnadth2z2222');
  assert.equal(postIdOfUri(''), '');
  assert.equal(postIdOfUri(undefined), '');
});

test("replyLabel names the reply button and the post's reply count", () => {
  assert.equal(replyLabel(0), 'Reply (0 replies)');
  assert.equal(replyLabel(1), 'Reply (1 reply)');
  assert.equal(replyLabel(12), 'Reply (12 replies)');
});
