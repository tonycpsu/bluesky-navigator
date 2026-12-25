// Local (GM storage) and remote (SurrealDB `watch` table) storage for watch records.

import { RecordStore } from './RecordStore.js';
import { mergeWatch, mergeWatchMaps, changedIds, pruneWatches } from './watchRecords.js';
import {
  buildWatchUpsertStatements,
  buildWatchSelectQuery,
  parseWatchRows,
  buildWatchCleanupQuery,
} from './watchRemote.js';

export { REMOTE_PUSH_DELAY_MS, UPSERT_CHUNK_SIZE } from './RecordStore.js';

/** GM storage key for the watch map. */
export const WATCHES_GM_KEY = 'bluesky_navigator_watches';

const watchAdapter = {
  gmKey: WATCHES_GM_KEY,
  mapKey: 'watches',
  logNames: { store: 'WatchStore', one: 'watch', many: 'watches' },
  idOf: (record) => record.postId,
  merge: mergeWatch,
  mergeMaps: mergeWatchMaps,
  changedIds,
  prune: pruneWatches,
  buildUpserts: buildWatchUpsertStatements,
  buildSelect: buildWatchSelectQuery,
  parseRows: parseWatchRows,
  buildCleanup: buildWatchCleanupQuery,
};

/** Stores watched threads: a RecordStore of WatchRecords by post id. */
export class WatchStore extends RecordStore {
  /**
   * @param {object} options `getValue`, `setValue`, `remote` and `timers`, as for RecordStore
   */
  constructor({ getValue, setValue, remote, timers }) {
    super({ getValue, setValue, remote, timers, adapter: watchAdapter });
  }
}
