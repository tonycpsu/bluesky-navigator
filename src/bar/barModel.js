// Pure model of the notification bar: stored watches, topics, announced topics and Bluesky's
// notifications in, groups and rows out. No DOM access and no services; all text is raw, to be
// escaped by the markup.

import { newsAction, subjectNoun } from '../news/newsToast.js';
import { unseenPosts, isLiveTopic } from '../topics/topicRecords.js';
import { TRENDING_DID } from '../topics/topicTrends.js';
import { isReadHidden, isUnread } from '../watch/readMarks.js';
import { timeOf } from '../watch/times.js';
import {
  INVALID_HANDLE,
  WATCHED_TAB_URL,
  profileUrl,
  relativeTime,
  replyUrl,
} from '../watch/watchCopy.js';
import { safeAppPath } from '../watch/watchedList.js';
import { isLive } from '../watch/watchRecords.js';

/** The least width of a taskbar button, the gap between two, and the width of "+2" (as in style.css). */
const TASK_MIN_PX = 96;
const TASK_GAP_PX = 4;
const MORE_TASKS_PX = 40;

/** The kinds of groups that start collapsed. */
const COLLAPSED_KINDS = new Set(['topic', 'likes', 'followers']);
/** Most accounts named in a heading; more than there is room for. */
const MAX_NAMES = 20;
/** How much of a liked post its heading has. */
const MAX_WORDS = 200;

const newestFirst = (a, b) => b.atMs - a.atMs;

/** An account's handle as it shows, or its DID as it is. */
const nameOf = (account) => (!account || account.startsWith('did:') ? account : `@${account}`);

const textOf = (value) => (typeof value === 'string' ? value.trim() : '');

/** A row; `atMs` orders rows, `time` is how long ago that was. `did` names one without a name. */
function row(key, kind, fields, nowMs) {
  const { uri = '', rkey = '', url, name, did, snippet, at, isRead } = fields;
  const handle = fields.handle === INVALID_HANDLE ? '' : fields.handle;
  return {
    key,
    kind,
    uri,
    rkey,
    href: safeAppPath(url),
    name: textOf(name) || handle || did || '',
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
    did: post.authorDid,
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
    did: repost.did,
    at: repost.foundAt,
    isRead: false,
  };
  return row(`repost:${repost.did}`, 'repost', fields, nowMs);
}

/**
 * Place rows of posts under each other: `above` is the key of the nearest listed reply above one, or
 * null, `to` who wrote the post it answers if that isn't listed, and `depth` how far in it goes. The
 * line for `to` stands where that post would be, so the row is one further in than the line.
 * @param {{entry: object, row: object}[]} replies
 * @returns {object[]} Row[], in no particular order
 */
function linkReplies(replies) {
  const lengthOf = ({ entry }) => entry.path?.length ?? 0;
  const placed = new Map();
  // From the top down. A path that is wrong can't make a circle then, as each is below a shorter one
  for (const reply of [...replies].sort((a, b) => lengthOf(a) - lengthOf(b))) {
    const { path = [], to } = reply.entry;
    const isAbove = (rkey) => placed.has(rkey) && lengthOf(placed.get(rkey)) < path.length;
    const nearest = path.findLast(isAbove);
    const above = placed.get(nearest)?.row;
    const isAnswerListed = path.length === 0 || nearest === path.at(-1);
    const { row } = reply;
    row.above = above?.key ?? null;
    row.to = isAnswerListed || !to ? '' : nameOf(to);
    row.depth = (above ? above.depth + 1 : 0) + (row.to ? 1 : 0);
    placed.set(reply.entry.rkey, reply);
  }
  return replies.map(({ row }) => row);
}

/**
 * Put reply rows in reading order: each one's answers below it, oldest first, and the conversations
 * with the newest reply first. What has a place already keeps it: a new conversation goes last, and
 * a new answer after the ones older than it.
 * @param {object[]} rows Row[], linked
 * @param {(row: object) => number} [placeOf] Infinity for a new one
 * @returns {object[]} Row[]
 */
