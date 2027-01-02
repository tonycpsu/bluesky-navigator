// The notification bar: what is new in watched threads and topics and among Bluesky's own
// notifications, in the status bar's row, and the panel that lists it. The panel is in the bar, which
// stays through page changes. It lies over the page and above the row, whose height alone counts as
// the bar's (BAR_ROW_SELECTOR).

import { guardButtonKeys, ignoreHeldKey } from '../buttonKeys.js';
import { showMessageToast } from '../markdownLinks/backupPost.js';
import { NEWS_CHANGED_EVENT } from '../news/NewsService.js';
import { renderPostHtml } from '../renderPost.js';
import {
  actionOn,
  isRepostMenuOpenFrom,
  onPostAction,
  openSidecarRepostMenu,
  toggleSidecarAction,
} from '../sidecarActions.js';
import { showMuteToast } from '../topics/muteToast.js';
import { muteTopic } from '../topics/muteTopic.js';
import { LIMIT_MESSAGE, TOPICS_OFF_MESSAGE } from '../topics/topicsPanel.js';
import { TopicPosts } from '../topics/TopicPosts.js';
import { TOPICS_CHANGED_EVENT } from '../topics/TopicService.js';
import { announceToScreenReader, isModalOpen, isUserTyping } from '../utils.js';
import { REAL_TIMERS } from '../watch/pollerTools.js';
import { learnPost } from '../watch/replyPaths.js';
import {
  WATCH_BUTTON_CLASS,
  installWatchButtonClicks,
  onBellPress,
  noteLimit,
  openBellMenu,
  pressBell,
  refreshWatchButtons,
} from '../watch/watchButton.js';
import { watchStoppedMessage } from '../watch/watchCopy.js';
import { watchMenuAnchor } from '../watch/watchMenu.js';
import { OPEN_WATCHED_TAB_EVENT, WATCH_CHANGED_EVENT } from '../watch/WatchService.js';
import {
  PANEL_HTML,
  ROWS_PER_PAGE,
  barItems,
  rowBellInfo,
  summaryHtml,
  toggleLabel,
} from './barHtml.js';
import {
  arrange,
  buildGroups,
  extendOrder,
  groupId,
  rowId,
  shownKeys,
  startsCollapsed,
  summarize,
  visibleRows,
} from './barModel.js';
import { BarPanel } from './BarPanel.js';
import { clearGroups } from './clearing.js';
import { HoverPost } from './HoverPost.js';
import { createNewsAnnouncer } from './newsAnnouncer.js';
import { OpenPost } from './OpenPost.js';
import { pressPanelKey } from './panelKeys.js';
import { PostLoader } from './PostLoader.js';
import { TASK_SELECTOR, TaskButtons } from './TaskButtons.js';
import { tickerTopics } from './tickerTopics.js';
import { TopicsBarPlace } from './TopicsBarPlace.js';
import { TopicPostPreview } from './TopicPostPreview.js';
import { TOGGLE_TOPICS_EVENT, TopicsList } from './TopicsList.js';
import { TICKER_SELECTOR, TopicTicker } from './TopicTicker.js';

/** Dispatched on `document` to go to the panel, which opens if needed, or to close it from there. */
export const TOGGLE_BAR_EVENT = 'bsky-nav-toggle-bar';

const PANEL_ID = 'bsky-nav-bar-panel';
const TOGGLE_CLASS = 'bsky-nav-bar-toggle';
const OPEN_KEY = 'bsky-nav-bar-open';
/** How often the times in the open panel are brought up to date. */
const TIMES_MS = 60 * 1000;
/** The keys that go through the topics bar, and the least time between two steps of a held one. */
const STEP_KEYS = new Map([
  ['}', ['stepTopic', 1]],
  ['{', ['stepTopic', -1]],
  [']', ['stepPost', 1]],
  ['[', ['stepPost', -1]],
]);
const STEP_MS = 450;
/** Where the bar has no room for the page's counts, which are in the panel then (as in style.css). */
const NARROW = '(max-width: 800px)';

const isTextField = (el) => Boolean(el?.matches('input, textarea') || el?.isContentEditable);
const hasModifier = (event) => event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;

/** The keys that do something to the row the reader is on. */
const ROW_KEYS = new Set(['Enter', 'x', 'l', 'p', 'P', 'w', 'W', 'M']);

/** Whether an item of the panel is the heading of a watched thread. */
const isThreadHeading = (item) => item?.group.kind === 'thread' && item.id === item.group.key;

export class NotificationBar {
  constructor() {
    this.watchService = null;
    this.topicService = null;
    this.newsService = null;
    // Set for the first render with the news stored before: they come late, with the login
    this.isLoadingNews = false;
    this.uiManager = null;
    this.storage = null;
    this.pendingClears = null;
    this.markPostsRead = null;
    this.canShow = null;
    this.renderOptions = null;
    this.getNewsStyle = null;
    this.getButtonStyle = null;
    this.getTopicsBar = null;
    this.loader = null;
    this.isOpen = false;
    // While the panel is open: the groups expanded of those that start collapsed, the others and the
    // replies collapsed, how many rows groups list, the keys of all it has listed, in order (Undo puts
    // things back in their places), and the rows (rowId) of the topic posts read in it
    this.expanded = new Set();
    this.collapsed = new Set();
    this.shown = new Map();
    this.order = null;
    this.readTopicRows = new Set();
    // Also while it is open: the ids of the trending topics watched from their rows, which stay
    this.watchedTrends = new Set();
    // The OpenPost below the row the reader is on, or null
    this.reading = null;
    // The HoverPost: the post of the row the mouse is on
    this.hoverPost = null;
    this.groups = [];
    // The last "Mark all" (see clearGroups)
    this.clearing = null;
    this.returnFocus = null;
    this.renderFrame = null;
    this.timesTimer = null;
    // The bar's button, the markup in it, and whether that is news, in place of the page name
    this.button = null;
    this.summary = '';
    this.newsShown = false;
    // The TaskButtons beside it, which show nothing unless the settings say so
    this.tasks = null;
    // The TopicTicker in the line below the row, the TopicPosts it shows, and what shows those whole:
    // the HoverPost of their line and the TopicPostPreview beside the feed, once the settings want them
    this.ticker = null;
    this.topicPosts = null;
    this.hoverTopicPost = null;
    this.topicPreview = null;
    // When a key last went through them
    this.steppedAt = 0;
    // The TopicsList that opens from there
    this.topicsList = null;
    // The TopicsBarPlace of both
    this.topicsPlace = null;
    // The keys of `_groupKeys`, with those gone since the panel opened still in their places
    this.groupOrder = [];
    // Whether the press on the bar under way is a finger's
    this.isTouch = false;
    this.noteCount = createNewsAnnouncer({ announce: announceToScreenReader, timers: REAL_TIMERS });
    this.panel = new BarPanel({
      id: PANEL_ID,
      label: "What's new",
      html: PANEL_HTML,
      onCurrent: (item, how) => this._onCurrent(item, how),
      // It may keep a height it no longer needs only while the reader is in it
      onLeave: () => this._scheduleRender(),
    });
  }

