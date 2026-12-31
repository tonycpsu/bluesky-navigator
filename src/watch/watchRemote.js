// SurrealQL for the remote `watch` table: one record per watched post, keyed like `seen`.

import { isValidPostId } from '../StateManager.js';
import { cleanBranches } from './branches.js';
import { depthOf, isLevel } from './reach.js';
import { recordQueries } from './recordQueries.js';
import { WATCH_TOMBSTONE_TTL_MS } from './watchRecords.js';
import { normalizeSeenBatch } from './seenBatch.js';

/**
 * Record id for a post's remote watch entry, with the same character mapping as
 * `seenRecordId` (`-` and anything else outside [a-zA-Z0-9_] becomes `_`).
 * @param {string} postId
 * @returns {string}
 */
export function watchRecordId(postId) {
  return `watch:${postId.replace(/[^a-zA-Z0-9_]/g, '_')}`;
}

const TIMESTAMP_FIELDS = [
  'watchedAt',
  'updatedAt',
  'lastActivityAt',
  'removedAt',
  'knownBefore',
  'kindsUpdatedAt',
];

/**
 * An unseen reply or quote with its times normalized, and without a read mark that isn't a
 * valid time, a path that isn't a list of ids, a `to` that is no name or a `level` that is none.
 */
function cleanEntry(entry) {
  if (!entry || typeof entry !== 'object') return entry;
  const clean = { ...entry };
  for (const field of ['indexedAt', 'foundAt']) {
    if (field in clean) clean[field] = normalizeTime(clean[field]);
  }
  for (const mark of ['readAt', 'unreadAt']) {
    if (!(mark in clean)) continue;
    if (typeof clean[mark] === 'string' && !isNaN(Date.parse(clean[mark]))) {
      clean[mark] = normalizeTime(clean[mark]);
    } else {
      delete clean[mark];
    }
  }
  if ('path' in clean && !(Array.isArray(clean.path) && clean.path.every(isValidPostId))) {
    delete clean.path;
  }
  if ('to' in clean && !(typeof clean.to === 'string' && clean.to)) delete clean.to;
  if ('level' in clean && !isLevel(clean.level)) delete clean.level;
  return clean;
}

/** The server may return datetimes in another format; store them as toISOString does. */
export function normalizeTime(value) {
  if (typeof value !== 'string') return value;
  const t = Date.parse(value);
  return isNaN(t) ? value : new Date(t).toISOString();
}

/** Normalize when the first check was through (optional), or drop it if it is no time. */
function cleanBaselinedAt(parsed) {
  if (!('baselinedAt' in parsed)) return;
  const at = normalizeTime(parsed.baselinedAt);
  if (typeof at === 'string' && !isNaN(Date.parse(at))) parsed.baselinedAt = at;
  else delete parsed.baselinedAt;
}

const queries = recordQueries({
  table: 'watch',
  idField: 'postId',
  isValidId: isValidPostId,
  recordId: watchRecordId,
  tombstoneTtlMs: WATCH_TOMBSTONE_TTL_MS,
});

/** Upserts for WatchRecords; see `recordQueries`. */
export const buildWatchUpsertStatements = queries.buildUpserts;
/** Selects every watch row, or those of some post ids; see `recordQueries`. */
export const buildWatchSelectQuery = queries.buildSelect;
/** Deletes watch tombstones older than 30 days; see `recordQueries`. */
export const buildWatchCleanupQuery = queries.buildCleanup;

/**
 * Turn remote rows into a WatchMap. Drops the record `id`, skips rows without a valid
 * postId, fills missing `known`/`unseen` arrays (the record's own and those of its optional
 * `reposts`/`quotes` sub-records), drops invalid read marks, cleans up the optional
 * `baselinedAt`, `depth`, `branches`, `skipped` and `seenBatch` (dropped when it has no valid `at` or no usable replies) and normalizes
 * timestamps (so an unchanged record compares equal to the local copy).
 * @param {object[]} rows
 * @returns {object} WatchMap
 */
export function parseWatchRows(rows) {
  const map = {};
  for (const row of rows || []) {
    if (!row || !isValidPostId(row.postId)) continue;
    // eslint-disable-next-line no-unused-vars
    const { id, ...record } = row;
    const parsed = {
      ...record,
      known: Array.isArray(record.known) ? record.known : [],
      unseen: Array.isArray(record.unseen) ? record.unseen.map(cleanEntry) : [],
    };
    for (const field of TIMESTAMP_FIELDS) {
      if (field in parsed) parsed[field] = normalizeTime(parsed[field]);
    }
    // Reposts and quotes (optional; records from older versions have neither)
    for (const kind of ['reposts', 'quotes']) {
      const sub = record[kind];
      if (!sub || typeof sub !== 'object' || Array.isArray(sub)) {
        delete parsed[kind];
        continue;
      }
      parsed[kind] = {
        ...sub,
        known: Array.isArray(sub.known) ? sub.known : [],
        unseen: Array.isArray(sub.unseen) ? sub.unseen.map(cleanEntry) : [],
      };
      if ('knownBefore' in sub) parsed[kind].knownBefore = normalizeTime(sub.knownBefore);
      cleanBaselinedAt(parsed[kind]);
    }
    cleanBaselinedAt(parsed);
    // What the watch reports (optional; records from older versions follow the settings)
    if (!parsed.kinds || typeof parsed.kinds !== 'object' || Array.isArray(parsed.kinds)) {
      delete parsed.kinds;
      delete parsed.kindsUpdatedAt;
    }
    // How deep it goes (optional; older versions never write it)
    const limit = depthOf(record);
    delete parsed.depth;
    delete parsed.depthAt;
    if (limit) Object.assign(parsed, { depth: limit.depth, depthAt: limit.at });
    // The branches turned off or on (optional; older versions never write them)
    const branches = cleanBranches(record.branches);
    if (branches) parsed.branches = branches;
    else delete parsed.branches;
    // Replies found while their branch was off or they were too deep (optional, as those)
    const skipped = (Array.isArray(record.skipped) ? record.skipped : [])
      .filter((r) => typeof r?.uri === 'string' && !isNaN(Date.parse(r.indexedAt)))
      .map(({ uri, indexedAt }) => ({ uri, indexedAt: normalizeTime(indexedAt) }));
    if (skipped.length > 0) parsed.skipped = skipped;
    else delete parsed.skipped;
    // The replies last marked seen (optional; older versions never write it)
    const seenBatch = normalizeSeenBatch(record.seenBatch);
    if (seenBatch) parsed.seenBatch = seenBatch;
    else delete parsed.seenBatch;
    map[record.postId] = parsed;
  }
  return map;
}
