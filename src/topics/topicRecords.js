// Pure helpers for watched-topic records: finding new posts, deciding when a topic is due or
// has ended, marking seen and reported, tombstones, and merging copies from other tabs and
// devices.

import { timeOf } from '../watch/times.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Most topics that can be watched at once, not counting ended ones. */
export const MAX_ACTIVE_TOPICS = 20;
/** Most topics that can be watched, ended ones included. */
export const MAX_TOPICS = 50;
/** Most post URIs a topic keeps in `known`. */
export const MAX_KNOWN_POSTS = 1000;
/** Most new posts a topic keeps in `posts`. */
export const MAX_TOPIC_POSTS = 200;
/** A topic with this many posts indexed in the last hour is busy. */
export const BUSY_POSTS_PER_HOUR = 10;
/** Least time between alerts for a busy topic. */
export const BUSY_DUE_MS = 3 * HOUR_MS;
/** Least time between alerts for a topic that is not busy. */
export const DUE_MS = HOUR_MS;
/** A topic whose newest post is older than this has ended. */
export const TOPIC_ENDED_MS = DAY_MS;
/** How often an ended topic is checked. */
export const ENDED_CHECK_MS = HOUR_MS;
/** How long after ending a topic is still checked while off the trending list. */
export const ENDED_CHECK_FOR_MS = 7 * DAY_MS;
/** How long a seen post stays listed (ended topics keep theirs). */
export const SEEN_LISTED_MS = DAY_MS;
/** How long a tombstone is kept so removals propagate before it is deleted. */
export const TOPIC_TOMBSTONE_TTL_MS = 30 * DAY_MS;

function isoOf(ms) {
  return new Date(ms).toISOString();
}

/** The later of two ISO timestamps (either may be null). */
function laterOf(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  const diff = timeOf(b) - timeOf(a);
  if (diff !== 0) return diff > 0 ? b : a;
  return b > a ? b : a;
}

/** The earlier of two ISO timestamps (either may be null). */
function earlierOf(a, b) {
  if (!a || !b) return a || b || null;
  return laterOf(a, b) === a ? b : a;
}

/** A record's `known`, or none if storage lost it. */
function knownOf(record) {
  return Array.isArray(record.known) ? record.known : [];
}

/** A record's `posts`, or none if storage lost them. */
function postsOf(record) {
  return Array.isArray(record.posts) ? record.posts : [];
}

