// What "Mark all" in the notification bar holds back while Undo is offered, kept in GM storage too.
// The tab can close meanwhile, and what a page saves as it closes can be lost. So the list is
// written when the hold begins, and any tab applies what is in it once its time is up.

import { REAL_TIMERS, REAL_VISIBILITY } from '../watch/pollerTools.js';
import { timeOf } from '../watch/times.js';

export const PENDING_CLEARS_GM_KEY = 'bluesky_navigator_pending_clears';
/**
 * GM storage key for the ids of entries undone, or applied by a tab that didn't show their message.
 * A tab that hasn't seen that yet can write such an entry back, so it is remembered apart from the
 * list.
 */
const SETTLED_GM_KEY = 'bluesky_navigator_settled_clears';
const SETTLED_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const VERSION = 1;
/** How long after its message should have closed another tab may apply an entry. */
export const UNDO_MARGIN_MS = 5 * 1000;
/** How often a tab looks for entries that are due, and renews those whose message waits. */
const CHECK_MS = 60 * 1000;
/** How long an entry whose message waits is kept from other tabs: browsers slow down the timers of
    hidden tabs, to one a minute at worst. */
const WAITING_MS = 3 * CHECK_MS;

const isObject = (value) => Boolean(value) && typeof value === 'object';
const strings = (value) =>
  Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];

/**
 * An entry as stored, without what isn't valid in it, or null. Only keys of single items get
 * through: `*` would clear every thread.
 */
function checked(stored) {
  if (typeof stored?.id !== 'string' || !Number.isFinite(stored.dueAt)) return null;
  const { watches, announced, news } = stored;
  const reposts = isObject(watches?.reposts) ? Object.entries(watches.reposts) : [];
  return {
    id: stored.id,
    dueAt: stored.dueAt,
    watches: {
      posts: strings(watches?.posts).filter((key) => /^(reply|quote):at:/.test(key)),
      reposts: Object.fromEntries(
        reposts.map(([id, keys]) => [id, strings(keys).filter((key) => /^repost:did:/.test(key))])
      ),
    },
    topics: strings(stored.topics),
    announced: (Array.isArray(announced) ? announced : []).filter(
      (topic) => typeof topic?.topicId === 'string' && typeof topic.at === 'string'
    ),
    ...(typeof news?.did === 'string' && {
      news: {
        did: news.did,
        ids: strings(news.ids),
        ...(timeOf(news.seenUntil) > 0 && { seenUntil: news.seenUntil }),
      },
    }),
  };
}

export class PendingClears {
  constructor() {
    this.watchService = null;
    this.topicService = null;
    this.newsService = null;
    this.timers = null;
    this.getValue = null;
    this.setValue = null;
    // The entries whose message this tab still shows: id -> whether its countdown waits
    this.held = new Map();
    this.checkTimer = null;
  }

  /**
   * Apply what is due now, when the page becomes visible, once a minute and as soon as an entry then
   * known is due. Call it once, after the services' `init`.
   * @param {object} options
   * @param {(key: string, fallback: any) => any} options.getValue GM_getValue
   * @param {(key: string, value: string) => void} options.setValue GM_setValue
   * @param {object} options.watchService
   * @param {object} options.topicService
   * @param {object} options.newsService
   * @param {object} [options.timers]
   * @param {object} [options.visibility]
   */
  start({
    getValue,
    setValue,
    watchService,
    topicService,
    newsService,
    timers = REAL_TIMERS,
    visibility = REAL_VISIBILITY,
  }) {
    this.getValue = getValue;
    this.setValue = setValue;
    this.watchService = watchService;
    this.topicService = topicService;
    this.newsService = newsService;
    this.timers = timers;
    visibility.onChange(() => {
      if (!visibility.isHidden()) this._check();
    });
    this._check();
  }

  /**
   * Store what a hold covers, so that it is applied even if this tab goes away.
   * @param {{watches?: object, topics?: string[], announced?: object[], news?: object}} covered the
   *   `pending` of the services' holds
   * @param {number} undoMs how long Undo is offered
   * @returns {{closesIn: (ms: number|null) => void, undo: () => boolean, remove: () => void,
   *   release: () => void}} `closesIn`: how long the message will stay from now on, null while it
   *   waits; `undo`: take it back, false if another tab has applied it already; `remove`: it is
   *   saved; `release`: it was saved while the page is being left, which may be lost, so it stays
   *   for any tab to apply again
   */
  add(covered, undoMs) {
    const id = Math.random().toString(36).slice(2);
    let dueAt = this._dueAfter(undoMs);
    this.held.set(id, false);
    this._write([...this._read(), { ...covered, id, dueAt }]);
    return {
      closesIn: (ms) => {
        if (!this.held.has(id)) return;
        this.held.set(id, ms === null);
        const next = ms === null ? this.timers.now() + WAITING_MS : this._dueAfter(ms);
        if (next !== dueAt) this._setDue([id], next);
        dueAt = next;
      },
      undo: () => {
        this.held.delete(id);
        if (this._readSettled()[id]) return false;
        this._settle([id]);
        this._remove([id]);
        return true;
      },
      remove: () => {
        this.held.delete(id);
        this._remove([id]);
      },
      release: () => this.held.delete(id),
    };
  }

