// The app-wide watch service: ties the store, poller, record logic and toast planning
// together. It never touches `window` or `document`; main.js passes in the browser glue.

import { isBranchOn, ownSetting, setBranch } from './branches.js';
import {
  DEFAULT_DEPTH,
  coversRepliesTo,
  depthOf,
  isDepth,
  isReported,
  replyLevelOf,
  setDepth,
  withoutUnreported,
} from './reach.js';
import { pathBelow, pathOf, pathsVersion } from './replyPaths.js';
import { atUriForWatch } from './replyTree.js';
import {
  ALL_ENTRIES,
  createWatch,
  applyCheck,
  dismissEntries,
  entryKeys,
  markUnavailable,
  markWatchSeen,
  removeWatch,
  restoreWatch,
  canAddWatch,
  isLive,
  liveWatches,
  sortForList,
  unseenTotal,
  unseenCountFor,
  unseenBreakdownFor,
  unseenBreakdownTotal,
  mergeWatchMaps,
  setWatchKinds,
  markRepostsSeen,
  takenPosts,
} from './watchRecords.js';
import {
  ENGAGEMENT_KINDS,
  applyEngagement,
  breakdownTotal,
  unseenBreakdown,
} from './engagement.js';
import { defaultKinds, hasAnyKind, normalizeKinds, resolveKinds } from './watchKinds.js';
import { planRoundToasts } from './watchCopy.js';
import { WatchPoller, DEFAULT_INTERVAL_MS } from './WatchPoller.js';
import { newReplyBatches } from './seenBatch.js';
import { isReadHidden, isUnread, readNow, unreadNow, withRead } from './readMarks.js';

/** Dispatched on `document` whenever the watch map changes. */
export const WATCH_CHANGED_EVENT = 'bsky-nav-watch-changed';
/** Dispatched on `document` to open the Watched tab. */
export const OPEN_WATCHED_TAB_EVENT = 'bsky-nav-open-watched-tab';

/** Real timers, built only when a poller is created without injected ones. */
function defaultTimers() {
  return {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    now: () => Date.now(),
  };
}

/** Page visibility, built only when a poller is created without an injected one. */
function defaultVisibility() {
  return {
    isHidden: () => document.visibilityState === 'hidden',
    onChange: (cb) => {
      document.addEventListener('visibilitychange', cb);
      return () => document.removeEventListener('visibilitychange', cb);
    },
  };
}

/** Whether a reply or quote entry is for this post. */
const isPost = (postId) => (entry) => entry.rkey === postId;

/** The reply and quote entries of a record, the ones with read marks. */
function markedEntries(record) {
  return [...(record?.unseen || []), ...(record?.quotes?.unseen || [])];
}

/**
 * Whether the reader's marking a post read or unread has to mark this entry. Unread also
 * stamps an entry that was never read here: the read state may hold a read time that another
 * tab or device would otherwise copy back.
 */
function needsMark(entry, isRead) {
  return isRead ? isUnread(entry) : !isUnread(entry) || !entry.unreadAt;
}

/** What a toast reports, by the name it has in a round result. */
const TOASTED = ['newReplies', 'newReposts', 'newQuotes'];

/** The key that finds a toasted item in its record: a URI, or a reposter's DID. */
const itemKey = (item) => item.uri ?? item.did;

/** Every unseen entry of a record, reposts included, by `itemKey`. */
function unseenByKey(record) {
  const entries = [...markedEntries(record), ...(record?.reposts?.unseen || [])];
  return new Map(entries.map((entry) => [itemKey(entry), entry]));
}

/** A record with `fn` applied to each reply and quote entry; the same object if none changes. */
function mapMarked(record, fn) {
  const apply = (entries = []) => {
    const next = entries.map(fn);
    return next.some((entry, i) => entry !== entries[i]) ? next : null;
  };
  const unseen = apply(record.unseen);
  const quotes = apply(record.quotes?.unseen);
  if (!unseen && !quotes) return record;
  return {
    ...record,
    ...(unseen && { unseen }),
    ...(quotes && { quotes: { ...record.quotes, unseen: quotes } }),
  };
}

/** The place of each of a record's entries, from this tab's memory for what isn't stored of it. */
const placeIn = (record) => (entry) => {
  if (entry.path && entry.level) return entry;
  const known = pathBelow(entry.uri, record.postId);
  return { path: entry.path ?? known?.path, level: entry.level ?? known?.level };
};

/** The level of the replies to one a record lists, or the most it can be; undefined if unknown. */
function replyLevelOfEntry(record, { path, level, authorDid }) {
  const most = level ?? (path && path.length + 1);
  return most && replyLevelOf(most, Boolean(authorDid) && authorDid === record.authorDid);
}

/** A record without the entries of a resolved selection (see `WatchService._resolve`). */
function withoutSelected(record, { posts, reposts }, nowIso) {
  const others = reposts.get(record.postId) ?? new Set();
  return dismissEntries(dismissEntries(record, posts, nowIso), others, nowIso);
}

