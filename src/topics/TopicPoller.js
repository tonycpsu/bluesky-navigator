// Reads the trending topics and each watched topic's feed every 10 minutes, one request at a
// time. Tabs share the time of the last round, so only one of them runs each round.
import { PollerTimeouts, REAL_TIMERS, REAL_VISIBILITY } from '../watch/pollerTools.js';
import { createTabClaim } from './tabClaim.js';
import { isLiveTopic, needsCheck } from './topicRecords.js';

/** GM storage key for the last round's `{ startedAt, tabId }`. */
export const ROUND_GM_KEY = 'bluesky_navigator_topic_round';
/** Time between rounds, across all tabs. */
export const ROUND_INTERVAL_MS = 10 * 60 * 1000;
/** Gap between requests. */
export const REQUEST_GAP_MS = 2000;
/** A topic due for an alert that was tried this recently is not read ahead of the others. */
const DUE_FIRST_AFTER_MS = 30 * 60 * 1000;
/** How soon to try again when a round is due but couldn't run. */
export const RETRY_MS = 60 * 1000;
/**
 * The turn to run a round, shared between tabs through GM storage. Only the start of a round is
 * stored, so a tab that closes mid-round holds up the others no longer than a finished one.
 *
 * - `lastStartedAt()`: when any tab last started a round (ms), or null
 * - `claim()`: take the next round; false if it isn't due yet or another tab took it
 * @param {object} options
 * @param {(key: string, fallback: any) => any} options.getValue GM_getValue
 * @param {(key: string, value: string) => void} options.setValue GM_setValue
 * @param {{setTimeout: Function, now: () => number}} [options.timers]
 * @param {string} options.tabId unique to this tab
 * @returns {{claim: () => Promise<boolean>, lastStartedAt: () => number | null}}
 */
export function createRoundClaim({ getValue, setValue, timers = REAL_TIMERS, tabId }) {
  const { read, take } = createTabClaim({ key: ROUND_GM_KEY, getValue, setValue, timers, tabId });

  function lastStartedAt() {
    const startedAt = read()?.startedAt;
    // A time in the future (the clock was changed) would hold up every tab until then
    return Number.isFinite(startedAt) && startedAt <= timers.now() ? startedAt : null;
  }

  async function claim() {
    const last = lastStartedAt();
    if (last !== null && timers.now() - last < ROUND_INTERVAL_MS) return false;
    return take();
  }

  return { claim, lastStartedAt };
}

export class TopicPoller {
  /**
   * @param {object} options
   * @param {object} options.source from `createTopicSource`
   * @param {() => object[]} options.getTopics the watched topics (TopicWatch[])
   * @param {() => Set<string>} [options.getDueIds] the ids of the topics due for an alert, which
   *   a round reads first
   * @param {(trends: object[]) => void} options.onTrends
   * @param {(topicId: string, result: {status: 'ok' | 'gone', posts: object[],
   *   hiddenAuthors: string[], partial: boolean}) => void} options.onFeed what the source's
   *   `getPosts` returned
   * @param {() => void} options.onRoundDone after a round this tab ran, complete or cut short
   * @param {(status: 'ok' | 'loginFailed' | 'public') => void} options.onStatus
   * @param {{claim: () => Promise<boolean>, lastStartedAt: () => number | null}} options.claim
   *   from `createRoundClaim`
   * @param {object} [options.timers]
   * @param {object} [options.visibility]
   */
  constructor({
    source,
    getTopics,
    getDueIds = () => new Set(),
    onTrends,
    onFeed,
    onRoundDone,
    onStatus,
    claim,
    timers = REAL_TIMERS,
    visibility = REAL_VISIBILITY,
  }) {
    this.source = source;
    this.getTopics = getTopics;
    this.getDueIds = getDueIds;
    this.onTrends = onTrends;
    this.onFeed = onFeed;
    this.onRoundDone = onRoundDone;
    this.onStatus = onStatus;
    this.claim = claim;
    this.timers = timers;
    this.timeouts = new PollerTimeouts(timers);
    this.visibility = visibility;
    this.started = false;
    this.roundRunning = false;
    this.unsubscribe = null;
    // Goes up on every stop, so work begun before one never carries on after a restart
    this.epoch = 0;
    // The round or checkNow that is running, and those waiting behind it
    this.queue = Promise.resolve();
    // When a request last began or ended (ms)
    this.lastRequestAt = -Infinity;
    // Requests waiting for their turn, and which kind goes first if both do (see `_gap`)
    this.waiting = { read: 0, check: 0 };
    this.nextKind = 'check';
    // When the login last failed (ms), or null if it has worked since
    this.loginFailedAt = null;
    this.trendingIds = new Set();
    // topicId -> when a check last started (ms), whether or not it succeeded
    this.lastTriedAt = new Map();
  }

