// Pure rules for Bluesky's own notifications in the notification bar: merging what was fetched
// into the stored record, what of it is still news, and the marks the reader's actions leave.
//
// All tabs share the record, so read it afresh before each change. The marks are on the items
// themselves: an item that is cleared, or no longer on Bluesky (`isGone`), stays with them until it
// is too old, or the next fetch would list it again.
//
// A NewsRecord is { version, askedAt, seenAt, newestAt, tellSeenAt, unlooked: {from, until},
// from: {answers, reactions}, items }. `askedAt`: when the last merged fetch was sent. `seenAt`: up
// to when Bluesky counts notifications as seen. `newestAt`: of all fetched, also those not listed; up to
// then no answer is missing. `partialAt`: when asking for the missing ones last failed, or null.
// `tellSeenAt`: up to when Bluesky is still to be told they are, or null. `unlooked`: the time in
// which Bluesky counts them as seen although the reader had the Watched tab in front of its list, or
// null. `from`: the times after which an item not known yet is taken in; null before the first fetch.

import { isReadHidden, isUnread, readNow, unreadNow, withRead } from '../watch/readMarks.js';
import { timeOf } from '../watch/times.js';

const VERSION = 1;
/** How long a notification is kept. */
export const NEWS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Most notifications kept, cleared ones included. */
export const MAX_NEWS = 200;
/** Most of those that are unread answers, however many newer likes there are. */
const MAX_KEPT_ANSWERS = 100;
/** How much of a post is kept. */
const MAX_SNIPPET = 300;

/** What each reason counts as. Other reasons aren't listed. */
const KINDS = new Map([
  ['like', 'like'],
  ['like-via-repost', 'like'],
  ['repost', 'repost'],
  ['repost-via-repost', 'repost'],
  ['follow', 'follow'],
  ['starterpack-joined', 'follow'],
  ['reply', 'reply'],
  ['mention', 'mention'],
  ['quote', 'quote'],
]);
const ANSWER_KINDS = new Set(['reply', 'mention', 'quote']);

const kindOf = (item) => KINDS.get(item.reason);
/** Whether an item is a post to read. The others are reactions: likes, reposts and follows. */
const isAnswer = (item) => ANSWER_KINDS.has(kindOf(item));
const classOf = (item) => (isAnswer(item) ? 'answers' : 'reactions');
const postIdOf = (uri) => uri.split('/').pop();

const isoOf = (ms) => new Date(ms).toISOString();
const textOf = (value) => (typeof value === 'string' ? value : '');
const isObject = (value) => Boolean(value) && typeof value === 'object';

/** Newest first, with the URI breaking ties so that every tab orders alike. */
const newestFirst = (a, b) => timeOf(b.at) - timeOf(a.at) || (a.uri < b.uri ? -1 : 1);

/** Whether an item is still news here, whatever its age and marks. */
const isLive = (item) => !item.cleared && !item.watched && !item.isGone;

/** The test whether Bluesky counts an item as seen, and the reader had its list in front of them. */
const seenIn =
  ({ seenAt, unlooked }) =>
  ({ at }) => {
    const atMs = timeOf(at);
    const isUnlooked = unlooked && atMs > timeOf(unlooked.from) && atMs <= timeOf(unlooked.until);
    return atMs <= timeOf(seenAt) && !isUnlooked;
  };

const isLater = (a, b) => timeOf(a) > timeOf(b);
const laterOf = (a, b) => (isLater(b, a) ? b : a);

/** A stored or given time, or null if it isn't one. */
const validTime = (value) => (textOf(value) && timeOf(value) > 0 ? value : null);

const isItem = (item) =>
  isObject(item) &&
  Boolean(textOf(item.uri)) &&
  KINDS.has(item.reason) &&
  timeOf(item.at) > 0 &&
  Boolean(textOf(item.author?.did));

/** An item without read marks that aren't times: they would count as read long ago. */
function withValidMarks({ readAt, unreadAt, ...item }) {
  return {
    ...item,
    ...(validTime(readAt) && { readAt }),
    ...(validTime(unreadAt) && { unreadAt }),
  };
}