export class WatchService {
  constructor() {
    this.store = null;
    this.api = undefined;
    this.enabled = false;
    // Whether new watches report reposts / quotes by default (each its own setting, off by
    // default); also what records without their own `kinds` follow
    this.follow = { reposts: false, quotes: false };
    this.intervalMs = DEFAULT_INTERVAL_MS;
    this.showToasts = () => {};
    this.selfDid = () => null;
    this.readTimeOf = () => undefined;
    this.wasToasted = () => false;
    this.notify = () => {};
    this.createPoller = (opts) => new WatchPoller(opts);
    this.now = () => Date.now();
    this.timers = undefined;
    this.visibility = undefined;
    this.map = {};
    this.poller = null;
    this.roundResults = [];
    this.checkingNow = new Set();
    // Dismissals not saved yet, while Undo is offered (resolved selections). Replaced, not changed
    this.holds = [];
    // What `_shown` last worked out, and from what
    this.shown = null;
    // The replies the watches list, by rkey, and the map that is from (see `_listedPlaces`)
    this.listedPlaces = null;
    this.stopVisibility = null;
  }

  /**
   * Load the watch map and, when enabled with an API, start polling.
   * @param {object} options
   * @param {object} options.store WatchStore
   * @param {object} [options.api] BlueskyAPI, or undefined without the app-password login
   * @param {boolean} options.enabled
   * @param {{reposts?: boolean, quotes?: boolean}} [options.follow] also report new reposts /
   *   quotes of watched posts
   * @param {number} [options.intervalMs]
   * @param {(toasts: object[]) => void} [options.showToasts]
   * @param {() => string|null} [options.selfDid]
   * @param {(postId: string) => string|undefined} [options.readTimeOf] when the script's read
   *   state says a post was read, if it does
   * @param {(uri: string) => boolean} [options.wasToasted] whether a reply or quote had a toast as one
   *   of Bluesky's own notifications, or was cleared as one
   * @param {() => void} [options.notify] dispatches WATCH_CHANGED_EVENT
   * @param {(opts: object) => object} [options.createPoller] defaults to `new WatchPoller`
   * @param {() => number} [options.now]
   * @param {object} [options.timers] for the default poller; real timers when omitted
   * @param {object} [options.visibility] for the default poller; page visibility when omitted
   */
  init({
    store,
    api,
    enabled,
    follow,
    intervalMs,
    showToasts,
    selfDid,
    readTimeOf,
    wasToasted,
    notify,
    createPoller,
    now,
    timers,
    visibility,
  }) {
    this.store = store;
    this.api = api;
    this.enabled = Boolean(enabled);
    this._setFollow(follow);
    if (intervalMs) this.intervalMs = intervalMs;
    if (showToasts) this.showToasts = showToasts;
    if (selfDid) this.selfDid = selfDid;
    if (readTimeOf) this.readTimeOf = readTimeOf;
    if (wasToasted) this.wasToasted = wasToasted;
    if (notify) this.notify = notify;
    if (createPoller) this.createPoller = createPoller;
    if (now) this.now = now;
    this.timers = timers;
    this.visibility = visibility;
    this.map = store.load();
    this._copyReadTimes();
    this._watchVisibility();
    if (this.enabled) this._ensurePoller()?.start();
  }

  // Queries. Those that give or count entries leave out the ones held for Undo and those that are
  // too deep or in branches that are off (`_shown`).

  isEnabled() {
    return this.enabled;
  }

  hasApi() {
    return Boolean(this.api);
  }

  isWatched(postId) {
    return isLive(this.map[postId]);
  }

  getWatch(postId) {
    return this._shown()[postId];
  }

  getWatches() {
    return sortForList(this._shown());
  }

  unseenTotal() {
    return unseenTotal(this._shown());
  }

  unseenCountFor(postId) {
    return unseenCountFor(this._shown(), postId);
  }

  /** Unseen replies, reposts and quotes for one post. */
  unseenBreakdownFor(postId) {
    return unseenBreakdownFor(this._shown(), postId);
  }

  /** Unseen replies, reposts and quotes across live watches. */
  unseenBreakdownTotal() {
    return unseenBreakdownTotal(this._shown());
  }

  // For the thread page. While watching is turned off these find nothing, as the Watched tab,
  // where a thread can be marked seen, doesn't list the threads then. Reading is recorded all
  // the same (notePostsRead).

  /** Whether any live watch lists the post as a reply or quote, read or not. */
  isListedPost(postId) {
    return this._entriesOf(postId).length > 0;
  }

  /** Whether the post is listed, and read in every watch that lists it. */
  isReadPost(postId) {
    const entries = this._entriesOf(postId);
    return entries.length > 0 && !entries.some(isUnread);
  }

  /**
   * The replies a thread page can show as new, by watched post (see seenBatch.js).
   * @returns {object} postId -> {at, replies: {rkey, uri, indexedAt}[]}
   */
  newReplyBatches() {
    return this.enabled ? newReplyBatches(this._shown(), this.now()) : {};
  }

