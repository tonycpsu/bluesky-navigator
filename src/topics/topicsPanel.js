// Pure view state and markup for the Watched tab's topic sections: the topics being watched and
// the trending list. No DOM access; WatchedTab.js mounts the markup and wires the clicks.

import { escapeHtml } from '../utils.js';
import { relativeTime } from '../watch/watchCopy.js';
import { safeAppPath } from '../watch/watchedList.js';
import {
  MAX_ACTIVE_TOPICS,
  MAX_TOPICS,
  isEnded,
  listedPosts,
  unseenPosts,
} from './topicRecords.js';
import { TRENDING_DID } from './topicTrends.js';

/** How many posts an expanded topic lists at first, and how many "more" adds. */
export const POSTS_PER_PAGE = 50;

export const LIMIT_MESSAGE =
  `You can watch up to ${MAX_ACTIVE_TOPICS} active topics (${MAX_TOPICS} with ended ones). ` +
  'Stop watching one first.';
export const TOPICS_EMPTY_MESSAGE =
  'No watched topics. Click the bell by a trending topic to follow its new posts.';
export const TOPICS_OFF_MESSAGE = 'Trending topics are off in settings.';
export const TRENDS_EMPTY_MESSAGE = "Trending topics aren't available right now.";

/** The id of the line saying how many posts are tagged, which WatchedTab.js fills in. */
export const TAGGED_LINE_ID = 'bsky-nav-topics-tagged';

const STATUS_NOTICES = {
  loginFailed:
    "The app-password login in settings isn't working, so topics aren't being checked for new posts.",
  public:
    "Without the app-password login in settings, posts by accounts you've muted or blocked can't be left out.",
};

/** What the list says of a post found by a search, by its `via`. */
const VIA_LABELS = { quote: 'Quote', link: 'Shared link', reply: 'Reply' };

const TOPIC_FEEDS_PATH = `/profile/${TRENDING_DID}/feed/`;
const LIMIT_NOTICE_ID = 'bsky-nav-topic-limit';

const BELL_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
  'focusable="false"><path class="bsky-nav-watched-topic-bell-body" ' +
  'd="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9Z"></path>' +
  '<path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"></path></svg>';

// View state

/**
 * An expanded topic's page: its posts in the order fixed when it was expanded, and how many of
 * them are shown.
 * @param {object} record TopicWatch
 * @param {number} nowMs
 * @param {{includeUnfiltered?: boolean}} [options] as for topicRecords' `listedPosts`
 * @returns {{uris: string[], shown: number}}
 */
export function openPage(record, nowMs, options) {
  return {
    uris: listedPosts(record, nowMs, options).map((p) => p.uri),
    shown: POSTS_PER_PAGE,
  };
}

/**
 * Bring an open page up to date without moving its posts: new ones go on top, pushing none off
 * the end, and ones no longer listed go. If that leaves none of those shown, it starts afresh.
 * @param {{uris: string[], shown: number}} page
 * @param {object} record TopicWatch
 * @param {number} nowMs
 * @param {{includeUnfiltered?: boolean}} [options] as for `openPage`
 * @returns {{uris: string[], shown: number}}
 */
export function refreshPage(page, record, nowMs, options) {
  const fresh = openPage(record, nowMs, options);
  const listed = fresh.uris;
  const listedSet = new Set(listed);
  if (!shownUris(page).some((uri) => listedSet.has(uri))) return fresh;
  const known = new Set(page.uris);
  const added = listed.filter((uri) => !known.has(uri));
  const goneFromShown = shownUris(page).filter((uri) => !listedSet.has(uri)).length;
  return {
    uris: [...added, ...page.uris.filter((uri) => listedSet.has(uri))],
    shown: page.shown + added.length - goneFromShown,
  };
}

/**
 * The page with the next posts shown too.
 * @param {{uris: string[], shown: number}} page
 * @returns {{uris: string[], shown: number}}
 */
export function morePage(page) {
  return { ...page, shown: page.shown + POSTS_PER_PAGE };
}

/**
 * The posts a page shows.
 * @param {{uris: string[], shown: number}} page
 * @returns {string[]}
 */
export function shownUris(page) {
  return page.uris.slice(0, page.shown);
}

/**
 * Topics in the order they were last drawn, so reading one doesn't move it. New ones go first.
 * @param {string[]} order topic ids as last drawn
 * @param {object[]} topics TopicWatch[] in display order
 * @returns {object[]} TopicWatch[]
 */