  /**
   * Put the bar into the status bar, open if it was before a reload.
   * @param {object} options
   * @param {object} options.watchService
   * @param {object} options.topicService
   * @param {object} options.newsService
   * @param {object} options.uiManager the UIManager, initialized
   * @param {() => object} options.storage gives the tab's sessionStorage; it may throw
   * @param {object} options.pendingClears PendingClears, started
   * @param {(uris: string[]) => Promise<object[]>} options.getPosts post views, without those of
   *   posts that are gone
   * @param {(changes: Map<string, boolean>) => void} options.markPostsRead as in readPosts.js
   * @param {(post: object) => boolean} options.canShow whether a loaded post may be shown
   * @param {() => object} options.renderOptions for `renderPostHtml`
   * @param {() => 'Summary'|'Buttons'} options.getNewsStyle how the row shows what is new
   * @param {() => string} options.getButtonStyle how those buttons look, as in the settings
   * @param {object} options.topicSource from `createTopicSource`
   * @param {(handle: string) => boolean} options.isTimedOut whether an author is in a timeout
   * @param {() => {isOn: boolean, place: string, seconds: number, postCount: number,
   *   hasPostLine: boolean, hasPreview: boolean, isReduced: boolean}} options.getTopicsBar whether the
   *   trending topics have a line, where it is, how long each is shown, how many posts of each are,
   *   whether those are in a line and beside the feed, and whether nothing may move
   */
  init({
    watchService,
    topicService,
    newsService,
    uiManager,
    storage,
    pendingClears,
    getPosts,
    markPostsRead,
    canShow,
    renderOptions,
    getNewsStyle,
    getButtonStyle,
    topicSource,
    isTimedOut,
    getTopicsBar,
  }) {
    this.watchService = watchService;
    this.topicService = topicService;
    this.newsService = newsService;
    this.uiManager = uiManager;
    this.storage = storage;
    this.pendingClears = pendingClears;
    this.markPostsRead = markPostsRead;
    this.canShow = canShow;
    this.renderOptions = renderOptions;
    this.getNewsStyle = getNewsStyle;
    this.getButtonStyle = getButtonStyle;
    this.getTopicsBar = getTopicsBar;
    this.loader = new PostLoader({
      getPosts: async (uris) => {
        const posts = await getPosts(uris);
        // For their bells: a quote or a topic's post can be a reply in a watched thread
        posts.forEach(learnPost);
        return posts;
      },
    });
    onPostAction((change) => this.loader.noteAction(change));

    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.className = TOGGLE_CLASS;
    this.button.setAttribute('aria-controls', PANEL_ID);
    // On a page without a handler nothing else does
    installWatchButtonClicks();
    onBellPress((button) => {
      const item = this.panel.el.contains(button) ? this.panel.itemOf(button) : null;
      // Not that of the post open below a row
      if (!isThreadHeading(item)) return false;
      this._stopWatching(item);
      return true;
    });
    guardButtonKeys(`.${TOGGLE_CLASS}, ${TASK_SELECTOR}, ${TICKER_SELECTOR}`, {
      once: true,
    });
    uiManager.setToggle(this.button);
    const { news, tasks, info, controls, topics, topicPosts } = uiManager.getBarSections();
    this.tasks = new TaskButtons(tasks, {
      onPress: (key) => this._goToGroup(key),
      onMore: (key) => this._showGroup(key),
      onFocusLost: () => this.button.focus({ preventScroll: true }),
    });
    const summary = news.closest('.bsky-nav-bar-summary');
    this.topicPosts = new TopicPosts({
      source: topicSource,
      getTrends: () => topicService.getTrends(),
      earlierName: (trend) => topicService.earlierName(trend),
      isTimedOut,
      onRead: () => this._scheduleRender(),
    });
    this.ticker = new TopicTicker(topics, {
      postsEl: topicPosts,
      onPostsNeeded: (topicIds) => this.topicPosts.want(topicIds),
      postsOf: (topicId) => this.topicPosts.get(topicId),
      onPostChange: () => {
        this.hoverTopicPost?.update();
        this._updatePreview();
      },
      onPress: (topicId, options) => this._toggleTopics(topicId, options),
      onWatch: ({ trend, name }) => {
        if (this._toggleWatch({ ...trend, name })) this._render();
      },
      onMute: ({ trend, name }) => this._muteTicked({ ...trend, name }),
      onDismiss: (topic) => {
        this._dismiss(topic);
        this._render();
      },
      onFocusLost: () => this.button.focus({ preventScroll: true }),
    });
    // Ahead of the keys of both panels, which keep all others from the page
    window.addEventListener('keydown', (event) => this._onStepKey(event), true);
    this.topicsList = new TopicsList({
      closeOther: () => this.close({ restoreFocus: false }),
      onToggle: (isOpen) => this.ticker.setListOpen(isOpen),
      onFollow: (event, { trend }) =>
        this._follow(event, { group: { kind: 'trending' }, row: { trend } }),
      onWatch: ({ trend, name }) => {
        if (this._toggleWatch({ ...trend, name })) this._render();
      },
      onMute: ({ trend, name }) =>
        this._mute({ ...trend, name }, () => {
          if (this.topicsList.isOpen) this.topicsList.panel.focus(undefined, { isWaiting: true });
          else this._giveFocusBack(this.ticker.link);
        }),
      onDismiss: (topic) => this._dismiss(topic),
      onSeen: (topicIds) => {
        topicService.topicsListed(topicIds);
        // At once: opened again right away, it would still have them as new
        this._renderTopics();
      },
      giveFocusBack: (element) => this._giveFocusBack(element),
      getRoom: () => ({
        top: topics.parentElement.getBoundingClientRect().bottom,
        bottom: summary.getBoundingClientRect().top,
      }),
      onOther: () => this.open(),
      onAltW: () => this._openWatchedTab(),
    });
    topicPosts.after(this.topicsList.panel.el);
    this.topicsPlace = new TopicsBarPlace(topics.parentElement, {
      onMoved: ({ isTop, isOther }) => {
        this.ticker.moved();
        if (isOther) this.topicsList.setTop(isTop);
      },
    });
    document.addEventListener(TOGGLE_TOPICS_EVENT, () =>
      this.topicsList.toggleByKey(this.ticker.currentId)
    );
    window
      .matchMedia('(prefers-reduced-motion: reduce)')
      .addEventListener('change', () => this._scheduleRender());
    news.addEventListener('click', () => this.toggle({ isTouch: this.isTouch }));
    for (const section of [news, tasks]) {
      // The focus stays where it was, so that closing can give it back
      section.addEventListener('mousedown', (event) => event.preventDefault());
      section.addEventListener('pointerdown', (event) => {
        this.isTouch = event.pointerType === 'touch';
      });
      // Comes last: a click without a pointer, by a key, may be next
      section.addEventListener('click', () => (this.isTouch = false));
    }
    summary.before(this.panel.el);
    this.panel.el.addEventListener('mousedown', (event) => this._onMousedown(event));
    this.hoverPost = new HoverPost({
      panel: this.panel.el,
      itemOf: (target) => this.panel.itemOf(target),
      load: (uri) => this._postHtml(uri),
      isOpen: (item) => item.id === this.reading?.id,
      focusPanel: () => this.panel.focus(undefined, { reveal: false, isWaiting: true }),
    });
    const narrow = window.matchMedia(NARROW);
    const placeInfo = () => (narrow.matches ? this.panel.el.append(info) : controls.before(info));
    narrow.addEventListener('change', placeInfo);
    placeInfo();
    // On window, as the buttons and links of posts keep their clicks from the page
    window.addEventListener('click', (event) => this._onClick(event), true);

    // Ahead of the handlers' document-level capture listener and bsky.app's own
    window.addEventListener('keydown', (event) => this._onKeydown(event), true);
    window.addEventListener('pagehide', () => this._save());
    document.addEventListener(TOGGLE_BAR_EVENT, () => {
      if (this.isOpen && !this.panel.hasFocus()) this._enter();
      else this.toggle();
    });
    // The topics' event also comes when settings are saved, such as how the row shows what is new
    for (const type of [WATCH_CHANGED_EVENT, TOPICS_CHANGED_EVENT, NEWS_CHANGED_EVENT]) {
      document.addEventListener(type, () => this._scheduleRender());
    }
    newsService.ready.then(() => {
      this.isLoadingNews = true;
      this._scheduleRender();
    });
    if (this._wasOpen()) this.open({ focus: false });
    else this._render();
  }

