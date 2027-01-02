// The "Watched" tab on /notifications: a tab next to Bluesky's own notification tabs that
// lists watched threads and their unseen replies, then watched and muted topics and the trending
// list. All DOM work lives here; the markup comes from watchedList.js and topics/topicsPanel.js.

import { pageTopHeight } from '../bar/TopicsBarPlace.js';
import { guardButtonKeys, keepKeysOn } from '../buttonKeys.js';
import { waitForElement } from '../utils.js';
import { mutedCount } from '../topics/muteCounts.js';
import { muteTopic, unmuteTopic } from '../topics/muteTopic.js';
import { TAGS_CHANGED_EVENT, tagService } from '../topics/TagService.js';
import { TOPICS_CHANGED_EVENT } from '../topics/TopicService.js';
import {
  MUTED_COUNT_ATTR,
  TAGGED_LINE_ID,
  emptyView,
  morePage,
  mutedCountText,
  openPage,
  orderTopics,
  parseTarget,
  parseView,
  serializeView,
  shownUris,
  taggedPostsText,
  topicsOffHtml,
  topicsPanelHtml,
  updateView,
} from '../topics/topicsPanel.js';
import { WATCH_CHANGED_EVENT, OPEN_WATCHED_TAB_EVENT } from './WatchService.js';
import { WATCHED_TAB_URL, activitySummary } from './watchCopy.js';
import { buildWatchedEntries, watchedPanelHtml } from './watchedList.js';

/**
 * Every Bluesky selector this file relies on. If Bluesky's markup changes, adjust these
 * (and, at most, `_tabRow` / `_insert` / `_markBluesky`).
 *
 * Bluesky's tab bar is a row of pill tabs. Each `[role="tab"]` sits in its own wrapper div
 * in the row, and its own text is invisible (opacity 0). What you see are absolutely
 * positioned siblings after the wrappers, placed by measured offsets: one border pill per
 * tab, a sliding highlight under the selected tab, and an aria-hidden label overlay per tab.
 * There is no aria-selected; only the (localized) aria-label says which tab is selected, so
 * nothing here depends on which one it is.
 */
export const NOTIF_SELECTORS = {
  /** The notifications screen root. */
  screen: '[data-testid="notificationsScreen"]',
  /** Bluesky's tab bar inside the screen. */
  tablist: '[role="tablist"]',
  /** One of Bluesky's tabs (its parent is the tab's wrapper, whose parent is the tab row). */
  tab: '[role="tab"]',
  /** In the tab row: the sliding selected-tab highlight (not a tab wrapper, label or pill). */
  highlight: ':scope > :not([aria-hidden="true"]):not(:has([role="tab"])):has(> *)',
  /** In the tab row: the visible tab labels, one per tab, in tab order. */
  labels: ':scope > [aria-hidden="true"]',
  /** Bluesky's notification lists (one page per tab); our panel replaces it. */
  list: '[data-testid="notificationsPagerView"]',
  /** The left-nav link to the notifications page. */
  navLink: 'a[aria-label="Notifications"]',
};

const NOTIFICATIONS_PATH = '/notifications';
const WATCHED_HASH = '#watched';
// How long to wait for the notifications screen after clicking the nav link
const PENDING_OPEN_TIMEOUT_MS = 5000;
const PENDING_OPEN_POLL_MS = 100;
// While the Watched view is open, how often to check that we're still on /notifications
// (Bluesky navigates with pushState, which fires no event)
const LEAVE_CHECK_MS = 500;
// How long to keep putting the page at a restored or requested position, while the lists and
// Bluesky's own page are still loading. Any input from the user ends it sooner (a click can come
// without a pointer or key event, from assistive technology).
const SCROLL_SETTLE_MS = 5000;
// Room left above a topic or section brought into view
const SCROLL_GAP_PX = 8;
const VIEW_STORAGE_KEY = 'bsky-nav-watched-view';
const TARGET_STORAGE_KEY = 'bsky-nav-watched-target';
const USER_INPUT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown', 'click'];
// What identifies a control in the panel, and a list row, across redraws
const CONTROL_ATTRS = [
  'data-topic-section',
  'data-topic-id',
  'data-topic-post',
  'data-topic-action',
  'data-post-id',
  'data-watched-action',
  'data-watched-kind',
  'data-watched-depth',
  'href',
];
const ROW_ATTRS = ['data-topic-section', 'data-topic-id', 'data-topic-post'];
const ROW_SELECTOR = '[data-topic-id], [data-topic-post]';

// Bluesky's own nodes only ever get these data attributes (React leaves attributes it
// doesn't manage alone, where it may rewrite className): one on the screen while the view
// is open, and one naming the role of each node our CSS restyles. All removed on deactivate.
const ACTIVE_ATTR = 'data-bsky-nav-watched-active';
const MARK_ATTR = 'data-bsky-nav-watched';
const MARK_HIGHLIGHT = 'highlight';
const MARK_LABEL = 'label';
const MARK_LIST = 'list';
const TAB_WRAP_CLASS = 'bsky-nav-watched-tab-wrap';
const TAB_CLASS = 'bsky-nav-watched-tab';
const PANEL_CLASS = 'bsky-nav-watched-panel';
const MUTE_BUTTONS = ['mute', 'unmute']
  .map((action) => `.${PANEL_CLASS} [data-topic-action="${action}"]`)
  .join();

const DEPTH_SELECTOR = `.${PANEL_CLASS} [data-watched-depth]`;

let muteKeysGuarded = false;

