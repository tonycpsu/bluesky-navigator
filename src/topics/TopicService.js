// The app-wide topic service: ties the store, poller, record logic and toasts for trending
// topics together. main.js passes in the browser glue. Only the tab that runs a round reads
// anything, so what it reads is kept in GM storage for the other tabs.

import { PollerTimeouts, REAL_TIMERS, REAL_VISIBILITY } from '../watch/pollerTools.js';
import { timeOf } from '../watch/times.js';
import { ROUND_INTERVAL_MS, TopicPoller, createRoundClaim } from './TopicPoller.js';
import {
  addAnnounced,
  announcedList,
  currentAnnounced,
  markMatches,
  withoutEntries,
} from './announcedTopics.js';
import { addDismissed, currentDismissed, noteDismissed } from './dismissedTopics.js';
import { createTabClaim } from './tabClaim.js';
import { matchToasts, newTopicsToast, topicDigestToast } from './topicCopy.js';
import { TOPIC_MUTES_GM_KEY } from './topicMuteRemote.js';
import {
  canAddMute,
  createMute,
  isMuted,
  liveMutes,
  mergeMuteMaps,
  noteMuteRead,
  removeMute,
} from './topicMutes.js';
import { earlierNameOf } from './topicNames.js';
import {
  TOPIC_TOMBSTONE_TTL_MS,
  applyFoundPosts,
  applyTopicFeed,
  canAddTopic,
  createTopicWatch,
  endTopic,
  hidePostsBy,
  isDue,
  isLiveTopic,
  laterOf,
  markPostsSeen,
  markReported,
  mergeTopicMaps,
  removeTopicWatch,
  sortTopics,
  unreported,
} from './topicRecords.js';
import { TOPIC_WATCHES_GM_KEY } from './topicRemote.js';
import {
  holdMatches,
  matchesFilters,
  noteTrends,
  takeHeldMatches,
  takeHourlyDigest,
} from './topicTrends.js';

/** Dispatched on `document` when the watched or muted topics, the trends or the status change. */
export const TOPICS_CHANGED_EVENT = 'bsky-nav-topics-changed';

/** GM storage key for the last trends read and the login status: `{version, trends, status}`. */
const TRENDING_GM_KEY = 'bluesky_navigator_topic_trending';
/** GM storage key for the remembered topic ids and what waits to be shown (see `noteTrends`). */
const MEMORY_GM_KEY = 'bluesky_navigator_topic_memory';
/** GM storage key for the visits to the trending list: `{boundary, lastOpenedAt}` (ISO). */
const OPENED_GM_KEY = 'bluesky_navigator_topic_opened';
/** GM storage key for the new topics announced in the last day (see `addAnnounced`). */
const ANNOUNCED_GM_KEY = 'bluesky_navigator_topic_announced';
/** GM storage key for the topics the reader has dismissed (see `addDismissed`). */
const DISMISSED_GM_KEY = 'bluesky_navigator_topic_dismissed';
/** GM storage key for the claim of the tab about to take the held matches. */
const MATCHES_CLAIM_GM_KEY = 'bluesky_navigator_topic_matches_claim';
/** GM storage key for the claim of the tab about to report what is due. */
const ALERT_CLAIM_GM_KEY = 'bluesky_navigator_topic_alert_claim';
const TRENDING_VERSION = 1;

/** How often a visible tab looks for what other tabs stored. */
const CATCH_UP_MS = 60 * 1000;
/** An opening of the trending list this soon after the last one continues the same visit. */
const VISIT_GAP_MS = 30 * 60 * 1000;

/** The longest that what is due waits for a round, which may add to it. */
const ROUND_WAIT_MS = 25 * 1000;

/** How early a topic may join another one's toast. */
const JOIN_MS = 30 * 60 * 1000;
/**
 * The least time between two digests of watched topics. Searches go on for minutes after a round's
 * digest, and each topic they find posts for would otherwise bring one more. A little under the
 * time between rounds, so that the next round's digest isn't held back.
 */
const DIGEST_GAP_MS = 9 * 60 * 1000;
const NO_FILTERS = { keywords: [], categories: [] };

/** The accounts that posts are by, each once. */
function authorsOf(posts) {
  return [...new Set(posts.map((p) => p.authorDid).filter(Boolean))];
}

export class TopicService {
  constructor() {
    this.store = null;
    this.source = null;
    this.enabled = false;
    // Whether topics are on by the settings this tab loaded or saved
    this.tabEnabled = false;
    this.alertsOn = false;
    // Whether `getAnnounced` gives only the topics that matched the filters
    this.matchesOnly = false;
    this.filters = NO_FILTERS;
    this.toastsOn = false;
    // Whether to search for more posts on the watched topics, and for replies to theirs
    this.searchOn = false;
    this.repliesOn = false;
    this.map = {};
    // The stored text `map` was last read from
    this.mapText = null;
    // The same for the muted topics
    this.muteStore = null;
    this.mutes = {};
    this.mutesText = null;
    // The watches that `_keepApart` ended, by topic id, for as long as the mute is in force
    this.endedWatches = new Map();
    // What isn't saved yet while Undo is offered: posts marked seen, `{ selection, atIso }`, or
    // announced topics dismissed, `{ announced }`
    this.holds = [];
    // The authors of listed posts still to be checked (DIDs), and whether that is going on
    this.authorsToCheck = new Set();
    this.checkingAuthors = false;
    this.poller = null;
    // Holds the next catch-up with other tabs
    this.timeouts = null;
    // Settles once the first remote sync is over
    this.synced = null;
    // Whether `startSync` was called, and whether the mutes' sync has begun
    this.syncStarted = false;
    this.mutesSyncStarted = false;
    // Whether the alert step is running, and whether to run it (again)
    this.alerting = false;
    this.alertWanted = false;
    // When this page last became visible (ms)
    this.visibleSince = -Infinity;
    // `startedAt` of the last round whose watched topics this tab finished
    this.finishedRoundAt = null;
    // Topics first seen after this are new for the current visit (ISO), or null
    this.visitBoundary = null;
    // The stored topics, mutes, trends and announced topics as of the last `notify`
    this.notifiedTexts = [];
    // What `_read` and `_remembered` last worked out, reused until storage changes
    this.parsed = new Map();
    this.remembered = null;
    // What `onFeedRead` and `onTrendsRead` were given
    this.feedListeners = new Set();
    this.trendsListeners = new Set();
  }

