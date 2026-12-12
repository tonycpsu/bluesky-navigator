// blockCounts.js - How many accounts block an author, from Constellation (microcosm's public
// backlink index): the number of app.bsky.graph.block records whose subject is the author's DID.
// For the block share (blocks / (blocks + followers)) it also counts app.bsky.graph.follow
// records naming the author, from the same index, so both counts cover the same history.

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

/** The record collection Constellation counts for each kind of count. */
const COLLECTIONS = {
  blocks: 'app.bsky.graph.block',
  followers: 'app.bsky.graph.follow',
};

/** The Constellation URL for the number of `kind` records ('blocks' or 'followers') naming `did`. */
export function constellationCountUrl(did, kind) {
  const target = encodeURIComponent(did);
  return `${CONSTELLATION_COUNT_URL}?target=${target}&collection=${COLLECTIONS[kind]}&path=.subject`;
}

/** The Constellation URL for the number of blocks of `did`. */
export function blockCountUrl(did) {
  return constellationCountUrl(did, 'blocks');
}

/** The Constellation URL for the number of followers of `did`. */
export function followerCountUrl(did) {
  return constellationCountUrl(did, 'followers');
}

/** blocks / (blocks + followers), between 0 and 1; null when both are 0 or either is missing. */
export function blockShare(blocks, followers) {
  if (!Number.isFinite(blocks) || !Number.isFinite(followers)) return null;
  const total = blocks + followers;
  return total > 0 ? blocks / total : null;
}

/**
 * The hover text of a block-count mark: "Blocked by 6,108 accounts", plus in share mode
 * " · 24% block share", plus, when Bluesky's own follower count (`profileFollowers`) is known,
 * " (12% using all 44,740 followers)".
 */
export function blockCountTitle(blocks, share, profileFollowers) {
  let title = `Blocked by ${blocks.toLocaleString('en-US')} accounts`;
  if (share === null || share === undefined) return title;
  title += ` · ${Math.round(share * 100)}% block share`;
  const fullShare = blockShare(blocks, profileFollowers);
  if (fullShare !== null) {
    title += ` (${Math.round(fullShare * 100)}% using all ${profileFollowers.toLocaleString('en-US')} followers)`;
  }
  return title;
}

/** The two ways an author gets marked: by block count, or by block share. */
export const BLOCK_COUNT_MODES = { count: 'Block count', share: 'Block share' };

/**
 * Whether an author is marked, from their (cached) counts. `settings`: `mode` (a
 * BLOCK_COUNT_MODES value), `threshold` (blocks, count mode), `shareThreshold` (percent, share
 * mode) and `minBlocks` (share mode ignores authors with fewer blocks).
 * Returns `{blocks, followers, share}` (followers and share null in count mode) when marked, or
 * null when not, or when a needed count isn't known.
 */
export function blockCountMatch(blocks, followers, settings) {
  if (typeof blocks !== 'number') return null;
  if (settings.mode !== BLOCK_COUNT_MODES.share) {
    return blocks >= settings.threshold ? { blocks, followers: null, share: null } : null;
  }
  if (blocks < settings.minBlocks || typeof followers !== 'number') return null;
  const share = blockShare(blocks, followers);
  if (share === null || share * 100 < settings.shareThreshold) return null;
  return { blocks, followers, share };
}

/**
 * Whether `blocks` and `followers` (cached values: number, null for a failure, undefined for
 * unknown) still lack something the mode needs: the block count always, and in share mode the
 * follower count too, unless the author has fewer blocks than the floor (or the block lookup
 * failed), which settles it without one.
 */