  /**
   * Open the panel, with all as it starts (see `startsCollapsed`).
   * @param {object} [options]
   * @param {boolean} [options.focus] give its first heading the keyboard focus
   */
  open({ focus = true } = {}) {
    if (this.isOpen) return;
    const { activeElement } = document;
    this.returnFocus = this.topicsList.close({ restoreFocus: false }) ?? activeElement;
    this.isOpen = true;
    this._remember();
    this.timesTimer = window.setInterval(() => this._render(), TIMES_MS);
    this._render();
    if (focus) this.panel.focus(this.panel.items[0]?.id);
  }

  /**
   * Close the panel.
   * @param {object} [options]
   * @param {boolean} [options.restoreFocus] give the keyboard focus back to what had it before
   * @returns {Element|null} what had it before, if it was in here
   */
  close({ restoreFocus = true } = {}) {
    if (!this.isOpen) return null;
    this.isOpen = false;
    this._remember();
    window.clearInterval(this.timesTimer);
    const hadFocus = this.panel.hasFocus();
    const { returnFocus } = this;
    this.returnFocus = null;
    if (hadFocus) document.activeElement.blur();
    this.expanded.clear();
    this.collapsed.clear();
    this.shown.clear();
    this.readTopicRows.clear();
    this.watchedTrends.clear();
    this.topicService.settleAnnounced();
    this.order = null;
    this.groupOrder = [];
    this.reading = null;
    this.hoverPost.hide();
    this.panel.hide();
    this._render();
    if (!hadFocus) return null;
    if (restoreFocus) this._giveFocusBack(returnFocus);
    return returnFocus;
  }

  /**
   * @param {object} [options]
   * @param {boolean} [options.isTouch] by a tap: a text field doesn't get the focus back then, which
   *   would bring up the keyboard
   */
  toggle({ isTouch = false } = {}) {
    if (!this.isOpen) this.open();
    else this.close({ restoreFocus: !isTouch || !isTextField(this.returnFocus) });
  }

  // Internals

  /** Give the focus back to what had it before a panel was opened. */
  _giveFocusBack(element) {
    if (!element || element === document.body) return;
    if (element.isConnected) element.focus({ preventScroll: true });
    // A taskbar button goes once what it is for has been read, and the line with its last topic
    const isOfBar = element.matches(`${TASK_SELECTOR}, ${TICKER_SELECTOR}`);
    if (isOfBar && document.activeElement !== element) this.button.focus({ preventScroll: true });
  }

  /** A press on the line of topics, which opens their list on the one shown, or closes it. */
  _toggleTopics(topicId, { isTouch }) {
    const { topicsList } = this;
    if (!topicsList.isOpen) topicsList.open(topicId);
    // As `toggle`
    else topicsList.close({ restoreFocus: !isTouch || !isTextField(topicsList.returnFocus) });
  }

  /** Go back to the open panel, to where the reader was in it; that reads nothing more. */
  _enter() {
    this.returnFocus = document.activeElement;
    this.panel.focus(this.panel.currentId ?? this.panel.items[0]?.id, { isWaiting: true });
  }

  /** The key of the group the reader is in, or null. */
  _currentKey() {
    return this.panel.current()?.group.key ?? null;
  }

  /**
   * A press on a group's taskbar button. The one of the group the reader is in closes the panel, but
   * the trending one leads to the trending list from there too.
   */
  _goToGroup(key) {
    if (key === 'trending') this._openTrending();
    else if (key === this._currentKey()) this.toggle({ isTouch: this.isTouch });
    else this._showGroup(key);
  }

  /** Go to a group's heading in the panel, with its rows listed; that reads nothing. */
  _showGroup(key) {
    this._setFold(key, true);
    if (this.isOpen) this._render({ refit: true });
    else this.open({ focus: false });
    // It can have been cleared in another tab
    const isListed = this.panel.items.some((item) => item.id === key);
    this.panel.focus(isListed ? key : this.panel.items[0]?.id, { atTop: true });
  }

  /**
   * The reader has come to another item: a post opens below its row and is read. Not if they were
   * put there as the row before was removed: that would read one post after the other.
   */
  _onCurrent(item, { isWaiting }) {
    if (this.reading) this.panel.close(this.reading.el);
    this.reading = null;
    // A repost, like or follow has no post of its own
    if (item.row?.uri && !isWaiting) this._read(item);
    this.hoverPost.update();
    // The row just left is dimmed now
    this._scheduleRender();
  }