  /**
   * Load the watched and muted topics and, when enabled, start polling.
   * @param {object} options
   * @param {import('../watch/RecordStore.js').RecordStore} options.store with `topicAdapter`
   * @param {import('../watch/RecordStore.js').RecordStore} options.muteStore with `muteAdapter`
   * @param {object} options.source from `createTopicSource`
   * @param {boolean} options.enabled
   * @param {boolean} options.alertsOn whether to alert about new trending topics
   * @param {boolean} [options.matchesOnly] whether `getAnnounced` gives only those that matched the
   *   filters, as the others are shown elsewhere
   * @param {{keywords: string[], categories: string[]}} options.filters
   * @param {boolean} options.toastsOn
   * @param {boolean} [options.searchOn] whether to search for posts that quote a watched topic's
   *   posts or share its links
   * @param {boolean} [options.repliesOn] whether to search for replies to a watched topic's posts
   * @param {() => {enabled: boolean, alertsOn: boolean, filters: object, toastsOn: boolean,
   *   matchesOnly?: boolean, searchOn?: boolean, repliesOn?: boolean}} options.getSettings the same settings as stored
   *   now, which another tab may have saved
   * @param {() => string[]} [options.getTagReads] the ids of the topics to read for tags after the
   *   watched ones, in order (see `TopicPoller`); none while nothing is collected
   * @param {() => boolean} [options.areTagsOn] whether every trending topic is read for tags, not
   *   only muted ones, by the settings as stored now
   * @param {(toasts: object[]) => void} options.showToasts
   * @param {() => void} options.notify dispatches TOPICS_CHANGED_EVENT
   * @param {(key: string, fallback: any) => any} options.getValue GM_getValue
   * @param {(key: string, value: string) => void} options.setValue GM_setValue
   * @param {object} [options.timers]
   * @param {() => number} [options.now]
   * @param {object} [options.visibility]
   */
  init({
    store,
    muteStore,
    source,
    enabled,
    alertsOn,
    matchesOnly = false,
    filters,
    toastsOn,
    searchOn = false,
    repliesOn = false,
    getSettings,
    getTagReads = () => [],
    areTagsOn = () => false,
    showToasts,
    notify,
    getValue,
    setValue,
    timers = REAL_TIMERS,
    now = timers.now,
    visibility = REAL_VISIBILITY,
  }) {
    this.store = store;
    this.muteStore = muteStore;
    this.source = source;
    this.getSettings = getSettings;
    this.showToasts = showToasts;
    this.notify = notify;
    this.getValue = getValue;
    this.setValue = setValue;
    this.now = now;
    this.timers = timers;
    this.visibility = visibility;
    // Kept in memory only: a duplicated tab would copy sessionStorage
    const tab = { getValue, setValue, timers, tabId: Math.random().toString(36).slice(2) };
    this.matchesClaim = createTabClaim({ ...tab, key: MATCHES_CLAIM_GM_KEY });
    this.alertClaim = createTabClaim({ ...tab, key: ALERT_CLAIM_GM_KEY });
    this._refresh();
    this.notifiedTexts = this._storedTexts();
    this.visitBoundary = this._nextVisitBoundary();
    this.timeouts = new PollerTimeouts(timers);
    this.roundClaim = createRoundClaim(tab);
    this.visibleSince = now();
    // Other tabs may have read trends and topics while this one was hidden
    visibility.onChange(() => {
      // An alert that waits for a round starts over once the page is back
      this.timeouts.wakeAll();
      if (visibility.isHidden()) {
        this.timeouts.unschedule();
        return;
      }
      this.visibleSince = this.now();
      this._loadSettings();
      this._refresh();
      this._changed();
      this._showMatches();
      this._alert();
      this._scheduleCatchUp();
    });
    this.poller = new TopicPoller({
      source,
      getTopics: () => this._liveTopics(),
      getDueIds: () => new Set(this._canReport() ? this._dueTopics().map((r) => r.topicId) : []),
      getTagReads: () => {
        const topicIds = getTagReads();
        // Topics may have been turned off in another tab since the last read
        if (topicIds.length > 0) this._loadSettings();
        return this.enabled ? topicIds : [];
      },
      needsTrends: () => areTagsOn() && this.getTrends().length === 0,
      onTrends: (trends) => this._handleTrends(trends),
      onFeed: (topicId, result) => this._handleFeed(topicId, result),
      onTagFeed: (topicId, result) => this._handleTagFeed(topicId, result),
      onWatchedDone: () => this._handleRoundDone(),
      getSearchOptions: () => {
        this._loadSettings();
        return {
          search: this.enabled && this.searchOn,
          replies: this.enabled && this.repliesOn,
        };
      },
      onFound: (topicId, result) => this._handleFound(topicId, result),
      onStatus: (status) => this._handleStatus(status),
      claim: this.roundClaim,
      timers,
      visibility,
    });
    this.applyConfig({ enabled, alertsOn, matchesOnly, filters, toastsOn, searchOn, repliesOn });
    if (!visibility.isHidden()) this._scheduleCatchUp();
  }

  /** Apply settings loaded or saved by this tab, starting or stopping the checks. */
  applyConfig(settings) {
    this.tabEnabled = Boolean(settings.enabled);
    this._applySettings(settings);
    this._showMatches();
    this._alert();
  }

  /**
   * Merge the remote topics and mutes into local storage. Alerts wait for this, so that posts
   * another device has reported aren't reported again, nor topics announced that it has muted.
   * While topics are off nothing can be muted, so the mutes wait until topics are turned on.
   */
  startSync() {
    this.syncStarted = true;
    this._addSync(this.store);
    if (this.enabled) this._syncMutes();
    return this.synced;
  }

  // Queries

  isEnabled() {
    return this.enabled;
  }

  /**
   * Whether posts can be read, and how: `loginFailed` if a login is set up but doesn't work,
   * `public` if none is set up.
   * @returns {'ok' | 'loginFailed' | 'public'}
   */
  status() {
    if (this.source.mode === 'public') return 'public';
    return this._trending().status === 'loginFailed' ? 'loginFailed' : 'ok';
  }

  /** The options for every `topicRecords` and `topicCopy` helper that reads posts. */
  postOptions() {
    return { includeUnfiltered: this.source.mode === 'public' };
  }

  isWatched(topicId) {
    return isLiveTopic(this._topic(topicId));
  }

  /**
   * The watched topics in display order, with the posts of `holdSeen` seen. For the page only: what
   * is saved must come from `map`.
   * @returns {object[]} TopicWatch[]
   */
  getTopics() {
    this._refresh();
    const shown = this.holds.reduce(
      (map, { seenUris, atIso }) => (seenUris ? this._withSeen(map, seenUris, atIso) : map),
      this.map
    );
    return sortTopics(shown, this.postOptions());
  }

  isMuted(topicId) {
    return isMuted(this._mute(topicId));
  }

