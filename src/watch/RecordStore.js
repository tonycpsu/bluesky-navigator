// Local (GM storage) and remote (one SurrealDB table) storage for a map of records by id.
// Several tabs and devices write the same records, so every write re-reads and merges
// instead of overwriting. An adapter supplies what is specific to a kind of record.

/** Debounce before pushing saved records to the remote server. */
export const REMOTE_PUSH_DELAY_MS = 5000;
/** Most records upserted in one remote request. */
export const UPSERT_CHUNK_SIZE = 10;
/** Most bytes of upserts in one remote request; a larger single record still goes, alone. */
export const UPSERT_CHUNK_BYTES = 500_000;

const STORAGE_VERSION = 1;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Split upserts, in order, into chunks of at most UPSERT_CHUNK_SIZE records and
 * UPSERT_CHUNK_BYTES bytes as sent (UTF-8, joined by spaces).
 * @param {string[]} statements
 * @param {string[]} ids the statements' record ids
 * @returns {Array<{ids: string[], statements: string[]}>}
 */
function chunkUpserts(statements, ids) {
  const encoder = new TextEncoder();
  const chunks = [];
  let chunk = null;
  statements.forEach((statement, i) => {
    const bytes = encoder.encode(statement).length;
    const fits =
      chunk &&
      chunk.ids.length < UPSERT_CHUNK_SIZE &&
      chunk.bytes + 1 + bytes <= UPSERT_CHUNK_BYTES;
    if (!fits) {
      chunk = { ids: [], statements: [], bytes: -1 };
      chunks.push(chunk);
    }
    chunk.ids.push(ids[i]);
    chunk.statements.push(statement);
    chunk.bytes += 1 + bytes;
  });
  return chunks;
}

/** The record with this id; not an inherited property for an id such as `constructor`. */
function recordOf(map, id) {
  return Object.hasOwn(map, id) ? map[id] : undefined;
}

/**
 * What a RecordStore needs to know about its records. A map is `{[id]: record}`.
 * @typedef {object} RecordAdapter
 * @property {string} gmKey GM storage key
 * @property {string} mapKey the stored object's property that holds the map
 * @property {{store: string, one: string, many: string}} logNames the store's and the records'
 *   names in console messages
 * @property {(record: object) => string} idOf
 * @property {(a: object|undefined, b: object|undefined) => object} merge two copies of a record
 * @property {(a: object, b: object) => object} mergeMaps
 * @property {(before: object, after: object) => Set<string>} changedIds
 * @property {(map: object, nowMs: number) => object} prune
 * @property {(records: object[]) => {statements: string[], skipped: string[]}} buildUpserts one
 *   statement per valid record, in order, and the ids of the others
 * @property {(ids?: string[]) => string|null} buildSelect every row, or those of `ids`; null if
 *   none of them is valid
 * @property {(rows: object[]) => object} parseRows remote rows as a map
 * @property {(nowMs: number) => string} buildCleanup deletes old remote tombstones
 * @property {(map: object, nowMs: number) => boolean} [needsCleanup] whether the rows a sync has
 *   read hold any to delete; without it the cleanup runs with every sync
 * @property {string} [setupQuery] run once, before the store's first select
 */

/** Stores a map of records in GM storage and, when sync is on, a remote table. */
export class RecordStore {
  /**
   * @param {object} options
   * @param {(key: string, fallback: any) => any} options.getValue GM_getValue
   * @param {(key: string, value: string) => void} options.setValue GM_setValue
   * @param {{enabled: boolean, queryAll: (q: string) => Promise<object[]>,
   *   exec: (q: string) => Promise<any>}|null} options.remote
   * @param {{setTimeout: Function, clearTimeout: Function, now: () => number}} options.timers
   * @param {RecordAdapter} options.adapter
   */
  constructor({ getValue, setValue, remote, timers, adapter }) {
    this.getValue = getValue;
    this.setValue = setValue;
    this.remote = remote;
    this.timers = timers;
    this.adapter = adapter;
    this.pending = new Set();
    this.pushTimer = null;
    this.remoteFailed = false;
    this.syncing = false;
    // Settles once the adapter's setupQuery has run
    this.setup = null;
  }

