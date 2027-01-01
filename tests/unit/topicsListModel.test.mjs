import test from 'node:test';
import assert from 'node:assert/strict';
import { topicItemId, topicItems, updateListed } from '../../src/bar/topicsListModel.js';

const topic = (topicId, extra = {}) => ({
  topicId,
  name: `Topic ${topicId}`,
  text: `About ${topicId}`,
  href: `/topic/${topicId}`,
  isNew: false,
  isWatched: false,
  trend: { topicId },
  ...extra,
});
const ids = (topics) => topics.map(({ topicId }) => topicId);
const none = () => false;

test('the order holds: what comes goes last, and what stopped trending stays', () => {
  const listed = [topic('a', { isNew: true }), topic('b'), topic('c')];
  const now = [topic('d', { isNew: true }), topic('c', { text: 'Changed' }), topic('a')];
  const next = updateListed(listed, now, (id) => id === 'b');
  assert.deepEqual(ids(next), ['a', 'b', 'c', 'd']);
  assert.deepEqual(
    next.map(({ isNew }) => isNew),
    [true, false, false, true]
  );
  assert.equal(next[2].text, 'Changed');
  assert.equal(next[1].isWatched, true);
  assert.deepEqual(
    updateListed(next, now, none).map(({ topicId }) => topicId),
    ids(next)
  );
});

test('a muted topic has no row, and is back in its place after Undo', () => {
  const listed = [topic('a'), topic('b'), topic('c')];
  const later = updateListed(listed, [topic('a'), topic('c')], none);
  const shown = (isHidden) => topicItems(later, isHidden).map(({ id }) => id);
  assert.deepEqual(
    shown((id) => id === 'b'),
    ['a', 'c'].map(topicItemId)
  );
  assert.deepEqual(shown(none), ['a', 'b', 'c'].map(topicItemId));
});

test('a row has its texts escaped, its link and its buttons', () => {
  const evil = '<img src=x onerror=alert(1)> "q"';
  const [{ html, topic: of }] = topicItems(
    [topic('a"b', { name: evil, text: evil, isNew: true, isWatched: true })],
    none
  );
  assert.equal(of.name, evil);
  assert.equal(html.includes('<img'), false);
  assert.ok(html.includes('data-bar-key="topic:a&quot;b"'));
  assert.ok(html.includes('data-bar-slot="new">new<'));
  assert.ok(html.includes('aria-pressed="true"'));
  assert.ok(html.includes('data-bar-action="mute"'));
  assert.ok(html.includes('title="Dismiss"'));
  assert.equal(html.includes('bsky-nav-bar-read'), false);
  assert.ok(topicItems([topic('a')], none)[0].html.includes('data-bar-slot="new"><'));
});
