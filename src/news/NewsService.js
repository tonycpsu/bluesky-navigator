// Bluesky's own notifications of the account whose app password is set: what of them is news in the
// notification bar, and which get a toast. It never touches `window` or `document`; main.js passes
// in the browser glue. The rules are in newsRecords.js.
//
// All tabs share one stored record per account. It is read right before each change and written at
// once, with no `await` between, or what another tab saved meanwhile would be lost.

import { createTabClaim } from '../topics/tabClaim.js';
import { PollerTimeouts, REAL_TIMERS, REAL_VISIBILITY, withTimeout } from '../watch/pollerTools.js';
import { timeOf } from '../watch/times.js';
import {
  askToTell,
  clearNews,
  clearedAnswers,
  liveNews,
  markLooked,
  markRead,
  markShown,
  markToasted,
  markUnlooked,
  markWatched,
  mergeFetched,
  partialAtOf,
  newestAtOf,
  noteTold,
  pendingTell,
  prunedNews,
  reachOf,
  toNews,
} from './newsRecords.js';
import { createNewsLogin } from './newsLogin.js';
import { subjectNoun } from './newsToast.js';
import { SubjectPosts } from './SubjectPosts.js';

/** Dispatched on `document` whenever what `getNews` or `subjectOf` give may have changed. */
export const NEWS_CHANGED_EVENT = 'bsky-nav-news-changed';
/** How often all visible tabs together ask Bluesky. */
export const POLL_MS = 30 * 1000;
/** How often a tab looks at what the one that asks has stored. */
const PICK_UP_MS = 10 * 1000;
/** Notifications per request, the most Bluesky gives. */
const FETCH_LIMIT = 100;
/** Most pages of all kinds that one fetch reads. */
const MAX_PAGES = 3;
/** Most pages of answers alone that follow if those don't go back far enough: 200 are kept. */
const MAX_ANSWER_PAGES = 2;
/** How long after a request for older ones has failed they are asked for again, by any tab. */
const CATCH_UP_MS = 5 * 60 * 1000;
/** How long a toast waits for the post that was liked. */
const SUBJECT_WAIT_MS = 3 * 1000;
/** Most toasts shown after one request; the bar lists the rest. */
const MAX_TOASTS = 20;
/** How many notifications bsky.app looks at to count the unread ones. */
const COUNT_LIMIT = 40;
/** How long a tab may take to tell Bluesky something before another one tries. */
const TELL_MS = 90 * 1000;
/** For how long after the Watched tab was last seen open what Bluesky marks seen is due to it. */
const UNLOOKED_MS = 60 * 1000;

const NEWS_GM_PREFIX = 'bluesky_navigator_news_';
const CLAIM_GM_PREFIX = 'bluesky_navigator_news_claim_';
const TELL_GM_PREFIX = 'bluesky_navigator_news_tell_';

const ANSWER_REASONS = ['reply', 'mention', 'quote'];
const ANSWER_KINDS = new Set(ANSWER_REASONS);
/** The kinds that say nothing about which post they are about. */
const needsSubject = ({ kind, subjectUri }) =>
  (kind === 'like' || kind === 'repost') &&
  Boolean(subjectUri) &&
  subjectNoun(subjectUri) === 'post';

export class NewsService {
  constructor() {
    this.api = null;
    this.timers = REAL_TIMERS;
    this.visibility = REAL_VISIBILITY;
    this.timeouts = null;
    this.subjects = null;
    // The claims of one account, `{did, fetching, telling}`
    this.claimsOf = null;
    this.tabId = Math.random().toString(36).slice(2);
    // Sets of ids left out of `getNews` while Undo is offered
    this.holds = [];
    // What the page was last told is listed, and the newest notification it came with, `{did, at}`
    this.toldNews = '[]';
    this.toldNewest = null;
    this.isPolling = false;
    // When a fetch last failed
    this.failedAtMs = null;
    // Whether this tab is telling Bluesky what is seen, and whether that failed last time
    this.isTelling = false;
    this.hasTellFailed = false;
    // What the reader has in front of them on the Notifications page (see `setNotificationsPage`),
    // and whether its likes and follows were cleared for that
    this.page = null;
    this.isLooked = false;
    // Until when they had Bluesky's list there before
    this.lookedAt = null;
    // Whether getting older notifications failed last time
    this.hasCatchUpFailed = false;
    // Whether to ask Bluesky without waiting for the next turn
    this.mustAsk = false;
    /** Fulfilled once the login is there, so that `getNews` gives what is stored. */
    this.ready = new Promise((resolve) => (this._tellReady = resolve));
  }