  _read(item) {
    const { group, row } = item;
    const reading = new OpenPost(item, () => {
      // Its images go on loading after the reader has left it
      if (this.reading === reading) this.panel.contentChanged(reading.id);
    });
    this.reading = reading;
    this.panel.open(item.id, reading.el);
    reading.loaded = this._load(reading, row);
    if (row.isRead) return;
    if (group.kind === 'topic') {
      // Listed until the panel closes, although it is seen from now on, and so in every topic that
      // lists it now
      for (const other of this.groups.filter(({ kind }) => kind === 'topic')) {
        const same = other.rows.find(({ uri }) => uri === row.uri);
        if (same) this.readTopicRows.add(rowId(other, same));
      }
      this.topicService.markListed(groupId(group), [row.uri]);
    } else {
      this.markPostsRead(new Map([[row.rkey, true]]));
    }
  }

  /** Show the whole post, unless the reader has moved on by the time it is there. */
  async _load(reading, { uri }) {
    const { items } = this.panel;
    const at = items.findIndex((item) => item.id === reading.id);
    const nextUris = items.slice(at + 1).flatMap((item) => item.row?.uri || []);
    const html = await this._postHtml(uri, nextUris);
    if (this.reading !== reading) return;
    if (html) reading.showPost(html);
    else if (html === null) reading.showGone();
    else reading.showFailed();
    this.panel.contentChanged(reading.id);
  }

  /** The HTML of a post: null if the post is gone, undefined if it can't be loaded or shown. */
  async _postHtml(uri, nextUris) {
    try {
      const post = await this.loader.load(uri, nextUris);
      if (post === null) return null;
      if (this.canShow(post)) return renderPostHtml(post, this.renderOptions());
    } catch (error) {
      console.warn('Loading a post for the notification bar failed:', error);
    }
    return undefined;
  }

  _wasOpen() {
    try {
      return this.storage().getItem(OPEN_KEY) !== null;
    } catch {
      return false;
    }
  }

  _remember() {
    try {
      if (this.isOpen) this.storage().setItem(OPEN_KEY, '1');
      else this.storage().removeItem(OPEN_KEY);
    } catch {
      // Storage can be blocked; the panel is just closed after a reload then
    }
  }

  /** Read what is new; what is turned off in the settings is left out. */
  _readGroups() {
    const { watchService, topicService, newsService } = this;
    const hasTopics = topicService.isEnabled();
    const announced = hasTopics ? topicService.getAnnounced(this.watchedTrends) : [];
    const groups = buildGroups({
      watches: watchService.isEnabled() ? watchService.getWatches() : [],
      topics: hasTopics ? topicService.getTopics() : [],
      announced,
      news: newsService.getNews(),
      subjectOf: (uri) => newsService.subjectOf(uri),
      nowMs: Date.now(),
      postOptions: topicService.postOptions(),
      readTopicRows: this.readTopicRows,
    });
    if (!this.isOpen) return groups;
    const arranged = arrange(groups, this.order);
    if (this.order) this._makeRoom(arranged);
    this.order = extendOrder(this.order ?? [], shownKeys(arranged));
    return arranged;
  }

  /** Whether the rows of a group (its key), or below a reply (its id), are listed. */
  _setFold(id, isExpanded) {
    const isLate = startsCollapsed(id);
    const changed = isLate ? this.expanded : this.collapsed;
    if (isExpanded === isLate) changed.add(id);
    else changed.delete(id);
  }

  /**
   * Expand or collapse what is below an item. The reader stays where they are, unless that is hidden
   * now or they weren't in the panel yet.
   */
  _fold(item, isExpanded) {
    const { panel } = this;
    this._setFold(item.id, isExpanded);
    if (isExpanded) this._listBelow(item);
    panel.currentId ??= item.id;
    this._render({ fold: { id: item.id, isExpanded } });
    if (!panel.hasFocus()) panel.focus(undefined, { reveal: false, isWaiting: true });
  }

  /** The same for the row the reader is on, which may have been scrolled out of view. */
  _foldByKey(item, isExpanded) {
    this.panel.focus(item.id, { isWaiting: true });
    this._fold(item, isExpanded);
    if (item.id !== item.group.key) return;
    // A whole thread would leave a lot of blank room, and there is no pointer to stay under
    this._render({ refit: true });
    this.panel.focus(item.id, { isWaiting: true });
  }

  /** List what is below an item, or the first of it, also past the rows listed at first. */
  _listBelow({ id, group, below }) {
    if (!below) return;
    const rows = visibleRows(group, this);
    const at = rows.findIndex(({ row }) => rowId(group, row) === id);
    const needed = at + 1 + Math.min(below.count, ROWS_PER_PAGE);
    if (needed > (this.shown.get(group.key) ?? ROWS_PER_PAGE)) this.shown.set(group.key, needed);
  }

  /** `→`: expand what the reader is on, or go to the first row below it. */
  _goIn() {
    const { panel } = this;
    const item = panel.current();
    if (item?.isExpanded === undefined) return;
    if (!item.isExpanded) {
      this._foldByKey(item, true);
      return;
    }
    const next = () => panel.items[panel.items.indexOf(panel.current()) + 1];
    if (!next()?.row) {
      this._listBelow(item);
      this._render();
    }
    panel.focus(next()?.id);
  }

  /** `←`: collapse what the reader is on, or go to the row above it, or else to the heading. */
  _goOut() {
    const item = this.panel.current();
    if (!item) return;
    const { group, row, isExpanded } = item;
    if (isExpanded) this._foldByKey(item, false);
    else if (item.id !== group.key) {
      this.panel.focus(row?.above ? rowId(group, { key: row.above }) : group.key);
    }
  }

  /** Go on listing the rows listed now, also where others have come in or moved up between them. */
  _makeRoom(groups) {
    const listed = new Set(this.panel.items.map((item) => item.id));
    for (const group of groups) {
      const count = this.shown.get(group.key) ?? ROWS_PER_PAGE;
      const rows = visibleRows(group, this);
      const needed = rows.findLastIndex(({ row }) => listed.has(rowId(group, row))) + 1;
      if (needed > count) this.shown.set(group.key, needed);
    }
  }

  /** Several changes in a row, as when a check of the threads ends, are drawn once. */
  _scheduleRender() {
    this.renderFrame ??= window.requestAnimationFrame(() => this._render());
  }

