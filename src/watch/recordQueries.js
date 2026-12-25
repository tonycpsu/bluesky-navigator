// SurrealQL shared by the remote tables that hold one record per id (`watch`, `topicwatch`,
// `topicmute`).

import { isValidTimestamp } from '../StateManager.js';

/** Replace lone surrogates (e.g. half an emoji) with U+FFFD; SurrealQL rejects them. */
function wellFormed(text) {
  if (typeof text.toWellFormed === 'function') return text.toWellFormed();
  return text.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    '\uFFFD'
  );
}

/** A record as JSON for a CONTENT clause, with lone surrogates replaced. */
function recordJson(record) {
  return JSON.stringify(record, (key, value) =>
    typeof value === 'string' ? wellFormed(value) : value
  );
}

/**
 * Query builders for one table.
 * @param {object} options
 * @param {string} options.table
 * @param {string} options.idField the record field holding its id
 * @param {string} [options.startField] the record field holding when it began
 * @param {(id: any) => boolean} options.isValidId ids it rejects never reach a query
 * @param {(id: string) => string} options.recordId SurrealDB record id for a valid id
 * @param {number} options.tombstoneTtlMs how long tombstones are kept
 */
export function recordQueries({
  table,
  idField,
  startField = 'watchedAt',
  isValidId,
  recordId,
  tombstoneTtlMs,
}) {
  /** Whether a record or remote row has a valid id and timestamps. */
  function isValidRecord(record) {
    return (
      Boolean(record) &&
      isValidId(record[idField]) &&
      isValidTimestamp(record[startField]) &&
      isValidTimestamp(record.updatedAt) &&
      (record.removedAt == null || isValidTimestamp(record.removedAt))
    );
  }

  /**
   * One UPSERT per valid record, with lone surrogates in strings replaced by U+FFFD.
   * @param {object[]} records
   * @returns {{statements: string[], skipped: string[]}} statements and the other records' ids
   */
  function buildUpserts(records) {
    const statements = [];
    const skipped = [];
    for (const record of records) {
      if (!isValidRecord(record)) {
        skipped.push(record?.[idField]);
        continue;
      }
      statements.push(`UPSERT ${recordId(record[idField])} CONTENT ${recordJson(record)};`);
    }
    return { statements, skipped };
  }

  /**
   * Select every row, or only the rows for the given ids (invalid ids are dropped).
   * @param {string[]} [ids]
   * @returns {string|null} the query, or null if `ids` holds no valid id
   */
  function buildSelect(ids) {
    if (ids === undefined) return `SELECT * FROM ${table};`;
    const recordIds = ids.filter(isValidId).map(recordId);
    return recordIds.length > 0 ? `SELECT * FROM ${recordIds.join(', ')};` : null;
  }

  /**
   * Delete tombstones older than the tombstone TTL.
   * @param {number} nowMs
   * @returns {string}
   */
  function buildCleanup(nowMs) {
    const cutoff = new Date(nowMs - tombstoneTtlMs).toISOString();
    return `DELETE ${table} WHERE removedAt != NONE AND removedAt != NULL AND removedAt < "${cutoff}";`;
  }

  return { isValidRecord, buildUpserts, buildSelect, buildCleanup };
}