export function blockCountsNeeded(blocks, followers, settings) {
  if (blocks === undefined) return true;
  if (settings.mode !== BLOCK_COUNT_MODES.share) return false;
  if (blocks === null || blocks < settings.minBlocks) return false;
  return followers === undefined;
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
 * The number of accounts that block (and, when asked, follow) an author, looked up on
 * Constellation and cached per DID. Lookups never throw: a failure resolves to null and is cached
 * for a shorter time. Requests for the same count of the same DID share one lookup, at most
 * `maxConcurrent` run at once (block and follower requests share the queue), and a 429, a 5xx or
 * a network error pauses all lookups for `backoffMs`. One warning is logged per run of failures.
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
    // did -> { blocks?: { count: number|null, expires }, followers?: { count, expires } }
    this.cache = new Map();
    this.pending = new Map(); // `${kind} ${did}` -> Promise<number|null>
    this.queue = []; // [{ did, kind, resolve }]
    this.active = 0;
    this.backoffUntil = 0;
    this.warned = false;
  }

  /**
   * The cached block count for `did`: a number, null for a cached failure, or undefined if not
   * looked up (or expired). Never starts a lookup.
   */
  get(did) {
    return this.cached(did, 'blocks');
  }

  /** The cached follower count for `did`, as `get` gives the block count. */
  getFollowers(did) {
    return this.cached(did, 'followers');
  }

  cached(did, kind) {
    const entry = this.cache.get(did)?.[kind];
    if (!entry) return undefined;
    if (entry.expires <= this.now()) {
      this.forget(did, kind);
      return undefined;
    }
    return entry.count;
  }

  forget(did, kind) {
    const counts = this.cache.get(did);
    if (!counts) return;
    delete counts[kind];
    if (!counts.blocks && !counts.followers) this.cache.delete(did);
  }

  /** Resolves the block count for `did` (null if it can't be had), looking it up if not cached. */
  lookup(did) {
    return this.lookupKind(did, 'blocks');
  }

  /** Resolves the follower count for `did`, as `lookup` does the block count. */
  lookupFollowers(did) {
    return this.lookupKind(did, 'followers');
  }

  /**
   * Looks up what `settings` (see blockCountMatch) needs for `did`: the block count, then in
   * share mode the follower count, but only for an author with at least `minBlocks` blocks.
   * Resolves `{blocks, followers}` (each a number, null or undefined, as `get` gives them).
   */
  async lookupFor(did, settings) {
    const blocks = await this.lookup(did);
    let followers = this.getFollowers(did);
    if (blockCountsNeeded(blocks, followers, settings)) {
      followers = await this.lookupFollowers(did);
    }
    return { blocks, followers };
  }

  lookupKind(did, kind) {
    if (!did) return Promise.resolve(null);
    const cached = this.cached(did, kind);
    if (cached !== undefined) return Promise.resolve(cached);
    const key = `${kind} ${did}`;
    const pending = this.pending.get(key);
    if (pending) return pending;
    // While backing off, don't queue anything; a later render asks again
    if (this.backingOff()) return Promise.resolve(null);
    const promise = new Promise((resolve) => {
      this.queue.push({ did, kind, resolve });
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, promise);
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
      this.run(job.did, job.kind)
        .then(job.resolve, () => job.resolve(null))
        .finally(() => {
          this.active--;
          this.drain();
        });
    }
  }

  async run(did, kind) {
    // Backoff started while this one waited: give up without caching, so it's asked again later
    if (this.backingOff()) return null;
    const response = await this.request(constellationCountUrl(did, kind));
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
        console.warn(`[Constellation] couldn't get ${kind} counts (${problem}); will retry later`);
      }
      this.store(did, kind, null, this.options.failureTtlMs);
      return null;
    }
    this.warned = false;
    this.store(did, kind, count, this.options.ttlMs);
    return count;
  }

  store(did, kind, count, ttlMs) {
    // Re-inserted, so the DID counts as the newest
    const counts = this.cache.get(did) || {};
    this.cache.delete(did);
    counts[kind] = { count, expires: this.now() + ttlMs };
    this.cache.set(did, counts);
    while (this.cache.size > this.options.maxEntries) {
      this.cache.delete(this.cache.keys().next().value);
    }
  }
}

/** The one cache every handler shares. */
export const blockCounts = new BlockCounts();
