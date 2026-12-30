// Markup of the notification bar: the summary in its row and the items of its panel. No DOM
// access; all text is escaped here. The items of one kind always have the same elements, so that
// BarPanel.js can bring a shown one up to date by its slots (`data-bar-slot`).

import { escapeHtml } from '../utils.js';
import { activitySummary } from '../watch/watchCopy.js';
import { rowId } from './barModel.js';

/** How many rows a group lists at first, and how many "Show more" adds. */
export const ROWS_PER_PAGE = 10;

const KIND_LABELS = { quote: 'Quoted', repost: 'Reposted' };

const span = (name, text) =>
  `<span class="bsky-nav-bar-${name}" data-bar-slot="${name}">${escapeHtml(text)}</span>`;

/** What is new in a group, or '' if all of it is read. */
function newsText({ kind, unread, rows }) {
  if (kind === 'trending' || unread === 0) return '';
  if (kind === 'topic') return `${unread} new ${unread === 1 ? 'post' : 'posts'}`;
  const count = (rowKind) => rows.filter((row) => row.kind === rowKind && !row.isRead).length;
  return activitySummary({
    replies: count('reply'),
    reposts: count('repost'),
    quotes: count('quote'),
  });
}

function headingHtml(group, isExpanded) {
  const { key, kind, title, snippet, href } = group;
  const text = `${span('title', title)}${span('group-count', newsText(group))}${span('group-snippet', snippet)}`;
  const main = 'class="bsky-nav-bar-main" data-bar-slot="main" data-bar-focus tabindex="-1"';
  const link = `<a ${main} href="${escapeHtml(href)}">${text}</a>`;
  const toggle = `<button type="button" ${main} data-bar-action="toggle" aria-expanded="${isExpanded}">${text}</button>`;
  return `
    <li class="bsky-nav-bar-group" data-bar-key="${escapeHtml(key)}">
      <h3 class="bsky-nav-bar-heading">${kind === 'topic' ? toggle : link}</h3>
      <button type="button" class="bsky-nav-bar-clear" data-bar-slot="clear" data-bar-action="clear" tabindex="-1" aria-label="Mark all: ${escapeHtml(title)}">Mark all</button>
    </li>`;
}

function rowHtml(group, row, isReading) {
  const { kind, href, name, handle, snippet, time } = row;
  // Reading a post marks it read at once, which shows only when the reader has left it
  const isRead = row.isRead && !isReading;
  const kindLabel = KIND_LABELS[kind];
  return `
    <li class="bsky-nav-bar-item${isRead ? ' bsky-nav-bar-read' : ''}" data-bar-key="${escapeHtml(rowId(group, row))}">
      <a class="bsky-nav-bar-main" data-bar-slot="main" data-bar-focus tabindex="-1" href="${escapeHtml(href)}">
        <span class="sr-only" data-bar-slot="read">${isRead ? 'Read' : ''}</span>
        ${span('name', name)}
        ${span('handle', handle)}
        ${kindLabel ? `<span class="bsky-nav-watched-kind">${kindLabel}</span>` : ''}
        ${span('snippet', snippet)}
        ${span('time', time)}
      </a>
      <button type="button" class="bsky-nav-bar-remove" data-bar-slot="remove" data-bar-action="remove" tabindex="-1" title="Remove" aria-label="Remove: ${escapeHtml(name)}">×</button>
    </li>`;
}

function moreHtml(id, count) {
  return `
    <li class="bsky-nav-bar-more" data-bar-key="${escapeHtml(id)}">
      <button type="button" class="bsky-nav-watched-btn" data-bar-slot="main" data-bar-focus data-bar-action="more" tabindex="-1">Show ${count} more</button>
    </li>`;
}

