// Pure helpers for a watch's reposts and quotes: when a check needs to list them, how far to
// page, applying what a listing found, and merging copies from other tabs and devices.
//
// A watch record may hold two optional sub-records, present once that kind is baselined:
//   reposts: {count, known: reposter DIDs (oldest first), unseen: RepostInfo[]}
//   quotes:  {count, known: quote URIs (oldest first), knownBefore, unseen: ReplyInfo[]}
// `count` is the post's repostCount / quoteCount at the last check. getPostThread returns it
// for free, so a listing is only requested when it grew. Records without them (older
// records, or the settings off) work as before.

import { postInfo } from './replyTree.js';
import { capUnseen, isUnread, mergeMarks, withRead } from './readMarks.js';

/** The kinds a watch can follow besides replies. */
export const ENGAGEMENT_KINDS = ['reposts', 'quotes'];
/** Items requested per getRepostedBy / getQuotes page (the lexicons' maximum). */
export const ENGAGEMENT_PAGE_SIZE = 100;
/** Most pages one check requests per kind. */
export const MAX_ENGAGEMENT_PAGES = 3;
/** Most reposter DIDs / quote URIs a watch keeps in `known`. */
export const MAX_KNOWN_ENGAGEMENT = 1000;
/** Most reposts / quotes a watch keeps in `unseen`. */
export const MAX_UNSEEN_ENGAGEMENT = 200;

/** The count field on a PostView for each kind. */
export const COUNT_FIELDS = { reposts: 'repostCount', quotes: 'quoteCount' };

function timeOf(timestamp) {
  const t = timestamp ? Date.parse(timestamp) : NaN;
  return isNaN(t) ? 0 : t;
}

function laterOf(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return timeOf(b) > timeOf(a) ? b : a;
}

/** The key that identifies a listed item: a reposter's DID, a quote's URI. */
export function listedKey(kind, item) {
  return kind === 'reposts' ? item?.did : item?.uri;
}

/** The key of an unseen entry. */
function unseenKey(kind, entry) {
  return kind === 'reposts' ? entry?.did : entry?.uri;
}

/** The time of an unseen entry: when a repost was found, when a quote was indexed. */
export function unseenTime(kind, entry) {
  return kind === 'reposts' ? entry?.foundAt : entry?.indexedAt;
}

/**
 * Whether a listed item is already known to a sub-record.
 * @param {'reposts'|'quotes'} kind
 * @param {object|undefined} state the record's `reposts` or `quotes`
 * @param {object} item a ProfileView (reposts) or PostView (quotes)
 * @returns {boolean}
 */
export function isKnownListed(kind, state, item) {
  if (!state) return false;
  if ((state.known || []).includes(listedKey(kind, item))) return true;
  return Boolean(
    kind === 'quotes' && state.knownBefore && item?.indexedAt && item.indexedAt <= state.knownBefore
  );
}

/**
 * Whether a check has to list this kind: never baselined while the post has some, or the
 * count grew since the last check.
 * @param {object|undefined} state
 * @param {number} count the post's current count
 * @returns {boolean}
 */
export function needsListing(state, count) {
  if (!Number.isFinite(count) || count <= 0) return false;
  if (!state) return true;
  return count > (Number.isFinite(state.count) ? state.count : 0);
}

/**
 * Whether to stop paging after a page. A baseline takes one page. Otherwise paging stops at
 * the last page, at a page holding an already-known item (listings are newest first, so the
 * rest are older), or once at least as many new items as the count grew by were found.
 * @param {object} options
 * @param {'reposts'|'quotes'} options.kind
 * @param {object|undefined} options.state
 * @param {object[]} options.page the items on this page
 * @param {string|undefined} options.cursor the page's cursor
 * @param {number} options.found new items found so far, this page included
 * @param {number} options.count the post's current count
 * @returns {boolean}
 */
export function stopPaging({ kind, state, page, cursor, found, count }) {
  if (!state || !cursor || page.length === 0) return true;
  if (page.some((item) => isKnownListed(kind, state, item))) return true;
  return found >= count - (Number.isFinite(state.count) ? state.count : 0);
}

function repostInfo(profile, nowIso) {
  return {
    did: profile.did,
    handle: profile.handle,
    name: profile.displayName,
    avatar: profile.avatar,
    foundAt: nowIso,
  };
}

function capKnown(known) {
  return known.length > MAX_KNOWN_ENGAGEMENT ? known.slice(-MAX_KNOWN_ENGAGEMENT) : known;
}

/**
 * Apply one check's result for a kind to its sub-record.
 * @param {'reposts'|'quotes'} kind
 * @param {object|undefined} state the record's sub-record (undefined: not baselined)
 * @param {{count: number, listed: object[]|null, more?: boolean}} result `listed` is null when
 *   no listing was needed; `more` says the listing stopped before its end
 * @param {{nowIso: string, selfDid?: string|null,
 *   readTimeOf?: (rkey: string) => string|undefined}} options `readTimeOf` marks new quotes
 *   already read, before the unseen cap chooses what to drop
 * @returns {{state: object, found: object[], changed: boolean}} `found` is the new items
 *   (RepostInfo or ReplyInfo, oldest first), never the user's own
 */