  /** Run a round now if one is due, then every 10 minutes while the page is visible. */
  start() {
    if (this.started) return;
    this.started = true;
    this.unsubscribe = this.visibility.onChange(() => this._onVisibilityChange());
    this._tick();
  }

  /** Stop polling. A running round makes no more requests. */
  stop() {
    this.started = false;
    this.epoch++;
    this.timeouts.unschedule();
    this.timeouts.wakeAll();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /**
   * Read the trends and every topic that needs a check, if a round is due and no other tab
   * takes it.
   * @returns {Promise<{checked: number, skipped?: string}>}
   */
  async runRound() {
    if (this.roundRunning) return { checked: 0, skipped: 'busy' };
    const blocked = this._blocked(this.epoch);
    if (blocked) return { checked: 0, skipped: blocked };
    if (this._msUntilDue() > 0) return { checked: 0, skipped: 'notDue' };
    this.roundRunning = true;
    try {
      const { epoch } = this;
      return await this._inTurn(() => this._round(epoch));
    } finally {
      this.roundRunning = false;
    }
  }

  /**
   * Check one topic without waiting for a round to be due, after any round or check that is
   * already running. Does nothing while the page is hidden or requests are rate limited.
   * @param {string} topicId
   */
  async checkNow(topicId) {
    const { epoch } = this;
    await this._inTurn(async () => {
      if (this._blocked(epoch) || !(await this._ready())) return;
      if (!(await this._gap(epoch))) return;
      if (this._isWatched(topicId)) await this._checkOne(topicId, epoch);
    });
  }

  /**
   * Which of these accounts are muted or blocked now. The requests keep the gap to others, and
   * may come between those of a round, which can take minutes.
   * @param {string[]} dids
   * @returns {Promise<string[]>} rejects if that can't be found out now
   */
  async hiddenAuthors(dids) {
    const { epoch } = this;
    // Callers may ask every minute, too often to try a login that fails
    const sinceFailed = this.timers.now() - this.loginFailedAt;
    const failedLately =
      this.loginFailedAt !== null && sinceFailed >= 0 && sinceFailed < ROUND_INTERVAL_MS;
    if (failedLately || !(await this._ready())) throw new Error('Not logged in');
    return this.source.getHiddenAuthors(dids, async (request) => {
      if (!(await this._gap(epoch, 'check'))) throw new Error('No requests can be made now');
      try {
        return await request();
      } finally {
        this.lastRequestAt = this.timers.now();
      }
    });
  }

  async _round(epoch) {
    // Before the claim, so a failed login doesn't use up the round for a tab that can log in
    if (!(await this._ready())) return { checked: 0, skipped: 'login' };
    const blocked = this._blocked(epoch);
    if (blocked) return { checked: 0, skipped: blocked };
    if (!(await this.claim.claim())) return { checked: 0, skipped: 'claimed' };
    let checked = 0;
    try {
      checked = await this._readAll(epoch);
    } catch (error) {
      console.warn('Topic round failed:', error);
    }
    this._notify('onRoundDone');
    return { checked };
  }

  /** @returns {Promise<number>} how many topics were read */
  async _readAll(epoch) {
    if (!(await this._gap(epoch))) return 0;
    if ((await this._readTrends()) === 'stop') return 0;
    const topics = this._topicsToCheck();
    let checked = 0;
    for (const { topicId } of topics) {
      if (!(await this._gap(epoch))) break;
      if (!this._isWatched(topicId)) continue;
      const outcome = await this._checkOne(topicId, epoch);
      if (outcome === 'stop') break;
      if (outcome === 'done') checked++;
    }
    return checked;
  }

  /**
   * The topics this round should read: those an alert waits for, then those tried longest ago. A
   * round is often cut short, so one that always read the same topics first might never reach the
   * others. That is why a due topic goes first only if its last try worked and is a while ago.
   */
  _topicsToCheck() {
    const nowMs = this.timers.now();
    const watched = this.getTopics().filter(isLiveTopic);
    const watchedIds = new Set(watched.map((t) => t.topicId));
    for (const id of this.lastTriedAt.keys()) {
      if (!watchedIds.has(id)) this.lastTriedAt.delete(id);
    }
    // A time in the future (the clock was set back) would keep its topic last until then
    const pastOnly = (ms) => (ms <= nowMs ? ms : 0);
    const triedMs = (t) =>
      Math.max(pastOnly(Date.parse(t.lastCheckedAt)), pastOnly(this.lastTriedAt.get(t.topicId)));
    const dueIds = this.getDueIds();
    const failedLast = (t) =>
      pastOnly(this.lastTriedAt.get(t.topicId)) > pastOnly(Date.parse(t.lastCheckedAt));
    const goesFirst = (t) =>
      dueIds.has(t.topicId) && nowMs - triedMs(t) >= DUE_FIRST_AFTER_MS && !failedLast(t);
    return watched
      .filter((t) => needsCheck(t, nowMs, this.trendingIds))
      .map((topic) => ({ topic, first: goesFirst(topic), triedMs: triedMs(topic) }))
      .sort((a, b) => b.first - a.first || a.triedMs - b.triedMs)
      .map(({ topic }) => topic);
  }

  /** @returns {Promise<'done' | 'skip' | 'stop'>} */
  async _readTrends() {
    const { outcome, value } = await this._request('trends', () => this.source.getTrends());
    if (outcome === 'done') {
      this.trendingIds = new Set(value.map((trend) => trend.topicId));
      this._notify('onTrends', value);
    }
    return outcome;
  }

  /** @returns {Promise<'done' | 'skip' | 'stop'>} */
  async _checkOne(topicId, epoch) {
    this.lastTriedAt.set(topicId, this.timers.now());
    const sleep = async () => {
      this.lastRequestAt = this.timers.now();
      return this._gap(epoch);
    };
    const { outcome, value } = await this._request(topicId, () =>
      this.source.getPosts(topicId, sleep)
    );
    if (outcome === 'done') this._notify('onFeed', topicId, value);
    return outcome;
  }

  /** Run one read; a rate limit or a lost login means the round must stop. */
  async _request(what, read) {
    try {
      return { outcome: 'done', value: await read() };
    } catch (error) {
      if (error?.status === 429 || error?.isRateLimitCooldown || error?.isNotLoggedIn) {
        return { outcome: 'stop' };
      }
      console.warn('Topic check failed:', what, error);
      return { outcome: 'skip' };
    } finally {
      this.lastRequestAt = this.timers.now();
    }
  }

  async _ready() {
    const ready = await this.source.ready();
    this.loginFailedAt = ready ? null : this.timers.now();
    const okStatus = this.source.mode === 'public' ? 'public' : 'ok';
    this._notify('onStatus', ready ? okStatus : 'loginFailed');
    return ready;
  }

  /** Call a callback; one that throws must not end the round. */
  _notify(name, ...args) {
    try {
      this[name]?.(...args);
    } catch (error) {
      console.warn(`Topic ${name} failed:`, error);
    }
  }

  _isWatched(topicId) {
    return this.getTopics().some((t) => t.topicId === topicId && isLiveTopic(t));
  }

  /** Why no request may be made now for work begun in `epoch`, or null. */
  _blocked(epoch) {
    if (epoch !== this.epoch) return 'stopped';
    if (this.visibility.isHidden()) return 'hidden';
    if (this.source.isRateLimited()) return 'rateLimited';
    return null;
  }

  /**
   * Wait until 2 s after the last request; false if the next one must not be made. If a feed read
   * and an author check both wait, they take turns, the check first: a toast depends on it.
   * @param {number} epoch
   * @param {'read' | 'check'} [kind]
   */
  async _gap(epoch, kind = 'read') {
    const other = kind === 'read' ? 'check' : 'read';
    this.waiting[kind]++;
    try {
      while (!this._blocked(epoch)) {
        const nowMs = this.timers.now();
        // In the future only if the clock was set back, which must not make this wait longer
        this.lastRequestAt = Math.min(this.lastRequestAt, nowMs);
        const wait = this.lastRequestAt + REQUEST_GAP_MS - nowMs;
        const isOthersTurn = this.waiting[other] > 0 && this.nextKind === other;
        if (wait <= 0 && !isOthersTurn) {
          this.lastRequestAt = nowMs;
          this.nextKind = other;
          return true;
        }
        await this.timeouts.sleep(wait > 0 ? wait : REQUEST_GAP_MS);
      }
      return false;
    } finally {
      this.waiting[kind]--;
    }
  }

  /** Run `work` once everything queued before it has finished. */
  _inTurn(work) {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }

  /** Time until the shared last round is 10 minutes old; 0 or less when a round is due. */
  _msUntilDue() {
    const last = this.claim.lastStartedAt();
    return last === null ? 0 : last + ROUND_INTERVAL_MS - this.timers.now();
  }

  _schedule(ms) {
    this.timeouts.schedule(() => this._tick(), ms);
  }

  async _tick() {
    let skipped;
    try {
      ({ skipped } = await this.runRound());
    } catch (error) {
      console.warn('Topic round failed:', error);
    }
    // Hidden tabs wait for the visibility change instead of polling
    if (!this.started || this.visibility.isHidden()) return;
    const untilDue = this._msUntilDue();
    if (skipped === 'login') this._schedule(ROUND_INTERVAL_MS);
    else this._schedule(untilDue > 0 ? untilDue : RETRY_MS);
  }

  _onVisibilityChange() {
    this.timeouts.unschedule();
    if (this.visibility.isHidden()) return;
    const untilDue = this._msUntilDue();
    if (untilDue > 0) this._schedule(untilDue);
    else this._tick();
  }
}
