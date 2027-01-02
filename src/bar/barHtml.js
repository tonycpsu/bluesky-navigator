// Markup of the notification bar: the summary and taskbar buttons in its row and the items of its
// panel. No DOM access; all text is escaped here. The items of one kind always have the same
// elements, so that BarPanel.js can bring a shown one up to date by its slots (`data-bar-slot`).

import { FILLED_BELL_SVG } from '../icons.js';
import { BELL_SVG } from '../topics/topicsPanel.js';
import { escapeHtml } from '../utils.js';
import { bellHtml } from '../watch/replyBell.js';
import { activitySummary } from '../watch/watchCopy.js';
import { isGroupExpanded, rowId, visibleRows } from './barModel.js';

/** How many rows a group lists at first, and how many "Show more" adds. */
export const ROWS_PER_PAGE = 10;

/** The last level that is indented; as deep as style.css goes. */
const MAX_LEVEL = 4;

const KIND_LABELS = { quote: 'Quoted', repost: 'Reposted', mention: 'Mentioned you' };

/** The groups without a page of their own: a press on the heading opens and closes them. */
const TOGGLE_KINDS = new Set(['topic', 'followers', 'answers']);
/** The groups whose title has the number. */
const COUNTED_IN_TITLE = new Set(['trending', 'likes', 'followers']);

const span = (name, text) =>
  `<span class="bsky-nav-bar-${name}" data-bar-slot="${name}">${escapeHtml(text)}</span>`;

