// Keeps the collected topics in IndexedDB, one record per topic, and tells other tabs what
// changed. The database is in bsky.app's own storage, so it is found only by its own name.
import { REAL_TIMERS } from '../watch/pollerTools.js';
import { mergeCollected, readCollected } from './topicCollection.js';

/** The name of the database, and of the channel that tells tabs about changes. */
export const COLLECTION_DB_NAME = 'bsky-nav-topics';
const DB_VERSION = 1;
const STORE_NAME = 'topics';
/**
 * How long an open or a transaction may take. An older version of the database can block an open
 * for good, and a tab the browser has frozen can block a transaction.
 */
const TIME_LIMIT_MS = 5000;
/** How long the database is left alone after it took too long: it may only have been slow. */
const RETRY_AFTER_MS = 60 * 1000;

const timeLimitError = () => Object.assign(new Error('Took too long'), { isTimeLimit: true });

/** Start saving topics merged with their stored copies, which are added to `merged`. */
function putMerged(store, topics, merged) {
  for (const topic of topics) {
    store.get(topic.topicId).onsuccess = ({ target }) => {
      const next = mergeCollected(readCollected(target.result, topic.topicId), topic);
      merged.push(next);
      store.put(next);
    };
  }
}

/** The page's IndexedDB, or null where it is missing or may not be used. */
function pageIndexedDB() {
  try {
    return globalThis.indexedDB ?? null;
  } catch {
    return null;
  }
}

/** A channel to the other tabs, or null where there are none. */
function openChannel() {
  try {
    return new globalThis.BroadcastChannel(COLLECTION_DB_NAME);
  } catch {
    return null;
  }
}

/**
 * The stored collection. Nothing is opened before the first call that needs the database. Calls
 * run one at a time, in the order they were made, and none rejects: when the database can't be
 * used, the store warns once in the console and works from memory, starting with the topics it
 * has loaded or put. So call `load` before the first `put`: topics saved earlier would otherwise
 * be missing after a failure. After a failure this lasts as long as the page is open. If the
 * database only took too long, the first call at least a minute later tries it again, and saves
 * the puts it missed. Removals and clears it missed are dropped, since another tab may have saved
 * those topics anew: they hold in this tab's memory until then, and a topic that is still too old
 * is removed after the next prune.
 */
export class CollectionStore {
  /**
   * @param {object} [options]
   * @param {IDBFactory|null} [options.indexedDB]
   * @param {BroadcastChannel|null} [options.channel] this store's own; `close` closes it
   * @param {{setTimeout: Function, clearTimeout: Function, now: () => number}} [options.timers]
   */
  constructor({ indexedDB = pageIndexedDB(), channel = openChannel(), timers = REAL_TIMERS } = {}) {
    this._indexedDB = indexedDB;
    this._channel = channel;
    this._timers = timers;
    this._listeners = new Set();
    /** What this store has loaded or put, by id, to go on with if the database fails. */
    this._memory = new Map();
    /** Promise of the open connection, or null. */
    this._connection = null;
    /** Settles when the last call made is done. */
    this._lastCall = Promise.resolve();
    /** Ids of the topics in memory whose last put the database missed. */
    this._unsavedIds = new Set();
    /** Whether the database has failed for good. */
    this._inMemoryOnly = false;
    /** When the database last took too long, if it hasn't been tried again. */
    this._pausedAt = null;
    this._hasWarned = false;
    /** Fails the open or transaction being waited for, if there is one. */
    this._stopWaiting = () => {};
    this._closed = false;
    if (channel) channel.onmessage = ({ data }) => this._onMessage(data);
  }

  /**
   * Every collected topic, without stored records that can't be used. Treat them as read-only.
   * @returns {Promise<object[]>} CollectedTopic[]
   */
  async load() {
    await this._run(
      'readonly',
      (store, done) => {
        store.getAll().onsuccess = ({ target }) => {
          done(target.result.map((record) => readCollected(record)).filter(Boolean));
        };
      },
      (topics) => {
        this._memory = new Map(topics.map((topic) => [topic.topicId, topic]));
      },
      () => {}
    );
    return [...this._memory.values()];
  }

