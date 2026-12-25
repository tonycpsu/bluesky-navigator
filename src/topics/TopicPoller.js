// Reads the trending topics and each watched topic's feed every 10 minutes, then any other topics
// to be read for tags, then searches for more posts on the watched topics, one request at a time.
// Tabs share the time of the last round, so only one of them runs each round.
import { PollerTimeouts, REAL_TIMERS, REAL_VISIBILITY } from '../watch/pollerTools.js';
import { createTabClaim } from './tabClaim.js';
import { isLiveTopic, needsCheck } from './topicRecords.js';
import { createTopicSearch } from './topicSearch.js';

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
   * @param {() => string[]} [options.getTagReads] the ids of the topics to read for tags after the
   *   watched ones, in order. Asked before each read; the round ends once it has no other ids than
   *   those already tried in this round.
   * @param {() => boolean} [options.needsTrends] whether every trending topic is read for tags
   *   but no trends are known, so that `readTagsNow` must read them first
   * @param {(trends: object[]) => void} options.onTrends
   * @param {(topicId: string, result: {status: 'ok' | 'gone', posts: object[],
   *   hiddenAuthors: string[], facts: object[], partial: boolean}) => void} options.onFeed what
   *   the source's `getPosts` returned for a watched topic
   * @param {(topicId: string, result: object) => void} [options.onTagFeed] the same for a topic
   *   read for tags; if it is watched, `onFeed` is called instead
   * @param {() => void} [options.onWatchedDone] once a round this tab ran is through with the
   *   watched topics, complete or cut short, and before it reads any for tags
   * @param {() => {search: boolean, replies: boolean}} [options.getSearchOptions] whether to end
   *   a round by searching for posts that quote those in the watched topics' feeds or share their
   *   links, and for replies to them. Asked before each request.
   * @param {(topicId: string, result: {posts: object[], hiddenAuthors: string[],
   *   searchedAt: string | null}) => void} [options.onFound] a page of posts found for a watched
   *   topic. `searchedAt` is when its search began, given once that is complete, else null.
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
    getTagReads = () => [],
    needsTrends = () => false,
    onTrends,
    onFeed,
    onTagFeed,
    onWatchedDone,
    getSearchOptions = () => ({ search: false, replies: false }),
    onFound,
    onStatus,
    claim,
    timers = REAL_TIMERS,
    visibility = REAL_VISIBILITY,
  }) {
    this.source = source;
    this.getTopics = getTopics;
    this.getDueIds = getDueIds;
    this.getTagReads = getTagReads;
    this.needsTrends = needsTrends;
    this.onTrends = onTrends;
    this.onFeed = onFeed;
    this.onTagFeed = onTagFeed;
    this.onWatchedDone = onWatchedDone;
    this.getSearchOptions = getSearchOptions;
    this.onFound = onFound;
    this.onStatus = onStatus;
    this.claim = claim;
    this.timers = timers;
    this.timeouts = new PollerTimeouts(timers);
    this.visibility = visibility;
    this.search = createTopicSearch({ source, timers });
    this.started = false;
    // The running round or `readTagsNow` (a promise), or null
    this.round = null;
    // Whether it isn't through with the watched topics yet
    this.watchedPartRunning = false;
    // Stops waiting for the tag read or search in progress, if there is one
    this.abandonRead = null;
    // Whether the next round was already due when the last tag reads or searches ended
    this.overran = false;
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
    // How many calls of checkNow and hiddenAuthors are in progress; tag reads and searches wait
    this.urgentCalls = 0;
    // When the login last failed (ms), or null if it has worked since
    this.loginFailedAt = null;
    this.trendingIds = new Set();
    // topicId -> when a check last started (ms), whether or not it succeeded
    this.lastTriedAt = new Map();
    // When the last round had begun (ms) as this tab began its own or `readTagsNow`
    this.roundStartedAt = null;
    // The topics tried since the present round or `readTagsNow` began, whether or not that
    // succeeded, without those wanted anew since
    this.triedInRound = new Set();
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
   * Read the trends, every topic that needs a check and those to be read for tags, then search for
   * more posts, if a round is due and no other tab takes it.
   * @returns {Promise<{checked: number, skipped?: string}>}
   */
  async runRound() {
    // Taken before any wait, so a stop during one ends this call
    const { epoch } = this;
    for (;;) {
      if (this.watchedPartRunning) return { checked: 0, skipped: 'busy' };
      const blocked = this._blocked(epoch);
      if (blocked) return { checked: 0, skipped: blocked };
      if (this._msUntilDue() > 0) return { checked: 0, skipped: 'notDue' };
      if (!this.round) break;
      // The last round is still reading for tags or searching, and stops now that this one is due
      this.timeouts.wakeAll();
      await this.round.catch(() => {});
    }
    this.watchedPartRunning = true;
    this.round = this._round(epoch);
    return this.round;
  }

  /**
   * Read the topics wanted for tags without waiting for the next round, whose time stays the same.
   * A round that is running does so itself. Does nothing if there are none, or while no requests
   * may be made or a round is due.
   * @param {string[]} [anewIds] topics to read even if the running round has tried them, as what
   *   it read wasn't used. Each is tried once more, in that round or right after it.
   */
  async readTagsNow(anewIds = []) {
    const { epoch } = this;
    anewIds.forEach((topicId) => this.triedInRound.delete(topicId));
    let isAfterRound = false;
    while (this.round) {
      const result = await this.round.catch(() => null);
      // One skipped, as another tab took it, has read nothing
      if (result?.skipped) continue;
      if (anewIds.every((topicId) => this.triedInRound.has(topicId))) return;
      isAfterRound = true;
    }
    if (!this.started || this._blocked(epoch) || this._msUntilDue() <= 0) return;
    // What the round has just tried isn't tried again
    if (!isAfterRound) this.triedInRound.clear();
    if (this._nextTagRead() === undefined && !this.needsTrends()) return;
    this.roundStartedAt = this.claim.lastStartedAt();
    this.round = this._tagsOnly(epoch);
    await this.round;
  }

  /**
   * Check one topic without waiting for a round to be due, after any check that is already running
   * and the watched topics of a round, but ahead of its remaining tag reads and searches. Does
   * nothing while the page is hidden or requests are rate limited.
   * @param {string} topicId
   */
  async checkNow(topicId) {
    const { epoch } = this;
    await this._beforeTagReads(() =>
      this._inTurn(async () => {
        if (this._blocked(epoch) || !(await this._ready())) return;
        if (!(await this._gap(epoch))) return;
        if (this._isWatched(topicId)) await this._checkOne(topicId, epoch, { inRound: false });
      })
    );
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
    const inTurn = async (request) => {
      if (!(await this._gap(epoch, 'check'))) throw new Error('No requests can be made now');
      try {
        return await request();
      } finally {
        this.lastRequestAt = this.timers.now();
      }
    };
    return this._beforeTagReads(() => this.source.getHiddenAuthors(dids, inTurn));
  }

  async _round(epoch) {
    try {
      const { cutShort, ...result } = await this._inTurn(() => this._watchedPart(epoch));
      if (result.skipped) return result;
      if (!cutShort && (await this._readTagTopics(epoch))) await this._searchTopics(epoch);
      return result;
    } finally {
      this.watchedPartRunning = false;
      this.round = null;
    }
  }

  /** The work of `readTagsNow`, in the place of a round. */
  async _tagsOnly(epoch) {
    try {
      if (!(await this._ready())) return { checked: 0 };
      if (this.needsTrends()) {
        if (!(await this._idle(epoch))) return { checked: 0 };
        const outcome = await this._inTurn(async () =>
          (await this._gap(epoch))
            ? this._unlessAbandoned((isWanted) => this._readTrends(isWanted), 'skip')
            : 'stop'
        );
        if (outcome === 'stop') return { checked: 0 };
      }
      await this._readTagTopics(epoch);
      return { checked: 0 };
    } finally {
      this.round = null;
    }
  }

  /**
   * Claim the round, then read the trends and the watched topics.
   * @returns {Promise<{checked: number, skipped?: string, cutShort?: boolean}>} `cutShort` if no
   *   more requests may be made in this round
   */
  async _watchedPart(epoch) {
    // Before the claim, so a failed login doesn't use up the round for a tab that can log in
    if (!(await this._ready())) return { checked: 0, skipped: 'login' };
    const blocked = this._blocked(epoch);
    if (blocked) return { checked: 0, skipped: blocked };
    if (!(await this.claim.claim())) return { checked: 0, skipped: 'claimed' };
    this.roundStartedAt = this.claim.lastStartedAt();
    this.triedInRound.clear();
    this.search.clear();
    let result = { checked: 0, cutShort: true };
    try {
      result = await this._readWatched(epoch);
    } catch (error) {
      console.warn('Topic round failed:', error);
    }
    this.watchedPartRunning = false;
    this._notify('onWatchedDone');
    return result;
  }

  /** @returns {Promise<{checked: number, cutShort: boolean}>} how many topics were read */
  async _readWatched(epoch) {
    if (!(await this._gap(epoch))) return { checked: 0, cutShort: true };
    if ((await this._readTrends()) === 'stop') return { checked: 0, cutShort: true };
    const topics = this._topicsToCheck();
    let checked = 0;
    for (const { topicId } of topics) {
      if (!(await this._gap(epoch))) return { checked, cutShort: true };
      if (!this._isWatched(topicId)) continue;
      const outcome = await this._checkOne(topicId, epoch);
      if (outcome === 'stop') return { checked, cutShort: true };
      if (outcome === 'done') checked++;
    }
    return { checked, cutShort: false };
  }

  /**
   * Read the topics wanted for tags. Each takes its own turn, so that a checkNow asked for
   * meanwhile goes next.
   * @returns {Promise<boolean>} whether more requests may be made in this round
   */
  async _readTagTopics(epoch) {
    const readNext = async () => {
      if (!(await this._gap(epoch))) return 'stop';
      const topicId = this._nextTagRead();
      return topicId === undefined ? 'skip' : this._readForTags(topicId, epoch);
    };
    try {
      if (this._nextTagRead() === undefined) return true;
      let outcome;
      while (outcome !== 'stop' && this._nextTagRead() !== undefined) {
        outcome = (await this._idle(epoch)) ? await this._inTurn(readNext) : 'stop';
      }
      this.overran = this._msUntilDue() <= 0;
      return outcome !== 'stop';
    } catch (error) {
      console.warn('Reading topics for tags failed:', error);
      return false;
    }
  }

  /** @returns {Promise<'done' | 'skip' | 'stop'>} */
  _readForTags(topicId, epoch) {
    return this._unlessAbandoned(
      (isWanted) => this._checkOne(topicId, epoch, { callback: 'onTagFeed', isWanted }),
      'skip'
    );
  }

  /**
   * Search for more posts on the topics whose feeds this round read. Each request takes its own
   * turn, after any checkNow and any topics to be read for tags by then.
   */
  async _searchTopics(epoch) {
    if (this._isRoundOver()) return;
    let cutShort = false;
    const request = async (what, read) => {
      for (;;) {
        let isTagRead = false;
        const takeTurn = async () => {
          if (!(await this._gap(epoch))) return { outcome: 'stop' };
          const topicId = this._nextTagRead();
          isTagRead = topicId !== undefined;
          if (isTagRead) return { outcome: await this._readForTags(topicId, epoch) };
          return this._unlessAbandoned(() => this._request(what, read), { outcome: 'skip' });
        };
        const result = (await this._idle(epoch))
          ? await this._inTurn(takeTurn)
          : { outcome: 'stop' };
        cutShort = result.outcome === 'stop';
        if (cutShort || !isTagRead) return result;
      }
    };
    try {
      await this.search.run({
        getTopics: () => this.getTopics(),
        getOptions: () => this.getSearchOptions(),
        request,
        onFound: (topicId, result) => this._notify('onFound', topicId, result),
      });
    } catch (error) {
      console.warn('Searching for posts on topics failed:', error);
    }
    this.overran = this._msUntilDue() <= 0;
    // `readTagsNow` leaves them to this round, also if asked for during its last search
    if (!cutShort) await this._readTagTopics(epoch);
  }

  /**
   * Wait for a read, or until `abandonRead` is called; what it still brings is then ignored.
   * @template T
   * @param {(isWanted: () => boolean) => Promise<T>} read
   * @param {T} otherwise what to return once abandoned
   * @returns {Promise<T>}
   */
  async _unlessAbandoned(read, otherwise) {
    let abandoned = false;
    const givenUp = new Promise((resolve) => {
      this.abandonRead = () => {
        abandoned = true;
        resolve(otherwise);
      };
    });
    try {
      return await Promise.race([read(() => !abandoned), givenUp]);
    } finally {
      this.abandonRead = null;
    }
  }

  /**
   * Whether the next round is due or another tab has begun one. Slow tag reads and searches
   * must not hold up either.
   */
  _isRoundOver() {
    return this._msUntilDue() <= 0 || this.claim.lastStartedAt() !== this.roundStartedAt;
  }

  /** The next topic to read for tags, or undefined. */
  _nextTagRead() {
    return this.getTagReads().find((topicId) => !this.triedInRound.has(topicId));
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

  /**
   * Read the trends and pass them on, unless `isWanted` says no by then.
   * @returns {Promise<'done' | 'skip' | 'stop'>}
   */
  async _readTrends(isWanted = () => true) {
    const { outcome, value } = await this._request('trends', () => this.source.getTrends());
    if (outcome === 'done' && isWanted()) {
      this.trendingIds = new Set(value.map((trend) => trend.topicId));
      this._notify('onTrends', value);
    }
    return outcome;
  }

  /**
   * Read a topic's posts and pass them to `callback`, or to `onFeed` if the topic is watched. Once
   * `isWanted` says no, nothing more is asked for or passed on. The round searches for more posts
   * on a watched topic, unless this read isn't part of it.
   * @returns {Promise<'done' | 'skip' | 'stop'>}
   */
  async _checkOne(
    topicId,
    epoch,
    { callback = 'onFeed', isWanted = () => true, inRound = true } = {}
  ) {
    this.triedInRound.add(topicId);
    if (this._isWatched(topicId)) this.lastTriedAt.set(topicId, this.timers.now());
    const sleep = async () => {
      if (!isWanted()) return false;
      this.lastRequestAt = this.timers.now();
      return (await this._gap(epoch)) && isWanted();
    };
    const { outcome, value } = await this._request(topicId, () =>
      this.source.getPosts(topicId, sleep)
    );
    if (outcome === 'done' && isWanted()) {
      const isWatched = this._isWatched(topicId);
      if (isWatched && inRound && value.targets) this.search.noteTargets(topicId, value.targets);
      this._notify(isWatched ? 'onFeed' : callback, topicId, value);
    }
    return outcome;
  }

  /**
   * Run one read; a rate limit or a lost login means the round must stop.
   * @returns {Promise<{outcome: 'done' | 'skip' | 'stop', value?: any, error?: any}>} `error` if
   *   the read failed but the round may go on
   */
  async _request(what, read) {
    try {
      return { outcome: 'done', value: await read() };
    } catch (error) {
      if (error?.status === 429 || error?.isRateLimitCooldown || error?.isNotLoggedIn) {
        return { outcome: 'stop' };
      }
      console.warn('Topic check failed:', what, error);
      return { outcome: 'skip', error };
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
        const wait = this._msUntilGapEnds();
        const isOthersTurn = this.waiting[other] > 0 && this.nextKind === other;
        if (wait <= 0 && !isOthersTurn) {
          this.lastRequestAt = this.timers.now();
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

  /** Time until 2 s after the last request; 0 or less once a request may be made. */
  _msUntilGapEnds() {
    const nowMs = this.timers.now();
    // In the future only if the clock was set back, which must not make the wait longer
    this.lastRequestAt = Math.min(this.lastRequestAt, nowMs);
    return this.lastRequestAt + REQUEST_GAP_MS - nowMs;
  }

  /**
   * Wait until a request may be made and nothing more urgent than a tag read or search is in
   * progress.
   * @returns {Promise<boolean>} false if the round is over, or no request may be made now for work
   *   begun in `epoch`
   */
  async _idle(epoch) {
    while (!this._blocked(epoch) && !this._isRoundOver()) {
      const wait = this._msUntilGapEnds();
      if (wait <= 0 && this.urgentCalls === 0) return true;
      await this.timeouts.sleep(wait > 0 ? wait : REQUEST_GAP_MS);
    }
    return false;
  }

  /** Run `work`, letting no tag read or search begin until it has finished. */
  async _beforeTagReads(work) {
    this.urgentCalls++;
    try {
      return await work();
    } finally {
      this.urgentCalls--;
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
    const { overran } = this;
    this.overran = false;
    // Hidden tabs wait for the visibility change instead of polling
    if (!this.started || this.visibility.isHidden()) return;
    const untilDue = this._msUntilDue();
    // Tag reads or searches that ran late are no reason to wait, unlike whatever else held up
    // a round
    const retryMs = overran ? 0 : RETRY_MS;
    if (skipped === 'login') this._schedule(ROUND_INTERVAL_MS);
    else this._schedule(untilDue > 0 ? untilDue : retryMs);
  }

  _onVisibilityChange() {
    this.timeouts.unschedule();
    if (this.visibility.isHidden()) return;
    // One from before the page was hidden, and perhaps suspended, may never answer
    this.abandonRead?.();
    const untilDue = this._msUntilDue();
    if (untilDue > 0) this._schedule(untilDue);
    else this._tick();
  }
}
