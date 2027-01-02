// What the topics bar, the second line of the status bar, goes through: which trending topics, in
// which order, and which one comes next. No DOM access; all text is raw.

import { trendFields } from './barModel.js';

const DEFAULT_SECONDS = 5;
const MIN_SECONDS = 2;
const MAX_SECONDS = 60;
const MAX_POSTS = 5;
const DEFAULT_POSTS = 3;
/** The values of `topicsBarPostsPlace` besides 'None': in the line below the topic and beside the feed. */
const LINE_PLACES = ['Below the topic', 'Both'];
const PREVIEW_PLACES = ['Right of the feed', 'Both'];

/**
 * Whether the settings say there is a topics bar.
 * @param {{get: (key: string) => any}} config
 * @returns {boolean}
 */
export function hasTopicsBar(config) {
  return Boolean(config.get('topicsBar') && config.get('trendingTopics'));
}

/**
 * Whether they say that posts are shown with the topics.
 * @param {{get: (key: string) => any}} config
 * @returns {boolean}
 */
export function hasTopicPosts(config) {
  const { hasPostLine, hasPreview } = postPlaces(config.get('topicsBarPostsPlace'));
  return hasTopicsBar(config) && (hasPostLine || hasPreview);
}

/**
 * Where the settings have the posts of the topics.
 * @param {string} place the value of `topicsBarPostsPlace`
 * @returns {{hasPostLine: boolean, hasPreview: boolean}} neither for no posts
 */
export function postPlaces(place) {
  return { hasPostLine: LINE_PLACES.includes(place), hasPreview: PREVIEW_PLACES.includes(place) };
}

/**
 * The topics to go through: all but those muted or dismissed, the new ones first, each part by rank.
 * @param {object[]} trends Trend[]
 * @param {object} options
 * @param {(topicId: string) => boolean} options.isHidden whether the reader has muted or dismissed it
 * @param {(topicId: string) => boolean} options.isNew
 * @param {(topicId: string) => boolean} options.isWatched
 * @param {(trend: object) => string} options.earlierName what it was called before, or ''
 * @returns {{topicId: string, name: string, text: string, href: string, isNew: boolean,
 *   isWatched: boolean, earlier: string, trend: object}[]}
 */
export function tickerTopics(trends, { isHidden, isNew, isWatched, earlierName }) {
  return trends
    .filter(({ topicId }) => !isHidden(topicId))
    .sort((a, b) => a.rank - b.rank)
    .map((trend) => ({
      topicId: trend.topicId,
      ...trendFields(trend),
      isNew: isNew(trend.topicId),
      isWatched: isWatched(trend.topicId),
      earlier: earlierName(trend),
      trend,
    }))
    .sort((a, b) => b.isNew - a.isNew);
}

/**
 * The topic after the current one, around the end.
 * @param {string[]} ids
 * @param {string|null} currentId
 * @param {string[]} [previousIds] the ids when the current one was still among them: if it is gone,
 *   the first of those after it that is left comes next
 * @returns {string|null} null if there are none
 */
export function nextTopicId(ids, currentId, previousIds = []) {
  const at = ids.indexOf(currentId);
  if (at >= 0) return ids[(at + 1) % ids.length];
  const before = previousIds.indexOf(currentId);
  const following = [...previousIds.slice(before + 1), ...previousIds.slice(0, before + 1)];
  const left = before < 0 ? undefined : following.find((id) => ids.includes(id));
  return left ?? ids[0] ?? null;
}

/**
 * The seconds per topic. ConfigModal stores what was typed, without enforcing the limits.
 * @param {string|number} value
 * @returns {number}
 */
export function tickerSeconds(value) {
  const seconds = Number(value) || DEFAULT_SECONDS;
  return Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, seconds));
}

/**
 * How many posts of each topic are shown, where the settings have any. As with the seconds, the value
 * can be anything.
 * @param {string|number} value
 * @returns {number}
 */
export function tickerPosts(value) {
  const count = Math.floor(Number(value) || DEFAULT_POSTS);
  return Math.min(MAX_POSTS, Math.max(1, count));
}