  /** @returns {object[]} the muted topics (TopicMute[]), newest first */
  getMutes() {
    this._refresh();
    return liveMutes(this.mutes);
  }

  /** @returns {object[]} Trend[] by rank, as last read by any tab */
  getTrends() {
    return this._trending().trends;
  }

  /**
   * The new trending topics announced in the last 24 hours, by any tab, that the reader hasn't
   * looked at, dismissed, watched or muted since. None while alerts for new topics are off. With
   * `matchesOnly` the others are left out here, but stay stored for when that is off.
   * @param {Set<string>} [keptIds] topics to give also if they are watched
   * @returns {object[]} as from `currentAnnounced`
   */
  getAnnounced(keptIds = new Set()) {
    if (!this.enabled || !this.alertsOn) return [];
    this._refresh();
    const held = this.holds.flatMap(({ announced }) => announced ?? []);
    const excluded = [...this._unwantedIds()].filter(
      (id) => !keptIds.has(id) || this.isMuted(id) || this.isDismissed(id)
    );
    const listed = withoutEntries(this._storedAnnounced(new Set(excluded)), held);
    return this.matchesOnly ? listed.filter((t) => t.isMatch) : listed;
  }

  /**
   * Whether a topic first appeared after the last opening of the trending list before this
   * visit. The topics on the first list ever read aren't new.
   * @param {string} topicId
   * @returns {boolean}
   */
  isNewSinceOpened(topicId) {
    const { ids, firstMs } = this._remembered();
    const seenMs = Date.parse(ids[topicId]?.firstSeenAt);
    return seenMs > firstMs && !(seenMs <= Date.parse(this.visitBoundary));
  }

  /**
   * What a trending topic was called before, if that was something else in the last hours.
   * @param {{topicId: string, name: string}} trend
   * @returns {string} '' if there is none
   */
  earlierName(trend) {
    return earlierNameOf(this._read(MEMORY_GM_KEY)?.names, trend, this.now());
  }

  /**
   * Call `cb(topicId, { status, facts, partial })` after each read of a topic's feed by this tab,
   * watched or for tags.
   * @param {(topicId: string, result: {status: 'ok' | 'gone', facts: object[],
   *   partial: boolean}) => void} cb
   * @returns {() => void} unsubscribes
   */
  onFeedRead(cb) {
    this.feedListeners.add(cb);
    return () => this.feedListeners.delete(cb);
  }

  /**
   * Call `cb(trends)` after each read of the trends by this tab, before it reads any topic.
   * @param {(trends: object[]) => void} cb
   * @returns {() => void} unsubscribes
   */
  onTrendsRead(cb) {
    this.trendsListeners.add(cb);
    return () => this.trendsListeners.delete(cb);
  }

  // Actions

  /**
   * Start watching a topic and check it right away. If it is muted, that ends.
   * @param {object} trend Trend
   * @returns {{ok: true} | {ok: false, reason: 'limit' | 'disabled'}}
   */
  watch(trend) {
    this._loadSettings();
    if (!this.enabled) return { ok: false, reason: 'disabled' };
    const { topicId } = trend;
    this._refresh();
    if (this.isWatched(topicId)) return { ok: true };
    if (!canAddTopic(this.map)) return { ok: false, reason: 'limit' };
    const mute = this._mute(topicId);
    const watchedAt = this._isoAfter(this._topic(topicId)?.removedAt, mute?.mutedAt);
    if (isMuted(mute)) this._saveMute(removeMute(mute, watchedAt));
    // Merged with the tombstone, not put in its place, so the record remembers the removal
    this.map = mergeTopicMaps(this.map, { [topicId]: createTopicWatch(trend, watchedAt) });
    this._commit();
    this.poller
      .checkNow(topicId)
      .catch((error) => console.warn('Topic check failed:', topicId, error));
    return { ok: true };
  }

  /**
   * Stop watching a topic (leaves a tombstone so the removal syncs).
   * @returns {(() => boolean)|undefined} brings the watch back with its posts, and tells whether the
   *   topic is watched then: not if it was muted meanwhile or there is no room. Undefined if it
   *   wasn't watched
   */
  unwatch(topicId) {
    this._refresh();
    const record = this._topic(topicId);
    if (!isLiveTopic(record)) return undefined;
    // Not before the watch began, or the merge would keep the watch
    const removedMs = Math.max(this.now(), Date.parse(record.watchedAt));
    this._setTopic(removeTopicWatch(record, new Date(removedMs).toISOString()));
    return () => {
      this._refresh();
      if (this.isWatched(topicId)) return true;
      if (this.isMuted(topicId) || !canAddTopic(this.map)) return false;
      this._restoreTopic(record, removedMs);
      this._changed();
      return true;
    };
  }

  /**
   * Mute a topic. If it is watched, that ends.
   * @param {object} trend Trend
   * @returns {{ok: true, isNew: boolean, undo: () => boolean} |
   *   {ok: false, reason: 'limit' | 'disabled'}} `isNew` is false if the topic was muted already.
   *   `undo` removes the mute and brings back the watch it ended, with its posts. It does nothing
   *   and returns false if the mute was removed meanwhile, or isn't new.
   */
  mute(trend) {
    this._loadSettings();
    if (!this.enabled) return { ok: false, reason: 'disabled' };
    const { topicId } = trend;
    this._refresh();
    if (this.isMuted(topicId)) return { ok: true, isNew: false, undo: () => false };
    if (!canAddMute(this.mutes)) return { ok: false, reason: 'limit' };
    const topic = this._topic(topicId);
    const watched = isLiveTopic(topic) ? topic : null;
    const mutedAt = this._isoAfter(this._mute(topicId)?.removedAt, watched?.watchedAt);
    if (watched) this._saveTopic(removeTopicWatch(watched, mutedAt));
    // Merged with the tombstone, as in `watch`
    this._saveMutes(mergeMuteMaps(this.mutes, { [topicId]: createMute(trend, mutedAt) }));
    this._changed();
    return { ok: true, isNew: true, undo: () => this._undoMute(topicId, mutedAt, watched) };
  }

  /** Unmute a topic (leaves a tombstone so the removal syncs). */
  unmute(topicId) {
    this._refresh();
    const mute = this._mute(topicId);
    if (!isMuted(mute)) return;
    this._saveMute(removeMute(mute, this._nowIso()));
    this._changed();
  }

  /**
   * Read what `getTagReads` lists right away, not at the next round. For the tab in which badges
   * are turned on or a topic is muted, once `getTagReads` can answer.
   * @param {string[]} [anewIds] topics just muted: read also if the running round has read them
   */
  readTagsNow(anewIds = []) {
    this._loadSettings();
    if (!this.enabled) return;
    this.poller
      .readTagsNow(anewIds)
      .catch((error) => console.warn('Reading for tags failed:', error));
  }