  /**
   * Which of these posts are a watch's news, so that Bluesky's own notifications of them are no
   * other news (see `takenPosts` in watchRecords.js). None while disabled.
   * @param {{uri: string, at: string}[]} posts
   * @returns {Set<string>} their URIs
   */
  takenPosts(posts) {
    // As stored: another tab may have found them
    return this.enabled ? takenPosts(this.store.load(), posts) : new Set();
  }

  /**
   * While watching is turned off: the posts the stored watches list, which show nowhere then.
   * @returns {Set<string>|null} their URIs; null while it is on
   */
  listedUnwatched() {
    return this.enabled || !this.store ? null : this._storedPosts();
  }

  /** What a new watch reports: replies, plus reposts / quotes when their settings are on. */
  defaultKinds() {
    return defaultKinds(this.follow);
  }

  /**
   * What a post's watch reports (its own kinds, else the settings); for a post that isn't
   * watched, what a new watch would report.
   * @param {string} postId
   * @returns {{replies: boolean, reposts: boolean, quotes: boolean}}
   */
  getKinds(postId) {
    const record = this.map[postId];
    return isLive(record) ? resolveKinds(record, this.follow) : defaultKinds(this.follow);
  }

  /**
   * How many levels of replies a post's watch reports; for a post that isn't watched, a new watch.
   * @param {string} postId
   * @returns {number|null} null: every level
   */
  getDepth(postId) {
    const record = this.map[postId];
    return isLive(record) ? (depthOf(record)?.depth ?? null) : DEFAULT_DEPTH;
  }

  /**
   * Whether new replies to a reply are reported, for one that a watch covers: a post above it is
   * watched, and replies to it are within that watch's depth. The nearest such watch decides, as each
   * has its own settings.
   * @param {string|undefined} uri the reply's; its post id alone will do
   * @returns {{watchId: string, on: boolean}|null} null when no watch covers it, as far as this
   *   tab knows
   */
  branchFor(uri) {
    const [nearest] = this._watchesAbove(uri);
    if (!nearest) return null;
    const rkey = uri.split('/').pop();
    const { record, path } = nearest;
    // A watch of its own reports them too, whatever the setting
    const on = this._reportsReplies(this.map[rkey]) || isBranchOn(record, path, rkey);
    return { watchId: record.postId, on };
  }

  // Actions

  /**
   * Turn the replies below a covered reply (see `branchFor`) on or off, in every watch that covers
   * it, or another one would still report them. Off also ends a watch of its own. The unread ones
   * now listed are hidden, and are back once it is on again.
   * @param {string} uri
   * @param {boolean} on
   * @returns {{ok: boolean, hidden: number, undo?: () => boolean}} `ok: false`: no watch covers it;
   *   `hidden`: how many unread replies no longer show; `undo` gives back the settings from before,
   *   and the watch of its own that this ended
   */
  setBranch(uri, on) {
    if (this.enabled) this._refresh();
    const above = this._watchesAbove(uri);
    if (above.length === 0) return { ok: false, hidden: 0 };
    const rkey = uri.split('/').pop();
    const nowIso = this._nowIso();
    const before = this._unreadReplies();
    const next = { ...this.map };
    for (const { record } of above) {
      next[record.postId] = setBranch(this._withPlaces(record), rkey, on, nowIso);
    }
    const own = !on && isLive(this.map[rkey]) ? this.map[rkey] : null;
    if (own) next[rkey] = removeWatch(own, nowIso);
    this.map = next;
    this._commit();
    const after = this._unreadReplies();
    const settings = above.map(({ record }) => [record.postId, ownSetting(record, rkey)]);
    return {
      ok: true,
      hidden: [...before].filter((id) => !after.has(id)).length,
      undo: () => {
        this._refresh();
        const restored = { ...this.map };
        for (const [id, setting] of settings) {
          const record = restored[id];
          if (isLive(record)) restored[id] = setBranch(record, rkey, setting, this._nowIso());
        }
        this.map = restored;
        this._commit();
        return !own || this._restore(own);
      },
    };
  }

  /**
   * Start watching a post and take its baseline right away.
   * @param {object} info WatchInfo
   * @param {{kinds?: object}} [options] what it reports (default: `defaultKinds()`)
   * @returns {{ok: true} | {ok: false, reason: 'limit' | 'disabled'}}
   */
  watch(info, { kinds } = {}) {
    if (!this.enabled) return { ok: false, reason: 'disabled' };
    // Another tab may have added watches since we loaded, so check the limit against storage
    this.map = mergeWatchMaps(this.store.load(), this.map);
    if (this.isWatched(info.postId)) return { ok: true };
    if (!canAddWatch(this.map)) return { ok: false, reason: 'limit' };
    // A tombstone wins a merge when removedAt >= watchedAt, so a re-watch in the same
    // millisecond as the unwatch starts strictly after the removal
    const removedMs = Date.parse(this.map[info.postId]?.removedAt ?? '');
    const watchedMs = isNaN(removedMs) ? this.now() : Math.max(this.now(), removedMs + 1);
    this.map = {
      ...this.map,
      [info.postId]: createWatch(
        info,
        new Date(watchedMs).toISOString(),
        kinds ?? this.defaultKinds(),
        DEFAULT_DEPTH
      ),
    };
    this._commit();
    // Defensive: if the merged save still dropped it (e.g. pruned past the limit), say so
    if (!this.isWatched(info.postId)) return { ok: false, reason: 'limit' };
    this._checkNow(info.postId);
    return { ok: true };
  }

