import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_MUTED_MESSAGE,
  MUTE_LIMIT_MESSAGE,
  TRENDS_EMPTY_MESSAGE,
  mutedCountText,
  topicsPanelHtml,
} from '../../src/topics/topicsPanel.js';
import { createMute } from '../../src/topics/topicMutes.js';
import { createTopicWatch } from '../../src/topics/topicRecords.js';

const NOW = '2026-12-24T12:00:00.000Z';
const trend = (topicId, more = {}) => ({
  topicId,
  name: `Topic ${topicId}`,
  description: `About ${topicId}`,
  category: 'politics',
  status: 'cooling',
  link: `/profile/trending.bsky.app/feed/${topicId}`,
  rank: 1,
  ...more,
});
const watch = (topicId) => createTopicWatch(trend(topicId), NOW);
const mute = (topicId, more = {}) => ({ ...createMute(trend(topicId), NOW), ...more });

const panel = (options = {}) =>
  topicsPanelHtml({
    topics: [],
    trends: [],
    expandedIds: new Set(),
    pages: new Map(),
    status: 'ok',
    nowMs: Date.parse(NOW),
    isNew: () => false,
    ...options,
  });

/** The names of the sections, in order. */
const sections = (html) =>
  [...html.matchAll(/data-topic-section="(\w+)"/g)].map(([, name]) => name);
/** The markup of one section. */
function section(html, name) {
  const start = html.indexOf(`data-topic-section="${name}"`);
  return html.slice(start, html.indexOf('</section>', start));
}
const idsIn = (html) => [...html.matchAll(/data-topic-id="([^"]+)"/g)].map(([, id]) => id);
const buttons = (html, action) =>
  html.match(new RegExp(`<button[^>]*data-topic-action="${action}"[^>]*>[^<]*`, 'g')) ?? [];

test('muted topics have a section between the other two, in the order given', () => {
  const html = panel({
    topics: [watch('a')],
    trends: [trend('a'), trend('b'), trend('c')],
    mutes: [mute('c'), mute('gone')],
  });
  assert.deepEqual(sections(html), ['watched', 'muted', 'trending']);
  assert.match(section(html, 'muted'), />Muted topics<\/h2>/);
  assert.deepEqual(idsIn(section(html, 'muted')), ['c', 'gone']);
  assert.deepEqual(idsIn(section(html, 'trending')), ['a', 'b']);
  const unmutes = buttons(section(html, 'muted'), 'unmute');
  assert.equal(unmutes.length, 2);
  assert.match(unmutes[0], /aria-label="Unmute Topic c"[^>]*>Unmute$/);
});

test('with nothing muted there is no such section', () => {
  assert.deepEqual(sections(panel({ trends: [trend('a')] })), ['watched', 'trending']);
  assert.deepEqual(sections(panel({ trends: [trend('a')], mutes: [] })), ['watched', 'trending']);
});

test('every bell has a Mute button beside it', () => {
  const html = panel({ topics: [watch('a')], trends: [trend('a'), trend('b')] });
  const labels = (name) =>
    buttons(section(html, name), 'mute').map((button) => /aria-label="([^"]+)"/.exec(button)[1]);
  assert.deepEqual(labels('watched'), ['Mute Topic a']);
  assert.deepEqual(labels('trending'), ['Mute Topic a', 'Mute Topic b']);
});

test('a watched topic is not off the list because the whole list is muted', () => {
  const html = panel({ topics: [watch('a')], trends: [trend('b')], mutes: [mute('b')] });
  assert.match(section(html, 'watched'), /off the list/);
  assert.ok(section(html, 'trending').includes(ALL_MUTED_MESSAGE));
  assert.ok(!html.includes(TRENDS_EMPTY_MESSAGE.slice(0, 15)));
});

test('a refused mute says why in the row whose button was pressed', () => {
  const lists = { topics: [watch('a')], trends: [trend('a'), trend('b')] };
  assert.ok(!panel(lists).includes(MUTE_LIMIT_MESSAGE));
  assert.equal(MUTE_LIMIT_MESSAGE, 'You can mute up to 20 topics. Unmute one first.');
  for (const [name, other] of [
    ['watched', 'trending'],
    ['trending', 'watched'],
  ]) {
    const html = panel({ ...lists, refusedMute: { section: name, topicId: 'a' } });
    const [, row, ...rest] = section(html, name).split('<li');
    assert.ok(row.includes('role="status"') && row.includes(MUTE_LIMIT_MESSAGE));
    assert.match(row, /data-topic-action="mute"[^>]*aria-describedby="([^"]+)"/);
    assert.ok(!rest.join('').includes(MUTE_LIMIT_MESSAGE));
    assert.ok(!section(html, other).includes(MUTE_LIMIT_MESSAGE));
  }
});

test('escapes the names of muted topics and of the buttons', () => {
  const evil = '"><img src=x onerror=alert(1)>';
  const html = panel({
    topics: [{ ...watch('a'), name: evil }],
    trends: [trend('b', { name: evil })],
    mutes: [mute('c', { name: evil, description: evil })],
  });
  assert.ok(!html.includes('<img'));
  assert.ok(section(html, 'muted').includes('&lt;img'));
});

test('says how many posts were muted', () => {
  assert.deepEqual([0, 1, 12].map(mutedCountText), [
    '0 posts muted',
    '1 post muted',
    '12 posts muted',
  ]);
});