/** The stored record without what isn't valid in it; an empty one if there is none. */
function recordFrom(stored) {
  const isKnown = stored?.version === VERSION && Array.isArray(stored.items);
  const { askedAt, seenAt, newestAt, partialAt, tellSeenAt, unlooked, from, items } = isKnown
    ? stored
    : { items: [] };
  const isStarted = validTime(from?.answers) && validTime(from?.reactions);
  return {
    version: VERSION,
    askedAt: validTime(askedAt),
    seenAt: validTime(seenAt),
    newestAt: validTime(newestAt),
    partialAt: validTime(partialAt),
    tellSeenAt: validTime(tellSeenAt),
    unlooked: validTime(unlooked?.until)
      ? { from: validTime(unlooked.from), until: unlooked.until }
      : null,
    from: isStarted ? { answers: from.answers, reactions: from.reactions } : null,
    items: [
      ...new Map(items.filter(isItem).map((item) => [item.uri, withValidMarks(item)])).values(),
    ],
  };
}

/** A notification from the API as stored, or null if it isn't one to list. */
function itemFrom(notification) {
  if (!isObject(notification)) return null;
  const { uri, reason, author, record, reasonSubject, indexedAt } = notification;
  // Of a like of a repost `reasonSubject` is the repost, and the record has the post
  const subjectUri = textOf(record?.subject?.uri) || textOf(reasonSubject);
  const parentUri = textOf(record?.reply?.parent?.uri);
  const item = {
    uri,
    reason,
    author: {
      did: author?.did,
      handle: textOf(author?.handle),
      name: textOf(author?.displayName),
      avatar: textOf(author?.avatar),
    },
    subjectUri,
    ...(parentUri && { parentUri }),
    snippet: Array.from(textOf(record?.text)).slice(0, MAX_SNIPPET).join(''),
    at: indexedAt,
  };
  return isItem(item) ? item : null;
}

/** An item as just fetched, with the marks it had, and the reason if it has two. */
function refreshed(known, item) {
  const { cleared, watched, shown, toasted, readAt, unreadAt } = known;
  return {
    ...item,
    reason: known.reason,
    ...(cleared && { cleared }),
    ...(watched && { watched }),
    ...(shown && { shown }),
    ...(toasted && { toasted }),
    ...(readAt && { readAt }),
    ...(unreadAt && { unreadAt }),
  };
}

/**
 * Mark reactions as gone that the same account has taken back and given again: the fetch that has
 * the new one may not reach back to the old one.
 */
function withoutRepeats(items) {
  const found = new Set();
  return [...items].sort(newestFirst).map((item) => {
    if (item.isGone || isAnswer(item)) return item;
    const kind = kindOf(item);
    const key = `${kind} ${item.author.did} ${kind === 'follow' ? '' : item.subjectUri}`;
    if (found.has(key)) return { ...item, isGone: true };
    found.add(key);
    return item;
  });
}

/**
 * The items that fit, newest first, and `from` moved up to those that don't, so that a later fetch
 * can't bring them back. Those that aren't listed only get the room that is left.
 */
function bounded(items, from) {
  const newest = [...items].sort(newestFirst);
  const live = newest.filter(isLive);
  const answers = live.filter((item) => isAnswer(item) && isUnread(item));
  // A set keeps the first place of each
  const byWorth = new Set([
    ...answers.slice(0, MAX_KEPT_ANSWERS),
    ...live,
    ...newest.filter((item) => !isLive(item)),
  ]);
  const kept = new Set([...byWorth].slice(0, MAX_NEWS));
  const next = { ...from };
  for (const item of newest) {
    const name = classOf(item);
    if (!kept.has(item) && timeOf(item.at) > timeOf(next[name])) next[name] = item.at;
  }
  return { items: newest.filter((item) => kept.has(item)), from: next };
}

/** Where a record begins that has none yet: at what Bluesky counts as seen, at most 7 days back. */
const startMs = (seenAt, nowMs) =>
  // A seen time ahead of the clock must not keep out the answers that come until then
  Math.max(nowMs - NEWS_TTL_MS, Math.min(nowMs, timeOf(seenAt)));

/**
 * How far back a fetch has to go for no answer to be missed.
 * @param {any} stored
 * @param {string|undefined} seenAt as fetched, for the first time
 * @param {number} nowMs
 * @returns {number} a time in ms
 */
