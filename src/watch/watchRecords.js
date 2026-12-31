// Pure helpers for watch records: checking for new replies, marking seen, tombstones,
// merging copies from other tabs and devices, and enforcing the caps.
//
// To a watch a reply is new, skipped, listed or dismissed, in this order, and a merge takes the
// latest of these that any copy has: so merges give the same in every order. Listed: in `known` and
// `unseen`. Dismissed, or never news: only in `known`, or as old as `knownBefore`. Skipped: found
// while its branch was off or it was too deep, only in the optional `skipped: {uri, indexedAt}[]`. That isn't `known`,
// as another device may list the reply, having heard before this one that it is reported again.
//
// The optional `baselinedAt`, of a record and of its `quotes`, is when the first check was through:
// what it found is known without having been listed (`takenPosts`).

import { mergeBranches, renewBranches } from './branches.js';
import { isReported, mergeDepth, renewDepth, reportedSince } from './reach.js';
import { atUriForWatch, findNewReplies } from './replyTree.js';
import {
  ENGAGEMENT_KINDS,
  breakdownTotal,
  mergeBaselinedAt,
  mergeListing,
  unseenBreakdown,
  unseenTime,
} from './engagement.js';
import { mergeKinds, normalizeKinds, storedKinds } from './watchKinds.js';
import { isActiveBatch, mergeSeenBatch } from './seenBatch.js';
import { capUnseen, isReadExpired, isUnread, mergeMarks, withRead } from './readMarks.js';
import { timeOf } from './times.js';

/** Most posts that can be watched at once. */
export const MAX_WATCHES = 50;
/** Most reply URIs a watch keeps in `known` after a check (a merge may exceed it). */
export const MAX_KNOWN_REPLIES = 2000;
/** Most replies a watch keeps in `unseen`. */
export const MAX_UNSEEN_REPLIES = 200;
/** Most replies a watch keeps in `skipped` after a check; the oldest are known for good then. */
export const MAX_SKIPPED_REPLIES = 500;
/** A watch with no new replies for this long expires. */
export const WATCH_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000;
/** How long a tombstone is kept so removals propagate before it is deleted. */
export const WATCH_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The later of two ISO timestamps (either may be null). */
function laterOf(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return timeOf(b) > timeOf(a) ? b : a;
}

/** The test whether a record knows a reply, by its URI or by `knownBefore`. Not one it skipped. */
function knowsIn(record) {
  const known = new Set(record.known || []);
  const skipped = new Set((record.skipped || []).map((r) => r.uri));
  return (reply) => {
    if (known.has(reply.uri)) return true;
    if (skipped.has(reply.uri)) return false;
    return Boolean(record.knownBefore && reply.indexedAt <= record.knownBefore);
  };
}

/** A record with these skipped replies; without the field if there are none. */
function withSkipped(record, skipped) {
  if (skipped.length > 0) return { ...record, skipped };
  if (!record.skipped) return record;
  const next = { ...record };
  delete next.skipped;
  return next;
}

/** A record that knows for good those of its skipped replies that pass the test. */
function settleSkipped(record, test = () => true) {
  const settled = (record.skipped || []).filter(test);
  if (settled.length === 0) return record;
  const known = [...new Set([...(record.known || []), ...settled.map((r) => r.uri)])];
  return withSkipped(
    { ...record, known },
    record.skipped.filter((r) => !settled.includes(r))
  );
}

/** Whether two URI lists hold the same members (each list is duplicate-free). */
function sameMembers(a, b) {
  if (a.length !== b.length) return false;
  const set = new Set(b);
  return a.every((uri) => set.has(uri));
}

function byIndexedAt(a, b) {
  return a.indexedAt < b.indexedAt ? -1 : a.indexedAt > b.indexedAt ? 1 : 0;
}

/** Whether an unseen reply of a record doesn't show. */
const isHiddenIn = (record) => (entry) => !isReported(record, entry);