  /** Bring the bar up to date. `options` are those of `BarPanel.draw`. */
  _render(options) {
    if (this.renderFrame !== null) window.cancelAnimationFrame(this.renderFrame);
    this.renderFrame = null;
    if (this.isLoadingNews) this._forgetOrder();
    this.groups = this._readGroups();
    this._renderSummary();
    this.isLoadingNews = false;
    if (this.isOpen) this._renderPanel(options);
    // After the panel, which can make another item the current one
    if (this._isTaskbar()) {
      this.tasks.setStyle(this.getButtonStyle());
      this.tasks.draw(this.groups, this._currentKey());
    } else this.tasks.clear();
    this.groupOrder = extendOrder(this.groupOrder, this._groupKeys());
    this._renderTopics();
  }

  /** Show the post in the topics bar in full for the mouse and the keyboard focus. */
  _previewTopicPosts() {
    const { posts } = this.ticker;
    this.hoverTopicPost = new HoverPost({
      panel: posts.el,
      itemOf: (target) => (posts.row.contains(target) ? posts.item : undefined),
      load: (uri) => this._postHtml(uri),
      // It is beside the feed then
      isOpen: () => Boolean(this.topicPreview?.hasRoom),
      focusPanel: () => posts.link.focus({ preventScroll: true }),
      onToggle: (isActive) => this.ticker.setPostOpen(isActive),
    });
    posts.link.addEventListener('focus', () => {
      if (posts.link.matches(':focus-visible')) this._fullTopicPost().showFor(posts.item);
    });
    posts.link.addEventListener('blur', () => {
      // A press on its text takes the focus for a moment
      const preview = this._fullTopicPost();
      if (!preview.isHeld() && !preview.el.matches(':hover')) preview.hide();
    });
  }

  /** What shows a post of the topics bar whole: what it has beside the feed, if there is room. */
  _fullTopicPost() {
    return this.topicPreview?.hasRoom ? this.topicPreview : this.hoverTopicPost;
  }

  _makePreview() {
    const { posts } = this.ticker;
    return new TopicPostPreview({
      panel: posts.el,
      focusPanel: () => posts.link.focus({ preventScroll: true }),
      load: (uri) => {
        const uris = posts.posts.map((post) => post.uri);
        return this._postHtml(uri, uris.slice(uris.indexOf(uri) + 1));
      },
      onHold: (isHeld) => this.ticker.setPreviewHeld(isHeld),
      onRoom: () => this._scheduleRender(),
    });
  }

  /** Have the post beside the feed be that of the topics bar. */
  _updatePreview() {
    const { ticker, topicPreview } = this;
    if (!topicPreview || !ticker) return;
    const { posts, topicName: name } = ticker;
    // The line says itself which of the posts it is
    const position = posts.el.hidden ? posts.position : null;
    topicPreview.show(topicPreview.hasRoom ? posts.item : undefined, { name, position });
  }

  /** The line of topics, and their list. */
  _renderTopics() {
    const { topicService } = this;
    const { isOn, place, seconds, postCount, hasPostLine, hasPreview, isReduced } =
      this.getTopicsBar();
    const isHidden = (topicId) =>
      topicService.isMuted(topicId) || topicService.isDismissed(topicId);
    let topics = [];
    if (isOn && topicService.isEnabled()) {
      // Also takes in what other tabs have muted
      topicService.getMutes();
      topics = tickerTopics(topicService.getTrends(), {
        isHidden,
        isNew: (topicId) => topicService.isNewSinceOpened(topicId),
        isWatched: (topicId) => topicService.isWatched(topicId),
        earlierName: (trend) => topicService.earlierName(trend),
      });
    }
    this.topicsPlace.setWanted(isOn ? place : 'bar');
    if (hasPostLine && !this.hoverTopicPost) this._previewTopicPosts();
    if (hasPreview) this.topicPreview ??= this._makePreview();
    this.topicPreview?.set({ isOn: hasPreview && topics.length > 0, isReduced });
    // Without room beside the feed, posts that only go there aren't read
    const hasPosts = hasPostLine || Boolean(this.topicPreview?.hasRoom);
    this.ticker.update({
      topics,
      seconds,
      isReduced,
      postCount: hasPosts ? postCount : 0,
      hasPostLine,
    });
    this.hoverTopicPost?.update();
    this._updatePreview();
    this.topicsList.update({
      isOn,
      topics,
      isHidden,
      isWatched: (topicId) => topicService.isWatched(topicId),
    });
  }

  /**
   * Put what the page load brings late in its place, not after what was there a moment before, unless
   * the reader is in the list already.
   */
  _forgetOrder() {
    this.tasks.forgetOrder();
    if (!this.panel.hasFocus() && !this.panel.el.matches(':hover')) this.order = null;
  }

  /** The groups the arrow keys with Shift go through: those with a button, or all that are listed. */
  _groupKeys() {
    const groups = this._isTaskbar() ? this.tasks.groups : this.groups;
    return groups.map((group) => group.key);
  }

  /**
   * Go to the heading of the next group, or of the one before (`by` -1). The first and last are the
   * ends.
   */
  _moveGroup(by) {
    const keys = new Set(this._groupKeys());
    const current = this._currentKey();
    // A thread without a button, as all of it is read, still has the place it had among them. One
    // that never had a button has its place in the list.
    const order = this.groupOrder.includes(current)
      ? this.groupOrder
      : this.groups.map((group) => group.key);
    const at = order.indexOf(current);
    const ahead = by > 0 ? order.slice(at + 1) : order.slice(0, Math.max(at, 0)).reverse();
    const next = ahead.find((key) => keys.has(key));
    if (next !== undefined) this._showGroup(next);
  }

  _isTaskbar() {
    return this.getNewsStyle() === 'Buttons';
  }

  /**
   * A post can move from one group to another, as when the check of a thread finds a reply that
   * Bluesky told of before. The reader goes with it, if they are on it or have it open.
   */
  _followMoved() {
    const { panel, groups } = this;
    const ids = new Set(groups.flatMap((group) => group.rows.map((row) => rowId(group, row))));
    for (const id of new Set([panel.currentId, this.reading?.id])) {
      const uri = panel.items.find((item) => item.id === id)?.row?.uri;
      if (!uri || ids.has(id)) continue;
      const group = groups.find(({ rows }) => rows.some((row) => row.uri === uri));
      if (!group) continue;
      const row = group.rows.find((other) => other.uri === uri);
      this._listRow(group, row);
      panel.rename(id, rowId(group, row));
      if (this.reading?.id === id) this.reading.id = rowId(group, row);
    }
  }

  /** See to it that a row is listed: open what it is below, and go on as far as it. */
  _listRow(group, row) {
    this._setFold(group.key, true);
    const byKey = new Map(group.rows.map((other) => [other.key, other]));
    for (let above = byKey.get(row.above); above; above = byKey.get(above.above)) {
      this._setFold(rowId(group, above), true);
    }
    const needed = visibleRows(group, this).findIndex((visible) => visible.row === row) + 1;
    if (needed > (this.shown.get(group.key) ?? ROWS_PER_PAGE)) this.shown.set(group.key, needed);
  }