export function orderTopics(order, topics) {
  const byId = new Map(topics.map((t) => [t.topicId, t]));
  const drawn = new Set(order);
  return [
    ...topics.filter((t) => !drawn.has(t.topicId)),
    ...order.filter((id) => byId.has(id)).map((id) => byId.get(id)),
  ];
}

/**
 * What the tab remembers for Back: expanded topics, their pages, the topic order and the scroll
 * position.
 * @returns {{expanded: Set<string>, pages: Map<string, object>, order: string[], scrollY: number}}
 */
export function emptyView() {
  return { expanded: new Set(), pages: new Map(), order: [], scrollY: 0 };
}

/**
 * Bring the view up to date with the watched topics: their order, the expanded ones' pages, and
 * nothing for a topic no longer watched, so that watching it again starts it closed.
 * @param {object} view as from `emptyView`
 * @param {object[]} topics TopicWatch[] in display order
 * @param {number} nowMs
 * @param {{includeUnfiltered?: boolean}} [options] as for `openPage`
 * @returns {object} the new view
 */
export function updateView(view, topics, nowMs, options) {
  const ordered = orderTopics(view.order, topics);
  const open = ordered.filter((t) => view.expanded.has(t.topicId));
  const pageOf = (record) => {
    const page = view.pages.get(record.topicId);
    return page ? refreshPage(page, record, nowMs, options) : openPage(record, nowMs, options);
  };
  return {
    ...view,
    expanded: new Set(open.map((t) => t.topicId)),
    pages: new Map(open.map((t) => [t.topicId, pageOf(t)])),
    order: ordered.map((t) => t.topicId),
  };
}

/**
 * @param {object} view as from `emptyView`
 * @returns {string}
 */
export function serializeView(view) {
  return JSON.stringify({
    expanded: [...view.expanded],
    pages: [...view.pages],
    order: view.order,
    scrollY: view.scrollY,
  });
}

const isStrings = (value) => Array.isArray(value) && value.every((v) => typeof v === 'string');
const isPageEntry = (entry) =>
  Array.isArray(entry) &&
  typeof entry[0] === 'string' &&
  isStrings(entry[1]?.uris) &&
  Number.isInteger(entry[1].shown);

/**
 * Read a stored view. Anything unusable gives an empty one.
 * @param {string|null} text
 * @returns {object} as from `emptyView`
 */
export function parseView(text) {
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    return emptyView();
  }
  const usable =
    isStrings(data?.expanded) &&
    isStrings(data.order) &&
    Array.isArray(data.pages) &&
    data.pages.every(isPageEntry) &&
    Number.isFinite(data.scrollY);
  if (!usable) return emptyView();
  return {
    expanded: new Set(data.expanded),
    pages: new Map(data.pages),
    order: data.order,
    scrollY: data.scrollY,
  };
}

/**
 * Read a stored open request: what a toast asked the tab to show.
 * @param {string|null} text
 * @returns {{topicId: string}|{section: 'trending'}|null} null for anything else
 */
export function parseTarget(text) {
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data?.topicId === 'string') return { topicId: data.topicId };
  return data?.section === 'trending' ? { section: 'trending' } : null;
}

// Markup

function topicHref(topicId, trend) {
  return safeAppPath(trend?.link || TOPIC_FEEDS_PATH + topicId);
}

function bellHtml(name, watched, describedBy = '') {
  // The label stays the same: aria-pressed says whether the watch is on
  return `
      <button type="button" class="bsky-nav-watched-topic-bell" data-topic-action="${watched ? 'unwatch' : 'watch'}"
        aria-pressed="${watched}" aria-label="${escapeHtml(`Watch ${name}`)}"
        title="${watched ? 'Stop watching' : 'Watch for new posts'}"${describedBy}>${BELL_SVG}</button>`;
}

function viaHtml(via) {
  if (!Object.hasOwn(VIA_LABELS, via)) return '';
  return `
              <span class="bsky-nav-watched-topic-via">${escapeHtml(VIA_LABELS[via])}</span>`;
}

