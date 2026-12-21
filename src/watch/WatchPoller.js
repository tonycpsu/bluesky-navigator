// Polls watched threads for new replies (and, when followed, reposts and quotes), one thread
// at a time, politely.
import { THREAD_DEPTH, classifyThread, collectReplies, isNotFoundError } from './replyTree.js';
import {
  COUNT_FIELDS,
  ENGAGEMENT_KINDS,
  ENGAGEMENT_PAGE_SIZE,
  MAX_ENGAGEMENT_PAGES,
  isKnownListed,
  needsListing,
  stopPaging,
} from './engagement.js';
import { resolveKinds } from './watchKinds.js';

export const DEFAULT_INTERVAL_MS = 180000;
export const CHECK_GAP_MS = 2000;
export const MIN_ROUND_SPACING_MS = 60000;
/** Gap before each extra request of a check (a repost or quote listing page). */
export const LISTING_GAP_MS = 1000;

const postIdOf = (uri) => uri.split('/').pop();

const NO_OPTIONS = () => ({ reposts: false, quotes: false });

/** A usable poll interval: a finite number of at least 60 s, else the default. */
function validIntervalMs(ms) {
  return Number.isFinite(ms) && ms >= MIN_ROUND_SPACING_MS ? ms : DEFAULT_INTERVAL_MS;
}

const REAL_TIMERS = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
  now: () => Date.now(),
};

const REAL_VISIBILITY = {
  isHidden: () => typeof document !== 'undefined' && document.hidden,
  onChange: (cb) => {
    document.addEventListener('visibilitychange', cb);
    return () => document.removeEventListener('visibilitychange', cb);
  },
};

export class WatchPoller {
  constructor({
    api,
    getWatches,
    resolveUri,
    onResult,
    onRoundDone,
    getOptions = NO_OPTIONS,
    getKinds,
    intervalMs = DEFAULT_INTERVAL_MS,
    timers = REAL_TIMERS,
    visibility = REAL_VISIBILITY,
  }) {
    this.api = api;
    this.getWatches = getWatches;
    this.resolveUri = resolveUri;
    this.onResult = onResult;
    this.onRoundDone = onRoundDone;
    this.getOptions = getOptions;
    // What one watch reports; by default its own kinds, else the global settings (getOptions)
    this.getKinds = getKinds ?? ((record) => resolveKinds(record, this.getOptions()));
    this.intervalMs = validIntervalMs(intervalMs);
    this.timers = timers;
    this.visibility = visibility;
    this.started = false;
    this.running = false;
    this.timerId = null;
    this.unsubscribe = null;
    this.stopRequested = false;
    // Pending sleeps (a round's gap, and a checkNow's listing gaps can overlap it)
    this.sleepers = new Set();
    this.lastRoundStartedAt = -Infinity;
  }

  start() {
    if (!this.api || this.started) return;
    this.started = true;
    this.stopRequested = false;
    this.unsubscribe = this.visibility.onChange(() => this._onVisibilityChange());
    this._tick();
  }

  stop() {
    this.started = false;
    this.stopRequested = true;
    this._clearTimer();
    for (const sleeper of [...this.sleepers]) {
      this.timers.clearTimeout(sleeper.id);
      sleeper.resolve();
    }
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
  }

  setIntervalMs(ms) {
    this.intervalMs = validIntervalMs(ms);
    if (this.started && !this.visibility.isHidden()) this._schedule();
  }

  async runRound() {
    if (this.visibility.isHidden()) return { checked: 0, skipped: 'hidden' };
    if (this.running) return { checked: 0, skipped: 'busy' };
    if (this.api.isRateLimited()) return { checked: 0, skipped: 'rateLimited' };
    this.running = true;
    try {
      if (!(await this._ensureLogin())) return { checked: 0, skipped: 'login' };
      this.lastRoundStartedAt = this.timers.now();
      let checked = 0;
      try {
        const watches = this.getWatches().filter((w) => !w.unavailable);
        for (let i = 0; i < watches.length; i++) {
          if (this.stopRequested || this.visibility.isHidden() || this.api.isRateLimited()) break;
          const outcome = await this._checkOne(watches[i]);
          if (outcome === 'stop') break;
          if (outcome === 'done') checked++;
          if (i < watches.length - 1) await this._sleep(CHECK_GAP_MS);
          if (this.stopRequested) break;
        }
      } catch (error) {
        console.warn('Watch round failed:', error);
      }
      try {
        this.onRoundDone?.();
      } catch (error) {
        console.warn('Watch onRoundDone failed:', error);
      }
      return { checked };
    } finally {
      this.running = false;
    }
  }

  async checkNow(postId) {
    const record = this.getWatches().find((w) => w.postId === postId);
    if (!record) return;
    if (this.api.isRateLimited()) return;
    if (!(await this._ensureLogin())) return;
    await this._checkOne(record);
  }