/**
 * The panel's items in order: each group's heading, the rows shown of it, and a button for the
 * rest.
 * @param {object[]} groups Group[], arranged
 * @param {object} view
 * @param {Set<string>} view.expanded keys of the topics whose posts are listed
 * @param {Map<string, number>} view.shown how many rows a group lists, where not `ROWS_PER_PAGE`
 * @param {string} [view.readingId] the id of the row whose post is open below it
 * @returns {{id: string, group: object, row?: object, html: string}[]} `id` is the item's
 *   `data-bar-key`; only a row's item has `row`
 */
export function barItems(groups, { expanded, shown, readingId }) {
  return groups.flatMap((group) => {
    const isExpanded = expanded.has(group.key);
    const listed = group.kind === 'topic' && !isExpanded ? [] : group.rows;
    const rows = listed.slice(0, shown.get(group.key) ?? ROWS_PER_PAGE);
    const items = [
      { id: group.key, group, html: headingHtml(group, isExpanded) },
      ...rows.map((row) => {
        const id = rowId(group, row);
        return { id, group, row, html: rowHtml(group, row, id === readingId) };
      }),
    ];
    const rest = listed.length - rows.length;
    if (rest > 0) {
      const id = `more ${group.key}`;
      items.push({ id, group, html: moreHtml(id, Math.min(rest, ROWS_PER_PAGE)) });
    }
    return items;
  });
}

/**
 * What opens below a row to read its post: the start of the post until the whole of it takes its
 * place (OpenPost.js), and the link to its page.
 * @param {object} row Row
 * @returns {string}
 */
export function openPostHtml({ snippet, href, name }) {
  return `
    <div class="bsky-nav-bar-post" data-bsky-nav-keep-focus>
      <div class="bsky-nav-bar-post-body">
        <p class="bsky-nav-bar-post-start">${escapeHtml(snippet)}</p>
        <p class="bsky-nav-bar-post-note" role="status">${snippet ? '' : 'Loading…'}</p>
      </div>
      <a class="bsky-nav-bar-post-open" href="${escapeHtml(href)}" aria-label="Open: ${escapeHtml(name)}">Open</a>
    </div>`;
}

/** Everything in the panel but its items. */
export const PANEL_HTML = `
  <div class="bsky-nav-bar-top">
    <h2 class="bsky-nav-bar-panel-title">What's new</h2>
    <button type="button" class="bsky-nav-bar-clear" data-bar-action="clear-all" aria-label="Mark all: everything">Mark all</button>
  </div>
  <ul class="bsky-nav-bar-list"></ul>
  <p class="bsky-nav-bar-empty">Nothing new</p>`;

/** The newest item in one line; without a post, that is the trending line. */
function newestText(newest, groups) {
  if (!newest) return groups.find((group) => group.kind === 'trending')?.title ?? '';
  const who = newest.handle || newest.name;
  if (newest.kind === 'repost') return `${who} reposted`;
  return newest.snippet ? `${who}: “${newest.snippet}”` : who;
}

/**
 * The name of the button in the bar's row for screen readers, with all that it shows.
 * @param {object} summary as for `summaryHtml`
 * @returns {string} not escaped
 */
export function toggleLabel({ count, newest, groups, isOpen }) {
  if (count === 0) return "What's new, nothing new";
  const news = isOpen ? '' : newestText(newest, groups);
  return ["What's new", `${count} new`, news].filter(Boolean).join(', ');
}

/**
 * What the button in the bar's row says: how many items are new and, while the panel is closed,
 * the newest one. With nothing new it is only its arrow.
 * @param {object} summary
 * @param {number} summary.count
 * @param {object|null} summary.newest Row
 * @param {object[]} summary.groups Group[]
 * @param {boolean} summary.isOpen
 * @returns {string}
 */
export function summaryHtml({ count, newest, groups, isOpen }) {
  if (count === 0) return '';
  const news = isOpen ? '' : newestText(newest, groups);
  return `<span class="bsky-nav-bar-count">${count} new</span> <span class="bsky-nav-bar-newest">${escapeHtml(news)}</span>`;
}