  /**
   * Stop watching a post (leaves a tombstone so the removal syncs).
   * @returns {(() => boolean)|null} brings the watch back as it was; false if there are too many
   *   others by then. null if the post wasn't watched
   */
  unwatch(postId) {
    this._refresh();
    const record = this.map[postId];
    if (!isLive(record)) return null;
    this.map = { ...this.map, [postId]: removeWatch(record, this._nowIso()) };
    this._commit();
    return () => this._restore(record);
  }

  /**
   * Watch the post if it isn't watched, else stop watching it.
   * @param {object} info WatchInfo
   * @returns {{ok: boolean, watched: boolean, reason?: string}}
   */
  toggle(info) {
    if (this.isWatched(info.postId)) {
      this.unwatch(info.postId);
      return { ok: true, watched: false };
    }
    const { ok, reason } = this.watch(info);
    return { ok, watched: ok, reason };
  }

  /**
   * Change what a post's watch reports. A post that isn't watched starts being watched with
   * these kinds; turning every kind off stops watching it. Turning reposts or quotes on checks
   * the post right away, so its baseline is taken (silently) without waiting for a round.
   * @param {object} info WatchInfo
   * @param {{replies?: boolean, reposts?: boolean, quotes?: boolean}} kinds
   * @returns {{ok: boolean, watched: boolean, reason?: string}}
   */
  setKinds(info, kinds) {
    const next = normalizeKinds(kinds);
    this._refresh();
    const record = this.map[info.postId];
    if (!hasAnyKind(next)) {
      this.unwatch(info.postId);
      return { ok: true, watched: false };
    }
    if (!isLive(record)) {
      const { ok, reason } = this.watch(info, { kinds: next });
      return { ok, watched: ok, reason };
    }
    const before = resolveKinds(record, this.follow);
    if (Object.keys(next).every((kind) => next[kind] === before[kind]) && record.kinds) {
      return { ok: true, watched: true };
    }
    this.map = { ...this.map, [info.postId]: setWatchKinds(record, next, this._nowIso()) };
    this._commit();
    if (ENGAGEMENT_KINDS.some((kind) => next[kind] && !before[kind])) this._checkNow(info.postId);
    return { ok: true, watched: true };
  }

  /**
   * Turn one kind on or off for a post's watch (see `setKinds`). For a post that isn't
   * watched (the menu shows every kind off then), turning a kind on watches it for that kind
   * only.
   * @param {object} info WatchInfo
   * @param {'replies'|'reposts'|'quotes'} kind
   * @param {boolean} on
   */
  setKind(info, kind, on) {
    this._refresh();
    const current = this.isWatched(info.postId) ? this.getKinds(info.postId) : {};
    return this.setKinds(info, { ...current, [kind]: Boolean(on) });
  }

  /**
   * Change how deep a post's watch goes. Listed replies that are too deep now are hidden, and are
   * back once they no longer are.
   * @param {string} postId
   * @param {number} depth
   * @returns {boolean} false if the post isn't watched or there is no such depth
   */
  setDepth(postId, depth) {
    this._refresh();
    const record = this.map[postId];
    if (!isLive(record) || !isDepth(depth)) return false;
    if (depthOf(record)?.depth === depth) return true;
    const next = setDepth(this._withPlaces(record), depth, this._nowIso());
    this.map = { ...this.map, [postId]: next };
    this._commit();
    // Those an older version stored without a level show until a check has told it
    if (next.unseen.some((entry) => !entry.level)) this._checkNow(postId);
    return true;
  }

  /**
   * Mark every unseen reply, repost and quote of a watch as seen, removing them
   * (markWatchSeen). With nothing unread the record is left alone.
   */
  markSeen(postId) {
    // A stale copy may show nothing unseen while storage has replies another tab found
    this._refresh();
    const record = this.map[postId];
    if (
      !isLive(record) ||
      breakdownTotal(unseenBreakdown(withoutUnreported(record, placeIn(record)))) === 0
    ) {
      return;
    }
    this.map = { ...this.map, [postId]: markWatchSeen(record, this._nowIso(), placeIn(record)) };
    this._commit();
  }

