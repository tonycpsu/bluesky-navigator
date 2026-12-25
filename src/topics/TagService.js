// The app-wide tag service: tells which trending topics a post belongs to, and why. It collects
// the posts the topics' feeds list, as the topic service reads them, and matches posts with them.
// It collects while badges are on or a topic is muted; with badges off, only the muted topics and
// the watched ones, whose posts aren't muted. Otherwise it holds no store, reads nothing and asks for nothing.
import { PollerTimeouts, REAL_TIMERS, REAL_VISIBILITY } from '../watch/pollerTools.js';
import { addListed, noteListed, pruneCollection } from './topicCollection.js';
import { buildTopicIndex, tagsForFacts, tagsForId } from './topicSignals.js';

/**
 * Dispatched on `document` when posts may have other tags, or other tags in muted topics, than
 * before, or badges or collecting go on or off.
 */
export const TAGS_CHANGED_EVENT = 'bsky-nav-tags-changed';

/**
 * How long after a read of a trending topic's feed it is due again. Rounds are 10 minutes apart, so
 * this makes it every 30 minutes; with 30 here it would often be 40.
 */
const READ_INTERVAL_MS = 25 * 60 * 1000;
/** The shortest time between two rebuilds of the index, once it has any posts. */
const REFRESH_GAP_MS = 10 * 1000;
/** The shortest time between two change events. */
const NOTIFY_GAP_MS = 500;
/** How long the setting and the mutes are reused while many posts are asked about. */
const SETTING_TTL_MS = 1000;
/** How often a visible tab looks whether another one changed the setting or the mutes. */
const SETTING_CHECK_MS = 60 * 1000;

const EMPTY_INDEX = buildTopicIndex([]);

/** Time left of `gapMs` since `lastMs`. A clock set back doesn't make it longer. */
function msLeft(gapMs, lastMs, nowMs) {
  return Math.min(gapMs, Math.max(0, lastMs + gapMs - nowMs));
}

export class TagService {
  constructor() {
    // The CollectionStore while collecting, else null
    this._store = null;
    // CollectedTopic by id, or null until the stored ones have been loaded
    this._topics = null;
    // Whether posts are to get badges, and the mutes in force by topic id, as last stored
    this._badgesOn = false;
    this._mutes = new Map();
    // The watched topics as of the last look, which matter only while something is muted
    this._watchedIds = new Set();
    // The topics just muted or watched, none of whose posts have been read since
    this._awaitedIds = new Set();
    // Whether posts are to get badges by the setting this tab loaded or saved
    this._tabEnabled = false;
    // Whether badges are on by that setting; posts may still get none, as that needs the topics too
    this._tabBadgesOn = false;
    this._index = EMPTY_INDEX;
    // Whether the store has changes this tab hasn't loaded
    this._isStale = false;
    // Whether the index lacks changes, and the timer and time of the rebuild
    this._needsRefresh = false;
    this._refreshId = null;
    this._refreshedAt = -Infinity;
    this._notifyId = null;
    this._notifiedAt = -Infinity;
    this._settingReadAt = -Infinity;
    // Work on the collection, one at a time
    this._queue = Promise.resolve();
    // The posts seen on Home by `actor/rkey`: `{ actor, rkey, uri, reason }`, with the URI (null if
    // not known) and the first tag's reason (null for no tag) as last worked out
    this._homePosts = new Map();
  }

