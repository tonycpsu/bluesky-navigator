// Pure view model and markup for the Watched tab's list. No DOM access; WatchedTab.js
// mounts the markup and wires the clicks.

import { escapeHtml } from '../utils.js';
import {
  activitySummary,
  depthLabel,
  profileUrl,
  relativeTime,
  replyUrl,
  NEEDS_LOGIN_MESSAGE,
} from './watchCopy.js';
import { MAX_DEPTH, depthOf } from './reach.js';
import { isReadHidden, isUnread } from './readMarks.js';
import { KIND_LABELS, WATCH_KINDS, resolveKinds } from './watchKinds.js';

export const WATCHED_EMPTY_MESSAGE =
  'No watched threads. Press w on a post, or click its bell, to watch it for new replies and quotes.';

const SAFE_PATH_BASE = 'https://bsky.app';
// eslint-disable-next-line no-control-regex
const SAFE_PATH_RE = /^\/(?![/\\])[^\s\\\u0000-\u001f\u007f]*$/;

/**
 * An in-app path for a link, or '#' for anything that isn't one (watch records can arrive
 * through remote sync, so never trust them to hold a safe URL).
 * @param {string} path
 * @returns {string}
 */
export function safeAppPath(path) {
  // One leading slash, no slash or backslash right after it, and no backslash, whitespace
  // or control characters anywhere: URL parsing treats a backslash as / and drops tabs
  if (typeof path !== 'string' || !SAFE_PATH_RE.test(path)) return '#';
  try {
    return new URL(path, SAFE_PATH_BASE).origin === SAFE_PATH_BASE ? path : '#';
  } catch {
    return '#';
  }
}

/**
 * Build the Watched tab's entries from watches already in list order.
 * @param {object[]} watches WatchRecord[] (e.g. from `watchService.getWatches()`)
 * @param {number} nowMs
 * @param {{reposts?: boolean, quotes?: boolean}} [follow] the global defaults, for records
 *   without their own kinds
 * @returns {object[]} one view model per watch, raw (unescaped) text
 */
export function buildWatchedEntries(watches, nowMs, follow) {
  // Read replies and quotes stay listed for a day, and stored for longer
  const listed = (posts) => (posts || []).filter((post) => !isReadHidden(post, nowMs));
  return watches.map((record) => ({
    postId: record.postId,
    kinds: resolveKinds(record, follow),
    depth: depthOf(record)?.depth ?? null,
    href: safeAppPath(record.url),
    author: record.authorHandle ? `@${record.authorHandle}` : record.authorDid || '',
    snippet: record.snippet || '',
    watchedLabel: `Watched ${relativeTime(record.watchedAt, nowMs)}`,
    unavailable: Boolean(record.unavailable),
    replies: listed(record.unseen).map((reply) => postEntry(reply, nowMs)),
    quotes: listed(record.quotes?.unseen).map((quote) => postEntry(quote, nowMs)),
    reposts: (record.reposts?.unseen || []).map((repost) => ({
      href: safeAppPath(profileUrl(repost)),
      name: repost.name || repost.handle || '',
      handle: repost.handle ? `@${repost.handle}` : '',
      time: relativeTime(repost.foundAt, nowMs),
    })),
    summary: activitySummary({
      replies: (record.unseen || []).filter(isUnread).length,
      reposts: (record.reposts?.unseen || []).length,
      quotes: (record.quotes?.unseen || []).filter(isUnread).length,
    }),
  }));
}

/** A reply's or quote's view model. */
function postEntry(post, nowMs) {
  return {
    href: safeAppPath(replyUrl(post)),
    name: post.authorName || post.authorHandle || '',
    handle: post.authorHandle ? `@${post.authorHandle}` : '',
    text: post.text || '',
    time: relativeTime(post.indexedAt, nowMs),
    isRead: !isUnread(post),
  };
}

function repostHtml(repost) {
  return `
      <li class="bsky-nav-watched-reply bsky-nav-watched-repost">
        <a class="bsky-nav-watched-reply-link" href="${escapeHtml(repost.href)}">
          <span class="bsky-nav-watched-reply-head">
            <span class="bsky-nav-watched-reply-name">${escapeHtml(repost.name)}</span>
            <span class="bsky-nav-watched-reply-handle">${escapeHtml(repost.handle)}</span>
            <span class="bsky-nav-watched-reply-time">${escapeHtml(repost.time)}</span>
            <span class="bsky-nav-watched-kind">Reposted</span>
          </span>
        </a>
      </li>`;
}

function replyHtml(reply, kind = 'reply') {
  const quoteClass = kind === 'quote' ? ' bsky-nav-watched-quote' : '';
  const readClass = reply.isRead ? ' bsky-nav-watched-reply-read' : '';
  const readLabel = reply.isRead ? '<span class="sr-only">Read</span>' : '';
  const kindLabel = kind === 'quote' ? '<span class="bsky-nav-watched-kind">Quoted</span>' : '';
  return `
      <li class="bsky-nav-watched-reply${quoteClass}${readClass}">
        <a class="bsky-nav-watched-reply-link" href="${escapeHtml(reply.href)}">
          <span class="bsky-nav-watched-reply-head">
            ${readLabel}
            <span class="bsky-nav-watched-reply-name">${escapeHtml(reply.name)}</span>
            <span class="bsky-nav-watched-reply-handle">${escapeHtml(reply.handle)}</span>
            <span class="bsky-nav-watched-reply-time">${escapeHtml(reply.time)}</span>
            ${kindLabel}
          </span>
          <span class="bsky-nav-watched-reply-text">${escapeHtml(reply.text)}</span>
        </a>
      </li>`;
}

