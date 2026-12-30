// The notification bar: what is new in watched threads and topics, in the status bar's row, and
// the panel that lists it. The panel is in the bar, which stays through page changes, over the
// page and above the row, whose height alone counts as the bar's (BAR_ROW_SELECTOR).

import { guardButtonKeys, ignoreHeldKey } from '../buttonKeys.js';
import { renderPostHtml } from '../renderPost.js';
import { isRepostMenuOpenFrom, onPostAction } from '../sidecarActions.js';
import { TOPICS_CHANGED_EVENT } from '../topics/TopicService.js';
import { announceToScreenReader, isModalOpen, isUserTyping } from '../utils.js';
import { REAL_TIMERS } from '../watch/pollerTools.js';
import { OPEN_WATCHED_TAB_EVENT, WATCH_CHANGED_EVENT } from '../watch/WatchService.js';
import { ROWS_PER_PAGE, barItems, summaryHtml, toggleLabel } from './barHtml.js';
import { arrange, buildGroups, groupId, rowId, shownKeys, summarize } from './barModel.js';
import { BarPanel, PANEL_ID } from './BarPanel.js';
import { clearGroups } from './clearing.js';
import { createNewsAnnouncer } from './newsAnnouncer.js';
import { OpenPost } from './OpenPost.js';
import { PostLoader } from './PostLoader.js';

/** Dispatched on `document` to open the panel, or to close it. */
export const TOGGLE_BAR_EVENT = 'bsky-nav-toggle-bar';

const TOGGLE_CLASS = 'bsky-nav-bar-toggle';
const OPEN_KEY = 'bsky-nav-bar-open';
/** How often the times in the open panel are brought up to date. */
const TIMES_MS = 60 * 1000;
/** Where the bar has no room for the page's counts, which are in the panel then (as in style.css). */
const NARROW = '(max-width: 800px)';

const isTextField = (el) => Boolean(el?.matches('input, textarea') || el?.isContentEditable);
const hasModifier = (event) => event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;