  /**
   * Mark the posts now listed for a topic as seen, in every watched topic that has them. Those by
   * accounts muted or blocked since they were found disappear once that is known.
   * @param {string} topicId
   * @param {Iterable<string>} uris
   */
  markListed(topicId, uris) {
    this._refresh();
    const record = this._topic(topicId);
    if (!isLiveTopic(record)) return;
    const listed = new Set(uris);
    const marked = this._withSeen(this.map, listed, this._nowIso());
    if (marked !== this.map) {
      this._saveTopics(marked);
      this._changed();
    }
    this._checkListedAuthors(authorsOf(record.posts.filter((p) => listed.has(p.uri)))).catch(
      (error) => console.warn('Checking the authors of listed posts failed:', error)
    );
  }

  /**
   * Show posts as seen, in every watched topic that has them, while Undo is offered. Nothing is
   * saved until `commit`, which saves before it returns, so that it works while the page is being
   * left.
   * @param {Map<string, Set<string>>} selection topic id -> post URIs
   * @returns {{commit: () => void, cancel: () => void, pending: object}} only the first call of
   *   either counts; `pending` is what is held, for `applyPending` in any tab
   */
  holdSeen(selection) {
    const seenUris = new Set([...selection.values()].flatMap((uris) => [...uris]));
    const hold = this._hold({ seenUris, atIso: this._nowIso() }, () => this._saveSeen(seenUris));
    return { ...hold, pending: { topics: [...seenUris] } };
  }

  /**
   * Leave announced topics out of `getAnnounced` while Undo is offered, saving as `holdSeen` does.
   * Only what is announced now is covered: a topic announced again later is shown.
   * @param {Set<string>} topicIds
   * @returns {{commit: () => void, cancel: () => void, pending: object}} as for `holdSeen`
   */
  holdAnnounced(topicIds) {
    const announced = this._storedAnnounced().filter((t) => topicIds.has(t.topicId));
    const hold = this._hold({ announced }, () => this._dropAnnounced(announced));
    return {
      ...hold,
      pending: { announced: announced.map(({ topicId, at }) => ({ topicId, at })) },
    };
  }

  /**
   * Save what holds covered, also those of a tab that is gone.
   * @param {{topics: string[], announced: {topicId: string, at: string}[]}} pending from the
   *   `pending` of the holds
   */
  applyPending({ topics, announced }) {
    const wasSeen = this._saveSeen(new Set(topics));
    const wasDropped = this._dropAnnounced(announced);
    if (wasSeen || wasDropped) this._changed();
  }

  /**
   * Drop the announced topics.
   * @param {Set<string>} [topicIds] only these
   */
  dismissAnnounced(topicIds = null) {
    const entries = this._storedAnnounced().filter((t) => !topicIds || topicIds.has(t.topicId));
    if (this._dropAnnounced(entries)) this._changed();
  }

  /** Whether the reader has dismissed a topic that trends, or did in the last 7 days. */
  isDismissed(topicId) {
    return this._dismissedIds().includes(topicId);
  }

  /**
   * Take a topic out of the topics bar and the announced topics as long as it trends. It isn't
   * muted, and a watch on it goes on.
   * @param {string} topicId
   */
  dismissTopic(topicId) {
    this._write(DISMISSED_GM_KEY, addDismissed(this._read(DISMISSED_GM_KEY), topicId, this.now()));
    this._dropAnnounced(this._storedAnnounced().filter((t) => t.topicId === topicId));
    this._changed();
  }

  /** Drop the announced topics that are watched or muted: ending that later is no news of them. */
  settleAnnounced() {
    this.dismissAnnounced(this._unwantedIds());
  }

  /**
   * Note that the trending list was opened, fixing what is new for this visit. Going back to it
   * soon after leaving, which can reload the page, continues the visit. The announced topics are
   * on that list, so they are news no longer.
   */
  trendsOpened() {
    this.visitBoundary = this._nextVisitBoundary();
    const { listedAt } = this._read(OPENED_GM_KEY) ?? {};
    const visit = { boundary: this.visitBoundary, lastOpenedAt: this._nowIso(), listedAt };
    this._write(OPENED_GM_KEY, visit);
    this.dismissAnnounced();
  }

  /**
   * Note that the reader has seen these topics in the list of the topics bar: they are new no longer,
   * and neither are those that first appeared before the latest of them. The announced ones are news
   * no longer either, now or with a later digest, except for the matches.
   * @param {string[]} topicIds
   */
  topicsListed(topicIds) {
    const { ids } = this._remembered();
    const at = topicIds.reduce((latest, id) => laterOf(latest, ids[id]?.firstSeenAt), null);
    if (at) {
      const visit = this._read(OPENED_GM_KEY);
      this.visitBoundary = laterOf(this.visitBoundary, at);
      // The time of the topics, not now: others may have come since the list was drawn
      this._write(OPENED_GM_KEY, {
        boundary: laterOf(visit?.boundary, at),
        lastOpenedAt: laterOf(visit?.lastOpenedAt, at),
        listedAt: laterOf(visit?.listedAt, at),
      });
    }
    const listed = new Set(topicIds);
    this._dropAnnounced(this._storedAnnounced().filter((t) => listed.has(t.topicId) && !t.isMatch));
    this._changed();
  }

  /** Whether the list of the topics bar has shown a topic, or one that first appeared after it. */
  _wasListed(topicId) {
    const { ids } = this._remembered();
    const listedMs = Date.parse(this._read(OPENED_GM_KEY)?.listedAt);
    return Date.parse(ids[topicId]?.firstSeenAt) <= listedMs;
  }

  // Poller callbacks. They can still come after topics are turned off, here or in another tab,
  // and do nothing then.

  /** Called before each round's claim, so topics turned off elsewhere stop the round here. */
  _handleStatus(status) {
    this._loadSettings();
    const trending = this._trending();
    if (!this.enabled || trending.status === status) return;
    this._write(TRENDING_GM_KEY, { ...trending, status });
    this._changed();
  }