/** The choice of how deep an entry's replies go. "All levels" is only there until one is chosen. */
function depthHtml({ depth = null }, isOff) {
  const depths = Array.from({ length: MAX_DEPTH }, (_, i) => i + 1);
  const options = (depth === null ? [null, ...depths] : depths).map((value) => {
    const selected = value === depth ? ' selected' : '';
    return `<option value="${value ?? ''}"${selected}>${escapeHtml(depthLabel(value))}</option>`;
  });
  return `
      <label class="bsky-nav-watched-depth">
        Depth
        <select data-watched-depth${isOff ? ' disabled' : ''}>${options.join('')}</select>
      </label>`;
}

/** The entry's Replies / Reposts / Quotes checkboxes and its depth: what the watch reports. */
function kindsHtml(entry) {
  const kinds = entry.kinds || { replies: true, reposts: false, quotes: false };
  const boxes = WATCH_KINDS.map(
    (kind) => `
        <label class="bsky-nav-watched-kind-toggle">
          <input type="checkbox" data-watched-kind="${kind}"${kinds[kind] ? ' checked' : ''}>
          ${escapeHtml(KIND_LABELS[kind])}
        </label>`
  ).join('');
  return `
    <fieldset class="bsky-nav-watched-kinds">
      <legend class="bsky-nav-watched-kinds-legend">Watch for</legend>${boxes}${depthHtml(entry, !kinds.replies)}
    </fieldset>`;
}

function entryHtml(entry) {
  const reposts = entry.reposts || [];
  const quotes = entry.quotes || [];
  const hasUnseen = reposts.length > 0 || [...entry.replies, ...quotes].some((p) => !p.isRead);
  const classes = ['bsky-nav-watched-entry'];
  if (hasUnseen) classes.push('bsky-nav-watched-entry-unseen');
  if (entry.unavailable) classes.push('bsky-nav-watched-entry-unavailable');
  const unavailable = entry.unavailable
    ? '<span class="bsky-nav-watched-unavailable">Post unavailable</span>'
    : '';
  const replies =
    entry.replies.length > 0
      ? `<ul class="bsky-nav-watched-replies">${entry.replies.map((r) => replyHtml(r)).join('')}</ul>`
      : '';
  const quoteList =
    quotes.length > 0
      ? `<ul class="bsky-nav-watched-replies bsky-nav-watched-quotes" aria-label="Quotes">${quotes.map((q) => replyHtml(q, 'quote')).join('')}</ul>`
      : '';
  const repostList =
    reposts.length > 0
      ? `<ul class="bsky-nav-watched-replies bsky-nav-watched-reposts" aria-label="New reposts">${reposts.map(repostHtml).join('')}</ul>`
      : '';
  const summary =
    hasUnseen && entry.summary
      ? `<span class="bsky-nav-watched-summary">${escapeHtml(entry.summary)}</span>`
      : '';
  const markSeen = hasUnseen
    ? '<button type="button" class="bsky-nav-watched-btn" data-watched-action="mark-seen">Mark seen</button>'
    : '';
  return `
  <li class="${classes.join(' ')}" data-post-id="${escapeHtml(entry.postId)}">
    <a class="bsky-nav-watched-entry-link" href="${escapeHtml(entry.href)}">
      <span class="bsky-nav-watched-author">${escapeHtml(entry.author)}</span>
      <span class="bsky-nav-watched-snippet">${escapeHtml(entry.snippet)}</span>
    </a>
    <div class="bsky-nav-watched-meta">
      <span class="bsky-nav-watched-since">${escapeHtml(entry.watchedLabel)}</span>
      ${summary}
      ${unavailable}
    </div>
    ${replies}
    ${quoteList}
    ${repostList}
    ${kindsHtml(entry)}
    <div class="bsky-nav-watched-actions">
      ${markSeen}
      <button type="button" class="bsky-nav-watched-btn" data-watched-action="unwatch">Stop watching</button>
    </div>
  </li>`;
}

/**
 * The Watched tab panel's inner markup. All text is escaped here.
 * @param {{entries: object[], hasApi: boolean}} options entries from buildWatchedEntries
 * @returns {string}
 */
export function watchedPanelHtml({ entries, hasApi }) {
  const notice = hasApi
    ? ''
    : `<p class="bsky-nav-watched-notice">${escapeHtml(NEEDS_LOGIN_MESSAGE)}</p>`;
  if (entries.length === 0) {
    return `${notice}<p class="bsky-nav-watched-empty">${escapeHtml(WATCHED_EMPTY_MESSAGE)}</p>`;
  }
  return `${notice}<ul class="bsky-nav-watched-list">${entries.map(entryHtml).join('')}</ul>`;
}