function inConversations(rows, placeOf = () => Infinity) {
  const below = new Map();
  for (const r of rows) below.set(r.above, [...(below.get(r.above) ?? []), r]);
  // The place of a reply is that of the first of what is below it too: the post above them can be
  // new, or have gone and left them where they are
  const nodeOf = (r) => {
    const nodes = (below.get(r.key) ?? []).map(nodeOf);
    return {
      row: r,
      nodes,
      place: Math.min(placeOf(r), ...nodes.map((node) => node.place)),
      newestMs: Math.max(r.atMs, ...nodes.map((node) => node.newestMs)),
    };
  };
  const answersInOrder = (nodes) => {
    const isPlaced = (node) => node.place < Infinity;
    const ordered = nodes.filter(isPlaced).sort((a, b) => a.place - b.place);
    const fresh = nodes.filter((node) => !isPlaced(node)).sort((a, b) => a.row.atMs - b.row.atMs);
    for (const node of fresh) {
      const at = ordered.findLastIndex((other) => other.row.atMs <= node.row.atMs);
      ordered.splice(at + 1, 0, node);
    }
    return ordered;
  };
  const flat = ({ row: r, nodes }) => [r, ...answersInOrder(nodes).flatMap(flat)];
  // Of two new ones the places are no help: their difference is NaN
  return (below.get(null) ?? [])
    .map(nodeOf)
    .sort((a, b) => a.place - b.place || b.newestMs - a.newestMs)
    .flatMap(flat);
}

/** Whether `linkReplies` has placed a row. */
const isLinked = (r) => r.above !== undefined;

/** A group of rows, which come in their order. */
function rowGroup(key, kind, { title, name, by, snippet = '', href, ...more }, rows) {
  return {
    key,
    kind,
    title,
    ...(name && { name }),
    ...(by && { by }),
    ...more,
    snippet,
    href: safeAppPath(href),
    unread: rows.filter((r) => !r.isRead).length,
    newestMs: Math.max(0, ...rows.map((r) => r.atMs)),
    rows,
  };
}

function threadGroup(record, nowMs) {
  const listed = (entries) => (entries || []).filter((entry) => !isReadHidden(entry, nowMs));
  const rowOf = (kind) => (entry) => postRow(kind, kind, entry, !isUnread(entry), nowMs);
  const replies = listed(record.unseen).map((entry) => ({ entry, row: rowOf('reply')(entry) }));
  const by = nameOf(record.authorHandle || record.authorDid) || 'someone';
  const { postId, url, uri, authorDid, authorHandle, snippet } = record;
  return rowGroup(
    `thread:${record.postId}`,
    'thread',
    {
      title: `Thread by ${by}`,
      by,
      snippet: record.snippet,
      href: record.url,
      bell: { postId, url, uri, authorDid, authorHandle, snippet },
    },
    [
      ...inConversations(linkReplies(replies)),
      ...[
        ...listed(record.quotes?.unseen).map(rowOf('quote')),
        ...(record.reposts?.unseen || []).map((repost) => repostRow(repost, nowMs)),
      ].sort(newestFirst),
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
    })
    .sort(newestFirst);
  return rowGroup(
    `topic:${record.topicId}`,
    'topic',
    {
      title: `Topic: ${record.name}`,
      name: record.name,
      href: `/profile/${TRENDING_DID}/feed/${record.topicId}`,
    },
    rows
  );
}

/** What is shown of a trending topic, and where its page is. */
export function trendFields({ topicId, name, description, category, link }) {
  const isOurs = safeAppPath(link) !== '#';
  return {
    name: textOf(name) || topicId,
    text: textOf(description) || textOf(category),
    href: safeAppPath(isOurs ? link : `/profile/${TRENDING_DID}/feed/${topicId}`),
  };
}

/** The row of a trending topic. There is no post to read; it is no longer new once it is watched. */
function trendRow(trend, isWatched, nowMs) {
  const { topicId, at } = trend;
  const { name, text, href } = trendFields(trend);
  const fields = { url: href, name, snippet: text, at, isRead: isWatched };
  return { ...row(`trend:${topicId}`, 'trend', fields, nowMs), trend };
}