function isVisible(el) {
  return el.getClientRects().length > 0;
}

/** querySelector(All) that treats a selector the browser can't parse (e.g. no :has()) as no match. */
function safeQuery(root, selector, all = false) {
  try {
    return all ? [...root.querySelectorAll(selector)] : root.querySelector(selector);
  } catch {
    return all ? [] : null;
  }
}

/** A string naming `el` by its own and its ancestors' `attrs`. */
function keyOf(el, attrs) {
  return JSON.stringify(
    attrs.map((name) => {
      const value = el.closest(`[${name}]`)?.getAttribute(name) ?? '';
      // A bell is the same control whether its watch is on or off
      return name === 'data-topic-action' && value === 'unwatch' ? 'watch' : value;
    })
  );
}

export class WatchedTab {
  /**
   * @param {object} options
   * @param {object} options.service the WatchService
   * @param {object} [options.topics] the TopicService; without it only threads are shown
   * @param {object} options.config ConfigWrapper
   */
  constructor({ service, topics = null, config }) {
    this.service = service;
    this.topics = topics;
    this.config = config;
    this.started = false;
    this.active = false;
    this.pendingOpen = false;
    this.screen = null;
    this.screenObserver = null;
    this.screenWatcher = null;
    this.ensureFrame = null;
    this.renderFrame = null;
    this.pendingTimer = null;
    this.leaveTimer = null;
    this.focusAfterRender = null;
    this.tabWrapEl = null;
    this.tabEl = null;
    this.panelEl = null;
    // The panel's two parts and the markup render() last wrote to each, to skip identical rewrites
    this.parts = [];
    // Topics: what is expanded and where the page was, and whether to take that from storage
    this.view = emptyView();
    this.restoreView = false;
    // The topic or section an open request asked for: { topicId } or { section }
    this.pendingTarget = null;
    // The position being settled on: { top } or { target }, with its deadline `until`
    this.scrollGoal = null;
    // The trend whose watch was just refused, and whether trendsOpened() was called this visit
    this.limitTopicId = null;
    this.trendsNoted = false;
    // The row whose Mute button was just refused: { section, topicId }
    this.refusedMute = null;
    /** Called when `isShown` may have changed. */
    this.onShownChange = () => {};

    this._onWatchChanged = () => this._scheduleRender();
    this._onTagsChanged = () => {
      if (this.active && this.panelEl) this._updateNumbers();
    };
    this._onOpen = (event) => this.open(event.detail);
    this._onScroll = () => {
      if (this.active && !this.scrollGoal && this._onNotificationsPage()) {
        this.view.scrollY = window.scrollY;
      }
    };
    this._onUserInput = () => {
      if (!this.scrollGoal) return;
      this.scrollGoal = null;
      this._onScroll();
    };
    this._onPageHide = () => {
      if (this.active) this._saveView();
    };
    this._onHashChange = () => {
      if (this._onNotificationsPage() && window.location.hash === WATCHED_HASH) this.activate();
    };
    // Back/forward: leaving /notifications closes the view; returning to a #watched entry
    // opens it once the screen is back
    this._onPopState = () => {
      if (!this._onNotificationsPage()) {
        this.deactivate();
      } else if (window.location.hash === WATCHED_HASH && !this.active) {
        this.pendingOpen = true;
        this.restoreView = true;
        this._ensure();
      }
    };
    this._onDocClick = (event) => this._maybeLeaveForBlueskyTab(event);
    this._onDocKeydown = (event) => {
      if (event.key === 'Enter' || event.key === ' ') this._maybeLeaveForBlueskyTab(event);
    };
  }

  /**
   * Whether the tab is what the notifications page shows, or will be in a moment, in place of
   * Bluesky's list.
   */
  isShown() {
    if (!this.started) return false;
    // After Back the address is there first
    const isAddressed = this._onNotificationsPage() && window.location.hash === WATCHED_HASH;
    return this.active || this.pendingOpen || isAddressed;
  }

  /** Start watching for the notifications screen and listening for open requests. */
  start() {
    if (this.started) return;
    this.started = true;
    // A full load of /notifications#watched opens the tab once it exists
    if (this._onNotificationsPage() && window.location.hash === WATCHED_HASH) {
      this.pendingOpen = true;
      this.pendingTarget = this._takeStoredTarget();
      this.restoreView = !this.pendingTarget;
    }
    document.addEventListener(WATCH_CHANGED_EVENT, this._onWatchChanged);
    document.addEventListener(TOPICS_CHANGED_EVENT, this._onWatchChanged);
    document.addEventListener(TAGS_CHANGED_EVENT, this._onTagsChanged);
    document.addEventListener(OPEN_WATCHED_TAB_EVENT, this._onOpen);
    window.addEventListener('hashchange', this._onHashChange);
    window.addEventListener('popstate', this._onPopState);
    window.addEventListener('scroll', this._onScroll, { passive: true });
    window.addEventListener('pagehide', this._onPageHide);
    for (const type of USER_INPUT_EVENTS) {
      window.addEventListener(type, this._onUserInput, { capture: true, passive: true });
    }
    // Capture phase, never stopped: Bluesky still switches its own tab
    document.addEventListener('click', this._onDocClick, true);
    document.addEventListener('keydown', this._onDocKeydown, true);
    this.screenWatcher = waitForElement(
      NOTIF_SELECTORS.screen,
      (screen) => this._attachScreen(screen),
      (screen) => this._detachScreen(screen)
    );
  }

