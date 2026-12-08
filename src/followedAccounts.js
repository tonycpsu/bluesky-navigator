// followedAccounts.js - The DIDs of the accounts the logged-in user follows, from the user's own
// Bluesky session (app.bsky.graph.getFollows through the script's API login), so the most-blocked
// marks can leave followed accounts alone without asking any third party. The list is kept in
// local GM storage (never the remote-synced state), so a page load doesn't fetch it again.

const MINUTE_MS = 60 * 1000;

/** GM storage key for the follow list: `{v, did, dids, fetchedAt}` as JSON. */
export const FOLLOWS_GM_KEY = 'bluesky_navigator_follows';
const STORAGE_VERSION = 1;

/** Tunables; `FollowedAccounts` takes overrides (the unit tests shorten them). */
export const FOLLOWED_DEFAULTS = {
  // The list is fetched again after this long
  ttlMs: 60 * MINUTE_MS,
  // After a failed fetch (no login, rate limited), no new attempt for this long
  retryMs: 5 * MINUTE_MS,
  // A stored copy bigger than this (characters of JSON, or DIDs) is ignored and fetched again
  maxStoredChars: 20 * 1024 * 1024,
  maxDids: 200000,
};

/** GM storage, or nothing where GM_getValue / GM_setValue don't exist (unit tests). */
function gmStorage() {
  if (typeof GM_getValue !== 'function' || typeof GM_setValue !== 'function') return null;
  return { get: (key) => GM_getValue(key, null), set: (key, value) => GM_setValue(key, value) };
}

/**
 * Whether the user follows an account. `load(api)` gets the list: from storage when it was
 * saved for the logged-in account, fetching it when there is none (and in the background when
 * the stored one is older than `ttlMs`). `isFollowed(did)` answers from what is known, false when
 * nothing is (no API login, not loaded yet, or the fetch failed).
 */
export class FollowedAccounts {
  /**
   * @param {object} [options] - Overrides for FOLLOWED_DEFAULTS, plus `now()` and `storage`
   *   (`{get(key), set(key, value)}` of strings; defaults to GM storage; null for none).
   */
  constructor(options = {}) {
    const { now, storage, ...tunables } = options;
    this.options = { ...FOLLOWED_DEFAULTS, ...tunables };
    this.now = now || (() => Date.now());
    this.storage = storage === undefined ? gmStorage() : storage;
    this.userDid = null; // the account the list belongs to
    this.dids = new Set();
    this.loadedAt = null; // when the list was fetched (possibly on an earlier page load)
    this.failedAt = null;
    this.pending = null; // getting the user's DID (and the first list)
    this.refreshing = null; // fetching the list
  }

  /** Whether the user follows `did`, as far as is known (false when unknown). */
  isFollowed(did) {
    return Boolean(did) && this.dids.has(did);
  }

  /** Whether a list (fetched or stored) is known. */
  hasList() {
    return this.loadedAt !== null;
  }

  /** Whether the list is known and still fresh. */
  isFresh() {
    return this.loadedAt !== null && this.now() - this.loadedAt < this.options.ttlMs;
  }

  /**
   * Gets the follow list through `api` (a BlueskyAPI) unless it is fresh: a stored copy for the
   * logged-in account is used at once (and refreshed in the background when stale); with none,
   * it is fetched. Concurrent calls share the work, and after a failure nothing is tried for
   * `retryMs`. Never throws; resolves true when a list is known (possibly an older copy kept
   * after a failed refresh).
   */
  load(api) {
    if (this.isFresh()) return Promise.resolve(true);
    if (this.pending) return this.pending;
    if (this.refreshing) return this.hasList() ? Promise.resolve(true) : this.refreshing;
    if (!api || (this.failedAt !== null && this.now() - this.failedAt < this.options.retryMs)) {
      return Promise.resolve(this.hasList());
    }
    this.pending = this.start(api).finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  async start(api) {
    let userDid;
    try {
      userDid = await api.getSessionDid();
    } catch (error) {
      return this.failed(error);
    }
    if (userDid !== this.userDid) {
      // Another account (or the first load): forget the old list, then try the stored one
      this.userDid = userDid;
      this.dids = new Set();
      this.loadedAt = null;
      this.restore(userDid);
    }
    if (this.isFresh()) return true;
    const refresh = this.refresh(api, userDid);
    // A stale copy is used now; the fresh one replaces it when it comes
    return this.hasList() ? true : refresh;
  }

  refresh(api, userDid) {
    this.refreshing = api
      .getMyFollowDids()
      .then((dids) => {
        // The account changed while this was fetched: drop it
        if (userDid !== this.userDid) return this.hasList();
        this.dids = new Set(dids);
        this.loadedAt = this.now();
        this.failedAt = null;
        this.save();
        return true;
      })
      .catch((error) => this.failed(error))
      .finally(() => {
        this.refreshing = null;
      });
    return this.refreshing;
  }

  failed(error) {
    this.failedAt = this.now();
    console.warn("[Most blocked] couldn't get the accounts you follow:", error?.message || error);
    return this.hasList();
  }

  /** Use the stored list if it is for `userDid` and well formed; anything else is ignored. */
  restore(userDid) {
    if (!this.storage) return;
    let stored;
    try {
      const raw = this.storage.get(FOLLOWS_GM_KEY);
      if (typeof raw !== 'string' || raw.length > this.options.maxStoredChars) return;
      stored = JSON.parse(raw);
    } catch {
      return;
    }
    const { v, did, dids, fetchedAt } = stored ?? {};
    if (v !== STORAGE_VERSION || did !== userDid) return;
    if (!Array.isArray(dids) || dids.length > this.options.maxDids) return;
    if (!dids.every((d) => typeof d === 'string' && d.startsWith('did:'))) return;
    // A time in the future can't be trusted to expire
    if (!Number.isFinite(fetchedAt) || fetchedAt > this.now()) return;
    this.dids = new Set(dids);
    this.loadedAt = fetchedAt;
  }

  save() {
    if (!this.storage || !this.userDid || !this.hasList()) return;
    try {
      this.storage.set(
        FOLLOWS_GM_KEY,
        JSON.stringify({
          v: STORAGE_VERSION,
          did: this.userDid,
          dids: [...this.dids],
          fetchedAt: this.loadedAt,
        })
      );
    } catch (error) {
      console.warn(
        "[Most blocked] couldn't save the accounts you follow:",
        error?.message || error
      );
    }
  }

  /** Record a follow or unfollow the script made, without waiting for the next fetch. */
  setFollowed(did, followed) {
    if (!did) return;
    if (followed) this.dids.add(did);
    else this.dids.delete(did);
    this.save();
  }
}

/** The one list every handler shares. */
export const followedAccounts = new FollowedAccounts();