  /**
   * Set the service up and, if enabled, load the collected topics and read those that are due.
   * @param {object} options
   * @param {() => import('./CollectionStore.js').CollectionStore} options.createStore called each
   *   time collecting begins, as a closed store can't be used again
   * @param {import('./PostFacts.js').PostFacts} options.facts
   * @param {import('./TopicService.js').TopicService} options.topics
   * @param {boolean} options.enabled whether posts get badges: both badges and trending topics are
   *   on
   * @param {boolean} options.badgesOn whether the setting for badges alone is on
   * @param {boolean} [options.topicsOn] whether the setting for trending topics alone is on
   * @param {object[]} [options.mutes] the muted topics (TopicMute[]), also while topics are off
   * @param {() => {enabled: boolean, badgesOn?: boolean, topicsOn?: boolean, mutes?: object[]}}
   *   options.getSettings the same as stored now, which another tab may have saved
   * @param {() => void} options.notify dispatches TAGS_CHANGED_EVENT
   * @param {object} [options.timers]
   * @param {() => number} [options.now]
   * @param {object} [options.visibility]
   */
  init({
    createStore,
    facts,
    topics,
    enabled,
    badgesOn,
    topicsOn,
    mutes,
    getSettings,
    notify,
    timers = REAL_TIMERS,
    now = timers.now,
    visibility = REAL_VISIBILITY,
  }) {
    this._createStore = createStore;
    this._facts = facts;
    this._topicService = topics;
    this._getSettings = getSettings;
    this._notify = notify;
    this._timers = timers;
    this._now = now;
    this._visibility = visibility;
    this._timeouts = new PollerTimeouts(timers);
    facts.onLearned(() => this._changed());
    topics.onFeedRead((topicId, result) => this._handleFeed(topicId, result));
    topics.onTrendsRead((trends) => this._handleTrends(trends));
    visibility.onChange(() => {
      if (visibility.isHidden()) {
        this._timeouts.unschedule();
        return;
      }
      this._checkSetting();
      if (this._needsRefresh) this._refreshSoon();
      this._scheduleSettingCheck();
    });
    this._tabEnabled = enabled;
    this._tabBadgesOn = badgesOn;
    this._follow({ enabled, topicsOn, mutes });
    // Muted or watched on an earlier page
    this._awaitedIds.clear();
    // The page before may have closed during the first read, and the next round can be minutes away.
    // Only topics not read lately are read, so page loads don't add up.
    if (this._store) this._readTagsNow();
    if (!visibility.isHidden()) this._scheduleSettingCheck();
  }

  /**
   * Apply the setting as saved by this tab. If that turns badges on, the topics are read right
   * away, once those collected before are loaded. If it turns badges off, what was collected is
   * deleted, except for the muted topics and, if there are any, the watched ones.
   * @param {{enabled: boolean, badgesOn: boolean, topicsOn?: boolean, mutes?: object[]}} settings
   *   as for `init`
   */
  applyConfig({ enabled, badgesOn, topicsOn, mutes }) {
    const isTurnedOff = this._tabBadgesOn && !badgesOn;
    // If muting goes on collecting, `_follow` deletes the rest
    if (isTurnedOff && !(topicsOn && mutes?.length > 0)) this._deleteCollection();
    this._tabBadgesOn = badgesOn;
    // If a post was asked about after the setting was saved, badges are on already
    const isTurnedOn = enabled && !(this._tabEnabled && this._badgesOn);
    this._tabEnabled = enabled;
    const newMutes = this._follow({ enabled, topicsOn, mutes });
    if (isTurnedOn || newMutes.length > 0) this._readTagsNow(newMutes);
  }

  /**
   * Take on what changed in the watched and muted topics. main.js calls it on TOPICS_CHANGED_EVENT.
   * A topic just muted is read right away. If another tab muted it, that tab has most likely read
   * it by then, and it isn't read again.
   */
  topicsChanged() {
    this._checkSetting();
    if (this._mutes.size === 0) return;
    // `muteInfoFor` gives no tags for posts in watched topics
    const before = this._watchedIds;
    this._watchedIds = this._storedWatchedIds();
    const added = [...this._watchedIds].filter((topicId) => !before.has(topicId));
    if (added.length === 0 && before.size === this._watchedIds.size) return;
    added.forEach((topicId) => this._awaitedIds.add(topicId));
    if (!this._badgesOn) this._collectAnew({ prune: true });
    this._changed();
  }

  /** Whether posts are collected, for badges or for muting, by the setting as stored now. */
  isCollecting() {
    return this._checkSetting();
  }

  /** Whether posts are to get badges, by the setting as stored now. */
  areBadgesOn() {
    return this._checkSetting() && this._badgesOn;
  }

  /**
   * Whether a collected topic lists the post.
   * @param {string} uri
   * @returns {boolean}
   */
  isListed(uri) {
    return this._index.listed.has(uri);
  }

