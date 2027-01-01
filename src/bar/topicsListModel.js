// What the list of topics shows, which opens from the topics bar: its rows, in an order that holds
// while it is open, and their markup. No DOM access.

import { escapeHtml } from '../utils.js';
import { trendItemHtml } from './barHtml.js';

/** All rows are in one group, without a heading of its own. */
const GROUP = { key: 'topics', kind: 'topics' };

/** The id of a topic's row. */
export const topicItemId = (topicId) => `topic:${topicId}`;

/**
 * Bring the topics of the open list up to date. Each keeps its place, and whether it is new; what
 * has begun to trend since comes last, and what has stopped stays.
 * @param {object[]} listed the topics so far, as from `tickerTopics`
 * @param {object[]} topics those of the line now
 * @param {(topicId: string) => boolean} isWatched
 * @returns {object[]}
 */
export function updateListed(listed, topics, isWatched) {
  const now = new Map(topics.map((topic) => [topic.topicId, topic]));
  const listedIds = new Set(listed.map(({ topicId }) => topicId));
  return [
    ...listed.map((topic) => ({
      ...(now.get(topic.topicId) ?? { ...topic, isWatched: isWatched(topic.topicId) }),
      isNew: topic.isNew,
    })),
    ...topics.filter(({ topicId }) => !listedIds.has(topicId)),
  ];
}

/**
 * The rows of the list, for `BarPanel.draw`.
 * @param {object[]} topics as from `updateListed`
 * @param {(topicId: string) => boolean} isHidden whether the reader has muted or
 *   dismissed it. Undo of a mute brings it back in its place
 * @returns {{id: string, group: object, row: object, topic: object, html: string}[]}
 */
export function topicItems(topics, isHidden) {
  return topics
    .filter(({ topicId }) => !isHidden(topicId))
    .map((topic) => {
      const id = topicItemId(topic.topicId);
      return { id, group: GROUP, row: { key: id }, topic, html: topicHtml(id, topic) };
    });
}

function topicHtml(id, { name, text, href, isNew, isWatched }) {
  const mark = isNew ? 'new' : '';
  return trendItemHtml({
    id,
    className: 'bsky-nav-bar-listed-topic',
    href,
    name,
    snippet: text,
    isWatched,
    afterName: `<span class="bsky-nav-bar-topic-new" data-bar-slot="new">${escapeHtml(mark)}</span>`,
  });
}