  _handleTrends(trends) {
    this._loadSettings();
    if (!this.enabled) return;
    this._write(TRENDING_GM_KEY, { ...this._trending(), trends });
    this._tell(this.trendsListeners, trends);
    this._refresh();
    const trendingIds = new Set(trends.map((t) => t.topicId));
    const dismissed = noteDismissed(this._read(DISMISSED_GM_KEY), trendingIds, this.now());
    if (dismissed) this._write(DISMISSED_GM_KEY, dismissed);
    const { memory, matches } = noteTrends(this._read(MEMORY_GM_KEY), trends, {
      nowMs: this.now(),
      filters: this.filters,
      excludedIds: this._unwantedIds(),
      alertsOn: this.alertsOn,
    });
    // Stored first, so that matches found while the page is hidden are shown later
    if (memory) this._write(MEMORY_GM_KEY, holdMatches(memory, matches, this.now()));
    this._markLateMatches(trends);
    this._changed();
    this._showMatches();
  }

  _handleFeed(topicId, { status, posts, hiddenAuthors, facts, partial }) {
    this._loadSettings();
    if (!this.enabled) return;
    this._tell(this.feedListeners, topicId, { status, facts, partial });
    this._refresh();
    this._noteMuteRead(topicId, { facts, partial });
    const record = this._topic(topicId);
    if (!isLiveTopic(record)) return;
    const nowMs = this.now();
    this._setTopic(
      status === 'gone'
        ? endTopic(record, nowMs)
        : applyTopicFeed(record, posts, nowMs, { hiddenAuthors, partial })
    );
  }

  /** A search found posts for a watched topic. They aren't in its feed, so no listener hears. */
  _handleFound(topicId, { posts, hiddenAuthors, searchedAt }) {
    this._loadSettings();
    if (!this.enabled) return;
    this._refresh();
    const record = this._topic(topicId);
    if (!isLiveTopic(record)) return;
    const applied = applyFoundPosts(record, posts, this.now(), { hiddenAuthors, searchedAt });
    // Most pages of a search bring nothing new, and saving writes every topic
    if (applied !== record) this._setTopic(applied);
  }

  /** A topic that isn't watched was read for tags. */
  _handleTagFeed(topicId, { status, facts, partial }) {
    this._loadSettings();
    if (!this.enabled) return;
    this._tell(this.feedListeners, topicId, { status, facts, partial });
    this._refresh();
    this._noteMuteRead(topicId, { facts, partial });
  }

  /** If the topic is muted, note what a read of its feed found, which can end the mute. */
  _noteMuteRead(topicId, { facts, partial }) {
    const before = this._mute(topicId);
    const after = noteMuteRead(before, facts, this.now(), { partial });
    if (after === before) return;
    this._saveMute(after);
    this._changed();
  }

  /** The round is through with the watched topics. Tag reads, which may follow, delay no alert. */
  _handleRoundDone() {
    const digest = this._newTopicsDigest();
    // An hour without new topics ends here, after a round, and not in the other alert steps:
    // topics that the next round finds would have to wait for another hour
    if (digest && digest.topics.length === 0) this._write(MEMORY_GM_KEY, digest.memory);
    this.finishedRoundAt = this.roundClaim.lastStartedAt();
    this.timeouts.wakeAll();
    this._alert();
  }

  /** Announce the matches being held, if this is a moment for it and no other tab does. */
  _showMatches() {
    this._takeMatches()
      .then((matches) => {
        if (matches.length > 0 && this.toastsOn) this.showToasts(matchToasts(matches, this.now()));
      })
      .catch((error) => console.warn('Topic match alerts failed:', error));
  }

  /** @returns {Promise<object[]>} Trend[] this tab must announce now */
  async _takeMatches() {
    // The first sync may bring topics watched elsewhere
    await this._firstSync();
    const take = () => {
      if (!this._canReport() || !this.alertsOn) return null;
      const before = this._read(MEMORY_GM_KEY);
      this._refresh();
      const excludedIds = this._unwantedIds();
      const taken = takeHeldMatches(before, { nowMs: this.now(), excludedIds });
      return taken.memory === before ? null : taken;
    };
    // Two windows can become visible at the same moment
    if (!take() || !(await this.matchesClaim.take())) return [];
    const taken = take();
    if (!taken) return [];
    this._write(MEMORY_GM_KEY, taken.memory);
    this._announce(taken.matches.map((trend) => ({ ...trend, isMatch: true })));
    return taken.matches;
  }

  /**
   * Report what is due, if anything: one toast for watched topics and the hourly one for new
   * topics. With toasts off the same is done, but for showing them: the notification bar lists what
   * was reported. Asked for after a round, when the page becomes visible and every minute, so that a
   * short visit gets them too, and a digest held back comes once it may. One run at a time; asked
   * for during one, it runs again after it.
   */
  async _alert() {
    this.alertWanted = true;
    if (this.alerting) return;
    this.alerting = true;
    try {
      while (this.alertWanted) {
        this.alertWanted = false;
        await this._reportDue();
      }
    } catch (error) {
      console.warn('Topic alerts failed:', error);
    } finally {
      this.alerting = false;
    }
  }

  async _reportDue() {
    const askedMs = this.now();
    // It may bring posts that another device has reported. If it fails, that is reported where it
    // was started, and the alerts go out without it.
    await this._firstSync();
    if (!this._isAnythingDue()) return;
    await this._waitForRound(askedMs);
    if (!this._isAnythingDue() || !(await this.alertClaim.take())) return;
    const toasts = [await this._takeTopicDigest(), this._takeNewTopicsDigest()].filter(Boolean);
    if (toasts.length > 0 && this.toastsOn) this.showToasts(toasts);
  }

  /**
   * Wait for a round that is due or running, in any tab, to finish: an alert without what it finds
   * would hold that back until the topic is due again, in 1 to 3 hours. Ends 25 seconds after
   * `sinceMs` at the latest, so that a short visit during a long round still brings
   * something, and at once if the page is hidden.
   */
  async _waitForRound(sinceMs) {
    while (this._canReport()) {
      const nowMs = this.now();
      const untilMs = Math.min(this._roundExpectedUntil(), sinceMs + ROUND_WAIT_MS);
      // Before `sinceMs` only if the clock was set back
      if (nowMs >= untilMs || nowMs < sinceMs) return;
      await this.timeouts.sleep(untilMs - nowMs);
    }
  }

  /**
   * Until when to expect more from the present round (ms). Tabs share only when a round began, so
   * one in another tab, or one that can't begin, counts for 25 seconds.
   */
  _roundExpectedUntil() {
    const startedAt = this.roundClaim.lastStartedAt();
    const dueAt = startedAt === null ? -Infinity : startedAt + ROUND_INTERVAL_MS;
    if (this.now() >= dueAt) return Math.max(dueAt, this.visibleSince) + ROUND_WAIT_MS;
    return startedAt === this.finishedRoundAt ? -Infinity : startedAt + ROUND_WAIT_MS;
  }