  /**
   * The topics a post is in, as far as is known now; none while badges are off. If the post must be
   * looked up first, TAGS_CHANGED_EVENT follows once that is done: ask again then.
   * @param {{actor: string, rkey: string, home?: boolean}} post `actor` is the author's handle or
   *   DID, `rkey` the post's id; `home` if it is on a Home feed, to be counted. For a repost, give
   *   the reposted post.
   * @returns {object[]} Tag[], listed topics first, then by rank
   */
  tagsFor({ actor, rkey, home = false }) {
    if (!actor || !rkey) return [];
    if (!this._checkSetting(SETTING_TTL_MS) || !this._badgesOn) return [];
    const ref = { actor, rkey };
    const tags = this._findTags(ref);
    if (home) {
      const key = `${actor}/${rkey}`;
      if (!this._homePosts.has(key)) this._homePosts.set(key, { ...ref, uri: null, reason: null });
      this._updateHomePost(this._homePosts.get(key));
    }
    return tags;
  }

  /**
   * What muting needs to know of a post, whether or not badges are on: the muted topics it is in,
   * and whether it is in a watched one, as far as that has been read. As with `tagsFor`,
   * TAGS_CHANGED_EVENT follows if the post must be looked up first. It doesn't count the post.
   * @param {{actor: string, rkey: string}} post as for `tagsFor`
   * @returns {{tags: object[], isWatched: boolean}} `tags`: Tag[], in the order of `tagsFor`; none
   *   if the post is in a watched topic, which keeps it from being muted
   */
  muteInfoFor({ actor, rkey }) {
    // The first look is all this costs while nothing is muted
    if (this._mutes.size === 0 || !actor || !rkey || !this._checkSetting(SETTING_TTL_MS)) {
      return { tags: [], isWatched: false };
    }
    const tags = this._findTags({ actor, rkey });
    if (tags.some(({ topicId }) => this._topicService.isWatched(topicId))) {
      return { tags: [], isWatched: true };
    }
    return { tags: tags.filter(({ topicId }) => this._mutes.has(topicId)), isWatched: false };
  }

  /**
   * Take in posts another part of the script has read, which saves looking them up.
   * @param {object[]} postViews PostView[]
   */
  learn(postViews) {
    if (this._checkSetting(SETTING_TTL_MS)) this._facts.learn(postViews);
  }

  /**
   * How many of the posts seen on Home since the page opened are tagged now, and by which first
   * reason. Continued threads count as `thread`. A post whose facts were dropped to save space
   * keeps its group.
   * @returns {{posts: number, tagged: number, listed: number, thread: number, quote: number,
   *   link: number}}
   */
  counts() {
    const counts = { posts: 0, tagged: 0, listed: 0, thread: 0, quote: 0, link: 0 };
    if (!this._checkSetting(SETTING_TTL_MS) || !this._badgesOn) return counts;
    const counted = new Set();
    for (const [key, post] of this._homePosts) {
      this._updateHomePost(post);
      // One post can be linked by handle and by DID
      const id = post.uri ?? key;
      if (counted.has(id)) continue;
      counted.add(id);
      counts.posts++;
      if (!post.reason) continue;
      counts.tagged++;
      counts[post.reason === 'continues' ? 'thread' : post.reason]++;
    }
    return counts;
  }

  /**
   * @param {string} topicId
   * @returns {object|null} CollectedTopic; treat it as read-only
   */
  topic(topicId) {
    return this._topics?.get(topicId) ?? null;
  }

  /**
   * The topics whose feeds are to be read for tags now, for `TopicPoller`: the muted ones, also if
   * off the trending list, and with badges on then the trending ones. Watched topics are read anyway.
   * @returns {string[]} topic ids, in each part the one read longest ago first
   */
  getTagReads() {
    // Until the collection is loaded it isn't known what other tabs or earlier pages have read
    if (!this._checkSetting() || !this._topics) return [];
    const nowMs = this._now();
    const readAt = (topicId) => {
      const atMs = this._topics.get(topicId)?.readAt ?? 0;
      // In the future only if the clock was set back
      return atMs > nowMs ? 0 : atMs;
    };
    const dueOf = (topicIds) =>
      topicIds
        .filter((topicId) => nowMs - readAt(topicId) >= READ_INTERVAL_MS)
        .sort((a, b) => readAt(a) - readAt(b));
    const muted = dueOf([...this._mutes.keys()]);
    if (!this._badgesOn) return muted;
    const trending = this._topicService.getTrends().map((trend) => trend.topicId);
    return [...muted, ...dueOf(trending.filter((topicId) => !this._mutes.has(topicId)))];
  }