export class NotificationBar {
  constructor() {
    this.watchService = null;
    this.topicService = null;
    this.uiManager = null;
    this.storage = null;
    this.pendingClears = null;
    this.markPostsRead = null;
    this.canShow = null;
    this.renderOptions = null;
    this.loader = null;
    this.isOpen = false;
    // While the panel is open: the topics expanded, how many rows groups list, the keys of all it
    // has listed, in order (Undo puts things back in their places), and the rows (rowId) of the
    // topic posts read in it
    this.expanded = new Set();
    this.shown = new Map();
    this.order = null;
    this.readTopicRows = new Set();
    // The OpenPost below the row the reader is on, or null
    this.reading = null;
    this.groups = [];
    this.announcedIds = [];
    // The last "Mark all" (see clearGroups)
    this.clearing = null;
    this.returnFocus = null;
    this.renderFrame = null;
    this.timesTimer = null;
    // The bar's button, the markup in it, and whether that is news, in place of the page name
    this.button = null;
    this.summary = '';
    this.newsShown = false;
    this.noteCount = createNewsAnnouncer({ announce: announceToScreenReader, timers: REAL_TIMERS });
    this.panel = new BarPanel({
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
   * @param {object} options.uiManager the UIManager, initialized
   * @param {() => object} options.storage gives the tab's sessionStorage; it may throw
   * @param {object} options.pendingClears PendingClears, started
   * @param {(uris: string[]) => Promise<object[]>} options.getPosts post views, without those of
   *   posts that are gone
   * @param {(changes: Map<string, boolean>) => void} options.markPostsRead as in readPosts.js
   * @param {(post: object) => boolean} options.canShow whether a loaded post may be shown
   * @param {() => object} options.renderOptions for `renderPostHtml`
   */
  init({
    watchService,
    topicService,
    uiManager,
    storage,
    pendingClears,
    getPosts,
    markPostsRead,
    canShow,
    renderOptions,
  }) {
    this.watchService = watchService;
    this.topicService = topicService;
    this.uiManager = uiManager;
    this.storage = storage;
    this.pendingClears = pendingClears;
    this.markPostsRead = markPostsRead;
    this.canShow = canShow;
    this.renderOptions = renderOptions;
    this.loader = new PostLoader({ getPosts });
    onPostAction((change) => this.loader.noteAction(change));

    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.className = TOGGLE_CLASS;
    this.button.setAttribute('aria-controls', PANEL_ID);
    guardButtonKeys(`.${TOGGLE_CLASS}`, { once: true });
    uiManager.setToggle(this.button);
    const { news, info, controls } = uiManager.getBarSections();
    // The focus stays where it was, so that closing can give it back
    news.addEventListener('mousedown', (event) => event.preventDefault());
    let isTouch = false;
    news.addEventListener('pointerdown', (event) => (isTouch = event.pointerType === 'touch'));
    news.addEventListener('click', () => {
      this.toggle({ isTouch });
      isTouch = false;
    });
    news.closest('.bsky-nav-bar-summary').before(this.panel.el);
    this.panel.el.addEventListener('mousedown', (event) => this._onMousedown(event));
    const narrow = window.matchMedia(NARROW);
    const placeInfo = () => (narrow.matches ? this.panel.el.append(info) : controls.before(info));
    narrow.addEventListener('change', placeInfo);
    placeInfo();
    // On window, as the buttons and links of posts keep their clicks from the page
    window.addEventListener('click', (event) => this._onClick(event), true);

    // Ahead of the handlers' document-level capture listener and bsky.app's own
    window.addEventListener('keydown', (event) => this._onKeydown(event), true);
    window.addEventListener('pagehide', () => this._save());
    document.addEventListener(TOGGLE_BAR_EVENT, () => this.toggle());
    for (const type of [WATCH_CHANGED_EVENT, TOPICS_CHANGED_EVENT]) {
      document.addEventListener(type, () => this._scheduleRender());
    }
    if (this._wasOpen()) this.open({ focus: false });
    else this._render();
  }

  /**
   * Open the panel, with every topic collapsed.
   * @param {object} [options]
   * @param {boolean} [options.focus] give its first heading the keyboard focus
   */
  open({ focus = true } = {}) {
    if (this.isOpen) return;
    this.isOpen = true;
    this._remember();
    this.returnFocus = document.activeElement;
    this.timesTimer = window.setInterval(() => this._render(), TIMES_MS);
    this._render();
    if (focus) this.panel.focus(this.panel.items[0]?.id);
  }

  /**
   * Close the panel.
   * @param {object} [options]
   * @param {boolean} [options.restoreFocus] give the keyboard focus back to what had it before
   */
  close({ restoreFocus = true } = {}) {
    if (!this.isOpen) return;
    this.isOpen = false;
    this._remember();
    window.clearInterval(this.timesTimer);
    const hadFocus = this.panel.hasFocus();
    const { returnFocus } = this;
    this.returnFocus = null;
    if (hadFocus) document.activeElement.blur();
    this.expanded.clear();
    this.shown.clear();
    this.readTopicRows.clear();
    this.order = null;
    this.reading = null;
    this.panel.hide();
    this._render();
    if (hadFocus && restoreFocus && returnFocus?.isConnected && returnFocus !== document.body) {
      returnFocus.focus({ preventScroll: true });
    }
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

  /**
   * The reader has come to another item: a post opens below its row and is read. Not if they were
   * put there as the row before was removed: that would read one post after the other.
   */
  _onCurrent(item, { isWaiting }) {
    if (this.reading) this.panel.close(this.reading.el);
    this.reading = null;
    // A repost has no post of its own
    if (item.row?.uri && !isWaiting) this._read(item);
    // The row just left is dimmed now
    this._scheduleRender();
  }

  _read(item) {
    const { group, row } = item;
    const reading = new OpenPost(item, () => {
      // Its images go on loading after the reader has left it
      if (this.reading === reading) this.panel.contentChanged(item.id);
    });
    this.reading = reading;
    this.panel.open(item.id, reading.el);
    this._load(reading, row);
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
    let post;
    let html = null;
    try {
      post = await this.loader.load(uri, nextUris);
      if (post && this.canShow(post)) html = renderPostHtml(post, this.renderOptions());
    } catch (error) {
      console.warn('Loading a post for the notification bar failed:', error);
    }
    if (this.reading !== reading) return;
    if (html) reading.showPost(html);
    else if (post === null) reading.showGone();
    else reading.showFailed();
    this.panel.contentChanged(reading.id);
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
    const { watchService, topicService } = this;
    const hasTopics = topicService.isEnabled();
    const announced = hasTopics ? topicService.getAnnounced() : [];
    this.announcedIds = announced.map((topic) => topic.topicId);
    const groups = buildGroups({
      watches: watchService.isEnabled() ? watchService.getWatches() : [],
      topics: hasTopics ? topicService.getTopics() : [],
      announced,
      nowMs: Date.now(),
      postOptions: topicService.postOptions(),
      readTopicRows: this.readTopicRows,
    });
    if (!this.isOpen) return groups;
    const arranged = arrange(groups, this.order);
    this.order = [...new Set([...(this.order ?? []), ...shownKeys(arranged)])];
    return arranged;
  }

  /** Several changes in a row, as when a check of the threads ends, are drawn once. */
  _scheduleRender() {
    this.renderFrame ??= window.requestAnimationFrame(() => this._render());
  }

  /** Bring the bar up to date. `options` are those of `BarPanel.draw`. */
  _render(options) {
    if (this.renderFrame !== null) window.cancelAnimationFrame(this.renderFrame);
    this.renderFrame = null;
    this.groups = this._readGroups();
    this._renderSummary();
    if (!this.isOpen) return;
    const { expanded, shown } = this;
    const readingId = this.reading?.id;
    const isReaderHere = isRepostMenuOpenFrom(this.panel.el);
    const items = barItems(this.groups, { expanded, shown, readingId });
    this.panel.draw(items, { isReaderHere, ...options });
    // Its row went while the reader was elsewhere on the page
    if (this.reading && !this.reading.el.isConnected) this.reading = null;
  }

  _renderSummary() {
    const { groups, isOpen, button } = this;
    const { count, newest } = summarize(groups);
    const html = summaryHtml({ count, newest, groups, isOpen });
    if (this.summary !== html) button.innerHTML = html;
    this.summary = html;
    button.setAttribute('aria-expanded', String(isOpen));
    button.setAttribute('aria-label', toggleLabel({ count, newest, groups, isOpen }));
    // A press on the page's name opens the panel too
    const hasNews = count > 0;
    if (hasNews !== this.newsShown) this.uiManager.showPageName(!hasNews);
    this.newsShown = hasNews;
    this.noteCount(count);
  }

  _onKeydown(event) {
    // A menu opened from the panel, a dialog or a text field has the focus itself
    if (!this.isOpen || !this.panel.hasFocus() || isUserTyping() || isModalOpen()) return;
    // Not a shortcut of the feed's: left to the browser
    if (event.ctrlKey || event.metaKey) return;
    event.stopImmediatePropagation();
    if (event.altKey) return;
    const { panel } = this;
    const isPress = !event.repeat;
    const actions = {
      j: () => panel.move(1),
      ArrowDown: () => panel.move(1),
      k: () => panel.move(-1),
      ArrowUp: () => panel.move(-1),
      Home: () => panel.focus(panel.items[0]?.id),
      End: () => panel.focus(panel.items.at(-1)?.id),
      PageDown: () => panel.page(1),
      PageUp: () => panel.page(-1),
      Enter: () => isPress && document.activeElement.click(),
      ' ': () => {
        if (!document.activeElement.matches('button')) panel.page(event.shiftKey ? -1 : 1);
        else if (isPress) document.activeElement.click();
      },
      x: () => isPress && this._remove(panel.itemOf(document.activeElement)),
      b: () => isPress && this.close(),
      Escape: () => this.close(),
      // Firefox searches in the page with these
      '/': () => {},
      "'": () => {},
    };
    if (!Object.hasOwn(actions, event.key)) return;
    event.preventDefault();
    // Still held, a key that closes the panel would go on to act on the page
    if (['Enter', 'Escape'].includes(event.key)) ignoreHeldKey(event.key);
    actions[event.key]();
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
    if (!this.panel.el.contains(event.target)) return;
    const action = event.target.closest('[data-bar-action]')?.getAttribute('data-bar-action');
    const item = this.panel.itemOf(event.target);
    if (action === 'clear-all') this._clear(this.groups);
    else if (action === 'clear' || action === 'remove') this._remove(item);
    else if (action === 'toggle') this._toggleTopic(item.group);
    else if (action === 'more') this._showMore(item.group);
    else if (event.target.closest('a')) this._onLink(event, item);
    else if (item?.row) this._goTo(item, event.target);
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
    if (group.kind === 'topic') {
      this._forgetRead(new Set([row.uri]));
      this.topicService.markListed(id, [row.uri]);
    } else {
      this.watchService.dismiss(new Map([[id, new Set([row.key])]]));
    }
    // The list keeps its height, so that the next row comes to where this one was
    this._render({ byReader: true });
  }

  _clear(groups) {
    if (groups.length === 0) return;
    const { watchService, topicService, pendingClears, announcedIds, readTopicRows } = this;
    this.clearing = clearGroups(groups, {
      watchService,
      topicService,
      pendingClears,
      announcedIds,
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

  _toggleTopic({ key }) {
    if (!this.expanded.delete(key)) this.expanded.add(key);
    this.panel.currentId = key;
    this._render({ byReader: true, refit: true });
  }

  _showMore({ key }) {
    const count = this.shown.get(key) ?? ROWS_PER_PAGE;
    this.shown.set(key, count + ROWS_PER_PAGE);
    this._render({ byReader: true, refit: true });
    // On to the first row added, which is where the button was
    const rows = this.panel.items.filter((item) => item.row && item.group.key === key);
    this.panel.focus(rows[count]?.id, { isWaiting: true });
  }

  /** A link that opens here, not in a new tab, leaves the panel; other clicks are the browser's. */
  _follow(event, { group }) {
    const link = event.target.closest('a');
    if (hasModifier(event) || link.target === '_blank') return;
    if (group.kind === 'trending') {
      event.preventDefault();
      this._save();
      this.close({ restoreFocus: false });
      const detail = { section: 'trending' };
      document.dispatchEvent(new window.CustomEvent(OPEN_WATCHED_TAB_EVENT, { detail }));
      return;
    }
    if (link.getAttribute('href') === '#') {
      event.preventDefault();
      return;
    }
    // The link's own default opens the page, after this: a link taken away now would open nothing
    this._save();
    setTimeout(() => this.close({ restoreFocus: false }), 0);
  }
}