function postHtml(post, nowMs) {
  const rkey = post.uri.split('/').pop();
  const href = safeAppPath(`/profile/${post.authorDid}/post/${rkey}`);
  const seen = post.seenAt ? ' bsky-nav-watched-topic-post-seen' : '';
  const handle = post.authorHandle ? `@${post.authorHandle}` : '';
  const likes = `${post.likeCount} ${post.likeCount === 1 ? 'like' : 'likes'}`;
  return `
        <li class="bsky-nav-watched-reply${seen}" data-topic-post="${escapeHtml(post.uri)}">
          <a class="bsky-nav-watched-reply-link" href="${escapeHtml(href)}">
            <span class="bsky-nav-watched-reply-head">
              <span class="bsky-nav-watched-reply-name">${escapeHtml(post.authorName || post.authorHandle)}</span>
              <span class="bsky-nav-watched-reply-handle">${escapeHtml(handle)}</span>
              <span class="bsky-nav-watched-reply-time">${escapeHtml(relativeTime(post.indexedAt, nowMs))}</span>${viaHtml(post.via)}
              <span class="bsky-nav-watched-topic-likes"><span aria-hidden="true">♥ ${escapeHtml(post.likeCount)}</span><span class="sr-only">${escapeHtml(likes)}</span></span>
            </span>
            <span class="bsky-nav-watched-reply-text">${escapeHtml(post.text)}</span>
          </a>
        </li>`;
}

function topicBodyHtml(record, trend, { page, nowMs }) {
  // The page's order was fixed earlier; an author may have been muted or blocked since
  const byUri = new Map(record.posts.filter((p) => !p.hidden).map((p) => [p.uri, p]));
  const shown = shownUris(page).filter((uri) => byUri.has(uri));
  const rest = page.uris.slice(page.shown).filter((uri) => byUri.has(uri)).length;
  const list =
    shown.length > 0
      ? `<ul class="bsky-nav-watched-replies">${shown.map((uri) => postHtml(byUri.get(uri), nowMs)).join('')}</ul>`
      : '<p class="bsky-nav-watched-topic-empty">No new posts.</p>';
  const more =
    rest > 0
      ? `<button type="button" class="bsky-nav-watched-btn" data-topic-action="more">and ${rest} more</button>`
      : '';
  return `
      ${list}
      <div class="bsky-nav-watched-actions">
        ${more}
        <a class="bsky-nav-watched-topic-page" href="${escapeHtml(topicHref(record.topicId, trend))}">Open topic page →</a>
      </div>`;
}

/** Whether a topic has ended, or how it is doing on the trending list. */
function standing(record, trend, hasTrends) {
  if (isEnded(record)) return 'Ended';
  if (trend) return trend.status;
  // Without a list, whether the topic is on it isn't known
  return hasTrends ? 'off the list' : '';
}

function watchedTopicHtml(record, trend, { expanded, page, hasTrends, nowMs, postOptions }) {
  const unseen = unseenPosts(record, postOptions).length;
  const unseenClass = unseen > 0 ? ' bsky-nav-watched-entry-unseen' : '';
  const count = unseen > 0 ? `<span class="bsky-nav-watched-topic-count">${unseen} new</span>` : '';
  const status = standing(record, trend, hasTrends);
  const body = expanded
    ? topicBodyHtml(record, trend, { page: page ?? openPage(record, nowMs, postOptions), nowMs })
    : '';
  return `
    <li class="bsky-nav-watched-entry${unseenClass}" data-topic-id="${escapeHtml(record.topicId)}">
      <div class="bsky-nav-watched-topic-row">
        <h3 class="bsky-nav-watched-topic-heading">
          <button type="button" class="bsky-nav-watched-topic-toggle" data-topic-action="toggle" aria-expanded="${expanded}">
            <span class="bsky-nav-watched-topic-name">${escapeHtml(record.name)}</span>
            ${count}
            ${status ? `<span class="bsky-nav-watched-topic-status">${escapeHtml(status)}</span>` : ''}
          </button>
        </h3>${bellHtml(record.name, true)}
      </div>${body}
    </li>`;
}

function trendHtml(trend, { watched, isNew, limited }) {
  const describedBy = limited ? ` aria-describedby="${LIMIT_NOTICE_ID}"` : '';
  const notice = limited
    ? `<p class="bsky-nav-watched-topic-limit" id="${LIMIT_NOTICE_ID}" role="status">${escapeHtml(LIMIT_MESSAGE)}</p>`
    : '';
  return `
    <li class="bsky-nav-watched-trend" data-topic-id="${escapeHtml(trend.topicId)}">
      <div class="bsky-nav-watched-topic-row">
        <span class="bsky-nav-watched-trend-rank">${escapeHtml(trend.rank)}</span>
        <div class="bsky-nav-watched-trend-main">
          <a class="bsky-nav-watched-trend-link" href="${escapeHtml(topicHref(trend.topicId, trend))}" title="${escapeHtml(trend.description)}">${escapeHtml(trend.name)}</a>
          ${isNew ? '<span class="bsky-nav-watched-topic-count">New</span>' : ''}
          <span class="bsky-nav-watched-topic-status">${escapeHtml(trend.category)}</span>
        </div>${bellHtml(trend.name, watched, describedBy)}
      </div>${notice}
    </li>`;
}