  // Internals

  _dueAfter(ms) {
    return this.timers.now() + ms + UNDO_MARGIN_MS;
  }

  /** Never throws, so that a failure stops neither the script's start nor the later checks. */
  _check() {
    try {
      const waiting = [...this.held].filter(([, isWaiting]) => isWaiting).map(([id]) => id);
      if (waiting.length > 0) this._setDue(waiting, this.timers.now() + WAITING_MS);
      this._applyDue();
    } catch (error) {
      console.warn('Saving what was cleared in the notification bar failed:', error);
    }
    this.timers.clearTimeout(this.checkTimer);
    this.checkTimer = this.timers.setTimeout(() => this._check(), this._untilNextCheck());
  }

  /** A minute, or less if an entry is due before that. One that failed waits for the minute. */
  _untilNextCheck() {
    const nowMs = this.timers.now();
    const waits = this._read()
      .filter(({ id, dueAt }) => !this.held.has(id) && dueAt > nowMs)
      .map(({ dueAt }) => dueAt - nowMs);
    return Math.min(CHECK_MS, ...waits);
  }

  /** Applying an entry a second time changes nothing, so tabs needn't take turns. */
  _applyDue() {
    const nowMs = this.timers.now();
    // One due later than any tab would write is from before the clock was set back
    const isDue = ({ id, dueAt }) =>
      !this.held.has(id) && (dueAt <= nowMs || dueAt > nowMs + 2 * WAITING_MS);
    const entries = this._read();
    const settled = this._readSettled();
    const leftovers = entries.filter(({ id }) => settled[id]);
    const applied = entries.filter(
      (entry) => !settled[entry.id] && isDue(entry) && this._apply(entry)
    );
    if (applied.length > 0) this._settle(applied.map(({ id }) => id));
    const gone = [...leftovers, ...applied];
    if (gone.length > 0) this._remove(gone.map(({ id }) => id));
  }

  /** @returns {boolean} whether it worked; if not, a later check tries again */
  _apply({ watches, topics, announced, news }) {
    try {
      this.watchService.applyPending(watches);
      this.topicService.applyPending({ topics, announced });
      if (news) this.newsService.applyPending(news);
      return true;
    } catch (error) {
      console.warn('Saving what was cleared in the notification bar failed:', error);
      return false;
    }
  }

  /** The ids of entries that must not be applied (any more), with when that was. */
  _readSettled() {
    try {
      const ids = JSON.parse(this.getValue(SETTLED_GM_KEY, 'null'))?.ids;
      const nowMs = this.timers.now();
      const isRecent = ([, at]) => Number.isFinite(at) && nowMs - at < SETTLED_TTL_MS;
      return Object.fromEntries(Object.entries(isObject(ids) ? ids : {}).filter(isRecent));
    } catch {
      return {};
    }
  }

  _settle(settledIds) {
    const nowMs = this.timers.now();
    const added = Object.fromEntries(settledIds.map((id) => [id, nowMs]));
    this._store(SETTLED_GM_KEY, { version: VERSION, ids: { ...this._readSettled(), ...added } });
  }

  _setDue(ids, dueAt) {
    this._write(
      this._read().map((entry) => (ids.includes(entry.id) ? { ...entry, dueAt } : entry))
    );
  }

  _remove(ids) {
    this._write(this._read().filter((entry) => !ids.includes(entry.id)));
  }

  _read() {
    try {
      const stored = JSON.parse(this.getValue(PENDING_CLEARS_GM_KEY, 'null'));
      const isKnown = stored?.version === VERSION && Array.isArray(stored.entries);
      return isKnown ? stored.entries.map(checked).filter(Boolean) : [];
    } catch {
      return [];
    }
  }

  _write(entries) {
    this._store(PENDING_CLEARS_GM_KEY, { version: VERSION, entries });
  }

  /** "Mark all" works without this storage too, unless its tab goes away. */
  _store(key, value) {
    try {
      this.setValue(key, JSON.stringify(value));
    } catch (error) {
      console.warn('Storing what is being cleared failed:', error);
    }
  }
}
