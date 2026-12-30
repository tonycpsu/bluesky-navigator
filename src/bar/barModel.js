// Pure model of the notification bar: stored watches, topics and announced topics in, groups and
// rows out. No DOM access and no services; all text is raw, to be escaped by the markup.

import { unseenPosts, isLiveTopic } from '../topics/topicRecords.js';
import { TRENDING_DID } from '../topics/topicTrends.js';
import { isReadHidden, isUnread } from '../watch/readMarks.js';
import { timeOf } from '../watch/times.js';
import { WATCHED_TAB_URL, profileUrl, relativeTime, replyUrl } from '../watch/watchCopy.js';
import { safeAppPath } from '../watch/watchedList.js';
import { isLive } from '../watch/watchRecords.js';

const newestFirst = (a, b) => b.atMs - a.atMs;

/** A row; `atMs` orders rows, `time` is how long ago that was. */
function row(key, kind, { uri = '', rkey = '', url, name, handle, snippet, at, isRead }, nowMs) {
  return {
    key,
    kind,
    uri,
    rkey,
    href: safeAppPath(url),
    name: name || handle || '',
    handle: handle ? `@${handle}` : '',
    snippet: snippet || '',
    time: relativeTime(at, nowMs),
    atMs: timeOf(at),
    isRead,
  };
}

/** The row of a reply, quote or topic post. */
function postRow(kind, prefix, post, isRead, nowMs) {
  const fields = {
    uri: post.uri,
    rkey: post.rkey,
    url: replyUrl(post),
    name: post.authorName,
    handle: post.authorHandle,
    snippet: post.text,
    at: post.indexedAt,
    isRead,
  };
  return row(`${prefix}:${post.uri}`, kind, fields, nowMs);
}

/** A repost's row. There is no post to read, so it stays unread until it is removed. */
function repostRow(repost, nowMs) {
  const fields = {
    url: profileUrl(repost),
    name: repost.name,
    handle: repost.handle,
    at: repost.foundAt,
    isRead: false,
  };
  return row(`repost:${repost.did}`, 'repost', fields, nowMs);
}

/** A group of rows, which it puts newest first. */
function rowGroup(key, kind, { title, snippet = '', href }, rows) {
  rows.sort(newestFirst);
  return {
    key,
    kind,
    title,
    snippet,
    href: safeAppPath(href),
    unread: rows.filter((r) => !r.isRead).length,
    newestMs: rows[0]?.atMs ?? 0,
    rows,
  };
}

function threadGroup(record, nowMs) {
  const rowsOf = (kind, entries) =>
    (entries || [])
      .filter((entry) => !isReadHidden(entry, nowMs))
      .map((entry) => postRow(kind, kind, entry, !isUnread(entry), nowMs));
  const author = record.authorHandle ? `@${record.authorHandle}` : record.authorDid || '';
  return rowGroup(
    `thread:${record.postId}`,
    'thread',
    { title: `Thread by ${author}`, snippet: record.snippet, href: record.url },
    [
      ...rowsOf('reply', record.unseen),
      ...rowsOf('quote', record.quotes?.unseen),
      ...(record.reposts?.unseen || []).map((repost) => repostRow(repost, nowMs)),
    ]
  );
}

/** A topic's reported posts not yet seen, and those read in the bar. */
function topicGroup(record, nowMs, postOptions, read) {
  const wasRead = (p) => read.has(`topic:${record.topicId} post:${p.uri}`);
  // Posts read here are passed as unseen, so that one rule decides what may be shown
  const posts = (record.posts || []).map((p) => (wasRead(p) ? { ...p, seenAt: null } : p));
  const rows = unseenPosts({ ...record, posts }, postOptions)
    .filter((p) => p.reportedAt || wasRead(p))
    .map((p) => {
      const entry = { ...p, rkey: p.uri.split('/').pop() };
      return postRow('topicPost', 'post', entry, wasRead(p), nowMs);
    });
  return rowGroup(
    `topic:${record.topicId}`,
    'topic',
    { title: `Topic: ${record.name}`, href: `/profile/${TRENDING_DID}/feed/${record.topicId}` },
    rows
  );
}