/** A path as a string that orders those of one length. */
const pathKey = (path) => path.join('/');

/**
 * The path to keep of two copies of a reply. One without is from an older version, and of two that
 * differ the shorter may have a gap; the rest only makes merges give the same in either order.
 */
function betterPath(a, b) {
  if (!a || !b) return a ?? b;
  if (a.length !== b.length) return a.length > b.length ? a : b;
  return pathKey(a) <= pathKey(b) ? a : b;
}

/**
 * Whom a reply answers, of two copies of it: a handle rather than a DID. Which of two handles only
 * matters in that merges give the same in either order.
 */
function betterTo(a, b) {
  if (!a || !b) return a || b;
  const isDid = (to) => to.startsWith('did:');
  if (isDid(a) !== isDid(b)) return isDid(a) ? b : a;
  return a <= b ? a : b;
}

/** The level to keep of two copies of a reply. They only differ if one is wrong; the lower shows. */
function betterLevel(a, b) {
  return a && b ? Math.min(a, b) : a || b;
}

/** Merge two copies of an unseen reply. */
function mergeEntry(a, b) {
  const merged = mergeMarks(a, b);
  const path = betterPath(a.path, b.path);
  const to = betterTo(a.to, b.to);
  const level = betterLevel(a.level, b.level);
  if (path === merged.path && to === merged.to && level === merged.level) return merged;
  return { ...merged, ...(path && { path }), ...(to && { to }), ...(level && { level }) };
}

function tombstone(record, removedAt, watchedAt = record.watchedAt) {
  return {
    postId: record.postId,
    url: record.url,
    uri: record.uri ?? null,
    authorDid: record.authorDid ?? null,
    authorHandle: record.authorHandle ?? null,
    snippet: record.snippet ?? '',
    watchedAt,
    updatedAt: removedAt,
    lastActivityAt: record.lastActivityAt,
    removedAt,
    baselined: false,
    knownBefore: null,
    known: [],
    unseen: [],
    unavailable: false,
  };
}