  _renderPanel(options) {
    // What the reader has removed can still be listed elsewhere: they go on to the next one
    if (!options?.byReader) this._followMoved();
    const { expanded, collapsed, shown } = this;
    const readingId = this.reading?.id;
    const isReaderHere =
      isRepostMenuOpenFrom(this.panel.el) ||
      this.panel.el.contains(watchMenuAnchor()) ||
      this.hoverPost.isHeld();
    const items = barItems(this.groups, { expanded, collapsed, shown, readingId });
    this.panel.draw(items, { isReaderHere, ...options });
    refreshWatchButtons(this.panel.el);
    // Its row went while the reader was elsewhere on the page
    if (this.reading && !this.reading.el.isConnected) this.reading = null;
    this.hoverPost.update();
  }

  _renderSummary() {
    const { groups, isOpen, button } = this;
    const { count, newest } = summarize(groups);
    const news = { count, newest, groups, isOpen, isTaskbar: this._isTaskbar() };
    const html = summaryHtml(news);
    if (this.summary !== html) button.innerHTML = html;
    this.summary = html;
    button.setAttribute('aria-expanded', String(isOpen));
    button.setAttribute('aria-label', toggleLabel(news));
    // A press on the page's name opens the panel too
    const hasNews = count > 0;
    if (hasNews !== this.newsShown) this.uiManager.showPageName(!hasNews);
    this.newsShown = hasNews;
    this.noteCount(count, { isLoading: this.isLoadingNews });
  }