/** The new trending topics, whose heading names those not watched yet. */
function trendingGroup(announced, watchedIds, nowMs) {
  const rows = announced
    .map((trend) => trendRow(trend, watchedIds.has(trend.topicId), nowMs))
    .sort(newestFirst);
  const fresh = rows.filter((r) => !r.isRead);
  const title =
    fresh.length > 0
      ? `${fresh.length} new trending ${fresh.length === 1 ? 'topic' : 'topics'}`
      : 'Trending topics';
  const snippet = fresh.map((r) => r.name).join(' · ');
  return rowGroup('trending', 'trending', { title, snippet, href: WATCHED_TAB_URL }, rows);
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** The heading's name for an account. */
const shortName = ({ handle, name, did }) =>
  handle && handle !== INVALID_HANDLE ? `@${handle}` : textOf(name) || did;

/** Each account once, in the order of the items, and how many there are more than can be named. */
function namesOf(items) {
  const names = [...new Map(items.map(({ author }) => [author.did, shortName(author)])).values()];
  const rest = names.length - MAX_NAMES;
  return [...names.slice(0, MAX_NAMES), ...(rest > 0 ? [`${rest} more`] : [])].join(' · ');
}

/** What a row says of a like, repost or follow. "Followed" would be on every follower's. */
const PERSON_LABELS = {
  like: 'Liked',
  'like-via-repost': 'Liked your repost',
  repost: 'Reposted',
  'repost-via-repost': 'Reposted your repost',
  'starterpack-joined': 'Joined your starter pack',
};

/** The row of a person. There is no post to read; it leads to the profile, and is done with then. */
function personRow(item, nowMs) {
  const { id, kind, reason, author, at } = item;
  const fields = {
    url: profileUrl(author),
    name: author.name,
    handle: author.handle,
    did: author.did,
    at,
    isRead: false,
  };
  return {
    ...row(`${kind}:${id}`, kind, fields, nowMs),
    newsId: id,
    label: PERSON_LABELS[reason] ?? '',
    action: newsAction(item),
  };
}

/** What a post says, for a heading. */
function wordsOf(post, isOwn) {
  if (post === undefined) return '';
  if (post === null) return 'Deleted post';
  const text = textOf(post.record?.text).replace(/\s+/g, ' ') || 'Post without text';
  const words = Array.from(text).slice(0, MAX_WORDS).join('');
  return isOwn ? words : `${shortName(post.author)}: ${words}`;
}

/** The likes and reposts of one post, or likes of a feed, given newest first. */
function likesGroup(subjectUri, items, subjectOf, nowMs) {
  const [, , did, collection, rkey] = subjectUri.split('/');
  const isPost = collection === 'app.bsky.feed.post';
  const noun = subjectNoun(subjectUri);
  // A labeler's page is its profile
  const path = isPost || noun === 'feed' ? noun : '';
  const post = isPost ? subjectOf(subjectUri) : undefined;
  // What was reposted can be somebody else's
  const isOwn = !items.every(({ reason }) => reason.endsWith('-via-repost'));
  const rows = items.map((item) => personRow(item, nowMs));
  const count = (kind) => items.filter((item) => item.kind === kind).length;
  const [likes, reposts] = [count('like'), count('repost')];
  return rowGroup(
    `likes:${subjectUri}`,
    'likes',
    {
      title: [
        ...(likes > 0 ? [plural(likes, 'like', 'likes')] : []),
        ...(reposts > 0 ? [plural(reposts, 'repost', 'reposts')] : []),
      ].join(' and '),
      snippet: isPost ? wordsOf(post, isOwn) : noun === 'post' ? '' : `Your ${noun}`,
      href: did && `/profile/${did}${path ? `/${path}/${rkey}` : ''}`,
      names: namesOf(items),
      time: rows[0].time,
      ...(isPost && post !== null && { postUri: subjectUri }),
    },
    rows
  );
}

function followersGroup(items, nowMs) {
  const rows = items.map((item) => personRow(item, nowMs));
  const title = plural(items.length, 'new follower', 'new followers');
  const names = namesOf(items);
  return rowGroup('followers', 'followers', { title, names, time: rows[0].time }, rows);
}

const ANSWERS = [
  ['reply', 'reply', 'replies'],
  ['mention', 'mention', 'mentions'],
  ['quote', 'quote', 'quotes'],
];

/** "3 replies, mentions and quotes", or without a number once all are read. */
function answersTitle(items) {
  const isRead = items.every((item) => item.isRead);
  const kinds = ANSWERS.filter(([kind]) => items.some((item) => item.kind === kind)).map(
    ([, one, many]) => (items.length === 1 && !isRead ? one : many)
  );
  const text = [kinds.slice(0, -1).join(', '), kinds.at(-1)].filter(Boolean).join(' and ');
  return isRead ? text[0].toUpperCase() + text.slice(1) : `${items.length} ${text}`;
}

/** Replies, mentions and quotes, given newest first: one that answers another one is below it. */
function answersGroup(items, nowMs) {
  const byUri = new Map(items.map((item) => [item.uri, item]));
  const pathTo = (item) => {
    const path = [];
    const passed = new Set([item.uri]);
    let uri = item.parentUri;
    while (byUri.has(uri) && !passed.has(uri)) {
      passed.add(uri);
      path.unshift(uri);
      uri = byUri.get(uri).parentUri;
    }
    return path;
  };
  const linked = items.map((item) => {
    const { id, kind, uri, author, snippet, at, isRead } = item;
    const post = {
      uri,
      rkey: uri.split('/').pop(),
      authorDid: author.did,
      authorHandle: author.handle,
      authorName: author.name,
      text: snippet,
      indexedAt: at,
    };
    const listed = { ...postRow(kind, kind, post, isRead, nowMs), newsId: id };
    return { entry: { rkey: uri, path: pathTo(item) }, row: listed };
  });
  const fresh = items.filter((item) => !item.isRead);
  const newest = fresh.length > 0 ? fresh : items;
  return rowGroup(
    'answers',
    'answers',
    {
      title: answersTitle(items),
      names: namesOf(newest),
      time: relativeTime(newest[0].at, nowMs),
    },
    inConversations(linkReplies(linked))
  );
}

/** The groups of Bluesky's own notifications: likes by post, followers, and posts to read. */
function newsGroups(news, subjectOf, nowMs) {
  const items = [...news].sort((a, b) => timeOf(b.at) - timeOf(a.at));
  const ofKinds = (...kinds) => items.filter(({ kind }) => kinds.includes(kind));
  const bySubject = new Map();
  for (const item of ofKinds('like', 'repost')) {
    bySubject.set(item.subjectUri, [...(bySubject.get(item.subjectUri) ?? []), item]);
  }
  const followers = ofKinds('follow');
  const answers = ofKinds('reply', 'mention', 'quote');
  return [
    ...[...bySubject].map(([uri, likes]) => likesGroup(uri, likes, subjectOf, nowMs)),
    ...(followers.length > 0 ? [followersGroup(followers, nowMs)] : []),
    ...(answers.length > 0 ? [answersGroup(answers, nowMs)] : []),
  ];
}

/**
 * The bar's groups, unordered between themselves (see `arrange`), each with its rows in the order they
 * have as the panel opens: replies in conversations, the rest newest first.
 * @param {object} input
 * @param {object[]} [input.watches] WatchRecord[]
 * @param {object[]} [input.topics] TopicWatch[]
 * @param {object[]} [input.announced] as from the TopicService's `getAnnounced`; one that is among
 *   `topics` is watched
 * @param {object[]} [input.news] NewsItem[]
 * @param {(uri: string) => object|null|undefined} [input.subjectOf] as the NewsService's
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
  news = [],
  subjectOf = () => undefined,
  nowMs,
  postOptions,
  readTopicRows = [],
}) {
  const read = new Set(readTopicRows);
  const watched = topics.filter(isLiveTopic);
  const groups = [
    ...watches.filter(isLive).map((record) => threadGroup(record, nowMs)),
    ...watched.map((record) => topicGroup(record, nowMs, postOptions, read)),
  ].filter((group) => group.rows.length > 0);
  if (announced.length > 0) {
    groups.push(trendingGroup(announced, new Set(watched.map((t) => t.topicId)), nowMs));
  }
  return [...groups, ...newsGroups(news, subjectOf, nowMs)];
}

/** The kinds of groups of which every item counts. */
const COUNTED_KINDS = new Set(['thread', 'answers']);

/**
 * What the collapsed bar says: each unread item of a thread and each unread reply, mention or quote
 * counts. A topic, the trending line, a post that was liked and the followers count once each. The
 * newest item is a post or what somebody did: the trending line is named by its group.
 * @param {object[]} groups Group[]
 * @returns {{count: number, newest: object|null}} `newest` is the newest unread row
 */
export function summarize(groups) {
  const count = groups.reduce(
    (sum, g) => sum + (COUNTED_KINDS.has(g.kind) ? g.unread : Math.min(g.unread, 1)),
    0
  );
  const unread = groups.flatMap((g) => g.rows).filter((r) => !r.isRead && r.kind !== 'trend');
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
 * The keys of what the groups show, in order.
 * @param {object[]} groups Group[]
 * @returns {string[]}
 */
export function shownKeys(groups) {
  return groups.flatMap((g) => [g.key, ...g.rows.map((r) => rowId(g, r))]);
}

/**
 * What the reader has opened and closed. Topics, likes and followers start collapsed, all else
 * expanded.
 * @typedef {object} Folds
 * @property {Set<string>} expanded the keys of those groups whose rows are listed
 * @property {Set<string>} collapsed the keys of other groups, and the ids (`rowId`) of replies, whose
 *   rows are hidden. Ids of what isn't listed, or has nothing below it, do nothing
 */

/**
 * @param {string} id a group's key, which starts with its kind, or the id of a row in it
 * @returns {boolean} whether the group starts collapsed
 */
export const startsCollapsed = (id) => COLLAPSED_KINDS.has(id.split(/[: ]/, 1)[0]);

/**
 * @param {object} group
 * @param {Folds} folds
 * @returns {boolean|undefined} whether its rows are listed; undefined if it has none
 */
export function isGroupExpanded({ key, rows }, { expanded, collapsed }) {
  if (rows.length === 0) return undefined;
  return startsCollapsed(key) ? expanded.has(key) : !collapsed.has(key);
}

/**
 * The rows of a group that no collapsed one hides.
 * @param {object} group
 * @param {Folds} folds
 * @returns {{row: object, isExpanded: boolean|undefined, below: {count: number, unread: number}}[]}
 *   `below` is all below the row, hidden or not; `isExpanded` is undefined if that is nothing
 */
export function visibleRows(group, folds) {
  if (!isGroupExpanded(group, folds)) return [];
  const below = new Map(group.rows.map((r) => [r.key, { count: 0, unread: 0 }]));
  // A row comes after the one above it
  for (const r of [...group.rows].reverse()) {
    const above = below.get(r.above);
    if (!above) continue;
    const { count, unread } = below.get(r.key);
    above.count += count + 1;
    above.unread += unread + (r.isRead ? 0 : 1);
  }
  const closed = new Set();
  return group.rows.flatMap((r) => {
    const isHidden = closed.has(r.above);
    const isCollapsed = folds.collapsed.has(rowId(group, r));
    if (isHidden || isCollapsed) closed.add(r.key);
    if (isHidden) return [];
    const counts = below.get(r.key);
    return [{ row: r, isExpanded: counts.count > 0 ? !isCollapsed : undefined, below: counts }];
  });
}

/** When a group's newest unread item came, or its newest item if all are read. */
function newsMs(group) {
  const unread = group.rows.filter((r) => !r.isRead).map((r) => r.atMs);
  return unread.length > 0 ? Math.max(...unread) : group.newestMs;
}

/**
 * Order the groups. As the panel opens, those with unread items come first, by the newest of
 * those. After that, what is shown keeps its place and new groups and rows go at the end, but for
 * replies to one that is listed (see `inConversations`).
 * @param {object[]} groups Group[]
 * @param {string[]|null} previousKeys what the panel has shown (see `extendOrder`), or null as it
 *   opens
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
  return inPlace(sorted, (g) => g.key).map((g) => {
    const idOf = (r) => rowId(g, r);
    const replies = inConversations(
      g.rows.filter(isLinked),
      (r) => places.get(idOf(r)) ?? Infinity
    );
    const others = g.rows.filter((r) => !isLinked(r));
    return { ...g, rows: [...replies, ...inPlace(others, idOf)] };
  });
}

/**
 * What the panel has shown, for `arrange`: what it shows now, in that order, with what is gone still
 * after the key it followed, as Undo may bring it back.
 * @param {string[]} previousKeys
 * @param {string[]} keys `shownKeys` of what it shows now
 * @returns {string[]}
 */
export function extendOrder(previousKeys, keys) {
  const isShown = new Set(keys);
  const gone = new Map();
  let last = null;
  for (const key of previousKeys) {
    if (isShown.has(key)) last = key;
    else gone.set(last, [...(gone.get(last) ?? []), key]);
  }
  const goneAfter = (key) => gone.get(key) ?? [];
  return [...goneAfter(null), ...keys.flatMap((key) => [key, ...goneAfter(key)])];
}

/**
 * The groups that get a taskbar button, in its order: newest news first, but for the ones that have
 * a button already. Those keep their order after the new ones.
 * @param {object[]} groups Group[]
 * @param {string[]} previousKeys the keys of the groups this gave last time, in order
 * @returns {object[]} Group[]
 */
export function taskGroups(groups, previousKeys) {
  const placeOf = (group) => previousKeys.indexOf(group.key);
  return groups
    .filter((group) => group.unread > 0)
    .sort((a, b) => placeOf(a) - placeOf(b) || newsMs(b) - newsMs(a));
}

/**
 * How many taskbar buttons there is room for. If that is not all, room is left for "+2".
 * @param {number} total
 * @param {number} width in px
 * @returns {number}
 */
export function fitCount(total, width) {
  const fitting = (px) => Math.max(0, Math.floor((px + TASK_GAP_PX) / (TASK_MIN_PX + TASK_GAP_PX)));
  return fitting(width) >= total ? total : fitting(width - MORE_TASKS_PX - TASK_GAP_PX);
}