function sectionHtml(name, heading, body) {
  const id = `bsky-nav-topics-${name}`;
  return `
<section class="bsky-nav-watched-section" data-topic-section="${name}" aria-labelledby="${id}">
  <h2 class="bsky-nav-watched-section-heading" id="${id}">${escapeHtml(heading)}</h2>
  ${body}
</section>`;
}

/**
 * How many of the posts seen on Home are tagged with a topic, and by which reason.
 * @param {{posts: number, tagged: number, listed: number, thread: number, quote: number,
 *   link: number}} counts from the TagService's `counts`
 * @returns {string}
 */
export function taggedPostsText({ posts, tagged, listed, thread, quote, link }) {
  if (tagged === 0) return 'No posts tagged yet.';
  const reasons = [
    [listed, 'listed'],
    [thread, 'by thread'],
    [quote, 'by quote'],
    [link, 'by link'],
  ]
    .filter(([count]) => count > 0)
    .map(([count, reason]) => `${count} ${reason}`)
    .join(', ');
  return `${tagged} of ${posts} ${posts === 1 ? 'post' : 'posts'} tagged: ${reasons}`;
}

const emptyHtml = (message) =>
  `<p class="bsky-nav-watched-section-empty">${escapeHtml(message)}</p>`;

/**
 * What the panel shows when it has neither threads nor topics to draw.
 * @returns {string}
 */
export const topicsOffHtml = () => emptyHtml(TOPICS_OFF_MESSAGE);

/**
 * The markup of the two topic sections. All text is escaped here.
 * @param {object} options
 * @param {object[]} options.topics TopicWatch[] in the order to draw them
 * @param {object[]} options.trends Trend[] by rank
 * @param {Set<string>} options.expandedIds
 * @param {Map<string, {uris: string[], shown: number}>} options.pages expanded topics' pages; one
 *   without a page shows its first posts
 * @param {'ok'|'loginFailed'|'public'} options.status
 * @param {number} options.nowMs
 * @param {(topicId: string) => boolean} options.isNew
 * @param {{includeUnfiltered?: boolean}} [options.postOptions] as for `openPage`
 * @param {string|null} [options.limitTopicId] the trend whose watch was just refused
 * @returns {string}
 */
export function topicsPanelHtml({
  topics,
  trends,
  expandedIds,
  pages,
  status,
  nowMs,
  isNew,
  postOptions,
  limitTopicId = null,
}) {
  const trendsById = new Map(trends.map((t) => [t.topicId, t]));
  const watchedIds = new Set(topics.map((t) => t.topicId));
  const notice = Object.hasOwn(STATUS_NOTICES, status)
    ? `<p class="bsky-nav-watched-notice">${escapeHtml(STATUS_NOTICES[status])}</p>`
    : '';
  const watchedItems = topics.map((record) =>
    watchedTopicHtml(record, trendsById.get(record.topicId), {
      expanded: expandedIds.has(record.topicId),
      page: pages.get(record.topicId),
      hasTrends: trends.length > 0,
      nowMs,
      postOptions,
    })
  );
  const trendItems = trends.map((trend) =>
    trendHtml(trend, {
      watched: watchedIds.has(trend.topicId),
      isNew: isNew(trend.topicId),
      limited: trend.topicId === limitTopicId,
    })
  );
  const watched = watchedItems.length
    ? `<ul class="bsky-nav-watched-list">${watchedItems.join('')}</ul>`
    : emptyHtml(TOPICS_EMPTY_MESSAGE);
  const trending = trendItems.length
    ? `<ol class="bsky-nav-watched-list">${trendItems.join('')}</ol>`
    : emptyHtml(TRENDS_EMPTY_MESSAGE);
  // Filled in apart from the rest, as its numbers change while the lists stay the same
  const taggedLine = `<p class="bsky-nav-watched-section-empty" id="${TAGGED_LINE_ID}" hidden></p>`;
  return (
    notice +
    sectionHtml('watched', "Topics you're watching", watched) +
    sectionHtml('trending', 'Trending now', taggedLine + trending)
  );
}
