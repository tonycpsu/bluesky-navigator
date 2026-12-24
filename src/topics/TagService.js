// The app-wide tag service: tells which trending topics a post belongs to, and why. It collects
// the posts the topics' feeds list, as the topic service reads them, and matches posts with them.
// While tags are off it holds no store, reads nothing and asks for nothing.
import { PollerTimeouts, REAL_TIMERS, REAL_VISIBILITY } from '../watch/pollerTools.js';
import { addListed, noteListed, pruneCollection } from './topicCollection.js';
import { buildTopicIndex, tagsForFacts, tagsForId } from './topicSignals.js';

/** Dispatched on `document` when posts may have other tags than before, or tags go on or off. */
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
/** How long the setting is reused while many posts are asked about. */
const SETTING_TTL_MS = 1000;
/** How often a visible tab looks whether another one changed the setting. */
const SETTING_CHECK_MS = 60 * 1000;

const EMPTY_INDEX = buildTopicIndex([]);

/** Time left of `gapMs` since `lastMs`. A clock set back doesn't make it longer. */
function msLeft(gapMs, lastMs, nowMs) {
  return Math.min(gapMs, Math.max(0, lastMs + gapMs - nowMs));
}

export class TagService {
  constructor() {
    // The CollectionStore while tags are on, else null
    this._store = null;
    // CollectedTopic by id, or null until the stored ones have been loaded
    this._topics = null;
    // Whether tags are on by the setting this tab loaded or saved
    this._tabEnabled = false;
    // Whether badges are on by that setting; tags may still be off, as they need the topics too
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
   *   time tags are turned on, as a closed store can't be used again
   * @param {import('./PostFacts.js').PostFacts} options.facts
   * @param {import('./TopicService.js').TopicService} options.topics
   * @param {boolean} options.enabled whether tags are on: both badges and trending topics
   * @param {boolean} options.badgesOn whether the setting for badges alone is on
   * @param {() => {enabled: boolean}} options.getSettings the setting as stored now, which another
   *   tab may have saved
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
    this._follow({ enabled });
    // The page before may have closed during the first read, and the next round can be minutes away.
    // Only topics not read lately are read, so page loads don't add up.
    if (enabled) this._readTagsNow();
    if (!visibility.isHidden()) this._scheduleSettingCheck();
  }

  /**
   * Apply the setting as saved by this tab. If that turns tags on, the topics are read right away,
   * once those collected before are loaded. If it turns badges off, what was collected is deleted.
   * @param {{enabled: boolean, badgesOn: boolean}} settings as for `init`
   */
  applyConfig({ enabled, badgesOn }) {
    if (this._tabBadgesOn && !badgesOn) this._deleteCollection();
    this._tabBadgesOn = badgesOn;
    // If a post was asked about after the setting was saved, there is a store already
    const isTurnedOn = enabled && !(this._tabEnabled && this._store);
    this._tabEnabled = enabled;
    this._follow({ enabled });
    if (isTurnedOn) this._readTagsNow();
  }

  /** Whether tags are on, by the setting as stored now. */
  isEnabled() {
    return this._checkSetting();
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
   * The topics a post is in, as far as is known now. If the post must be looked up first,
   * TAGS_CHANGED_EVENT follows once that is done: ask again then.
   * @param {{actor: string, rkey: string, home?: boolean}} post `actor` is the author's handle or
   *   DID, `rkey` the post's id; `home` if it is on a Home feed, to be counted. For a repost, give
   *   the reposted post.
   * @returns {object[]} Tag[], listed topics first, then by rank
   */
  tagsFor({ actor, rkey, home = false }) {
    if (!actor || !rkey || !this._checkSetting(SETTING_TTL_MS)) return [];
    const ref = { actor, rkey };
    const facts = this._facts.use(this._facts.uriOf(ref));
    if (facts) this._facts.use(facts.replyRoot);
    const tags = this._currentTags(ref);
    if (home) {
      const key = `${actor}/${rkey}`;
      if (!this._homePosts.has(key)) this._homePosts.set(key, { ...ref, uri: null, reason: null });
      this._updateHomePost(this._homePosts.get(key));
    }
    // Without a listed post no signal can match. The event comes when there are some.
    const canMatch = this._index.listed.size > 0;
    // A known post is asked for too, as the start of its thread may be missing
    if (canMatch && (facts || tags.length === 0)) this._facts.want(ref);
    return tags;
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
    if (!this._checkSetting(SETTING_TTL_MS)) return counts;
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
   * The trending topics whose feeds are to be read for tags now, for `TopicPoller`.
   * @returns {string[]} topic ids, the one read longest ago first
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
    return this._topicService
      .getTrends()
      .map((trend) => trend.topicId)
      .filter((topicId) => nowMs - readAt(topicId) >= READ_INTERVAL_MS)
      .sort((a, b) => readAt(a) - readAt(b));
  }

  // Internals

  /**
   * Follow the setting as stored now, or as read in the last `maxAgeMs`.
   * @returns {boolean} whether tags are on
   */
  _checkSetting(maxAgeMs = 0) {
    if (!this._getSettings) return false;
    const nowMs = this._now();
    if (msLeft(maxAgeMs, this._settingReadAt, nowMs) === 0) {
      this._settingReadAt = nowMs;
      this._follow(this._getSettings());
    }
    return this._store !== null;
  }

  /** Read the topics that are due, once those collected before are loaded. */
  _readTagsNow() {
    this._inOrder(() => this._topicService.readTagsNow());
  }

  _follow({ enabled }) {
    if (enabled && !this._store) this._turnOn();
    if (!enabled && this._store) this._turnOff();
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

  /** Turn tags off and delete what was collected, also for the other tabs. */
  _deleteCollection() {
    // The store is closed already if this tab noticed the setting before it was applied
    const store = this._store ?? this._createStore();
    if (this._store) this._letGo();
    store
      .clear()
      .catch((error) => console.warn('Deleting the collected topic posts failed:', error))
      .finally(() => store.close());
  }

  /** Turn tags off. What was collected stays in the database. */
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
    for (const post of this._homePosts.values()) post.reason = null;
    this._changed();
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
      const listed = noteListed([...this._topics.values()], trends, nowMs);
      listed.forEach((topic) => this._topics.set(topic.topicId, topic));
      await store.put(listed);
      if (this._store !== store) return;
      const { topics, removedIds } = pruneCollection([...this._topics.values()], nowMs);
      this._setTopics(topics);
      await store.remove(removedIds);
    });
  }

  /** Collect what a feed lists. One that is gone lists nothing, but counts as read. */
  _handleFeed(topicId, { facts }) {
    if (!this._checkSetting()) return;
    const nowMs = this._now();
    this._update(async (store) => {
      const before = this._topics.get(topicId);
      const isIt = (topic) => topic.topicId === topicId;
      const source =
        this._topicService.getTrends().find(isIt) ??
        this._topicService.getTopics().find(isIt) ??
        before?.name;
      // Stopped and off the list since it was read
      if (source === undefined) return;
      const topic = addListed(before, source, facts, nowMs);
      this._topics.set(topicId, topic);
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
   * Run `work(store)` after the work before it, with the store's changes loaded. Skipped if tags
   * are turned off first.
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
          this._index = buildTopicIndex([...this._topics.values()]);
          if (this._index.listed.size === 0) this._refreshedAt = -Infinity;
          this._changed();
        });
      },
      msLeft(REFRESH_GAP_MS, this._refreshedAt, this._now())
    );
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