  /**
   * Start asking for notifications. Without `api` nothing ever happens.
   * @param {object} options
   * @param {object} [options.api] BlueskyAPI, or undefined without the app-password login
   * @param {(key: string, fallback: any) => any} options.getValue GM_getValue
   * @param {(key: string, value: string) => void} options.setValue GM_setValue
   * @param {() => string[]} [options.listValues] GM_listValues
   * @param {() => {repliesOn: boolean, likesOn: boolean, toastsOn: boolean}} options.getSettings the
   *   settings as stored now, as another tab may have changed them
   * @param {(postId: string) => string|undefined} options.readTimeOf as for the WatchService
   * @param {(posts: {uri: string, at: string}[]) => Set<string>} options.takenPosts which of these
   *   posts belong to a watch
   * @param {() => Set<string>|null} [options.listedUnwatched] while watching threads is turned off,
   *   the posts the stored watches list, which nothing else shows then; otherwise null
   * @param {(uris: string[]) => void} [options.dismissPosts] takes posts out of the watches that
   *   list them; called again and again for the same ones
   * @param {(did: string) => boolean} [options.isPageAccount] whether bsky.app is signed in as it
   * @param {(count: number, did: string) => void} [options.showUnread] sets Bluesky's own badge
   * @param {(toasts: {item: object, subject: object|null|undefined}[]) => void} options.showToasts
   *   gets NewsItems, newest first, with the view of the post liked or reposted if it is known
   * @param {() => void} options.notify dispatches NEWS_CHANGED_EVENT
   * @param {object} [options.timers]
   * @param {object} [options.visibility]
   */
  init({
    api,
    getValue,
    setValue,
    listValues = () => [],
    getSettings,
    readTimeOf,
    takenPosts,
    listedUnwatched = () => null,
    dismissPosts = () => {},
    isPageAccount = () => true,
    showUnread = () => {},
    showToasts,
    notify,
    timers = REAL_TIMERS,
    visibility = REAL_VISIBILITY,
  }) {
    Object.assign(this, { getValue, setValue, timers });
    this._prune(listValues);
    if (!api) return;
    const { now } = timers;
    this.logIn = createNewsLogin({ api, getValue, setValue, now });
    Object.assign(this, { api, getValue, setValue, getSettings, readTimeOf, takenPosts });
    Object.assign(this, { listedUnwatched, dismissPosts, isPageAccount, showUnread });
    Object.assign(this, { showToasts, notify, timers, visibility });
    this.timeouts = new PollerTimeouts(timers);
    this.subjects = new SubjectPosts({
      getPosts: (uris) => api.getPosts(uris),
      timers,
      onLoaded: () => this.notify(),
      isNeeded: (uri) => this.getNews().some(({ subjectUri }) => subjectUri === uri),
      canAsk: () => !visibility.isHidden(),
    });
    visibility.onChange(() => {
      if (visibility.isHidden()) {
        this.timeouts.unschedule();
        return;
      }
      this._tellIfChanged();
      this._poll();
    });
    this._poll();
  }

  /** Empty what is too old, of every account: nothing is fetched any more for one no longer used. */
  _prune(listValues) {
    try {
      const keys = listValues();
      const prefixes = [CLAIM_GM_PREFIX, TELL_GM_PREFIX];
      for (const key of keys.filter((name) => name.startsWith(`${NEWS_GM_PREFIX}did:`))) {
        const did = key.slice(NEWS_GM_PREFIX.length);
        const stored = this._read(did);
        const next = prunedNews(stored, this.timers.now());
        if (next === null) {
          const names = [key, ...prefixes.map((prefix) => prefix + did)];
          const isLeft = (name) => keys.includes(name) && this.getValue(name, 'null') !== 'null';
          names.filter(isLeft).forEach((name) => this.setValue(name, 'null'));
        } else if (next !== stored) this.setValue(key, JSON.stringify(next));
      }
    } catch (error) {
      console.warn('Dropping old notifications failed:', error);
    }
  }

  /**
   * What the bar lists, newest first, by the settings for each kind. Empty until the login is there,
   * as only that tells whose notifications to show.
   * @returns {object[]} NewsItem[]
   */
  getNews() {
    if (!this._did()) return [];
    const { repliesOn, likesOn } = this.getSettings();
    return this._live(this._read()).filter(({ kind }) =>
      ANSWER_KINDS.has(kind) ? repliesOn : likesOn
    );
  }