  /**
   * Save these topics, merged with what other tabs have saved of them. Stored records that can't
   * be used are replaced; malformed topics given here are left out.
   * @param {object[]} given CollectedTopic[]
   * @returns {Promise<void>}
   */
  async put(given) {
    const topics = given.map((topic) => readCollected(topic)).filter(Boolean);
    if (!topics.length) return;
    await this._run(
      'readwrite',
      (store, done) => {
        const merged = [];
        done(merged);
        putMerged(store, topics, merged);
      },
      (merged) => {
        this._remember(merged);
        this._tell(topics.map((topic) => topic.topicId));
      },
      () => {
        this._remember(topics.map((t) => mergeCollected(this._memory.get(t.topicId), t)));
        for (const { topicId } of topics) this._unsavedIds.add(topicId);
      }
    );
  }

  /**
   * Delete topics.
   * @param {string[]} ids
   * @param {object} [options]
   * @param {() => {has: (topicId: string) => boolean}} [options.except] the topics to keep all the
   *   same, as a Set or anything else that can tell. Asked at the moment of the deletion, as
   *   another tab may want them by then.
   * @returns {Promise<void>}
   */
  async remove(ids, { except } = {}) {
    if (!ids.length) return;
    const given = new Set(ids);
    await this._delete((id) => given.has(id), except);
  }

  /**
   * Delete every topic.
   * @param {object} [options]
   * @param {() => {has: (topicId: string) => boolean}} [options.except] as for `remove`
   * @returns {Promise<void>}
   */
  async clear({ except } = {}) {
    await this._delete(() => true, except);
  }

  /**
   * Hear about changes made by other tabs.
   * @param {(topicIds: string[]) => void} cb called with the topics saved or deleted
   * @returns {() => void} stops it
   */
  onChange(cb) {
    this._listeners.add(cb);
    return () => this._listeners.delete(cb);
  }

  /**
   * Let the database and the channel go, for good. Calls that are waiting finish from memory at
   * once, as do later ones; a transaction already running may still finish in the database.
   */
  close() {
    if (this._closed) return;
    this._closed = true;
    this._listeners.clear();
    this._channel?.close();
    this._stopWaiting(new Error('Closed'));
    this._disconnect();
  }

  /** Delete the topics that `isGiven` says and `except` doesn't keep. */
  async _delete(isGiven, except = () => new Set()) {
    const forget = (kept) => {
      for (const id of [...this._memory.keys()]) {
        if (!isGiven(id) || kept.has(id)) continue;
        this._memory.delete(id);
        this._unsavedIds.delete(id);
      }
    };
    await this._run(
      'readwrite',
      (store, done) => {
        store.getAllKeys().onsuccess = ({ target }) => {
          const kept = except();
          const ids = target.result.filter((id) => isGiven(id) && !kept.has(id));
          ids.forEach((id) => store.delete(id));
          done({ ids, kept });
        };
      },
      ({ ids, kept }) => {
        forget(kept);
        if (ids.length) this._tell(ids);
      },
      () => forget(except())
    );
  }

  _remember(topics) {
    for (const topic of topics) this._memory.set(topic.topicId, topic);
  }

  /** Run a call when those made before it are done, so a slow one can't undo a later one. */
  _run(...call) {
    const next = () => this._runNow(...call);
    this._lastCall = this._lastCall.then(next, next);
    return this._lastCall;
  }

  /**
   * Run one transaction, then `onSaved` with what `work` passed to `done`. If the database can't
   * be used, run `inMemory` instead.
   */
  async _runNow(mode, work, onSaved, inMemory) {
    if (!this._mayUseDatabase()) {
      inMemory();
      return;
    }
    let result;
    try {
      await this._saveUnsaved();
      result = await this._transact(mode, work);
    } catch (error) {
      this._fallBack(error);
      inMemory();
      return;
    }
    onSaved(result);
  }

