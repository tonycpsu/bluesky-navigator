import test from 'node:test';
import assert from 'node:assert/strict';
import { formatPost } from '../../src/handlers/postFormatting.js';

const basePost = (createdAt) => ({
  cid: 'c1',
  uri: 'at://did:plc:x/app.bsky.feed.post/abc',
  author: { handle: 'a.test', displayName: 'A', avatar: '' },
  record: { text: 'hi', createdAt },
  viewer: {},
  replyCount: 0,
  repostCount: 0,
  likeCount: 0,
});

test('formatPost exposes the post time as epoch ms', () => {
  const iso = '2026-11-27T16:12:00.000Z';
  assert.equal(formatPost(basePost(iso)).postedMs, Date.parse(iso));
});

test('formatPost gives null postedMs for an unparseable time', () => {
  assert.equal(formatPost(basePost('not a date')).postedMs, null);
});
