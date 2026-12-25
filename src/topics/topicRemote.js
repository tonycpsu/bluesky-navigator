// SurrealQL for the remote `topicwatch` table, one record per watched topic, and the adapter
// that lets a RecordStore keep watched topics.

import { isValidTimestamp } from '../StateManager.js';
import { recordQueries } from '../watch/recordQueries.js';
import { normalizeTime } from '../watch/watchRemote.js';
import {
  FOUND_VIA,
  TOPIC_TOMBSTONE_TTL_MS,
  mergeTopicMaps,
  mergeTopicWatch,
  pruneTopics,
} from './topicRecords.js';

/** GM storage key for the map of watched topics. */
export const TOPIC_WATCHES_GM_KEY = 'bluesky_navigator_topic_watches';

// Bluesky's topic ids are hex strings; anything else is rejected before it reaches SurrealQL
const TOPIC_ID_RE = /^[a-zA-Z0-9]+$/;

/**
 * Whether a topic id can be used in a query.
 * @param {any} topicId
 * @returns {boolean}
 */
export function isValidTopicId(topicId) {
  return typeof topicId === 'string' && TOPIC_ID_RE.test(topicId);
}

/** Quoted, because an id of only digits would otherwise be read as a number. */
function topicRecordId(topicId) {
  return `topicwatch:\`${topicId}\``;
}

const { isValidRecord, buildUpserts, buildSelect, buildCleanup } = recordQueries({
  table: 'topicwatch',
  idField: 'topicId',
  isValidId: isValidTopicId,
  recordId: topicRecordId,
  tombstoneTtlMs: TOPIC_TOMBSTONE_TTL_MS,
});

/**
 * A remote value if it is text, or else the fallback.
 * @param {any} value
 * @param {string|null} fallback
 * @returns {string|null}
 */
export function textOr(value, fallback) {
  return typeof value === 'string' ? value : fallback;
}

/**
 * A valid timestamp as toISOString writes it, or null.
 * @param {any} value
 * @returns {string|null}
 */
export function timeOrNull(value) {
  return isValidTimestamp(value) ? normalizeTime(value) : null;
}

/** `known` entries, with the state of a post dropped at the cap only where there is any. */
function parseKnown(entries) {
  if (!Array.isArray(entries)) return [];
  return entries
    .filter((k) => typeof k?.uri === 'string' && isValidTimestamp(k.at))
    .map((k) => ({
      uri: k.uri,
      at: normalizeTime(k.at),
      ...(k.hidden === true ? { hidden: true } : {}),
      ...(isValidTimestamp(k.seenAt) ? { seenAt: normalizeTime(k.seenAt) } : {}),
      ...(isValidTimestamp(k.reportedAt) ? { reportedAt: normalizeTime(k.reportedAt) } : {}),
    }));
}

function parsePosts(posts) {
  if (!Array.isArray(posts)) return [];
  return posts
    .filter((p) => typeof p?.uri === 'string' && isValidTimestamp(p.indexedAt))
    .map((p) => ({
      uri: p.uri,
      authorDid: textOr(p.authorDid, null),
      authorHandle: textOr(p.authorHandle, null),
      authorName: textOr(p.authorName, null),
      authorAvatar: textOr(p.authorAvatar, null),
      text: textOr(p.text, ''),
      indexedAt: normalizeTime(p.indexedAt),
      likeCount: Number.isFinite(p.likeCount) ? p.likeCount : 0,
      seenAt: timeOrNull(p.seenAt),
      reportedAt: timeOrNull(p.reportedAt),
      unfiltered: Boolean(p.unfiltered),
      hidden: Boolean(p.hidden),
      ...(FOUND_VIA.includes(p.via) ? { via: p.via } : {}),
    }));
}

/**
 * Turn remote rows into a map of topicId to TopicWatch. Rows without a valid id or timestamps
 * are dropped, as are malformed `known` and `posts` entries; missing fields get their empty
 * value, and timestamps are normalized so an unchanged record compares equal to the local copy.
 */
function parseRows(rows) {
  const map = {};
  for (const row of rows || []) {
    if (!isValidRecord(row)) continue;
    map[row.topicId] = {
      topicId: row.topicId,
      name: textOr(row.name, ''),
      category: textOr(row.category, ''),
      watchedAt: normalizeTime(row.watchedAt),
      updatedAt: normalizeTime(row.updatedAt),
      removedAt: timeOrNull(row.removedAt),
      clearedAt: timeOrNull(row.clearedAt),
      endedAt: timeOrNull(row.endedAt),
      lastAlertAt: timeOrNull(row.lastAlertAt),
      lastNewestAt: timeOrNull(row.lastNewestAt),
      lastCheckedAt: timeOrNull(row.lastCheckedAt),
      searchedAt: timeOrNull(row.searchedAt),
      baselined: Boolean(row.baselined),
      knownBefore: timeOrNull(row.knownBefore),
      known: parseKnown(row.known),
      posts: parsePosts(row.posts),
    };
  }
  return map;
}

function sortedByUri(entries) {
  return [...entries].sort((a, b) => (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0));
}

/** A post without what can change at every check: its likes and its author's profile. */
function comparablePost(post) {
  return { ...post, likeCount: 0, authorHandle: null, authorName: null, authorAvatar: null };
}

/**
 * A record as text that is equal for equal records: `known` and `posts` compare as sets by URI.
 * `lastCheckedAt`, `searchedAt`, like counts and authors' profiles are left out, so a check or
 * search that finds nothing new isn't pushed; they go along with the next change that is.
 */
function comparable(record) {
  if (!record) return '';
  // Parsing gives every copy the same fields, key order and timestamp format
  const parsed = parseRows([record])[record.topicId];
  if (!parsed) return JSON.stringify(record);
  return JSON.stringify({
    ...parsed,
    lastCheckedAt: null,
    searchedAt: null,
    known: sortedByUri(parsed.known),
    posts: sortedByUri(parsed.posts).map(comparablePost),
  });
}

/**
 * A RecordAdapter's `changedIds`: the ids whose records differ between two maps.
 * @param {(record: object|undefined) => string} toText text that is equal for equal records
 * @returns {(before: object, after: object) => Set<string>}
 */
export function changedIdsBy(toText) {
  return (before, after) => {
    const ids = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    // Object.hasOwn: an id such as `constructor` would otherwise find an inherited property
    const textOf = (map, id) => toText(map && Object.hasOwn(map, id) ? map[id] : undefined);
    return new Set([...ids].filter((id) => textOf(before, id) !== textOf(after, id)));
  };
}

/**
 * RecordStore adapter for watched topics (TopicWatch records by topic id).
 * @type {import('../watch/RecordStore.js').RecordAdapter}
 */
export const topicAdapter = {
  gmKey: TOPIC_WATCHES_GM_KEY,
  // From SurrealDB 3.0 on, selecting from a table that doesn't exist is an error
  setupQuery: 'DEFINE TABLE IF NOT EXISTS topicwatch;',
  mapKey: 'topics',
  logNames: { store: 'TopicStore', one: 'topic', many: 'topics' },
  idOf: (record) => record.topicId,
  merge: mergeTopicWatch,
  mergeMaps: mergeTopicMaps,
  changedIds: changedIdsBy(comparable),
  prune: pruneTopics,
  buildUpserts,
  buildSelect,
  parseRows,
  buildCleanup,
};