/** The same record, with `known` and `posts` restored if they were missing. */
function withLists(record) {
  if (Array.isArray(record.known) && Array.isArray(record.posts)) return record;
  return { ...record, known: knownOf(record), posts: postsOf(record) };
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Newest first, with the URI breaking ties so that every device orders alike. */
function newestFirst(atField) {
  return (a, b) => timeOf(b[atField]) - timeOf(a[atField]) || compare(a.uri, b.uri);
}

/**
 * Put `known` entries in canonical form: the newest `MAX_KNOWN_POSTS` of those after
 * `knownBefore`, which moves up to cover any that no longer fit.
 */
function boundKnown(entries, knownBefore) {
  const after = (before) => (entry) => !before || timeOf(entry.at) > timeOf(before);
  let known = entries.filter(after(knownBefore)).sort(newestFirst('at'));
  let before = knownBefore;
  if (known.length > MAX_KNOWN_POSTS) {
    before = laterOf(before, known[MAX_KNOWN_POSTS].at);
    known = known.slice(0, MAX_KNOWN_POSTS).filter(after(before));
  }
  return { known, knownBefore: before };
}

/** The posts, with those by these accounts flagged hidden; the same array if none are. */
function flagHidden(posts, authorDids) {
  const dids = new Set(authorDids);
  const flags = (p) => !p.hidden && dids.has(p.authorDid);
  return posts.some(flags) ? posts.map((p) => (flags(p) ? { ...p, hidden: true } : p)) : posts;
}

/** The posts that fit, newest first. Hidden ones are dropped first, then the oldest. */
function boundPosts(posts) {
  const newest = [...posts].sort(newestFirst('indexedAt'));
  if (newest.length <= MAX_TOPIC_POSTS) return newest;
  return [...newest.filter((p) => !p.hidden), ...newest.filter((p) => p.hidden)]
    .slice(0, MAX_TOPIC_POSTS)
    .sort(newestFirst('indexedAt'));
}

/** A post as stored, from one found by a check. */
function storedPost(post) {
  return {
    uri: post.uri,
    authorDid: post.authorDid ?? null,
    authorHandle: post.authorHandle ?? null,
    authorName: post.authorName ?? null,
    authorAvatar: post.authorAvatar ?? null,
    text: post.text ?? '',
    indexedAt: post.indexedAt,
    likeCount: post.likeCount ?? 0,
    seenAt: post.seenAt ?? null,
    reportedAt: post.reportedAt ?? null,
    unfiltered: Boolean(post.unfiltered),
    hidden: Boolean(post.hidden),
  };
}

/**
 * Start watching a topic.
 * @param {object} trend Trend
 * @param {string} nowIso
 * @returns {object} TopicWatch
 */
export function createTopicWatch(trend, nowIso) {
  return {
    topicId: trend.topicId,
    name: trend.name ?? '',
    category: trend.category ?? '',
    watchedAt: nowIso,
    updatedAt: nowIso,
    removedAt: null,
    clearedAt: null,
    endedAt: null,
    lastAlertAt: null,
    lastNewestAt: null,
    lastCheckedAt: null,
    baselined: false,
    knownBefore: null,
    known: [],
    posts: [],
  };
}

/**
 * Stop watching a topic, leaving a tombstone so the removal syncs.
 * @param {object} record TopicWatch
 * @param {string} nowIso
 * @returns {object} tombstone TopicWatch
 */
export function removeTopicWatch(record, nowIso) {
  return {
    ...createTopicWatch(record, record.watchedAt),
    updatedAt: nowIso,
    removedAt: nowIso,
  };
}

/**
 * Whether a record is a live watch (not a tombstone). Ended topics are live.
 * @param {object} record TopicWatch
 * @returns {boolean}
 */
export function isLiveTopic(record) {
  return Boolean(record) && !record.removedAt;
}

/**
 * Whether a topic's posts have dried up.
 * @param {object} record TopicWatch
 * @returns {boolean}
 */
export function isEnded(record) {
  return Boolean(record?.endedAt);
}

/**
 * Apply a successful read of a topic's feed. Unknown posts indexed after the topic was watched
 * are added; earlier ones are only recorded. A post stored as `unfiltered` loses the flag when a
 * check returns it without one. An active topic ends by the age of its newest post, or of the
 * watch itself if no post has ever been seen. An ended one resumes only when a check finds a
 * post newer than any before.
 *
 * Posts by `hiddenAuthors` are flagged `hidden` for good, not removed: a merge would bring a
 * removed post back.
 * @param {object} record TopicWatch
 * @param {object[]} posts TopicPost[] in the feed, in any order
 * @param {number} nowMs
 * @param {object} [options]
 * @param {Iterable<string>} [options.hiddenAuthors] DIDs of accounts now muted or blocked
 * @param {boolean} [options.partial] part of the check failed, so it can't end the topic
 * @returns {object} TopicWatch
 */
export function applyTopicFeed(record, posts, nowMs, { hiddenAuthors = [], partial = false } = {}) {
  if (!isLiveTopic(record)) return record;
  const nowIso = isoOf(nowMs);
  const knownUris = new Set(knownOf(record).map((k) => k.uri));
  const stored = new Map(postsOf(record).map((p) => [p.uri, p]));
  const added = [];
  let lastNewestAt = record.lastNewestAt;
  let changed = !record.baselined;

  for (const post of posts) {
    lastNewestAt = laterOf(lastNewestAt, post.indexedAt);
    const old = stored.get(post.uri);
    if (old) {
      const unfiltered = old.unfiltered && Boolean(post.unfiltered);
      if (unfiltered !== old.unfiltered) changed = true;
      stored.set(post.uri, {
        ...storedPost(post),
        seenAt: old.seenAt,
        reportedAt: old.reportedAt,
        unfiltered,
        hidden: Boolean(old.hidden || post.hidden),
      });
    }
    const isKnown =
      knownUris.has(post.uri) ||
      (record.knownBefore && timeOf(post.indexedAt) <= timeOf(record.knownBefore));
    if (isKnown) continue;
    knownUris.add(post.uri);
    added.push({ uri: post.uri, at: post.indexedAt });
    changed = true;
    if (!old && timeOf(post.indexedAt) > timeOf(record.watchedAt)) {
      stored.set(post.uri, storedPost(post));
    }
  }

  const found = [...stored.values()];
  const kept = flagHidden(found, hiddenAuthors);
  if (kept !== found) changed = true;

  const stale = nowMs - timeOf(lastNewestAt ?? record.watchedAt) > TOPIC_ENDED_MS;
  // The same posts must not resume a topic, or it would flip against the stored copy
  const settled = record.endedAt && timeOf(lastNewestAt) <= timeOf(record.lastNewestAt);
  let endedAt = record.endedAt;
  if (!settled && !stale) endedAt = null;
  else if (!settled && !partial) endedAt = record.endedAt ?? nowIso;
  if (endedAt !== record.endedAt) changed = true;

  return {
    ...record,
    ...boundKnown([...knownOf(record), ...added], record.knownBefore),
    posts: boundPosts(kept),
    baselined: true,
    endedAt,
    lastNewestAt,
    lastCheckedAt: nowIso,
    updatedAt: changed ? nowIso : record.updatedAt,
  };
}

/**
 * End a topic whose feed no longer exists. Its posts are kept.
 * @param {object} record TopicWatch
 * @param {number} nowMs
 * @returns {object} TopicWatch
 */
export function endTopic(record, nowMs) {
  if (!isLiveTopic(record)) return record;
  const nowIso = isoOf(nowMs);
  return {
    ...record,
    endedAt: record.endedAt ?? nowIso,
    lastCheckedAt: nowIso,
    updatedAt: record.endedAt ? record.updatedAt : nowIso,
  };
}

/**
 * Whether enough of a topic's posts were indexed in the last hour to call it busy.
 * @param {object} record TopicWatch
 * @param {number} nowMs
 * @returns {boolean}
 */
export function isBusy(record, nowMs) {
  const recent = knownOf(record).filter((k) => nowMs - timeOf(k.at) <= HOUR_MS);
  return recent.length >= BUSY_POSTS_PER_HOUR;
}

/** Whether a post may be shown or alerted about on this device. */
function isShown(post, { includeUnfiltered = false } = {}) {
  return !post.hidden && (includeUnfiltered || !post.unfiltered);
}

/**
 * The posts an alert would cover: neither seen nor reported, and confirmed not to be by a
 * muted or blocked account.
 *
 * Here and in the other helpers that read posts, `includeUnfiltered: true` is for a device
 * without a login, which can't confirm any post; otherwise unconfirmed posts are left out.
 * Hidden posts always are.
 * @param {object} record TopicWatch
 * @param {{includeUnfiltered?: boolean}} [options]
 * @returns {object[]} TopicPost[]
 */
export function unreported(record, options) {
  if (!isLiveTopic(record)) return [];
  return postsOf(record).filter((p) => !p.seenAt && !p.reportedAt && isShown(p, options));
}

/**
 * Whether a topic should be alerted about now.
 * @param {object} record TopicWatch
 * @param {number} nowMs
 * @param {number} [joinMs] how early it may join another topic's alert
 * @param {{includeUnfiltered?: boolean}} [options] as for `unreported`
 * @returns {boolean}
 */
export function isDue(record, nowMs, joinMs = 0, options) {
  if (unreported(record, options).length === 0) return false;
  const wait = isBusy(record, nowMs) ? BUSY_DUE_MS : DUE_MS;
  return nowMs - timeOf(record.lastAlertAt ?? record.watchedAt) >= wait - joinMs;
}

/**
 * Whether a round should read a topic's feed: always while it is active; once ended, hourly
 * for a week, and after that only while it is trending again.
 * @param {object} record TopicWatch
 * @param {number} nowMs
 * @param {Set<string>} trendingIds topic ids on the trending list
 * @returns {boolean}
 */
export function needsCheck(record, nowMs, trendingIds) {
  if (!isLiveTopic(record)) return false;
  if (!isEnded(record) || trendingIds.has(record.topicId)) return true;
  return (
    nowMs - timeOf(record.endedAt) <= ENDED_CHECK_FOR_MS &&
    nowMs - timeOf(record.lastCheckedAt) >= ENDED_CHECK_MS
  );
}

/**
 * A topic's posts not yet seen, newest first.
 * @param {object} record TopicWatch
 * @param {{includeUnfiltered?: boolean}} [options] as for `unreported`
 * @returns {object[]} TopicPost[]
 */
export function unseenPosts(record, options) {
  return postsOf(record)
    .filter((p) => !p.seenAt && isShown(p, options))
    .sort(newestFirst('indexedAt'));
}

/**
 * The posts to list for a topic: unseen ones, then those seen in the last day (all seen ones
 * once it has ended), each newest first.
 * @param {object} record TopicWatch
 * @param {number} nowMs
 * @param {{includeUnfiltered?: boolean}} [options] as for `unreported`
 * @returns {object[]} TopicPost[]
 */
export function listedPosts(record, nowMs, options) {
  const listed = (p) => isEnded(record) || nowMs - timeOf(p.seenAt) <= SEEN_LISTED_MS;
  const seen = postsOf(record).filter((p) => p.seenAt && isShown(p, options) && listed(p));
  return [...unseenPosts(record, options), ...seen.sort(newestFirst('indexedAt'))];
}

/**
 * Mark some of a topic's posts as seen.
 * @param {object} record TopicWatch
 * @param {Iterable<string>} uris
 * @param {string} nowIso
 * @returns {object} TopicWatch (the same one if nothing changed)
 */
export function markPostsSeen(record, uris, nowIso) {
  const wanted = new Set(uris);
  const marks = (p) => wanted.has(p.uri) && !p.seenAt;
  if (!postsOf(record).some(marks)) return record;
  return {
    ...record,
    posts: postsOf(record).map((p) => (marks(p) ? { ...p, seenAt: nowIso } : p)),
    updatedAt: nowIso,
  };
}

/**
 * Flag a topic's posts by accounts that are now muted or blocked `hidden`, for good.
 * @param {object} record TopicWatch
 * @param {Iterable<string>} authorDids
 * @param {string} nowIso
 * @returns {object} TopicWatch (the same one if nothing changed)
 */
export function hidePostsBy(record, authorDids, nowIso) {
  const before = postsOf(record);
  const posts = flagHidden(before, authorDids);
  return posts === before ? record : { ...record, posts, updatedAt: nowIso };
}

/**
 * Record that a topic was just alerted about: its unreported posts become reported.
 * @param {object} record TopicWatch
 * @param {string} nowIso
 * @param {{uris?: Iterable<string>, includeUnfiltered?: boolean}} [options] `uris` limits it to
 *   the posts the alert covered; `includeUnfiltered` is as for `unreported`
 * @returns {object} TopicWatch
 */
export function markReported(record, nowIso, { uris, includeUnfiltered } = {}) {
  if (!isLiveTopic(record)) return record;
  const covered = uris && new Set(uris);
  const reported = new Set(
    unreported(record, { includeUnfiltered })
      .map((p) => p.uri)
      .filter((uri) => !covered || covered.has(uri))
  );
  return {
    ...record,
    posts: postsOf(record).map((p) => (reported.has(p.uri) ? { ...p, reportedAt: nowIso } : p)),
    lastAlertAt: nowIso,
    updatedAt: nowIso,
  };
}

/** Merge two copies of one post: seen, reported, filtered and hidden on either side win. */
function mergePost(a, b) {
  const content = (p) => JSON.stringify([p.text, p.authorHandle, p.authorName, p.authorAvatar]);
  const order = a.likeCount - b.likeCount || compare(content(a), content(b));
  return {
    ...(order >= 0 ? a : b),
    seenAt: earlierOf(a.seenAt, b.seenAt),
    reportedAt: earlierOf(a.reportedAt, b.reportedAt),
    unfiltered: a.unfiltered && b.unfiltered,
    hidden: Boolean(a.hidden || b.hidden),
  };
}

/** Entries of both lists by URI, combining those in both. */
function unionByUri(a, b, combine) {
  const byUri = new Map();
  for (const entry of [...a, ...b]) {
    const old = byUri.get(entry.uri);
    byUri.set(entry.uri, old ? combine(old, entry) : entry);
  }
  return [...byUri.values()];
}

/** A name or category from the copy updated last, the same whichever copy comes first. */
function newerValue(a, b, field) {
  const order = timeOf(a.updatedAt) - timeOf(b.updatedAt) || compare(a[field], b[field]);
  return order >= 0 ? a[field] : b[field];
}

/**
 * `endedAt` of two copies: the one that has seen the later post decides; between equals, the
 * one that found the topic ended.
 */
function mergeEndedAt(a, b) {
  const order = timeOf(a.lastNewestAt) - timeOf(b.lastNewestAt);
  if (order !== 0) return order > 0 ? a.endedAt : b.endedAt;
  return earlierOf(a.endedAt, b.endedAt);
}

/**
 * Merge two copies of the same watched topic (either may be missing). Copies watched at or
 * before the latest removal are discarded, and the survivor remembers that removal in
 * `clearedAt`, so a stale copy of an earlier watch can't come back. With no survivor the result
 * is a tombstone.
 * @param {object|undefined} a TopicWatch
 * @param {object|undefined} b TopicWatch
 * @returns {object} TopicWatch
 */
export function mergeTopicWatch(a, b) {
  if (!a || !b) return a || b ? withLists(a || b) : undefined;

  const cleared = [a.removedAt, a.clearedAt, b.removedAt, b.clearedAt].reduce(laterOf, null);
  const survives = (c) => !c.removedAt && (!cleared || timeOf(c.watchedAt) > timeOf(cleared));
  const names = () => ({
    topicId: a.topicId,
    name: newerValue(a, b, 'name'),
    category: newerValue(a, b, 'category'),
  });
  if (!survives(a)) {
    if (survives(b)) return { ...withLists(b), clearedAt: cleared };
    return removeTopicWatch({ ...names(), watchedAt: laterOf(a.watchedAt, b.watchedAt) }, cleared);
  }
  if (!survives(b)) return { ...withLists(a), clearedAt: cleared };

  const known = unionByUri(knownOf(a), knownOf(b), (x, y) =>
    laterOf(x.at, y.at) === x.at ? x : y
  );
  return {
    ...names(),
    watchedAt: laterOf(a.watchedAt, b.watchedAt),
    clearedAt: cleared,
    updatedAt: laterOf(a.updatedAt, b.updatedAt),
    removedAt: null,
    endedAt: mergeEndedAt(a, b),
    lastAlertAt: laterOf(a.lastAlertAt, b.lastAlertAt),
    lastNewestAt: laterOf(a.lastNewestAt, b.lastNewestAt),
    lastCheckedAt: laterOf(a.lastCheckedAt, b.lastCheckedAt),
    baselined: a.baselined || b.baselined,
    ...boundKnown(known, laterOf(a.knownBefore, b.knownBefore)),
    posts: boundPosts(unionByUri(postsOf(a), postsOf(b), mergePost)),
  };
}

/**
 * Merge two topic maps record by record.
 * @param {object} a map of topicId to TopicWatch
 * @param {object} b map of topicId to TopicWatch
 * @returns {object}
 */
export function mergeTopicMaps(a, b) {
  const result = {};
  const ids = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  // Object.hasOwn: an id such as `constructor` would otherwise find an inherited property
  const own = (map, id) => (map && Object.hasOwn(map, id) ? map[id] : undefined);
  for (const id of ids) result[id] = mergeTopicWatch(own(a, id), own(b, id));
  return result;
}

/**
 * Drop old tombstones. Live topics, ended ones included, are never dropped.
 * @param {object} map of topicId to TopicWatch
 * @param {number} nowMs
 * @returns {object}
 */
export function pruneTopics(map, nowMs) {
  return Object.fromEntries(
    Object.entries(map || {}).filter(
      ([, r]) => isLiveTopic(r) || nowMs - timeOf(r.removedAt) <= TOPIC_TOMBSTONE_TTL_MS
    )
  );
}

/**
 * Whether another topic can be watched.
 * @param {object} map of topicId to TopicWatch
 * @returns {boolean}
 */
export function canAddTopic(map) {
  const live = Object.values(map || {}).filter(isLiveTopic);
  return live.length < MAX_TOPICS && live.filter((r) => !isEnded(r)).length < MAX_ACTIVE_TOPICS;
}

/**
 * Watched topics in display order: ended ones last; otherwise those with unseen posts first,
 * then by newest post.
 * @param {object} map of topicId to TopicWatch
 * @param {{includeUnfiltered?: boolean}} [options] as for `unreported`
 * @returns {object[]} TopicWatch[]
 */
export function sortTopics(map, options) {
  const hasUnseen = (r) => unseenPosts(r, options).length > 0;
  return Object.values(map || {})
    .filter(isLiveTopic)
    .sort(
      (a, b) =>
        isEnded(a) - isEnded(b) ||
        hasUnseen(b) - hasUnseen(a) ||
        timeOf(b.lastNewestAt) - timeOf(a.lastNewestAt) ||
        compare(a.topicId, b.topicId)
    );
}