export function reachOf(stored, seenAt, nowMs) {
  const { newestAt, from } = recordFrom(stored);
  const knownMs = timeOf(newestAt ?? from?.answers);
  return knownMs ? Math.max(nowMs - NEWS_TTL_MS, knownMs) : startMs(seenAt, nowMs);
}

/** When asking for older notifications last failed, or null if none are missing. */
export const partialAtOf = (stored) => recordFrom(stored).partialAt;

/**
 * Merge a fetch into the record. The first one sets the starting point: what Bluesky counts as
 * unseen, at most 7 days back. One without a list has failed, and changes nothing.
 * @param {any} stored what is stored now, or nothing
 * @param {object} fetched as from the API's `getNotifications`, from its first page
 * @param {object[]} fetched.notifications
 * @param {string} [fetched.seenAt]
 * @param {string} [fetched.cursor] if this is there but empty, these are all there are; if it is left
 *   out, there may be older ones
 * @param {object[]} [fetched.answers] replies, mentions and quotes asked for apart, older ones too.
 *   What isn't among them isn't gone
 * @param {boolean} [fetched.isPartial] some that are older are still to be fetched (see `reachOf`)
 * @param {string} [fetched.partialAt] when asking for those has failed, if it was tried
 * @param {number} [fetched.askedAtMs] when it was sent. One sent before the last merged one only adds
 * @param {number} nowMs
 * @returns {object} NewsRecord, to store
 */
export function mergeFetched(stored, fetched, nowMs) {
  const record = recordFrom(stored);
  const { notifications, answers = [], isPartial = false } = fetched;
  const { seenAt: given, askedAtMs = nowMs } = fetched;
  if (!Array.isArray(notifications)) return record;

  // One ahead of now is from before the clock was set back
  const lastAskedMs = timeOf(record.askedAt) > nowMs ? 0 : timeOf(record.askedAt);
  const isLate = askedAtMs < lastAskedMs;
  // Those of other reasons tell how far the fetch goes, too
  const times = notifications.map((n) => timeOf(n?.indexedAt)).filter((ms) => ms > 0);
  const seenAt = laterOf(record.seenAt, given);
  // Later than the Watched tab was open: somebody has looked at the list, maybe on another device
  const unlooked = timeOf(seenAt) > timeOf(record.unlooked?.until) ? null : record.unlooked;
  const isSeen = seenIn({ seenAt, unlooked });

  const oldestMs = nowMs - NEWS_TTL_MS;
  const startAt = isoOf(startMs(seenAt, nowMs));
  const from = record.from ?? { answers: startAt, reactions: startAt };

  const isAll = 'cursor' in fetched && !fetched.cursor;
  const newestAt = laterOf(record.newestAt, isoOf(Math.max(0, ...times)));
  const coversAfterMs = isAll ? 0 : Math.min(Infinity, ...times);

  const items = new Map(
    record.items.map((item) => {
      const isMissing = !isLate && timeOf(item.at) > coversAfterMs;
      return [item.uri, isMissing ? { ...item, isGone: true } : item];
    })
  );
  const added = new Set();
  for (const item of [...notifications, ...answers].map(itemFrom)) {
    // The API can give one post or like twice, for two reasons
    if (!item || added.has(item.uri)) continue;
    added.add(item.uri);
    const known = items.get(item.uri);
    if (known && !isLate) items.set(item.uri, refreshed(known, item));
    else if (!known && timeOf(item.at) > timeOf(from[classOf(item)])) items.set(item.uri, item);
  }

  const isKept = (item) => timeOf(item.at) > oldestMs && (isAnswer(item) || !isSeen(item));
  return {
    version: VERSION,
    askedAt: isoOf(Math.max(askedAtMs, lastAskedMs)),
    seenAt,
    newestAt: isPartial || times.length === 0 ? record.newestAt : newestAt,
    tellSeenAt: isLater(record.tellSeenAt, seenAt) ? record.tellSeenAt : null,
    unlooked,
    partialAt: isPartial ? (fetched.partialAt ?? record.partialAt) : null,
    ...bounded(withoutRepeats([...items.values()].filter(isKept)), from),
  };
}

