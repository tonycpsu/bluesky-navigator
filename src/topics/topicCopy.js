// Pure toast objects and wording for watched and new trending topics.

import { relativeTime, WATCHED_TAB_URL } from '../watch/watchCopy.js';
import { unreported } from './topicRecords.js';

const DIGEST_TOPICS = 3;
const HOURLY_NAMES = 5;
const MAX_MATCH_TOASTS = 3;

/**
 * A topic toast. `indexedAt` stays empty: `showToast` would otherwise mark Bluesky
 * notifications seen up to it when the toast is clicked.
 */
function topicToast({ openTopicId = null, author, action, preview = '', time }) {
  return {
    type: 'watch',
    kind: 'topic',
    openTopicId,
    url: WATCHED_TAB_URL,
    author,
    handle: null,
    avatar: '',
    action,
    preview,
    time,
    indexedAt: '',
  };
}

const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** Names joined, at most `max` of them, then how many are left. */
function nameList(trends, max) {
  const names = trends.slice(0, max).map((t) => t.name);
  if (trends.length > max) names.push(`and ${trends.length - max} more`);
  return names.join(' · ');
}

/**
 * One toast for the watched topics with new posts, the first topic leading.
 * @param {object[]} records TopicWatch[] that are due, in the order to list them
 * @param {number} nowMs
 * @param {{includeUnfiltered?: boolean}} [options] as for `unreported`
 * @returns {object|null} ToastNotification, or null if there is nothing to report
 */
export function topicDigestToast(records, nowMs, options) {
  const topics = records
    .map((record) => ({ record, posts: unreported(record, options) }))
    .filter(({ posts }) => posts.length > 0);
  if (topics.length === 0) return null;

  const lines = topics
    .slice(0, DIGEST_TOPICS)
    .map(({ record, posts }) => `${record.name}: ${count(posts.length, 'new post')}`);
  if (topics.length > DIGEST_TOPICS) {
    lines.push(`and ${count(topics.length - DIGEST_TOPICS, 'more topic')}`);
  }
  const [author, ...others] = lines;
  // A listed post stands for the topic better than one found by search
  const mostLiked = topics[0].posts
    .filter((p) => p.text?.trim())
    .sort((a, b) => Boolean(a.via) - Boolean(b.via) || b.likeCount - a.likeCount)[0];
  const newest = topics
    .flatMap(({ posts }) => posts.map((p) => p.indexedAt))
    .reduce((best, at) => (Date.parse(at) > Date.parse(best) ? at : best));

  return topicToast({
    openTopicId: topics[0].record.topicId,
    author,
    action: others.join(' · ') || "in a topic you're watching",
    preview: mostLiked?.text,
    time: relativeTime(newest, nowMs),
  });
}

/**
 * Toasts for new topics that match the filters: one each, or one for all if there are more
 * than three.
 * @param {object[]} trends Trend[]
 * @param {number} nowMs
 * @returns {object[]} ToastNotification[]
 */
export function matchToasts(trends, nowMs) {
  const time = relativeTime(new Date(nowMs).toISOString(), nowMs);
  if (trends.length > MAX_MATCH_TOASTS) {
    return [
      topicToast({
        author: `${trends.length} new trending topics match your filters`,
        action: nameList(trends, HOURLY_NAMES),
        time,
      }),
    ];
  }
  return trends.map((trend) =>
    topicToast({
      author: trend.name,
      action: 'New trending topic matching your filters',
      preview: trend.description,
      time,
    })
  );
}

/**
 * The hourly toast for the other new topics, naming the highest ranked.
 * @param {object[]} trends Trend[]
 * @param {number} nowMs
 * @returns {object|null} ToastNotification, or null if there are none
 */
export function newTopicsToast(trends, nowMs) {
  if (trends.length === 0) return null;
  return topicToast({
    author: count(trends.length, 'new trending topic'),
    action: nameList(
      [...trends].sort((a, b) => a.rank - b.rank),
      HOURLY_NAMES
    ),
    time: relativeTime(new Date(nowMs).toISOString(), nowMs),
  });
}