  get remoteActive() {
    return Boolean(this.remote?.enabled) && !this.remoteFailed;
  }

  /**
   * Read the map from GM storage. Unreadable or wrong-shaped values load as {}.
   * @returns {object} map of id to record
   */
  load() {
    const { gmKey, mapKey } = this.adapter;
    let parsed;
    try {
      parsed = JSON.parse(this.getValue(gmKey, '{}'));
    } catch {
      return {};
    }
    if (!isPlainObject(parsed) || parsed.version !== STORAGE_VERSION) return {};
    if (!isPlainObject(parsed[mapKey])) return {};
    const map = {};
    for (const [id, record] of Object.entries(parsed[mapKey])) {
      if (isPlainObject(record)) map[id] = record;
    }
    return map;
  }

  /**
   * Re-read GM storage, merge `map` into it, prune and write it back. With nothing stored, an empty
   * map isn't written.
   */
  writeMerged(map) {
    const { gmKey, mapKey, mergeMaps, prune } = this.adapter;
    const stored = this.load();
    const merged = prune(mergeMaps(stored, map), this.timers.now());
    if (Object.keys(merged).length > 0 || this.getValue(gmKey, null) !== null) {
      this.setValue(gmKey, JSON.stringify({ version: STORAGE_VERSION, [mapKey]: merged }));
    }
    return { stored, merged };
  }

  /**
   * Merge a map into what is stored (another tab may have written since we read),
   * write it and queue the changed records for a debounced remote push.
   * @param {object} map
   * @returns {object} the merged map
   */
  save(map) {
    const { stored, merged } = this.writeMerged(map);
    if (this.remoteActive) {
      for (const id of this.adapter.changedIds(stored, merged)) {
        // An id pruned away locally has nothing to push; the remote cleanup handles it
        if (recordOf(merged, id)) this.pending.add(id);
      }
      if (this.pending.size > 0) this.schedulePush();
    }
    return merged;
  }

  schedulePush() {
    if (this.pushTimer != null) this.timers.clearTimeout(this.pushTimer);
    this.pushTimer = this.timers.setTimeout(() => {
      this.pushTimer = null;
      return this.pushPending();
    }, REMOTE_PUSH_DELAY_MS);
  }

  /**
   * Upsert records in chunks (see `chunkUpserts`), one exec each, so one bad record can only
   * fail its own chunk.
   * @returns {Promise<string[]>} the ids of the chunks that failed
   */
  async upsertInChunks(records) {
    const { idOf, logNames } = this.adapter;
    const { statements, skipped } = this.adapter.buildUpserts(records);
    if (skipped.length > 0) {
      console.warn(`[${logNames.store}] Skipped invalid ${logNames.one} records:`, skipped);
    }
    const skippedSet = new Set(skipped);
    const ids = records.map(idOf).filter((id) => !skippedSet.has(id));
    const failed = [];
    for (const chunk of chunkUpserts(statements, ids)) {
      try {
        await this.remote.exec(chunk.statements.join(' '));
      } catch (error) {
        console.error(
          `[${logNames.store}] Failed to push ${logNames.many} to remote:`,
          chunk.ids,
          error
        );
        failed.push(...chunk.ids);
      }
    }
    return failed;
  }

  /** Run a select, after the adapter's setup query if this is the first. */
  async select(query) {
    const { setupQuery, logNames } = this.adapter;
    if (setupQuery) {
      this.setup ??= this.remote.exec(setupQuery).catch((error) => {
        console.error(`[${logNames.store}] Failed to set up the remote table:`, error);
      });
      await this.setup;
    }
    return this.remote.queryAll(query);
  }

