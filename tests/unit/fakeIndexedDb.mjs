/* global setImmediate, structuredClone, queueMicrotask */
// An in-memory stand-in for the parts of IndexedDB and BroadcastChannel that the topic collection
// uses. Transactions on a database run one at a time and roll back when they abort. As in a
// browser, a transaction takes requests only in the task that created it and in the callbacks of
// its requests (with their microtasks), and a callback that throws aborts it.
import process from 'node:process';

const later = (fn) => setImmediate(fn);
/** Run `fn` when the current task and all its microtasks are over: Node drains them before ticks. */
const afterMicrotasks = (fn) => queueMicrotask(() => process.nextTick(fn));
const errorOf = (name) => Object.assign(new Error(name), { name });

class FakeRequest {
  _settle(name, { result, error = null, ...event } = {}) {
    this.result = result;
    this.error = error;
    this[`on${name}`]?.({ target: this, ...event });
  }
}

class FakeTransaction {
  constructor(connection, mode) {
    this.connection = connection;
    this.mode = mode;
    this.error = null;
    this.requests = [];
    this.isDone = false;
    this._allowRequests();
  }

  objectStore(name) {
    const records = this.connection.database.stores.get(name);
    const write = (run) => {
      if (this.mode !== 'readwrite') throw errorOf('ReadOnlyError');
      return this._request(() => {
        this.connection.factory.writes.push(this);
        if (this.connection.factory.failWrites) throw errorOf('QuotaExceededError');
        return run();
      });
    };
    return {
      get: (key) => this._request(() => structuredClone(records.get(key))),
      getAll: () => this._request(() => structuredClone([...records.values()])),
      getAllKeys: () => this._request(() => [...records.keys()]),
      put: (value) => {
        const copy = structuredClone(value);
        return write(() => void records.set(copy.topicId, copy));
      },
      delete: (key) => write(() => void records.delete(key)),
      clear: () => write(() => records.clear()),
    };
  }

  abort() {
    if (this.isDone) throw errorOf('InvalidStateError');
    if (this._finish) {
      this._finish('onabort');
      return;
    }
    const { queue } = this.connection.database;
    queue.splice(queue.indexOf(this), 1);
    this.isDone = true;
    this.isActive = false;
    later(() => this.onabort?.({ target: this }));
  }

  /** Take requests until the current task ends. */
  _allowRequests() {
    this.isActive = true;
    afterMicrotasks(() => (this.isActive = false));
  }

  _request(run) {
    if (!this.isActive) throw errorOf('TransactionInactiveError');
    const request = new FakeRequest();
    this.requests.push({ request, run });
    return request;
  }

  _start(onDone) {
    const { stores } = this.connection.database;
    const before = new Map([...stores].map(([name, records]) => [name, new Map(records)]));
    const finish = (event, error = null) => {
      this.isDone = true;
      this.isActive = false;
      this.error = error;
      if (event === 'onabort') {
        for (const [name, records] of before) {
          stores.get(name).clear();
          for (const [key, value] of records) stores.get(name).set(key, value);
        }
      }
      this[event]?.({ target: this });
      onDone();
    };
    this._finish = finish;
    const step = () => {
      if (this.isDone) return;
      const next = this.requests.shift();
      if (!next) {
        const failed = this.mode === 'readwrite' && this.connection.factory.failCommits;
        if (failed) finish('onabort', errorOf('QuotaExceededError'));
        else finish('oncomplete');
        return;
      }
      let outcome;
      try {
        outcome = { result: next.run() };
      } catch (error) {
        outcome = { error };
      }
      this._allowRequests();
      try {
        next.request._settle(outcome.error ? 'error' : 'success', outcome);
      } catch {
        finish('onabort', errorOf('AbortError'));
        return;
      }
      if (outcome.error) finish('onabort', outcome.error);
      else later(step);
    };
    later(step);
  }
}

class FakeConnection {
  constructor(factory, database) {
    this.factory = factory;
    this.database = database;
    this.closed = false;
    this.objectStoreNames = { contains: (name) => database.stores.has(name) };
  }

  createObjectStore(name) {
    this.database.stores.set(name, new Map());
  }

  transaction(storeName, mode = 'readonly') {
    if (this.closed) throw errorOf('InvalidStateError');
    if (!this.database.stores.has(storeName)) throw errorOf('NotFoundError');
    const transaction = new FakeTransaction(this, mode);
    this.database.queue.push(transaction);
    later(() => this.database.runNext());
    return transaction;
  }

  close() {
    this.closed = true;
    this.database.connections.delete(this);
  }
}

class FakeDatabase {
  constructor() {
    this.version = 0;
    this.stores = new Map();
    this.connections = new Set();
    this.queue = [];
    this.running = false;
  }

  runNext() {
    if (this.running || !this.queue.length) return;
    this.running = true;
    this.queue.shift()._start(() => {
      this.running = false;
      this.runNext();
    });
  }
}

/** `failOpens`, `failWrites` and `failCommits` make those fail; `opens` counts the opens. */
export class FakeIndexedDb {
  constructor() {
    this.databases = new Map();
    this.opens = 0;
    this.writes = [];
    this.failOpens = false;
    this.failWrites = false;
    this.failCommits = false;
  }

  open(name, version) {
    this.opens++;
    const request = new FakeRequest();
    const attempt = (isFirst) => {
      if (this.failOpens) return request._settle('error', { error: errorOf('UnknownError') });
      if (!this.databases.has(name)) this.databases.set(name, new FakeDatabase());
      const database = this.databases.get(name);
      if (version < database.version) {
        return request._settle('error', { error: errorOf('VersionError') });
      }
      if (version > database.version && database.connections.size) {
        if (isFirst) {
          for (const connection of [...database.connections]) connection.onversionchange?.({});
          if (database.connections.size) request.onblocked?.({});
        }
        return later(() => attempt(false));
      }
      const connection = new FakeConnection(this, database);
      database.connections.add(connection);
      if (version > database.version) {
        database.version = version;
        request.result = connection;
        request.onupgradeneeded?.({ target: request });
      }
      return request._settle('success', { result: connection });
    };
    later(() => attempt(true));
    return request;
  }

  /**
   * Let no transaction on a database start, as while a frozen tab holds one.
   * @returns {() => void} lets them start again
   */
  hold(name) {
    const database = this.databases.get(name);
    database.running = true;
    return () => {
      database.running = false;
      database.runNext();
    };
  }

  /** Store a record as it is, in a database that exists. */
  setStored(name, storeName, key, record) {
    this.databases.get(name).stores.get(storeName).set(key, record);
  }

  /** The records stored in a database's object store, by key. */
  stored(name, storeName) {
    return Object.fromEntries(this.databases.get(name)?.stores.get(storeName) ?? []);
  }
}

/** Makes channels that hear each other's messages but not their own, as BroadcastChannels do. */
export function fakeChannels() {
  const channels = new Set();
  return () => {
    const channel = {
      onmessage: null,
      postMessage(data) {
        if (!channels.has(channel)) throw errorOf('InvalidStateError');
        const copy = structuredClone(data);
        for (const other of channels) {
          if (other !== channel) later(() => other.onmessage?.({ data: copy }));
        }
      },
      close: () => channels.delete(channel),
    };
    channels.add(channel);
    return channel;
  };
}