  // Internals

  /**
   * Follow the setting and the mutes as stored now, or as read in the last `maxAgeMs`.
   * @returns {boolean} whether posts are collected
   */
  _checkSetting(maxAgeMs = 0) {
    if (!this._getSettings) return false;
    const nowMs = this._now();
    if (msLeft(maxAgeMs, this._settingReadAt, nowMs) === 0) {
      this._settingReadAt = nowMs;
      const newMutes = this._follow(this._getSettings());
      if (newMutes.length > 0) this._readTagsNow(newMutes);
    }
    return this._store !== null;
  }

  /**
   * Read the topics that are due, once those collected before are loaded.
   * @param {string[]} [newMutes] topics just muted: what the running round has read of them wasn't
   *   collected, or has been deleted since
   */
  _readTagsNow(newMutes) {
    this._inOrder(() => this._topicService.readTagsNow(newMutes));
  }

  /** @returns {string[]} the topics that are muted and weren't before */
  _follow({ enabled, topicsOn = false, mutes = [] }) {
    const { _badgesOn: hadBadges, _mutes: before, _store: storeBefore } = this;
    this._badgesOn = Boolean(enabled);
    this._mutes = new Map(topicsOn ? mutes.map((mute) => [mute.topicId, mute]) : []);
    const newMutes = [...this._mutes.keys()].filter((topicId) => !before.has(topicId));
    newMutes.forEach((topicId) => this._awaitedIds.add(topicId));
    // Followed from here on, by `topicsChanged`
    if (before.size === 0 && newMutes.length > 0) this._watchedIds = this._storedWatchedIds();
    const isGone = [...before.keys()].some((topicId) => !this._mutes.has(topicId));

    if (!this._badgesOn && this._mutes.size === 0) {
      if (!storeBefore) return newMutes;
      // Unlike an unmute, turning trending topics off keeps what was collected
      if (isGone && topicsOn) this._deleteCollection();
      else this._turnOff();
      return newMutes;
    }

    // Other topics can also be left from an earlier page
    const mayHaveOthers = !storeBefore || hadBadges || isGone;
    const prune = !this._badgesOn && mayHaveOthers;
    if (!storeBefore) {
      this._turnOn();
      if (prune) this._update((store) => this._prune(store));
    } else if (newMutes.length > 0 || isGone || hadBadges !== this._badgesOn) {
      if (!this._badgesOn) this._forgetReasons();
      this._collectAnew({ prune });
      this._changed();
    }
    return newMutes;
  }

  /** Load the collection again, now that other topics are to be collected, and use it at once. */
  _collectAnew({ prune }) {
    this._isStale = true;
    this._endRefreshWait();
    this._refreshSoon();
    if (prune) this._update((store) => this._prune(store));
  }

  _scheduleSettingCheck() {
    this._timeouts.schedule(() => {
      this._checkSetting();
      this._scheduleSettingCheck();
    }, SETTING_CHECK_MS);
  }

  _turnOn() {
    const store = this._createStore();
    this._store = store;
    store.onChange(() => {
      if (this._store !== store) return;
      this._isStale = true;
      this._refreshSoon();
    });
    this._isStale = true;
    this._refreshedAt = -Infinity;
    this._refreshSoon();
  }

  /**
   * Stop collecting and delete what was collected, also for the other tabs, except for what is
   * wanted by then.
   */
  _deleteCollection() {
    // The store is closed already if this tab noticed the setting before it was applied
    const store = this._store ?? this._createStore();
    if (this._store) this._letGo();
    store
      .clear({ except: () => this._wantedNow() })
      .catch((error) => console.warn('Deleting the collected topic posts failed:', error))
      .finally(() => store.close());
  }