  /**
   * Remove single entries, with one save at most. A reply or quote named in one watch goes from
   * every watch that lists the post.
   * @param {Map<string, Set<string>>} selection post id -> entry keys, as for `dismissEntries`.
   *   `*` means the entries this tab shows, not ones that only another tab knows of so far
   */
  dismiss(selection) {
    this._dismissResolved(this._resolve(selection));
  }

  /**
   * Take posts out of every watch that lists them as a reply or quote, also while watching is turned
   * off, with one save at most.
   * @param {string[]} uris
   */
  dismissPosts(uris) {
    const listed = this._storedPosts();
    if (uris.some((uri) => listed.has(uri))) this._dismissResolved(this._resolve(new Map(), uris));
  }

  /**
   * Hide entries from the page while Undo is offered. Nothing is saved until `commit`, which
   * saves before it returns, so that it works while the page is being left. Only the entries
   * named now are covered, also by `*`: a reply found later is shown.
   * @param {Map<string, Set<string>>} selection as for `dismiss`
   * @param {string[]} [uris] posts to hide too, also if a watch only finds them later
   * @returns {{commit: () => void, cancel: () => void, pending: object}} only the first call of
   *   either counts; `pending` is what is held, for `applyPending` in any tab
   */
  holdDismissal(selection, uris = []) {
    const hold = this._resolve(selection, uris);
    this.holds = [...this.holds, hold];
    this.notify();
    const release = () => {
      const isHeld = this.holds.includes(hold);
      this.holds = this.holds.filter((h) => h !== hold);
      return isHeld;
    };
    return {
      commit: () => {
        if (release() && !this._dismissResolved(hold)) this.notify();
      },
      cancel: () => {
        if (release()) this.notify();
      },
      pending: {
        watches: {
          posts: [...hold.posts],
          reposts: Object.fromEntries([...hold.reposts].map(([id, keys]) => [id, [...keys]])),
        },
      },
    };
  }

  /**
   * Remove what a hold covered, also one of a tab that is gone, with one save at most.
   * @param {{posts: string[], reposts: Object<string, string[]>}} watches from a hold's `pending`
   */
  applyPending({ posts, reposts }) {
    const byWatch = Object.entries(reposts).map(([id, keys]) => [id, new Set(keys)]);
    this._dismissResolved({ posts: new Set(posts), reposts: new Map(byWatch) });
  }

  /** The reader marked a post read or unread; see `notePostsRead`. */
  notePostRead(postId, isRead) {
    this.notePostsRead(new Map([[postId, isRead]]));
  }

  /**
   * The reader marked posts read or unread: record it on every live watch listing them as a
   * reply or quote, with one save at most. Only a change is saved. Called for every post
   * marked read, so posts no watch lists cost one read of storage and no merge.
   * @param {Map<string, boolean>} changes post id -> whether it is now read
   */
  notePostsRead(changes) {
    if (!this.store || changes.size === 0) return;
    // Another tab may have found a post since this one last read storage
    const stored = this.store.load();
    const listed = (entry) => changes.has(entry.rkey);
    const wants = (entry) => listed(entry) && needsMark(entry, Boolean(changes.get(entry.rkey)));
    const idsWith = (map, test) =>
      liveWatches(map)
        .filter((record) => markedEntries(record).some(test))
        .map((record) => record.postId);
    if (idsWith(stored, listed).length === 0 && idsWith(this.map, listed).length === 0) return;
    // Either copy can be the one behind: storage, or this tab (a read time it only copied)
    const differing = new Set([...idsWith(stored, wants), ...idsWith(this.map, wants)]);
    // Merged without copying read times: the read state already has these changes, and
    // copying them first would make an unsaved mark look saved
    this.map = mergeWatchMaps(stored, this.map);
    const ids = [...differing].filter((id) => isLive(this.map[id]));
    if (ids.length === 0) {
      this._copyReadTimes();
      return;
    }
    const nowIso = this._nowIso();
    const next = { ...this.map };
    for (const id of ids) {
      // Only where the merged entry still differs, so a mark already saved keeps its date
      const marked = mapMarked(next[id], (entry) => {
        if (!wants(entry)) return entry;
        return (changes.get(entry.rkey) ? readNow : unreadNow)(entry, nowIso);
      });
      const changed = marked !== next[id] || markedEntries(stored[id]).some(wants);
      if (changed) next[id] = { ...marked, updatedAt: nowIso };
    }
    this.map = next;
    this._copyReadTimes();
    this._commit();
  }

  /** Mark a watch's reposts as seen, as opening the watched post's page does. */
  markRepostsSeen(postId) {
    this._refresh();
    const record = this.map[postId];
    if (!isLive(record)) return;
    const next = markRepostsSeen(record, this._nowIso());
    if (next === record) return;
    this.map = { ...this.map, [postId]: next };
    this._commit();
  }

  /** Apply settings: stop polling when disabled, else (re)start with the new interval. */
  applyConfig({ enabled, intervalMs, follow }) {
    this.enabled = Boolean(enabled);
    this._setFollow(follow);
    if (intervalMs) this.intervalMs = intervalMs;
    if (!this.enabled) {
      this.poller?.stop();
      this.roundResults = [];
      return;
    }
    const poller = this._ensurePoller();
    if (!poller) return;
    poller.setIntervalMs(this.intervalMs);
    poller.start();
  }

