// The bell's markup, and what it needs to know about a post: for Bluesky's own posts, those the
// script draws and the rows of What's new. No DOM access. watchButton.js brings bells up to date
// and handles their presses.

import { escapeHtml } from '../utils.js';
import { profileSegment } from './watchCopy.js';

export const WATCH_BUTTON_CLASS = 'bsky-nav-watch-btn';
export const ICON_CLASS = 'bsky-nav-watch-icon';
export const COUNT_CLASS = 'bsky-nav-watch-count';

/** On a bell that shows the post's own watch, whatever covers it. */
export const OWN_ATTR = 'data-own-watch';

/** The data attribute of a bell that holds each field of a WatchInfo. */
export const INFO_ATTRS = {
  postId: 'data-post-id',
  url: 'data-post-url',
  uri: 'data-post-uri',
  authorDid: 'data-author-did',
  authorHandle: 'data-author-handle',
  snippet: 'data-snippet',
};

/**
 * What a bell carries about a post the script draws.
 * @param {object} post PostView
 * @returns {object} WatchInfo
 */
export function bellInfoOf({ uri, author, record }) {
  const postId = uri.split('/').pop();
  return {
    postId,
    url: `/profile/${profileSegment(author.handle, author.did)}/post/${postId}`,
    uri,
    authorDid: author.did ?? null,
    authorHandle: author.handle ?? null,
    snippet: Array.from((record?.text || '').trim())
      .slice(0, 100)
      .join(''),
  };
}

/**
 * A bell, hidden and without its state until `refreshWatchButtons` has run on it, which it does
 * not while watching is turned off.
 * @param {object} info WatchInfo
 * @param {string} [className] more classes
 * @param {object} [options]
 * @param {boolean} [options.isOwn] it is about the post's own watch, also if one above covers it
 * @returns {string}
 */
export function bellHtml(info, className = '', { isOwn = false } = {}) {
  const attrs = Object.entries(INFO_ATTRS)
    .map(([field, attr]) => `${attr}="${escapeHtml(info[field] || '')}"`)
    .join(' ');
  return (
    `<button type="button" class="${`${WATCH_BUTTON_CLASS} ${className}`.trim()}" ${attrs}` +
    (isOwn ? ` ${OWN_ATTR}` : '') +
    // Right-click or long press opens the per-post watch menu (watchMenu.js)
    ' aria-pressed="false" aria-haspopup="menu" aria-expanded="false" hidden>' +
    `<span class="${ICON_CLASS}"></span><span class="${COUNT_CLASS}" hidden></span></button>`
  );
}