/** What is new in a group, or '' if all of it is read. */
function newsText({ kind, unread, rows }) {
  if (COUNTED_IN_TITLE.has(kind) || unread === 0) return '';
  // So has this one's, until some are read
  if (kind === 'answers') return unread < rows.length ? `${unread} new` : '';
  if (kind === 'topic') return `${unread} new ${unread === 1 ? 'post' : 'posts'}`;
  const count = (rowKind) => rows.filter((row) => row.kind === rowKind && !row.isRead).length;
  return activitySummary({
    replies: count('reply'),
    reposts: count('repost'),
    quotes: count('quote'),
  });
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** What is hidden, given as its parts, e.g. "3 replies, 2 new". */
const hiddenText = (parts, unread) =>
  [...parts, ...(unread > 0 ? [`${unread} new`] : [])].join(', ');

/** What the heading of a collapsed group says: with all of it new, no more than otherwise. */
function collapsedText(group) {
  const { kind, rows, unread } = group;
  if (COUNTED_IN_TITLE.has(kind) || kind === 'answers' || unread === rows.length) {
    return newsText(group);
  }
  if (kind === 'topic') return hiddenText([plural(rows.length, 'post', 'posts')], unread);
  const parts = [
    ['reply', 'reply', 'replies'],
    ['repost', 'repost', 'reposts'],
    ['quote', 'quote', 'quotes'],
  ].flatMap(([rowKind, one, many]) => {
    const count = rows.filter((row) => row.kind === rowKind).length;
    return count > 0 ? [plural(count, one, many)] : [];
  });
  return hiddenText(parts, unread);
}

/** The state of what can be collapsed; nothing if there is nothing below it. */
const expandedAttr = (isExpanded) =>
  isExpanded === undefined ? '' : ` aria-expanded="${isExpanded}"`;

/**
 * The arrow of a row or heading, for the mouse and for touch: keys have the row itself, which says
 * the same. It is there but hidden with nothing below.
 */
const arrowHtml = (label, isExpanded) =>
  '<button type="button" class="bsky-nav-bar-fold" data-bar-slot="fold" data-bar-action="fold"' +
  ` tabindex="-1" aria-label="${escapeHtml(label)}"${expandedAttr(isExpanded)}` +
  `${isExpanded === undefined ? ' hidden' : ''}></button>`;

/** A thread's title is short to the eye and in words for screen readers. */
function titleHtml({ kind, title, by }) {
  if (TITLE_ICONS[kind]) {
    const icon = `<span class="bsky-nav-bar-title-icon" aria-hidden="true">${TITLE_ICONS[kind]}</span>`;
    return `<span class="bsky-nav-bar-title">${icon}<span data-bar-slot="title">${escapeHtml(title)}</span></span>`;
  }
  if (kind !== 'thread') return span('title', title);
  return (
    '<span class="bsky-nav-bar-title"><span aria-hidden="true">🧵 </span>' +
    `<span class="sr-only">Thread by </span><span data-bar-slot="title">${escapeHtml(by)}</span></span>`
  );
}

/** Marks a group of reposts alone, whose icon is another. */
const kindClass = ({ kind, rows }) =>
  kind === 'likes' && rows.every((row) => row.kind === 'repost') ? ' bsky-nav-bar-reposts' : '';

function headingHtml(group, isExpanded) {
  const { key, kind, title, name, snippet, href, bell, names, time } = group;
  const watched = {
    // Without a slot, as those of the rows
    thread: () => bellHtml(bell ?? { postId: '' }, 'bsky-nav-bar-bell', { isOwn: true }),
    topic: () =>
      `<button type="button" class="bsky-nav-bar-watch" data-bar-slot="watch" data-bar-action="unwatch" tabindex="-1" title="Stop watching" aria-pressed="true" aria-label="${escapeHtml(`Watch ${name || title}`)}">${BELL_SVG}</button>`,
  };
  const count = isExpanded === false ? collapsedText(group) : newsText(group);
  // The rows name the topics themselves
  const words = kind === 'trending' && isExpanded ? '' : snippet;
  const isClosed = isExpanded === false;
  const who =
    names === undefined
      ? ''
      : `<span class="bsky-nav-bar-who">${span('names', isClosed ? names : '')}${span('time', isClosed ? time : '')}</span>`;
  const text =
    `${titleHtml(group)}${span('group-count', count)}` +
    `${kind === 'followers' || kind === 'answers' ? '' : span('group-snippet', words)}${who}`;
  // Of two posts with as many likes each, their words tell which it is
  const label = kind === 'likes' ? titleAndNames(group) : title;
  const isToggle = TOGGLE_KINDS.has(kind);
  const main = `class="bsky-nav-bar-main" data-bar-slot="main" data-bar-focus tabindex="-1"${expandedAttr(isExpanded)}`;
  const link = `<a ${main} href="${escapeHtml(href)}">${text}</a>`;
  const toggle = `<button type="button" ${main} data-bar-action="toggle">${text}</button>`;
  return `
    <li class="bsky-nav-bar-group bsky-nav-bar-group-${kind}${kindClass(group)}" data-bar-key="${escapeHtml(key)}">
      ${isToggle ? '' : arrowHtml(`What is new: ${label}`, isExpanded)}
      <h3 class="bsky-nav-bar-heading">${isToggle ? toggle : link}</h3>
      ${watched[kind]?.() ?? ''}
      <button type="button" class="bsky-nav-bar-clear" data-bar-slot="clear" data-bar-action="clear" tabindex="-1" aria-label="Mark all: ${escapeHtml(label)}">Mark all</button>
    </li>`;
}

/**
 * What the bell of a row's post carries.
 * @param {object} row Row, with a post of its own
 * @returns {object} WatchInfo
 */
export function rowBellInfo({ uri, rkey, href, handle, snippet }) {
  return {
    postId: rkey,
    url: href,
    uri,
    authorDid: uri.split('/')[2] || null,
    authorHandle: handle.replace(/^@/, '') || null,
    snippet,
  };
}

/** What screen readers hear before a row. */
function rowNote(isRead, to) {
  if (!to) return isRead ? 'Read' : '';
  return isRead ? `Read, answer to ${to}` : `Answer to ${to}`;
}

export const MUTE_ICON = '<span aria-hidden="true">🚫</span>';

/** The attributes of a trending topic's bell, Mute and ×, here and in the topics bar. */
export function trendButtonAttrs(name, isWatched) {
  return {
    // `aria-pressed` says whether it is watched, so the label stays the same
    watch: {
      title: isWatched ? 'Stop watching' : 'Watch for new posts',
      'aria-pressed': String(isWatched),
      'aria-label': `Watch ${name}`,
    },
    mute: { title: 'Mute topic', 'aria-label': `Mute topic: ${name}` },
    remove: { title: 'Dismiss', 'aria-label': `Dismiss: ${name}` },
  };
}

const attrsHtml = (attrs) =>
  Object.entries(attrs)
    .map(([name, value]) => `${name}="${escapeHtml(value)}"`)
    .join(' ');

/**
 * A trending topic's row, with a bell, Mute and × of its own: those of posts are for threads.
 * @param {object} topic raw texts, but `afterName` and `time`, which are markup
 * @returns {string}
 */
export function trendItemHtml(topic) {
  const { id, className, href, name, snippet, isWatched } = topic;
  const { afterName = '', time = '' } = topic;
  const { watch, mute, remove } = trendButtonAttrs(name, isWatched);
  return `
    <li class="bsky-nav-bar-item bsky-nav-bar-trend${className ? ` ${className}` : ''}" data-bar-key="${escapeHtml(id)}">
      <a class="bsky-nav-bar-main" data-bar-slot="main" data-bar-focus tabindex="-1" href="${escapeHtml(href)}">
        ${span('name', name)}
        ${afterName}
        ${span('snippet', snippet)}
        ${time}
      </a>
      ${trendButton('watch', attrsHtml(watch), BELL_SVG)}
      ${trendButton('mute', attrsHtml(mute), MUTE_ICON)}
      ${trendButton('remove', attrsHtml(remove), '×')}
    </li>`;
}

const trendButton = (action, attrs, content) =>
  `<button type="button" class="bsky-nav-bar-${action}" data-bar-slot="${action}" data-bar-action="${action}" tabindex="-1" ${attrs}>${content}</button>`;

/** The row of a new trending topic, which is dimmed once it is watched. */
function trendHtml(group, { row }) {
  const { href, name, snippet, time, isRead: isWatched } = row;
  return trendItemHtml({
    id: rowId(group, row),
    className: isWatched ? 'bsky-nav-bar-read' : '',
    href,
    name,
    snippet,
    isWatched,
    time: span('time', time),
  });
}

function rowHtml(group, visible, isReading) {
  if (visible.row.kind === 'trend') return trendHtml(group, visible);
  const { row, isExpanded, below } = visible;
  const { kind, href, name, handle, snippet, time, to = '', depth = 0, label, action } = row;
  // One more than the last, for the line about `to`: there it is no further out than the row
  const level = Math.min(depth, MAX_LEVEL) + 1;
  // Reading a post marks it read at once, which shows only when the reader has left it
  const isRead = row.isRead && !isReading;
  // Of somebody who liked, reposted or followed there is no post
  const isPerson = label !== undefined;
  // One person can have liked and reposted the post
  const removed = isPerson && action ? `${name}, ${action}` : name;
  const kindLabel = label ?? KIND_LABELS[kind];
  // What answers the reader is what a watched thread lists as replies, also a mention or quote
  const isAnswer = kind === 'reply' || group.kind === 'answers';
  // Without a slot: it is brought up to date with the page's other bells
  const bell = isAnswer ? bellHtml(rowBellInfo(row), 'bsky-nav-bar-bell') : '';
  const arrow = isAnswer ? arrowHtml(`Replies to ${name}`, isExpanded) : '';
  const hidden =
    isExpanded === false ? hiddenText([plural(below.count, 'reply', 'replies')], below.unread) : '';
  return `
    <li class="bsky-nav-bar-item bsky-nav-bar-level-${level}${isPerson ? ' bsky-nav-bar-person' : ''}${group.kind === 'answers' ? ' bsky-nav-bar-answer' : ''}${isRead ? ' bsky-nav-bar-read' : ''}" data-bar-key="${escapeHtml(rowId(group, row))}">
      <span class="bsky-nav-bar-to" aria-hidden="true" data-bar-slot="to">${to && `↳ to ${escapeHtml(to)}`}</span>
      ${arrow}
      <a class="bsky-nav-bar-main" data-bar-slot="main" data-bar-focus tabindex="-1"${expandedAttr(isExpanded)} href="${escapeHtml(href)}">
        <span class="sr-only" data-bar-slot="read">${escapeHtml(rowNote(isRead, to))}</span>
        ${span('name', name)}
        ${span('handle', handle)}
        ${kindLabel ? `<span class="bsky-nav-watched-kind">${escapeHtml(kindLabel)}</span>` : ''}
        ${span('snippet', snippet)}
        ${isAnswer ? span('below', hidden) : ''}
        ${span('time', time)}
      </a>
      ${bell}
      <button type="button" class="bsky-nav-bar-remove" data-bar-slot="remove" data-bar-action="remove" tabindex="-1" title="Remove" aria-label="Remove: ${escapeHtml(removed)}">×</button>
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
 * rest. What is hidden below a collapsed row or heading isn't among them.
 * @param {object[]} groups Group[], arranged
 * @param {import('./barModel.js').Folds & object} view
 * @param {Map<string, number>} view.shown how many rows a group lists, where not `ROWS_PER_PAGE`
 * @param {string} [view.readingId] the id of the row whose post is open below it
 * @returns {{id: string, group: object, row?: object, isExpanded?: boolean, below?: object,
 *   html: string}[]} `id` is the item's `data-bar-key`; only a row's item has `row` and `below`, and
 *   only what has something below it `isExpanded` (see `visibleRows`)
 */
export function barItems(groups, { expanded, collapsed, shown, readingId }) {
  const folds = { expanded, collapsed };
  return groups.flatMap((group) => {
    const isExpanded = isGroupExpanded(group, folds);
    const listed = visibleRows(group, folds);
    const rows = listed.slice(0, shown.get(group.key) ?? ROWS_PER_PAGE);
    const items = [
      { id: group.key, group, isExpanded, html: headingHtml(group, isExpanded) },
      ...rows.map((visible) => {
        const id = rowId(group, visible.row);
        return { id, group, ...visible, html: rowHtml(group, visible, id === readingId) };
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

/**
 * Everything in a panel but its items.
 * @param {{title: string, button?: string, empty: string}} parts `button` is markup, the others text;
 *   `empty` shows while there are no items
 * @returns {string}
 */
export const panelHtml = ({ title, button = '', empty }) => `
  <div class="bsky-nav-bar-top">
    <h2 class="bsky-nav-bar-panel-title">${escapeHtml(title)}</h2>
    ${button}
  </div>
  <ul class="bsky-nav-bar-list"></ul>
  <p class="bsky-nav-bar-empty">${escapeHtml(empty)}</p>`;

/** The panel of What's new. */
export const PANEL_HTML = panelHtml({
  title: "What's new",
  button:
    '<button type="button" class="bsky-nav-bar-clear" data-bar-action="clear-all" aria-label="Mark all: everything">Mark all</button>',
  empty: 'Nothing new',
});

/** "2 new trending topics: One · Another" */
const titleAndNames = ({ title, snippet }) => [title, snippet].filter(Boolean).join(': ');

/** The newest item in one line; without a post, that is the trending line. */
function newestText(newest, groups) {
  if (!newest) {
    const trending = groups.find((group) => group.kind === 'trending');
    return trending ? titleAndNames(trending) : '';
  }
  const who = newest.handle || newest.name;
  if (newest.action) return `${who} ${newest.action}`;
  if (newest.kind === 'repost') return `${who} reposted`;
  const said = newest.kind === 'mention' ? `${who} mentioned you` : who;
  return newest.snippet ? `${said}: “${newest.snippet}”` : said;
}

/**
 * The name of the button in the bar's row for screen readers, with all that it shows.
 * @param {object} summary as for `summaryHtml`
 * @returns {string} not escaped
 */
export function toggleLabel({ count, newest, groups, isOpen, isTaskbar }) {
  if (count === 0) return "What's new, nothing new";
  const news = isOpen || isTaskbar ? '' : newestText(newest, groups);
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
 * @param {boolean} [summary.isTaskbar] the buttons beside it say what is new, so the newest item is
 *   left out
 * @returns {string}
 */
export function summaryHtml({ count, newest, groups, isOpen, isTaskbar }) {
  if (count === 0) return '';
  const news = isOpen || isTaskbar ? '' : newestText(newest, groups);
  return `<span class="bsky-nav-bar-count">${count} new</span> <span class="bsky-nav-bar-newest">${escapeHtml(news)}</span>`;
}

export const TRENDING_SVG =
  '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l6-6 4 4 8-8M15 7h6v6"/></svg>';
export const iconSvg = (path, attrs = '') =>
  `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"${attrs}><path d="${path}"/></svg>`;
// Both, as a group can get its first like later: style.css shows one of them
const LIKES_SVG =
  iconSvg(
    'M20.8 4.6a5.5 5.5 0 0 0-7.8 0l-1 1-1-1a5.5 5.5 0 0 0-7.8 7.8l8.8 8.8 8.8-8.8a5.5 5.5 0 0 0 0-7.8z',
    ' class="bsky-nav-bar-like-icon"'
  ) +
  iconSvg(
    'M17 1l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3',
    ' class="bsky-nav-bar-repost-icon"'
  );
const FOLLOWERS_SVG = iconSvg(
  'M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M8.5 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8M20 8v6M23 11h-6'
);
const ANSWERS_SVG = iconSvg('M9 14L4 9l5-5M20 20v-7a4 4 0 0 0-4-4H4');
const TITLE_ICONS = {
  trending: TRENDING_SVG,
  likes: LIKES_SVG,
  followers: FOLLOWERS_SVG,
  answers: ANSWERS_SVG,
};
const TASK_ICONS = { ...TITLE_ICONS, thread: FILLED_BELL_SVG, topic: '#' };

/**
 * A group's button in the taskbar. The trending one has the names of the topics, one of likes the
 * post's words, and those of followers and answers the people.
 * @param {object} group Group with unread items
 * @param {object} options
 * @param {boolean} options.isCurrent whether the reader is in it in the open panel
 * @returns {string}
 */
export function taskHtml(group, { isCurrent }) {
  const { key, kind, title, name, by, snippet, names, unread } = group;
  const words = snippet || names;
  const fullTitle = TITLE_ICONS[kind] ? titleAndNames({ title, snippet: words }) : title;
  const shownTitle = kind === 'thread' ? `🧵 ${by}` : fullTitle;
  const [label, tooltip] = [fullTitle, shownTitle].map((text) =>
    escapeHtml([text, newsText(group)].filter(Boolean).join(': '))
  );
  const icon = TASK_ICONS[kind];
  // Of a link the little room there is goes to what tells it apart
  const text = (name || words || shownTitle).replace(/^https?:\/\/(www\.)?(?=\S)/i, '');
  return (
    `<button type="button" class="bsky-nav-bar-task${kindClass(group)}" data-bar-task="${escapeHtml(key)}"` +
    ` title="${tooltip}" aria-label="${label}"${isCurrent ? ' aria-current="true"' : ''}>` +
    `<span class="bsky-nav-bar-task-icon" aria-hidden="true">${icon}</span>` +
    span('task-text', text) +
    span('task-count', String(unread)) +
    '</button>'
  );
}

/**
 * The button for the groups the taskbar has no room for.
 * @param {number} count
 * @returns {string}
 */
export function moreTasksHtml(count) {
  const label = `${count} more with news`;
  return (
    '<button type="button" class="bsky-nav-bar-task bsky-nav-bar-more-tasks"' +
    ` title="${label}" aria-label="${label}">${span('task-text', `+${count}`)}</button>`
  );
}