  _isAnythingDue() {
    if (!this._canReport()) return false;
    this._refresh();
    return this._topicsToAlert().length > 0 || this._newTopicsDigest()?.topics.length > 0;
  }

  /** Whether this tab may report what is due: another one may have taken over the alerts. */
  _mayAlert() {
    return this._canReport() && this.alertClaim.isMine();
  }

  /** @returns {Promise<object|null>} the toast for the due topics, now marked reported */
  async _takeTopicDigest() {
    const due = await this._checkedDueTopics();
    const options = this.postOptions();
    const toast = topicDigestToast(due, this.now(), options);
    if (!toast) return null;
    const nowIso = this._nowIso();
    this.map = { ...this.map };
    for (const record of due) {
      const uris = unreported(record, options).map((p) => p.uri);
      this.map[record.topicId] = markReported(record, nowIso, { ...options, uris });
    }
    this._commit();
    this.store
      .pushPending()
      .catch((error) => console.warn('Failed to push reported topics:', error));
    return toast;
  }

  /**
   * The topics a digest should cover now, once their synced copies have been read and none of
   * their unreported posts is by an account now muted or blocked. While this waits, rounds and
   * other tabs can change what is due, so it starts over until nothing is left to check.
   * @returns {Promise<object[]>} TopicWatch[], none if this tab may not alert or a check fails
   */
  async _checkedDueTopics() {
    const options = this.postOptions();
    const pulled = new Set();
    const checked = new Set();
    for (;;) {
      if (!this._mayAlert()) return [];
      if (this._refresh()) this._changed();
      const due = this._topicsToAlert();
      const toPull = due.map((r) => r.topicId).filter((id) => !pulled.has(id));
      const authors = authorsOf(due.flatMap((r) => unreported(r, options)));
      const toCheck = authors.filter((did) => !checked.has(did));
      if (toPull.length > 0) {
        // Another device may have reported these posts since the last sync
        await this.store.pull(toPull);
        toPull.forEach((id) => pulled.add(id));
      } else if (toCheck.length > 0) {
        try {
          await this._hidePostsByHidden(toCheck);
        } catch (error) {
          console.warn("Topic digest put off: its posts' authors can't be checked:", error);
          return [];
        }
        toCheck.forEach((did) => checked.add(did));
      } else {
        return due;
      }
    }
  }

  /**
   * Flag the stored posts of those of these authors who are now muted or blocked. Bluesky leaves
   * their posts out of feeds, so a round doesn't show whose earlier posts to hide.
   * @param {string[]} dids
   */
  async _hidePostsByHidden(dids) {
    if (dids.length === 0 || !this.enabled) return;
    const hidden = await this.poller.hiddenAuthors(dids);
    if (hidden.length === 0 || !this.enabled) return;
    this._refresh();
    const nowIso = this._nowIso();
    const changed = this._liveTopics()
      .map((record) => [record, hidePostsBy(record, hidden, nowIso)])
      .filter(([before, after]) => after !== before)
      .map(([, after]) => [after.topicId, after]);
    if (changed.length === 0) return;
    this.map = { ...this.map, ...Object.fromEntries(changed) };
    this._commit();
  }

  /**
   * `_hidePostsByHidden`, one call at a time: those of posts read one after the other while it runs
   * are checked together after it. The source remembers the answers for 10 minutes.
   */
  async _checkListedAuthors(dids) {
    dids.forEach((did) => this.authorsToCheck.add(did));
    if (this.checkingAuthors) return;
    this.checkingAuthors = true;
    try {
      while (this.authorsToCheck.size > 0) {
        const next = [...this.authorsToCheck];
        this.authorsToCheck.clear();
        await this._hidePostsByHidden(next);
      }
    } finally {
      this.checkingAuthors = false;
    }
  }

  /** @returns {object|null} the hourly toast for new topics, if its time has come */
  _takeNewTopicsDigest() {
    if (!this._mayAlert()) return null;
    const digest = this._newTopicsDigest();
    if (!digest || digest.topics.length === 0) return null;
    this._write(MEMORY_GM_KEY, digest.memory);
    this._announce(digest.topics.filter((t) => t.isMatch || !this._wasListed(t.topicId)));
    return newTopicsToast(digest.topics, this.now());
  }

  /** The announced topics as stored now, those held for Undo included. */
  _storedAnnounced(excludedIds) {
    return currentAnnounced(this._read(ANNOUNCED_GM_KEY), this.now(), excludedIds);
  }

  /**
   * Remove entries from the stored announced topics, without telling the page.
   * @returns {boolean} whether any were there
   */
  _dropAnnounced(entries) {
    const before = this._storedAnnounced();
    const after = withoutEntries(before, entries);
    if (after.length === before.length) return false;
    this._write(ANNOUNCED_GM_KEY, announcedList(after));
    return true;
  }

  /** Mark the announced topics that match the filters now. */
  _markLateMatches(trends) {
    if (!this.alertsOn) return;
    const matching = trends.filter((trend) => matchesFilters(trend, this.filters));
    const matchIds = new Set(matching.map((t) => t.topicId));
    const marked = markMatches(this._storedAnnounced(), matchIds);
    if (marked) this._write(ANNOUNCED_GM_KEY, announcedList(marked));
  }

  /** Add new topics to the announced ones. */
  _announce(trends) {
    if (trends.length === 0) return;
    this._write(ANNOUNCED_GM_KEY, addAnnounced(this._read(ANNOUNCED_GM_KEY), trends, this.now()));
    this._changed();
  }

  /**
   * The hourly digest of new topics that could be taken now.
   * @returns {{memory: object, topics: object[]}|null} null if the hour isn't over
   */
  _newTopicsDigest() {
    const before = this._read(MEMORY_GM_KEY);
    if (!before || !this._canReport() || !this.alertsOn) return null;
    // A topic may have been muted in another tab while this one waited to alert
    this._refresh();
    const digest = takeHourlyDigest(before, this.now(), this._unwantedIds());
    return digest.memory === before ? null : digest;
  }

  // Internals

  /**
   * Wait until the first remote sync has settled, also that of the mutes if it begins meanwhile.
   * `init` comes just before `startSync`.
   */
  async _firstSync() {
    await Promise.resolve();
    let synced;
    do {
      synced = this.synced;
      await synced?.catch(() => {});
    } while (synced !== this.synced);
  }

  /** Sync a store. `synced` then waits for this too, and rejects if any sync has failed. */
  _addSync(store) {
    const sync = async () => {
      await store.syncRemote();
      this._refresh();
      // Something else may have picked up what the sync stored, without telling the page
      if (this._isPageBehind()) this._changed();
    };
    const syncs = [this.synced, sync()];
    // If one fails, the other is still waited for
    this.synced = Promise.allSettled(syncs).then(() => Promise.all(syncs));
  }