  /** Stop collecting. What was collected stays in the database. */
  _turnOff() {
    const store = this._store;
    this._letGo();
    store.close();
  }

  /** Forget the store, which the caller closes, and all that came from it. */
  _letGo() {
    this._store = null;
    this._topics = null;
    this._index = EMPTY_INDEX;
    this._needsRefresh = false;
    this._timers.clearTimeout(this._refreshId);
    this._refreshId = null;
    this._facts.cancel();
    this._forgetReasons();
    this._changed();
  }

  /** Count no Home post as tagged until it is matched again. */
  _forgetReasons() {
    for (const post of this._homePosts.values()) post.reason = null;
  }

  /** The topics muted as stored now, also while trending topics are off. */
  _storedMuteIds() {
    return new Set((this._getSettings().mutes ?? []).map((mute) => mute.topicId));
  }

  /** The topics watched as stored now. */
  _storedWatchedIds() {
    return new Set(this._topicService.getTopics().map((topic) => topic.topicId));
  }

  /**
   * The topics not to delete, by the setting, mutes and watches as stored now: all while the setting
   * for badges is on, else the muted ones and, if there are any, the watched ones. Those over the
   * limits stay only if they are muted.
   * @param {Set<string>} [overLimits]
   * @returns {{has: (topicId: string) => boolean}}
   */
  _wantedNow(overLimits = new Set()) {
    const { badgesOn } = this._getSettings();
    const muteIds = this._storedMuteIds();
    const watchedIds = muteIds.size > 0 ? this._storedWatchedIds() : new Set();
    return {
      has: (topicId) =>
        muteIds.has(topicId) ||
        (!overLimits.has(topicId) && (Boolean(badgesOn) || watchedIds.has(topicId))),
    };
  }

  /** Whether a topic is to be collected, given that anything is. */
  _isWanted(topicId) {
    return this._badgesOn || this._mutes.has(topicId) || this._topicService.isWatched(topicId);
  }

  /** A post's tags by what is known, asking for what is missing. */
  _findTags(ref) {
    const facts = this._facts.use(this._facts.uriOf(ref));
    if (facts) this._facts.use(facts.replyRoot);
    const tags = this._currentTags(ref);
    // Without a listed post no signal can match. The event comes when there are some.
    const canMatch = this._index.listed.size > 0;
    // A known post is asked for too, as the start of its thread may be missing
    if (canMatch && (facts || tags.length === 0)) this._facts.want(ref);
    return tags;
  }

  /** A post's tags by what is known, without asking for more. */
  _currentTags(ref) {
    const uri = this._facts.uriOf(ref);
    const facts = this._facts.get(uri);
    if (!facts) return tagsForId(ref.rkey, this._index, uri?.split('/')[2]);
    return tagsForFacts(facts, this._index, { rootFacts: this._facts.get(facts.replyRoot) });
  }

  /** Work out a Home post's URI and group again, as far as is known now. */
  _updateHomePost(post) {
    const listedUris = this._index.urisByRkey.get(post.rkey) ?? [];
    const onlyListed = listedUris.length === 1 ? listedUris[0] : null;
    post.uri = this._facts.uriOf(post) ?? onlyListed ?? post.uri;
    const [first] = this._currentTags(post);
    // Without facts, no tag may only mean that they were dropped
    if (first || this._facts.get(post.uri)) post.reason = first?.reason ?? null;
  }

  _handleTrends(trends) {
    if (!this._checkSetting()) return;
    // Load again before pruning: a load from a slow database finds nothing, and a removal it
    // missed is made only if the topic comes up again
    this._isStale = true;
    const nowMs = this._now();
    this._update(async (store) => {
      const wanted = trends.filter((trend) => this._isWanted(trend.topicId));
      const listed = noteListed([...this._topics.values()], wanted, nowMs);
      listed.forEach((topic) => this._topics.set(topic.topicId, topic));
      await store.put(listed);
      if (this._store !== store) return;
      await this._prune(store);
    });
  }