  /**
   * Merge the remote table into local storage, push the records the remote copy lacks and
   * delete old remote tombstones (see `needsCleanup`). If the remote table can't be loaded,
   * remote pushes stop for the session; a failed push or cleanup only re-queues the ids. Pushes
   * wait until this settles.
   * @returns {Promise<object|null>} the merged map, or null if remote is off or failed
   */
  async syncRemote() {
    if (!this.remoteActive) return null;
    const { parseRows, buildSelect, buildCleanup, needsCleanup, logNames } = this.adapter;
    this.syncing = true;
    let remoteMap;
    try {
      remoteMap = parseRows(await this.select(buildSelect()));
    } catch (error) {
      console.error(`[${logNames.store}] Failed to load ${logNames.many} from remote:`, error);
      this.remoteFailed = true;
      this.syncing = false;
      this.pending.clear();
      if (this.pushTimer != null) this.timers.clearTimeout(this.pushTimer);
      this.pushTimer = null;
      return null;
    }
    try {
      const { merged } = this.writeMerged(remoteMap);
      const changed = [...this.adapter.changedIds(remoteMap, merged)];
      const toPush = changed.filter((id) => recordOf(merged, id));
      const failed = await this.upsertInChunks(toPush.map((id) => merged[id]));
      for (const id of failed) this.pending.add(id);
      try {
        const nowMs = this.timers.now();
        if (needsCleanup?.(remoteMap, nowMs) ?? true) {
          await this.remote.exec(buildCleanup(nowMs));
        }
      } catch (error) {
        console.error(
          `[${logNames.store}] Failed to clean up remote ${logNames.one} tombstones:`,
          error
        );
      }
      return merged;
    } catch (error) {
      console.error(
        `[${logNames.store}] Failed to merge remote ${logNames.many} into local storage:`,
        error
      );
      return null;
    } finally {
      this.syncing = false;
      // Saves made while loading (and failed pushes) go out now
      if (this.pending.size > 0) this.schedulePush();
    }
  }

  /**
   * Push the queued records: read their remote rows, merge, upsert the merged records and
   * write them back locally. Ids whose push fails stay queued for the next push. Does nothing
   * while syncRemote is in flight.
   * @returns {Promise<void>}
   */
  async pushPending() {
    if (!this.remoteActive || this.syncing || this.pending.size === 0) return;
    const { merge, parseRows, buildSelect, logNames } = this.adapter;
    const ids = [...this.pending];
    this.pending.clear();
    let merged;
    try {
      const query = buildSelect(ids);
      if (!query) return;
      const remoteMap = parseRows(await this.select(query));
      const local = this.load();
      merged = {};
      for (const id of ids) {
        const record = recordOf(local, id);
        if (record) merged[id] = merge(record, recordOf(remoteMap, id));
      }
      const changed = [...this.adapter.changedIds(remoteMap, merged)];
      const toPush = changed.filter((id) => recordOf(merged, id));
      const failed = await this.upsertInChunks(toPush.map((id) => merged[id]));
      for (const id of failed) this.pending.add(id);
    } catch (error) {
      console.error(`[${logNames.store}] Failed to read ${logNames.many} from remote:`, error);
      for (const id of ids) this.pending.add(id);
      return;
    }
    this.writeMerged(merged);
  }

  /**
   * Read the remote rows of some records now and merge them into local storage. Pushes nothing,
   * and a failure doesn't stop later remote requests. Does nothing while syncRemote is in flight.
   * @param {string[]} ids
   * @returns {Promise<object|null>} the merged map, or null if nothing could be read
   */
  async pull(ids) {
    if (!this.remoteActive || this.syncing) return null;
    const { parseRows, buildSelect, logNames } = this.adapter;
    const query = buildSelect(ids);
    if (!query) return null;
    try {
      return this.writeMerged(parseRows(await this.select(query))).merged;
    } catch (error) {
      console.error(`[${logNames.store}] Failed to pull ${logNames.many} from remote:`, error);
      return null;
    }
  }
}