  _mayUseDatabase() {
    if (this._inMemoryOnly || this._closed) return false;
    if (this._pausedAt === null) return true;
    const elapsed = this._timers.now() - this._pausedAt;
    // Negative if the clock was set back: the pause is taken as over, not made longer
    if (elapsed >= 0 && elapsed < RETRY_AFTER_MS) return false;
    this._pausedAt = null;
    return true;
  }

  /** Save the topics put while the database was left alone. */
  async _saveUnsaved() {
    if (!this._unsavedIds.size) return;
    const ids = [...this._unsavedIds];
    const topics = ids.map((id) => this._memory.get(id));
    const merged = [];
    await this._transact('readwrite', (store) => putMerged(store, topics, merged));
    this._unsavedIds.clear();
    this._remember(merged);
    this._tell(ids);
  }

  /** Run one transaction. Resolves with what `work` passed to `done`. */
  async _transact(mode, work) {
    const checkOpen = () => {
      if (this._closed) throw new Error('Closed');
    };
    checkOpen();
    this._connection ??= this._open();
    const db = await this._connection;
    checkOpen();
    let transaction;
    let result;
    await this._limited(
      (resolve, reject) => {
        transaction = db.transaction(STORE_NAME, mode);
        transaction.oncomplete = () => resolve();
        // A request that fails aborts its transaction, and so does a full disk
        transaction.onabort = () => reject(transaction.error ?? new Error('Aborted'));
        work(transaction.objectStore(STORE_NAME), (value) => (result = value));
      },
      () => {
        try {
          transaction.abort();
        } catch {
          // It has just finished. Saving the same again later does no harm.
        }
      }
    );
    return result;
  }

  /**
   * Like `new Promise(start)`, but fails after the time limit, and when the store closes. The
   * functions given to `start` return whether the promise was still waiting.
   */
  _limited(start, onTimeLimit = () => {}) {
    return new Promise((resolve, reject) => {
      let isWaiting = true;
      let timer = null;
      const settleWith = (settle) => (value) => {
        if (!isWaiting) return false;
        isWaiting = false;
        this._timers.clearTimeout(timer);
        settle(value);
        return true;
      };
      const fail = settleWith(reject);
      this._stopWaiting = fail;
      timer = this._timers.setTimeout(() => {
        if (fail(timeLimitError())) onTimeLimit();
      }, TIME_LIMIT_MS);
      try {
        start(settleWith(resolve), fail);
      } catch (error) {
        fail(error);
      }
    });
  }

  /** Go on from memory: for a while after a time limit, else for as long as the page is open. */
  _fallBack(error) {
    if (this._closed) return;
    if (error?.isTimeLimit) this._pausedAt = this._timers.now();
    else this._inMemoryOnly = true;
    this._disconnect();
    if (this._hasWarned) return;
    this._hasWarned = true;
    console.warn("Topic posts can't be saved now, so they are kept in memory:", error);
  }

  _disconnect() {
    this._connection?.then(
      (db) => db.close(),
      () => {}
    );
    this._connection = null;
  }

  /** Open the database, creating it if needed. */
  _open() {
    return this._limited((resolve, reject) => {
      if (!this._indexedDB) throw new Error('No IndexedDB');
      const request = this._indexedDB.open(COLLECTION_DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'topicId' });
        }
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        // Otherwise a later version of the script couldn't upgrade the database
        db.onversionchange = () => {
          db.close();
          this._connection = null;
        };
        db.onclose = () => {
          this._connection = null;
        };
        if (!resolve(db)) db.close();
      };
    });
  }

  _tell(changedIds) {
    if (!this._closed) this._channel?.postMessage({ changedIds });
  }

  _onMessage(data) {
    const ids = data?.changedIds;
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) return;
    for (const cb of this._listeners) {
      try {
        cb(ids);
      } catch (error) {
        console.warn('Topic change listener failed:', error);
      }
    }
  }
}