  /**
   * The post a like, repost, reply or quote is about.
   * @param {string} uri a NewsItem's `subjectUri`
   * @returns {object|null|undefined} the post view; null if the post is gone; undefined if it isn't
   *   known yet. Then it is asked for, and NEWS_CHANGED_EVENT tells once it is there
   */
  subjectOf(uri) {
    return uri ? this.subjects?.get(uri) : undefined;
  }

  /**
   * Take items out of the list for good.
   * @param {Iterable<string>} ids
   */
  clear(ids) {
    this._change((record) => clearNews(record, ids));
  }

  /**
   * Hide items from this page while Undo is offered. Nothing is saved until `commit`, which saves
   * before it returns, so that it works while the page is being left.
   * @param {Iterable<string>} ids
   * @param {object} [options]
   * @param {boolean} [options.isAll] tell Bluesky too, once it is committed, that all this page was
   *   told of is seen, unless the settings leave out all of it
   * @returns {{commit: () => void, cancel: () => void, pending: object}} only the first call of
   *   either counts; `pending` is what is held, for `applyPending` in any tab
   */
  hold(ids, { isAll = false } = {}) {
    const held = new Set(ids);
    const did = this._did();
    // Not what another tab has fetched since
    const isKnown = this.toldNewest?.did === did && this._isListWanted();
    const newestAt = isAll && isKnown ? this.toldNewest.at : null;
    const news = {
      ...{ did, ids: [...held] },
      // One as old as the time told stays unseen on Bluesky
      ...(newestAt && { seenUntil: new Date(timeOf(newestAt) + 1).toISOString() }),
    };
    this.holds = [...this.holds, held];
    this._tellIfChanged();
    const release = () => {
      const isHeld = this.holds.includes(held);
      this.holds = this.holds.filter((h) => h !== held);
      return isHeld;
    };
    return {
      commit: () => {
        if (release()) this.applyPending(news);
      },
      cancel: () => {
        if (release()) this._tellIfChanged();
      },
      pending: did ? { news } : {},
    };
  }

  /**
   * Clear what a hold covered, also one of a tab that is gone, for the account it was held for. What
   * Bluesky is to be told is stored with it, until that has worked.
   * @param {{did: string, ids: string[], seenUntil?: string}} news from a hold's `pending`
   */
  applyPending({ did, ids, seenUntil }) {
    this._change((stored) => {
      const record = ids.length > 0 ? clearNews(stored, ids) : stored;
      return seenUntil ? askToTell(record, seenUntil) : record;
    }, did);
    if (seenUntil) this._tellBluesky(did);
  }

  /**
   * What the reader has in front of them on the Notifications page. Bluesky's own list clears likes,
   * reposts and follows. bsky.app marks all as seen as it loads that, also behind the Watched tab,
   * which clears nothing.
   * @param {'list'|'watched'|null} page null: neither
   */
  setNotificationsPage(page) {
    if (page === this.page) return;
    // Until now they may have seen what no fetch has found yet
    if (this.page === 'list' && this.isLooked) this.lookedAt = this._nowIso();
    this.page = page;
    this.isLooked = false;
    this._followPage();
  }

  /**
   * bsky.app says that nothing is unread any more. If that is as its list shows, what is still listed
   * here goes now, not at the next turn.
   */
  noteAllSeen() {
    // It can be of another account, and isn't said to be
    if (this.page !== 'list' || !this._isPageOurs()) return;
    this.mustAsk = true;
    if (!this.isPolling) this._poll();
  }

  /**
   * Mark all up to a time as seen on Bluesky, which clears its badge on every device. Does nothing
   * if Bluesky has a later time by now, which this would take back.
   * @param {string} untilIso
   * @param {string} did the account it is for, as in a hold's `pending`
   * @returns {Promise<void>} rejects if that fails, or another account is logged in
   */
  async markAllSeen(untilIso, did) {
    if ((await this._login()) !== did) throw new Error('Another account is logged in');
    // Asked for anew: another device may have seen more since the last fetch
    const { notifications = [], seenAt } = await withTimeout(
      this.timers,
      this.api.getNotifications(COUNT_LIMIT)
    );
    if (timeOf(seenAt) < timeOf(untilIso)) {
      if (this._did() !== did) throw new Error('Another account is logged in');
      await withTimeout(this.timers, this.api.markNotificationsSeen(untilIso));
    }
    // bsky.app asks seldom while its badge shows, and at 30 not at all
    const isUnread = (n) => !n.isRead && timeOf(n.indexedAt) >= timeOf(untilIso);
    this.showUnread(notifications.filter(isUnread).length, did);
  }

