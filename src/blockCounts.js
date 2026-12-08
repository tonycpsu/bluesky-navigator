// blockCounts.js - How many accounts block an author, from Constellation (microcosm's public
// backlink index): the number of app.bsky.graph.block records whose subject is the author's DID

export const CONSTELLATION_COUNT_URL = 'https://constellation.microcosm.blue/links/count';
// Constellation asks API users to name their project and a Bluesky contact in the User-Agent
export const CONSTELLATION_USER_AGENT =
  'bluesky-navigator (+https://github.com/tonycpsu/bluesky-navigator; @tonyc.org)';

const HOUR_MS = 60 * 60 * 1000;

/** Tunables; `BlockCounts` takes overrides (the unit tests shorten them). */
export const BLOCK_COUNT_DEFAULTS = {
  // A count is good for a day
  ttlMs: 24 * HOUR_MS,
  // A failed lookup isn't retried for an hour
  failureTtlMs: HOUR_MS,
  // After a 429, a 5xx or a network error, no request at all for this long
  backoffMs: 5 * 60 * 1000,
  // Requests in flight at once; the rest wait in a queue
  maxConcurrent: 4,
  // Counts kept in memory (oldest dropped first)
  maxEntries: 5000,
  timeoutMs: 15000,
};

/** The Constellation URL for the number of blocks of `did`. */
export function blockCountUrl(did) {
  const target = encodeURIComponent(did);
  return `${CONSTELLATION_COUNT_URL}?target=${target}&collection=app.bsky.graph.block&path=.subject`;
}

/** GET `url` through GM_xmlhttpRequest; resolves `{status, responseText}` (status 0 on error). */
function gmRequest(url, timeoutMs) {
  return new Promise((resolve) => {
    const failed = () => resolve({ status: 0, responseText: '' });
    try {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        headers: { Accept: 'application/json', 'User-Agent': CONSTELLATION_USER_AGENT },
        timeout: timeoutMs,
        onload: (response) => resolve(response),
        onerror: failed,
        ontimeout: failed,
        onabort: failed,
      });
    } catch {
      failed();
    }
  });
}

/**
 * The number of accounts that block an author, looked up on Constellation and cached per DID.
 * Lookups never throw: a failure resolves to null and is cached for a shorter time. Requests
 * for the same DID share one lookup, at most `maxConcurrent` run at once, and a 429, a 5xx or a
 * network error pauses all lookups for `backoffMs`. One warning is logged per run of failures.
 */
export class BlockCounts {
  /**
   * @param {object} [options] - Overrides for BLOCK_COUNT_DEFAULTS, plus `request(url)`
   *   (resolves `{status, responseText}`; defaults to GM_xmlhttpRequest) and `now()`.
   */
  constructor(options = {}) {
    const { request, now, ...tunables } = options;
    this.options = { ...BLOCK_COUNT_DEFAULTS, ...tunables };
    this.request = request || ((url) => gmRequest(url, this.options.timeoutMs));
    this.now = now || (() => Date.now());
    this.cache = new Map(); // did -> { count: number|null, expires }
    this.pending = new Map(); // did -> Promise<number|null>
    this.queue = []; // [{ did, resolve }]
    this.active = 0;
    this.backoffUntil = 0;
    this.warned = false;
  }

  /**
   * The cached count for `did`: a number, null for a cached failure, or undefined if not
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

  /** Resolves the count for `did` (null if it can't be had), looking it up if not cached. */
  lookup(did) {
    if (!did) return Promise.resolve(null);
    const cached = this.get(did);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = this.pending.get(did);
    if (pending) return pending;
    // While backing off, don't queue anything; a later render asks again
    if (this.backingOff()) return Promise.resolve(null);
    const promise = new Promise((resolve) => {
      this.queue.push({ did, resolve });
    }).finally(() => this.pending.delete(did));
    this.pending.set(did, promise);
    this.drain();
    return promise;
  }

  backingOff() {
    return this.backoffUntil > this.now();
  }

  drain() {
    while (this.active < this.options.maxConcurrent && this.queue.length) {
      const job = this.queue.shift();
      this.active++;
      this.run(job.did)
        .then(job.resolve, () => job.resolve(null))
        .finally(() => {
          this.active--;
          this.drain();
        });
    }
  }

  async run(did) {
    // Backoff started while this one waited: give up without caching, so it's asked again later
    if (this.backingOff()) return null;
    const response = await this.request(blockCountUrl(did));
    const status = response?.status ?? 0;
    let count = null;
    let problem = null;
    if (status === 200) {
      try {
        const total = JSON.parse(response.responseText)?.total;
        if (Number.isFinite(total) && total >= 0) count = total;
        else problem = 'no total in the answer';
      } catch {
        problem = 'the answer is not JSON';
      }
    } else {
      problem = status ? `HTTP ${status}` : 'network error';
      // Rate limited, down or unreachable: stop asking for a while
      if (status === 0 || status === 429 || status >= 500) {
        this.backoffUntil = this.now() + this.options.backoffMs;
      }
    }
    if (count === null) {
      if (!this.warned) {
        this.warned = true;
        console.warn(`[Constellation] couldn't get block counts (${problem}); will retry later`);
      }
      this.store(did, null, this.options.failureTtlMs);
      return null;
    }
    this.warned = false;
    this.store(did, count, this.options.ttlMs);
    return count;
  }

  store(did, count, ttlMs) {
    this.cache.delete(did);
    this.cache.set(did, { count, expires: this.now() + ttlMs });
    while (this.cache.size > this.options.maxEntries) {
      this.cache.delete(this.cache.keys().next().value);
    }
  }
}

/** The one cache every handler shares. */
export const blockCounts = new BlockCounts();