  /** Sync the mutes, once per page load. */
  _syncMutes() {
    if (this.mutesSyncStarted) return;
    this.mutesSyncStarted = true;
    this._addSync(this.muteStore);
  }

  /** Take on settings, starting or stopping the checks. */
  _applySettings({ enabled, alertsOn, matchesOnly, filters, toastsOn, searchOn, repliesOn }) {
    this.enabled = this.tabEnabled && Boolean(enabled);
    this.alertsOn = Boolean(alertsOn);
    this.matchesOnly = Boolean(matchesOnly);
    this.filters = filters ?? NO_FILTERS;
    this.toastsOn = Boolean(toastsOn);
    this.searchOn = Boolean(searchOn);
    this.repliesOn = Boolean(repliesOn);
    if (this.enabled && this.syncStarted && !this.mutesSyncStarted) {
      this._syncMutes();
      this.synced.catch((error) => console.warn('Syncing muted topics failed:', error));
    }
    if (this.enabled) this.poller.start();
    else this.poller.stop();
  }

  /**
   * Take on the settings as stored now. Tabs share what they remember about topics, so one with
   * old settings would lose alerts for the others. Topics turned on elsewhere stay off here if
   * this tab loaded with them off, as its page doesn't show them.
   */
  _loadSettings() {
    const wasEnabled = this.enabled;
    this._applySettings(this.getSettings());
    if (this.enabled !== wasEnabled) this._changed();
  }

  /** Once a minute while visible, pick up what other tabs read or changed. */
  _scheduleCatchUp() {
    this.timeouts.schedule(() => {
      this._loadSettings();
      this._refresh();
      if (this._isPageBehind()) this._changed();
      this._showMatches();
      // The end of a round's watched part covers all its topics in one toast
      if (!this.poller.watchedPartRunning) this._alert();
      this._scheduleCatchUp();
    }, CATCH_UP_MS);
  }

  _storedTexts() {
    const keys = [
      TOPIC_WATCHES_GM_KEY,
      TOPIC_MUTES_GM_KEY,
      TRENDING_GM_KEY,
      ANNOUNCED_GM_KEY,
      DISMISSED_GM_KEY,
    ];
    return keys.map((key) => this.getValue(key, null));
  }

  /** Whether what is stored has changed since the page was last told. */
  _isPageBehind() {
    return this._storedTexts().some((text, i) => text !== this.notifiedTexts[i]);
  }

  /** Call every listener; one that throws must not stop the others or the round. */
  _tell(listeners, ...args) {
    for (const listener of [...listeners]) {
      try {
        listener(...args);
      } catch (error) {
        console.warn('Topic listener failed:', error);
      }
    }
  }

  /** Tell the page that something changed. */
  _changed() {
    this.notifiedTexts = this._storedTexts();
    this.notify();
  }

  /** The boundary of a visit that begins or continues now (see `trendsOpened`). */
  _nextVisitBoundary() {
    const visit = this._read(OPENED_GM_KEY);
    const sinceMs = this.now() - Date.parse(visit?.lastOpenedAt);
    const continues = sinceMs >= 0 && sinceMs <= VISIT_GAP_MS;
    return (continues ? visit.boundary : visit?.lastOpenedAt) ?? null;
  }

  /**
   * Whether posts may be reported and new topics announced now, by the settings as stored now. In a
   * hidden page a toast would time out unseen. Whether there are toasts for it is `toastsOn`, which
   * this brings up to date.
   */
  _canReport() {
    this._loadSettings();
    return this.enabled && !this.visibility.isHidden();
  }

  /**
   * The topics a digest should cover now: none until 9 minutes after the last one, in any tab or on
   * any device whose alerts have reached this one.
   */
  _topicsToAlert() {
    const nowMs = this.now();
    const isRecent = ({ lastAlertAt }) => {
      const sinceMs = nowMs - Date.parse(lastAlertAt);
      // Before the alert only if a clock was set back, which must not silence every topic
      return sinceMs >= 0 && sinceMs < DIGEST_GAP_MS;
    };
    return this._liveTopics().some(isRecent) ? [] : this._dueTopics();
  }

  /** The topics that are due for an alert: if any is, also those due soon. */
  _dueTopics() {
    const nowMs = this.now();
    const options = this.postOptions();
    const topics = sortTopics(this.map, options);
    if (!topics.some((r) => isDue(r, nowMs, 0, options))) return [];
    return topics.filter((r) => isDue(r, nowMs, JOIN_MS, options));
  }

  /** The record of a topic, or undefined. */
  _topic(topicId) {
    return Object.hasOwn(this.map, topicId) ? this.map[topicId] : undefined;
  }

  /** The mute of a topic, which may be a tombstone, or undefined. */
  _mute(topicId) {
    return Object.hasOwn(this.mutes, topicId) ? this.mutes[topicId] : undefined;
  }

  /**
   * Apply a change to what the page sees until its handle's `commit`, which runs `save` first, or
   * `cancel`.
   * @param {object} hold see `holds`
   * @param {() => void} save
   * @returns {{commit: () => void, cancel: () => void}} only the first call of either counts
   */
  _hold(hold, save) {
    this.holds = [...this.holds, hold];
    this._changed();
    const end = (before) => {
      if (!this.holds.includes(hold)) return;
      this.holds = this.holds.filter((h) => h !== hold);
      before?.();
      this._changed();
    };
    return { commit: () => end(save), cancel: () => end() };
  }

  /**
   * A topic map with some posts seen in all of its watched topics.
   * @param {object} map
   * @param {Set<string>} uris
   * @param {string} nowIso
   * @returns {object} the same map if nothing changed
   */
  _withSeen(map, uris, nowIso) {
    const changed = Object.values(map)
      .filter(isLiveTopic)
      .map((record) => [record, markPostsSeen(record, uris, nowIso)])
      .filter(([before, after]) => after !== before)
      .map(([, after]) => [after.topicId, after]);
    return changed.length === 0 ? map : { ...map, ...Object.fromEntries(changed) };
  }

  /**
   * Save posts as seen in every watched topic that has them, without telling the page.
   * @returns {boolean} whether any was unseen
   */
  _saveSeen(uris) {
    this._refresh();
    const marked = this._withSeen(this.map, uris, this._nowIso());
    if (marked === this.map) return false;
    this._saveTopics(marked);
    return true;
  }

  _liveTopics() {
    return Object.values(this.map).filter(isLiveTopic);
  }