  /** Stop everything and remove the tab and panel, restoring Bluesky's view. */
  stop() {
    if (!this.started) return;
    this.deactivate();
    this.started = false;
    this.pendingOpen = false;
    document.removeEventListener(WATCH_CHANGED_EVENT, this._onWatchChanged);
    document.removeEventListener(TOPICS_CHANGED_EVENT, this._onWatchChanged);
    document.removeEventListener(TAGS_CHANGED_EVENT, this._onTagsChanged);
    document.removeEventListener(OPEN_WATCHED_TAB_EVENT, this._onOpen);
    window.removeEventListener('hashchange', this._onHashChange);
    window.removeEventListener('popstate', this._onPopState);
    window.removeEventListener('scroll', this._onScroll);
    window.removeEventListener('pagehide', this._onPageHide);
    for (const type of USER_INPUT_EVENTS) {
      window.removeEventListener(type, this._onUserInput, true);
    }
    document.removeEventListener('click', this._onDocClick, true);
    document.removeEventListener('keydown', this._onDocKeydown, true);
    this.screenWatcher?.disconnect();
    this.screenWatcher = null;
    this.screenObserver?.disconnect();
    this.screenObserver = null;
    if (this.ensureFrame) window.cancelAnimationFrame(this.ensureFrame);
    if (this.renderFrame) window.cancelAnimationFrame(this.renderFrame);
    this.ensureFrame = null;
    this.renderFrame = null;
    this._clearPendingTimer();
    this.tabWrapEl?.remove();
    this.panelEl?.remove();
    this.tabWrapEl = null;
    this.tabEl = null;
    this.panelEl = null;
    this.parts = [];
    this.screen = null;
  }

  /**
   * Open the Watched tab: here if this is the notifications page, else go there first.
   * @param {{topicId?: string, section?: 'trending'}|null} [target] a topic to expand, or a
   *   section, to bring into view
   */
  open(target = null) {
    this.pendingTarget = target;
    this.restoreView = false;
    if (this._onNotificationsPage() && this.screen) {
      this.activate();
      return;
    }
    this.pendingOpen = true;
    const link = document.querySelector(NOTIF_SELECTORS.navLink);
    if (!link) {
      this._storeTarget(target);
      window.location.href = WATCHED_TAB_URL;
      return;
    }
    link.click();
    // The screen may already be mounted (and just hidden), so no mutation announces it
    this._clearPendingTimer();
    const startedAt = Date.now();
    this.pendingTimer = window.setInterval(() => {
      if (!this.pendingOpen || Date.now() - startedAt > PENDING_OPEN_TIMEOUT_MS) {
        // Giving up: a later visit to /notifications must not open Watched by surprise
        this.pendingOpen = false;
        this.pendingTarget = null;
        this._clearPendingTimer();
        this.onShownChange();
        return;
      }
      this._ensure();
    }, PENDING_OPEN_POLL_MS);
  }