  /**
   * The poller's onResult: apply one check result and save it. New replies of an already
   * baselined watch, and new reposts and quotes past their own baselines, are toasted when
   * the round ends. A result that changes nothing is not saved, so a quiet round doesn't
   * rewrite storage or redraw the UI.
   * @param {string} postId
   * @param {{status: string, replies?: object[], reposts?: object, quotes?: object}} result
   */
  handleResult(postId, result) {
    // Judge against storage, not this tab's copy: another tab may have found (and the
    // owner seen) these replies already, or stopped watching the thread
    this._refresh();
    const record = this.map[postId];
    if (!isLive(record)) return;
    const nowIso = this._nowIso();
    if (result.status === 'notFound' || result.status === 'blocked') {
      if (record.unavailable) return;
      this.map = { ...this.map, [postId]: markUnavailable(record, nowIso) };
      this._commit();
      return;
    }
    if (result.status !== 'ok') return;
    const wasBaselined = record.baselined;
    const selfDid = this.selfDid();
    // What the watch reports now: its kinds may have changed while the check ran
    const kinds = resolveKinds(record, this.follow);
    const { readTimeOf } = this;
    const checked = applyCheck(record, result.replies || [], {
      nowIso,
      selfDid,
      report: kinds.replies,
      readTimeOf,
    });
    const listings = {};
    for (const kind of ENGAGEMENT_KINDS) {
      if (kinds[kind] && result[kind]) listings[kind] = result[kind];
    }
    const engaged = applyEngagement(checked.record, listings, { nowIso, selfDid, readTimeOf });
    const newReplies = wasBaselined ? checked.newReplies : [];
    const { newReposts, newQuotes } = engaged;
    const unchanged =
      wasBaselined &&
      checked.newReplies.length === 0 &&
      checked.record.updatedAt === record.updatedAt &&
      !engaged.changed;
    if (unchanged) return;
    this.map = { ...this.map, [postId]: engaged.record };
    this._commit();
    // Ones already read aren't news. Taken from what was found, not from what the cap kept
    const toToast = {
      newReplies: newReplies.filter(isUnread),
      newReposts,
      newQuotes: newQuotes.filter(isUnread),
    };
    const found = TOASTED.reduce((total, name) => total + toToast[name].length, 0);
    if (found > 0 && !this.checkingNow.has(postId)) {
      const listed = new Set(unseenByKey(this.map[postId]).keys());
      this.roundResults.push({ record: engaged.record, listed, ...toToast });
    }
  }

  /** The poller's onRoundDone: show this round's toasts once, then clear them. */
  handleRoundDone() {
    let results = this.roundResults;
    this.roundResults = [];
    // A round cut short by disabling still calls onRoundDone; show nothing then
    if (!this.enabled || results.length === 0) return;
    // Another tab may have stopped watching one of these threads during the round
    this._refresh();
    results = results
      .filter((r) => isLive(this.map[r.record.postId]))
      .map((r) => this._stillNews(r));
    const toasts = planRoundToasts(results, this.now());
    if (toasts.length > 0) this.showToasts(toasts);
  }

  /**
   * A round result without what was read or seen since its check: entries now read, toasted
   * as notifications, held for Undo, in a branch turned off, too deep, or no longer listed. Ones the
   * cap never let into the record are kept unless since read.
   * @param {object} result
   * @returns {object}
   */
  _stillNews(result) {
    const current = unseenByKey(this._shown()[result.record.postId]);
    const isNews = (item) => {
      if (item.uri && this.wasToasted(item.uri)) return false;
      const entry = current.get(itemKey(item));
      if (entry) return isUnread(entry);
      if (result.listed.has(itemKey(item))) return false;
      if (!isReported(this.map[result.record.postId], item)) return false;
      return isUnread(withRead(item, this.readTimeOf(item.rkey)));
    };
    const next = { ...result };
    for (const name of TOASTED) next[name] = result[name].filter(isNews);
    return next;
  }

  /** Merge the remote watch table into local storage and adopt the result. */
  async startSync() {
    const merged = await this.store.syncRemote();
    if (merged) {
      // `merged` was taken before the remote push; keep anything committed since
      this.map = mergeWatchMaps(merged, this.store.load());
      this._copyReadTimes();
      this.notify();
    }
  }

  /**
   * The at:// URI to poll for a watch, resolving the author's handle when the DID is unknown.
   * @param {object} record WatchRecord
   * @returns {Promise<string|null>}
   */
  async resolveUri(record) {
    const known = atUriForWatch(record);
    if (known) return known;
    if (!record.authorHandle || !this.api) return null;
    const did = await this.api.resolveHandleToDid(record.authorHandle);
    if (!did) return null;
    const uri = atUriForWatch({ ...record, authorDid: did });
    const current = this.map[record.postId];
    if (isLive(current)) {
      this.map = {
        ...this.map,
        [record.postId]: {
          ...current,
          uri,
          authorDid: current.authorDid ?? did,
          updatedAt: this._nowIso(),
        },
      };
      this._commit();
    }
    return uri;
  }