export function applyListing(kind, state, result, options) {
  const { nowIso, selfDid, readTimeOf = () => undefined } = options;
  const count = Number.isFinite(result?.count) ? result.count : 0;
  // Listings are newest first; records keep oldest first
  const listed = [...(result?.listed || [])].filter((item) => listedKey(kind, item)).reverse();

  if (!state) {
    const known = capKnown([...new Set(listed.map((item) => listedKey(kind, item)))]);
    const baseline = {
      count,
      known,
      unseen: [],
      ...(kind === 'quotes' && { baselinedAt: nowIso }),
    };
    if (kind === 'quotes') {
      // Quotes older than the last one listed were never seen; they predate the watch
      baseline.knownBefore = result?.more && listed.length > 0 ? listed[0].indexedAt || null : null;
    }
    return { state: baseline, found: [], changed: true };
  }

  if (result?.listed == null) {
    if (count === state.count) return { state, found: [], changed: false };
    return { state: { ...state, count }, found: [], changed: true };
  }

  const seenKeys = new Set();
  const found = [];
  const added = [];
  for (const item of listed) {
    const key = listedKey(kind, item);
    if (seenKeys.has(key) || isKnownListed(kind, state, item)) continue;
    seenKeys.add(key);
    added.push(key);
    const author = kind === 'reposts' ? item.did : item.author?.did;
    if (selfDid && author === selfDid) continue;
    if (kind === 'reposts') {
      found.push(repostInfo(item, nowIso));
    } else {
      const quote = postInfo(item);
      found.push(withRead(quote, readTimeOf(quote.rkey)));
    }
  }
  const changed = added.length > 0 || count !== state.count;
  if (!changed) return { state, found, changed };
  return {
    state: {
      ...state,
      count,
      known: capKnown([...(state.known || []), ...added]),
      unseen: capUnseen([...(state.unseen || []), ...found], MAX_UNSEEN_ENGAGEMENT),
    },
    found,
    changed,
  };
}

/**
 * Apply a check's reposts and quotes to a watch. Kinds missing from the result (the setting
 * is off, or the listing failed) are left as they are.
 * @param {object} record WatchRecord (live)
 * @param {{reposts?: object, quotes?: object}} result
 * @param {{nowIso: string, selfDid?: string|null,
 *   readTimeOf?: (rkey: string) => string|undefined}} options as for `applyListing`
 * @returns {{record: object, newReposts: object[], newQuotes: object[], changed: boolean}}
 */
export function applyEngagement(record, result, options) {
  let next = record;
  let changed = false;
  const fresh = { reposts: [], quotes: [] };
  for (const kind of ENGAGEMENT_KINDS) {
    if (!result?.[kind]) continue;
    const applied = applyListing(kind, record[kind], result[kind], options);
    if (!applied.changed) continue;
    changed = true;
    fresh[kind] = applied.found;
    next = { ...next, [kind]: applied.state };
  }
  if (changed) {
    next = { ...next, updatedAt: options.nowIso };
    if (fresh.reposts.length > 0 || fresh.quotes.length > 0) {
      next.lastActivityAt = options.nowIso;
    }
  }
  return { record: next, newReposts: fresh.reposts, newQuotes: fresh.quotes, changed };
}

/**
 * When the first checks of all these copies were through: before that one of them can know an item
 * without having listed it.
 * @param {{baselinedAt?: string}[]} copies records or their `quotes`, only checked ones
 * @returns {string|undefined} undefined if one doesn't tell, as older versions don't
 */
export function mergeBaselinedAt(copies) {
  if (copies.some((copy) => !copy.baselinedAt)) return undefined;
  return copies.reduce((latest, copy) => laterOf(latest, copy.baselinedAt), undefined);
}

/**
 * Merge the copies of one kind's sub-record. An unseen item stays unless a copy knows it
 * without listing it as unseen (that copy marked it seen). An item listed by both keeps the
 * latest of each read mark.
 * @param {'reposts'|'quotes'} kind
 * @param {object[]} copies the WatchRecords being merged
 * @param {object} newer the most recently updated of them
 * @returns {object|undefined} the merged sub-record, undefined when no copy has one
 */
export function mergeListing(kind, copies, newer) {
  const states = copies.map((c) => c[kind]).filter(Boolean);
  if (states.length === 0) return undefined;
  if (states.length === 1) return states[0];
  const known = [...new Set(states.flatMap((s) => s.known || []))];
  const byKey = new Map();
  for (const entry of states.flatMap((s) => s.unseen || [])) {
    const key = unseenKey(kind, entry);
    byKey.set(key, byKey.has(key) ? mergeMarks(byKey.get(key), entry) : entry);
  }
  const knows = (s, key) => (s.known || []).includes(key);
  const listed = [...byKey.entries()]
    .filter(
      ([key]) =>
        !states.some(
          (s) => knows(s, key) && !(s.unseen || []).some((u) => unseenKey(kind, u) === key)
        )
    )
    .map(([, entry]) => entry)
    .sort((x, y) => timeOf(unseenTime(kind, x)) - timeOf(unseenTime(kind, y)));
  // Reposts have no read marks, so the oldest of them go first
  const unseen = capUnseen(listed, MAX_UNSEEN_ENGAGEMENT);
  const merged = {
    count: (newer[kind] ?? states[0]).count,
    known,
    unseen,
  };
  if (kind === 'quotes') {
    merged.knownBefore = states.reduce((t, s) => laterOf(t, s.knownBefore), null);
    const baselinedAt = mergeBaselinedAt(states);
    if (baselinedAt) merged.baselinedAt = baselinedAt;
  }
  return merged;
}

/**
 * Unseen activity counts for one record. Read replies and quotes don't count.
 * @param {object|undefined} record WatchRecord
 * @returns {{replies: number, reposts: number, quotes: number}}
 */
export function unseenBreakdown(record) {
  return {
    replies: (record?.unseen || []).filter(isUnread).length,
    reposts: (record?.reposts?.unseen || []).length,
    quotes: (record?.quotes?.unseen || []).filter(isUnread).length,
  };
}

/**
 * Sum of a breakdown.
 * @param {{replies: number, reposts: number, quotes: number}} b
 * @returns {number}
 */
export function breakdownTotal(b) {
  return (b?.replies || 0) + (b?.reposts || 0) + (b?.quotes || 0);
}