  /** Show the Watched list in place of Bluesky's notifications list. */
  activate() {
    // Cleared first: _ensure() activates a pending open itself
    this.pendingOpen = false;
    if (!this.screen || !this._ensure()) {
      // Bluesky's tab bar can go while the view stays open; an open request still applies then
      if (this.active && this.pendingTarget && this._showTopics()) {
        this._applyTarget();
        this.render();
        return;
      }
      this.pendingOpen = true;
      return;
    }
    this._clearPendingTimer();
    if (!this.active) this._startVisit();
    this.active = true;
    this._markBluesky();
    this.tabEl.setAttribute('aria-selected', 'true');
    // Bluesky's tab bar scrolls sideways when the tabs don't fit; bring ours into view once
    // the bar has laid out
    window.requestAnimationFrame(() => {
      if (this.active) this.tabEl?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
    this._startLeaveCheck();
    this._updatePanelOffset();
    this._applyTarget();
    this.render();
    if (window.location.hash !== WATCHED_HASH) {
      window.history.replaceState(window.history.state, '', WATCHED_TAB_URL);
    }
    this.onShownChange();
  }

  /** Restore Bluesky's own view and drop the #watched hash. */
  deactivate() {
    this.pendingOpen = false;
    this.pendingTarget = null;
    this.restoreView = false;
    this._clearPendingTimer();
    this._stopLeaveCheck();
    if (!this.active) return;
    // Saved first: while the page settles, the view still holds the position it is going to
    this._saveView();
    this.scrollGoal = null;
    this.active = false;
    this._unmarkBluesky();
    this.tabEl?.setAttribute('aria-selected', 'false');
    if (this._onNotificationsPage() && window.location.hash === WATCHED_HASH) {
      const { pathname, search } = window.location;
      window.history.replaceState(window.history.state, '', pathname + search);
    }
    this.onShownChange();
  }

  /** Redraw the tab's count pill and, if open, the list. */
  render() {
    if (this.renderFrame) {
      window.cancelAnimationFrame(this.renderFrame);
      this.renderFrame = null;
    }
    this._renderCount();
    if (!this.panelEl || !this.active) return;
    const showThreads = this._showThreads();
    const showTopics = this._showTopics();
    // With threads off, the tab stays if another tab turns topics off, so say why it is empty
    const noTopics = showThreads ? '' : topicsOffHtml();
    const html = [
      showThreads ? this._threadsHtml() : '',
      showTopics ? this._topicsHtml() : noTopics,
    ];
    this.panelEl.setAttribute('aria-label', this._panelLabel());
    // Rewriting identical markup would only drop focus and text selection
    const changed = this.parts.filter((part, i) => part.html !== html[i]);
    if (changed.length === 0) {
      this.focusAfterRender = null;
      this._updateNumbers();
      this._settleScroll();
      return;
    }
    const focused = this.panelEl.contains(document.activeElement)
      ? keyOf(document.activeElement, CONTROL_ATTRS)
      : null;
    const anchors = showTopics ? this._scrollAnchors() : [];
    this.parts.forEach((part, i) => {
      if (!changed.includes(part)) return;
      part.html = html[i];
      part.el.innerHTML = html[i];
    });
    this._renderNumbers();
    this._restoreFocus(focused);
    this._holdScroll(anchors);
    this._settleScroll();
  }

  // Internals

  _showTopics() {
    // The service also knows when another browser tab turned topics off
    return Boolean(this.config.get('trendingTopics') && this.topics?.isEnabled());
  }

  _showThreads() {
    // Without topics the tab only runs while threads are on
    return !this.topics || Boolean(this.config.get('watchThreads'));
  }

  _panelLabel() {
    if (!this._showTopics()) return 'Watched threads';
    return this._showThreads() ? 'Watched threads and topics' : 'Watched topics';
  }

  _threadsHtml() {
    const entries = buildWatchedEntries(
      this.service.getWatches(),
      Date.now(),
      this.service.defaultKinds?.()
    );
    return watchedPanelHtml({ entries, hasApi: this.service.hasApi() });
  }

  /** Bring the open pages and the topic order up to date, then build the topic sections. */
  _topicsHtml() {
    if (!this.trendsNoted) {
      this.trendsNoted = true;
      this.topics.trendsOpened();
    }
    const nowMs = Date.now();
    const postOptions = this.topics.postOptions();
    const topics = this.topics.getTopics();
    this.view = updateView(this.view, topics, nowMs, postOptions);
    return topicsPanelHtml({
      topics: orderTopics(this.view.order, topics),
      trends: this.topics.getTrends(),
      expandedIds: this.view.expanded,
      pages: this.view.pages,
      status: this.topics.status(),
      nowMs,
      isNew: (topicId) => this.topics.isNewSinceOpened(topicId),
      postOptions,
      limitTopicId: this.limitTopicId,
      mutes: this.topics.getMutes(),
      refusedMute: this.refusedMute,
    });
  }

  /** Start from what was open before Back or a reload, else with every topic collapsed. */
  _startVisit() {
    this.view = emptyView();
    this.limitTopicId = null;
    this.refusedMute = null;
    this.trendsNoted = false;
    if (this.restoreView && this._showTopics()) {
      try {
        this.view = parseView(window.sessionStorage.getItem(VIEW_STORAGE_KEY));
      } catch {
        // Storage can be blocked; the tab just opens fresh
      }
      if (this.view.scrollY > 0) this._scrollTo({ top: this.view.scrollY });
    }
    this.restoreView = false;
  }

  _saveView() {
    if (!this._showTopics()) return;
    this._onScroll();
    try {
      window.sessionStorage.setItem(VIEW_STORAGE_KEY, serializeView(this.view));
    } catch {
      // Full or blocked storage only costs Back its place
    }
  }

  /** Keep an open request's target for the page load that will show it. */
  _storeTarget(target) {
    if (!target) return;
    try {
      window.sessionStorage.setItem(TARGET_STORAGE_KEY, JSON.stringify(target));
    } catch {
      // The tab still opens, just without going to the topic
    }
  }

  _takeStoredTarget() {
    try {
      const text = window.sessionStorage.getItem(TARGET_STORAGE_KEY);
      window.sessionStorage.removeItem(TARGET_STORAGE_KEY);
      return parseTarget(text);
    } catch {
      return null;
    }
  }

  /** Do what an open request asked for; render() must follow. */
  _applyTarget() {
    const target = this.pendingTarget;
    this.pendingTarget = null;
    if (!target || !this._showTopics()) return;
    if (target.topicId) {
      if (!this.topics.isWatched(target.topicId)) return;
      this._expandTopic(target.topicId);
    }
    this._scrollTo({ target });
  }

  _expandTopic(topicId) {
    const record = this.topics.getTopics().find((t) => t.topicId === topicId);
    if (!record) return;
    this.view.expanded.add(topicId);
    this._showPage(topicId, openPage(record, Date.now(), this.topics.postOptions()));
  }

  /** Set an expanded topic's page and mark the posts it shows as seen. */
  _showPage(topicId, page) {
    this.view.pages.set(topicId, page);
    this.topics.markListed(topicId, shownUris(page));
  }

  /** Keep the page at a position until it has settled or the user takes over. */
  _scrollTo(goal) {
    this.scrollGoal = { ...goal, until: Date.now() + SCROLL_SETTLE_MS };
    window.requestAnimationFrame(() => this._settleScroll());
  }

  _settleScroll() {
    const goal = this.scrollGoal;
    if (!goal || !this.active || !this.panelEl) return;
    if (Date.now() >= goal.until) {
      this.scrollGoal = null;
      this._onScroll();
      return;
    }
    const top = goal.target ? this._targetTop(goal.target) : goal.top;
    if (top === null || Math.abs(window.scrollY - top) < 1) return;
    window.scrollTo({ top, behavior: 'instant' });
  }

  /** Where to scroll to put a topic or section just below Bluesky's header, if it is there. */
  _targetTop({ topicId }) {
    const el = topicId
      ? this._toggleFor(topicId)?.closest('[data-topic-id]')
      : this.panelEl.querySelector('[data-topic-section="trending"]');
    if (!el) return null;
    const top = window.scrollY + el.getBoundingClientRect().top - this._headerHeight();
    return Math.max(0, Math.round(top - SCROLL_GAP_PX));
  }

  /** The button that expands a watched topic, if it is there. */
  _toggleFor(topicId) {
    return [...this.panelEl.querySelectorAll('[data-topic-action="toggle"]')].find(
      (el) => el.closest('[data-topic-id]').getAttribute('data-topic-id') === topicId
    );
  }

  /** Where Bluesky's fixed header ends: its height is the panel's top padding. */
  _headerHeight() {
    return pageTopHeight() + (parseFloat(this.panelEl.style.paddingTop) || 0);
  }

  /**
   * The topic rows whose place on screen a redraw should keep, best first: the one just acted
   * on, or the ones in view. Never a thread's: threads change places, and following one would
   * drag the page along. None at the top of the page, where new posts should show, or after an
   * action on a thread, which redraws as it does without topics. A row that muting or unmuting
   * takes away leaves its place to the next ones of its section, or else to those before it.
   * @returns {Array<{key: string, top: number}>}
   */
  _scrollAnchors() {
    const action = this.focusAfterRender;
    if (this.scrollGoal || (action && !action.rowKey)) return [];
    if (!action && window.scrollY === 0) return [];
    const headerHeight = this._headerHeight();
    if (action?.isMuting) {
      return action.rowsNear
        .filter((el) => el.isConnected)
        .map((el) => ({ key: keyOf(el, ROW_ATTRS), top: el.getBoundingClientRect().top }));
    }
    return this._rows()
      .map(({ el, key }) => ({ key, top: el.getBoundingClientRect().top }))
      .filter(({ key, top }) =>
        action ? key === action.rowKey : top >= headerHeight && top < window.innerHeight
      );
  }

  _rows() {
    return [...this.panelEl.querySelectorAll(ROW_SELECTOR)].map((el) => ({
      el,
      key: keyOf(el, ROW_ATTRS),
    }));
  }

  _holdScroll(anchors) {
    if (anchors.length === 0) return;
    const rows = new Map(this._rows().map(({ el, key }) => [key, el]));
    const anchor = anchors.find(({ key }) => rows.has(key));
    if (!anchor) return;
    const moved = rows.get(anchor.key).getBoundingClientRect().top - anchor.top;
    if (Math.abs(moved) >= 1) window.scrollBy({ top: moved, behavior: 'instant' });
  }

  _onNotificationsPage() {
    return window.location.pathname === NOTIFICATIONS_PATH;
  }

  _clearPendingTimer() {
    if (this.pendingTimer) window.clearInterval(this.pendingTimer);
    this.pendingTimer = null;
  }

  /** Close the view once Bluesky navigates away from /notifications. */
  _startLeaveCheck() {
    if (this.leaveTimer) return;
    this.leaveTimer = window.setInterval(() => {
      if (!this._onNotificationsPage()) this.deactivate();
      // The header's height can change without a DOM mutation (resize, font load)
      else {
        this._updatePanelOffset();
        // Home, kept behind this page, can mute more posts without an event
        if (this._staleMutedCounts().length > 0) this._updateNumbers();
        this._settleScroll();
      }
    }, LEAVE_CHECK_MS);
  }

  _stopLeaveCheck() {
    if (this.leaveTimer) window.clearInterval(this.leaveTimer);
    this.leaveTimer = null;
  }

  /**
   * After Mark seen / Stop watching re-renders the list, put focus somewhere sensible:
   * the same entry's next button, else the entry now at that position (or the last one),
   * else the panel itself. Any other redraw puts focus back on the control that had it.
   * @param {string|null} focused the key of the control that had focus
   */
  _restoreFocus(focused) {
    const target = this.focusAfterRender;
    this.focusAfterRender = null;
    if (!this.panelEl) return;
    if (!target || target.controlKey) {
      this._restoreControlFocus(target, focused);
      return;
    }
    const entries = [...this.panelEl.querySelectorAll('[data-post-id]')];
    const same = entries.find((el) => el.getAttribute('data-post-id') === target.postId);
    let el = target.kind
      ? same?.querySelector(`[data-watched-kind="${target.kind}"]`)
      : same?.querySelector('[data-watched-action="unwatch"]');
    if (!el && entries.length > 0) {
      const next = entries[Math.min(target.index, entries.length - 1)];
      el = next.querySelector('[data-watched-action]');
    }
    (el || this.panelEl).focus();
  }

  /**
   * Focus the control a topic action left off at, else the next watched topic, the first trend's
   * bell or the panel. After muting or unmuting, the same button of the next topic in the
   * section comes before those, or, with none left there, the topic's own button elsewhere. With no
   * action, focus the control that had focus, if it was replaced; if it is gone, its topic's toggle
   * or the panel.
   */
  _restoreControlFocus(target, focused) {
    const key = target?.controlKey ?? focused;
    if (!key || (!target && this.panelEl.contains(document.activeElement))) return;
    const controls = [...this.panelEl.querySelectorAll('a[href], button, input, select')];
    const inPost = (control) =>
      control.closest('[data-topic-post]')?.getAttribute('data-topic-post') === target.postUri &&
      control.closest('[data-topic-id]').getAttribute('data-topic-id') === target.topicId;
    let el = controls.find(
      target?.postUri ? inPost : (control) => keyOf(control, CONTROL_ATTRS) === key
    );
    if (!el && target?.isMuting) {
      const { section, action, index, topicId } = target;
      const others = this.panelEl.querySelectorAll(
        `[data-topic-section="${section}"] [data-topic-action="${action}"]`
      );
      el = others[Math.min(index, others.length - 1)] || this._muteButtonFor(topicId);
    }
    if (!el && target) {
      const toggles = this.panelEl.querySelectorAll('[data-topic-action="toggle"]');
      el =
        toggles[Math.min(target.index, toggles.length - 1)] ||
        this.panelEl.querySelector('[data-topic-section="trending"] [aria-pressed]') ||
        this.panelEl;
    }
    if (!el) {
      const topicId = JSON.parse(focused)[CONTROL_ATTRS.indexOf('data-topic-id')];
      el = (topicId && this._toggleFor(topicId)) || this.panelEl;
    }
    el.focus({ preventScroll: true });
  }

  /**
   * Render after the current event finishes. A click on a link to a topic's post marks the post
   * read, which re-renders the list; replacing the link mid-click would cancel its navigation.
   */
  _scheduleRender() {
    if (this.renderFrame) return;
    this.renderFrame = window.requestAnimationFrame(() => {
      this.renderFrame = null;
      this.render();
    });
  }

  _attachScreen(screen) {
    if (this.screen === screen) return;
    this.screenObserver?.disconnect();
    this.screen = screen;
    // React re-renders the tab bar (e.g. on every tab switch); put the tab back each time
    this.screenObserver = new MutationObserver(() => {
      if (this.ensureFrame) return;
      this.ensureFrame = window.requestAnimationFrame(() => {
        this.ensureFrame = null;
        this._ensure();
      });
    });
    this.screenObserver.observe(screen, { childList: true, subtree: true });
    this._ensure();
  }

  _detachScreen(screen) {
    if (this.screen !== screen) return;
    this.screenObserver?.disconnect();
    this.screenObserver = null;
    this._unmarkBluesky();
    this.screen = null;
    if (this.active) {
      // Inactive first, so that the scroll position of a page without the list isn't saved
      this.active = false;
      this._saveView();
    }
    this.scrollGoal = null;
    // Another notifications screen may still be mounted
    const other = [...document.querySelectorAll(NOTIF_SELECTORS.screen)].find(
      (el) => el !== screen
    );
    if (other) this._attachScreen(other);
  }

  /** Bluesky's tabs in the tab bar, without ours. */
  _blueskyTabs(tablist) {
    return [...tablist.querySelectorAll(NOTIF_SELECTORS.tab)].filter((t) => t !== this.tabEl);
  }

  /** The row holding Bluesky's tab wrappers and their overlays. */
  _tabRow(tabs) {
    return tabs[0].parentElement?.parentElement ?? null;
  }

  /**
   * Make sure the tab and panel are in the screen; insert them if React dropped them.
   * Activates a pending open once everything is in place.
   * @returns {boolean} whether the tab is in place
   */
  _ensure() {
    const screen = this.screen;
    if (!screen) return false;
    const tablist = screen.querySelector(NOTIF_SELECTORS.tablist);
    const tabs = tablist ? this._blueskyTabs(tablist) : [];
    if (!tablist || tabs.length === 0 || !this._insert(tabs)) return false;
    if (this.active) this._markBluesky();
    if (this.pendingOpen && this._onNotificationsPage() && isVisible(screen)) {
      if (this.active) {
        this.pendingOpen = false;
        this._clearPendingTimer();
        this._applyTarget();
        this.render();
      } else {
        this.activate();
      }
    }
    return true;
  }

  /**
   * Put our tab right after Bluesky's last tab wrapper (before the overlays, which Bluesky
   * places by measured offsets, so they stay aligned) and our panel right after the list.
   * @returns {boolean} whether the tab is in place
   */
  _insert(tabs) {
    const row = this._tabRow(tabs);
    if (!row) return false;
    if (!this.tabWrapEl) this._createTab();
    if (!this.panelEl) this.panelEl = this._createPanel();
    const lastWrapper = tabs[tabs.length - 1].parentElement;
    if (
      this.tabWrapEl.parentElement !== row ||
      this.tabWrapEl.previousElementSibling !== lastWrapper
    ) {
      row.insertBefore(this.tabWrapEl, lastWrapper.nextSibling);
      this._renderCount();
    }
    const list = this.screen.querySelector(NOTIF_SELECTORS.list);
    if (list && list.nextElementSibling !== this.panelEl) {
      list.after(this.panelEl);
      if (this.active) this.render();
    }
    return true;
  }

  /**
   * While Watched is open: hide Bluesky's list and its sliding highlight, and show every tab
   * label in the unselected color (without the highlight, the selected label's own color can
   * be dark on a dark page).
   */
  _markBluesky() {
    const screen = this.screen;
    const tablist = screen?.querySelector(NOTIF_SELECTORS.tablist);
    if (!tablist) return;
    const mark = (el, role) => {
      if (el && el.getAttribute(MARK_ATTR) !== role) el.setAttribute(MARK_ATTR, role);
    };
    if (!screen.hasAttribute(ACTIVE_ATTR)) screen.setAttribute(ACTIVE_ATTR, '');
    mark(screen.querySelector(NOTIF_SELECTORS.list), MARK_LIST);
    const tabs = this._blueskyTabs(tablist);
    const row = tabs.length ? this._tabRow(tabs) : null;
    if (row) {
      mark(safeQuery(row, NOTIF_SELECTORS.highlight), MARK_HIGHLIGHT);
      for (const label of safeQuery(row, NOTIF_SELECTORS.labels, true)) mark(label, MARK_LABEL);
    }
  }

  /**
   * Bluesky's header is fixed and its lists pad their top by its height; so does our panel.
   * Measured on activate and on the leave-check tick, not on every mutation frame.
   */
  _updatePanelOffset() {
    const tablist = this.screen?.querySelector(NOTIF_SELECTORS.tablist);
    if (!this.panelEl || !tablist) return;
    const header = this._fixedHeader(tablist);
    const pad = header ? `${Math.round(header.getBoundingClientRect().height)}px` : '';
    if (this.panelEl.style.paddingTop !== pad) this.panelEl.style.paddingTop = pad;
  }

  /** Undo everything `_markBluesky` did to Bluesky's nodes. */
  _unmarkBluesky() {
    const screen = this.screen;
    if (!screen) return;
    screen.removeAttribute(ACTIVE_ATTR);
    screen.querySelectorAll(`[${MARK_ATTR}]`).forEach((el) => el.removeAttribute(MARK_ATTR));
  }

  /** The fixed header that holds the tab bar, if any. */
  _fixedHeader(tablist) {
    for (let el = tablist.parentElement; el && el !== this.screen; el = el.parentElement) {
      if (window.getComputedStyle(el).position === 'fixed') return el;
    }
    return null;
  }

  _createTab() {
    const wrap = document.createElement('div');
    wrap.className = TAB_WRAP_CLASS;
    const tab = document.createElement('div');
    tab.className = TAB_CLASS;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('tabindex', '0');
    tab.setAttribute('aria-selected', 'false');
    tab.innerHTML =
      '<span class="bsky-nav-watched-tab-label">Watched</span>' +
      '<span class="bsky-nav-watched-tab-count" hidden></span>';
    tab.addEventListener('click', () => this.activate());
    tab.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.activate();
      }
    });
    wrap.appendChild(tab);
    this.tabWrapEl = wrap;
    this.tabEl = tab;
  }

  _createPanel() {
    const panel = document.createElement('div');
    panel.className = PANEL_CLASS;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-label', this._panelLabel());
    // Focus lands here when an action empties the list
    panel.setAttribute('tabindex', '-1');
    // Threads, then topics, so that a change to one leaves the other's markup alone
    this.parts = [0, 1].map(() => ({ el: document.createElement('div'), html: '' }));
    panel.append(...this.parts.map((part) => part.el));
    panel.addEventListener('click', (event) => this._onPanelClick(event));
    if (!muteKeysGuarded) {
      muteKeysGuarded = true;
      guardButtonKeys(MUTE_BUTTONS, { once: true });
      keepKeysOn(DEPTH_SELECTOR);
    }
    panel.addEventListener('change', (event) => this._onDepthChange(event));
    // Middle-click opens a link in a new tab; that counts as opening a topic's post too
    panel.addEventListener('auxclick', (event) => {
      if (event.button === 1) this._onPanelClick(event);
    });
    return panel;
  }

  _onPanelClick(event) {
    if (event.target.closest('[data-topic-section]')) {
      this._onTopicClick(event);
      return;
    }
    const entry = event.target.closest('[data-post-id]');
    if (!entry || !this.panelEl.contains(entry)) return;
    const postId = entry.getAttribute('data-post-id');
    // A Replies / Reposts / Quotes checkbox: what the watch reports. Turning the last one off
    // stops watching the post.
    const toggle = event.target.closest('[data-watched-kind]');
    if (toggle) {
      if (event.type !== 'click') return;
      const kind = toggle.getAttribute('data-watched-kind');
      const entries = [...this.panelEl.querySelectorAll('[data-post-id]')];
      this.focusAfterRender = { postId, index: entries.indexOf(entry), kind };
      const record = this.service.getWatch(postId);
      if (record) this.service.setKind(record, kind, toggle.checked);
      return;
    }
    const button = event.target.closest('[data-watched-action]');
    if (button) {
      const action = button.getAttribute('data-watched-action');
      const entries = [...this.panelEl.querySelectorAll('[data-post-id]')];
      this.focusAfterRender = { postId, index: entries.indexOf(entry) };
      if (action === 'mark-seen') this.service.markSeen(postId);
      else if (action === 'unwatch') this.service.unwatch(postId);
    }
    // Links navigate normally. Opening a thread clears nothing: each new reply or quote clears
    // once it is read.
  }

  /** Another depth was chosen for a watch. */
  _onDepthChange({ target }) {
    if (!target.matches(DEPTH_SELECTOR)) return;
    const entry = target.closest('[data-post-id]');
    this.service.setDepth(entry.getAttribute('data-post-id'), Number(target.value));
  }

  _onTopicClick(event) {
    const row = event.target.closest('[data-topic-id]');
    if (!row || !this.panelEl.contains(row)) return;
    const topicId = row.getAttribute('data-topic-id');
    const button = event.target.closest('[data-topic-action]');
    if (!button) {
      // Opening a post reads it. It is marked already unless it came in after the topic was
      // expanded.
      const post = event.target.closest('a[href]')?.closest('[data-topic-post]');
      if (post) this.topics.markListed(topicId, [post.getAttribute('data-topic-post')]);
      return;
    }
    if (event.type !== 'click') return;
    const action = button.getAttribute('data-topic-action');
    const isMuting = action === 'mute' || action === 'unmute';
    // By the second click of a double-click, another topic can be under the pointer
    if (isMuting && event.detail > 1) return;
    const rows = [...row.parentElement.children];
    const index = rows.indexOf(row);
    this.focusAfterRender = {
      topicId,
      action,
      section: row.closest('[data-topic-section]').getAttribute('data-topic-section'),
      controlKey: keyOf(button, CONTROL_ATTRS),
      rowKey: keyOf(row, ROW_ATTRS),
      index,
      isMuting,
      rowsNear: [...rows.slice(index), ...rows.slice(0, index).reverse()],
    };
    this.limitTopicId = null;
    this.refusedMute = null;
    this._doTopicAction(action, topicId);
    this._saveView();
    this._scheduleRender();
  }

  _doTopicAction(action, topicId) {
    const { view } = this;
    if (action === 'toggle') {
      if (view.expanded.has(topicId)) this._collapseTopic(topicId);
      else this._expandTopic(topicId);
    } else if (action === 'more') {
      const page = view.pages.get(topicId);
      if (!page) return;
      const next = morePage(page);
      this._showPage(topicId, next);
      // The button moves below the posts it adds, so carry on from the first of those
      this.focusAfterRender.postUri = next.uris[page.shown];
    } else if (action === 'watch') {
      const trend = this.topics.getTrends().find((t) => t.topicId === topicId);
      const result = trend && this.topics.watch(trend);
      if (result && !result.ok && result.reason === 'limit') this.limitTopicId = topicId;
    } else if (action === 'unwatch') {
      this._collapseTopic(topicId);
      this.topics.unwatch(topicId);
    } else if (action === 'mute') {
      this._mute(topicId, this.focusAfterRender.section);
    } else if (action === 'unmute') {
      const mute = this.topics.getMutes().find((m) => m.topicId === topicId);
      if (mute) unmuteTopic(mute);
    }
  }

  /** Mute the topic of a row in a section. */
  _mute(topicId, section) {
    const isTopic = (t) => t.topicId === topicId;
    // A watched topic can be off the list
    const topic = this.topics.getTrends().find(isTopic) ?? this.topics.getTopics().find(isTopic);
    if (!topic) return;
    const result = muteTopic(topic, {
      onUndone: () => this._onMuteUndone(),
      onFocusLost: () => this._focusTopic(topicId),
    });
    if (result.ok) this._collapseTopic(topicId);
    else if (result.reason === 'limit') this.refusedMute = { section, topicId };
  }

  _onMuteUndone() {
    this.refusedMute = null;
    // Also when nothing was undone, as another tab's change isn't drawn yet
    this._scheduleRender();
  }

  /** The keyboard was on the message about a topic, which is gone: go on from the topic. */
  _focusTopic(topicId) {
    if (!this.active || !this.panelEl) return;
    this.render();
    const button = this._muteButtonFor(topicId) || this._muteButtonFor(topicId, 'unmute');
    (button || this.panelEl).focus({ preventScroll: true });
  }

  /** The first Mute (or Unmute) button for a topic, if it is there. */
  _muteButtonFor(topicId, action = 'mute') {
    return [...this.panelEl.querySelectorAll(`[data-topic-action="${action}"]`)].find(
      (el) => el.closest('[data-topic-id]').getAttribute('data-topic-id') === topicId
    );
  }

  _collapseTopic(topicId) {
    this.view.expanded.delete(topicId);
    this.view.pages.delete(topicId);
  }

  /** Say how many posts are tagged, while badges are on. The line's text is all that changes. */
  _renderTaggedLine() {
    const line = this.panelEl.querySelector(`#${TAGGED_LINE_ID}`);
    if (!line) return;
    line.hidden = !tagService.areBadgesOn();
    const text = line.hidden ? '' : taggedPostsText(tagService.counts());
    if (line.textContent !== text) line.textContent = text;
  }

  /** The counts of muted posts that no longer say what they should: [{el, text}]. */
  _staleMutedCounts() {
    return [...(this.panelEl?.querySelectorAll(`[${MUTED_COUNT_ATTR}]`) ?? [])]
      .map((el) => {
        const topicId = el.closest('[data-topic-id]').getAttribute('data-topic-id');
        return { el, text: mutedCountText(mutedCount(topicId)) };
      })
      .filter(({ el, text }) => el.textContent !== text);
  }

  /** Fill in the numbers that change while the lists stay the same. */
  _renderNumbers() {
    this._renderTaggedLine();
    for (const { el, text } of this._staleMutedCounts()) el.textContent = text;
  }

  /** The same without the rest, keeping the page in place if a line grows. */
  _updateNumbers() {
    const anchors = this._scrollAnchors();
    this._renderNumbers();
    this._holdScroll(anchors);
  }

  _renderCount() {
    const pill = this.tabEl?.querySelector('.bsky-nav-watched-tab-count');
    if (!pill) return;
    // Topics aren't counted: their numbers would swamp the threads'
    const total = this._showThreads() ? this.service.unseenTotal() : 0;
    pill.textContent = total > 0 ? String(total) : '';
    pill.hidden = total === 0;
    this.tabEl.setAttribute(
      'aria-label',
      total > 0 ? `Watched, ${activitySummary(this.service.unseenBreakdownTotal())}` : 'Watched'
    );
  }

  /** A click or Enter on one of Bluesky's tabs leaves the Watched view; Bluesky handles the rest. */
  _maybeLeaveForBlueskyTab(event) {
    if (!this.active || !this.screen) return;
    const tab = event.target.closest?.(NOTIF_SELECTORS.tab);
    if (!tab || tab === this.tabEl || this.tabEl?.contains(tab)) return;
    if (!tab.closest(NOTIF_SELECTORS.tablist) || !this.screen.contains(tab)) return;
    this.deactivate();
  }
}