  /**
   * The reader marked posts read or unread.
   * @param {Map<string, boolean>} changes post id -> whether it is now read
   */
  notePostsRead(changes) {
    const did = this._did();
    if (!did) return;
    // Asked for every post that is read, and few of them are listed
    const text = this.getValue(NEWS_GM_PREFIX + did, null) ?? '';
    if (![...changes.keys()].some((postId) => text.includes(postId))) return;
    this._change((record) => markRead(record, changes, this.timers.now()));
  }

  /**
   * Whether a post had a toast here or was cleared, for the toasts of watches.
   * @param {string} uri
   * @returns {boolean}
   */
  wasToasted(uri) {
    if (!this._did()) return false;
    return Boolean(
      this._read()?.items?.some((item) => item.uri === uri && (item.toasted || item.cleared))
    );
  }

  /** The watches have changed. Call it before the page is told, or it would list a reply twice. */
  noteWatches() {
    this._change((record) => record);
  }

  /** The settings have changed. */
  applyConfig() {
    if (!this.api) return;
    this._tellIfChanged();
    this._poll();
  }

  /**
   * The newest notification, for the toasts' test mode.
   * @returns {Promise<{item: object, subject: object|null|undefined}|null>} null if there is none,
   *   or it isn't one that is listed
   */
  async fetchLatest() {
    if (!(await this._login())) return null;
    const { notifications } = await withTimeout(this.timers, this.api.getNotifications(1));
    const item = toNews(notifications?.[0]);
    return item && (await this._withSubjects([item]))[0];
  }

  // Internals

  _did() {
    return this.api?.agent?.session?.did ?? null;
  }

  /** @returns {Promise<string|null>} the account's DID; null if a refused login has to wait */
  async _login() {
    await withTimeout(this.timers, this.logIn());
    return this._did();
  }

  _nowIso() {
    return new Date(this.timers.now()).toISOString();
  }

  /**
   * Whether bsky.app is signed in as the app password's account. If that can't be told, as when its
   * storage is blocked, it counts as another: its page clears nothing here at once and its badge
   * isn't set. Likes then go at the next fetch, as Bluesky has them as seen, also behind the Watched tab.
   */
  _isPageOurs() {
    const did = this._did();
    return Boolean(did) && this.isPageAccount(did);
  }

  _isListWanted() {
    const { repliesOn, likesOn } = this.getSettings();
    return repliesOn || likesOn;
  }

  _isFetchWanted() {
    return this._isListWanted() || this.getSettings().toastsOn;
  }

  /** Whether any like, repost or follow is left, whatever the settings. */
  _hasReactions() {
    return this._live(this._read()).some(({ kind }) => !ANSWER_KINDS.has(kind));
  }

  /** Do what the Notifications page asks for, once the login tells whose news these are. */
  _followPage() {
    if (this.page === null || this.isLooked || !this._isPageOurs()) return;
    if (this.page === 'list') {
      this.isLooked = true;
      this._change(markLooked);
    } else {
      const until = new Date(this.timers.now() + UNLOOKED_MS).toISOString();
      this._change((record) => markUnlooked(record, until, this.lookedAt));
    }
  }

  /**
   * Tell Bluesky what the record says it is still to be told. One tab does; if it fails, that stays in
   * the record, for any tab to try again at its next turn.
   */
  async _tellBluesky(did) {
    if (!did || this.isTelling || !pendingTell(this._read(did))) return;
    const { telling: claim, tellKey } = this._claimsFor(did);
    const sinceMs = this.timers.now() - claim.read()?.startedAt;
    if (sinceMs >= 0 && sinceMs < TELL_MS) return;
    this.isTelling = true;
    let isDone = false;
    try {
      if (await claim.take()) {
        const until = pendingTell(this._read(did));
        const isOurs = (await this._login()) === did;
        if (until && isOurs) {
          await this.markAllSeen(until, did);
          this._change((record) => noteTold(record, until), did);
          this.hasTellFailed = false;
          isDone = true;
        }
      }
    } catch (error) {
      if (!this.hasTellFailed) console.warn('Marking all as seen failed, will retry:', error);
      this.hasTellFailed = true;
    }
    this.isTelling = false;
    if (claim.isMine()) this.setValue(tellKey, 'null');
    // There may be more by now
    if (isDone) this._tellBluesky(did);
  }