function stableJson(value) {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

/** Stable JSON for a record, with `known`, `skipped` and `unseen` (its own and its sub-records') compared as sets. */
function comparable(record) {
  if (!record || typeof record !== 'object') return stableJson(record);
  const byKey = (x, y) => {
    const a = x?.uri ?? x?.did ?? '';
    const b = y?.uri ?? y?.did ?? '';
    return a < b ? -1 : a > b ? 1 : 0;
  };
  const asSets = (r) => ({
    ...r,
    known: r.known ? [...new Set(r.known)].sort() : r.known,
    unseen: r.unseen ? [...r.unseen].sort(byKey) : r.unseen,
    skipped: r.skipped ? [...r.skipped].sort(byKey) : r.skipped,
  });
  const result = asSets(record);
  for (const kind of ENGAGEMENT_KINDS) {
    if (record[kind] && typeof record[kind] === 'object') result[kind] = asSets(record[kind]);
  }
  return stableJson(result);
}

/**
 * Start watching a post.
 * @param {object} info WatchInfo
 * @param {string} nowIso
 * @param {{replies: boolean, reposts: boolean, quotes: boolean}} [kinds] what it reports;
 *   left out, the record follows the global settings
 * @param {number} [depth] how many levels of replies it reports; left out, every one
 * @returns {object} WatchRecord
 */
export function createWatch(info, nowIso, kinds, depth) {
  const record = {
    postId: info.postId,
    url: info.url,
    uri: atUriForWatch(info),
    authorDid: info.authorDid ?? null,
    authorHandle: info.authorHandle ?? null,
    snippet: info.snippet ?? '',
    watchedAt: nowIso,
    updatedAt: nowIso,
    lastActivityAt: nowIso,
    removedAt: null,
    baselined: false,
    knownBefore: null,
    known: [],
    unseen: [],
    unavailable: false,
  };
  if (kinds) {
    record.kinds = normalizeKinds(kinds);
    record.kindsUpdatedAt = nowIso;
  }
  if (depth) Object.assign(record, { depth, depthAt: nowIso });
  return record;
}

/**
 * Drop what a record holds for kinds its own `kinds` turn off: unseen replies and the batch of
 * replies just seen when replies are off (their URIs stay known, so turning them back on
 * reports none of them), and the whole
 * `reposts` / `quotes` sub-record when that kind is off (turning it back on takes a new silent
 * baseline). Records without `kinds` are returned as they are.
 * @param {object} record WatchRecord
 * @returns {object} WatchRecord
 */
function dropOffKinds(record) {
  const kinds = storedKinds(record);
  if (!kinds) return record;
  let next = kinds.replies ? record : settleSkipped(record);
  if (!kinds.replies && (record.unseen || []).length > 0) next = { ...next, unseen: [] };
  if (!kinds.replies && next.seenBatch !== undefined) {
    next = { ...next };
    delete next.seenBatch;
  }
  for (const kind of ENGAGEMENT_KINDS) {
    if (!kinds[kind] && next[kind] !== undefined) {
      next = { ...next };
      delete next[kind];
    }
  }
  return next;
}

/**
 * Change what a live watch reports. Turning a kind off drops its unseen items (and, for
 * reposts and quotes, its baseline); see `dropOffKinds`.
 * @param {object} record WatchRecord (live)
 * @param {{replies: boolean, reposts: boolean, quotes: boolean}} kinds
 * @param {string} nowIso
 * @returns {object} WatchRecord
 */
export function setWatchKinds(record, kinds, nowIso) {
  return dropOffKinds({
    ...record,
    kinds: normalizeKinds(kinds),
    kindsUpdatedAt: nowIso,
    updatedAt: nowIso,
  });
}

/**
 * Whether a record is a live watch (not a tombstone).
 * @param {object} record
 * @returns {boolean}
 */
export function isLive(record) {
  return Boolean(record) && !record.removedAt;
}

/**
 * The live watches in a map.
 * @param {object} map WatchMap
 * @returns {object[]} WatchRecord[]
 */
export function liveWatches(map) {
  return Object.values(map || {}).filter(isLive);
}

/**
 * Which posts are a live watch's news: those it lists, and those it knows that came after it began to
 * list their kind, so it did list them. Where the record doesn't tell since when, only the former: a
 * post that shows twice is better than one that shows nowhere.
 * @param {object} map WatchMap
 * @param {{uri: string, at: string}[]} posts `at`: when Bluesky indexed them
 * @returns {Set<string>} their URIs
 */
export function takenPosts(map, posts) {
  const timeByUri = new Map(posts.map(({ uri, at }) => [uri, timeOf(at)]));
  const taken = new Set();
  const take = ({ unseen, known, baselinedAt } = {}, sinceIso) => {
    for (const { uri } of unseen || []) if (timeByUri.has(uri)) taken.add(uri);
    if (!baselinedAt) return;
    const sinceMs = timeOf(laterOf(baselinedAt, sinceIso));
    for (const uri of known || []) if (timeByUri.get(uri) > sinceMs) taken.add(uri);
  };
  for (const record of liveWatches(map)) {
    // While it reports no replies it knows them without having listed them
    const isSilent = storedKinds(record)?.replies === false;
    take(isSilent ? { unseen: record.unseen } : record, record.kindsUpdatedAt);
    take(record.quotes);
  }
  return taken;
}

/**
 * Whether another post can be watched.
 * @param {object} map WatchMap
 * @returns {boolean}
 */
export function canAddWatch(map) {
  return liveWatches(map).length < MAX_WATCHES;
}

/**
 * Apply the replies found by a check to a watch. New ones in a branch that is off, or too deep, are
 * skipped, not reported, also once that has changed. One that came after the change is reported
 * then: a device that hadn't heard of it has skipped it.
 * @param {object} record WatchRecord (live)
 * @param {object[]} replies ReplyInfo[] currently in the thread
 * @param {{nowIso: string, selfDid?: string, report?: boolean,
 *   readTimeOf?: (rkey: string) => string|undefined}} options `report: false` (the watch
 *   doesn't report replies) adds new replies to `known` without reporting them; `readTimeOf`
 *   marks the new ones already read, before the unseen cap chooses what to drop
 * @returns {{record: object, newReplies: object[]}}
 */
export function applyCheck(record, replies, options) {
  const { nowIso, selfDid, report = true, readTimeOf = () => undefined } = options;
  let known;
  let unseen = record.unseen || [];
  let skipped = record.baselined ? record.skipped || [] : [];
  let lastActivityAt = record.lastActivityAt;
  let newReplies = [];
  let changed = false;

  if (!record.baselined) {
    known = [...new Set(replies.map((r) => r.uri))];
    changed = true;
  } else {
    const found = findNewReplies(replies, record, selfDid);
    const isSkipped = new Set(skipped.map((r) => r.uri));
    const isMuted = (r) => {
      if (!isReported(record, r)) return true;
      if (!isSkipped.has(r.uri)) return false;
      const sinceMs = reportedSince(record, r);
      return sinceMs === null || timeOf(r.indexedAt) <= sinceMs;
    };
    const muted = report ? found.newReplies.filter(isMuted) : [];
    const fresh = found.newReplies.filter((r) => !muted.includes(r));
    if (report) newReplies = fresh.map((r) => withRead(r, readTimeOf(r.rkey)));
    const added = [...fresh, ...found.ownNew].map((r) => r.uri);
    known = [...(record.known || []), ...added];
    skipped = [
      ...skipped.filter((r) => !added.includes(r.uri)),
      ...muted
        .filter((r) => !isSkipped.has(r.uri))
        .map(({ uri, indexedAt }) => ({ uri, indexedAt })),
    ];
    if (added.length > 0 || skipped.length > isSkipped.size) changed = true;
    const excess = skipped.length - MAX_SKIPPED_REPLIES;
    if (excess > 0) {
      skipped.sort(byIndexedAt);
      known = [...known, ...skipped.slice(0, excess).map((r) => r.uri)];
      skipped = skipped.slice(excess);
    }
    if (newReplies.length > 0) {
      unseen = capUnseen([...unseen, ...newReplies], MAX_UNSEEN_REPLIES, isHiddenIn(record));
      lastActivityAt = nowIso;
    }
    // Missing on what an older version stored; the thread itself is right about other paths, and
    // about a handle for a DID. Not about a changed handle or another level: a merge could take the
    // old one again, at every check.
    const byUri = new Map(replies.map((r) => [r.uri, r]));
    const placed = unseen.map((entry) => {
      const { path, to, level } = byUri.get(entry.uri) ?? {};
      const isWrong = path && (!entry.path || pathKey(entry.path) !== pathKey(path));
      const isDid = (name) => name.startsWith('did:');
      const lacksTo = to && (!entry.to || (isDid(entry.to) && !isDid(to)));
      const lacksLevel = level && !entry.level;
      if (!isWrong && !lacksTo && !lacksLevel) return entry;
      return {
        ...entry,
        ...(isWrong && { path }),
        ...(lacksTo && { to }),
        ...(lacksLevel && { level }),
      };
    });
    if (placed.some((entry, i) => entry !== unseen[i])) {
      unseen = placed;
      changed = true;
    }
  }

  let knownBefore = record.knownBefore ?? null;
  if (known.length > MAX_KNOWN_REPLIES && replies.length > 0) {
    // Collapse what this fetch can date into knownBefore. Known URIs missing from the fetch
    // have no indexedAt to compare, so they stay known by URI.
    for (const r of replies) knownBefore = laterOf(knownBefore, r.indexedAt);
    const fetched = new Set(replies.map((r) => r.uri));
    known = [
      ...known.filter((uri) => !fetched.has(uri)),
      ...replies.filter((r) => r.indexedAt > knownBefore).map((r) => r.uri),
    ];
    // Over-cap URIs missing from the fetch stay put, so a collapse can leave the record as
    // it was; only a real change moves updatedAt
    if (knownBefore !== (record.knownBefore ?? null) || !sameMembers(known, record.known || [])) {
      changed = true;
    }
  }

  return {
    record: withSkipped(
      {
        ...record,
        baselined: true,
        ...(!record.baselined && { baselinedAt: nowIso }),
        known,
        knownBefore,
        unseen,
        lastActivityAt,
        updatedAt: changed ? nowIso : record.updatedAt,
      },
      skipped
    ),
    newReplies,
  };
}

/**
 * Mark a watch's post as not found or blocked; it is never polled again.
 * @param {object} record WatchRecord
 * @param {string} nowIso
 * @returns {object} WatchRecord
 */
export function markUnavailable(record, nowIso) {
  return { ...record, unavailable: true, updatedAt: nowIso };
}

/**
 * Mark every unseen reply, repost and quote of a watch as seen, removing them, but for replies that
 * don't show, as their branch is off or they are too deep. A `seenBatch` stored by an older version is left to
 * expire.
 * @param {object} record WatchRecord
 * @param {string} nowIso
 * @param {(entry: object) => object} [placeIn] as for `withoutUnreported`
 * @returns {object} WatchRecord
 */
export function markWatchSeen(record, nowIso, placeIn = (entry) => entry) {
  const unseen = (record.unseen || []).filter((entry) => !isReported(record, placeIn(entry)));
  const next = { ...record, unseen, updatedAt: nowIso };
  for (const kind of ENGAGEMENT_KINDS) {
    if (record[kind]) next[kind] = { ...record[kind], unseen: [] };
  }
  return next;
}

/** In `dismissEntries`, names every entry of a watch. */
export const ALL_ENTRIES = '*';

/** How `dismissEntries` names an entry of each kind. */
const ENTRY_KEYS = {
  replies: (entry) => `reply:${entry.uri}`,
  quotes: (entry) => `quote:${entry.uri}`,
  reposts: (entry) => `repost:${entry.did}`,
};

/**
 * The keys of a watch's unseen replies, quotes and reposts, read ones included.
 * @param {object} record WatchRecord
 * @returns {string[]}
 */
export function entryKeys(record) {
  return [
    ...(record.unseen || []).map(ENTRY_KEYS.replies),
    ...ENGAGEMENT_KINDS.flatMap((kind) => (record[kind]?.unseen || []).map(ENTRY_KEYS[kind])),
  ];
}

/**
 * Remove some of a watch's unseen replies, quotes and reposts. They stay known, so a merge with a
 * copy that still lists them doesn't bring them back. A reply this watch skipped is known then too:
 * it was removed from another watch.
 * @param {object} record WatchRecord
 * @param {Set<string>} keys `reply:<uri>`, `quote:<uri>` and `repost:<did>`, or `ALL_ENTRIES`
 * @param {string} nowIso
 * @returns {object} WatchRecord, the same object if it lists none of them
 */
export function dismissEntries(record, keys, nowIso) {
  /** The entries left, or null if all are. */
  const remaining = (kind, entries = []) => {
    const left = entries.filter((e) => !keys.has(ALL_ENTRIES) && !keys.has(ENTRY_KEYS[kind](e)));
    return left.length < entries.length ? left : null;
  };
  const changes = {};
  const unseen = remaining('replies', record.unseen);
  if (unseen) changes.unseen = unseen;
  for (const kind of ENGAGEMENT_KINDS) {
    const left = remaining(kind, record[kind]?.unseen);
    if (left) changes[kind] = { ...record[kind], unseen: left };
  }
  const settled = settleSkipped(record, (r) => keys.has(ENTRY_KEYS.replies(r)));
  if (settled === record && Object.keys(changes).length === 0) return record;
  return { ...settled, ...changes, updatedAt: nowIso };
}

/**
 * Mark a watch's reposts as seen; replies and quotes are left alone.
 * @param {object} record WatchRecord
 * @param {string} nowIso
 * @returns {object} WatchRecord, the same object if there are no unseen reposts
 */
export function markRepostsSeen(record, nowIso) {
  if (!record.reposts?.unseen?.length) return record;
  return { ...record, reposts: { ...record.reposts, unseen: [] }, updatedAt: nowIso };
}

/**
 * Stop watching a post, leaving a tombstone so the removal syncs.
 * @param {object} record WatchRecord
 * @param {string} nowIso
 * @returns {object} tombstone WatchRecord
 */
export function removeWatch(record, nowIso) {
  // Not before the watch began, which another device can have dated later: it would win merges
  return tombstone(record, laterOf(record.watchedAt, nowIso));
}

/**
 * Take the stop of a watch back: the watch as it was, beginning after the stop, as a tombstone wins
 * every merge with a watch that began before it.
 * @param {object} record WatchRecord, as it was when it was stopped
 * @param {object|undefined} stopped its tombstone, if there still is one
 * @param {string} nowIso
 * @returns {object} WatchRecord
 */
export function restoreWatch(record, stopped, nowIso) {
  const beganMs = Math.max(timeOf(nowIso), timeOf(stopped?.removedAt) + 1);
  const watchedAt = new Date(beganMs).toISOString();
  const next = { ...record, ...renewDepth(record, watchedAt), watchedAt, updatedAt: watchedAt };
  delete next.branches;
  const branches = renewBranches(record.branches, watchedAt);
  return branches ? { ...next, branches } : next;
}

/**
 * Merge two copies of the same watch (either may be missing).
 * @param {object|undefined} a WatchRecord
 * @param {object|undefined} b WatchRecord
 * @returns {object} WatchRecord
 */
export function mergeWatch(a, b) {
  if (!a) return b;
  if (!b) return a;

  const epoch = laterOf(a.watchedAt, b.watchedAt);
  const removed = laterOf(a.removedAt, b.removedAt);
  if (removed && timeOf(removed) >= timeOf(epoch)) {
    const source = a.removedAt === removed ? a : b;
    return tombstone(source, removed, epoch);
  }

  const copies = [a, b].filter((c) => !removed || timeOf(c.watchedAt) > timeOf(removed));
  if (copies.length === 1) return copies[0];

  const newer = timeOf(b.updatedAt) > timeOf(a.updatedAt) ? b : a;
  const older = newer === a ? b : a;

  // Not trimmed: the next applyCheck collapses an oversized set into knownBefore using real
  // indexedAt values, so no reply dropped here could be re-reported as new.
  const known = [...new Set([...(a.known || []), ...(b.known || [])])];

  const byUri = new Map();
  for (const r of [...(a.unseen || []), ...(b.unseen || [])]) {
    byUri.set(r.uri, byUri.has(r.uri) ? mergeEntry(byUri.get(r.uri), r) : r);
  }
  const branches = mergeBranches(copies, epoch);
  const depth = mergeDepth(copies, epoch);
  const tests = copies.map((copy) => {
    const uris = new Set((copy.unseen || []).map((r) => r.uri));
    return { knows: knowsIn(copy), lists: (r) => uris.has(r.uri) };
  });
  // A copy that knows a reply without listing it has dismissed it
  const listed = [...byUri.values()]
    .filter((r) => !tests.some(({ knows, lists }) => knows(r) && !lists(r)))
    .sort(byIndexedAt);
  const allSkipped = copies.flatMap((copy) => copy.skipped || []);
  const skipped = [...new Map(allSkipped.map((r) => [r.uri, r])).values()].filter(
    (r) => !tests.some(({ knows, lists }) => knows(r) || lists(r))
  );
  const unseen = capUnseen(listed, MAX_UNSEEN_REPLIES, isHiddenIn({ branches, ...depth }));

  const baselinedAt = mergeBaselinedAt(copies.filter((copy) => copy.baselined));
  const engagement = {};
  for (const kind of ENGAGEMENT_KINDS) {
    const merged = mergeListing(kind, copies, newer);
    if (merged) engagement[kind] = merged;
  }

  // What the watch reports: the copy whose kinds changed last wins
  const kinds = mergeKinds(copies, newer);
  if (kinds) {
    engagement.kinds = kinds.kinds;
    engagement.kindsUpdatedAt = kinds.kindsUpdatedAt;
  }

  // The replies last marked seen: the batch marked seen last wins
  const seenBatch = mergeSeenBatch(copies, newer);
  if (seenBatch) engagement.seenBatch = seenBatch;

  return dropOffKinds({
    postId: newer.postId ?? older.postId,
    url: newer.url ?? older.url,
    uri: a.uri || b.uri || null,
    authorDid: newer.authorDid ?? older.authorDid ?? null,
    authorHandle: newer.authorHandle ?? older.authorHandle ?? null,
    snippet: newer.snippet ?? older.snippet ?? '',
    watchedAt: epoch,
    updatedAt: laterOf(a.updatedAt, b.updatedAt),
    lastActivityAt: laterOf(a.lastActivityAt, b.lastActivityAt),
    removedAt: null,
    baselined: Boolean(a.baselined || b.baselined),
    ...(baselinedAt && { baselinedAt }),
    knownBefore: laterOf(a.knownBefore, b.knownBefore),
    known,
    unseen,
    unavailable: Boolean(a.unavailable || b.unavailable),
    ...(branches && { branches }),
    ...depth,
    ...(skipped.length > 0 && { skipped }),
    ...engagement,
  });
}

/**
 * Merge two watch maps record by record.
 * @param {object} a WatchMap
 * @param {object} b WatchMap
 * @returns {object} WatchMap
 */
export function mergeWatchMaps(a, b) {
  const result = {};
  const ids = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  for (const id of ids) result[id] = mergeWatch(a?.[id], b?.[id]);
  return result;
}

/**
 * The post ids whose records differ between two maps.
 * @param {object} before WatchMap
 * @param {object} after WatchMap
 * @returns {Set<string>}
 */
export function changedIds(before, after) {
  const changed = new Set();
  const ids = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  for (const id of ids) {
    if (comparable(before?.[id]) !== comparable(after?.[id])) changed.add(id);
  }
  return changed;
}

/** A record without its `seenBatch` once the batch has expired (or is unusable). */
function withoutExpiredBatch(record, nowMs) {
  if (record.seenBatch === undefined || isActiveBatch(record.seenBatch, nowMs)) return record;
  const next = { ...record };
  delete next.seenBatch;
  return next;
}

/** A record without the replies and quotes read long enough ago to remove. */
function withoutExpiredRead(record, nowMs) {
  const kept = (entries) => (entries || []).filter((entry) => !isReadExpired(entry, nowMs));
  let next = record;
  const unseen = kept(record.unseen);
  if (unseen.length < (record.unseen || []).length) next = { ...next, unseen };
  const quotes = kept(record.quotes?.unseen);
  if (quotes.length < (record.quotes?.unseen || []).length) {
    next = { ...next, quotes: { ...record.quotes, unseen: quotes } };
  }
  return next;
}

/**
 * Expire idle watches, drop old tombstones, expired batches of replies just seen and replies
 * and quotes read long enough ago, and enforce the watch limit.
 * @param {object} map WatchMap
 * @param {number} nowMs
 * @returns {object} WatchMap
 */
export function pruneWatches(map, nowMs) {
  const nowIso = new Date(nowMs).toISOString();
  const result = {};
  for (const [id, record] of Object.entries(map || {})) {
    if (isLive(record)) {
      result[id] =
        nowMs - timeOf(record.lastActivityAt) > WATCH_EXPIRY_MS
          ? tombstone(record, nowIso)
          : withoutExpiredRead(withoutExpiredBatch(record, nowMs), nowMs);
    } else if (nowMs - timeOf(record.removedAt) <= WATCH_TOMBSTONE_TTL_MS) {
      result[id] = record;
    }
  }
  const live = liveWatches(result).sort(
    (x, y) => timeOf(y.lastActivityAt) - timeOf(x.lastActivityAt)
  );
  for (const record of live.slice(MAX_WATCHES)) {
    result[record.postId] = tombstone(record, nowIso);
  }
  return result;
}

/**
 * Unseen replies, reposts and quotes across live watches.
 * @param {object} map WatchMap
 * @returns {{replies: number, reposts: number, quotes: number}}
 */
export function unseenBreakdownTotal(map) {
  const total = { replies: 0, reposts: 0, quotes: 0 };
  for (const record of liveWatches(map)) {
    const b = unseenBreakdown(record);
    total.replies += b.replies;
    total.reposts += b.reposts;
    total.quotes += b.quotes;
  }
  return total;
}

/**
 * Total unseen activity (replies, reposts and quotes) across live watches.
 * @param {object} map WatchMap
 * @returns {number}
 */
export function unseenTotal(map) {
  return breakdownTotal(unseenBreakdownTotal(map));
}

/**
 * Unseen replies, reposts and quotes for one post (all 0 if it is not a live watch).
 * @param {object} map WatchMap
 * @param {string} postId
 * @returns {{replies: number, reposts: number, quotes: number}}
 */
export function unseenBreakdownFor(map, postId) {
  const record = map?.[postId];
  return isLive(record) ? unseenBreakdown(record) : unseenBreakdown(undefined);
}

/**
 * Unseen activity (replies, reposts and quotes) for one post, or 0 if it is not a live watch.
 * @param {object} map WatchMap
 * @param {string} postId
 * @returns {number}
 */
export function unseenCountFor(map, postId) {
  return breakdownTotal(unseenBreakdownFor(map, postId));
}

function newestUnseenTime(record) {
  const times = (record.unseen || []).filter(isUnread).map((r) => timeOf(r.indexedAt));
  for (const kind of ENGAGEMENT_KINDS) {
    for (const entry of (record[kind]?.unseen || []).filter(isUnread)) {
      times.push(timeOf(unseenTime(kind, entry)));
    }
  }
  return Math.max(...times);
}

/**
 * Live watches in display order: those with unseen activity first (newest unseen first),
 * then the rest by most recent activity.
 * @param {object} map WatchMap
 * @returns {object[]} WatchRecord[]
 */
export function sortForList(map) {
  const live = liveWatches(map);
  const hasUnseen = (r) => breakdownTotal(unseenBreakdown(r)) > 0;
  const withUnseen = live
    .filter(hasUnseen)
    .sort((x, y) => newestUnseenTime(y) - newestUnseenTime(x));
  const rest = live
    .filter((r) => !hasUnseen(r))
    .sort((x, y) => timeOf(y.lastActivityAt) - timeOf(x.lastActivityAt));
  return [...withUnseen, ...rest];
}

/**
 * Whether hide-read should hide a feed item for being read. A read post in a watched
 * thread with unseen activity (replies, or reposts and quotes when followed) stays visible.
 * @param {boolean} isRead The post is in the seen state.
 * @param {boolean} watchEnabled The "Watch threads" setting is on.
 * @param {number} unseenCount Unseen activity for the post (0 if not watched).
 * @returns {boolean}
 */
export function hiddenAsRead(isRead, watchEnabled, unseenCount) {
  return Boolean(isRead) && !(watchEnabled && unseenCount > 0);
}