  async _ensureLogin() {
    if (this.api.agent?.session) return true;
    try {
      await this.api.login();
    } catch (error) {
      console.warn('Watch login failed:', error);
      return false;
    }
    return !!this.api.agent?.session;
  }

  /** @returns {Promise<'done' | 'skip' | 'stop'>} */
  async _checkOne(record) {
    let result;
    try {
      const uri = await this.resolveUri(record);
      if (!uri) return 'skip';
      const thread = await this.api.getThread(uri, { depth: THREAD_DEPTH, parentHeight: 0 });
      const status = classifyThread(thread);
      result = status === 'ok' ? { status, replies: collectReplies(thread) } : { status };
      if (status === 'ok') Object.assign(result, await this._listEngagement(record, uri, thread));
    } catch (error) {
      if (error?.status === 429 || error?.isRateLimitCooldown) return 'stop';
      if (!isNotFoundError(error)) {
        console.warn('Watch check failed:', record.postId, error);
        return 'skip';
      }
      result = { status: 'notFound' };
    }
    // Outside the fetch try, so a throwing callback is never mistaken for a fetch error
    try {
      this.onResult(record.postId, result);
    } catch (error) {
      console.warn('Watch onResult failed:', record.postId, error);
    }
    return 'done';
  }

  /**
   * List the reposts and quotes the watch reports (its own kinds, else the settings), but only
   * for a kind whose count (from the thread's post view) grew since the last check, or that has
   * no baseline yet. A kind whose listing fails is left out, so the next check tries again.
   * @returns {Promise<{reposts?: object, quotes?: object}>}
   */
  async _listEngagement(record, uri, thread) {
    let options;
    try {
      options = this.getKinds(record) || {};
    } catch {
      options = {};
    }
    const found = {};
    for (const kind of ENGAGEMENT_KINDS) {
      if (!options[kind]) continue;
      const count = thread.post?.[COUNT_FIELDS[kind]];
      if (!Number.isFinite(count)) continue;
      if (!needsListing(record[kind], count)) {
        found[kind] = { count, listed: null };
        continue;
      }
      const listing = await this._list(kind, record[kind], uri, count);
      if (listing) found[kind] = { count, ...listing };
    }
    return found;
  }

  /** Page through one kind's listing; null if it failed or the poller had to stop. */
  async _list(kind, state, uri, count) {
    const listed = [];
    let cursor;
    let newFound = 0;
    for (let page = 0; page < MAX_ENGAGEMENT_PAGES; page++) {
      await this._sleep(LISTING_GAP_MS);
      if (this.stopRequested || this.api.isRateLimited()) return null;
      let data;
      try {
        const opts = { limit: ENGAGEMENT_PAGE_SIZE, ...(cursor && { cursor }) };
        data =
          kind === 'reposts'
            ? await this.api.getRepostedBy(uri, opts)
            : await this.api.getQuotes(uri, opts);
      } catch (error) {
        if (!(error?.status === 429 || error?.isRateLimitCooldown)) {
          console.warn(`Watch ${kind} check failed:`, postIdOf(uri), error);
        }
        return null;
      }
      const items = (kind === 'reposts' ? data?.repostedBy : data?.posts) || [];
      listed.push(...items);
      newFound += items.filter((item) => !isKnownListed(kind, state, item)).length;
      cursor = data?.cursor;
      if (stopPaging({ kind, state, page: items, cursor, found: newFound, count })) break;
    }
    return { listed, more: Boolean(cursor) };
  }

  _sleep(ms) {
    return new Promise((resolve) => {
      const sleeper = { id: null, resolve: null };
      sleeper.resolve = () => {
        this.sleepers.delete(sleeper);
        resolve();
      };
      sleeper.id = this.timers.setTimeout(sleeper.resolve, ms);
      this.sleepers.add(sleeper);
    });
  }

  _clearTimer() {
    if (this.timerId !== null) {
      this.timers.clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  _schedule() {
    this._clearTimer();
    this.timerId = this.timers.setTimeout(() => {
      this.timerId = null;
      this._tick();
    }, this.intervalMs);
  }

  async _tick() {
    let skipped;
    try {
      ({ skipped } = await this.runRound());
    } catch (error) {
      console.warn('Watch round failed:', error);
    }
    // Hidden tabs wait for the visibility change instead of polling
    if (this.started && skipped !== 'hidden') this._schedule();
  }

  _onVisibilityChange() {
    if (!this.started) return;
    if (this.visibility.isHidden()) {
      this._clearTimer();
    } else if (this.timers.now() - this.lastRoundStartedAt >= MIN_ROUND_SPACING_MS) {
      this._clearTimer();
      this._tick();
    } else {
      this._schedule();
    }
  }
}