  /** What is due now, and then again and again while the page is visible. */
  async _poll() {
    if (this.isPolling || this.visibility.isHidden()) return;
    this.isPolling = true;
    this.timeouts.unschedule();
    let waitMs = POLL_MS;
    try {
      waitMs = await this._fetchIfDue();
    } catch (error) {
      // Saying so each time would flood the console: only if one, of any tab, has worked since
      const hasWorked = timeOf(this._read()?.askedAt) > this.failedAtMs;
      if (this.failedAtMs === null || hasWorked) {
        console.warn('Fetching notifications failed, will retry:', error);
      }
      this.failedAtMs = this.timers.now();
    }
    this.isPolling = false;
    if (this.visibility.isHidden()) return;
    this.timeouts.schedule(() => this._poll(), this.mustAsk ? 0 : waitMs);
  }

  /** @returns {Promise<number>} in how many ms to call it again */
  async _fetchIfDue() {
    // Another tab's find or change of the settings, and a watch begun before the login was there
    this.noteWatches();
    this._followPage();
    this._tellBluesky(this._did());
    const mustAsk = this.mustAsk;
    this.mustAsk = false;
    if (!this._isFetchWanted()) return POLL_MS;
    if (this.api.isRateLimited()) return PICK_UP_MS;
    const wasLoggedIn = Boolean(this._did());
    const did = await this._login();
    if (!did) return POLL_MS;
    if (!wasLoggedIn) {
      this.noteWatches();
      this._followPage();
      this._tellBluesky(did);
    }
    this._tellReady();
    const { fetching: claim } = this._claimsFor(did);
    const isUrgent = mustAsk && this._hasReactions();
    const sinceMs = this.timers.now() - claim.read()?.startedAt;
    // One ahead of now is from before the clock was set back
    if (!isUrgent && sinceMs >= 0 && sinceMs < POLL_MS)
      return Math.min(POLL_MS - sinceMs, PICK_UP_MS);
    if (!(await claim.take())) return PICK_UP_MS;
    if (!this.visibility.isHidden() && this._did() === did) await this._fetch(did);
    return POLL_MS;
  }

  _claimsFor(did) {
    if (this.claimsOf?.did !== did) {
      const { getValue, setValue, timers, tabId } = this;
      const claimOf = (key) => createTabClaim({ key, getValue, setValue, timers, tabId });
      const tellKey = TELL_GM_PREFIX + did;
      const fetching = claimOf(CLAIM_GM_PREFIX + did);
      this.claimsOf = { did, fetching, telling: claimOf(tellKey), tellKey };
    }
    return this.claimsOf;
  }

  /** @param {string} did the account logged in now, whose answer it is also if that changes */
  async _fetch(did) {
    const askedAtMs = this.timers.now();
    const fetched = await this._fetchPages(did);
    const { toastsOn } = this.getSettings();
    // Nobody would see them in a tab hidden meanwhile, or they are another account's: the next
    // request brings them
    const isWaiting = toastsOn && (this.visibility.isHidden() || this._did() !== did);
    let shown = [];
    this._change((stored) => {
      const merged = mergeFetched(stored, { ...fetched, askedAtMs }, this.timers.now());
      const record = this._withWatched(merged);
      if (isWaiting) return record;
      const fresh = this._live(record).filter((item) => !item.isRead && !item.isShown);
      const isAnswer = ({ kind }) => ANSWER_KINDS.has(kind);
      const answersFirst = [...fresh.filter(isAnswer), ...fresh.filter((item) => !isAnswer(item))];
      const chosen = new Set(answersFirst.slice(0, toastsOn ? MAX_TOASTS : 0));
      shown = fresh.filter((item) => chosen.has(item));
      const idsOf = (items) => items.map(({ id }) => id);
      // Also with toasts off, or turning them on would bring them all at once
      return markToasted(markShown(record, idsOf(fresh)), idsOf(shown));
    }, did);
    const ready = shown.filter((item) => !needsSubject(item));
    const waiting = shown.filter(needsSubject);
    if (ready.length > 0) this.showToasts(ready.map((item) => ({ item })));
    if (waiting.length === 0) return;
    const toasts = await this._withSubjects(waiting);
    if (this._did() === did) this.showToasts(toasts);
  }