  _dismissedIds() {
    return currentDismissed(this._read(DISMISSED_GM_KEY), this.now()).map((t) => t.topicId);
  }

  /** The topics that are never announced as new: those watched, muted or dismissed. */
  _unwantedIds() {
    const records = [...this._liveTopics(), ...liveMutes(this.mutes)];
    return new Set([...records.map((r) => r.topicId), ...this._dismissedIds()]);
  }

  _nowIso() {
    return new Date(this.now()).toISOString();
  }

  /**
   * Now, or just after the latest of these times if that is later. A merge keeps only a watch or
   * mute that began after the last removal, and of a topic both watched and muted, what began last.
   * @param {...(string|null|undefined)} times ISO
   * @returns {string} ISO
   */
  _isoAfter(...times) {
    const ms = Math.max(this.now(), ...times.map((time) => timeOf(time) + 1));
    return new Date(ms).toISOString();
  }

  /** See `mute`. `mutedAt` tells the mute to undo from a later one of the same topic. */
  _undoMute(topicId, mutedAt, watched) {
    this._refresh();
    const mute = this._mute(topicId);
    // A mute made after a removal remembers it. `mutedAt` itself can be later if another device
    // muted the topic too.
    if (!isMuted(mute) || timeOf(mute.clearedAt) >= timeOf(mutedAt)) return false;
    // One that a sync brought after the topic was muted. Read first: it goes with the mute.
    const ended = watched ?? this.endedWatches.get(topicId);
    this._saveMute(removeMute(mute, this._nowIso()));
    if (ended) this._restoreTopic(ended, timeOf(mute.mutedAt));
    this._changed();
    return true;
  }

  /** Watch a topic again as it was. `endedMs` is when that ended, if the record doesn't know. */
  _restoreTopic(ended, endedMs) {
    const { topicId } = ended;
    const lastMs = Math.max(timeOf(this._topic(topicId)?.removedAt), endedMs);
    const restored = {
      ...ended,
      // Just after the removal, or the merge would drop the record with its posts
      watchedAt: new Date(lastMs + 1).toISOString(),
      updatedAt: this._nowIso(),
    };
    this._saveTopics(mergeTopicMaps(this.map, { [topicId]: restored }));
  }

  _setTopic(record) {
    this._saveTopic(record);
    this._changed();
  }

  _commit() {
    this._saveTopics(this.map);
    this._changed();
  }

  // These save without telling the page, for changes that take more than one

  _saveTopic(record) {
    this._saveTopics({ ...this.map, [record.topicId]: record });
  }

  _saveTopics(map) {
    this.map = this.store.save(map);
    this.mapText = this.getValue(TOPIC_WATCHES_GM_KEY, null);
  }

  _saveMute(record) {
    this._saveMutes({ ...this.mutes, [record.topicId]: record });
  }

  _saveMutes(mutes) {
    this.mutes = this.muteStore.save(mutes);
    this.mutesText = this.getValue(TOPIC_MUTES_GM_KEY, null);
    this._forgetEndedWatches();
  }

  /** Drop the kept watches whose mute is gone, so that a later mute's `undo` can't use them. */
  _forgetEndedWatches() {
    for (const topicId of this.endedWatches.keys()) {
      if (!this.isMuted(topicId)) this.endedWatches.delete(topicId);
    }
  }

  /**
   * Pick up what other tabs or a sync stored since this tab last read it.
   * @returns {boolean} whether there was anything
   */
  _refresh() {
    // The records can be large, so they are merged only when the stored text has changed
    const text = this.getValue(TOPIC_WATCHES_GM_KEY, null);
    const mutesText = this.getValue(TOPIC_MUTES_GM_KEY, null);
    if (text === this.mapText && mutesText === this.mutesText) return false;
    if (text !== this.mapText) {
      this.mapText = text;
      this.map = mergeTopicMaps(this.store.load(), this.map);
    }
    if (mutesText !== this.mutesText) {
      this.mutesText = mutesText;
      this.mutes = mergeMuteMaps(this.muteStore.load(), this.mutes);
      this._forgetEndedWatches();
    }
    this._keepApart();
    return true;
  }

  /**
   * End the watch or the mute of each topic that has both, whichever began first. A sync can bring
   * that about, if one device watched the topic and another muted it. The end is the start of the
   * other, so that every device comes to the same result. If that is long ago, it is now: the
   * tombstone would be deleted before other devices, or even the remote table, have it.
   */
  _keepApart() {
    const isLongAgo = (time) => this.now() - timeOf(time) > TOPIC_TOMBSTONE_TTL_MS / 2;
    const endAt = (startedAt) => (isLongAgo(startedAt) ? this._nowIso() : startedAt);
    for (const mute of liveMutes(this.mutes)) {
      const topic = this._topic(mute.topicId);
      if (!isLiveTopic(topic)) continue;
      if (timeOf(mute.mutedAt) > timeOf(topic.watchedAt)) {
        this.endedWatches.set(mute.topicId, topic);
        this._saveTopic(removeTopicWatch(topic, endAt(mute.mutedAt)));
      } else {
        this._saveMute(removeMute(mute, endAt(topic.watchedAt)));
      }
    }
  }

  /** @returns {{version: number, trends: object[], status: string|undefined}} */
  _trending() {
    const stored = this._read(TRENDING_GM_KEY);
    const trends =
      stored?.version === TRENDING_VERSION && Array.isArray(stored.trends) ? stored.trends : [];
    return {
      version: TRENDING_VERSION,
      trends: trends.filter((t) => typeof t?.topicId === 'string'),
      status: stored?.status,
    };
  }

  /** The remembered topics by id, and when the first of them was seen (ms). */
  _remembered() {
    const memory = this._read(MEMORY_GM_KEY);
    if (!this.remembered || this.remembered.memory !== memory) {
      const ids = memory?.ids ?? {};
      const firstMs = Object.values(ids)
        .map((seen) => Date.parse(seen?.firstSeenAt))
        .reduce((first, ms) => (ms < first ? ms : first), Infinity);
      this.remembered = { memory, ids, firstMs };
    }
    return this.remembered;
  }

  /** Read JSON from GM storage, parsing it again only if it changed. Unreadable is null. */
  _read(key) {
    const text = this.getValue(key, null);
    const last = this.parsed.get(key);
    if (last && last.text === text) return last.value;
    let value = null;
    try {
      value = JSON.parse(text);
    } catch {
      // Treated as if nothing was stored
    }
    this.parsed.set(key, { text, value });
    return value;
  }

  _write(key, value) {
    this.setValue(key, JSON.stringify(value));
  }
}

/** The app singleton; main.js sets it up and the Watched tab reads it. */
export const topicService = new TopicService();