  /** Go through the topics bar by a key, wherever the focus is. A post shown in full is the line's. */
  _onStepKey(event) {
    const step = STEP_KEYS.get(event.key);
    if (!step || isUserTyping() || isModalOpen() || watchMenuAnchor()) return;
    // On some keyboards AltGr types these, which counts as Ctrl and Alt on Windows
    if (!event.getModifierState('AltGraph') && (event.ctrlKey || event.altKey)) return;
    const { ticker } = this;
    const preview = this._fullTopicPost();
    if (event.metaKey || preview?.hasMenu() || preview?.isFullscreen()) return;
    const isTooSoon = event.repeat && event.timeStamp - this.steppedAt < STEP_MS;
    const wasOpen = preview?.isWanted;
    const [method, by] = step;
    if (!isTooSoon) {
      if (!ticker[method](by)) return;
      this.steppedAt = event.timeStamp;
      if (wasOpen && ticker.posts.item) preview.showFor(ticker.posts.item);
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  /** Escape closes the post shown for the topics bar; a video in it has more keys. */
  _onTopicPostKey(event) {
    const preview = this._fullTopicPost();
    if (!preview?.isActive || isUserTyping() || isModalOpen() || watchMenuAnchor()) return false;
    if (preview.isPlaying()) return this._onVideoKey(event, preview);
    if (event.key !== 'Escape' || hasModifier(event) || isRepostMenuOpenFrom(preview.el))
      return false;
    event.stopImmediatePropagation();
    event.preventDefault();
    ignoreHeldKey('Escape');
    preview.hide();
    return true;
  }

  _onKeydown(event) {
    if (this._onTopicPostKey(event)) return;
    // A menu opened from the panel, a dialog or a text field has the focus itself
    if (!this.isOpen || isUserTyping() || isModalOpen()) return;
    // A bell's menu has them, whose own listener comes after this one
    if (watchMenuAnchor()) return;
    if (this.hoverPost.isPlaying() && this._onVideoKey(event, this.hoverPost)) return;
    if (!this.panel.hasFocus() && !this.hoverPost.hasFocus()) return;
    const { panel } = this;
    const onPress = (action) => () => !event.repeat && action();
    pressPanelKey(event, {
      panel,
      rowKeys: ROW_KEYS,
      onAltW: () => this._openWatchedTab(),
      onAction: () => this.hoverPost.hide(),
      actions: {
        ArrowRight: () => (event.shiftKey ? this._moveGroup(1) : !event.repeat && this._goIn()),
        ArrowLeft: () => (event.shiftKey ? this._moveGroup(-1) : !event.repeat && this._goOut()),
        x: onPress(() => this._remove(panel.itemOf(document.activeElement))),
        l: onPress(() => this._pressAction('like')),
        p: onPress(() => this._pressAction('repost', { menu: true })),
        P: onPress(() => this._pressAction('repost')),
        w: onPress(() => this._pressBell()),
        W: onPress(() => this._openBellMenu()),
        M: onPress(() => this._muteTrend(panel.itemOf(document.activeElement))),
        b: onPress(() => this.close()),
        // Nothing without topics
        t: onPress(() => this.topicsList.open(this.ticker.currentId)),
        Escape: () => this.close(),
      },
    });
  }

  /**
   * Like or repost the post the reader is on, as the feed's keys do; pressed while the post loads,
   * once it is there. A row that has the focus only as the one before was removed is read first.
   * @param {'like'|'repost'} action
   * @param {{menu?: boolean}} [options] menu: open the repost menu
   */
  async _pressAction(action, { menu = false } = {}) {
    if (!this.reading && this.panel.itemOf(document.activeElement)?.row?.uri) this.panel.focus();
    const { reading } = this;
    await reading?.loaded;
    if (!reading || this.reading !== reading) return;
    const button = reading.el.querySelector(`button.sidecar-action[data-action="${action}"]`);
    if (!button) return;
    if (menu) {
      // It would take the focus from where the reader has gone meanwhile
      if (!this.panel.hasFocus()) return;
      button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      openSidecarRepostMenu(button, { returnFocus: document.activeElement });
    } else if (action === 'repost' && actionOn(button)) {
      // As in the feed, the key only reposts; the menu undoes it
      announceToScreenReader('Already reposted');
    } else {
      toggleSidecarAction(button);
    }
  }

  /** The row the reader is on, what its post's bell carries, and the bell if the row has one. */
  _bellOfRow() {
    const { activeElement } = document;
    const item = this.panel.itemOf(activeElement);
    if (!item?.row?.uri) return { item, info: null, button: null };
    const el = activeElement.closest('[data-bar-key]');
    return {
      item,
      info: rowBellInfo(item.row),
      button: el.querySelector(`.${WATCH_BUTTON_CLASS}`),
    };
  }

  /**
   * `w`: what the bell of the row's post does, without reading it; on a thread's or topic's heading
   * it stops watching that, as the bell there does. A trending topic's row has a bell of its own.
   */
  _pressBell() {
    const { item, info, button } = this._bellOfRow();
    this._toggleTrend(item);
    if (info) pressBell(info, button);
    if (item && !item.row && ['thread', 'topic'].includes(item.group.kind))
      this._stopWatching(item);
  }

  /** Stop watching the thread or topic of a heading, which can be undone. */
  _stopWatching({ group }) {
    const id = groupId(group);
    const name = group.name ?? group.title;
    let undo;
    let message;
    // What waits for the Undo of "Mark all" is saved while the watch is there to save it in
    this._save();
    if (group.kind === 'thread') {
      message = watchStoppedMessage(this.watchService.getWatch(id)?.authorHandle);
      undo = this.watchService.unwatch(id);
    } else if (group.kind === 'topic') {
      message = `Stopped watching ${name}`;
      undo = this.topicService.unwatch(id);
      // Announced today, it would be back at once as a new trending topic
      this.topicService.dismissAnnounced(new Set([id]));
    }
    if (!undo) return;
    // From a row of it the reader goes on to what follows the heading
    if (this._currentKey() === group.key) this.panel.currentId = group.key;
    this._render({ byReader: true, refit: true });
    showMuteToast({
      message,
      onUndo: () => {
        if (!undo()) {
          if (group.kind === 'thread') noteLimit(null);
          else showMessageToast(document, `Couldn't watch ${name} again`);
        }
        this._render({ refit: true });
      },
    });
  }

  /** Watch the trending topic of a row, or stop that. The row stays until the panel closes. */
  _toggleTrend(item) {
    const trend = item?.row?.trend;
    if (!trend) return;
    if (!this._toggleWatch({ ...trend, name: item.row.name })) return;
    // Posts of the topic can come or go with it
    this.panel.anchorId = item.id;
    this._render();
  }

  /**
   * Watch a trending topic, or stop that.
   * @param {object} trend with the name that is shown
   * @returns {boolean} false if it can't be watched, which a message says
   */
  _toggleWatch(trend) {
    const { topicService, watchedTrends } = this;
    const { topicId, name } = trend;
    if (topicService.isWatched(topicId)) {
      watchedTrends.delete(topicId);
      topicService.unwatch(topicId);
      announceToScreenReader(`Stopped watching ${name}`);
    } else {
      const result = topicService.watch(trend);
      if (!result.ok) {
        const message = result.reason === 'limit' ? LIMIT_MESSAGE : TOPICS_OFF_MESSAGE;
        showMessageToast(document, message);
        return false;
      }
      // Its row, if it has one, stays until the panel closes
      if (this.isOpen) watchedTrends.add(topicId);
      announceToScreenReader(`Watching ${name}`);
    }
    return true;
  }

  /** Mute the trending topic of a row, which goes until Undo. */
  _muteTrend(item) {
    const trend = item?.row?.trend;
    if (!trend) return;
    const isMuted = this._mute({ ...trend, name: item.row.name }, () => {
      if (this.isOpen) this.panel.focus(undefined, { isWaiting: true });
    });
    if (!isMuted) return;
    this.panel.currentId = item.id;
    this._render({ byReader: true });
  }

  /** Dismiss a trending topic, here and in the topics bar. There is no Undo. */
  _dismiss({ topicId, name }) {
    this.topicService.dismissTopic(topicId);
    announceToScreenReader(`Dismissed ${name}`);
  }

  /** Mute the topic in the topics bar. If that was the last one, the bar goes until Undo. */
  _muteTicked(trend) {
    const isMuted = this._mute(trend, () => {
      if (!this.ticker.focusMute()) this.button.focus({ preventScroll: true });
    });
    if (isMuted) this._render();
  }

  /**
   * Mute a trending topic, with Undo.
   * @param {object} trend with the name that is shown
   * @param {() => void} onFocusLost as in `showMuteToast`
   * @returns {boolean} false if it can't be muted, which a message says
   */
  _mute(trend, onFocusLost) {
    const onUndone = () => this._render({ refit: true });
    const result = muteTopic(trend, { onUndone, onFocusLost });
    if (!result.ok) showMessageToast(document, result.message);
    return result.ok;
  }

  /** `W`: the watch menu of the row's post, on a thread's heading that of the thread. */
  _openBellMenu() {
    const { item, info, button } = this._bellOfRow();
    const watch = isThreadHeading(item) ? this.watchService.getWatch(groupId(item.group)) : null;
    const headingBell =
      watch &&
      document.activeElement.closest('[data-bar-key]').querySelector(`.${WATCH_BUTTON_CLASS}`);
    const bell = button ?? headingBell;
    openBellMenu(info ?? watch, bell, bell ?? document.activeElement, {
      // With less depth all that is listed below a heading can go, and the heading with it
      onFocusLost: () => {
        if (this.isOpen) this.panel.focus(undefined, { isWaiting: true });
      },
    });
  }

  /**
   * The keys for a video playing in the post under the mouse, wherever the focus is: Escape ends it
   * and leaves the panel open, and Space pauses it. On the full screen it has all the others too.
   * @param {KeyboardEvent} event
   * @param {HoverPost} hoverPost the one with the video
   * @returns {boolean} whether the key was one of those
   */
  _onVideoKey(event, hoverPost) {
    // With the focus on the player Enter presses its controls, and the arrows seek
    const isPlayers =
      hoverPost.isFullscreen() ||
      (hoverPost.hasFocus() && ['Enter', 'ArrowLeft', 'ArrowRight'].includes(event.key));
    const isOurs = ['Escape', ' '].includes(event.key) && !hasModifier(event);
    if (!isOurs && !isPlayers) return false;
    event.stopImmediatePropagation();
    if (!isOurs) return true;
    event.preventDefault();
    if (event.key === 'Escape') {
      ignoreHeldKey('Escape');
      hoverPost.hide();
    } else if (!event.repeat) {
      hoverPost.togglePlay();
    }
    return true;
  }

  /**
   * Leave the focus where it is until the click: it would open a post, or close the one above, and
   * so move what is under the pointer. Nor does pressing a row's × read its post.
   */
  _onMousedown(event) {
    const { target } = event;
    if (this.panel.itemOf(target) && !target.closest('.bsky-nav-bar-post')) event.preventDefault();
  }

  _onClick(event) {
    const previews = [this.hoverPost, this.hoverTopicPost, this.topicPreview];
    const preview = previews.find((hoverPost) => hoverPost?.el.contains(event.target));
    if (preview) {
      this._onHoverPostClick(event, preview);
      return;
    }
    const { posts } = this.ticker;
    if (posts.link.contains(event.target)) {
      this._follow(event, posts.item);
      return;
    }
    if (!this.panel.el.contains(event.target)) return;
    if (event.target.closest(`.${WATCH_BUTTON_CLASS}`)) {
      // watchButton.js does what it says. The rows that go or come by that don't move this one
      const pressed = this.panel.itemOf(event.target);
      this.panel.anchorId = pressed?.row ? pressed.id : null;
      return;
    }
    const action = event.target.closest('[data-bar-action]')?.getAttribute('data-bar-action');
    const item = this.panel.itemOf(event.target);
    if (action === 'clear-all') this._clear(this.groups, { isAll: true });
    else if (action === 'clear' || action === 'remove') {
      // A topic dismissed stays away: the second click of a double one is not for the next
      if (!item?.row?.trend || event.detail < 2) this._remove(item);
    } else if (action === 'fold') this._fold(item, !item.isExpanded);
    else if (action === 'toggle') this._toggleGroup(item);
    else if (action === 'more') this._showMore(item.group);
    else if (action === 'watch') this._toggleTrend(item);
    else if (action === 'unwatch') this._stopWatching(item);
    else if (action === 'mute') this._muteTrend(item);
    else if (event.target.closest('a')) this._onLink(event, item);
    else if (item?.row) this._goTo(item, event.target);
  }

  /** The post under the mouse shows its media itself; its links leave the panel. */
  _onHoverPostClick(event, hoverPost) {
    if (!event.target.closest('a')) return;
    if (!hasModifier(event) && hoverPost.openMedia(event.target)) event.preventDefault();
    else this._follow(event, hoverPost.item);
  }

  /** A press on a row reads its post, as moving to it does; other links are followed. */
  _onLink(event, item) {
    const isRowItself = item.row?.uri && event.target.closest('[data-bar-focus]');
    // Enter, which opens the post's page, clicks without a pointer
    if (isRowItself && event.detail > 0 && !hasModifier(event)) {
      event.preventDefault();
      this.panel.focus(item.id);
    } else {
      this._follow(event, item);
    }
  }

  /** A press beside a row's links and buttons, or on a button of the post open below it. */
  _goTo(item, target) {
    const { activeElement } = document;
    const isInPost = target.closest('.bsky-nav-bar-post');
    // A menu may have been opened, or the button pressed have the focus
    const isLoose = activeElement === document.body || activeElement === this.panel.el;
    if (!isInPost) this.panel.focus(item.id);
    // The reader sees what was pressed, and may have selected some of it
    else if (isLoose) this.panel.focus(item.id, { reveal: false });
  }

  /** Remove a row, or clear the group of a heading. */
  _remove(item) {
    if (!item || (!item.row && item.id !== item.group.key)) return;
    this.panel.currentId = item.id;
    if (!item.row) {
      this._clear([item.group]);
      return;
    }
    const { group, row } = item;
    const id = groupId(group);
    if (row.newsId) {
      this.newsService.clear([row.newsId]);
    } else if (group.kind === 'topic') {
      this._forgetRead(new Set([row.uri]));
      this.topicService.markListed(id, [row.uri]);
    } else if (row.trend) {
      this._dismiss({ topicId: row.trend.topicId, name: row.name });
    } else {
      this.watchService.dismiss(new Map([[id, new Set([row.key])]]));
    }
    // The list keeps its height, so that the next row comes to where this one was
    this._render({ byReader: true });
  }

  /**
   * Clear groups, with Undo.
   * @param {object[]} groups Group[]
   * @param {{isAll?: boolean}} [options] isAll: it is everything there is
   */
  _clear(groups, { isAll = false } = {}) {
    const { watchService, topicService, newsService, pendingClears, readTopicRows } = this;
    this.clearing = clearGroups(groups, {
      watchService,
      topicService,
      newsService,
      isAll,
      pendingClears,
      forgetRead: (uris) => this._forgetRead(uris),
      onUndone: (readRows) => {
        // Posts read in the panel are listed only until it closes, which it may have since
        if (this.isOpen) readRows.forEach((id) => readTopicRows.add(id));
        this._render({ refit: true });
      },
    });
    this._render({ byReader: true, refit: true });
  }

  /** Take topic posts out of those read here, in every topic; gives their rows. */
  _forgetRead(uris) {
    const rows = [...this.readTopicRows].filter((id) =>
      uris.has(id.slice(id.indexOf(' post:') + 6))
    );
    rows.forEach((id) => this.readTopicRows.delete(id));
    return rows;
  }

  /** Save what waits for Undo. */
  _save() {
    this.clearing?.save();
    this.clearing = null;
  }

  /** A press on the heading of a group without a page, which goes there too. */
  _toggleGroup(item) {
    this._fold(item, !item.isExpanded);
    this.panel.focus(item.id);
  }

  _showMore({ key }) {
    const count = this.shown.get(key) ?? ROWS_PER_PAGE;
    this.shown.set(key, count + ROWS_PER_PAGE);
    this._render({ byReader: true, refit: true });
    // On to the first row added, which is where the button was
    const rows = this.panel.items.filter((item) => item.row && item.group.key === key);
    this.panel.focus(rows[count]?.id, { isWaiting: true });
  }

  /** Leave the panel for the list of trending topics. */
  _openTrending() {
    this._openWatchedTab({ section: 'trending' });
  }

  /** Leave the panel for the Watched tab, which is there when it has threads or topics to show. */
  _openWatchedTab(detail) {
    if (!this.watchService.isEnabled() && !this.topicService.isEnabled()) return;
    this._save();
    this._closeAll();
    document.dispatchEvent(new window.CustomEvent(OPEN_WATCHED_TAB_EVENT, { detail }));
  }

  /** The reader goes to another page. */
  _closeAll() {
    this.close({ restoreFocus: false });
    this.topicsList.close({ restoreFocus: false });
    this.topicPreview?.hide();
  }

  /** A link that opens here, not in a new tab, leaves the panel; other clicks are the browser's. */
  _follow(event, { group, row }) {
    const link = event.target.closest('a');
    if (hasModifier(event) || link.target === '_blank') return;
    if (group.kind === 'trending' && !row) {
      event.preventDefault();
      this._openTrending();
      return;
    }
    if (link.getAttribute('href') === '#') {
      event.preventDefault();
      return;
    }
    if (row?.trend) this.topicService.dismissAnnounced(new Set([row.trend.topicId]));
    // Not for a link in the post shown for the mouse
    if (link.matches('[data-bar-focus]')) {
      const followed = row ? [row] : group.kind === 'likes' ? group.rows : [];
      const ids = followed.filter(({ uri }) => !uri).flatMap(({ newsId }) => newsId ?? []);
      if (ids.length > 0) this.newsService.clear(ids);
    }
    // The link's own default opens the page, after this: a link taken away now would open nothing
    this._save();
    setTimeout(() => this._closeAll(), 0);
  }
}
