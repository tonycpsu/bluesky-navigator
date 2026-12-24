import test from 'node:test';
import assert from 'node:assert/strict';
import { badgeView, isOwnMutation, sameTopics } from '../../src/topics/topicBadge.js';

const tag = (topicId, reason, name = `Topic ${topicId}`) => ({ topicId, name, reason, rank: 1 });

test('no tags give no badge', () => {
  assert.equal(badgeView([]), null);
  assert.equal(badgeView(undefined), null);
});

test('one listed topic shows its name, as a sure match', () => {
  assert.deepEqual(badgeView([tag('bridge', 'listed', 'Kerch Bridge attack')]), {
    text: 'Kerch Bridge attack',
    more: '',
    guessed: false,
    tooltip: 'Kerch Bridge attack\nListed in this topic',
    label: 'Topic: Kerch Bridge attack (Listed in this topic)',
  });
});

test('more topics are counted, and named in full in the tooltip and label', () => {
  const view = badgeView([tag('a', 'listed', 'A'), tag('b', 'link', 'B'), tag('c', 'quote', 'C')]);
  assert.equal(view.text, 'A');
  assert.equal(view.more, '+2');
  assert.equal(
    view.tooltip,
    'A\nListed in this topic\n\nB\nShares a link with the topic\n\nC\nQuotes a listed post'
  );
  assert.equal(
    view.label,
    'Topics: A (Listed in this topic), B (Shares a link with the topic), C (Quotes a listed post)'
  );
  assert.equal(badgeView([tag('a', 'listed'), tag('b', 'link')]).more, '+1');
});

test("the tooltip has each topic's summary, if there is one", () => {
  const described = { ...tag('a', 'listed', 'A'), description: 'What happened.' };
  const view = badgeView([described, { ...tag('b', 'link', 'B'), description: '' }]);
  assert.equal(
    view.tooltip,
    'A\nWhat happened.\nListed in this topic\n\nB\nShares a link with the topic'
  );
  assert.equal(view.label, 'Topics: A (Listed in this topic), B (Shares a link with the topic)');
});

test('the first topic decides whether the badge is a guess', () => {
  assert.equal(badgeView([tag('a', 'listed'), tag('b', 'link')]).guessed, false);
  for (const reason of ['thread', 'quote', 'link', 'continues']) {
    assert.equal(badgeView([tag('a', reason)]).guessed, true, reason);
  }
});

test('each reason is told in words', () => {
  const words = {
    listed: 'Listed in this topic',
    thread: 'Reply in a listed thread',
    quote: 'Quotes a listed post',
    link: 'Shares a link with the topic',
    continues: 'Continues a tagged thread',
  };
  for (const [reason, text] of Object.entries(words)) {
    assert.equal(badgeView([tag('a', reason, 'A')]).tooltip, `A\n${text}`);
  }
});

test('posts have the same topics whatever the reasons and order', () => {
  const both = [tag('a', 'listed'), tag('b', 'link')];
  assert.equal(sameTopics(both, [tag('b', 'continues'), tag('a', 'continues')]), true);
  assert.equal(sameTopics([], []), true);
  assert.equal(sameTopics(both, [tag('a', 'listed')]), false);
  assert.equal(sameTopics([tag('a', 'listed')], [tag('b', 'listed')]), false);
  assert.equal(sameTopics([], [tag('b', 'listed')]), false);
});

const slot = { nodeType: 1, classList: { contains: (name) => name === 'bsky-nav-topic-slot' } };
const element = { nodeType: 1, classList: { contains: () => false } };
const text = { nodeType: 3 };
const record = (addedNodes, removedNodes, { inTime = false, type = 'childList' } = {}) => ({
  type,
  addedNodes,
  removedNodes,
  target: { closest: () => (inTime ? element : null) },
});

test("the script's own changes to badges and to a time's text need no new check", () => {
  assert.equal(isOwnMutation(record([slot], [])), true);
  assert.equal(isOwnMutation(record([], [slot])), true);
  assert.equal(isOwnMutation(record([text], [element], { inTime: true })), true);
});

test('other changes to a post need a new check', () => {
  assert.equal(isOwnMutation(record([slot, element], [])), false);
  assert.equal(isOwnMutation(record([], [element])), false);
  assert.equal(isOwnMutation(record([text], [])), false);
  assert.equal(isOwnMutation(record([element], [], { inTime: true })), false);
  assert.equal(isOwnMutation(record([], [element], { inTime: true })), false);
  assert.equal(isOwnMutation(record([], [], { inTime: true, type: 'attributes' })), false);
});