  // Internals

  /**
   * The watch map as the page may see it: without the entries held for Undo and the replies that
   * are too deep or in branches that are off. Never save it or merge it, or they would be lost for good.
   * @returns {object} WatchMap
   */
  _shown() {
    const { map, holds } = this;
    // It can tell where entries stored without their place are
    const version = pathsVersion();
    // The feed asks once per post
    const { shown } = this;
    if (shown?.map !== map || shown.holds !== holds || shown.version !== version) {
      const result = { ...map };
      for (const record of liveWatches(map)) {
        result[record.postId] = holds.reduce(
          (left, hold) => withoutSelected(left, hold, record.updatedAt),
          withoutUnreported(record, placeIn(record))
        );
      }
      this.shown = { map, holds, version, result };
    }
    return this.shown.result;
  }

  /**
   * What a selection names now. A post is named in every watch, as a reply and as a quote, as
   * reading it marks it everywhere; a repost only in its own watch.
   * @param {Map<string, Set<string>>} selection as for `dismiss`
   * @param {string[]} [uris] posts named apart from any watch
   * @returns {{posts: Set<string>, reposts: Map<string, Set<string>>}} entry keys: those of
   *   replies and quotes, and those of reposts by watched post
   */
  _resolve(selection, uris = []) {
    const shown = this._shown();
    const posts = new Set(uris.flatMap((uri) => [`reply:${uri}`, `quote:${uri}`]));
    const reposts = new Map();
    for (const [postId, keys] of selection) {
      const all = keys.has(ALL_ENTRIES) && isLive(shown[postId]) ? entryKeys(shown[postId]) : [];
      const named = [...keys, ...all].filter((key) => key !== ALL_ENTRIES);
      const isRepost = (key) => key.startsWith('repost:');
      reposts.set(postId, new Set(named.filter(isRepost)));
      for (const key of named.filter((k) => !isRepost(k))) {
        const uri = key.slice(key.indexOf(':') + 1);
        posts.add(`reply:${uri}`).add(`quote:${uri}`);
      }
    }
    return { posts, reposts };
  }

  /**
   * Remove the entries of a resolved selection for good.
   * @returns {boolean} whether any were left, and so whether it was saved and the page told
   */
  _dismissResolved(resolved) {
    this._refresh();
    const nowIso = this._nowIso();
    const changed = liveWatches(this.map)
      .map((record) => [record, withoutSelected(record, resolved, nowIso)])
      .filter(([before, after]) => after !== before)
      .map(([, after]) => [after.postId, after]);
    if (changed.length === 0) return false;
    this.map = { ...this.map, ...Object.fromEntries(changed) };
    this._commit();
    return true;
  }

  /**
   * Bring a stopped watch back as it was, unless it was started again meanwhile.
   * @param {object} record as it was
   * @returns {boolean} false if as many as possible are watched
   */
  _restore(record) {
    this._refresh();
    const { postId } = record;
    if (this.isWatched(postId)) return true;
    if (!canAddWatch(this.map)) return false;
    const restored = restoreWatch(record, this.map[postId], this._nowIso());
    this.map = { ...this.map, [postId]: restored };
    // Some may have been read meanwhile
    this._copyReadTimes();
    this._commit();
    return true;
  }

  /** Whether a watch is live, still checked and reports replies. */
  _reportsReplies(record) {
    if (!isLive(record) || record.unavailable) return false;
    return resolveKinds(record, this.follow).replies;
  }

  /**
   * The watches that report the replies to a reply, as a post above it is watched and they are
   * within the depth, nearest first; none while disabled. Where the reply is comes from the threads
   * this tab has loaded, and from the watches that list it.
   * @param {string|undefined} uri
   * @returns {{record: object, path: string[]}[]} `path`: the replies between the two
   */
  _watchesAbove(uri) {
    if (!this.enabled || !uri) return [];
    const listed = this._listedPlaces().get(uri.split('/').pop());
    const ids = new Set([...(listed?.keys() ?? []), ...pathOf(uri).map(({ rkey }) => rkey)]);
    return [...ids]
      .map((id) => this.map[id])
      .filter((record) => this._reportsReplies(record))
      .map((record) => {
        const places = [listed?.get(record.postId), pathBelow(uri, record.postId)].filter(Boolean);
        const paths = places.map(({ path }) => path).sort((a, b) => b.length - a.length);
        // Each is right or too high
        const levels = places.map(({ replyLevel }) => replyLevel).filter(Boolean);
        return { record, path: paths[0], replyLevel: levels.sort((a, b) => a - b)[0] };
      })
      .filter(({ record, replyLevel }) => coversRepliesTo(record, replyLevel))
      .sort((a, b) => a.path.length - b.path.length);
  }