/** The line about new trending topics, which has no rows. */
function trendingGroup(announced) {
  const count = announced.length;
  return {
    key: 'trending',
    kind: 'trending',
    title: `${count} new trending ${count === 1 ? 'topic' : 'topics'}`,
    snippet: '',
    href: WATCHED_TAB_URL,
    unread: count,
    newestMs: Math.max(...announced.map((topic) => timeOf(topic.at))),
    rows: [],
  };
}

/**
 * The bar's groups, unordered between themselves (see `arrange`), each with its rows newest first.
 * @param {object} input
 * @param {object[]} [input.watches] WatchRecord[]
 * @param {object[]} [input.topics] TopicWatch[]
 * @param {{topicId: string, name: string, link: string, at: string}[]} [input.announced]
 * @param {number} input.nowMs
 * @param {{includeUnfiltered?: boolean}} [input.postOptions] as for topicRecords' `unseenPosts`
 * @param {Iterable<string>} [input.readTopicRows] the rows (`rowId`) of topic posts read in the bar,
 *   to keep listed
 * @returns {object[]} Group[]
 */
export function buildGroups({
  watches = [],
  topics = [],
  announced = [],
  nowMs,
  postOptions,
  readTopicRows = [],
}) {
  const read = new Set(readTopicRows);
  const groups = [
    ...watches.filter(isLive).map((record) => threadGroup(record, nowMs)),
    ...topics.filter(isLiveTopic).map((record) => topicGroup(record, nowMs, postOptions, read)),
  ].filter((group) => group.rows.length > 0);
  if (announced.length > 0) groups.push(trendingGroup(announced));
  return groups;
}

/**
 * What the collapsed bar says: each unread thread item counts, and a topic or the trending line
 * counts once.
 * @param {object[]} groups Group[]
 * @returns {{count: number, newest: object|null}} `newest` is the newest unread row
 */
export function summarize(groups) {
  const count = groups.reduce(
    (sum, g) => sum + (g.kind === 'thread' ? g.unread : Math.min(g.unread, 1)),
    0
  );
  const unread = groups.flatMap((g) => g.rows).filter((r) => !r.isRead);
  return { count, newest: unread.sort(newestFirst)[0] ?? null };
}

/**
 * What names a row in the whole bar, as one reply can be in two groups.
 * @param {{key: string}} group
 * @param {{key: string}} r the row
 * @returns {string}
 */
export const rowId = (group, r) => `${group.key} ${r.key}`;

/** The id in a group's key, after its kind: a watched post's or a topic's. */
export const groupId = (group) => group.key.slice(group.key.indexOf(':') + 1);

/**
 * The keys of what the groups show, in order, for `arrange` to keep.
 * @param {object[]} groups Group[]
 * @returns {string[]}
 */
export function shownKeys(groups) {
  return groups.flatMap((g) => [g.key, ...g.rows.map((r) => rowId(g, r))]);
}

/** When a group's newest unread item came, or its newest item if all are read. */
function newsMs(group) {
  const unread = group.rows.filter((r) => !r.isRead).map((r) => r.atMs);
  return unread.length > 0 ? Math.max(...unread) : group.newestMs;
}

/**
 * Order the groups. As the panel opens, those with unread items come first, by the newest of
 * those. After that, what is shown keeps its place and new groups and rows go at the end.
 * @param {object[]} groups Group[]
 * @param {string[]|null} previousKeys `shownKeys` of what the panel shows, or null as it opens
 * @returns {object[]} Group[]
 */
export function arrange(groups, previousKeys) {
  const sorted = [...groups].sort(
    (a, b) => (b.unread > 0) - (a.unread > 0) || newsMs(b) - newsMs(a)
  );
  if (!previousKeys) return sorted;
  const places = new Map(previousKeys.map((key, i) => [key, i]));
  // Sorting is stable, so the new ones, all placed last, keep their order
  const inPlace = (items, idOf) => {
    const placeOf = (item) => places.get(idOf(item)) ?? places.size;
    return [...items].sort((a, b) => placeOf(a) - placeOf(b));
  };
  return inPlace(sorted, (g) => g.key).map((g) => ({
    ...g,
    rows: inPlace(g.rows, (r) => rowId(g, r)),
  }));
}