  /**
   * Delete the topics over the limits and, with badges off, all that are neither muted nor watched.
   * A muted topic stays in any case.
   */
  async _prune(store) {
    const all = [...this._topics.values()];
    const keepIds = this._storedMuteIds();
    const { topics, removedIds } = pruneCollection(all, this._now(), { keepIds });
    const overLimits = new Set(removedIds);
    const wanted = this._wantedNow(overLimits);
    this._setTopics(topics.filter(({ topicId }) => this._badgesOn || wanted.has(topicId)));
    const ids = all.map((topic) => topic.topicId).filter((id) => !this._topics.has(id));
    // Asked again at the deletion, as another tab may have changed it by then
    await store.remove(ids, { except: () => this._wantedNow(overLimits) });
  }

  /** Collect what a feed lists. One that is gone lists nothing, but counts as read. */
  _handleFeed(topicId, { facts }) {
    if (!this._checkSetting() || !this._isWanted(topicId)) return;
    const nowMs = this._now();
    const mute = this._mutes.get(topicId);
    this._update(async (store) => {
      const before = this._topics.get(topicId);
      const isIt = (topic) => topic.topicId === topicId;
      const source =
        this._topicService.getTrends().find(isIt) ??
        this._topicService.getTopics().find(isIt) ??
        before?.name ??
        mute;
      // Stopped and off the list since it was read
      if (source === undefined) return;
      const topic = addListed(before, source, facts, nowMs);
      this._topics.set(topicId, topic);
      // The reader has just muted or watched it, and is waiting for this
      if (facts.length > 0 && this._awaitedIds.delete(topicId)) this._endRefreshWait();
      await store.put([topic]);
    });
  }

  _setTopics(topics) {
    this._topics = new Map(topics.map((topic) => [topic.topicId, topic]));
  }

  /** Run work that changes the collection, then match posts with the result. */
  _update(work) {
    const { _store: store } = this;
    this._inOrder(work).then(() => {
      if (this._store === store) this._refreshSoon();
    });
  }

  /**
   * Run `work(store)` after the work before it, with the store's changes loaded. Skipped if
   * collecting ends first.
   */
  _inOrder(work) {
    const { _store: store } = this;
    const run = async () => {
      if (this._store !== store) return;
      if (this._isStale) {
        this._isStale = false;
        const topics = await store.load();
        if (this._store !== store) return;
        this._setTopics(topics);
      }
      await work(store);
    };
    this._queue = this._queue
      .then(run)
      .catch((error) => console.warn('Collecting topic posts failed:', error));
    return this._queue;
  }

  /**
   * Rebuild the index with the latest changes, 10 seconds after the last time or later. At once
   * while it is empty, so the first posts collected are used right away.
   */
  _refreshSoon() {
    this._needsRefresh = true;
    // Showing the page asks for it again
    if (this._refreshId !== null || this._visibility.isHidden()) return;
    this._refreshId = this._timers.setTimeout(
      () => {
        this._refreshId = null;
        if (this._visibility.isHidden()) return;
        this._needsRefresh = false;
        this._refreshedAt = this._now();
        this._inOrder(() => {
          const topics = [...this._topics.values()];
          this._index = buildTopicIndex(topics.filter((topic) => this._isWanted(topic.topicId)));
          if (this._index.listed.size === 0) this._refreshedAt = -Infinity;
          this._changed();
        });
      },
      msLeft(REFRESH_GAP_MS, this._refreshedAt, this._now())
    );
  }

  /** Let the next `_refreshSoon` rebuild the index at once. */
  _endRefreshWait() {
    this._timers.clearTimeout(this._refreshId);
    this._refreshId = null;
    this._refreshedAt = -Infinity;
  }

  /** Tell the page, never while it is asking, and at most twice a second. */
  _changed() {
    if (this._notifyId !== null) return;
    this._notifyId = this._timers.setTimeout(
      () => {
        this._notifyId = null;
        this._notifiedAt = this._now();
        this._notify();
      },
      msLeft(NOTIFY_GAP_MS, this._notifiedAt, this._now())
    );
  }
}

/** The app singleton; main.js sets it up. */
export const tagService = new TagService();
