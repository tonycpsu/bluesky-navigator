// SurrealQL for the remote `topicmute` table, one record per muted topic, and the adapter that
// lets a RecordStore keep muted topics.

import { recordQueries } from '../watch/recordQueries.js';
import { normalizeTime } from '../watch/watchRemote.js';
import { hasOldTombstones, mergeMute, mergeMuteMaps, pruneMutes } from './topicMutes.js';
import { TOPIC_TOMBSTONE_TTL_MS } from './topicRecords.js';
import { changedIdsBy, isValidTopicId, textOr, timeOrNull } from './topicRemote.js';

/** GM storage key for the map of muted topics. */
export const TOPIC_MUTES_GM_KEY = 'bluesky_navigator_topic_mutes';

const { isValidRecord, buildUpserts, buildSelect, buildCleanup } = recordQueries({
  table: 'topicmute',
  idField: 'topicId',
  startField: 'mutedAt',
  isValidId: isValidTopicId,
  // Quoted, because an id of only digits would otherwise be read as a number
  recordId: (topicId) => `topicmute:\`${topicId}\``,
  tombstoneTtlMs: TOPIC_TOMBSTONE_TTL_MS,
});

/**
 * Turn remote rows into a map of topicId to TopicMute. Rows without a valid id or timestamps are
 * dropped; missing fields get their empty value, and timestamps are normalized.
 */
function parseRows(rows) {
  const map = {};
  for (const row of rows || []) {
    if (!isValidRecord(row)) continue;
    map[row.topicId] = {
      topicId: row.topicId,
      name: textOr(row.name, ''),
      description: textOr(row.description, ''),
      category: textOr(row.category, ''),
      mutedAt: normalizeTime(row.mutedAt),
      updatedAt: normalizeTime(row.updatedAt),
      removedAt: timeOrNull(row.removedAt),
      clearedAt: timeOrNull(row.clearedAt),
      lastActiveAt: timeOrNull(row.lastActiveAt),
    };
  }
  return map;
}

/**
 * A record as text that is equal for equal records. Only the day of `lastActiveAt` counts: it
 * moves with most reads of a topic, and would otherwise cause an upload each time.
 */
function comparable(record) {
  if (!record) return '';
  // Parsing gives every copy the same fields, key order and timestamp format
  const parsed = parseRows([record])[record.topicId];
  if (!parsed) return JSON.stringify(record);
  return JSON.stringify({ ...parsed, lastActiveAt: parsed.lastActiveAt?.slice(0, 10) });
}

/**
 * RecordStore adapter for muted topics (TopicMute records by topic id).
 * @type {import('../watch/RecordStore.js').RecordAdapter}
 */
export const muteAdapter = {
  gmKey: TOPIC_MUTES_GM_KEY,
  // From SurrealDB 3.0 on, selecting from a table that doesn't exist is an error
  setupQuery: 'DEFINE TABLE IF NOT EXISTS topicmute;',
  mapKey: 'mutes',
  logNames: { store: 'TopicMuteStore', one: 'topic mute', many: 'topic mutes' },
  idOf: (record) => record.topicId,
  merge: mergeMute,
  mergeMaps: mergeMuteMaps,
  changedIds: changedIdsBy(comparable),
  prune: pruneMutes,
  buildUpserts,
  buildSelect,
  parseRows,
  buildCleanup,
  // Most people mute nothing, and would send it with every page load
  needsCleanup: hasOldTombstones,
};