  /**
   * The newest notifications and, if one request doesn't reach back to the last fetch, what is
   * missing: a few pages more, and then only answers, as very many likes can come at once.
   * @returns {Promise<object>} as for `mergeFetched`. If one of the requests after the first fails, what
   *   came is `isPartial`, and for some minutes nothing more than the first page is asked for
   */
  async _fetchPages(did) {
    const ask = async (cursor, reasons) => {
      if (this._did() !== did) throw new Error('Another account is logged in');
      return withTimeout(this.timers, this.api.getNotifications(FETCH_LIMIT, cursor, reasons));
    };
    const first = await ask();
    const stored = this._read(did);
    const fromMs = reachOf(stored, first.seenAt, this.timers.now());
    const isShort = ({ notifications = [], cursor }) =>
      Boolean(cursor) && !notifications.some((n) => timeOf(n?.indexedAt) <= fromMs);
    if (!isShort(first)) return first;
    const sinceMs = this.timers.now() - timeOf(partialAtOf(stored));
    if (sinceMs >= 0 && sinceMs < CATCH_UP_MS) return { ...first, isPartial: true };

    let pages = first;
    let answers = { notifications: [] };
    const more = async ({ notifications, cursor }, reasons) => {
      const next = await ask(cursor, reasons);
      return { notifications: [...notifications, ...next.notifications], cursor: next.cursor };
    };
    const result = () => ({ ...pages, seenAt: first.seenAt, answers: answers.notifications });
    try {
      for (let i = 1; i < MAX_PAGES && isShort(pages); i += 1) pages = await more(pages);
      if (isShort(pages)) {
        answers = await more(answers, ANSWER_REASONS);
        for (let i = 1; i < MAX_ANSWER_PAGES && isShort(answers); i += 1) {
          answers = await more(answers, ANSWER_REASONS);
        }
      }
      this.hasCatchUpFailed = false;
      return result();
    } catch (error) {
      if (!this.hasCatchUpFailed) console.warn('Fetching older notifications failed:', error);
      this.hasCatchUpFailed = true;
      return { ...result(), isPartial: true, partialAt: this._nowIso() };
    }
  }

  /**
   * Items with the posts they are about, for those that say nothing of it themselves. Without them if
   * looking them up takes long.
   */
  async _withSubjects(items) {
    const uris = items.filter(needsSubject).map(({ subjectUri }) => subjectUri);
    let timer;
    const timeout = new Promise((resolve) => {
      timer = this.timers.setTimeout(resolve, SUBJECT_WAIT_MS);
    });
    await Promise.race([this.subjects.load(uris), timeout]);
    this.timers.clearTimeout(timer);
    return items.map((item) => ({
      item,
      subject: needsSubject(item) ? this.subjects.posts.get(item.subjectUri) : undefined,
    }));
  }

  /** The items of a record that are listed, but for those held for Undo. */
  _live(record) {
    const { readTimeOf } = this;
    const released = this.listedUnwatched();
    return liveNews(record, { nowMs: this.timers.now(), readTimeOf, released }).filter(
      ({ id }) => !this.holds.some((held) => held.has(id))
    );
  }

  /** A record that knows which of its posts belong to a watch now; the same one if it did. */
  _withWatched(record) {
    const items = liveNews(record, { nowMs: this.timers.now() });
    return markWatched(record, this.takenPosts(items.map(({ uri, at }) => ({ uri, at }))));
  }

  _read(did = this._did()) {
    try {
      return JSON.parse(this.getValue(NEWS_GM_PREFIX + did, 'null'));
    } catch {
      return null;
    }
  }

  /**
   * Change an account's stored record, and tell the page if that changes what is listed.
   * @param {(record: object|null) => object|null} change gives what it got if there is nothing to do
   * @param {string|null} [did]
   */
  _change(change, did = this._did()) {
    if (!this.api || !did) return;
    const stored = this._read(did);
    const next = this._withWatched(change(stored));
    if (next !== stored) this.setValue(NEWS_GM_PREFIX + did, JSON.stringify(next));
    // A watch finds a reply minutes after Bluesky tells of it, and would list it as new. Taking it out
    // there leads back here
    const cleared = clearedAnswers(next);
    if (cleared.length > 0) this.dismissPosts(cleared);
    this._tellIfChanged();
  }

  _tellIfChanged() {
    const did = this._did();
    this.toldNewest = did && { did, at: newestAtOf(this._read()) };
    const news = JSON.stringify(this.getNews());
    if (news === this.toldNews) return;
    this.toldNews = news;
    this.notify();
  }
}

/** The app singleton. */
export const newsService = new NewsService();