/**
 * @typedef {object} NewsItem
 * @property {string} id for the functions below; of a reply, mention or quote its post's URI
 * @property {string} reason as Bluesky gave it
 * @property {'like'|'repost'|'follow'|'reply'|'mention'|'quote'} kind
 * @property {{did: string, handle: string, name: string, avatar: string}} author `name` can be ''
 * @property {string} uri the post's; of a reaction that of its own record, not of a post
 * @property {string} subjectUri the post liked, reposted, answered or quoted, or ''
 * @property {string} [parentUri] the post right above it, which can be somebody else's
 * @property {string} snippet the post's text; '' for a reaction
 * @property {string} at
 * @property {boolean} isRead read less than a day ago; reactions never are
 * @property {boolean} isShown it needs no toast: it had one, or Bluesky counts it as seen
 */

/** A stored item as a NewsItem. */
function listed(item, isShown) {
  return {
    id: item.uri,
    reason: item.reason,
    kind: kindOf(item),
    author: {
      did: item.author.did,
      handle: textOf(item.author.handle),
      name: textOf(item.author.name),
      avatar: textOf(item.author.avatar),
    },
    uri: item.uri,
    subjectUri: textOf(item.subjectUri),
    ...(textOf(item.parentUri) && { parentUri: item.parentUri }),
    snippet: textOf(item.snippet),
    at: item.at,
    isRead: !isUnread(item),
    isShown,
  };
}

/**
 * What the bar lists: neither what was cleared nor what a watch has taken in.
 * @param {any} record as stored
 * @param {object} options
 * @param {number} options.nowMs
 * @param {(postId: string) => string|undefined} [options.readTimeOf] when the script's read state
 *   says a post was read, as for the watches
 * @param {Set<string>|null} [options.released] posts to list although a watch has taken them in
 * @returns {NewsItem[]} newest first
 */
export function liveNews(record, { nowMs, readTimeOf = () => undefined, released = null }) {
  const { items, ...times } = recordFrom(record);
  const isSeen = seenIn(times);
  const isListed = (item) => isLive(released?.has(item.uri) ? { ...item, watched: false } : item);
  return items
    .filter((item) => isListed(item) && nowMs - timeOf(item.at) < NEWS_TTL_MS)
    .filter((item) => isAnswer(item) || !isSeen(item))
    .map((item) =>
      isAnswer(item) ? withRead(item, validTime(readTimeOf(postIdOf(item.uri)))) : item
    )
    .filter((item) => !isReadHidden(item, nowMs))
    .sort(newestFirst)
    .map((item) => listed(item, Boolean(item.shown) || isSeen(item)));
}

/**
 * A single notification, whether it is news or not.
 * @param {any} notification as from the API
 * @returns {NewsItem|null} null if it isn't one to list
 */
export function toNews(notification) {
  const item = itemFrom(notification);
  return item && listed(item, false);
}

/** The record with some of its items changed; ids it doesn't have do nothing. */
function withChanged(stored, ids, change) {
  const record = recordFrom(stored);
  const changed = new Set(ids);
  return {
    ...record,
    items: record.items.map((item) => (changed.has(item.uri) ? change(item) : item)),
  };
}

/**
 * A record without what is older than 7 days.
 * @param {any} stored
 * @param {number} nowMs
 * @returns {object|null} NewsRecord, or what was given if nothing is; null if all of it is, or it
 *   can't be read
 */
export function prunedNews(stored, nowMs) {
  const record = recordFrom(stored);
  const isRecent = (at) => nowMs - timeOf(at) < NEWS_TTL_MS;
  if (!isRecent(record.askedAt)) return null;
  const items = record.items.filter(({ at }) => isRecent(at));
  return items.length < record.items.length ? { ...record, items } : stored;
}

/**
 * Take items out of the list.
 * @param {any} record as stored
 * @param {Iterable<string>} ids
 * @returns {object} NewsRecord
 */
export function clearNews(record, ids) {
  return withChanged(record, ids, (item) => ({ ...item, cleared: true }));
}

/**
 * Note that items had their toast, or need none.
 * @param {any} record as stored
 * @param {Iterable<string>} ids
 * @returns {object} NewsRecord
 */
export function markShown(record, ids) {
  return withChanged(record, ids, (item) => ({ ...item, shown: true }));
}

/**
 * Note that items had their toast from here.
 * @param {any} record as stored
 * @param {Iterable<string>} ids
 * @returns {object} NewsRecord
 */