  /**
   * Where each listed reply is in the watches that list it.
   * @returns {Map<string, Map<string, {path: string[], replyLevel?: number}>>} by the reply's rkey,
   *   then by the watched post's
   */
  _listedPlaces() {
    const { map } = this;
    // Every bell on the page asks
    if (this.listedPlaces?.map !== map) {
      const byRkey = new Map();
      for (const record of liveWatches(map)) {
        for (const entry of record.unseen ?? []) {
          if (!byRkey.has(entry.rkey)) byRkey.set(entry.rkey, new Map());
          const place = { path: entry.path ?? [], replyLevel: replyLevelOfEntry(record, entry) };
          byRkey.get(entry.rkey).set(record.postId, place);
        }
      }
      this.listedPlaces = { map, byRkey };
    }
    return this.listedPlaces.byRkey;
  }

  /** A record with what this tab knows of the places that older versions stored without. */
  _withPlaces(record) {
    const unseen = (record.unseen || []).map((entry) => {
      if (entry.path && entry.level) return entry;
      const below = pathBelow(entry.uri, record.postId);
      if (!below?.isComplete) return entry;
      return { ...entry, path: entry.path ?? below.path, level: entry.level ?? below.level };
    });
    return { ...record, unseen };
  }

  /** The unread replies that show, each once however many watches list it. */
  _unreadReplies() {
    const listed = liveWatches(this._shown()).flatMap((record) => record.unseen || []);
    return new Set(listed.filter(isUnread).map((entry) => entry.rkey));
  }

  /** The URIs of the replies and quotes that the watches list, as stored: another tab may have. */
  _storedPosts() {
    const listed = liveWatches(this.store.load()).flatMap((record) =>
      markedEntries(withoutUnreported(record, placeIn(record)))
    );
    return new Set(listed.map(({ uri }) => uri));
  }

  /** The reply and quote entries for a post in live watches; none while disabled. */
  _entriesOf(postId) {
    if (!this.enabled) return [];
    return liveWatches(this._shown()).flatMap(markedEntries).filter(isPost(postId));
  }

  _nowIso() {
    return new Date(this.now()).toISOString();
  }

  _commit() {
    this.map = this.store.save(this.map);
    this.notify();
  }

  _setFollow(follow) {
    if (!follow) return;
    this.follow = { reposts: Boolean(follow.reposts), quotes: Boolean(follow.quotes) };
  }

  /** Pick up what other tabs saved since this tab last read storage. */
  _refresh() {
    this.map = mergeWatchMaps(this.store.load(), this.map);
    this._copyReadTimes();
  }

  /**
   * Copy the script's read state into the replies and quotes of live watches, so one read
   * elsewhere (or whose mark an older version dropped) stays read. Saved with the next change.
   * One already hidden keeps its read time, as a later one would list it again.
   */
  _copyReadTimes() {
    const nowMs = this.now();
    const next = { ...this.map };
    for (const record of liveWatches(this.map)) {
      next[record.postId] = mapMarked(record, (entry) =>
        isReadHidden(entry, nowMs) ? entry : withRead(entry, this.readTimeOf(entry.rkey))
      );
    }
    this.map = next;
  }

  /**
   * Reload from storage when the page becomes visible, so the badge, the Watched tab and
   * the feed are current before the poller's catch-up round. Subscribes once.
   */
  _watchVisibility() {
    if (this.stopVisibility) return;
    const visibility =
      this.visibility ?? (typeof document === 'undefined' ? null : defaultVisibility());
    if (!visibility) return;
    this.stopVisibility = visibility.onChange(() => {
      if (visibility.isHidden() || !this.store) return;
      this._refresh();
      this.notify();
    });
  }

  /** Create the poller if there is an API to poll with; returns it or null. */
  _ensurePoller() {
    if (this.poller || !this.api) return this.poller;
    this.poller = this.createPoller({
      api: this.api,
      getWatches: () => liveWatches(this.map),
      resolveUri: (record) => this.resolveUri(record),
      onResult: (postId, result) => this.handleResult(postId, result),
      onRoundDone: () => this.handleRoundDone(),
      getOptions: () => this.follow,
      // The stored copy: the menu may have changed the kinds since the round began
      getKinds: (record) => resolveKinds(this.map[record.postId] ?? record, this.follow),
      intervalMs: this.intervalMs,
      timers: this.timers ?? defaultTimers(),
      visibility: this.visibility ?? defaultVisibility(),
    });
    return this.poller;
  }

  /** Check one watch outside a round; its result never toasts. */
  _checkNow(postId) {
    if (!this.poller || !this.api) return;
    this.checkingNow.add(postId);
    Promise.resolve(this.poller.checkNow(postId))
      .catch((error) => console.warn('Watch check failed:', postId, error))
      .finally(() => this.checkingNow.delete(postId));
  }
}

/** The app singleton; handlers and components import it. */
export const watchService = new WatchService();
