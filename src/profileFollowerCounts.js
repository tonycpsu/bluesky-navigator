// profileFollowerCounts.js - Authors' follower counts as Bluesky itself reports them
// (app.bsky.actor.getProfiles through the user's own API login), for the hover text of Block
// share marks. Constellation's index lacks older history, so its follower count (which the share
// threshold uses) runs low for older accounts; the hover text also shows the share using
// Bluesky's full count. Asked only for authors that get a share mark, and only of Bluesky.

const HOUR_MS = 60 * 60 * 1000;

/** Tunables; `ProfileFollowerCounts` takes overrides (the unit tests shorten them). */
export const PROFILE_FOLLOWER_DEFAULTS = {
  // A count is good for a day
  ttlMs: 24 * HOUR_MS,
  // A failed lookup (or an account the API didn't return) isn't retried for an hour
  failureTtlMs: HOUR_MS,
  // DIDs asked for within this long of the first go out in one request
  windowMs: 200,
  // getProfiles takes at most 25 actors
  maxBatch: 25,
  // Counts kept in memory (oldest dropped first)
  maxEntries: 5000,
};

/**
 * Bluesky follower counts per DID, fetched in batches and cached. `lookup(did, api)` never
 * throws: a failure resolves to null and is cached for `failureTtlMs`. Requests for the same DID
 * share one lookup; DIDs asked for within `windowMs` go out together, `maxBatch` per request.
 * One warning is logged per run of failures.
 */
export class ProfileFollowerCounts {
  /**
   * @param {object} [options] - Overrides for PROFILE_FOLLOWER_DEFAULTS, plus
   *   `fetch(dids, api)` (resolves a Map or object of DID -> followersCount; defaults to
   *   `api.getFollowersCounts`), `now()`, and `setTimer(fn, ms)` / `clearTimer(id)` (default
   *   setTimeout / clearTimeout).
   */
  constructor(options = {}) {
    const { fetch, now, setTimer, clearTimer, ...tunables } = options;
    this.options = { ...PROFILE_FOLLOWER_DEFAULTS, ...tunables };
    this.fetch = fetch || ((dids, api) => api.getFollowersCounts(dids));
    this.now = now || (() => Date.now());
    this.setTimer = setTimer || ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = clearTimer || ((id) => clearTimeout(id));
    this.cache = new Map(); // did -> { count: number|null, expires }
    this.pending = new Map(); // did -> { promise, resolve }
    this.queue = []; // DIDs waiting for the next batch
    this.timer = null;
    this.api = null;
    this.warned = false;
  }

  /**
   * The cached follower count for `did`: a number, null for a cached failure, or undefined if not
   * looked up (or expired). Never starts a lookup.
   */
  get(did) {
    const entry = this.cache.get(did);
    if (!entry) return undefined;
    if (entry.expires <= this.now()) {
      this.cache.delete(did);
      return undefined;
    }
    return entry.count;
  }

  /** Resolves the follower count for `did` (null if it can't be had), fetching it through `api`. */
  lookup(did, api) {
    if (!did || !api) return Promise.resolve(null);
    const cached = this.get(did);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = this.pending.get(did);
    if (pending) return pending.promise;
    this.api = api;
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    this.pending.set(did, { promise, resolve });
    this.queue.push(did);
    if (this.queue.length >= this.options.maxBatch) this.flush();
    else if (this.timer === null)
      this.timer = this.setTimer(() => this.flush(), this.options.windowMs);
    return promise;
  }

  /** Send everything queued, `maxBatch` DIDs per request. */
  flush() {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    while (this.queue.length) {
      this.run(this.queue.splice(0, this.options.maxBatch));
    }
  }

  async run(dids) {
    let counts = null;
    let problem = null;
    try {
      const answer = await this.fetch(dids, this.api);
      counts = answer instanceof Map ? answer : new Map(Object.entries(answer ?? {}));
    } catch (error) {
      problem = error?.message || String(error);
    }
    if (counts) this.warned = false;
    else if (!this.warned) {
      this.warned = true;
      console.warn(
        `[Block share] couldn't get Bluesky follower counts (${problem}); will retry later`
      );
    }
    for (const did of dids) {
      const count = counts?.get(did);
      const known = Number.isFinite(count) && count >= 0;
      this.store(did, known ? count : null, known ? this.options.ttlMs : this.options.failureTtlMs);
      const pending = this.pending.get(did);
      this.pending.delete(did);
      pending?.resolve(known ? count : null);
    }
  }

  store(did, count, ttlMs) {
    // Re-inserted, so the DID counts as the newest
    this.cache.delete(did);
    this.cache.set(did, { count, expires: this.now() + ttlMs });
    while (this.cache.size > this.options.maxEntries) {
      this.cache.delete(this.cache.keys().next().value);
    }
  }
}

/** The one cache every handler shares. */
export const profileFollowerCounts = new ProfileFollowerCounts();