export function markToasted(record, ids) {
  return withChanged(record, ids, (item) => ({ ...item, shown: true, toasted: true }));
}

/**
 * The replies, mentions and quotes that were cleared.
 * @param {any} record as stored
 * @returns {string[]} their URIs
 */
export function clearedAnswers(record) {
  const { items } = recordFrom(record);
  return items.filter((item) => item.cleared && isAnswer(item)).map(({ uri }) => uri);
}

/**
 * When the newest notification fetched so far came, also if it isn't one to list.
 * @param {any} record as stored
 * @returns {string|null}
 */
export function newestAtOf(record) {
  return recordFrom(record).newestAt;
}

/**
 * Up to when Bluesky is still to be told that all is seen.
 * @param {any} record as stored
 * @returns {string|null}
 */
export function pendingTell(record) {
  return recordFrom(record).tellSeenAt;
}

/**
 * Note that Bluesky is to be told that all up to a time is seen.
 * @param {any} record as stored
 * @param {string} untilIso
 * @returns {object} NewsRecord, or what was given if Bluesky knows, or that is noted
 */
export function askToTell(record, untilIso) {
  const known = recordFrom(record);
  if (!isLater(untilIso, laterOf(known.seenAt, known.tellSeenAt))) return record;
  return { ...known, tellSeenAt: untilIso };
}

/**
 * Note that Bluesky has been told that.
 * @param {any} record as stored
 * @param {string} untilIso
 * @returns {object} NewsRecord
 */
export function noteTold(record, untilIso) {
  const known = recordFrom(record);
  const { tellSeenAt } = known;
  return {
    ...known,
    seenAt: laterOf(known.seenAt, untilIso),
    tellSeenAt: isLater(tellSeenAt, untilIso) ? tellSeenAt : null,
  };
}

/**
 * The reader has Bluesky's own list in front of them: that clears likes, reposts and follows.
 * @param {any} record as stored
 * @returns {object} NewsRecord, or what was given if there are none
 */
export function markLooked(record) {
  const known = recordFrom(record);
  const isCleared = (item) => isLive(item) && !isAnswer(item);
  if (!known.unlooked && !known.items.some(isCleared)) return record;
  const items = known.items.map((item) => (isCleared(item) ? { ...item, cleared: true } : item));
  return { ...known, unlooked: null, items };
}

/**
 * The reader has the Watched tab in front of Bluesky's list, which marks all as seen behind it: that
 * clears nothing.
 * @param {any} record as stored
 * @param {string} untilIso how long that may be so without another call
 * @param {string|null} [lookedIso] until when the list itself was in front of them before that
 * @returns {object} NewsRecord, or what was given before the first fetch
 */
export function markUnlooked(record, untilIso, lookedIso = null) {
  const known = recordFrom(record);
  if (!known.from) return record;
  const from = laterOf(known.unlooked ? known.unlooked.from : known.seenAt, lookedIso);
  return { ...known, unlooked: { from, until: laterOf(known.unlooked?.until, untilIso) } };
}

/**
 * Note that a watch has taken posts in. They are its news from then on, also once it is stopped,
 * and it gives their toasts.
 * @param {any} record as stored
 * @param {Iterable<string>} ids
 * @returns {object} NewsRecord, or what was given if there is nothing to note
 */
export function markWatched(record, ids) {
  const found = new Set(ids);
  const isNew = (item) => found.has(item.uri) && !item.watched;
  if (!recordFrom(record).items.some(isNew)) return record;
  return withChanged(record, ids, (item) => ({ ...item, watched: true, shown: true }));
}

/**
 * Mark replies, mentions and quotes read or unread.
 * @param {any} record as stored
 * @param {Map<string, boolean>} changes post id -> whether it is now read, as for `savePostsRead`
 * @param {number} nowMs
 * @returns {object} NewsRecord
 */
export function markRead(record, changes, nowMs) {
  const { items } = recordFrom(record);
  const isChanged = (item) => isAnswer(item) && changes.has(postIdOf(item.uri));
  return withChanged(
    record,
    items.filter(isChanged).map((item) => item.uri),
    (item) => (changes.get(postIdOf(item.uri)) ? readNow : unreadNow)(item, isoOf(nowMs))
  );
}
