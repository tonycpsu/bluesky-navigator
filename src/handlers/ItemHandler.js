// ItemHandler.js - Base handler for item-based navigation (feed items, posts, etc.)

import constants from '../constants.js';
import * as utils from '../utils.js';
import * as dateFns from 'date-fns';
import * as htmlToImage from 'html-to-image';
import { Handler } from './Handler.js';
import {
  measureToolbarHeight,
  measureStatusBarHeight,
  FIT_BODY_CLASS,
  FIT_CAPTURE_CLASS,
  FIT_SCROLL_SLACK,
  FIT_RESET_PENDING_CLASS,
  isInVisibleArea,
} from '../fitPosts.js';
import { formatPost, urlForPost } from './postFormatting.js';
import {
  actionOn,
  actionsDisabledReason,
  clearSidecarActionsHost,
  closeSidecarRepostMenu,
  NATIVE_LIKE_SELECTOR,
  openSidecarRepostMenu,
  postIdOfUri,
  quoteNativePost,
  setSidecarActionsHost,
  toggleSidecarAction,
} from '../sidecarActions.js';
import { sidecarTemplates } from '../renderPost.js';
import { rememberPendingComposer, renderedPostLink } from '../pendingComposer.js';
import { POSTS_READ_EVENT, notePostsRead, savePostsRead } from '../readPosts.js';
import { planUnrolledPostScroll } from './unrollScroll.js';
import {
  firstMediaOf,
  imageKeyOfUrl,
  linkMediaFromCard,
  nativeViewerCovers,
  threadMedia,
} from './threadMedia.js';
import { chooseCaptureColumns, chooseCapturePixelRatio } from './captureLayout.js';
import {
  authorThreadNodes,
  getLevelReplies,
  getThreadReplies,
  hasChildReplies,
  isAuthorThreadCutOff,
  markRepliesFetched,
  needsFetch,
} from '../sidecarDrill.js';
import {
  VFT_ROW_CLASS,
  VFT_SORT_INDEX_ATTR,
  postIdFromViewFullThreadHref,
  resolveViewFullThreadOwners,
  viewFullThreadLink,
} from './viewFullThread.js';
import { GestureHandler } from '../components/GestureHandler.js';
import { BottomSheet } from '../components/BottomSheet.js';
import { PostViewModal } from '../components/PostViewModal.js';
import { MediaViewer } from '../components/MediaViewer.js';
import { JumpButton } from '../components/JumpButton.js';
import { BOTTOM_PANEL_SELECTOR, TOP_PANEL_SELECTOR } from '../bar/BarPanel.js';
import { hasTopicsBar } from '../bar/tickerTopics.js';
import { topicPreviewEnd } from '../bar/TopicPostPreview.js';
import { pageTopHeight } from '../bar/TopicsBarPlace.js';
import { NavigableList } from '../utils/NavigableList.js';
import { isDarkTheme, getThemeBackground } from '../theme.js';
import { WATCH_CHANGED_EVENT } from '../watch/WatchService.js';
import {
  blockCounts,
  blockCountMatch,
  blockCountsNeeded,
  BLOCK_COUNT_MODES,
  blockCountTitle,
} from '../blockCounts.js';
import { followedAccounts } from '../followedAccounts.js';
import { profileFollowerCounts } from '../profileFollowerCounts.js';
import { atUriForWatch } from '../watch/replyTree.js';
import {
  periodToMs,
  refreshTimestampAges,
  tagTimestampAge,
  TIMESTAMP_LINK_SELECTOR,
  TIMESTAMP_AGE_SELECTOR,
} from '../timestampAge.js';
import {
  WATCH_BUTTON_CLASS,
  ensureWatchButton,
  findWatchButton,
  installWatchButtonClicks,
  openBellMenu,
  pressBell,
  refreshWatchButtons,
  removeWatchButtons,
  watchInfoFromButton,
} from '../watch/watchButton.js';
import { closeWatchMenu } from '../watch/watchMenu.js';
import { TAGS_CHANGED_EVENT, tagService } from '../topics/TagService.js';
import {
  TOPIC_SLOT_SELECTOR,
  findBadge,
  installTopicBadgeClicks,
  isOwnMutation,
  placeBadge,
  topOf,
  removeBadges,
  sameTopics,
} from '../topics/topicBadge.js';
import { closeTopicMenu, openTopicMenu, topicMenuAnchor } from '../topics/topicMenu.js';
import { MUTED_LINE_SELECTOR } from './mutedPosts.js';
import { showMessageToast } from '../markdownLinks/backupPost.js';
import { MODAL_DIALOG_SELECTOR, isMediaLightbox } from '../bskyDialog.js';

// Frames a captured whole thread (padding and theme background), in thread view and reader view
const CAPTURE_FRAME_CLASS = 'bsky-nav-capture-frame';
// Wraps a long captured thread into columns; the count is in CAPTURE_COLUMNS_PROPERTY
const CAPTURE_COLUMNS_CLASS = 'bsky-nav-capture-columns';
const CAPTURE_COLUMNS_PROPERTY = '--bsky-nav-capture-columns';
const THREAD_CAPTURE_NEEDS_API =
  'Thread screenshots need an App Password (AT Protocol settings)';
// On a post whose author has a most-blocked or block-count mark (markBlockStatus): the mark's type.
// Author rule colors leave such a post's display name and avatar to the mark.
const BLOCK_MARK_ATTR = 'data-bsky-nav-block-mark';

const { waitForElement, announceToScreenReader, getAnimationDuration } = utils;

/**
 * The script's own renderings of posts inside a bsky.app item (unrolled thread posts and their
 * badges): their post links aren't the item's post.
 */
const RENDERED_IN_ITEM_SELECTOR =
  '.proactive-unroll-root, .unrolled-replies, .unrolled-post-number, .sidecar-post';

/** How long changes to posts are collected before their topic badges are checked. */
const TOPIC_BADGE_CHECK_MS = 100;

/**
 * The post a link or path leads to.
 * @param {string|null|undefined} href
 * @returns {{actor: string, rkey: string}|null}
 */
export function postOfHref(href) {
  const match = /^(?:https:\/\/bsky\.app)?\/profile\/([^/]+)\/post\/([^/?#]+)/.exec(href ?? '');
  return match ? { actor: match[1], rkey: match[2] } : null;
}

/** The list an item or inline sidecar post is a row of; null for one in the fixed panel. */
function postListOf(el) {
  return (el.closest('.thread') ?? el.closest('.item'))?.parentElement ?? null;
}

/**
 * The whole header row that holds a post's time or its author's name: the outermost of the rows
 * around it, up to the column it shares with the post's text.
 * @param {Element} el
 * @returns {Element}
 */
export function headerRowOf(el) {
  let row = el;
  while (row.parentElement && window.getComputedStyle(row.parentElement).flexDirection === 'row') {
    row = row.parentElement;
  }
  return row;
}

/**
 * Where the topic badge of one of bsky.app's posts goes. In a feed there is a strip above the
 * avatar and the post: a gutter, for the line from the post above, and a column for "Reposted by".
 * The badge goes to the top of that column. Without such a strip it goes right above the header.
 * @param {Element} header from headerRowOf()
 * @returns {{parent: Element, before: Element|null}}
 */
export function badgePlaceAbove(header) {
  const strip = header.parentElement.parentElement?.previousElementSibling;
  const hasColumn =
    strip?.children.length === 2 && window.getComputedStyle(strip).flexDirection === 'row';
  return hasColumn
    ? topOf(strip.lastElementChild)
    : { parent: header.parentElement, before: header };
}

/** Whether an element or one it is in has no box (`display: none`). */
export function isHidden(el) {
  return el.getClientRects().length === 0;
}

/**
 * Every post a `getPostThread` answer holds: the post, those above it and those below.
 * @param {object} thread
 * @returns {object[]} PostView[]
 */
function postsOfThread(thread) {
  const posts = [];
  for (let node = thread?.parent; node; node = node.parent) posts.push(node.post);
  const nodes = [thread];
  while (nodes.length > 0) {
    const node = nodes.pop();
    posts.push(node?.post);
    nodes.push(...(node?.replies ?? []));
  }
  return posts.filter(Boolean);
}

/**
 * Extract post ID from a URL path segment.
 * @param {string} url - URL containing /post/ID pattern
 * @returns {string|null} The post ID or null
 */
function extractPostIdFromUrl(url) {
  const match = url.match(/post\/([^/]+)/);
  return match ? match[1] : null;
}

/**
 * 'ended' listener for the "disable video loop" option. A single shared function so
 * addEventListener dedupes it when an item is re-selected.
 */
function reloadVideoOnEnded(event) {
  event.currentTarget.load();
}

/**
 * Handler for navigating and interacting with scrollable item lists.
 * Provides keyboard navigation, mouse hover selection, intersection observers,
 * sidecar rendering, and various item actions (like, repost, reply, etc.).
 */
export class ItemHandler extends Handler {
  POPUP_MENU_SELECTOR = "div[aria-label^='Context menu backdrop']";
  THREAD_PAGE_SELECTOR = 'main > div > div > div';

  // Use shared color palette from constants
  FILTER_LIST_COLORS = constants.FILTER_LIST_COLORS;

  constructor(name, config, state, api, selector) {
    super(name, config, state, api);
    this.selector = selector;
    this.initSelection();
    this.initSidecarTemplates();

    this.loadNewerCallback = null;
    this.debounceTimeout = null;
    this.isPopupVisible = false;
    this.ignoreMouseMovement = false;
    this.loading = false;
    this.loadingNew = false;
    this.enableScrollMonitor = false;
    this.enableIntersectionObserver = false;
    this.handlingClick = false;
    this.itemStats = {};
    this.visibleItems = [];
    this.scrollTick = false;
    this.scrollTop = 0;
    this.scrollDirection = 0;
    this.selfThreadCache = {}; // Cache for API-detected self-threads (postId -> true)
    // Item element -> the posts (API views) of the thread unrolled into it
    this.unrolledThreads = new WeakMap();
    this.unrolledPostIds = new Set(); // Track post IDs shown in unrolled threads
    // Post ID of an item showing its whole thread (_renderProactiveUnroll) -> the first post's node
    this.wholeThreads = new Map();
    this._completedThreads = new WeakSet(); // Threads completeAuthorThread() has dealt with
    // Feed items hidden up front as self-replies an earlier item's unrolled thread will show
    // (FeedItemHandler, selfReplyPrehide.js): post uri -> uri of the post whose item unrolls it
    this._prehiddenSelfReplies = new Map();
    this.sidecarThread = null; // Thread the sidecar is rendering
    this.sidecarDrill = null; // { mainPostId, stack: [{ node, fromIndex, fromUri }], repaintPending }; empty stack is the top level
    this.modalDrill = null; // post view's own drill state: { element, thread, stack }
    this._modalRenderSeq = 0;
    this._sidecarItem = null; // Main post element the sidecar drill state belongs to
    this._sidecarRenderSeq = 0; // Bumped per sidecar render so stale async renders are dropped
    this._fixedSidecarSeq = 0; // Bumped per fixed panel update so an older one can't paint over it
    this.handleToDidCache = new Map(); // Cache handle -> DID mappings for most-blocked list checking

    // Hover debounce for mouse focus
    this.hoverDebounceTimeout = null;
    this.hoverDebounceDelay = 100; // ms

    // Track user-initiated scrolling (mouse wheel/touchpad)
    this.userInitiatedScroll = false;

    // Initialize gesture handler and bottom sheet for mobile
    if (this.state.mobileView && this.config.get('enableSwipeGestures')) {
      this.gestureHandler = new GestureHandler(this.config, this);
      this.bottomSheet = new BottomSheet(this.config, this);
    }

    // Bind methods
    this.onPopupAdd = this.onPopupAdd.bind(this);
    this.onPopupRemove = this.onPopupRemove.bind(this);
    this.onIntersection = this.onIntersection.bind(this);
    this.onFooterIntersection = this.onFooterIntersection.bind(this);
    this.onItemAdded = this.onItemAdded.bind(this);
    this.onScroll = this.onScroll.bind(this);
    this.onScrollEnd = this.onScrollEnd.bind(this);
    // Namespaced per handler so loadItems() can rebind without stacking handlers
    this.itemMouseOverEvent = `mouseover.bskyNavItem-${name}`;
    this.handleNewThreadPage = this.handleNewThreadPage.bind(this);
    this.onItemMouseOver = this.onItemMouseOver.bind(this);
    this.onSidecarItemMouseOver = this.onSidecarItemMouseOver.bind(this);
    this.getTimestampForItem = this.getTimestampForItem.bind(this);
    this.onWheel = this.onWheel.bind(this);
    this.onTouchStart = this.onTouchStart.bind(this);
    this.onTouchEnd = this.onTouchEnd.bind(this);
    this.onTouchScroll = this.onTouchScroll.bind(this);
    this.onProfileHoverCardAdd = this.onProfileHoverCardAdd.bind(this);
    this.onProfileHoverCardRemove = this.onProfileHoverCardRemove.bind(this);

    // Performance logging state
    this._perfLog = [];
    this._perfCallCounts = {};
    this._perfLastReport = Date.now();
  }

  /**
   * Log performance metrics when performanceLogging is enabled.
   * Tracks call counts, timing, and can detect runaway loops.
   */
  perfLog(label, durationMs = null) {
    if (!this.config.get('performanceLogging')) return;

    const now = Date.now();
    const entry = {
      time: now,
      label,
      duration: durationMs,
    };

    // Track call counts per label
    this._perfCallCounts[label] = (this._perfCallCounts[label] || 0) + 1;

    // Keep last 500 entries
    this._perfLog.push(entry);
    if (this._perfLog.length > 500) this._perfLog.shift();

    // Periodic summary every 10 seconds
    if (now - this._perfLastReport > 10000) {
      this._perfLastReport = now;

      // Warn if any function called excessively (>100 times in 10s)
      Object.entries(this._perfCallCounts).forEach(([k, v]) => {
        if (v > 100) {
          console.warn(`[perf] WARNING: ${k} called ${v} times in 10s - possible runaway loop!`);
        }
      });

      // Reset counts
      this._perfCallCounts = {};
    }
  }

  /**
   * Start a performance timer. Returns a function to call when done.
   */
  perfStart(label) {
    if (!this.config.get('performanceLogging')) return () => {};
    const start = performance.now();
    return () => {
      const duration = performance.now() - start;
      this.perfLog(label, duration);
    };
  }

  isActive() {
    return false;
  }

  /**
   * Whether this is the item handler main.js most recently activated. All handler
   * instances exist at once, so shared listeners (sidecar toggle, feed tabs) use
   * this to make sure only one instance acts. Unlike isActive(), it isn't fooled by
   * overlapping URLs (/profile/x/post/y) and survives the transient 'input' context.
   */
  isCurrentHandler() {
    return ItemHandler.currentHandler === this;
  }

  activate() {
    ItemHandler.currentHandler = this;
    setSidecarActionsHost(this.sidecarActionsHost());
    this.keyState = [];
    this.watchUnprocessedItems();
    this.popupObserver = waitForElement(
      this.POPUP_MENU_SELECTOR,
      this.onPopupAdd,
      this.onPopupRemove
    );

    // Watch for hover card portals (added as direct children of body)
    // Using custom observer instead of waitForElement to avoid interfering with Bluesky's render
    this.hoverCardObserver = new MutationObserver(() => {
      // Skip processing when user is typing to prevent freezing during compose
      if (utils.isUserTyping()) return;

      this.perfLog('hoverCardObserver mutation');
      // Debounce and defer processing to avoid interfering with Bluesky's render cycle
      if (this.hoverCardDebounce) return;
      this.hoverCardDebounce = requestAnimationFrame(() => {
        this.hoverCardDebounce = null;
        const hoverCardAvatar = document.querySelector(
          'div[data-testid="userAvatarImage"][style*="width: 64px"]'
        );
        if (hoverCardAvatar && !this.currentHoverCard) {
          this.onProfileHoverCardAdd(hoverCardAvatar);
        } else if (!hoverCardAvatar && this.currentHoverCard) {
          this.currentHoverCard = null;
        }
      });
    });

    // Watch body and subtree, but defer processing with requestAnimationFrame
    this.hoverCardObserver.observe(document.body, {
      childList: true,
      subtree: true
    });

    this.setupIntersectionObservers();
    this.setupItemObserver();
    this.setupLoadNewerObserver();
    this.watchMediaLightbox();

    this.enableScrollMonitor = true;
    this.enableIntersectionObserver = true;
    $(document).on('scroll', this.onScroll);
    $(document).on('wheel', this.onWheel);
    $(document).on('scrollend', this.onScrollEnd);
    // Touch scrolling (mobile view): select the post at the focus line once the scroll settles.
    // Native passive listeners, so they never delay the browser's own scrolling.
    this.touchActive = false;
    document.addEventListener('touchstart', this.onTouchStart, { passive: true });
    document.addEventListener('touchend', this.onTouchEnd, { passive: true });
    document.addEventListener('touchcancel', this.onTouchEnd, { passive: true });
    document.addEventListener('scroll', this.onTouchScroll, { passive: true });

    installWatchButtonClicks();
    this.onWatchChanged = () => {
      // The "Watch threads" setting may have just changed: drop every bell, or give the
      // loaded items theirs now instead of one by one as they are restyled. Hidden (read)
      // items count too, since a refilter can show them without restyling them.
      if (!this.config.get('watchThreads')) {
        removeWatchButtons();
        return;
      }
      $('.item')
        .filter((_, el) => !$(el).parents('.item').length)
        .each((_, el) => this.applyWatchButton(el));
    };
    document.addEventListener(WATCH_CHANGED_EVENT, this.onWatchChanged);
    this.onPostsRead = (event) => this.restyleRead(event.detail.postIds);
    document.addEventListener(POSTS_READ_EVENT, this.onPostsRead);

    installTopicBadgeClicks((tags, badge) => {
      if (topicMenuAnchor() === badge) closeTopicMenu();
      else openTopicMenu({ topicId: tags[0].topicId, tags, anchor: badge });
    });
    this.onTagsChanged = () => this.refreshTopicPosts();
    document.addEventListener(TAGS_CHANGED_EVENT, this.onTagsChanged);
    this.refreshTopicBadges();

    // The mobile jump button, for handlers that provide jump targets: mounted only while in
    // mobile view (main.js sends MOBILE_VIEW_EVENT when that changes)
    this.syncJumpButton = this.syncJumpButton.bind(this);
    window.addEventListener('resize', this.syncJumpButton);
    window.addEventListener(constants.MOBILE_VIEW_EVENT, this.syncJumpButton);
    this.syncJumpButton();

    super.activate();
  }

  /**
   * Restart the timer for a scroll that has settled. Every `scroll` event restarts it too: some
   * browsers send no `scrollend` (Firefox for some wheel scrolls, older Safari).
   */
  onScrollEnd() {
    clearTimeout(this._scrollEndTimeout);
    this._scrollEndTimeout = setTimeout(() => {
      this.ignoreMouseMovement = false;
      this.userInitiatedScroll = false;
      // Show sidecar toggle after scrolling stops (if sidecar is hidden and post is selected)
      if (this.isFixedSidecar() &&
          this.config.get('fixedSidecarVisible') === false &&
          this.selectedItem && this.selectedItem.length) {
        this.positionFixedSidecarToggle();
        $('#fixed-sidecar-toggle').addClass('visible');
      }
      // Scroll-to-focus skips the sidecar per post passed; catch up once it settles
      this.refreshSidecarForSelection();
    }, 500);
  }

  /**
   * The loading CSS hides posts no load has processed yet. onItemAdded() schedules that load,
   * but its observer misses some posts (those added inside a .thread, any added while the user
   * types), so this watcher makes sure a load follows any unprocessed post: none stays hidden.
   */
  watchUnprocessedItems() {
    if (this.unprocessedObserver) this.unprocessedObserver.disconnect();
    this.unprocessedObserver = new MutationObserver(() => {
      if (this._unprocessedCheckTimeout) return;
      this._unprocessedCheckTimeout = setTimeout(() => {
        this._unprocessedCheckTimeout = null;
        // A scheduled load processes them anyway
        if (this.loadItemsDebounceTimeout || this._loadItemsTimeout) return;
        if (document.querySelector(constants.UNPROCESSED_ITEM_SELECTOR)) {
          this.loadItems({ preserveSelection: true });
        }
      }, constants.UNPROCESSED_CHECK_MS);
    });
    this.unprocessedObserver.observe(document.body, { childList: true, subtree: true });
  }

  deactivate() {
    clearSidecarActionsHost(this._sidecarActionsHost);
    closeSidecarRepostMenu();
    if (this.unprocessedObserver) {
      this.unprocessedObserver.disconnect();
      this.unprocessedObserver = null;
    }
    clearTimeout(this._unprocessedCheckTimeout);
    this._unprocessedCheckTimeout = null;
    if (this.loadNewerObserver) {
      this.loadNewerObserver.disconnect();
      this.loadNewerObserver = null;
    }
    if (this.observer) this.observer.disconnect();
    if (this.popupObserver) this.popupObserver.disconnect();
    if (this.hoverCardObserver) this.hoverCardObserver.disconnect();
    this.mediaViewer?.hide();
    this.stopWatchingMediaLightbox();
    if (this.intersectionObserver) this.intersectionObserver.disconnect();
    this.disableFooterObserver();

    if (this.hoverDebounceTimeout) clearTimeout(this.hoverDebounceTimeout);
    if (this.intersectionDebounceTimeout) clearTimeout(this.intersectionDebounceTimeout);
    clearTimeout(this._scrollEndTimeout);
    this._scrollEndTimeout = null;
    document.removeEventListener('touchstart', this.onTouchStart);
    document.removeEventListener('touchend', this.onTouchEnd);
    document.removeEventListener('touchcancel', this.onTouchEnd);
    document.removeEventListener('scroll', this.onTouchScroll);
    clearTimeout(this._touchSettleTimeout);
    this._touchSettleTimeout = null;
    this.touchActive = false;
    this._touchScrolled = false;
    // The scroll-settled timer normally resets these; don't carry them into the next
    // activation (selectBestVisibleItem would move selection off a restored post)
    this.userInitiatedScroll = false;
    this.ignoreMouseMovement = false;

    // Cancel pending item loads so this handler can't run loadItems() against another
    // page's DOM after deactivation. Reset the flags/indicator those loads would have.
    clearTimeout(this.loadItemsDebounceTimeout);
    this.loadItemsDebounceTimeout = null;
    clearTimeout(this._loadRetryTimeout);
    this._loadRetryTimeout = null;
    clearTimeout(this._revealFallbackTimeout);
    this._revealFallbackTimeout = null;
    let cancelledLoad = false;
    if (this._loadItemsTimeout) {
      clearTimeout(this._loadItemsTimeout);
      this._loadItemsTimeout = null;
      cancelledLoad = true;
    }
    if (this._loadNewerTimeout) {
      clearTimeout(this._loadNewerTimeout);
      this._loadNewerTimeout = null;
      this.loadingNew = false;
      this.loadNewerButton = null;
      cancelledLoad = true;
    }
    if (this._loadOlderTimeout) {
      clearTimeout(this._loadOlderTimeout);
      this._loadOlderTimeout = null;
      this.loading = false;
      cancelledLoad = true;
    }
    if (cancelledLoad) {
      this.hideFeedLoading();
    }

    // Hide sidecar toggle and connector when leaving feed
    $('#fixed-sidecar-toggle').removeClass('visible');
    $('#fixed-sidecar-connector').removeClass('visible');

    $(this.selector).off(this.itemMouseOverEvent);
    $(document).off('scroll', this.onScroll);
    $(document).off('wheel', this.onWheel);
    $(document).off('scrollend', this.onScrollEnd);
    if (this.onWatchChanged) {
      document.removeEventListener(WATCH_CHANGED_EVENT, this.onWatchChanged);
      closeWatchMenu();
      this.onWatchChanged = null;
    }
    document.removeEventListener(POSTS_READ_EVENT, this.onPostsRead);
    if (this.onTagsChanged) {
      document.removeEventListener(TAGS_CHANGED_EVENT, this.onTagsChanged);
      this.onTagsChanged = null;
      closeTopicMenu();
      this.stopWatchingTopicBadges();
    }
    window.removeEventListener('resize', this.syncJumpButton);
    window.removeEventListener(constants.MOBILE_VIEW_EVENT, this.syncJumpButton);
    if (this.jumpButton) {
      this.jumpButton.destroy();
      this.jumpButton = null;
    }
    super.deactivate();
  }

  /** Mount the jump button in mobile view, remove it otherwise. */
  syncJumpButton() {
    const wanted = typeof this.jumpTargets === 'function' && !!this.state.mobileView;
    if (wanted && !this.jumpButton) {
      this.jumpButton = new JumpButton(this.config, this.state, this);
      this.jumpButton.mount();
    } else if (!wanted && this.jumpButton) {
      this.jumpButton.destroy();
      this.jumpButton = null;
    }
  }

  // ===========================================================================
  // Selection State Management
  // ===========================================================================

  initSelection() {
    this._index = null;
    this._replyIndex = null;
    this._threadIndex = null;
    this.postId = null;
    this.sidecarNavList = null;
    this.threadNavList = null;
    // Hide the sidecar toggle and connector when selection is cleared
    $('#fixed-sidecar-toggle').removeClass('visible');
    $('#fixed-sidecar-connector').removeClass('visible');
    this._currentSidecarPostId = null;
  }

  /**
   * Create or get the sidecar NavigableList for reply navigation
   */
  getSidecarNavList() {
    if (!this.sidecarNavList) {
      this.sidecarNavList = new NavigableList({
        getItems: () => this.getSidecarReplies(),
        selectedClass: 'reply-selection-active',
        autoScroll: false, // We handle scrolling ourselves
        onSelect: (item, index) => {
          this.giveRingToSidecar();
          // Custom scroll handling
          this.scrollSidecarToReply(item);
        },
      });
    }
    return this.sidecarNavList;
  }

  /**
   * Create or get the thread NavigableList for unrolled thread navigation
   */
  getThreadNavList() {
    if (!this.threadNavList) {
      this.threadNavList = new NavigableList({
        getItems: () => this.getUnrolledThreadPosts(),
        selectedClass: 'reply-selection-active',
        autoScroll: false, // We handle scrolling ourselves
        onSelect: (item, index) => {
          // Update parent item styling to show child is focused
          $(this.selectedItem).addClass('item-selection-child-focused');
          $(this.selectedItem).removeClass('item-selection-active');
          // Custom scroll handling for thread posts
          this.scrollThreadPostIntoView(item);
        },
      });
    }
    return this.threadNavList;
  }

  /**
   * Create or get the main NavigableList for feed item navigation
   */
  getMainNavList() {
    if (!this.mainNavList) {
      this.mainNavList = new NavigableList({
        getItems: () => (this.items ? this.items.toArray() : []),
        selectedClass: 'item-selection-active',
        autoScroll: false, // We handle scrolling ourselves
        onSelect: (item, newIndex, oldIndex) => {
          this._onMainItemSelected(item, newIndex, oldIndex);
        },
        onDeselect: (item, index) => {
          this._onMainItemDeselected(item, index);
        },
      });
    }
    return this.mainNavList;
  }

  /**
   * Called when a main feed item is selected via NavigableList
   * @private
   */
  _onMainItemSelected(item, newIndex, oldIndex) {
    // Update internal index state (without triggering setter's side effects twice)
    this._index = newIndex;
    this._threadIndex = null;
    this._replyIndex = null;
    this._threadEntry = null;
    this.sidecarNavList = null;
    this.threadNavList = null;
    this.postId = this.postIdForItem($(item));
    this.updateInfoIndicator();
    if (this.jumpButton) this.jumpButton.scheduleUpdate();

    // Save focus position to persistent state for restore on page reload
    // StateManager debounces these updates automatically
    if (this.state?.stateManager && this.postId) {
      this.state.stateManager.updateState({
        focusedPostId: this.postId,
        focusedIndex: newIndex,
      });
    }

    // Apply visual styling
    if (item && document.contains(item)) {
      this.applyItemStyle(item, true);
    }
    // Selected again before it left the screen: keep the reader's place
    item?.classList.remove(FIT_RESET_PENDING_CLASS);

    // Expand sidecar for new item (unless skipSidecar was set)
    // Store promise so updateItems can wait for it before scrolling
    if (!this._skipSidecar) {
      this._expandPromise = this.expandItem($(item));
    } else {
      this._expandPromise = null;
      // A drill fetch finished while this post was scrolled away from: show its result
      if (this.sidecarDrill?.repaintPending && this.isSidecarDrillCurrent(this.sidecarDrill)) {
        this.renderSidecarLevel();
      }
    }

    // Handle video playback
    $(item)
      .find('video')
      .each((_i, video) => {
        const playbackMode = this.config.get('videoPreviewPlayback');
        if (playbackMode === 'Pause all') {
          this.pauseVideo(video);
        } else if (playbackMode === 'Play selected') {
          this.playVideo(video);
        }

        if (this.config.get('videoDisableLoop')) {
          video.removeAttribute('autoplay');
          video.addEventListener('ended', reloadVideoOnEnded);
        }
      });
  }

  /**
   * Called when a main feed item is deselected via NavigableList
   * @private
   */
  _onMainItemDeselected(item, index) {
    // Mark as read if requested
    if (this._markOnDeselect && index != null) {
      this.markItemRead(index, true);
    }

    // Remove visual styling
    if (item && document.contains(item)) {
      this.applyItemStyle(item, false);
    }

    // "Fit posts to screen": a capped post that loses the selection goes back to its top,
    // so it starts there however it is selected again (jumpToPrev() then moves it to its
    // bottom so k enters from below). Resetting on deselect, not on select, leaves alone
    // a post the reader is scrolling while scroll-to-focus or hover selects it. A post
    // still on screen is reset once it has scrolled out of view (fitPosts.js), so its
    // visible content never jumps.
    if (item && document.body.classList.contains(FIT_BODY_CLASS)) {
      if (!isInVisibleArea(item)) {
        this.resetItemInnerScroll(item, 1);
      } else {
        item.classList.add(FIT_RESET_PENDING_CLASS);
      }
    }
  }

  /**
   * Get unrolled thread posts (main post + unrolled replies) for navigation
   */
  getUnrolledThreadPosts() {
    if (!this.selectedItem || !this.unrolledReplies.length) return [];
    // Return array: [main post, ...unrolled replies]. An item unrolled from a later post of
    // the thread (root missing from the feed) starts with the rendered root instead; its own
    // post is hidden there, since the replies include it.
    const proactiveRoot = $(this.selectedItem).find('.proactive-unroll-root').first();
    const mainPost = proactiveRoot.length
      ? proactiveRoot
      : $(this.selectedItem).find('div[data-testid="contentHider-post"]').first();
    return [mainPost[0], ...this.unrolledReplies.toArray()];
  }

  /**
   * Whether the focused unrolled post is one the script rendered, so actions go through the
   * API rather than the item's own (bsky.app) buttons, which belong to the item's post.
   */
  isRenderedThreadPostSelected() {
    if (this._threadIndex == null) return false;
    return this._threadIndex > 0 || this.selectedPost.hasClass('proactive-unroll-root');
  }

  /**
   * Scroll a thread post into view, same as top-level posts.
   */
  scrollThreadPostIntoView(post) {
    if (!post) return;

    const toolbarHeight = this.getToolbarHeight();
    const posts = this.getUnrolledThreadPosts();

    // For the first post (index 0), scroll to show the thread header
    // This requires scrolling both the internal container and the page
    if (posts.length > 0 && post === posts[0]) {
      // Get the internal scroll container (parent of contentHider-post)
      const scrollContainer = $(this.selectedItem).find('div[data-testid="contentHider-post"]').first().parent()[0];
      if (scrollContainer) {
        // Scroll internal container to top to show first post
        scrollContainer.scrollTop = 0;
      }

      // Scroll the page to show the thread header (selectedItem includes the header)
      const container = this.selectedItem?.[0];
      if (container) {
        container.style.scrollMarginTop = `${toolbarHeight}px`;
        container.scrollIntoView({
          behavior: this.config.get('enableSmoothScrolling') ? 'smooth' : 'instant',
          block: 'start',
        });
      }
      return;
    }

    // For other posts, scroll the unroll container to the post. Not post.scrollIntoView():
    // that also scrolls the page so the post lands at the toolbar line, which slides the
    // item's header under the toolbar and, with "Fit posts to screen", lifts the box's
    // bottom off the status bar. The page only scrolls when the item isn't fully in view.
    const behavior = this.config.get('enableSmoothScrolling') ? 'smooth' : 'instant';
    const scrollContainer = posts.length > 0 ? posts[0].parentElement : null;
    const item = this.selectedItem?.[0];
    if (!scrollContainer || !item || !scrollContainer.contains(post)) {
      post.style.scrollMarginTop = `${toolbarHeight}px`;
      post.scrollIntoView({ behavior, block: 'start' });
      return;
    }
    const containerRect = scrollContainer.getBoundingClientRect();
    const postRect = post.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();
    const { containerScrollTop, pageDelta } = planUnrolledPostScroll({
      scrollTop: scrollContainer.scrollTop,
      scrollHeight: scrollContainer.scrollHeight,
      clientHeight: scrollContainer.clientHeight,
      containerTop: containerRect.top,
      postTop: postRect.top,
      postHeight: postRect.height,
      itemTop: itemRect.top,
      itemBottom: itemRect.bottom,
      viewTop: toolbarHeight,
      viewBottom: window.innerHeight - this.getStatusBarHeight(),
      // Leave the container's top padding above the post, where post 1 sits
      padding: parseFloat(window.getComputedStyle(scrollContainer).paddingTop) || 0,
    });
    if (containerScrollTop !== Math.round(scrollContainer.scrollTop)) {
      scrollContainer.scrollTo({ top: containerScrollTop, behavior });
    }
    if (pageDelta) {
      this.ignoreMouseMovement = true;
      window.scrollBy({ top: pageDelta, behavior });
      setTimeout(() => {
        this.ignoreMouseMovement = false;
      }, 500);
    }
  }

  /**
   * Scroll a thread element into view within its container.
   * Handles tall posts by scrolling incrementally (half container height at a time).
   * Returns true if scrolled, false if fully visible (can advance to next/prev).
   * @param {Element} element - The element to scroll into view
   * @param {number} direction - 1 for down, -1 for up
   */
  scrollThreadElementIntoView(element, direction = 1) {
    if (!element) return false;

    const el = element[0] || element;
    const scrollContainer = $(this.selectedItem).find('div[data-testid="contentHider-post"]').first().parent()[0];

    if (!scrollContainer) {
      // No container - fall back to page scrolling
      return this.scrollElementIntoView(el, direction);
    }

    const containerRect = scrollContainer.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const toolbarHeight = this.getToolbarHeight();

    // Calculate the visible area of the container (accounting for toolbar if container extends behind it)
    const visibleTop = Math.max(containerRect.top, toolbarHeight);
    const visibleBottom = containerRect.bottom;
    const visibleHeight = visibleBottom - visibleTop;

    // Check if element needs scrolling within container
    const elHeight = elRect.bottom - elRect.top;

    if (elHeight > visibleHeight) {
      // Tall element - scroll incrementally
      if (direction > 0) {
        // Going down: check if bottom is visible
        if (elRect.bottom <= visibleBottom) {
          return false; // Bottom visible, can advance
        }
        // Scroll down by half visible height or remaining distance
        const remaining = elRect.bottom - visibleBottom;
        const scrollAmount = Math.min(visibleHeight * 0.5, remaining + 10);
        scrollContainer.scrollTop += scrollAmount;
        return true;
      } else {
        // Going up: check if top is visible
        if (elRect.top >= visibleTop) {
          return false; // Top visible, can advance
        }
        // Scroll up by half visible height or remaining distance
        const remaining = visibleTop - elRect.top;
        const scrollAmount = Math.min(visibleHeight * 0.5, remaining + 10);
        scrollContainer.scrollTop -= scrollAmount;
        return true;
      }
    } else {
      // Normal element - check visibility based on direction
      const topOverlap = visibleTop - elRect.top;
      const bottomOverlap = elRect.bottom - visibleBottom;

      // When going DOWN, only care if bottom is visible (top can be above)
      // When going UP, only care if top is visible (bottom can be below)
      if (direction > 0) {
        // Going down - bottom must be visible
        if (elRect.bottom <= visibleBottom || bottomOverlap < 20) {
          return false;
        }
        // Bottom below visible area - scroll down
        const scrollAmount = bottomOverlap + 10;
        scrollContainer.scrollTop += scrollAmount;
        return true;
      } else {
        // Going up - top must be visible
        if (elRect.top >= visibleTop || topOverlap < 20) {
          return false;
        }
        // Top above visible area - scroll up
        const scrollAmount = topOverlap + 10;
        scrollContainer.scrollTop -= scrollAmount;
        return true;
      }
    }
  }

  set index(value) {
    this._index = value;
    this._threadIndex = null;
    this._replyIndex = null;
    // Reset navLists for new item (they'll be recreated on demand)
    this.sidecarNavList = null;
    this.threadNavList = null;
    this.postId = this.postIdForItem(this.selectedItem);
    this.updateInfoIndicator();

    // Save focus position to persistent state for restore on page reload
    // StateManager debounces these updates automatically
    if (this.state?.stateManager && this.postId) {
      this.state.stateManager.updateState({
        focusedPostId: this.postId,
        focusedIndex: value,
      });
    }
  }

  get index() {
    return this._index;
  }

  /**
   * Replace this.items while keeping the selection on the same element. _index is a
   * position in this.items, so when the list is rebuilt (read items hidden above the
   * selection, threads unrolled, filters changed) it's re-resolved to the selected
   * element's new position, or the nearest surviving neighbor if it's gone. Silent:
   * no scrolling, sidecar or persisted-state changes.
   * @param {jQuery|Array} newItems
   */
  setItems(newItems) {
    const oldItems = this.items || [];
    const oldIndex = this._index;
    this.items = newItems;

    // Non-preserving loads pick the selection themselves (jumpToPost / setIndex(0))
    if (this._suspendSelectionTracking || oldIndex == null) return;

    // Match by element first, then by post ID (React may re-create the node for the
    // same post), then fall back to the nearest surviving neighbor
    const newIndex = utils.resolveIndexAfterRebuild(oldItems, oldIndex, newItems, (el) =>
      this.postIdForItem(el)
    );
    if (newIndex == null) return;
    const oldItem = oldItems[oldIndex];
    const newItem = newItems[newIndex];
    const oldPostId = oldItem ? this.postIdForItem(oldItem) : null;
    const samePost =
      newItem === oldItem || (oldPostId != null && this.postIdForItem(newItem) === oldPostId);
    // The same post in another element (re-created, or another tab's copy of it) still needs
    // the highlight moved to it: a hidden tab stays mounted and would keep its own
    if (newIndex === oldIndex && newItem === oldItem) return;

    this._index = newIndex;
    if (this.mainNavList) {
      this.mainNavList.setIndexSilent(newIndex);
    }
    if (newItem !== oldItem) {
      // Move the selection highlight to the (re-created or neighbor) element
      this.applySelectionStyling(oldItem, false);
      this.applySelectionStyling(newItem, true);
    }
    if (!samePost) {
      this._onSelectionMovedToNeighbor(newItem, newIndex);
    }
  }

  /**
   * The selected post dropped out of this.items and setItems() moved the selection to
   * a neighbor. Keep the state setIndex() would normally keep consistent (thread/reply
   * state, postId, info indicator, persisted focus, fixed sidecar), without scrolling.
   * @private
   */
  _onSelectionMovedToNeighbor(item, index) {
    this._threadIndex = null;
    this._replyIndex = null;
    this.sidecarNavList = null;
    this.threadNavList = null;
    this.postId = this.postIdForItem(item);
    this.updateInfoIndicator();

    // Same persistence as the index setter / _onMainItemSelected
    if (this.state?.stateManager && this.postId) {
      this.state.stateManager.updateState({
        focusedPostId: this.postId,
        focusedIndex: index,
      });
    }

    if (this.api && this.isFixedSidecar() && $('#fixed-sidecar-panel').hasClass('visible')) {
      this.getThreadForItem(item)
        .then((thread) => {
          // Skip if the selection changed again while fetching
          if (thread && this.items[this._index] === item) {
            this.updateFixedSidecarPanel(item, thread);
          }
        })
        .catch(() => {});
    }
  }

  get selectedItem() {
    return $(this.items[this.index]);
  }

  getReplyForIndex(index) {
    return this.getSidecarReplies().eq(index);
  }

  get selectedReply() {
    if (this.replyIndex == null) return $();
    return $(this.getSidecarNavList().getSelectedItem());
  }

  /**
   * The reply focused in the sidecar, or null, also while there is no room for the sidecar: the
   * keys then act on the post. `_replyIndex` keeps the reply for when it is back.
   */
  get replyIndex() {
    return this.isSidecarWithoutRoom() ? null : this._replyIndex;
  }

  /** Whether the fixed sidecar is on, but hidden as it doesn't fit above the status bar's list. */
  isSidecarWithoutRoom() {
    return this.isFixedSidecar() && $('#fixed-sidecar-panel').is('.visible.no-room');
  }

  /** The selection ring goes from the post, and the post of its thread, to a sidecar reply. */
  giveRingToSidecar() {
    if (this.isSidecarWithoutRoom()) return;
    $(this.selectedItem).addClass('item-selection-child-focused');
    $(this.selectedItem).removeClass('item-selection-active');
    if (this._threadIndex == null) return;
    const threadPost = this.getThreadNavList().getSelectedItem();
    $(threadPost).addClass('reply-selection-child-focused').removeClass('reply-selection-active');
  }

  /** The selection ring goes back to the post, or on a post of its thread to that one. */
  takeRingFromSidecar() {
    if (this._threadIndex == null) {
      $(this.selectedItem).addClass('item-selection-active');
      $(this.selectedItem).removeClass('item-selection-child-focused');
      return;
    }
    const threadPost = this.getThreadNavList().getSelectedItem();
    $(threadPost).addClass('reply-selection-active').removeClass('reply-selection-child-focused');
  }

  set replyIndex(value) {
    const replies = this.getSidecarReplies();

    // Handle null - deactivate sidecar focus
    if (value == null) {
      if (this._replyIndex != null) {
        this.getSidecarNavList().clearSelection();
        this.takeRingFromSidecar();
      }
      this._replyIndex = null;
      return;
    }

    // Bounds check
    if (value < 0 || value >= replies.length || this.isSidecarWithoutRoom()) {
      return;
    }

    // Activate or navigate sidecar
    const navList = this.getSidecarNavList();
    const wasNull = this._replyIndex == null;

    if (wasNull) {
      // First activation - reset and jump to requested index
      navList.reset();
      // Apply parent styling immediately (onSelect may not fire for index 0)
      this.giveRingToSidecar();
      if (value > 0) {
        navList.jumpTo(value);
      } else {
        navList.updateSelection();
      }
    } else {
      // Already active - navigate to new index
      navList.jumpTo(value);
    }

    this._replyIndex = navList.getSelectedIndex();
  }

  get threadIndex() {
    return this._threadIndex;
  }

  set threadIndex(value) {
    const posts = this.getUnrolledThreadPosts();

    // Handle null first - deactivate thread focus (null >= 0 is true, so this
    // must run before the bounds checks below)
    if (value == null) {
      if (this._threadIndex != null) {
        this.getThreadNavList().clearSelection();
        $(this.selectedItem).addClass('item-selection-active');
        $(this.selectedItem).removeClass('item-selection-child-focused');
      }
      this._threadIndex = null;
      this.updateInfoIndicator();
      // Update sidecar connector to point back at main post
      if (this.isFixedSidecar() && $('#fixed-sidecar-panel').hasClass('visible')) {
        this.updateSidecarConnector();
      }
      return;
    }

    // Handle exiting thread at the start - go to previous main post
    if (value < 0) {
      if (this._threadIndex != null) {
        this.getThreadNavList().clearSelection();
        $(this.selectedItem).addClass('item-selection-active');
        $(this.selectedItem).removeClass('item-selection-child-focused');
      }
      this._threadIndex = null;
      // Navigate to previous main post
      this.setIndex(this.indexOnPageFrom(this.index, -1), false, false);
      this.markThreadEntry(-1);
      if (!this.isElementFullyVisible(this.selectedItem)) {
        this.scrollElementIntoView(this.selectedItem[0], -1);
      }
      return;
    }

    // Handle exiting thread at the end - go to next main post
    if (value >= posts.length) {
      if (this._threadIndex != null) {
        this.getThreadNavList().clearSelection();
        $(this.selectedItem).addClass('item-selection-active');
        $(this.selectedItem).removeClass('item-selection-child-focused');
      }
      this._threadIndex = null;
      // Navigate to next main post
      this.setIndex(this.indexOnPageFrom(this.index, 1), false, false);
      this.markThreadEntry(1);
      if (!this.isElementFullyVisible(this.selectedItem)) {
        this.scrollElementIntoView(this.selectedItem[0], 1);
      }
      return;
    }

    // Activate or navigate thread
    const navList = this.getThreadNavList();
    const wasNull = this._threadIndex == null;

    if (wasNull) {
      // First activation - reset and jump to requested index
      navList.reset();
      // Apply parent styling immediately (onSelect may not fire for index 0)
      $(this.selectedItem).addClass('item-selection-child-focused');
      $(this.selectedItem).removeClass('item-selection-active');
      if (value > 0) {
        navList.jumpTo(value);
      } else {
        navList.updateSelection();
      }
    } else {
      // Already active - navigate to new index
      navList.jumpTo(value);
    }

    this._threadIndex = navList.getSelectedIndex();
    this.updateInfoIndicator();

    // Update sidecar connector to point at the new thread post
    if (this.isFixedSidecar() && $('#fixed-sidecar-panel').hasClass('visible')) {
      this.updateSidecarConnector();
    }
  }

  get unrolledReplies() {
    return $(this.selectedItem).find('.unrolled-reply');
  }

  /**
   * Check if fixed sidecar mode is enabled (vs inline)
   * Handles both new string values ('Fixed'/'Inline') and legacy boolean (true/false)
   */
  isFixedSidecar() {
    const value = this.config.get('fixedSidecar');
    // Handle legacy boolean true or new 'Fixed' string
    return value === true || value === 'Fixed';
  }

  getPostForThreadIndex(index) {
    const posts = this.getUnrolledThreadPosts();
    return $(posts[index]);
  }

  get selectedPost() {
    if (this._threadIndex == null) return $();
    return $(this.getThreadNavList().getSelectedItem());
  }

  setIndex(index, mark, update, skipSidecar = false) {
    // Validate index before navigating
    if (index < 0 || !this.items || index >= this.items.length) {
      return;
    }

    // Skip if already at this index
    if (index === this.index) {
      return;
    }

    // Set flags for NavigableList callbacks
    this._markOnDeselect = mark;
    this._skipSidecar = skipSidecar;

    // Use NavigableList for navigation (handles deselect + select callbacks)
    // Force selection on first call (when _index is undefined) to ensure initial styling is applied
    const navList = this.getMainNavList();
    const isFirstSelection = this._index == null;
    const moved = navList.jumpTo(index, isFirstSelection);

    // Clear flags
    this._markOnDeselect = false;
    this._skipSidecar = false;

    // Update items if requested
    if (update) {
      this.updateItems();
    }

    return moved;
  }

  getIndexFromItem(item) {
    return $(this.items).index(item);
  }

  getSidecarIndexFromItem(item) {
    const replies = this.getSidecarReplies();
    return replies.filter(':visible').index(item);
  }

  /**
   * Get the jQuery collection of sidecar replies, handling both inline and fixed sidecar modes
   */
  getSidecarReplies() {
    if (this.isFixedSidecar() && $('#fixed-sidecar-panel').hasClass('visible')) {
      return $('#fixed-sidecar-panel .fixed-sidecar-panel-content').find('div.sidecar-post');
    }
    return $(this.selectedItem).parent().find('div.sidecar-post');
  }

  /**
   * Get the sidecar container element for scrolling purposes
   */
  getSidecarContainer() {
    if (this.isFixedSidecar() && $('#fixed-sidecar-panel').hasClass('visible')) {
      return $('#fixed-sidecar-panel .fixed-sidecar-panel-content');
    }
    return $(this.selectedItem).parent().find('.sidecar-replies');
  }

  /**
   * Check if sidecar navigation is available (either inline or fixed sidecar with content)
   */
  isSidecarNavigationAvailable() {
    if (!this.config.get('showReplySidecar')) return false;

    // For fixed sidecar, check if panel is visible and has replies
    if (this.isFixedSidecar()) {
      const panel = $('#fixed-sidecar-panel');
      if (!panel.is('.visible:not(.no-room)')) return false;
    }

    // Check if there are any replies to navigate
    const replies = this.getSidecarReplies();
    return replies.length > 0;
  }

  /**
   * Scroll to a reply within the sidecar, handling both inline and fixed sidecar modes
   * @param {HTMLElement} replyElement
   * @param {object} [options]
   * @param {boolean} [options.isInstant] whatever the smooth scrolling setting, in the fixed sidecar
   */
  scrollSidecarToReply(replyElement, { isInstant = false } = {}) {
    if (this.isFixedSidecar() && $('#fixed-sidecar-panel').hasClass('visible')) {
      // For fixed sidecar, scroll within the panel container (not scrollIntoView, which
      // also scrolls the page and, for a reply taller than the panel, may show its bottom)
      const container = $('#fixed-sidecar-panel .fixed-sidecar-panel-content')[0];
      if (container && replyElement) {
        const containerRect = container.getBoundingClientRect();
        const replyRect = replyElement.getBoundingClientRect();
        // The part of the container on screen
        const visibleTop = Math.max(containerRect.top, 0);
        const visibleBottom = Math.min(containerRect.bottom, window.innerHeight);

        let delta = 0;
        if (replyRect.top < visibleTop || replyRect.height > visibleBottom - visibleTop) {
          // Above, or too tall to fit: show its top
          delta = replyRect.top - visibleTop;
        } else if (replyRect.bottom > visibleBottom) {
          delta = replyRect.bottom - visibleBottom;
        }
        if (Math.abs(delta) >= 1) {
          container.scrollBy({
            top: delta,
            behavior:
              !isInstant && this.config.get('enableSmoothScrolling') ? 'smooth' : 'instant',
          });
        }
      }
    } else {
      // For inline sidecar, scroll the main window
      this.scrollToElement(replyElement, 'nearest');
    }
  }

  /**
   * Apply author rule highlighting to a sidecar post
   * @param {HTMLElement} post - The sidecar post element
   */
  applySidecarAuthorHighlight(post) {
    const $post = $(post);

    // Extract handle from the sidecar post (used for rule matching)
    const handleEl = $post.find('.sidecar-post-handle');
    if (!handleEl.length) return;

    const handleText = handleEl.text().replace(/^@/, '');
    if (!handleText) return;

    // Get the display name element (used for visual highlighting)
    const displayNameEl = $post.find('.sidecar-post-username');

    // Check if color-coding is enabled
    if (!this.config.get('ruleColorCoding')) {
      // Clear any added styles
      if (displayNameEl.length) {
        displayNameEl.css({ 'background-color': '', 'border': '', 'border-radius': '', 'padding': '' });
      }
      $post.find('.sidecar-post-avatar').css('box-shadow', '');
      return;
    }

    // Get category index for this handle
    const categoryIndex = this.getFilterCategoryIndexForHandle(handleText);
    if (categoryIndex >= 0) {
      const color = this.getColorForCategoryIndex(categoryIndex);

      // Highlight display name
      if (displayNameEl.length) {
        displayNameEl[0].style.setProperty('background-color', `${color}80`, 'important');
        displayNameEl[0].style.setProperty('border', `1px solid ${color}88`, 'important');
        displayNameEl[0].style.setProperty('border-radius', '3px', 'important');
        displayNameEl[0].style.setProperty('padding', '0 2px', 'important');
      }

      // Highlight avatar
      const avatar = $post.find('.sidecar-post-avatar');
      if (avatar.length) {
        avatar.css({
          'box-shadow': `0 0 0 3px ${color}`,
          'border-radius': '50%'
        });
      }
    } else {
      // Clear styles if no match
      if (displayNameEl.length) {
        displayNameEl.css({ 'background-color': '', 'border': '', 'border-radius': '', 'padding': '' });
      }
      $post.find('.sidecar-post-avatar').css('box-shadow', '');
    }
  }

  // ===========================================================================
  // Sidecar & Thread Unrolling
  // ===========================================================================

  initSidecarTemplates() {
    // this.postTemplate, this.bodyTemplate and so on
    Object.assign(this, sidecarTemplates());

    // Initialize fixed sidecar panel if enabled
    if (this.isFixedSidecar() && this.config.get('showReplySidecar')) {
      this.initFixedSidecarPanel();
    }

    // Initialize inline sidecar hidden state from saved config
    if (!this.isFixedSidecar() && this.config.get('fixedSidecarVisible') === false) {
      $('body').addClass('inline-sidecar-hidden');
    }
  }

  /**
   * Initialize the fixed sidecar panel that displays thread context for the selected post
   */
  initFixedSidecarPanel() {
    // Remove any existing panel and toggle button
    $('#fixed-sidecar-panel').remove();
    $('#fixed-sidecar-toggle').remove();
    $('#fixed-sidecar-connector').remove();

    // Create the fixed panel
    this.fixedSidecarPanel = $(`
      <div id="fixed-sidecar-panel" class="fixed-sidecar-panel">
        <div class="fixed-sidecar-panel-header">
          <span class="fixed-sidecar-panel-title">Thread Context</span>
          <button class="fixed-sidecar-panel-close" aria-label="Close sidecar panel">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M18 6L6 18M6 6l12 12"/>
            </svg>
          </button>
        </div>
        <div class="fixed-sidecar-panel-content">
          <div class="fixed-sidecar-panel-empty">Select a post to see thread context</div>
        </div>
      </div>
    `);

    // Create the toggle button (will be attached to selected item)
    this.fixedSidecarToggle = $(`
      <button id="fixed-sidecar-toggle" class="fixed-sidecar-toggle" aria-label="Show thread context" title="Show thread context (t)">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
          <line x1="9" y1="10" x2="15" y2="10"/>
        </svg>
        <span class="fixed-sidecar-toggle-count"></span>
      </button>
    `);

    // Create the connector SVG that draws a line from the post to the sidecar
    this.fixedSidecarConnector = $(`
      <svg id="fixed-sidecar-connector" class="fixed-sidecar-connector">
        <defs>
          <marker id="sidecar-arrow" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto">
            <path d="M0,0 L8,4 L0,8 L2,4 Z" fill="currentColor"/>
          </marker>
        </defs>
        <path class="fixed-sidecar-connector-path" fill="none" marker-end="url(#sidecar-arrow)"/>
      </svg>
    `);

    $('body').append(this.fixedSidecarPanel);
    $('body').append(this.fixedSidecarConnector);
    // Toggle is not appended to body - it will be attached to selected item

    // Close button handler
    this.fixedSidecarPanel.find('.fixed-sidecar-panel-close').on('click', () => {
      this.config.set('fixedSidecarVisible', false);
      this.config.save();
      this.hideFixedSidecarPanel();
    });

    // Toggle button handler (use event delegation since toggle moves around).
    // Every handler instance calls this (and re-calls it when the panel is recreated),
    // so use a per-instance namespace to avoid stacking, and only act for the
    // current handler.
    const ns = `fixedSidecar-${this.name}`;
    $(document).off(`click.${ns}`);
    $(document).on(`click.${ns}`, '#fixed-sidecar-toggle', async (e) => {
      if (!this.isCurrentHandler()) return;
      e.preventDefault();
      e.stopPropagation();
      await this.openFixedSidecarPanel();
    });
  }

  /**
   * Where the status bar begins, or the list open above it, in px from the top of the window. The
   * sidecar is in the body, and so would be on top of both.
   */
  getBarTop() {
    const parts = [
      document.querySelector(constants.BAR_ROW_SELECTOR),
      document.querySelector(BOTTOM_PANEL_SELECTOR),
    ];
    const shown = parts.filter((el) => el?.getClientRects().length);
    return Math.min(window.innerHeight, ...shown.map((el) => el.getBoundingClientRect().top));
  }

  /**
   * How much of the focused reply shows in the fixed sidecar: 2 for all of it, 1 for a part of it,
   * and 0 for nothing or without one
   */
  focusedReplyInView() {
    const content = $('#fixed-sidecar-panel .fixed-sidecar-panel-content')[0];
    const reply = this.selectedReply[0];
    if (!content?.contains(reply)) return 0;
    const { top, bottom } = content.getBoundingClientRect();
    const rect = reply.getBoundingClientRect();
    if (rect.height === 0 || rect.bottom <= top || rect.top >= bottom) return 0;
    return rect.top >= top - 1 && rect.bottom <= bottom + 1 ? 2 : 1;
  }

  /**
   * Position the fixed sidecar panel next to the feed container
   */
  positionFixedSidecarPanel() {
    const panel = $('#fixed-sidecar-panel');
    if (!panel.length) return;
    const inViewBefore = this.focusedReplyInView();
    const minPanelWidth = 250;

    // Find the visible feed column to position next to. Screen-level wrappers
    // (homeScreen etc.) can span the whole window, so prefer the posts
    // themselves, then the max-width column, then the screen wrappers.
    const selectedThread = this.selectedItem?.closest?.('.thread')?.[0];
    const candidates = [
      selectedThread,
      document.querySelector('.thread'),
      document.querySelector('main[role="main"] [style*="max-width"]'),
      document.querySelector('[data-testid="postThreadScreen"]'),
      document.querySelector('[data-testid="homeScreen"]'),
    ];
    const feedContainer = candidates.find((el) => {
      if (!el || !document.contains(el)) return false;
      const r = el.getBoundingClientRect();
      // Must be laid out and leave room on its right for a panel
      return r.width >= 100 && r.right < window.innerWidth - minPanelWidth;
    });

    // Use consistent top position (below toolbar, and the post of the topics bar)
    const toolbarHeight = this.getToolbarHeight() || 60;
    const top = Math.max(toolbarHeight, topicPreviewEnd()) + 8;
    const gap = 16; // Gap between feed and sidecar
    const edgeMargin = 16; // Gap between sidecar and window edge
    // The panel fills the space to the right of the feed, capped at
    // sidecarWidthPercent of the window width (but never below minPanelWidth).
    const percent = Number(this.config.get('sidecarWidthPercent')) || 30;
    const maxPanelWidth = Math.max(minPanelWidth, Math.round((window.innerWidth * percent) / 100));
    // Width used when the panel is right-aligned (overlapping the feed if needed)
    const fallbackWidth = Math.max(
      minPanelWidth,
      Math.min(maxPanelWidth, window.innerWidth - 2 * edgeMargin)
    );
    const rightAligned = {
      left: 'auto',
      right: `${edgeMargin}px`,
      top: `${top}px`,
      width: `${fallbackWidth}px`,
    };

    this.placeFixedSidecarPanel(panel, feedContainer, rightAligned, { gap, edgeMargin, minPanelWidth, maxPanelWidth });

    // End the panel above the status bar: the stylesheet's max-height assumes a short toolbar,
    // so a taller one (e.g. the feed map in it) would push the panel's bottom, and the
    // replies scrolled to it, over the bar and below the window
    const room = this.getBarTop() - top - 8;
    const borders = panel[0].offsetHeight - panel[0].clientHeight;
    const hasRoom =
      room >= panel.find('.fixed-sidecar-panel-header').outerHeight() + borders &&
      !this.isSidecarOverTopics(panel[0], edgeMargin);
    if (panel.hasClass('no-room') === hasRoom) {
      panel.toggleClass('no-room', !hasRoom);
      if (this._replyIndex != null) {
        if (hasRoom) this.giveRingToSidecar();
        else this.takeRingFromSidecar();
      }
    }
    if (!hasRoom) return;
    panel.css('max-height', `${room}px`);

    // Less of the focused reply shows than before. One the reader has scrolled away from stays away.
    if (this.focusedReplyInView() < inViewBefore) {
      this.scrollSidecarToReply(this.selectedReply[0], { isInstant: true });
    }
  }

  /**
   * Whether the sidecar would be on top of the list of topics hanging from the toolbar: in the body, it
   * covers all of the page. That is where there is no room for it beside the feed.
   */
  isSidecarOverTopics(panel, edgeMargin) {
    const list = document.querySelector(TOP_PANEL_SELECTOR);
    if (!list) return false;
    // From its styles, as it has no place while it is hidden
    const { left, width } = panel.style;
    const start = parseFloat(left);
    const from = Number.isNaN(start) ? window.innerWidth - edgeMargin - parseFloat(width) : start;
    return from < list.getBoundingClientRect().right;
  }

  /**
   * Put the fixed sidecar panel beside the feed column, or at the window's right edge without
   * a column or enough room beside it
   */
  placeFixedSidecarPanel(panel, feedContainer, rightAligned, { gap, edgeMargin, minPanelWidth, maxPanelWidth }) {
    if (!feedContainer) {
      panel.css(rightAligned);
      return;
    }

    const rect = feedContainer.getBoundingClientRect();

    // Guard against race condition: if rect.right is too small (page not fully laid out),
    // fall back to right-aligned positioning to avoid placing panel on the left
    const minExpectedRight = window.innerWidth * 0.3; // Feed should be at least 30% into viewport
    if (rect.right < minExpectedRight || rect.width < 100) {
      panel.css(rightAligned);
      return;
    }

    // Position to the right of the feed container, filling the available space
    const left = rect.right + gap;
    const availableWidth = window.innerWidth - left - edgeMargin;
    if (availableWidth >= minPanelWidth) {
      panel.css({
        left: `${left}px`,
        right: 'auto',
        top: rightAligned.top,
        width: `${Math.min(availableWidth, maxPanelWidth)}px`,
      });
    } else {
      // Not enough space beside the feed
      panel.css(rightAligned);
    }
  }

  /**
   * Update the SVG connector line between the selected post and the sidecar panel
   */
  updateSidecarConnector() {
    const connector = $('#fixed-sidecar-connector');
    const panel = $('#fixed-sidecar-panel');
    const $item = this.selectedItem;

    if (!connector.length || !panel.length || !$item || !$item.length) {
      connector.removeClass('visible');
      return;
    }

    // On mobile the panel keeps its .visible class but CSS hides it (display: none), so also
    // check that it takes up space; otherwise the line would point at nothing.
    if (!panel.is('.visible:not(.no-room)') || panel[0].getClientRects().length === 0) {
      connector.removeClass('visible');
      return;
    }

    // Get the thread container bounds (constrains where connector can go)
    const $thread = $item.closest('.thread');
    const threadRect = $thread.length ? $thread[0].getBoundingClientRect() : null;

    // Determine target post - either the specific thread post or the main item
    let $targetPost = $item;
    if (this._threadIndex != null && this.unrolledReplies.length > 0) {
      const threadPost = this.getPostForThreadIndex(this._threadIndex);
      if (threadPost && threadPost.length) {
        $targetPost = threadPost;
      }
    }

    // Get positions
    const itemRect = $item[0].getBoundingClientRect();
    const targetRect = $targetPost[0].getBoundingClientRect();
    const panelRect = panel[0].getBoundingClientRect();

    // Hide connector if item is not visible or positions are invalid
    // (happens during feed/tab changes when old item is removed)
    if (itemRect.width === 0 || itemRect.height === 0 ||
        itemRect.right <= 0 || itemRect.left >= window.innerWidth ||
        !document.contains($item[0])) {
      connector.removeClass('visible');
      return;
    }

    // Calculate connection points
    // Start X is constrained to the thread container edge if within an unrolled thread
    let startX;
    if (threadRect && this._threadIndex != null) {
      // Use thread container's right edge so line doesn't extend past thread bounds
      startX = threadRect.right;
    } else {
      startX = itemRect.right;
    }

    // Start Y points at the top of the target post (with small offset)
    const startY = targetRect.top + 20;

    // End at the left edge of the panel, near the top
    const endX = panelRect.left;
    const endY = panelRect.top + 30; // Near the header

    // Create a curved path - use gentler curve when pointing at thread post
    const midX = (startX + endX) / 2;
    let path;
    if (this._threadIndex != null) {
      // More vertical path for thread posts - curve bends toward target
      const controlX1 = startX + (endX - startX) * 0.3;
      const controlX2 = startX + (endX - startX) * 0.7;
      path = `M ${startX} ${startY} C ${controlX1} ${startY}, ${controlX2} ${endY}, ${endX} ${endY}`;
    } else {
      // Standard curved path for main items
      path = `M ${startX} ${startY} C ${midX} ${startY}, ${midX} ${endY}, ${endX} ${endY}`;
    }

    // Update SVG size to cover the viewport down to the status bar, which the line goes behind.
    // Measured before anything is written, or the page would be laid out once more.
    const height = this.getBarTop();
    connector.attr('width', window.innerWidth);
    connector.attr('height', height);
    connector.css({
      position: 'fixed',
      top: 0,
      left: 0,
      pointerEvents: 'none'
    });

    // Update the path
    connector.find('.fixed-sidecar-connector-path').attr('d', path);
    connector.addClass('visible');
  }

  /**
   * Show the fixed sidecar panel
   */
  showFixedSidecarPanel() {
    this.positionFixedSidecarPanel();
    $('#fixed-sidecar-panel').addClass('visible');
    $('#fixed-sidecar-connector').addClass('visible');
    $('#fixed-sidecar-toggle').removeClass('visible');
    this.updateSidecarConnector();
  }

  /**
   * Hide the fixed sidecar panel
   */
  hideFixedSidecarPanel() {
    $('#fixed-sidecar-panel').removeClass('visible');
    $('#fixed-sidecar-connector').removeClass('visible');
    this._currentSidecarPostId = null; // Clear so next show will reload content
    this.positionFixedSidecarToggle();
    $('#fixed-sidecar-toggle').addClass('visible');
  }

  /**
   * Position the toggle button next to the selected item using fixed positioning.
   * The toggle is appended to body to avoid click events propagating through the post.
   */
  positionFixedSidecarToggle() {
    const toggle = this.fixedSidecarToggle;
    if (!toggle || !toggle.length) return;

    // Get the selected item
    const $item = this.selectedItem;
    if (!$item || !$item.length) {
      // No item selected - hide toggle
      toggle.removeClass('visible');
      return;
    }

    // Ensure toggle is attached to body (not inside the post)
    if (!toggle.parent().is('body')) {
      toggle.detach();
      $('body').append(toggle);
    }

    // Position the toggle next to the item using fixed positioning
    const rect = $item[0].getBoundingClientRect();
    // It stays above the status bar while its post begins there, and goes below the window with it
    const barTop = this.getBarTop();
    const isBehindBar = rect.top >= barTop;
    const height = toggle[0].offsetHeight;
    const lowest = isBehindBar ? window.innerHeight : barTop - height - 8;
    let top = isBehindBar ? lowest : Math.min(rect.top + 8, lowest);
    // A topics bar at the top of the page covers it no more than it covers that: it stays below until
    // the end of its post is there, and then goes
    const pageTop = pageTopHeight();
    if (pageTop > 0 && top < pageTop + 8) {
      top = rect.bottom < pageTop + height ? -height : pageTop + 8;
    }

    toggle.css({
      position: 'fixed',
      top: `${top}px`,
      left: `${rect.right + 8}px`,
      right: 'auto'
    });
  }

  /**
   * Open the fixed sidecar panel with current item's thread
   */
  async openFixedSidecarPanel() {
    if (!this.api) {
      console.warn('[bsky-nav] openFixedSidecarPanel: API not initialized');
      return;
    }

    // If no items loaded yet, trigger a load first
    if (!this.items?.length) {
      await this.loadItems();
    }

    // If no item is selected, select the first one
    if (!this.selectedItem?.length && this.items?.length > 0) {
      this.setIndex(0, true);
    }

    if (!this.selectedItem?.length) {
      console.warn('[bsky-nav] openFixedSidecarPanel: no items available');
      return;
    }

    this.config.set('fixedSidecarVisible', true);
    this.config.save();

    const thread = await this.getThreadForItem(this.selectedItem);
    if (thread) {
      await this.updateFixedSidecarPanel(this.selectedItem, thread);
    }
  }

  /**
   * Toggle the fixed sidecar panel visibility
   */
  async toggleFixedSidecarPanel(item) {
    const panel = $('#fixed-sidecar-panel');
    if (panel.hasClass('visible')) {
      this.config.set('fixedSidecarVisible', false);
      this.config.save();
      this.hideFixedSidecarPanel();
    } else if (item && this.api) {
      this.config.set('fixedSidecarVisible', true);
      this.config.save();
      // Show and update with current item's thread
      const thread = await this.getThreadForItem(item);
      if (thread) {
        await this.updateFixedSidecarPanel(item, thread);
      }
    }
  }

  /**
   * Toggle the inline sidecar visibility globally for all posts
   */
  toggleInlineSidecar(item) {
    const isCurrentlyVisible = this.config.get('fixedSidecarVisible') !== false;

    if (isCurrentlyVisible) {
      // Hide all sidecars
      this.config.set('fixedSidecarVisible', false);
      $('body').addClass('inline-sidecar-hidden');
      $('.sidecar-replies').not('.post-view-modal *').hide();
      $(item).addClass('sidecar-collapsed');
    } else {
      // Show all sidecars
      this.config.set('fixedSidecarVisible', true);
      $('body').removeClass('inline-sidecar-hidden');
      $('.sidecar-replies').not('.post-view-modal *').show();
      $(item).removeClass('sidecar-collapsed');
    }
  }

  /**
   * Update the fixed sidecar panel with content for the given item
   */
  async updateFixedSidecarPanel(item, thread) {
    if (!this.fixedSidecarPanel || !document.contains(this.fixedSidecarPanel[0])) {
      this.initFixedSidecarPanel();
    }

    // Check if panel is already showing content for this item (avoid unnecessary reload/flicker)
    const itemPostId = this.postIdForItem(item);
    if (this._currentSidecarPostId === itemPostId && $('#fixed-sidecar-panel').hasClass('visible')) {
      return; // Already showing content for this item
    }
    this._currentSidecarPostId = itemPostId;
    const seq = ++this._fixedSidecarSeq;
    const drillStack = this.setSidecarThread(item, thread);

    // Use direct DOM selection to avoid stale jQuery reference
    const contentContainer = $('#fixed-sidecar-panel .fixed-sidecar-panel-content');

    // Show loading skeleton
    contentContainer.html(this.getSkeletonContent());

    // Wait for selected item to stop moving before positioning panel
    await this.waitForElementStable(item);
    // A later update (another post selected meanwhile) owns the panel now
    if (seq !== this._fixedSidecarSeq) return;
    this.showFixedSidecarPanel();

    // Get the sidecar content, at the current drill level
    const sidecarContent = await this.getSidecarContent(item, thread, drillStack);
    if (seq !== this._fixedSidecarSeq) return;

    // Update the panel content
    contentContainer.html(sidecarContent);
    this.finishRendered(contentContainer);

    // Initialize event handlers for sidecar posts and collapsible sections
    this.bindSidecarHandlers(contentContainer);
    this.restoreSidecarFocus();
  }

  /**
   * Bind mouseover, highlights, and section toggles for the sidecar content in a container
   */
  bindSidecarHandlers(container) {
    container.find('.sidecar-post').each((i, post) => {
      $(post).on('mouseover', this.onSidecarItemMouseOver);
      this.applySidecarTopicBadge(post);
      // Apply filter highlights if available (defined in FeedItemHandler)
      if (this.highlightFilterMatches) {
        this.highlightFilterMatches(post);
      }
      // Apply author rule highlighting
      this.applySidecarAuthorHighlight(post);
    });

    // Clicking a reply's › marker drills into it (its reply count replies to it)
    container
      .find('.sidecar-post[data-has-replies="true"] .sidecar-drill-marker')
      .on('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const index = this.getSidecarReplies().index($(e.currentTarget).closest('.sidecar-post'));
        if (index >= 0) this.drillIntoReply(index);
      });

    // Breadcrumb levels go back up
    container.find('.sidecar-crumb').on('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!this.getSidecarContainer()[0]?.contains(e.currentTarget)) return;
      this.drillUp(Number(e.currentTarget.dataset.depth));
    });

    // Initialize collapsible sections
    container.find('.sidecar-section-toggle').each((i, toggle) => {
      $(toggle).on('click', (e) => {
        e.preventDefault();
        const btn = $(e.currentTarget);
        const contentId = btn.attr('aria-controls');
        const content = $(`#${contentId}`);
        const isExpanded = btn.attr('aria-expanded') === 'true';

        btn.attr('aria-expanded', !isExpanded);
        btn.find('.sidecar-section-icon').text(isExpanded ? '▶' : '▼');

        if (isExpanded) {
          content.slideUp(getAnimationDuration(200, this.config));
        } else {
          content.slideDown(getAnimationDuration(200, this.config));
        }
      });
    });
  }

  /**
   * Clear the fixed sidecar panel content
   */
  clearFixedSidecarPanel() {
    if (this.fixedSidecarPanel) {
      const contentContainer = this.fixedSidecarPanel.find('.fixed-sidecar-panel-content');
      contentContainer.html('<div class="fixed-sidecar-panel-empty">Select a post to see thread context</div>');
    }
  }

  getSkeletonContent() {
    if (this.skeletonTemplate) {
      return this.skeletonTemplate({});
    }
    // Fallback if template not loaded yet
    return `<div class="sidecar-replies sidecar-skeleton" role="status" aria-label="Loading replies">
      <div class="skeleton-post">
        <div class="skeleton-header">
          <div class="skeleton-avatar skeleton-shimmer"></div>
          <div class="skeleton-author">
            <div class="skeleton-line skeleton-line-short skeleton-shimmer"></div>
            <div class="skeleton-line skeleton-line-medium skeleton-shimmer"></div>
          </div>
        </div>
        <div class="skeleton-body">
          <div class="skeleton-line skeleton-line-full skeleton-shimmer"></div>
          <div class="skeleton-line skeleton-line-full skeleton-shimmer"></div>
          <div class="skeleton-line skeleton-line-medium skeleton-shimmer"></div>
        </div>
      </div>
      <span class="sr-only">Loading replies...</span>
    </div>`;
  }

  shouldUnroll(_item) {
    return this.config.get('unrollThreads');
  }

  shouldShowSidecar(item) {
    if (!this.config.get('showReplySidecar')) return false;
    const minWidth = this.config.get('showReplySidecarMinimumWidth');
    // Fixed panel sits beside the feed, so gate on the window width;
    // inline sidecar shares the post's row, so gate on the thread width.
    const width = this.isFixedSidecar()
      ? window.innerWidth
      : $(item).closest('.thread').outerWidth();
    return width >= minWidth;
  }

  shouldExpand(item) {
    // Fetch thread data if either sidecar or unroll is enabled
    return this.shouldShowSidecar(item) || this.shouldUnroll(item);
  }

  /**
   * True when item is the selected post: the same element, or a re-render of it (bsky.app's
   * React can re-create a post's node, and setItems() then moves the selection to the new one)
   */
  isSelectedPost(item) {
    const el = $(item)[0];
    const selected = this.selectedItem[0];
    if (!el || !selected) return false;
    if (el === selected) return true;
    const postId = this.postIdForItem(el);
    return postId != null && postId === this.postIdForItem(selected);
  }

  /**
   * Show the selected post's replies in the fixed panel if it shows another post's: scroll
   * selection (setIndex with skipSidecar) leaves the panel alone until the scroll settles
   */
  async refreshSidecarForSelection() {
    const item = this.selectedItem;
    if (!this.api || !item.length || !this.isFixedSidecar() || !this.shouldShowSidecar(item)) {
      return;
    }
    // Hidden with `t`: nothing shown to go stale
    if (this.config.get('fixedSidecarVisible') === false) return;
    if (this._currentSidecarPostId === this.postIdForItem(item)) return;
    try {
      const thread = await this.getThreadForItem(item);
      if (!thread || !this.isSelectedPost(item)) return;
      await this.showSidecar(item, thread, true);
    } catch (error) {
      console.warn('[bsky-nav] Failed to refresh the replies sidecar:', error);
    }
  }

  async expandItem(item) {
    if (!this.shouldExpand(item)) {
      return;
    }
    const thread = await this.getThreadForItem(item);
    if (!thread) {
      return;
    }
    // Unroll setting controls visual rearrangement
    if (this.shouldUnroll(item)) {
      await this.unrollThread(item, thread, true);
    }
    // The selection moved on while the thread loaded: its replies would replace those of
    // the post selected now
    if (!this.isSelectedPost(item)) {
      return;
    }
    // Sidecar setting controls showing replies panel
    if (this.shouldShowSidecar(item)) {
      await this.showSidecar(item, thread, true);
    }
  }

  async unrollThread(item, thread) {
    if (
      thread.parent &&
      thread.parent.post &&
      thread.parent.post.author.did == thread.post.author.did
    ) {
      // A later post of a thread: nothing to unroll here, but the item may already hold the
      // whole thread (_renderProactiveUnroll), to be stepped through like any other
      this.enterProactiveThread(item);
      return;
    }
    if (thread.replies.map((r) => r.post && r.post.author.did).includes(thread.post.author.did)) {
      // Cache this post as a self-thread for feed map display
      const postId = this.postIdForItem(item);
      if (postId) {
        this.selfThreadCache[postId] = true;
        // Update scroll indicator to show thread icon (if method exists in subclass)
        if (typeof this.updateScrollIndicator === 'function') {
          this.updateScrollIndicator();
        }
      }
      const unrolledPosts = await this.api.unrollThread(thread);
      const parent = $(item).find('div[data-testid="contentHider-post"]').first().parent();
      parent.css({ 'overflow-y': 'scroll', 'max-height': '80vH', 'padding-top': '1em', 'overscroll-behavior': 'contain' });
      let div = $(parent).find('div.unrolled-replies');
      if ($(div).length) {
        $(div).empty();
      } else {
        div = $('<div class="unrolled-replies"/>');
        parent.append(div);
      }
      const totalPosts = unrolledPosts.length;

      // Add first post badge to the content area (parent has overflow-y: scroll)
      const firstPostUrl = urlForPost(unrolledPosts[0]);
      let firstBadge = parent.find('.unrolled-post-first');
      if (!firstBadge.length) {
        // Add padding to make room for badge, like unrolled-reply does
        parent.css('padding-left', '44px');
        parent.css('position', 'relative');
        firstBadge = $(`<a href="${this.escapeHtml(firstPostUrl)}" class="unrolled-post-number unrolled-post-first" title="Post 1 of ${totalPosts}">1<span class="unrolled-post-total">/${totalPosts}</span></a>`);
        parent.prepend(firstBadge);
      } else {
        firstBadge.attr('title', `Post 1 of ${totalPosts}`);
        firstBadge.html(`1<span class="unrolled-post-total">/${totalPosts}</span>`);
      }
      // Track post IDs of unrolled replies to filter duplicates from main feed
      const unrolledIds = [];
      unrolledPosts.slice(1).map((p, i) => {
        const postNum = i + 2;
        const postId = p.uri.split('/').slice(-1)[0];
        unrolledIds.push(postId);
        this.unrolledPostIds.add(postId);

        const reply = $('<div class="unrolled-reply"/>');
        reply.attr('data-unrolled-post-id', postId);
        reply.append($('<hr class="unrolled-divider"/>'));
        const isLastPost = postNum === totalPosts;
        const postNumberClass = isLastPost ? 'unrolled-post-number unrolled-post-last' : 'unrolled-post-number';
        reply.append(
          $(
            `<a href="${this.escapeHtml(urlForPost(p))}" class="${postNumberClass}" title="Post ${postNum} of ${totalPosts}">${postNum}<span class="unrolled-post-total">/${totalPosts}</span></a>`
          )
        );
        reply.append($(this.bodyTemplate(this.formatPostData(p))));
        reply.append($(this.footerTemplate(this.formatPostData(p))));
        this.finishRendered(reply);
        div.append(reply);
      });
      this._markUnrollContainer(item, parent);
      this.unrolledThreads.set($(item)[0], unrolledPosts);
      this.learnPosts(unrolledPosts);
      this.applyTopicBadges(item);
      this.onSelfThreadUnrolled(item, unrolledPosts);
      const threadIndex = $(item).closest('.thread').attr('data-bsky-navigator-thread-index');

      // Filter out feed items that are now shown as unrolled replies
      this.items.each((i, feedItem) => {
        const feedItemPostId = this.postIdForItem(feedItem);
        if (feedItemPostId && unrolledIds.includes(feedItemPostId)) {
          $(feedItem).addClass('filtered unrolled-duplicate');
          $(feedItem).closest('.thread').addClass('has-unrolled-duplicate');
        }
      });

      // The group's rows after its first are taken to be in the unrolled thread. Not the item
      // that holds it, which can be a later row itself (below a post it continues from)
      const unrolledItem = $(item)[0];
      function isRedundant(item, threadIndex) {
        return (
          item !== unrolledItem &&
          $(item).data('bsky-navigator-thread-offset') != 0 &&
          $(item).closest('.thread').attr('data-bsky-navigator-thread-index') == threadIndex
        );
      }
      this.items.each((i, item) => {
        if (isRedundant(item, threadIndex)) {
          $(item).addClass('filtered');
        }
      });
      // Filter out both redundant items and unrolled duplicates
      this.setItems(
        this.items.filter((i, item) => {
          if (isRedundant(item, threadIndex)) return false;
          if ($(item).hasClass('unrolled-duplicate')) return false;
          return true;
        })
      );
      this.enterUnrolledThread(item, parent);

      // Hide "View full thread" element that follows unrolled threads (it's redundant)
      // Get the root post ID from the unrolled thread
      const rootPostId = thread.post.uri?.split('/').slice(-1)[0];
      if (rootPostId) {
        // Collect all post IDs in this thread (root + all unrolled replies)
        const threadPostIds = new Set([rootPostId, ...unrolledIds]);

        // Hide every "View full thread" row that links to a post of this thread. These
        // rows are list siblings of the post rows, never .thread (see viewFullThread.js);
        // collectFeedRows() tags them when the feed loads.
        $(`.${VFT_ROW_CLASS}`).each(function () {
          if (this.classList.contains('unrolled-view-full-thread-hidden')) return;
          const href = viewFullThreadLink(this)?.getAttribute('href');
          const linkPostId = postIdFromViewFullThreadHref(href);
          if (linkPostId && threadPostIds.has(linkPostId)) {
            // CSS rule handles hiding with !important
            this.classList.add('unrolled-view-full-thread-hidden');
          }
        });
      }
    }
  }

  /**
   * Show focus on the selected item's unrolled thread: on the first post without scrolling the
   * page, or, with "Unrolled post selection" on and the thread entered moving up (k), on the
   * last post with the thread scrolled to its end, so the selection matches what's shown.
   * @param {jQuery} item - The item holding the thread; nothing happens unless it is selected
   * @param {jQuery} container - The thread's scroll container
   */
  enterUnrolledThread(item, container) {
    // Use requestAnimationFrame to ensure DOM is fully rendered before applying styles
    requestAnimationFrame(() => this.focusUnrolledThread(item, container));
  }

  /** What enterUnrolledThread() does, at once: for a thread that is on the page already. */
  focusUnrolledThread(item, container) {
    // Verify item is still selected (could have changed during async operations)
    if (this.selectedItem?.[0] !== item[0]) return; // Selection changed during async
    if (this._threadIndex != null) {
      // Already focused (an earlier unroll of this selection, or the reader has moved
      // since): keep the place, just restore the highlight the re-render dropped
      this.getThreadNavList().updateSelection();
      this.yieldThreadRingToSidecar();
      return;
    }
    const entry = this._threadEntry?.item === item[0] ? this._threadEntry.direction : 0;
    this._threadEntry = null;
    const postSelection = this.config.get('unrolledPostSelection');
    const index = postSelection && entry < 0 ? this.unrolledReplies.length : 0;
    this._threadIndex = index;
    $(this.selectedItem).addClass('item-selection-child-focused');
    $(this.selectedItem).removeClass('item-selection-active');
    const navList = this.getThreadNavList();
    navList.setIndexSilent(index);
    navList.updateSelection();
    this.yieldThreadRingToSidecar();
    // Entered with j/k: start at the end the reader is coming from, as
    // resetItemInnerScroll() does for a capped post (that only runs with "Fit posts to
    // screen" on, and the unroll above may have re-rendered the thread since)
    const scrollContainer = container[0];
    if (postSelection && entry && scrollContainer) {
      scrollContainer.scrollTop = entry < 0 ? scrollContainer.scrollHeight : 0;
    }
    if (postSelection) this.updateInfoIndicator();
    if (index > 0) {
      if (this.isFixedSidecar() && $('#fixed-sidecar-panel').hasClass('visible')) {
        this.updateSidecarConnector();
      }
    }
  }

  /**
   * enterUnrolledThread() for an item unrolled from a later post of its thread
   * (_renderProactiveUnroll), if it is one. Only with "Unrolled post selection" on: without it
   * the item is read as one post, its own, which is not the thread's first.
   */
  enterProactiveThread(item) {
    const root = $(item).find('.proactive-unroll-root').first();
    if (!root.length || !this.config.get('unrolledPostSelection')) return;
    this.enterUnrolledThread($(item), root.parent());
  }

  /** While a sidecar reply has the focus, the thread's selected post shows no ring. */
  yieldThreadRingToSidecar() {
    if (this.replyIndex == null) return;
    this.selectedPost.addClass('reply-selection-child-focused').removeClass('reply-selection-active');
  }

  /**
   * Remember the thread the sidecar is about to render (re)fully, and return the drill
   * stack to render it at. A different main post resets the drill state to the top
   * level; the same post (hover, `;`, re-showing the panel) keeps its current level.
   */
  setSidecarThread(item, thread) {
    const mainPostId = this.postIdForItem(item);
    const previousItem = this._sidecarItem;
    const previousThread = this.sidecarThread;
    const previousDrill = this.sidecarDrill;
    this.sidecarThread = thread;
    this._sidecarItem = $(item)[0] ?? null;
    this._sidecarRenderSeq++; // Drop any in-flight drill render; this render paints the level
    if (previousDrill && previousDrill.mainPostId === mainPostId) {
      return previousDrill.stack;
    }
    this.sidecarDrill = { mainPostId, stack: [] };

    // An inline sidecar stays on its post after the selection moves on, so put a
    // drilled one back to the top level
    if (
      !this.isFixedSidecar() &&
      previousDrill?.stack.length &&
      previousItem &&
      previousItem !== this._sidecarItem &&
      previousThread
    ) {
      this.paintInlineSidecar(previousItem, previousThread, []);
    }
    return this.sidecarDrill.stack;
  }

  /**
   * After a full sidecar re-render, re-apply the sidecar focus highlight if focus is there
   */
  restoreSidecarFocus() {
    if (this._replyIndex == null) return;
    const navList = this.getSidecarNavList();
    navList.updateSelection();
    this._replyIndex = navList.getSelectedIndex();
  }

  /**
   * True when drill is the live drill state and still belongs to the selected main post
   */
  isSidecarDrillCurrent(drill) {
    return (
      drill != null &&
      this.sidecarDrill === drill &&
      drill.mainPostId === this.postIdForItem(this.selectedItem)
    );
  }

  /**
   * True when the selected post's sidecar is showing below the top level
   */
  isSidecarDrilledAndShown() {
    return (
      this.sidecarDrill?.stack.length > 0 &&
      this.isSidecarDrillCurrent(this.sidecarDrill) &&
      this.getSidecarContainer().is(':visible')
    );
  }

  /**
   * Format a thread node's post for the sidecar templates, with its drill data
   */
  formatSidecarNode(node, { marker = true, target = null } = {}) {
    return {
      // The post of the author's thread a reply answers, when the list covers several
      target: target && {
        label: `to post ${target.number}`,
        url: urlForPost(target.post),
        text: target.post.record?.text ?? '',
      },
      ...this.formatPostData(node.post),
      uri: node.post.uri,
      hasReplies: marker && hasChildReplies(node),
    };
  }

  /** The first post's node of the whole thread an item shows, when it starts above the item's post */
  wholeThreadFor(thread) {
    return this.wholeThreads.get(thread?.post?.uri?.split('/').pop());
  }

  /** The replies the sidecar's top level lists for a post (see getThreadReplies) */
  getTopLevelReplies(thread) {
    return getThreadReplies(thread, {
      sortOrder: this.config.get('sidecarReplySortOrder'),
      // Replies already shown in an unrolled thread
      excludePostIds: this.unrolledPostIds,
      top: this.wholeThreadFor(thread),
    });
  }

  /**
   * Load the rest of an author's thread longer than one request returns, so the replies to its
   * last posts are listed too. Without them (the request failed) the list has the others.
   */
  async completeAuthorThread(thread) {
    if (this._completedThreads.has(thread) || !isAuthorThreadCutOff(thread)) return;
    this._completedThreads.add(thread);
    try {
      await this.api.unrollThread(thread);
      this.learnThreadPosts(thread);
    } catch (error) {
      console.warn('[bsky-nav] Failed to load the rest of the thread:', error);
    }
  }

  /**
   * Build the sidecar HTML for a post. With a non-empty drillStack, show the breadcrumb,
   * the drilled reply pinned in place of "Replying to", and that reply's own replies.
   */
  async getSidecarContent(item, thread, drillStack = [], { loading = false, error = false } = {}) {
    if (!item) {
      return this.repliesTemplate({});
    }

    const post = thread.post;
    const sortOrder = this.config.get('sidecarReplySortOrder');
    const drilled = drillStack.length > 0;
    const levelNode = drilled ? drillStack[drillStack.length - 1].node : thread;

    let replies;
    if (drilled) {
      replies = getLevelReplies(levelNode, { sortOrder }).map((node) =>
        this.formatSidecarNode(node)
      );
    } else {
      await this.completeAuthorThread(thread);
      replies = this.getTopLevelReplies(thread).map(({ node, target }) =>
        this.formatSidecarNode(node, { target })
      );
    }

    const data = {
      postId: post.cid,
      // A deleted or blocked parent comes without its post
      parent: !drilled && thread.parent?.post ? this.formatPostData(thread.parent.post) : null,
      replies: replies,
    };
    if (drilled) {
      data.breadcrumb = [
        { depth: 0, label: 'Replies' },
        ...drillStack.map(({ node }, i) => ({
          depth: i + 1,
          label: node.post.author.displayName || node.post.author.handle,
        })),
      ];
      data.pinned = this.formatSidecarNode(levelNode, { marker: false });
      // An entry still fetching, or whose fetch failed, shows that state
      const levelEntry = drillStack[drillStack.length - 1];
      data.loading = loading || !!levelEntry.loading;
      data.error = error || !!levelEntry.error;
    }
    return this.repliesTemplate(data);
  }

  /**
   * Re-render the sidecar (fixed panel or inline) for the current drill level. Returns
   * false when the render was dropped because a newer render started or the selected
   * main post changed while it was being built.
   */
  async renderSidecarLevel({ loading = false, error = false } = {}) {
    const thread = this.sidecarThread;
    const item = this.selectedItem;
    const drill = this.sidecarDrill;
    if (!thread || !item?.length || !this.isSidecarDrillCurrent(drill)) return false;
    drill.repaintPending = false;
    const seq = ++this._sidecarRenderSeq;
    const isStale = () => seq !== this._sidecarRenderSeq || !this.isSidecarDrillCurrent(drill);

    if (this.isFixedSidecar() && $('#fixed-sidecar-panel').hasClass('visible')) {
      const html = await this.getSidecarContent(item, thread, drill.stack, { loading, error });
      if (isStale()) return false;
      const contentContainer = $('#fixed-sidecar-panel .fixed-sidecar-panel-content');
      contentContainer.html(html);
      this.finishRendered(contentContainer);
      this.bindSidecarHandlers(contentContainer);
      return true;
    }

    return this.paintInlineSidecar(item, thread, drill.stack, { loading, error, isStale });
  }

  /**
   * Replace a post's inline sidecar with the given drill level, keeping its display
   */
  async paintInlineSidecar(item, thread, stack, { loading = false, error = false, isStale } = {}) {
    const container = $(item).parent();
    if (!container.length || !document.contains(container[0])) return false;
    const html = await this.getSidecarContent(item, thread, stack, { loading, error });
    if (isStale?.() || !document.contains(container[0])) return false;
    const previous = container.find('.sidecar-replies');
    if (!previous.length) return false;
    const display = previous.first().css('display');
    previous.remove();
    const sidecar = $(html);
    if (display) sidecar.css('display', display);
    container.append(sidecar);
    this.finishRendered(sidecar);
    this.bindSidecarHandlers(container);
    return true;
  }

  /**
   * The node of the reply with the given uri in the level showing: among the replies of the post
   * drilled into, else those the top level lists
   */
  findReplyNode(thread, stack, uri) {
    const parents = stack.length
      ? [stack[stack.length - 1].node]
      : [thread, ...authorThreadNodes(this.wholeThreadFor(thread) ?? thread)];
    for (const parent of parents) {
      const found = (parent.replies ?? []).find((node) => node.post?.uri === uri);
      if (found) return found;
    }
    return null;
  }

  /**
   * The thread node of the reply at index in the current sidecar level, when it has
   * replies to drill into; otherwise null
   */
  getDrillTarget(index) {
    const drill = this.sidecarDrill;
    if (index == null || !this.sidecarThread || !this.isSidecarDrillCurrent(drill)) return null;
    const reply = this.getSidecarReplies().eq(index);
    if (reply.attr('data-has-replies') !== 'true') return null;
    return this.findReplyNode(this.sidecarThread, drill.stack, reply.attr('data-uri'));
  }

  /**
   * Move sidecar focus to index, re-applying the highlight after a re-render
   */
  focusSidecarReply(index) {
    if (this._replyIndex == null) {
      this.replyIndex = index;
      return;
    }
    const navList = this.getSidecarNavList();
    navList.jumpTo(index, true);
    this._replyIndex = navList.getSelectedIndex();
  }

  /**
   * The main sidecar as a drill surface: the drill state plus the operations drillInto
   * and drillUpFrom need to inspect, repaint, and focus it
   */
  getMainDrillSurface() {
    const drill = this.sidecarDrill;
    return {
      drill,
      isCurrent: () => this.isSidecarDrillCurrent(drill),
      markRepaintPending: () => {
        if (drill && this.sidecarDrill === drill) drill.repaintPending = true;
      },
      target: (index) => this.getDrillTarget(index),
      render: (state) => this.renderSidecarLevel(state),
      focus: (index) => this.focusSidecarReply(index),
      indexOfUri: (uri) =>
        this.getSidecarReplies()
          .get()
          .findIndex((reply) => reply.dataset.uri === uri),
      replyCount: () => this.getSidecarReplies().length - 1,
    };
  }

  /**
   * Drill into the reply at index in the current sidecar level, if it has replies, and
   * focus its first reply. Fetches the reply's thread first when its replies weren't
   * part of the loaded thread. Returns whether it drilled.
   */
  drillIntoReply(index) {
    return this.drillInto(this.getMainDrillSurface(), index);
  }

  /**
   * Go back up to toDepth (default: one level up) and refocus the reply drilled from
   */
  drillUp(toDepth) {
    return this.drillUpFrom(this.getMainDrillSurface(), toDepth);
  }

  /**
   * drillIntoReply for any drill surface (the main sidecar or the post view)
   */
  async drillInto(surface, index) {
    const node = surface.target(index);
    if (!node) return false;
    const { drill } = surface;
    // loading / error live on the entry so a same-post re-render paints the same state.
    // fromUri refocuses the drilled reply on the way back up even if the level re-sorted.
    const entry = { node, fromIndex: index, fromUri: node.post.uri };
    drill.stack.push(entry);
    const name = node.post.author.displayName || node.post.author.handle;

    let error = false;
    if (needsFetch(node)) {
      entry.loading = true;
      if (await surface.render()) {
        surface.focus(0);
      }
      try {
        const thread = await this.api.getThread(node.post.uri);
        // The replies belong to the node, so keep them even if the user moved on meanwhile:
        // a later render of this level (e.g. coming back to the post) then shows them
        node.replies = thread?.replies ?? [];
        markRepliesFetched(node);
        this.learnThreadPosts(thread);
      } catch (e) {
        console.warn('[bsky-nav] Failed to load sidecar replies:', e);
        error = true;
      }
      entry.loading = false;
      entry.error = error;
      // Only paint if this level is still the one showing
      if (drill.stack[drill.stack.length - 1]?.node !== node) return true;
      if (!surface.isCurrent()) {
        // Still on top but its post isn't selected (e.g. scrolled away): what's on screen
        // may be this level's loading state, so repaint when the post is selected again
        surface.markRepaintPending?.();
        return true;
      }
    }

    if (!(await surface.render())) return true;
    const replyCount = surface.replyCount();
    surface.focus(replyCount > 0 ? 1 : 0);
    announceToScreenReader(
      error
        ? `Couldn't load replies to ${name}`
        : `Replies to ${name}: ${replyCount} ${replyCount === 1 ? 'reply' : 'replies'}`
    );
    return true;
  }

  /**
   * drillUp for any drill surface (the main sidecar or the post view)
   */
  async drillUpFrom(surface, toDepth) {
    const { drill } = surface;
    if (!surface.isCurrent() || !drill.stack.length) return;
    const depth = toDepth ?? drill.stack.length - 1;
    if (!(depth >= 0 && depth < drill.stack.length)) return;
    const { fromIndex, fromUri } = drill.stack[depth];
    drill.stack.length = depth;
    if (!(await surface.render())) return;
    const uriIndex = surface.indexOfUri(fromUri);
    surface.focus(uriIndex >= 0 ? uriIndex : fromIndex);
    const parent = drill.stack[depth - 1]?.node.post.author;
    announceToScreenReader(
      parent ? `Replies to ${parent.displayName || parent.handle}` : 'Top-level replies'
    );
  }

  /**
   * The post view's replies pane as a drill surface. Its drill state is separate from the
   * main sidecar's: { thread, stack } for the post the modal shows, reset on open.
   */
  getModalDrillSurface() {
    const drill = this.modalDrill;
    const modal = this.postViewModal;
    return {
      drill,
      isCurrent: () => drill != null && this.modalDrill === drill && !!modal?.visible,
      target: (index) => {
        const reply = modal?.getSidecarItems()[index];
        if (!drill?.thread || reply?.dataset.hasReplies !== 'true') return null;
        return this.findReplyNode(drill.thread, drill.stack, reply.dataset.uri);
      },
      render: (state) => this.renderModalLevel(drill, state),
      focus: (index) => modal.focusSidecarReply(index),
      indexOfUri: (uri) => modal.getSidecarItems().findIndex((reply) => reply.dataset.uri === uri),
      replyCount: () => modal.getSidecarItems().length - 1,
    };
  }

  /**
   * Repaint the post view's replies pane for the current drill level. Returns false when
   * dropped because the modal closed or a newer render started.
   */
  async renderModalLevel(drill, { loading = false, error = false } = {}) {
    if (!drill?.thread || this.modalDrill !== drill) return false;
    const seq = ++this._modalRenderSeq;
    const html = await this.getSidecarContent(drill.element, drill.thread, drill.stack, {
      loading,
      error,
    });
    if (seq !== this._modalRenderSeq || this.modalDrill !== drill || !this.postViewModal?.visible) {
      return false;
    }
    // Wrap in modal-specific container to isolate from feed sidecar selectors
    this.postViewModal.updateSidecar(`<div class="post-view-modal-sidecar-content">${html}</div>`);
    refreshWatchButtons(this.postViewModal.modalEl);
    return true;
  }

  /**
   * Drill callbacks the post view's keys and clicks use
   */
  getModalDrillHooks() {
    return {
      canDrillIn: (index) => !!this.getModalDrillSurface().target(index),
      drillIn: (index) => this.drillInto(this.getModalDrillSurface(), index),
      drillUp: (toDepth) => this.drillUpFrom(this.getModalDrillSurface(), toDepth),
      isDrilled: () => (this.modalDrill?.stack.length ?? 0) > 0,
      // `r` on a reply: as in the main sidecar; onLeave closes the post view
      replyTo: (index, onLeave) => {
        const reply = this.postViewModal?.getSidecarItems()[index];
        return !!reply && this.openReplyForSidecarReply(reply, onLeave);
      },
      // `p` on a reply opens its footer's repost menu (Repost / Quote post), as on a feed item;
      // Quote post closes the post view first (composeForRenderedPost)
      repostMenuFor: (index) => {
        const reply = this.postViewModal?.getSidecarItems()[index];
        return !!reply && this.openRepostMenuForRenderedPost(reply);
      },
    };
  }

  async showSidecar(item, thread, action = null) {
    // If fixed sidecar is enabled, use the fixed panel instead of inline
    if (this.isFixedSidecar()) {
      // Don't show if user hid it with 't' key (persisted in config)
      if (this.config.get('fixedSidecarVisible') !== false) {
        await this.updateFixedSidecarPanel(item, thread);
      } else {
        // Show the toggle button when sidecar is hidden
        const toggle = $('#fixed-sidecar-toggle');

        // The replies the panel would list, on the toggle button
        const replyCount = thread ? this.getTopLevelReplies(thread).length : 0;

        // Show indicator if thread has context (parent or replies)
        toggle.toggleClass('has-context', !!thread?.parent?.post || replyCount > 0);
        const countEl = toggle.find('.fixed-sidecar-toggle-count');
        if (replyCount > 0) {
          countEl.text(replyCount).show();
        } else {
          countEl.hide();
        }

        // Attach toggle to item and show it (it scrolls with the item)
        this.positionFixedSidecarToggle();
        toggle.addClass('visible');
      }
      return;
    }

    // Inline sidecar mode (original behavior)
    const container = $(item).parent();

    // Verify container still exists in DOM (React may have removed it)
    if (!container.length || !document.contains(container[0])) {
      return;
    }

    // Prevent duplicate sidecars - use data attribute as lock
    const itemKey = this.postIdForItem(item) || Date.now();
    if (container.data('sidecar-loading') === itemKey) {
      return; // Already loading for this item
    }
    container.data('sidecar-loading', itemKey);
    const drillStack = this.setSidecarThread(item, thread);

    // Remove ALL existing sidecars first to prevent duplicates
    // Use native DOM removal with try-catch for each element
    container.find('.sidecar-replies').each((i, el) => {
      try {
        if (el.parentNode) el.parentNode.removeChild(el);
      } catch (e) {
        // Ignore - element may have been removed by React
      }
    });

    // Verify container still exists before appending
    if (!document.contains(container[0])) {
      container.removeData('sidecar-loading');
      return;
    }

    // Show skeleton while loading
    const skeletonContent = this.getSkeletonContent();
    $(container).append(skeletonContent);

    // Load actual content, at the current drill level
    const sidecarContent = await this.getSidecarContent(item, thread, drillStack);

    // Verify container still exists after async operation
    if (!document.contains(container[0])) {
      container.removeData('sidecar-loading');
      return;
    }

    // Remove skeleton and add actual content (in case multiple skeletons were added)
    container.find('.sidecar-replies').each((i, el) => {
      try {
        if (el.parentNode) el.parentNode.removeChild(el);
      } catch (e) {
        // Ignore - element may have been removed by React
      }
    });
    const sidecarEl = $(sidecarContent);
    container.append(sidecarEl);
    this.finishRendered(sidecarEl);

    // Check if sidecar has actual content (replies or parent context)
    const hasSidecarContent = container.find('.sidecar-post').length > 0;
    if (hasSidecarContent) {
      $(item).addClass('has-sidecar');
    } else {
      $(item).removeClass('has-sidecar');
      // Remove empty sidecar container
      container.find('.sidecar-replies').remove();
      container.removeData('sidecar-loading');
      return;
    }

    this.bindSidecarHandlers(container);
    this.restoreSidecarFocus();

    const sidecar = container.find('.sidecar-replies')[0];
    // Respect global sidecar visibility setting
    const globallyHidden = this.config.get('fixedSidecarVisible') === false;
    const display = globallyHidden
      ? 'none'
      : action == null
        ? sidecar && $(sidecar).is(':visible')
          ? 'none'
          : 'flex'
        : action
          ? 'flex'
          : 'none';
    container.find('.sidecar-replies').css('display', display);

    // Apply collapsed indicator if globally hidden
    if (globallyHidden) {
      $(item).addClass('sidecar-collapsed');
    }

    // Clear the loading lock
    container.removeData('sidecar-loading');
  }

  // ===========================================================================
  // Keyboard Handling
  // ===========================================================================

  handleInput(event) {
    // Skip processing when user is typing in an input field
    if (utils.isUserTyping()) {
      return true; // Return true to signal callers to also skip
    }

    // Skip processing when a modal dialog is open
    if (utils.isModalOpen()) {
      return true;
    }

    if (this.handleMovementKey(event)) {
      return event.key;
    } else if (this.handleItemKey(event)) {
      return event.key;
    } else if (event.key == 'U' && !event.ctrlKey && !event.metaKey) {
      this.loadOlderItems();
    } else {
      return super.handleInput(event);
    }
  }

  handleItemKey(event) {
    if (this.isPopupVisible) {
      return false;
    }

    // No item shortcut uses Ctrl/Cmd; leave those combos (copy, save, find, reload...) to the browser
    if (event.ctrlKey || event.metaKey) {
      return false;
    }

    if (event.altKey) {
      // Alt+c / Alt+C: the selected post's author's whole thread (just the post when it isn't
      // in one). Match the code, not the key, since macOS Option+c types "ç".
      if (event.code === 'KeyC') {
        this.captureThreadScreenshot(this.selectedItem[0], { clean: event.shiftKey });
        return event.key;
      }
      return this.handleRuleShortcut(event);
    }

    return this.handleItemAction(event);
  }

  handleRuleShortcut(event) {
    if (!event.code.startsWith('Digit')) {
      return false;
    }

    const num = parseInt(event.code.substr(5)) - 1;
    $('#bsky-navigator-search').autocomplete('disable');

    if (num >= 0) {
      const ruleNames = Object.keys(this.state.rules).filter(k => !k.startsWith('_'));
      const ruleName = ruleNames[num];
      $('#bsky-navigator-search').val(`${event.shiftKey ? '!' : ''}$${ruleName}`);
    } else {
      $('#bsky-navigator-search').val(null);
    }

    $('#bsky-navigator-search').trigger('input');
    $('#bsky-navigator-search').autocomplete('enable');
    return event.key;
  }

  handleItemAction(event) {
    // Skip if rules dropdown is active
    if (this.rulesDropdownActive) {
      return false;
    }

    const item = this.selectedItem;

    switch (event.key) {
      case 'o':
      case 'Enter':
        this.openCurrentItem(item);
        break;

      case 'O':
        this.openInnerPost(item);
        break;

      case 'i':
        this.openFirstLink(item);
        break;

      case 'm':
        this.toggleMedia(item, event);
        break;

      case 'r':
        // A focused reply only counts while the sidecar shows it (`t` hides it but keeps
        // replyIndex); otherwise, or if the reply has no post link, reply to the post
        if (
          !(
            this.config.get('showReplySidecar') &&
            this.replyIndex != null &&
            this.selectedReply.is(':visible') &&
            this.openReplyForSidecarReply(this.selectedReply)
          )
        ) {
          this.openReplyDialog(item);
        }
        break;

      case 'l':
        this.handleLikeAction(item);
        break;

      case 'p': {
        // A focused sidecar reply or unrolled post (as for `l`): its footer's repost menu
        // (Repost / Quote post), as `p` opens bsky.app's on a feed item
        const rendered = this.renderedPostTarget();
        if (!(rendered && this.openRepostMenuForRenderedPost(rendered))) {
          this.openRepostMenu(item);
        }
        break;
      }

      case 'P': {
        const rendered = this.renderedPostTarget();
        const repostButton = rendered?.find('button.sidecar-action[data-action="repost"]')[0];
        if (!repostButton) {
          this.repostImmediately(item);
        } else if (actionOn(repostButton)) {
          // As on a feed item, P only reposts; the footer's repost menu undoes it
          announceToScreenReader('Already reposted');
        } else {
          toggleSidecarAction(repostButton);
        }
        break;
      }

      case '.':
        this.markItemRead(this.index, null);
        break;

      case 'A':
        this.markVisibleRead();
        break;

      case ';':
        if (this.api) {
          this.expandItem(this.selectedItem);
        }
        break;

      case 'c':
        this.capturePostScreenshot(item[0]);
        break;

      case 'C':
        this.capturePostScreenshot(item[0], { clean: true });
        break;

      case 'v':
        this.showPostViewModal(item);
        break;

      case 'V':
        this.showReaderModeModal(item);
        break;

      case 't':
      case 'T':
        // The list of topics, on every page (Handler.js)
        if (event.key === 't' && hasTopicsBar(this.config)) return false;
        if (this.isFixedSidecar()) {
          this.toggleFixedSidecarPanel(item);
        } else {
          this.toggleInlineSidecar(item);
        }
        break;

      case '+':
        this.openAddToRulesForItem(item);
        break;

      case '-':
        this.openRemoveFromRulesForItem(item);
        break;

      case 's':
        this.savePost(item);
        break;

      case 'S':
        this.openShareMenu(item);
        break;

      case '!':
        this.showTimeoutPopup(item);
        break;

      case 'f':
        this.showFollowConfirmation(item, true);
        break;

      case 'F':
        this.showFollowConfirmation(item, false);
        break;

      case 'w':
        if (!this.config.get('watchThreads')) return false;
        this.toggleWatchForSelection();
        break;

      case 'W':
        if (!this.config.get('watchThreads')) return false;
        this.openWatchMenuForSelection();
        break;

      case '#':
        if (!this.topicBadgesOn) return false;
        if (!event.repeat) this.openTopicMenuForSelection();
        break;

      default:
        if (!isNaN(parseInt(event.key))) {
          this.switchToTab(parseInt(event.key) - 1);
        } else {
          return false;
        }
    }

    return event.key;
  }

  handleMovementKey(event) {
    let moved = false;
    let mark = false;
    if (this.isPopupVisible) {
      return;
    }
    // No movement shortcut uses Ctrl/Cmd; leave those combos to the browser
    if (event.ctrlKey || event.metaKey) {
      return;
    }
    // Temporarily suppress mouse hover and scroll-to-focus during keyboard navigation
    this.ignoreMouseMovement = true;
    this.userInitiatedScroll = false;

    // Check if page/home/end keys should be handled
    const pageKeysEnabled = this.config.get('enablePageKeys');
    const isPageKey = ['PageDown', 'PageUp', 'Home', 'End'].includes(event.key);

    if (this.keyState.length == 0) {
      // Build list of movement keys, conditionally including page keys
      const movementKeys = [
        'j',
        'k',
        'h',
        'ArrowDown',
        'ArrowUp',
        'ArrowLeft',
        'ArrowRight',
        'J',
        'K',
        'G',
      ];
      if (pageKeysEnabled) {
        movementKeys.push('PageDown', 'PageUp', 'Home', 'End');
      }

      if (movementKeys.includes(event.key)) {
        const sidecarFocused = this.isSidecarNavigationAvailable() && this.replyIndex != null;
        if (['j', 'ArrowDown'].indexOf(event.key) != -1) {
          event.preventDefault();
          if (sidecarFocused) {
            this.replyIndex += 1;
          } else if (this.config.get('unrolledPostSelection') && this.unrolledReplies.length > 0 && this.threadIndex !== null) {
            // In unrolled thread (threadIndex is set)
            const currentThreadPost = this.getPostForThreadIndex(this.threadIndex);
            // Use scrollThreadElementIntoView which handles container scrolling
            // It returns false when post is fully visible (no more scrolling needed)
            if (!this.scrollThreadElementIntoView(currentThreadPost[0], 1)) {
              // Post is fully visible - advance to next
              if (this.threadIndex < this.unrolledReplies.length) {
                if (event.key == 'j') this.markItemRead(this.index, true);
                this.threadIndex += 1;
              } else {
                // End of thread - go to next main post
                this.jumpToNext(event.key == 'j');
              }
            }
          } else {
            // Normal post - bring it into view first, then scroll inside a capped post,
            // then move on (scrollElementIntoView returns false once nothing is left to show)
            if (
              !this.isElementFullyVisible(this.selectedItem) &&
              this.scrollElementIntoView(this.selectedItem[0], 1)
            ) {
              // Scrolled the page to show more of the post (direction: down)
            } else if (this.scrollInsideItem(this.selectedItem[0], 1)) {
              // Consumed by scrolling inside a capped post
            } else {
              moved = this.jumpToNext(event.key == 'j');
            }
          }
        } else if (['k', 'ArrowUp'].indexOf(event.key) != -1) {
          event.preventDefault();
          if (sidecarFocused) {
            this.replyIndex -= 1;
          } else if (this.config.get('unrolledPostSelection') && this.unrolledReplies.length > 0 && this.threadIndex !== null) {
            // In unrolled thread (threadIndex is set)
            const currentThreadPost = this.getPostForThreadIndex(this.threadIndex);
            // Use scrollThreadElementIntoView which handles container scrolling
            // It returns false when post is fully visible (no more scrolling needed)
            if (!this.scrollThreadElementIntoView(currentThreadPost[0], -1)) {
              // Post is fully visible - go to previous
              if (this.threadIndex > 0) {
                if (event.key == 'k') this.markItemRead(this.index, true);
                this.threadIndex -= 1;
              } else {
                // Start of thread - go to previous main post
                this.jumpToPrev(event.key == 'k');
              }
            }
          } else {
            // Normal post - bring it into view first, then scroll inside a capped post,
            // then move back (scrollElementIntoView returns false once nothing is left to show)
            if (
              !this.isElementFullyVisible(this.selectedItem) &&
              this.scrollElementIntoView(this.selectedItem[0], -1)
            ) {
              // Scrolled the page to show more of the post (direction: up)
            } else if (this.scrollInsideItem(this.selectedItem[0], -1)) {
              // Consumed by scrolling inside a capped post
            } else {
              moved = this.jumpToPrev(event.key == 'k');
            }
          }
        } else if (event.key == 'PageDown') {
          event.preventDefault();
          if (sidecarFocused) {
            moved = this.jumpSidecarByPage(1);
          } else {
            moved = this.jumpByPage(1);
          }
        } else if (event.key == 'PageUp') {
          event.preventDefault();
          if (sidecarFocused) {
            moved = this.jumpSidecarByPage(-1);
          } else {
            moved = this.jumpByPage(-1);
          }
        } else if (event.key == 'Home') {
          event.preventDefault();
          if (sidecarFocused) {
            this.replyIndex = 0;
          } else {
            this.setIndex(0, false, true);
          }
          moved = true;
        } else if (event.key == 'End') {
          event.preventDefault();
          if (sidecarFocused) {
            const replies = this.getSidecarReplies();
            this.replyIndex = replies.length - 1;
          } else {
            this.setIndex(this.items.length - 1, false, true);
          }
          moved = true;
        } else if (event.key == 'h' && !event.altKey) {
          // Alt+H is the global Home shortcut, not Back
          const back_button = $("button[aria-label^='Back' i]").filter(':visible');
          if (back_button.length) {
            back_button.click();
          } else {
            history.back(1);
          }
        } else if (event.key == 'ArrowLeft') {
          // Leave Alt+Left (browser Back) alone; only consume the key when we act on it
          if (event.altKey || !this.isSidecarNavigationAvailable() || this.replyIndex == null) {
            return;
          }
          event.preventDefault();
          if (this.isSidecarDrilledAndShown()) {
            // Up one level
            this.drillUp();
          } else {
            this.toggleFocus();
          }
        } else if (event.key == 'ArrowRight') {
          // Leave Alt+Right (browser Forward) alone; only consume the key when we act on it
          if (event.altKey || !this.isSidecarNavigationAvailable()) {
            return;
          }
          if (this.replyIndex == null) {
            event.preventDefault();
            this.toggleFocus();
          } else if (
            this.getSidecarContainer().is(':visible') &&
            this.getDrillTarget(this.replyIndex)
          ) {
            // Focus is already in the sidecar: drill into the focused reply
            event.preventDefault();
            this.drillIntoReply(this.replyIndex);
          } else {
            return;
          }
        } else if (event.key == 'G') {
          event.preventDefault();
          moved = this.setIndex(this.items.length - 1, false, true);
        } else if (event.key == 'J') {
          event.preventDefault();
          this.markThreadReadAndAdvance(1);
        } else if (event.key == 'K') {
          event.preventDefault();
          this.markThreadReadAndAdvance(-1);
        }
        moved = true;
      } else if (event.key == 'g') {
        this.keyState.push(event.key);
      }
    } else if (this.keyState[0] == 'g') {
      if (event.key == 'g') {
        if (this.index < this.items.length) {
          this.setIndex(0, false, true);
        }
        moved = true;
      }
      this.keyState = [];
    }
    if (moved) {
      this.lastMousePosition = null;
    }
  }

  openCurrentItem(item) {
    if (this.replyIndex == null) {
      $(item).click();
    } else {
      this.selectedReply.find('.sidecar-post-timestamp a')[0].click();
    }
  }

  openInnerPost(item) {
    $(item).find("div[aria-label^='Post by']").click();
  }

  /**
   * Open the first link of the post: in an unrolled thread, of the selected post. The script's
   * images are links too, but `m` is for those.
   */
  openFirstLink(item) {
    const post =
      this._threadIndex != null && this.config.get('unrolledPostSelection')
        ? this.getPostForThreadIndex(this._threadIndex)
        : $(item);
    const link = post.find(constants.LINK_SELECTOR).not('.sidecar-embed-image')[0];
    if (!link) return;
    if (link.closest(RENDERED_IN_ITEM_SELECTOR)) {
      // The item around the script's posts would open its own post on the click
      link.addEventListener('click', (event) => event.stopPropagation(), { once: true });
    }
    link.click();
  }

  toggleMedia(item, event) {
    if (this.openThreadMedia(item)) return;

    // bsky.app's own images: the script's (an unrolled thread's other posts) are handled above
    const media = $(item)
      .find("img[src*='feed_thumbnail']")
      .filter((_, img) => !img.closest(RENDERED_IN_ITEM_SELECTOR));
    // A link card's preview is shown here too, not its page in a browser tab (`i` opens that)
    const card = media[0]?.closest('a[target="_blank"]');
    const preview =
      card &&
      linkMediaFromCard({
        href: card.href,
        label: card.getAttribute('aria-label'),
        texts: [...card.querySelectorAll('div[dir="auto"]')].map((el) => el.textContent),
        thumb: media[0].src,
      });
    if (preview) {
      this.showMediaViewer([preview], 0);
      return;
    }
    if (media.length > 0) {
      // Opens bsky.app's lightbox; watchMediaLightbox hides the sidecar while it's open
      media[0].click();
      return;
    }

    const video = $(item).find('video')[0];
    if (video) {
      event.preventDefault();
      if (video.muted) {
        video.muted = false;
      }
      if (video.paused) {
        this.hideThreadContextForMedia();
        this.playVideo(video);
      } else {
        this.pauseVideo(video);
        this.restoreThreadContextAfterMedia();
      }
    }
  }

  /**
   * The media of the thread unrolled into an item, or null when none is (any more).
   * @returns {Array<Object>|null} See threadMedia()
   */
  threadMediaForItem(item) {
    const el = $(item)[0];
    const posts = el && this.unrolledThreads.get(el);
    return posts && el.querySelector('.unrolled-reply') ? threadMedia(posts) : null;
  }

  /**
   * Show the media of the selected item's unrolled thread, from the selected post's first.
   * @returns {boolean} False when it isn't for the media viewer: no unrolled thread, or media
   *   bsky.app shows itself. True for a post without media, which there is nothing to show for.
   */
  openThreadMedia(item) {
    const media = this.threadMediaForItem(item);
    if (!media) return false;
    const postIndex = this.config.get('unrolledPostSelection') ? this._threadIndex : null;
    const start = firstMediaOf(media, postIndex);
    const nativeFirst = !$(item).find('.proactive-unroll-root').length;
    if (start < 0) return !(nativeFirst && !postIndex);
    if (nativeFirst && nativeViewerCovers(media, start)) return false;
    this.showMediaViewer(media, start);
    return true;
  }

  /**
   * Show the media of an unrolled thread from the image clicked in it. (A video's link goes to
   * its post, which plays it, and a link card to its page.)
   * @param {Element} target - What was clicked
   * @returns {boolean} False when it isn't a thread's own media, or bsky.app shows it itself
   */
  openThreadMediaAt(target) {
    const rendered = target.closest('a.sidecar-embed-image');
    const native = rendered ? null : this.nativeImageAt(target);
    if (!rendered && !native) return false;
    const item = target.closest('.item');
    const media = this.threadMediaForItem(item);
    if (!media) return false;

    if (native) {
      const key = imageKeyOfUrl(native.src);
      const start = media.findIndex(
        (entry) =>
          entry.kind === 'image' && entry.postIndex === 0 && key && imageKeyOfUrl(entry.thumb) === key
      );
      if (start < 0 || nativeViewerCovers(media, start)) return false;
      this.showMediaViewer(media, start);
      return true;
    }

    const post = rendered.closest('.unrolled-reply, .proactive-unroll-root');
    if (!post) return false;
    const postIndex = post.matches('.proactive-unroll-root')
      ? 0
      : [...item.querySelectorAll('.unrolled-reply')].indexOf(post) + 1;
    const first = firstMediaOf(media, postIndex);
    if (first < 0) return false;
    const imageIndex = [...post.querySelectorAll('a.sidecar-embed-image')].indexOf(rendered);
    this.showMediaViewer(media, first + imageIndex);
    return true;
  }

  /** bsky.app's post image a click landed on (the image, or the button around it), or null. */
  nativeImageAt(target) {
    const selector = "img[src*='/img/feed_thumbnail/']";
    if (target.closest(RENDERED_IN_ITEM_SELECTOR)) return null;
    if (target.matches(selector)) return target;
    return target.closest('button, [role="button"]')?.querySelector(selector) ?? null;
  }

  showMediaViewer(media, index) {
    this.mediaViewer ??= new MediaViewer();
    this.mediaViewer.show(media, index);
  }

  /**
   * Hide the thread context panel when viewing media
   */
  hideThreadContextForMedia() {
    if (this.isFixedSidecar()) {
      const panel = $('#fixed-sidecar-panel');
      // A panel hidden with `t` is left alone: hiding it here too would leave the inline
      // display: none behind (nothing restores a panel that wasn't showing), and `t` couldn't
      // bring it back
      if (panel.length && panel.hasClass('visible')) {
        this._sidecarWasVisibleBeforeMedia = true;
        // Force hide with !important inline style
        panel[0].style.setProperty('display', 'none', 'important');
      }
    } else {
      // Inline sidecar mode
      const sidecar = $(this.selectedItem).parent().find('.sidecar-replies');
      if (sidecar.length && sidecar.is(':visible')) {
        this._sidecarWasVisibleBeforeMedia = true;
        sidecar.hide();
      }
    }
  }

  /**
   * Restore the thread context panel after media is closed
   */
  restoreThreadContextAfterMedia() {
    if (this._sidecarWasVisibleBeforeMedia) {
      this._sidecarWasVisibleBeforeMedia = false;
      if (this.isFixedSidecar()) {
        // Remove the inline display style and let the visible class control it
        const panel = $('#fixed-sidecar-panel')[0];
        if (panel) {
          panel.style.removeProperty('display');
        }
      } else {
        // Inline sidecar mode
        const sidecar = $(this.selectedItem).parent().find('.sidecar-replies');
        sidecar.show();
      }
    }
  }

  /**
   * Hide the sidecar while bsky.app's media lightbox is open, and bring it back when it
   * closes, however it was opened (`m`, a click on a post's image, Enter on a focused one) or
   * closed (Escape, its close button, a click on the backdrop). Watching for the lightbox
   * itself rather than the events that open and close it: a click inside the open lightbox
   * (its image, its options menu) leaves it open.
   */
  watchMediaLightbox() {
    this._mediaLightboxOpen = false;
    this.mediaLightboxObserver = new MutationObserver(() => this.syncMediaLightbox());
    this.mediaLightboxObserver.observe(document.body, { childList: true, subtree: true });
  }

  stopWatchingMediaLightbox() {
    if (this.mediaLightboxObserver) {
      this.mediaLightboxObserver.disconnect();
      this.mediaLightboxObserver = null;
    }
    // Don't leave the sidecar hidden for the next page
    if (this._mediaLightboxOpen) {
      this._mediaLightboxOpen = false;
      this.restoreThreadContextAfterMedia();
    }
  }

  syncMediaLightbox() {
    // Cheap when no modal dialog is open, which is nearly always
    const open = Array.from(document.querySelectorAll(MODAL_DIALOG_SELECTOR)).some(isMediaLightbox);
    if (open === this._mediaLightboxOpen) return;
    this._mediaLightboxOpen = open;
    if (open) {
      this.hideThreadContextForMedia();
    } else {
      this.restoreThreadContextAfterMedia();
    }
  }

  /**
   * Reply to a sidecar reply: remember it as pending, then open its post page (as `o`
   * does). The post page opens the reply dialog once the post has loaded. When the reply
   * is this post page's own post, the link wouldn't navigate, so reply in place.
   * onLeave runs once the sidecar is no longer needed: after following the link (a
   * detached link can't navigate), or before replying in place.
   * Returns false, doing nothing, when the reply has no post link.
   * @param {jQuery|HTMLElement} reply - The .sidecar-post element
   * @param {Function} [onLeave]
   * @returns {boolean}
   */
  openReplyForSidecarReply(reply, onLeave) {
    return this.openComposerForRenderedPost(reply, 'reply', onLeave);
  }

  /**
   * Reply to or quote a post the script rendered (a sidecar reply, an unrolled post), as
   * openReplyForSidecarReply does for a reply: the post's page opens bsky.app's reply dialog, or
   * its repost menu's Quote post, once the post has loaded.
   * @param {jQuery|HTMLElement} post - The rendered post (with its footer's timestamp link)
   * @param {'reply'|'quote'} kind
   * @param {Function} [onLeave]
   * @returns {boolean} False, doing nothing, when the post has no post link
   */
  openComposerForRenderedPost(post, kind, onLeave) {
    const found = renderedPostLink($(post)[0]);
    if (!found) return false;
    const { link, path: linkPath, postId } = found;
    // Following a link to the page already open doesn't navigate
    const samePath = (path) => path.replace(/\/+$/, '');
    if (postId && samePath(linkPath) === samePath(window.location.pathname)) {
      const pagePost = $(this.items)
        .get()
        .find((item) => this.postIdForItem(item) === postId);
      if (pagePost) {
        onLeave?.();
        if (kind === 'quote') {
          this.openQuoteDialog(pagePost);
        } else {
          this.openReplyDialog(pagePost);
        }
        return true;
      }
    }
    if (postId) rememberPendingComposer(kind, postId);
    // An unrolled post is inside a bsky.app item, which would open its own post on the click
    if (this.items && $(link).closest(this.items).length) {
      link.addEventListener('click', (event) => event.stopPropagation(), { once: true });
    }
    link.click();
    onLeave?.();
    return true;
  }

  openReplyDialog(item) {
    const button = $(item).find("button[aria-label^='Reply']");
    if (button.length) {
      const wasVisible = this.isElementInViewport(button[0]);
      button.focus();
      button.click();
      if (!wasVisible) {
        this.showActionFeedback(button[0]);
      }
    }
  }

  /**
   * Quote a bsky.app post: its repost menu's Quote post item.
   * @param {jQuery|HTMLElement} item
   * @returns {Promise<boolean>} Whether the quote dialog was asked for
   */
  openQuoteDialog(item) {
    return quoteNativePost($(item)[0]);
  }

  /**
   * The focused post the script rendered, for keys that act on it rather than the item: the
   * focused sidecar reply while the sidecar shows it, else the focused unrolled post (same
   * order as handleLikeAction). Null when the item's own post is the target.
   * @returns {jQuery|null}
   */
  renderedPostTarget() {
    if (
      this.config.get('showReplySidecar') &&
      this.replyIndex != null &&
      this.selectedReply.is(':visible')
    ) {
      return this.selectedReply;
    }
    if (this.isRenderedThreadPostSelected()) return this.selectedPost;
    return null;
  }

  /**
   * Open the repost menu (Repost / Undo repost, Quote post) of a rendered post's footer, for `p`
   * on a focused sidecar reply or unrolled post. Escape hands the keyboard back to where it is.
   * @param {jQuery|HTMLElement} post - The rendered post
   * @returns {boolean} False, doing nothing, when the post has no repost button
   */
  openRepostMenuForRenderedPost(post) {
    const button = $(post).find('button.sidecar-action[data-action="repost"]')[0];
    if (!button) return false;
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return openSidecarRepostMenu(button, { returnFocus: document.activeElement });
  }

  /**
   * What the footer buttons (src/sidecarActions.js) need from the page: bsky.app's own copy of
   * a post, and the reply and quote dialogs. The same object for as long as the handler lives.
   */
  sidecarActionsHost() {
    if (!this._sidecarActionsHost) {
      this._sidecarActionsHost = {
        nativePostFor: (uri) => this.nativePostForUri(uri),
        postIdForNative: (element) => this.postIdForNativeElement(element),
        compose: (kind, post) => this.composeForRenderedPost(kind, post),
        openMediaAt: (target) => this.openThreadMediaAt(target),
      };
    }
    return this._sidecarActionsHost;
  }

  /**
   * A footer's reply button or its repost menu's Quote post: as `r` on the post (for a quote,
   * bsky.app's Quote post on the post's page), closing the post view first when the footer is
   * in it.
   * @param {'reply'|'quote'} kind
   * @param {HTMLElement} post - The rendered post the footer belongs to
   * @returns {boolean}
   */
  composeForRenderedPost(kind, post) {
    const modal = this.postViewModal;
    const onLeave =
      modal?.visible && modal.modalEl?.contains(post) ? () => modal.leaveForComposer() : undefined;
    return this.openComposerForRenderedPost(post, kind, onLeave);
  }

  /**
   * The post id of the item's own bsky.app post: as postIdForItem, but skipping the script's
   * renderings inside it (an unrolled thread's root and posts link to other posts, while
   * bsky.app's buttons in the item belong to its own post).
   * @param {jQuery|HTMLElement} item
   * @returns {string|null}
   */
  nativePostIdForItem(item) {
    const el = $(item)[0];
    if (!el) return null;
    const link = [...el.querySelectorAll("a[href*='/post/']")].find(
      (a) => !a.closest(RENDERED_IN_ITEM_SELECTOR)
    );
    // A thread page's own post may have no link to itself (no likes or reposts to list)
    return link ? extractPostIdFromUrl(link.getAttribute('href')) : this.postIdFromUrl() || null;
  }

  /**
   * bsky.app's own element for a post, if this page shows it: the item whose own post it is,
   * with bsky.app's buttons.
   * @param {string} uri - The post's AT URI
   * @returns {HTMLElement|null}
   */
  nativePostForUri(uri) {
    const postId = postIdOfUri(uri);
    if (!postId || !this.items) return null;
    return (
      $(this.items)
        .get()
        .find(
          (item) =>
            item.isConnected &&
            item.querySelector(NATIVE_LIKE_SELECTOR) &&
            this.nativePostIdForItem(item) === postId
        ) || null
    );
  }

  /**
   * The post id of the item a bsky.app element (one of its buttons) is in, or null outside
   * this page's items (e.g. a copy in the post view).
   * @param {HTMLElement} element
   * @returns {string|null}
   */
  postIdForNativeElement(element) {
    const item = this.items
      ? $(this.items)
          .get()
          .find((el) => el.contains(element))
      : null;
    return item ? this.nativePostIdForItem(item) : null;
  }

  handleLikeAction(item) {
    if (this.config.get('showReplySidecar') && this.replyIndex != null) {
      this.likePost(this.selectedReply);
    } else if (this.isRenderedThreadPostSelected()) {
      this.likePost(this.selectedPost);
    } else {
      const button = $(item).find("button[data-testid='likeBtn']");
      if (button.length) {
        const wasVisible = this.isElementInViewport(button[0]);
        button.click();
        if (!wasVisible) {
          // Show feedback after click so the icon reflects the new state
          setTimeout(() => this.showActionFeedback(button[0]), 50);
        }
      }
    }
  }

  openRepostMenu(item) {
    const button = $(item).find("button[aria-label^='Repost']");
    if (button.length) {
      const wasVisible = this.isElementInViewport(button[0]);
      button.click();
      if (!wasVisible) {
        // Wait for menu to appear and show it at bottom of screen
        this.waitForRepostMenu();
      }
    }
  }

  /**
   * Wait for repost menu to appear and show feedback
   */
  waitForRepostMenu() {
    let attempts = 0;
    const maxAttempts = 20;
    const checkInterval = setInterval(() => {
      attempts++;
      // Try to find the menu by looking for menu items with Repost/Quote text
      // Use same selector pattern as repostImmediately
      const repostItem = $("div[aria-label^='Repost'][role='menuitem']");
      const quoteItem = $("div[aria-label^='Quote'][role='menuitem']");
      if (repostItem.length || quoteItem.length) {
        clearInterval(checkInterval);
        // Create a simple menu with the found items
        this.showRepostMenuFeedback(repostItem, quoteItem);
      } else if (attempts >= maxAttempts) {
        clearInterval(checkInterval);
      }
    }, 50);
  }

  /**
   * Show repost menu options at the bottom of the screen
   */
  showRepostMenuFeedback(repostItem, quoteItem) {
    // Remove any existing feedback
    $('.bsky-nav-menu-feedback').remove();

    const $feedback = $('<div class="bsky-nav-menu-feedback"></div>');
    const $menu = $('<div class="bsky-nav-menu-feedback-menu"></div>');
    const items = [];
    let selectedIndex = 0;
    let cleanedUp = false;

    // Watch for Bluesky's native menu to be removed from DOM
    let menuObserver = null;
    const originalMenuItem = repostItem.length ? repostItem[0] : quoteItem[0];

    // Define handlers first so they can reference each other
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      if (menuObserver) menuObserver.disconnect();
      $(document).off('click.repostMenuFeedback');
      $(document).off('keydown.repostMenuFeedback');
      $feedback.removeClass('visible');
      setTimeout(() => $feedback.remove(), 200);
    };

    // Observe when Bluesky's menu is removed (after selection)
    if (originalMenuItem) {
      menuObserver = new MutationObserver(() => {
        if (!document.contains(originalMenuItem)) {
          cleanup();
        }
      });
      menuObserver.observe(document.body, { childList: true, subtree: true });
    }

    const closeHandler = (e) => {
      if (!$(e.target).closest('.bsky-nav-menu-feedback-menu').length) {
        cleanup();
      }
    };

    const keyHandler = (e) => {
      switch (e.key) {
        case 'ArrowDown':
        case 'j':
          e.preventDefault();
          e.stopPropagation();
          selectedIndex = (selectedIndex + 1) % items.length;
          updateSelection();
          break;
        case 'ArrowUp':
        case 'k':
          e.preventDefault();
          e.stopPropagation();
          selectedIndex = (selectedIndex - 1 + items.length) % items.length;
          updateSelection();
          break;
        case 'Enter':
          e.preventDefault();
          e.stopPropagation();
          items[selectedIndex].original.click();
          cleanup();
          break;
        case 'Escape':
          e.preventDefault();
          e.stopPropagation();
          cleanup();
          break;
      }
    };

    const updateSelection = () => {
      items.forEach((item, i) => {
        item.$el.toggleClass('bsky-nav-menu-item-selected', i === selectedIndex);
      });
    };

    // Build menu items
    if (repostItem.length) {
      const $repost = repostItem.clone();
      $repost.attr('data-index', items.length);
      $repost.on('click', () => {
        repostItem.click();
        // MutationObserver will cleanup when Bluesky's menu is removed
      });
      $menu.append($repost);
      items.push({ $el: $repost, original: repostItem });
    }

    if (quoteItem.length) {
      const $quote = quoteItem.clone();
      $quote.attr('data-index', items.length);
      $quote.on('click', () => {
        quoteItem.click();
        // MutationObserver will cleanup when Bluesky's menu is removed
      });
      $menu.append($quote);
      items.push({ $el: $quote, original: quoteItem });
    }

    $feedback.append($menu);
    $('body').append($feedback);

    updateSelection();

    // Use namespaced events for cleaner removal
    setTimeout(() => {
      $(document).on('click.repostMenuFeedback', closeHandler);
      $(document).on('keydown.repostMenuFeedback', keyHandler);
    }, 10);

    // Trigger animation
    requestAnimationFrame(() => {
      $feedback.addClass('visible');
    });
  }

  repostImmediately(item) {
    const button = $(item).find("button[aria-label^='Repost']");
    if (button.length) {
      const wasVisible = this.isElementInViewport(button[0]);
      button.click();
      setTimeout(() => {
        $("div[aria-label^='Repost'][role='menuitem']").click();
        if (!wasVisible) {
          // Show feedback after repost completes so icon reflects new state
          setTimeout(() => this.showActionFeedback(button[0]), 50);
        }
      }, constants.REPOST_MENU_DELAY);
    }
  }

  savePost(item) {
    const button = $(item).find("button[data-testid='postBookmarkBtn']");
    if (button.length) {
      const wasVisible = this.isElementInViewport(button[0]);
      button.click();
      if (!wasVisible) {
        setTimeout(() => this.showActionFeedback(button[0]), 50);
      }
    }
  }

  openShareMenu(item) {
    const button = $(item).find("button[data-testid='postShareBtn']");
    if (button.length) {
      const wasVisible = this.isElementInViewport(button[0]);
      button.click();
      if (!wasVisible) {
        this.showActionFeedback(button[0]);
      }
    }
  }

  /**
   * Check if an element is visible in the viewport
   * @param {HTMLElement} element - The element to check
   * @returns {boolean} True if element is at least partially visible
   */
  isElementInViewport(element) {
    if (!element) return false;
    const rect = element.getBoundingClientRect();

    // Account for status bar at the bottom
    const effectiveViewportHeight = window.innerHeight - this.getStatusBarHeight();

    return (
      rect.top < effectiveViewportHeight &&
      rect.bottom > 0 &&
      rect.left < window.innerWidth &&
      rect.right > 0
    );
  }

  /**
   * Show a brief visual feedback indicator using the actual button icon
   * @param {HTMLElement} button - The button element containing the icon
   */
  showActionFeedback(button) {
    // Remove any existing feedback
    $('.bsky-nav-action-feedback').remove();

    // Clone the SVG icon from the button
    const svg = $(button).find('svg').first();
    if (!svg.length) return;

    const svgClone = svg.clone();
    // Make the icon larger for visibility
    svgClone.attr('width', '32').attr('height', '32');

    const $feedback = $('<div class="bsky-nav-action-feedback"></div>');
    $feedback.append(svgClone);

    $('body').append($feedback);

    // Trigger animation
    requestAnimationFrame(() => {
      $feedback.addClass('visible');
    });

    // Remove after animation
    setTimeout(() => {
      $feedback.removeClass('visible');
      setTimeout(() => $feedback.remove(), 300);
    }, 800);
  }

  switchToTab(tabIndex) {
    const tabs = $("div[role='tablist'] > div > div > div").filter(':visible');
    if (tabs[tabIndex]) {
      tabs[tabIndex].click();
    }
  }

  toggleFocus() {
    if (this.replyIndex == null) {
      this.replyIndex = 0;
    } else {
      this.replyIndex = null;
    }
  }

  /**
   * With "Fit posts to screen" on, scroll inside a capped post before moving on.
   * Returns true if the key was consumed, false once the post is at its end.
   */
  scrollInsideItem(el, direction) {
    if (!el || !document.body.classList.contains(FIT_BODY_CLASS)) return false;
    el = this.getFitScroller(el);
    if (!(el.scrollHeight > el.clientHeight + 1)) return false;
    const max = el.scrollHeight - el.clientHeight;
    const remaining = direction > 0 ? max - el.scrollTop : el.scrollTop;
    if (remaining <= FIT_SCROLL_SLACK) return false;
    const step = Math.min(el.clientHeight * 0.5, remaining + 10);
    el.scrollTo({
      top: el.scrollTop + direction * step,
      behavior: this.config.get('enableSmoothScrolling') ? 'smooth' : 'instant',
    });
    return true;
  }

  /**
   * The element that scrolls inside a post: the post itself when it is capped, else the
   * capped container of an unrolled thread (the CSS un-caps the item in that case).
   */
  getFitScroller(el) {
    if (el.scrollHeight > el.clientHeight + 1) return el;
    return el.querySelector('.bsky-nav-unroll-scroll') || el;
  }

  /**
   * After moving to another post, start at its top (moving down) or bottom (moving up).
   */
  resetItemInnerScroll(el, direction) {
    if (!el || !document.body.classList.contains(FIT_BODY_CLASS)) return;
    el = this.getFitScroller(el);
    el.scrollTop = direction > 0 ? 0 : el.scrollHeight;
  }

  /**
   * Remember that the just-selected post was entered with j (1) or k (-1), so if it is
   * an unrolled thread, unrollThread() selects the post at that end. Any other selection
   * clears it (_onMainItemSelected).
   */
  markThreadEntry(direction) {
    const item = this.selectedItem?.[0];
    this._threadEntry = item ? { item, direction } : null;
  }

  /**
   * Whether a post of this.items is on the page: still in the document, not hidden by the
   * script (.filtered) and laid out. this.items can hold posts that aren't until the next load
   * rebuilds it: ones hidden after it was built (text-filter enforcement, a proactive unroll's
   * duplicates) or removed by bsky.app. Such a post has an all-zero box, so moving to it scrolls
   * the page up to "show" it, and every press after that scrolls up again.
   */
  isItemOnPage(item) {
    return (
      !!item &&
      item.isConnected &&
      !item.classList.contains('filtered') &&
      item.getClientRects().length > 0
    );
  }

  /**
   * The index of the nearest post on the page after (direction 1) or before (-1) index `from`,
   * or -1 if there is none.
   */
  indexOnPageFrom(from, direction) {
    for (let i = from + direction; i >= 0 && i < this.items.length; i += direction) {
      if (this.isItemOnPage(this.items[i])) return i;
    }
    return -1;
  }

  jumpToPrev(mark) {
    const before = this.index;
    this.setIndex(this.indexOnPageFrom(this.index, -1), mark, true);
    if (this.index !== before) {
      this.resetItemInnerScroll(this.selectedItem?.[0], -1);
      this.markThreadEntry(-1);
    }
    return true;
  }

  jumpToNext(mark) {
    if (this.index < this.items.length) {
      const next = this.indexOnPageFrom(this.index, 1);
      if (next < 0) {
        // At the last post on the page - just mark as read if requested (can't advance)
        if (mark) {
          this.markItemRead(this.index, true);
        }
      } else {
        const before = this.index;
        this.setIndex(next, mark, true);
        if (this.index !== before) {
          this.resetItemInnerScroll(this.selectedItem?.[0], 1);
          this.markThreadEntry(1);
        }
      }
    } else {
      const next = $(this.selectedItem).parent().parent().parent().next();
      if (next && $.trim(next.text()) == 'Continue thread...') {
        this.loadPageObserver = waitForElement(
          this.THREAD_PAGE_SELECTOR,
          this.handleNewThreadPage
        );
        $(next).find('div').click();
      }
    }
    return true;
  }

  jumpByPage(direction) {
    // Calculate how many items fit in the viewport
    const viewportHeight = window.innerHeight;
    const currentItem = this.selectedItem;
    if (!currentItem) return false;

    const itemHeight = $(currentItem).outerHeight(true) || 200;
    const itemsPerPage = Math.max(1, Math.floor(viewportHeight / itemHeight) - 1);

    // Calculate new index
    const newIndex = Math.max(0, Math.min(this.items.length - 1, this.index + direction * itemsPerPage));

    if (newIndex !== this.index) {
      this.setIndex(newIndex, false, true);
      return true;
    }
    return false;
  }

  jumpSidecarByPage(direction) {
    const replies = this.getSidecarReplies();
    if (!replies.length) return false;

    // Get the sidecar container height
    const sidecar = this.getSidecarContainer();
    const sidecarHeight = sidecar.height() || window.innerHeight;

    // Get the height of a reply item
    const currentReply = replies.eq(this.replyIndex);
    const replyHeight = currentReply.outerHeight(true) || 100;
    const repliesPerPage = Math.max(1, Math.floor(sidecarHeight / replyHeight) - 1);

    // Calculate new index
    const newIndex = Math.max(0, Math.min(replies.length - 1, this.replyIndex + direction * repliesPerPage));

    if (newIndex !== this.replyIndex) {
      this.replyIndex = newIndex;
      return true;
    }
    return false;
  }

  jumpToNextUnseenItem(mark) {
    let i;
    for (i = this.index + 1; i < this.items.length - 1; i++) {
      const postId = this.postIdForItem(this.items[i]);
      if (!this.state.seen[postId]) {
        break;
      }
    }
    this.setIndex(i, mark);
    this.updateItems();
  }

  /**
   * Mark the entire current thread (main post + unrolled replies) as read
   * and advance to the next or previous thread
   * @param {number} direction - 1 for next, -1 for previous
   */
  markThreadReadAndAdvance(direction) {
    // Capture current index before any operations that might affect it
    const startIndex = this.index;

    // Mark the main post as read
    const mainItem = this.items[startIndex];
    const mainPostId = this.postIdForItem(mainItem);
    this.batchSeenUpdates(() => {
      if (mainPostId) {
        this.markPostRead(mainPostId, true);
        this.markPrehiddenRepliesRead(mainPostId);
        this.applyItemStyle(mainItem, false);
      }

      // Mark all unrolled replies as read
      if (this.unrolledReplies.length) {
        this.unrolledReplies.each((i, reply) => {
          const replyPostId = this.postIdForItem(reply);
          if (replyPostId) {
            this.markPostRead(replyPostId, true);
          }
          $(reply).addClass('item-read').removeClass('item-unread');
        });
      }
    });

    // Reset thread navigation state
    this.threadIndex = null;

    // Calculate target index from captured start index
    const targetIndex = startIndex + direction;

    // Navigate to target if in bounds
    if (targetIndex >= 0 && targetIndex < this.items.length) {
      // Navigate without auto-scroll
      this.setIndex(targetIndex, false, false);

      // Scroll to align top of new post with top of visible area (below toolbar)
      const el = this.selectedItem[0];
      if (el) {
        const rect = el.getBoundingClientRect();
        const toolbarHeight = this.getToolbarHeight();
        const scrollAmount = rect.top - toolbarHeight;
        this.ignoreMouseMovement = true;
        window.scrollBy({
          top: scrollAmount,
          behavior: this.config.get('enableSmoothScrolling') ? 'smooth' : 'instant',
        });
        setTimeout(() => {
          this.ignoreMouseMovement = false;
        }, 500);
      }
    }

    this.updateInfoIndicator();
  }

  jumpToPost(postId, skipScroll = false) {
    for (const [i, item] of $(this.items).get().entries()) {
      const other = this.postIdForItem(item);
      if (postId == other) {
        this.setIndex(i);
        if (!skipScroll) {
          this.updateItems();
        }
        return true;
      }
    }
    return false;
  }

  // ===========================================================================
  // Item Actions (like, screenshot, mark read, video)
  // ===========================================================================

  async likePost(post) {
    // A post the script rendered has a like button that likes through the API and keeps every
    // copy of the post in step
    const likeButton = $(post).find('button.sidecar-action[data-action="like"]')[0];
    if (likeButton) {
      await toggleSidecarAction(likeButton);
      return;
    }
    try {
      const postUrl = this.urlForItem(post);
      if (!postUrl) {
        console.error('Failed to get post URL for like action', post);
        return;
      }
      const uri = await this.api.getAtprotoUri(postUrl);
      const thread = await this.api.getThread(uri);
      const { likeCount, viewer, cid } = thread.post;
      const isLiked = !!viewer.like;

      if (isLiked) {
        await this.api.agent.deleteLike(viewer.like);
      } else {
        await this.api.agent.like(uri, cid);
      }

      this.updateLikeUI(post, likeCount, isLiked);
    } catch (error) {
      console.error('Failed to toggle like:', error);
    }
  }

  updateLikeUI(post, currentLikeCount, wasLiked) {
    const newCount = wasLiked ? currentLikeCount - 1 : currentLikeCount + 1;
    const svgIndex = wasLiked ? 0 : 1;
    const likeButton = $(post).find('.sidecar-like-button');

    likeButton.html(constants.SIDECAR_SVG_LIKE[svgIndex]);
    $(post).find('.sidecar-count-label-likes').html(Math.max(0, newCount));

    // Visual feedback animation
    const animDuration = getAnimationDuration(300, this.config);
    if (animDuration > 0) {
      likeButton.addClass(wasLiked ? 'like-animation-unlike' : 'like-animation-like');
      setTimeout(() => {
        likeButton.removeClass('like-animation-like like-animation-unlike');
      }, animDuration);
    }

    // Screen reader announcement
    const action = wasLiked ? 'unliked' : 'liked';
    announceToScreenReader(`Post ${action}. ${newCount} ${newCount === 1 ? 'like' : 'likes'}.`);
  }

  /**
   * Copy one post of an item as an image (c / C). An item with an unrolled thread holds the
   * thread's later posts too: copy the unrolled post selected in it (j/k with unrolled-post
   * selection), else the item with its unrolled posts hidden. Alt+c copies the whole thread.
   */
  capturePostScreenshot(item, options = {}) {
    const unrolled = item ? [...item.querySelectorAll('.unrolled-replies')] : [];
    if (!unrolled.length) return this.captureScreenshot(item, options);
    const post = this.selectedPost[0];
    if (post && item.contains(post) && post.matches('.unrolled-reply, .proactive-unroll-root')) {
      const divider = [...post.querySelectorAll('.unrolled-divider')];
      return this.captureScreenshot(post, { ...options, hide: divider });
    }
    return this.captureScreenshot(item, { ...options, hide: unrolled });
  }

  /**
   * Copy an element as an image. Captures run one at a time: each changes the page while it runs
   * and puts it back after, so an overlapping one would be drawn half changed (e.g. cut off at
   * the fit-to-screen height). Asking again for one that is still to finish adds nothing.
   */
  captureScreenshot(item, options = {}) {
    this._captures ??= [];
    const clean = Boolean(options.clean);
    const same = this._captures.find((c) => c.item === item && c.clean === clean);
    if (same) return same.done;
    const previous = this._captures.at(-1)?.done;
    const capture = { item, clean };
    capture.done = (async () => {
      try {
        await previous?.catch(() => {});
        await this.renderScreenshot(item, options);
      } finally {
        this._captures = this._captures.filter((c) => c !== capture);
      }
    })();
    this._captures.push(capture);
    return capture.done;
  }

  async renderScreenshot(item, options = {}) {
    const { clean = false, pixelRatio = constants.CAPTURE_PIXEL_RATIO, hide = [] } = options;
    // No open footer menu in the image
    closeSidecarRepostMenu();
    // Lift the fit-to-screen caps so the whole post is captured
    item.classList.add(FIT_CAPTURE_CLASS);
    // Leave out the parts the caller doesn't want in the image (e.g. an unrolled thread's posts)
    const hidden = hide.map((el) => ({
      el,
      value: el.style.getPropertyValue('display'),
      priority: el.style.getPropertyPriority('display'),
    }));
    hide.forEach((el) => el.style.setProperty('display', 'none', 'important'));
    try {
      // Helper to fetch image as data URL using GM_xmlhttpRequest (bypasses CORS)
      const fetchImageAsDataUrl = (url) => {
        return new Promise((resolve) => {
          GM_xmlhttpRequest({
            method: 'GET',
            url: url,
            responseType: 'blob',
            onload: (response) => {
              if (response.status !== 200 || !response.response) {
                console.error('[bsky-nav] Bad response for:', url);
                resolve({ url, dataUrl: null });
                return;
              }
              const reader = new FileReader();
              reader.onloadend = () => {
                resolve({ url, dataUrl: reader.result });
              };
              reader.onerror = (err) => {
                console.error('[bsky-nav] FileReader error for:', url, err);
                resolve({ url, dataUrl: null });
              };
              reader.readAsDataURL(response.response);
            },
            onerror: (err) => {
              console.error('[bsky-nav] GM_xmlhttpRequest error for:', url, err);
              resolve({ url, dataUrl: null });
            }
          });
        });
      };

      // Collect all image URLs from the item
      const imageUrls = new Map(); // url -> dataUrl
      const urlsToFetch = new Set();

      // Find all img elements
      const images = item.querySelectorAll('img');
      images.forEach(img => {
        if (img.src && img.src.startsWith('http')) {
          urlsToFetch.add(img.src);
        }
        // Also check srcset
        if (img.srcset) {
          const srcsetUrls = img.srcset.split(',').map(s => s.trim().split(' ')[0]);
          srcsetUrls.forEach(url => {
            if (url.startsWith('http')) urlsToFetch.add(url);
          });
        }
      });

      // Find all elements with background-image (inline style)
      const bgDivs = item.querySelectorAll('[style*="background-image"]');
      bgDivs.forEach(div => {
        const style = div.getAttribute('style') || '';
        const match = style.match(/background-image:\s*url\(["']?([^"')]+)["']?\)/);
        if (match && match[1] && match[1].startsWith('http')) {
          urlsToFetch.add(match[1]);
        }
      });

      // Find elements with computed background-image (CSS classes)
      const allElements = item.querySelectorAll('*');
      allElements.forEach(el => {
        const computed = window.getComputedStyle(el);
        const bgImage = computed.backgroundImage;
        if (bgImage && bgImage !== 'none') {
          const match = bgImage.match(/url\(["']?([^"')]+)["']?\)/);
          if (match && match[1] && match[1].startsWith('http')) {
            urlsToFetch.add(match[1]);
          }
        }
      });

      // Fetch all images as data URLs (with timeout)
      const fetchPromises = Array.from(urlsToFetch).map(url => fetchImageAsDataUrl(url));
      const results = await Promise.race([
        Promise.all(fetchPromises),
        new Promise(resolve => setTimeout(() => resolve([]), 5000))
      ]);

      // Build URL -> dataUrl map
      results.forEach(({ url, dataUrl }) => {
        if (dataUrl) {
          imageUrls.set(url, dataUrl);
        }
      });

      // Helper to find data URL for any URL variant
      const findDataUrl = (url) => {
        if (!url) return null;
        if (imageUrls.has(url)) return imageUrls.get(url);
        const baseUrl = url.split('?')[0];
        for (const [key, val] of imageUrls) {
          if (key.split('?')[0] === baseUrl) return val;
          if (key.includes(baseUrl) || baseUrl.includes(key.split('?')[0])) return val;
        }
        return null;
      };

      // Store original values and modify the actual DOM
      const originalValues = [];

      // Replace img src with data URLs on original DOM
      const itemImages = item.querySelectorAll('img');
      itemImages.forEach(img => {
        const dataUrl = findDataUrl(img.src);
        if (dataUrl) {
          originalValues.push({ el: img, attr: 'src', value: img.src });
          img.src = dataUrl;
        }
      });

      // Replace background-image on original DOM
      const bgElements = item.querySelectorAll('*');
      bgElements.forEach(el => {
        const inlineStyle = el.getAttribute('style') || '';
        let match = inlineStyle.match(/background-image:\s*url\(["']?([^"')]+)["']?\)/);
        if (match && match[1]) {
          const dataUrl = findDataUrl(match[1]);
          if (dataUrl) {
            originalValues.push({ el, attr: 'style-bg', value: el.style.backgroundImage });
            el.style.backgroundImage = `url("${dataUrl}")`;
          }
        }
      });

      // Wait for browser to process DOM changes
      await new Promise(resolve => setTimeout(resolve, 100));

      // For clean mode, temporarily remove userscript styling and elements
      const userscriptClasses = [
        'item-selection-active', 'item-selection-inactive', 'item-selection-child-focused',
        'reply-selection-active', 'reply-selection-child-focused',
        'thread-selection-active', 'thread-selection-inactive',
        'item-read', 'item-unread', 'item', 'bsky-nav-ts-age'
      ];
      const ageAttr = 'data-bsky-nav-age-level';
      const removedAgeLevels = []; // Array of { el, value } pairs
      const removedClasses = []; // Array of { el, cls } pairs
      const shownItems = []; // Array of { el, value, priority } of inline opacities
      const hiddenElements = [];
      const unwrappedHighlights = [];
      if (clean) {
        // Remove userscript classes from the item and all descendants
        const allElements = [item, ...item.querySelectorAll('*')];
        allElements.forEach(el => {
          userscriptClasses.forEach(cls => {
            if (el.classList.contains(cls)) {
              removedClasses.push({ el, cls });
              el.classList.remove(cls);
              // Without the class, a quoted post falls back to the rule that hides the feed's
              // posts until they are sorted
              if (cls === 'item') {
                shownItems.push({
                  el,
                  value: el.style.getPropertyValue('opacity'),
                  priority: el.style.getPropertyPriority('opacity'),
                });
                el.style.setProperty('opacity', '1', 'important');
              }
            }
          });
          if (el.hasAttribute(ageAttr)) {
            removedAgeLevels.push({ el, value: el.getAttribute(ageAttr) });
            el.removeAttribute(ageAttr);
          }
        });

        // Temporarily unwrap highlight elements (rule-content-highlight, filter-highlight)
        const highlights = item.querySelectorAll('.rule-content-highlight, .filter-highlight');
        highlights.forEach(highlight => {
          const parent = highlight.parentNode;
          const textContent = highlight.textContent;
          const textNode = document.createTextNode(textContent);
          unwrappedHighlights.push({ highlight, textNode });
          parent.replaceChild(textNode, highlight);
        });

        // Remove author/reposter highlight inline styles
        // These are applied via inline styles, not classes
        const highlightStyleProps = ['background-color', 'border', 'border-radius', 'padding', 'box-shadow'];
        const styledElements = item.querySelectorAll('[style*="background-color"], [style*="box-shadow"], [style*="border"]');
        styledElements.forEach(el => {
          const savedStyles = {};
          let hasHighlightStyle = false;
          highlightStyleProps.forEach(prop => {
            const value = el.style.getPropertyValue(prop);
            if (value) {
              savedStyles[prop] = { value, priority: el.style.getPropertyPriority(prop) };
              hasHighlightStyle = true;
            }
          });
          if (hasHighlightStyle) {
            hiddenElements.push({ el, type: 'inline-styles', styles: savedStyles });
            highlightStyleProps.forEach(prop => el.style.removeProperty(prop));
          }
        });

        // Hide the post count banner
        const banner = item.querySelector('.item-banner');
        if (banner) {
          hiddenElements.push({ el: banner, display: banner.style.display });
          banner.style.display = 'none';
        }

        // Hide unrolled thread UI elements, and what names topics, muted ones too
        const unrollElements = item.querySelectorAll(`.unrolled-post-number, .unrolled-divider, .feed-map-segment-progress, ${TOPIC_SLOT_SELECTOR}, ${MUTED_LINE_SELECTOR}`);
        unrollElements.forEach(el => {
          hiddenElements.push({ el, display: el.style.display });
          el.style.display = 'none';
        });

        // Hide the fade gradient on truncated posts by removing the ::after
        // We do this by adding a temporary class that hides it
        const contentHider = item.querySelector('[data-testid="contentHider-post"]');
        if (contentHider) {
          contentHider.classList.add('bsky-nav-clean-capture');
        }

        // Force style recalculation and wait for images to settle
        void item.offsetHeight;
        await new Promise(resolve => setTimeout(resolve, 200));
      }

      // Wait for all images in the item to be fully loaded
      const allImages = item.querySelectorAll('img');
      await Promise.all(Array.from(allImages).map(img => {
        if (img.complete) return Promise.resolve();
        return new Promise(resolve => {
          img.onload = resolve;
          img.onerror = resolve;
          // Timeout fallback
          setTimeout(resolve, 1000);
        });
      }));

      // Hide action buttons during capture
      const actionButtons = item.querySelectorAll('[data-testid="repostBtn"], [data-testid="likeBtn"], [data-testid="replyBtn"], [data-testid="postDropdownBtn"]');
      const hiddenButtons = [];
      actionButtons.forEach(btn => {
        const container = btn.closest('div[style*="flex"]') || btn.parentElement;
        if (container && container.style.display !== 'none') {
          hiddenButtons.push({ el: container, display: container.style.display });
          container.style.display = 'none';
        }
      });

      // Test hook: let tests see what is about to be rendered
      if (typeof window.__bskyNavCaptureHook === 'function') {
        window.__bskyNavCaptureHook(item.outerHTML);
      }

      // Use html-to-image which handles modern CSS better than html2canvas
      const blob = await htmlToImage.toBlob(item, {
        backgroundColor: getThemeBackground(),
        pixelRatio,
        // The image is sized without the margin, which would push the bottom and right edges out
        style: { margin: '0' },
        skipFonts: true,  // Skip font processing to avoid issues
        filter: (node) => {
          // Skip script and style link elements
          if (node.tagName === 'SCRIPT') return false;
          if (node.tagName === 'LINK' && node.rel === 'stylesheet') return false;
          return true;
        },
      });

      // Restore action buttons
      hiddenButtons.forEach(({ el, display }) => {
        el.style.display = display;
      });

      // Restore userscript classes and elements if they were modified for clean mode
      if (clean) {
        // Restore classes to their respective elements
        removedClasses.forEach(({ el, cls }) => el.classList.add(cls));
        shownItems.forEach(({ el, value, priority }) => {
          if (value) el.style.setProperty('opacity', value, priority);
          else el.style.removeProperty('opacity');
        });
        removedAgeLevels.forEach(({ el, value }) => el.setAttribute(ageAttr, value));

        // Restore hidden elements and inline styles
        hiddenElements.forEach(item => {
          if (item.type === 'inline-styles') {
            // Restore saved inline styles
            Object.entries(item.styles).forEach(([prop, { value, priority }]) => {
              item.el.style.setProperty(prop, value, priority);
            });
          } else {
            // Restore display property
            item.el.style.display = item.display;
          }
        });

        // Restore highlight elements (in reverse order to maintain positions)
        // Swap each placeholder text node back out for its highlight; inserting
        // the highlight alongside the placeholder would duplicate the text.
        unwrappedHighlights.reverse().forEach(({ highlight, textNode }) => {
          if (textNode.parentNode) {
            textNode.parentNode.replaceChild(highlight, textNode);
          }
        });

        const contentHider = item.querySelector('[data-testid="contentHider-post"]');
        if (contentHider) {
          contentHider.classList.remove('bsky-nav-clean-capture');
        }
      }

      // Restore original values (for CDN URL workaround)
      originalValues.forEach(({ el, attr, value }) => {
        if (attr === 'src') {
          el.src = value;
        } else if (attr === 'style-bg') {
          el.style.backgroundImage = value;
        }
      });

      let clipboardSuccess = false;
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            'image/png': blob,
          }),
        ]);
        clipboardSuccess = true;
      } catch (clipboardErr) {
        console.warn('Clipboard write failed:', clipboardErr);
      }

      let notificationText;
      let variant;
      if (clipboardSuccess) {
        notificationText = clean ? 'Clean screenshot copied to clipboard!' : 'Screenshot copied to clipboard!';
        variant = 'success';
      } else {
        notificationText = clean ? 'Clean screenshot captured (clipboard unavailable)' : 'Screenshot captured (clipboard unavailable)';
        variant = 'warning';
      }

      const notification = $('<div>')
        .addClass(`bsky-nav-status-toast bsky-nav-status-toast-${variant}`)
        .text(notificationText);

      $('body').append(notification);
      setTimeout(() => notification.fadeOut(500, () => notification.remove()), 2000);
    } catch (err) {
      console.error('Failed to capture screenshot:', err);

      // Show error notification so user knows something went wrong
      const errorNotification = $('<div>')
        .addClass('bsky-nav-status-toast bsky-nav-status-toast-error')
        .text('Screenshot failed: ' + (err.message || 'Unknown error'));

      $('body').append(errorNotification);
      setTimeout(() => errorNotification.fadeOut(500, () => errorNotification.remove()), 3000);
    } finally {
      item.classList.remove(FIT_CAPTURE_CLASS);
      hidden.forEach(({ el, value, priority }) => {
        if (value) el.style.setProperty('display', value, priority);
        else el.style.removeProperty('display');
      });
    }
  }

  /**
   * The thread from the top of the author's self-reply chain the given thread's post is in:
   * walk up the parents while they are by the same author, and fetch the topmost one's thread
   * (parent nodes come without their replies). Returns the given thread when it is the top.
   */
  async getAuthorThreadTop(thread) {
    const authorDid = thread?.post?.author?.did;
    if (!authorDid) return thread;
    let top = thread;
    while (top.parent?.post?.author?.did === authorDid) {
      top = top.parent;
    }
    if (top === thread) return thread;
    // Parent nodes come without their replies. If the refetch finds nothing, the top node
    // itself will do: unrollThread fetches missing replies when its replyCount is set.
    return (await this.api.getThread(top.post.uri)) || top;
  }

  /**
   * Copy the author's whole thread (from the top of their self-reply chain, in reader-view
   * layout) as one image: the layout is rendered off-screen, captured, then removed.
   */
  async captureThreadScreenshot(item, { clean = false } = {}) {
    if (!item || this._threadCaptureBusy) return;
    closeSidecarRepostMenu();
    if (!this.api) {
      this.showThreadCaptureError(THREAD_CAPTURE_NEEDS_API);
      return;
    }
    this._threadCaptureBusy = true;
    const progress = $('<div>')
      .addClass('bsky-nav-status-toast')
      .text('Capturing thread…')
      .appendTo('body');
    let container;
    try {
      const thread = await this.getAuthorThreadTop(await this.getThreadForItem(item));
      if (!thread) throw new Error('Could not load thread');
      const posts = await this.api.unrollThread(thread);
      const authorName = thread.post.author.displayName || thread.post.author.handle;

      container = document.createElement('div');
      container.className = 'bsky-nav-thread-capture post-view-modal-reader-content';
      if (clean) container.classList.add('bsky-nav-clean-capture');
      container.style.fontSize = `${this.config.get('readerModeFontSize') || 16}px`;
      container.innerHTML = this.buildReaderContent(posts, authorName);
      // Off-screen images would otherwise wait to load until scrolled into view
      container.querySelectorAll('img[loading="lazy"]').forEach((img) => {
        img.loading = 'eager';
      });
      document.body.appendChild(container);

      const threadEl = container.querySelector('.reader-mode-thread');
      if (!threadEl) throw new Error('No posts found');
      threadEl.classList.add(CAPTURE_FRAME_CLASS);
      progress.remove();
      // The container is removed afterward, so the columns need no undoing
      const { pixelRatio } = await this.layOutCaptureColumns(threadEl);
      await this.captureScreenshot(threadEl, { clean, pixelRatio });
    } catch (err) {
      console.error('Failed to capture thread screenshot:', err);
      this.showThreadCaptureError('Screenshot failed: ' + (err.message || 'Unknown error'));
    } finally {
      this._threadCaptureBusy = false;
      progress.remove();
      container?.remove();
    }
  }

  showThreadCaptureError(message) {
    const errorNotification = $('<div>')
      .addClass('bsky-nav-status-toast bsky-nav-status-toast-error')
      .text(message);
    $('body').append(errorNotification);
    setTimeout(() => errorNotification.fadeOut(500, () => errorNotification.remove()), 3000);
  }

  async showPostViewModal(item) {
    const postElement = item[0];
    if (!postElement) {
      console.warn('showPostViewModal: no post element found');
      return;
    }

    // Check if this is an unrolled thread (has .unrolled-reply elements)
    const hasUnrolledThread = $(postElement).find('.unrolled-reply').length > 0;

    // Create modal instance if needed
    if (!this.postViewModal) {
      this.postViewModal = new PostViewModal(this.config, () => {
        // Callback when modal closes
        this.isPopupVisible = false;
        this.modalDrill = null;
      });
    }

    // Block feed keyboard handling while modal is open
    this.isPopupVisible = true;

    // Show modal immediately with loading state
    // Pass whether this is an unrolled thread to determine navigation selector
    // The post view keeps its own drill state, reset on every open
    const drill = { element: postElement, thread: null, stack: [] };
    this.modalDrill = drill;
    this.postViewModal.show(postElement, null, hasUnrolledThread, this.getModalDrillHooks());

    // Fetch thread data and update sidecar
    try {
      const thread = await this.getThreadForItem(postElement);
      if (thread) {
        drill.thread = thread;
        await this.renderModalLevel(drill);
      } else {
        this.postViewModal.updateSidecar('<div class="post-view-modal-error">Could not load replies</div>');
      }
    } catch (err) {
      console.error('Failed to load thread for post view modal:', err);
      this.postViewModal.updateSidecar('<div class="post-view-modal-error">Error loading replies</div>');
    }
  }

  async showReaderModeModal(item) {
    const postElement = item[0];
    if (!postElement) {
      console.warn('showReaderModeModal: no post element found');
      return;
    }

    // Create modal instance if needed
    if (!this.postViewModal) {
      this.postViewModal = new PostViewModal(this.config, () => {
        // Callback when modal closes
        this.isPopupVisible = false;
        this.modalDrill = null;
      });
    }

    // Block feed keyboard handling while modal is open
    this.isPopupVisible = true;

    // Show modal immediately with loading state
    this.postViewModal.showReaderMode(null, 'Reader View');
    this.postViewModal.onCapture = ({ clean, wholeThread }) =>
      wholeThread ? this.captureReaderThread(clean) : this.captureReaderPost(clean);

    if (!this.api) {
      this.postViewModal.updateReaderContent(
        `<div class="post-view-modal-error">${THREAD_CAPTURE_NEEDS_API}</div>`
      );
      return;
    }

    // Fetch thread data and build reader content
    try {
      // From the top of the author's self-reply chain, so a later post shows (and captures)
      // the whole chain
      const selected = await this.getThreadForItem(postElement);
      const thread = selected && (await this.getAuthorThreadTop(selected));
      if (thread) {
        // Get all posts in the thread by the same author (unrolled)
        const unrolledPosts = await this.api.unrollThread(thread);
        const authorName = thread.post.author.displayName || thread.post.author.handle;

        // Build the reader content HTML
        const readerHtml = this.buildReaderContent(unrolledPosts, authorName);
        this.postViewModal.updateReaderContent(readerHtml);
      } else {
        this.postViewModal.updateReaderContent('<div class="post-view-modal-error">Could not load thread</div>');
      }
    } catch (err) {
      console.error('Failed to load thread for reader mode:', err);
      this.postViewModal.updateReaderContent('<div class="post-view-modal-error">Error loading thread</div>');
    }
  }

  /**
   * The reader post nearest the top of the modal's scroll area: the first one whose middle is
   * at or below the top edge (reader view has no focused post).
   */
  getTopReaderPost(content) {
    const posts = Array.from(content.querySelectorAll('.reader-mode-post'));
    const top = content.getBoundingClientRect().top;
    return (
      posts.find((post) => {
        const rect = post.getBoundingClientRect();
        return rect.top + rect.height / 2 >= top;
      }) || posts[posts.length - 1]
    );
  }

  /**
   * Copy one reader-view post as an image (c / C in reader view): the post nearest the top of
   * the visible area, with the same frame as a thread capture.
   */
  async captureReaderPost(clean) {
    const content = this.postViewModal?.modalEl?.querySelector('.post-view-modal-reader-content');
    const postEl = content && this.getTopReaderPost(content);
    if (!postEl || this._threadCaptureBusy) return;
    if (!this.api) {
      this.showThreadCaptureError(THREAD_CAPTURE_NEEDS_API);
      return;
    }
    this._threadCaptureBusy = true;
    postEl.classList.add(CAPTURE_FRAME_CLASS);
    if (clean) content.classList.add('bsky-nav-clean-capture');
    try {
      await this.captureScreenshot(postEl, { clean });
    } finally {
      this._threadCaptureBusy = false;
      postEl.classList.remove(CAPTURE_FRAME_CLASS);
      content.classList.remove('bsky-nav-clean-capture');
    }
  }

  /**
   * Copy the reader view's whole thread as one image (Alt+c / Alt+C in reader view). Does nothing until
   * the thread has loaded. The thread gets the same frame as the thread-view capture.
   */
  async captureReaderThread(clean) {
    const content = this.postViewModal?.modalEl?.querySelector('.post-view-modal-reader-content');
    const threadEl = content?.querySelector('.reader-mode-thread');
    if (!threadEl || this._threadCaptureBusy) return;
    closeSidecarRepostMenu();
    if (!this.api) {
      this.showThreadCaptureError(THREAD_CAPTURE_NEEDS_API);
      return;
    }
    this._threadCaptureBusy = true;
    threadEl.classList.add(CAPTURE_FRAME_CLASS);
    // The clean numbering rules apply to descendants, so the class goes on the container
    if (clean) content.classList.add('bsky-nav-clean-capture');
    let restoreColumns = () => {};
    try {
      const layout = await this.layOutCaptureColumns(threadEl);
      restoreColumns = layout.restore;
      await this.captureScreenshot(threadEl, { clean, pixelRatio: layout.pixelRatio });
    } finally {
      this._threadCaptureBusy = false;
      restoreColumns();
      threadEl.classList.remove(CAPTURE_FRAME_CLASS);
      content.classList.remove('bsky-nav-clean-capture');
    }
  }

  /**
   * Wrap a captured thread's frame into columns when that brings the image closer to square
   * (one column, as it is, for short threads). Returns the pixel ratio to capture it at, lowered
   * if the image would exceed the canvas limits, and a function that undoes the columns.
   */
  async layOutCaptureColumns(frame) {
    // Measure with the photos loaded, so their height counts
    await Promise.all(
      Array.from(frame.querySelectorAll('img')).map((img) =>
        img.complete
          ? null
          : new Promise((resolve) => {
              img.addEventListener('load', resolve, { once: true });
              img.addEventListener('error', resolve, { once: true });
              setTimeout(resolve, 1000);
            })
      )
    );
    const columns = chooseCaptureColumns(frame.getBoundingClientRect().height);
    if (columns > 1) {
      frame.style.setProperty(CAPTURE_COLUMNS_PROPERTY, String(columns));
      frame.classList.add(CAPTURE_COLUMNS_CLASS);
    }
    const { width, height } = frame.getBoundingClientRect();
    return {
      pixelRatio: chooseCapturePixelRatio(width, height),
      restore: () => {
        frame.classList.remove(CAPTURE_COLUMNS_CLASS);
        frame.style.removeProperty(CAPTURE_COLUMNS_PROPERTY);
      },
    };
  }

  buildReaderContent(posts, authorName) {
    if (!posts || posts.length === 0) {
      return '<div class="post-view-modal-error">No posts found</div>';
    }

    let html = `<div class="reader-mode-thread">`;
    const totalPosts = posts.length;
    html += `<div class="reader-mode-author">Thread by ${this.escapeHtml(authorName)} (${totalPosts} post${totalPosts > 1 ? 's' : ''})</div>`;

    posts.forEach((post, index) => {
      const postNum = index + 1;
      const formattedPost = this.formatPostData(post);
      html += `
        <article class="reader-mode-post" data-post-index="${index}">
          <div class="reader-mode-post-number">${postNum}<span class="reader-mode-post-total">/${totalPosts}</span></div>
          <div class="reader-mode-post-content">
            ${this.bodyTemplate(formattedPost)}
          </div>
        </article>
      `;
    });

    html += `</div>`;
    return html;
  }

  escapeHtml(text) {
    return utils.escapeHtml(text);
  }

  markItemRead(index, isRead) {
    if (this.name == 'post' && !this.config.get('savePostState')) {
      return;
    }
    const mainItem = $(this.items)[index];
    // Thread position and unrolled replies belong to the *selected* item only. For any
    // other index (e.g. mark-read-on-scroll, 'A'), operate on the item at that index.
    const isSelected = index == this.index;
    const item =
      isSelected && this.threadIndex != null
        ? this.getPostForThreadIndex(this.threadIndex)
        : mainItem;
    const unrolledReplies = isSelected ? this.unrolledReplies : $();
    const postId = this.postIdForItem(item) || this.postIdForItem(mainItem);
    if (!postId) {
      console.warn('markItemRead: no postId found');
      return;
    }
    const markedRead = this.markPostRead(postId, isRead);
    const mainPostId = this.postIdForItem(mainItem);
    if (unrolledReplies.length) {
      $(item).addClass(markedRead ? 'item-read' : 'item-unread');
      $(item).removeClass(markedRead ? 'item-unread' : 'item-read');
      // Without unrolled-post selection the whole unrolled thread is read as one post
      if (markedRead && postId === mainPostId && !this.config.get('unrolledPostSelection')) {
        this.markPrehiddenRepliesRead(mainPostId);
      }
    } else {
      this.applyItemStyle(mainItem, isSelected);
      if (markedRead && postId === mainPostId) this.markPrehiddenRepliesRead(mainPostId);
    }
    if (unrolledReplies.length && unrolledReplies.get().every((r) => $(r).hasClass('item-read'))) {
      if (this.markPostRead(mainPostId, isRead)) this.markPrehiddenRepliesRead(mainPostId);
      this.applyItemStyle(this.items[index], index == this.index);
    }
    // When marking as unread, remove filtered class so item becomes visible again
    // But only if there's no active text filter - otherwise the filter rules should still apply
    // Nor does it bring back a post in a muted topic
    if (!markedRead && !this.state.filter && !this.isMutedNow(mainItem)) {
      $(mainItem).removeClass('filtered');
      $(mainItem).closest('.thread').removeClass('filtered');
    }
    this.updateInfoIndicator();
  }

  /** The tag for which a post is hidden now, as its topic is muted, or null (FeedItemHandler). */
  isMutedNow(_item) {
    return null;
  }

  /**
   * Mark read the feed items hidden up front as self-replies of the post `headPostId` (its
   * thread was read), so they don't come back as unread.
   */
  markPrehiddenRepliesRead(headPostId) {
    if (!headPostId || !this._prehiddenSelfReplies?.size) return;
    for (const [uri, headUri] of this._prehiddenSelfReplies) {
      if (headUri.split('/').pop() === headPostId) this.markPostRead(uri.split('/').pop(), true);
    }
  }

  /** An item's thread was unrolled into it (FeedItemHandler reconciles its hidden replies). */
  onSelfThreadUnrolled(_item, _unrolledPosts) {}

  /** Look up the feed's self-replies to hide up front (FeedItemHandler). */
  refreshSelfReplyPrehide() {}

  /**
   * Mark a post read or unread, or the other way round when isRead is left out, also in the
   * watched threads that list it. Its styling is up to the caller.
   * @returns {boolean} Whether it is now read
   */
  markPostRead(postId, isRead) {
    const markedRead = isRead == null ? !this.state.seen[postId] : !!isRead;
    const seen = this._seenBatch;
    if (!seen) {
      savePostsRead(this.state.stateManager, new Map([[postId, markedRead]]));
      return markedRead;
    }
    // Inside batchSeenUpdates() the batch's copy is mutated in place and persisted
    // once at the end, instead of copying the whole seen map on every call.
    const before = seen[postId];
    if (markedRead) {
      seen[postId] = new Date().toISOString();
    } else {
      // Delete the key entirely instead of setting to null
      // This ensures proper persistence and remote sync
      delete seen[postId];
    }
    if (seen[postId] !== before) this._seenBatchChanged = true;
    this._seenBatchMarks.set(postId, markedRead);
    return markedRead;
  }

  /**
   * Restyle this page's copies of posts that were marked elsewhere (in the notification bar).
   * Nothing is filtered: with hide-read on they go the next time the feed is, as any post read.
   * @param {string[]} postIds
   */
  restyleRead(postIds) {
    const ids = new Set(postIds);
    $(this.items).each((_, item) => {
      if (ids.has(this.postIdForItem(item))) this.applyReadStatus(item);
    });
    $('.unrolled-reply').each((_, reply) => {
      const postId = reply.dataset.unrolledPostId;
      if (!ids.has(postId)) return;
      const isRead = Boolean(this.state.seen[postId]);
      $(reply).toggleClass('item-read', isRead).toggleClass('item-unread', !isRead);
    });
    this.updateInfoIndicator();
  }

  /**
   * Run fn with markPostRead() calls batched: the seen map is copied once, mutated in
   * place (and exposed as state.seen so read styling sees each change immediately),
   * then persisted with a single updateState(), and watched threads are told once.
   */
  batchSeenUpdates(fn) {
    if (this._seenBatch) return fn(); // already batching
    const seen = { ...this.state.seen };
    this._seenBatch = seen;
    this._seenBatchChanged = false;
    const marks = new Map(); // post id -> whether it is now read
    this._seenBatchMarks = marks;
    this.state.seen = seen;
    try {
      return fn();
    } finally {
      this._seenBatch = null;
      this._seenBatchMarks = null;
      if (this._seenBatchChanged) {
        this.state.stateManager.updateState({ seen, lastUpdated: new Date().toISOString() });
      }
      notePostsRead(marks);
    }
  }

  markVisibleRead() {
    this.batchSeenUpdates(() => {
      $(this.items).each((i, _item) => {
        this.markItemRead(i, true);
      });
    });
  }

  playVideo(video) {
    video.dataset.allowPlay = 'true';
    video.play();
  }

  pauseVideo(video) {
    video.dataset.allowPlay = 'true';
    video.pause();
  }

  // ===========================================================================
  // Observer Setup
  // ===========================================================================

  setupIntersectionObservers() {
    this.intersectionObserver = new IntersectionObserver(this.onIntersection, {
      root: null,
      threshold: Array.from({ length: 101 }, (_, i) => i / 100),
    });
    this.setupIntersectionObserver();

    this.footerIntersectionObserver = new IntersectionObserver(this.onFooterIntersection, {
      root: null,
      threshold: Array.from({ length: 101 }, (_, i) => i / 100),
    });
  }

  setupIntersectionObserver() {
    if (this.intersectionObserver) {
      $(this.items).each((i, item) => {
        this.intersectionObserver.observe($(item)[0]);
      });
    }
  }

  setupItemObserver() {
    const safeSelector = `${this.selector}:not(.thread ${this.selector})`;
    this.observer = waitForElement(safeSelector, (element) => {
      this.onItemAdded(element);
      this.onItemRemoved(element);
    });
  }

  setupLoadNewerObserver() {
    // Replace (not stack) any observer from a previous activation / loadNewerItems()
    if (this.loadNewerObserver) this.loadNewerObserver.disconnect();
    // Use the simpler button selector instead of the complex indicator selector
    this.loadNewerObserver = waitForElement(constants.LOAD_NEW_BUTTON_SELECTOR, (button, observer) => {
      // Disconnect observer to prevent repeated firing
      if (observer) observer.disconnect();

      const btn = $(button)[0];
      if (this.loadNewerButton === btn) return;

      this.loadNewerButton = btn;

      $('img#loadNewerIndicatorImage').addClass('image-highlight');
      $('img#loadNewerIndicatorImage').removeClass('toolbar-icon-pending');

      // Add "Load newer posts" link to message actions if message is visible
      if ($('#messageActions').length && $('#loadNewerAction').length === 0) {
        $('#messageActions').append($('<div id="loadNewerAction"><a>Load newer posts</a></div>'));
        $('#loadNewerAction > a').on('click', () => this.loadNewerItems());
      }

      // Show floating "New posts" pill
      this.showNewPostsPill();
    });
  }

  showNewPostsPill() {
    // Remove existing pill if any
    $('#bsky-navigator-new-posts-pill').remove();

    const pill = $(`
      <button id="bsky-navigator-new-posts-pill" class="new-posts-pill" aria-label="Load new posts">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 4l-8 8h6v8h4v-8h6z"/>
        </svg>
        <span>New posts</span>
      </button>
    `);

    pill.on('click', (e) => {
      e.preventDefault();
      this.hideNewPostsPill();
      this.loadNewerItems();
    });

    $('body').append(pill);
    announceToScreenReader('New posts available. Press u to load.');
  }

  hideNewPostsPill() {
    const pill = $('#bsky-navigator-new-posts-pill');
    pill.addClass('new-posts-pill-hiding');
    setTimeout(() => pill.remove(), 200);
  }

  enableFooterObserver() {
    // Watch only the current last post: a previous last post left observed in the middle
    // of the feed would load more and throw the selection ahead when it scrolls into view
    this.disableFooterObserver();
    if (this.config.get('disableLoadMoreOnScroll')) return;
    // A load-older at this post count found nothing; wait until posts are added
    if (this._footerPausedAtCount != null) {
      if (this.items.length === this._footerPausedAtCount) return;
      this._footerPausedAtCount = null;
    }
    if (!this.state.feedSortReverse && this.items.length > 0) {
      // A hidden (filtered) post never intersects, so watch the last one that is shown
      const last = $(this.items).not('.filtered').last()[0] || this.items.slice(-1)[0];
      this.footerIntersectionObserver.observe(last);
    }
  }

  disableFooterObserver() {
    if (this.footerIntersectionObserver) {
      this.footerIntersectionObserver.disconnect();
    }
  }

  // ===========================================================================
  // Event Handlers
  // ===========================================================================

  onItemAdded(element) {
    this.perfLog('onItemAdded');
    this.applyItemStyle(element);
    clearTimeout(this.loadItemsDebounceTimeout);
    // Don't pass restore target here - let the existing selection persist
    // The initial restore happens in activate() -> loadItems({ postId, index })
    // New posts are hidden until this reload runs
    this.loadItemsDebounceTimeout = setTimeout(() => {
      this.loadItemsDebounceTimeout = null;
      this.loadItems({ preserveSelection: true });
    }, constants.ITEM_ADDED_RELOAD_MS);

    // Initialize swipe gestures and long press on mobile
    if (this.gestureHandler) {
      this.gestureHandler.init(element);
    }
    if (this.bottomSheet) {
      this.bottomSheet.init(element);
    }
  }

  onItemRemoved(_element) {
    // No-op - footer observer handles its own cleanup
  }

  /**
   * Handle wheel events - mark scroll as user-initiated
   */
  onWheel(_event) {
    this.userInitiatedScroll = true;
  }

  /**
   * A finger is down: never select until it lifts and the scroll settles.
   */
  onTouchStart(_event) {
    this.touchActive = true;
    this._touchScrolled = false;
    clearTimeout(this._touchSettleTimeout);
    this._touchSettleTimeout = null;
  }

  /**
   * The finger lifted (or the touch was cancelled): start the settle timer.
   */
  onTouchEnd(_event) {
    this.touchActive = false;
    // A tap (no scroll while the finger was down) starts nothing: a script scroll right
    // after it must not read as a touch scroll
    if (this._touchScrolled) this.restartTouchSettle();
  }

  /**
   * Forget any touch scroll in progress: a jump (jump button) picks the selection itself,
   * and its scroll must not settle into a focus-line selection.
   */
  cancelTouchSettle() {
    clearTimeout(this._touchSettleTimeout);
    this._touchSettleTimeout = null;
    this._touchScrolled = false;
  }

  /**
   * Any scroll (finger drag or momentum) restarts the settle timer while a touch is in play.
   * A scroll with no finger down and no settle pending isn't a touch scroll.
   */
  onTouchScroll(_event) {
    if (this.touchActive) {
      this._touchScrolled = true;
      return;
    }
    if (this._touchSettleTimeout) {
      this._touchScrolled = true;
      this.restartTouchSettle();
    }
  }

  restartTouchSettle() {
    clearTimeout(this._touchSettleTimeout);
    this._touchSettleTimeout = setTimeout(() => {
      this._touchSettleTimeout = null;
      const scrolled = this._touchScrolled;
      this._touchScrolled = false;
      // A tap (no scroll) leaves the selection alone
      if (!scrolled || this.touchActive) return;
      if (!this.state.mobileView || !this.config.get('scrollToFocus')) return;
      this.selectAtFocusLine();
      this.refreshSidecarForSelection();
    }, constants.TOUCH_SETTLE_MS);
  }

  /**
   * Select the visible, non-filtered, non-embedded item crossing the focus line (one third
   * of the way down the area between the toolbar and the status bar), or the one nearest
   * to it, without scrolling.
   * @returns {boolean} whether the selection changed
   */
  selectAtFocusLine() {
    const viewportTop = this.getToolbarHeight();
    const viewportBottom = window.innerHeight - this.getStatusBarHeight();
    const focusLine = viewportTop + (viewportBottom - viewportTop) / 3;

    let newIndex = -1;
    let closestDist = Infinity;
    $(this.items).each((arrayIndex, item) => {
      if ($(item).parents(this.selector).length > 0) return;
      if ($(item).hasClass('filtered') || $(item).closest('.filtered').length) return;
      const rect = item.getBoundingClientRect();
      if (rect.height <= 0 || rect.bottom <= viewportTop || rect.top >= viewportBottom) return;
      const dist =
        rect.top <= focusLine && rect.bottom >= focusLine
          ? 0
          : Math.min(Math.abs(rect.top - focusLine), Math.abs(rect.bottom - focusLine));
      if (dist < closestDist) {
        closestDist = dist;
        newIndex = arrayIndex;
      }
      // Crossing the line: no closer item exists
      if (dist === 0) return false;
    });

    if (newIndex < 0 || newIndex === this.index) return false;
    // Same call selectBestVisibleItem uses: update=false so the page doesn't scroll
    this.setIndex(newIndex, false, false, true);
    return true;
  }

  /**
   * Handle scroll events - track direction and set ignoreMouseMovement
   */
  onScroll(_event) {
    this.perfLog('onScroll');
    this.onScrollEnd();
    if (!this.enableScrollMonitor) {
      return;
    }
    this.ignoreMouseMovement = true;
    if (!this.scrollTick) {
      requestAnimationFrame(() => {
        const currentScroll = $(window).scrollTop();
        if (currentScroll > this.scrollTop) {
          this.scrollDirection = -1;
        } else if (currentScroll < this.scrollTop) {
          this.scrollDirection = 1;
        }
        this.scrollTop = currentScroll;
        this.scrollTick = false;

        // Update fixed sidecar toggle position during scroll
        if (this.isFixedSidecar() &&
            this.config.get('fixedSidecarVisible') === false &&
            $('#fixed-sidecar-toggle').hasClass('visible')) {
          this.positionFixedSidecarToggle();
        }

        // Update sidecar connector during scroll
        if (this.isFixedSidecar() &&
            $('#fixed-sidecar-panel').hasClass('visible')) {
          this.updateSidecarConnector();
        }
      });
      this.scrollTick = true;
    }
  }

  /**
   * Handle intersection observer events - track visible items and focus best target
   */
  onIntersection(entries) {
    if (!this.enableIntersectionObserver || this.loading || this.loadingNew) {
      return;
    }

    // Update visible items tracking
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        this.visibleItems = this.visibleItems.filter((item) => item.target != entry.target);
        this.visibleItems.push(entry);
      } else {
        const oldLength = this.visibleItems.length;
        this.visibleItems = this.visibleItems.filter((item) => item.target != entry.target);
        if (this.visibleItems.length < oldLength) {
          if (this.config.get('markReadOnScroll')) {
            const index = this.getIndexFromItem(entry.target);
            this.markItemRead(index, true);
          }
        }
      }
    });

    if (!this.visibleItems.length) return;

    // Debounce selection changes to prevent blinking
    if (this.intersectionDebounceTimeout) {
      clearTimeout(this.intersectionDebounceTimeout);
    }

    this.intersectionDebounceTimeout = setTimeout(() => {
      this.selectBestVisibleItem();
    }, 50);
  }

  /**
   * Select the best visible item based on scroll direction
   * Scrolling down: select item closest to bottom where bottom is visible
   * Scrolling up: select item closest to top where top is visible
   */
  selectBestVisibleItem() {
    // Check if scroll-to-focus is enabled
    if (!this.config.get('scrollToFocus')) return;

    // Only activate on user-initiated scrolls (mouse wheel/touchpad), not programmatic
    if (!this.userInitiatedScroll) return;

    // Get viewport bounds accounting for toolbar and status bar
    const toolbarHeight = this.getToolbarHeight();
    const statusBarHeight = this.getStatusBarHeight();
    const viewportTop = toolbarHeight;
    const viewportBottom = window.innerHeight - statusBarHeight;

    // Query visible items and their viewport positions
    const visibleInViewport = [];
    $(this.items).each((arrayIndex, item) => {
      // Skip embedded posts (posts inside another post)
      if ($(item).parents(this.selector).length > 0) return;

      const rect = item.getBoundingClientRect();
      if (rect.height > 0 && rect.bottom > viewportTop && rect.top < viewportBottom) {
        visibleInViewport.push({ item, rect, arrayIndex });
      }
    });

    if (!visibleInViewport.length) return;

    let newIndex = -1;

    if (this.scrollDirection === -1) {
      // Scrolling DOWN: find item closest to bottom where bottom is visible
      let bestBottom = -Infinity;
      for (const v of visibleInViewport) {
        // Item's bottom must be within viewport
        if (v.rect.bottom <= viewportBottom && v.rect.bottom > bestBottom) {
          bestBottom = v.rect.bottom;
          newIndex = v.arrayIndex;
        }
      }
      // Fallback: if no item has bottom in viewport, pick the one closest to viewport bottom
      if (newIndex < 0) {
        let closestDist = Infinity;
        for (const v of visibleInViewport) {
          const dist = Math.abs(v.rect.bottom - viewportBottom);
          if (dist < closestDist) {
            closestDist = dist;
            newIndex = v.arrayIndex;
          }
        }
      }
    } else {
      // Scrolling UP: find item closest to top where top is visible
      let bestTop = Infinity;
      for (const v of visibleInViewport) {
        // Item's top must be within viewport
        if (v.rect.top >= viewportTop && v.rect.top < bestTop) {
          bestTop = v.rect.top;
          newIndex = v.arrayIndex;
        }
      }
      // Fallback: if no item has top in viewport, pick the one closest to viewport top
      if (newIndex < 0) {
        let closestDist = Infinity;
        for (const v of visibleInViewport) {
          const dist = Math.abs(v.rect.top - viewportTop);
          if (dist < closestDist) {
            closestDist = dist;
            newIndex = v.arrayIndex;
          }
        }
      }
    }

    if (newIndex >= 0 && newIndex !== this.index) {
      // Use setIndex with update=false to avoid scrolling, skipSidecar=true
      this.setIndex(newIndex, false, false, true);
    }
  }

  /**
   * Get the height of the toolbar at the top (fixed position, not scroll-dependent)
   * Includes any sticky tab bars (profile page, home feed tabs)
   */
  getToolbarHeight() {
    return measureToolbarHeight();
  }

  /**
   * Get the height of the status bar at the bottom
   */
  getStatusBarHeight() {
    return measureStatusBarHeight();
  }

  /**
   * Scroll to make an element more visible, accounting for toolbar and status bar.
   * For tall posts that don't fit, scrolls by a page amount.
   * Returns true if scrolled, false if element is already fully visible and should jump to next/prev.
   */
  scrollElementIntoView(element, direction = 1) {
    if (!element) return false;

    const el = element[0] || element;
    // Nothing to show of a post that isn't laid out (its box is all zero, which reads as
    // "above the viewport"): let the caller move on instead of scrolling up for it
    if (!el.isConnected || el.getClientRects().length === 0) return false;
    const rect = el.getBoundingClientRect();
    const toolbarHeight = this.getToolbarHeight();
    const statusBarHeight = this.getStatusBarHeight();
    const viewportHeight = window.innerHeight - toolbarHeight - statusBarHeight;
    const viewportBottom = window.innerHeight - statusBarHeight;

    let scrollAmount;

    // Check if post is taller than viewport
    const postHeight = rect.bottom - rect.top;
    if (postHeight > viewportHeight) {
      // Tall post handling
      if (direction > 0) {
        // Going down: check if bottom is visible (2px sub-pixel tolerance, as in isElementFullyVisible)
        if (rect.bottom <= viewportBottom + 2) {
          // Bottom is visible - jump to next post
          return false;
        }
        // Scroll down to show more of the post (by half viewport or remaining distance)
        const remaining = rect.bottom - viewportBottom;
        scrollAmount = Math.min(viewportHeight * 0.5, remaining + 10);
      } else {
        // Going up: check if top is visible (2px sub-pixel tolerance)
        if (rect.top >= toolbarHeight - 2) {
          // Top is visible - jump to prev post
          return false;
        }
        // Scroll up to show more of the post (by half viewport or remaining distance)
        const remaining = toolbarHeight - rect.top;
        scrollAmount = -Math.min(viewportHeight * 0.5, remaining + 10);
      }
    } else if (rect.top < toolbarHeight) {
      // Normal post above viewport - scroll up to show top
      // But if bottom would go off-screen and post almost fits, consider it visible
      const topOverlap = toolbarHeight - rect.top;
      const bottomOverlap = rect.bottom - viewportBottom;
      if (bottomOverlap > 0 && topOverlap < 20 && bottomOverlap < 20) {
        // Post almost fits, both edges just slightly off - consider visible
        return false;
      }
      // Keep a 10px margin under the toolbar, but never push the bottom past the status bar
      // (a post that nearly fills the view would otherwise flip between edges on each press)
      const desiredTop = toolbarHeight + 10;
      scrollAmount = rect.top - Math.min(desiredTop, viewportBottom - postHeight);
    } else if (rect.bottom > viewportBottom) {
      // Normal post below viewport - scroll to show bottom
      // But if top would go off-screen and post almost fits, consider it visible
      const bottomOverlap = rect.bottom - viewportBottom;
      const topGap = rect.top - toolbarHeight;
      if (topGap < 20 && bottomOverlap < 20) {
        // Post almost fits, both edges just slightly off - consider visible
        return false;
      }
      // Scroll minimally based on direction to avoid oscillation
      if (direction > 0) {
        // Going down: scroll just enough to show the bottom
        // Keep a 10px margin above the status bar, but never push the top under the toolbar
        const desiredBottom = viewportBottom - 10;
        scrollAmount = rect.bottom - Math.max(desiredBottom, toolbarHeight + postHeight);
      } else {
        // Going up: align top with toolbar (unusual case - post is below but navigating up)
        // Never push the bottom past the status bar
        const desiredTop = toolbarHeight + 10;
        scrollAmount = rect.top - Math.min(desiredTop, viewportBottom - postHeight);
      }
    } else {
      // Already fully visible - no scrolling needed, can advance
      return false;
    }

    this.ignoreMouseMovement = true;
    window.scrollBy({
      top: scrollAmount,
      behavior: this.config.get('enableSmoothScrolling') ? 'smooth' : 'instant',
    });

    setTimeout(() => {
      this.ignoreMouseMovement = false;
    }, 500);

    return true;
  }

  /**
   * Check if an element is fully visible in the viewport,
   * accounting for toolbar and status bar.
   */
  isElementFullyVisible(element) {
    if (!element || (element.length !== undefined && element.length === 0)) return false;

    const el = element[0] || element;
    const rect = el.getBoundingClientRect();

    const toolbarHeight = this.getToolbarHeight();
    const statusBarHeight = this.getStatusBarHeight();

    const viewportTop = toolbarHeight;
    const viewportBottom = window.innerHeight - statusBarHeight;

    // Allow 2px tolerance for sub-pixel rendering differences after scrolling
    const tolerance = 2;

    // Element is fully visible if entirely within the unobstructed viewport
    return rect.top >= viewportTop - tolerance && rect.bottom <= viewportBottom + tolerance;
  }

  /**
   * Give each thread (a run of thread-first .. thread-last post rows) a sort index the
   * first time it appears; sortItems() orders by it and it never changes. Hidden
   * (filtered) posts count too, so new posts can't reuse an index an old post has.
   *
   * A new row's place in the feed comes from where Bluesky inserted it: React inserts a
   * new row right before the row that follows it in the feed, or at the end. So a run of
   * new threads followed by a known thread is placed just before it (between it and the
   * known thread that precedes it in feed order, with fractional indexes if needed), and
   * a run with no known thread after it goes after all known threads. This holds whatever
   * order sortItems() left the rows in, so newer posts loaded at the top and older posts
   * loaded at the end both land in place, forward or reversed.
   */
  assignSortIndexes() {
    const ATTR = 'data-bsky-navigator-sort-index';
    const rows = [];
    const seen = new Set();
    $(this.selector).each((i, item) => {
      const row = item.parentElement?.parentElement;
      if (row && !seen.has(row)) {
        seen.add(row);
        rows.push(row);
      }
    });
    const groups = this.groupByThread(rows, (row) => row);
    const knownRow = (g) => g.find((row) => row.hasAttribute(ATTR));
    const valueOf = (row) => parseFloat(row.getAttribute(ATTR));
    const known = groups.filter(knownRow).map((g) => valueOf(knownRow(g)));
    let max = known.length ? Math.max(...known) : -1;
    for (let i = 0; i < groups.length; i++) {
      const anchor = knownRow(groups[i]);
      if (anchor) {
        // Rows that joined a known thread take its index
        groups[i].forEach(
          (row) => row.hasAttribute(ATTR) || row.setAttribute(ATTR, valueOf(anchor))
        );
        continue;
      }
      let j = i;
      while (j < groups.length && !knownRow(groups[j])) j++;
      const run = groups.slice(i, j);
      let values;
      if (j < groups.length) {
        const next = valueOf(knownRow(groups[j]));
        const below = known.filter((v) => v < next);
        const lower = below.length ? Math.max(...below) : next - run.length - 1;
        values = run.map((g, n) => lower + ((next - lower) * (n + 1)) / (run.length + 1));
      } else {
        values = run.map((g, n) => max + 1 + n);
      }
      run.forEach((g, n) => g.forEach((row) => row.setAttribute(ATTR, values[n])));
      known.push(...values);
      max = Math.max(max, ...values);
      i = j - 1;
    }
  }

  /**
   * Split items or rows of the feed into threads: runs of thread-first .. thread-last post rows.
   * @param {Element[]} elements in DOM order
   * @param {(element: Element) => Element|null} rowOf an element's row
   * @returns {Element[][]}
   */
  groupByThread(elements, rowOf) {
    const threadClasses = ['thread-first', 'thread-middle', 'thread-last'];
    const groups = [];
    let group = null;
    for (const element of elements) {
      const classes = rowOf(element)?.classList;
      if (!group || classes?.contains('thread-first')) {
        group = [];
        groups.push(group);
      }
      group.push(element);
      if (classes?.contains('thread-last') || !threadClasses.some((c) => classes?.contains(c))) {
        group = null;
      }
    }
    return groups;
  }

  /** The items that the feed shows together, by thread. */
  threadGroups(items) {
    return this.groupByThread(items, (item) => item.closest('.thread'));
  }

  /**
   * Describe the children of the feed list as row descriptors (see viewFullThread.js),
   * in DOM order: post rows (.thread), "View full thread" rows and Bluesky's other rows.
   * Each "View full thread" row is tagged with VFT_ROW_CLASS, matched to the root post
   * row of its thread (`owner`) and stamped with that thread's sort index, which keeps
   * the match stable when a root post appears twice.
   */
  collectFeedRows(parentEl) {
    const SORT_ATTR = 'data-bsky-navigator-sort-index';
    const rows = [];
    const posts = [];
    const vfts = [];
    for (const el of parentEl.children) {
      if (el.classList.contains('thread')) {
        const row = {
          kind: 'post',
          node: el,
          sortIndex: parseFloat(el.getAttribute(SORT_ATTR)),
          first: el.classList.contains('thread-first'),
          last: el.classList.contains('thread-last'),
          postId: null,
          // Only .filtered counts: _doLoadItemsInner() also sets an inline display:none
          // on rows with no visible posts, but never clears it (the .thread:has() rule
          // in style.css overrides it once a post shows again), so it goes stale
          hidden: el.classList.contains('filtered'),
        };
        rows.push(row);
        posts.push(row);
        continue;
      }
      const link = viewFullThreadLink(el);
      if (link) {
        const stamped = parseFloat(el.getAttribute(VFT_SORT_INDEX_ATTR));
        const row = {
          kind: 'vft',
          node: el,
          postId: postIdFromViewFullThreadHref(link.getAttribute('href')),
          stampedSortIndex: Number.isNaN(stamped) ? null : stamped,
          owner: null,
        };
        rows.push(row);
        vfts.push(row);
      } else {
        rows.push({ kind: 'other', node: el });
      }
    }
    if (vfts.length) {
      // Post ids are only needed to match roots, so look them up only when needed
      for (const row of posts) {
        if (!row.first) continue;
        const item = $(row.node).children().children('.item').first();
        if (item.length) row.postId = this.postIdForItem(item) || null;
      }
      const owners = resolveViewFullThreadOwners(rows);
      for (const v of vfts) {
        v.owner = owners.get(v) || null;
        v.node.classList.add(VFT_ROW_CLASS);
        if (v.owner && !Number.isNaN(v.owner.sortIndex)) {
          v.node.setAttribute(VFT_SORT_INDEX_ATTR, v.owner.sortIndex);
        } else {
          v.node.removeAttribute(VFT_SORT_INDEX_ATTR);
        }
      }
    }
    return { rows, posts, vfts };
  }

  onPopupAdd() {
    this.isPopupVisible = true;
  }

  onPopupRemove() {
    this.isPopupVisible = false;
  }

  /**
   * Called when a profile hover card appears in the DOM
   */
  onProfileHoverCardAdd(avatarElement) {
    // Find the card container (parent with width: 300px)
    let card = avatarElement.closest('div[style*="width: 300px"]');
    if (!card) {
      card = avatarElement.closest('div[style*="will-change: transform"]')?.querySelector('div[style*="width: 300px"]');
    }
    if (!card) return;

    // Set currentHoverCard to prevent re-processing
    this.currentHoverCard = card;

    // Don't add button if already present
    if (card.querySelector('.bsky-nav-add-to-rules-btn')) return;

    // Extract handle from profile link
    const profileLink = card.querySelector('a[href^="/profile/"]');
    if (!profileLink) return;

    const href = profileLink.getAttribute('href');
    const handle = href.replace('/profile/', '').split('/')[0];

    // Find the follow button to position our button near it
    const followButton = card.querySelector('button[aria-label="Following"], button[aria-label="Follow"]');
    if (!followButton) return;

    // Create the "Add to Rules" button
    const addButton = document.createElement('button');
    addButton.className = 'bsky-nav-add-to-rules-btn';
    addButton.setAttribute('aria-label', 'Add to filter rules');
    addButton.setAttribute('title', 'Add to filter rules');
    addButton.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M12 5v14M5 12h14"/>
      </svg>
    `;

    // Insert button before follow button
    followButton.parentNode.insertBefore(addButton, followButton);

    // Handle click
    addButton.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const rect = addButton.getBoundingClientRect();
      this.showAddToRulesDropdown(rect, handle);
    });
  }

  /**
   * Called when a profile hover card is removed from the DOM
   */
  onProfileHoverCardRemove() {
    // Dropdown cleanup is handled by its own click-outside listener
  }

  /**
   * Toggle author hover card visibility for the current context
   * (main item, sidecar reply, or thread post)
   * @param {HTMLElement} item - The selected item
   */
  toggleAuthorHoverCard(item) {
    // Check if our custom profile card is visible - if so, dismiss it
    const existingCard = document.querySelector('.bsky-nav-profile-card');
    if (existingCard) {
      existingCard.remove();
      return;
    }

    // Determine which element to search for the profile link
    let $searchContext;
    let isSidecarContext = false;

    if (this.replyIndex != null && this.selectedReply.length) {
      // Sidecar navigation mode - use the selected reply
      $searchContext = this.selectedReply;
      isSidecarContext = true;
    } else if (this._threadIndex != null) {
      // Thread navigation mode - unrolled posts are just content divs without author info.
      // All posts in an unrolled thread are by the same author (the thread author),
      // so always use the full selectedItem which contains the author's profile link in the header.
      $searchContext = $(item);
    } else {
      $searchContext = $(item);
    }

    if (!$searchContext || !$searchContext.length) return;

    // Find the profile link
    // Use href*="/profile/" to match both relative (/profile/...) and absolute (https://bsky.app/profile/...) URLs
    let allProfileLinks = $searchContext.find('a[href*="/profile/"]');

    // If no profile links found in search context, try the full selected item
    if (allProfileLinks.length === 0) {
      $searchContext = $(item);
      allProfileLinks = $searchContext.find('a[href*="/profile/"]');
    }

    let profileLink;

    // For sidecar context or single link, just use the first profile link
    if (this.replyIndex != null || allProfileLinks.length <= 1) {
      profileLink = allProfileLinks.first()[0];
    } else {
      // Multiple profile links - could be repost indicator, multiple author links, etc.
      // Strategy: Find the avatar link (contains img) to identify the post author,
      // then prefer non-avatar links to that same author for better popup positioning

      const avatarLink = allProfileLinks.filter((i, el) => $(el).find('img').length > 0).first()[0];

      if (avatarLink) {
        // Get the author's profile URL from the avatar link
        const authorHref = $(avatarLink).attr('href');

        // Find all links to the same author profile, preferring non-avatar ones
        const authorLinks = allProfileLinks.filter((i, el) => $(el).attr('href') === authorHref);
        const authorNonAvatarLinks = authorLinks.filter((i, el) => $(el).find('img').length === 0);

        if (authorNonAvatarLinks.length > 0) {
          profileLink = authorNonAvatarLinks.first()[0];
        } else {
          profileLink = avatarLink;
        }
      } else {
        // Fallback: no avatar found, use second link if available (skip potential "Reposted by")
        profileLink = allProfileLinks.eq(1)[0] || allProfileLinks.first()[0];
      }
    }

    if (!profileLink) return;

    // For sidecar replies, show our custom profile card (Bluesky's hover card won't work)
    if (isSidecarContext) {
      this.showCustomProfileCard(profileLink);
      return;
    }

    // If native hover card is visible, dismiss it by dispatching leave events on the profile link
    if (this.currentHoverCard) {
      const rect = profileLink.getBoundingClientRect();
      const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

      const pointerOptions = {
        bubbles: true,
        cancelable: true,
        view: pageWindow,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        pointerType: 'mouse',
      };

      const mouseOptions = {
        bubbles: true,
        cancelable: true,
        view: pageWindow,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      };

      profileLink.dispatchEvent(new PointerEvent('pointerout', pointerOptions));
      profileLink.dispatchEvent(new PointerEvent('pointerleave', { ...pointerOptions, bubbles: false }));
      profileLink.dispatchEvent(new MouseEvent('mouseout', mouseOptions));
      profileLink.dispatchEvent(new MouseEvent('mouseleave', { ...mouseOptions, bubbles: false }));
      this.currentHoverCard = null;
      return;
    }

    // For native Bluesky elements, trigger the native hover card
    this.triggerNativeHoverCard(profileLink);
  }

  /**
   * Dismiss any visible hover card (native or custom)
   */
  dismissHoverCard() {
    // Remove custom card if present
    const customCard = document.querySelector('.bsky-nav-profile-card');
    if (customCard) {
      customCard.remove();
    }

    // Try to dismiss native hover card
    if (this.currentHoverCard) {
      // First try: dispatch Escape key to dismiss (works with Radix components)
      const escapeEvent = new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        keyCode: 27,
        which: 27,
        bubbles: true,
        cancelable: true,
      });
      this.currentHoverCard.dispatchEvent(escapeEvent);
      document.dispatchEvent(escapeEvent);

      // Second try: focus elsewhere to trigger blur-based dismissal
      if (this.selectedItem && this.selectedItem.length) {
        // Focus a non-interactive element to move focus away
        this.selectedItem[0].focus({ preventScroll: true });
      }

      this.currentHoverCard = null;
    }
  }

  /**
   * Trigger native Bluesky hover card by dispatching mouse events
   * @param {HTMLElement} profileLink - The profile link element
   */
  triggerNativeHoverCard(profileLink) {
    const rect = profileLink.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;

    const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

    const pointerOptions = {
      bubbles: true,
      cancelable: true,
      view: pageWindow,
      clientX: centerX,
      clientY: centerY,
      screenX: centerX,
      screenY: centerY,
      pointerType: 'mouse',
    };

    const mouseOptions = {
      bubbles: true,
      cancelable: true,
      view: pageWindow,
      clientX: centerX,
      clientY: centerY,
      screenX: centerX,
      screenY: centerY,
    };

    // First dispatch leave events to reset any existing hover state
    profileLink.dispatchEvent(new PointerEvent('pointerout', pointerOptions));
    profileLink.dispatchEvent(new PointerEvent('pointerleave', { ...pointerOptions, bubbles: false }));
    profileLink.dispatchEvent(new MouseEvent('mouseout', mouseOptions));
    profileLink.dispatchEvent(new MouseEvent('mouseleave', { ...mouseOptions, bubbles: false }));

    // Small delay then dispatch enter events
    setTimeout(() => {
      profileLink.dispatchEvent(new PointerEvent('pointerover', pointerOptions));
      profileLink.dispatchEvent(new PointerEvent('pointerenter', { ...pointerOptions, bubbles: false }));
      profileLink.dispatchEvent(new MouseEvent('mouseover', mouseOptions));
      profileLink.dispatchEvent(new MouseEvent('mouseenter', { ...mouseOptions, bubbles: false }));
      profileLink.dispatchEvent(new PointerEvent('pointermove', pointerOptions));
      profileLink.dispatchEvent(new MouseEvent('mousemove', mouseOptions));
    }, 10);
  }

  /**
   * Show custom profile card for sidecar replies (where native hover card doesn't work)
   * @param {HTMLElement} profileLink - The profile link element
   */
  async showCustomProfileCard(profileLink) {
    // Extract handle from the profile link
    const href = profileLink.getAttribute('href') || '';
    const handleMatch = href.match(/\/profile\/([^/?]+)/);
    if (!handleMatch) return;

    const handle = handleMatch[1];
    const rect = profileLink.getBoundingClientRect();

    // Create the card container
    const card = document.createElement('div');
    card.className = 'bsky-nav-profile-card';

    // Position the card near the profile link
    const cardWidth = 300;
    let left = rect.left;
    let top = rect.bottom + 8;

    // Adjust if would go off screen
    if (left + cardWidth > window.innerWidth) {
      left = window.innerWidth - cardWidth - 16;
    }
    if (top + 250 > window.innerHeight) {
      top = rect.top - 258;
    }

    card.style.left = `${left}px`;
    card.style.top = `${top}px`;

    // Show loading state
    card.innerHTML = `<div class="bsky-nav-profile-card-loading">Loading...</div>`;
    document.body.appendChild(card);

    // Setup click-outside to dismiss
    const dismissOnClickOutside = (e) => {
      if (!card.contains(e.target)) {
        card.remove();
        document.removeEventListener('click', dismissOnClickOutside);
        document.removeEventListener('keydown', dismissOnEscape);
      }
    };
    const dismissOnEscape = (e) => {
      if (e.key === 'Escape') {
        card.remove();
        document.removeEventListener('click', dismissOnClickOutside);
        document.removeEventListener('keydown', dismissOnEscape);
      }
    };
    setTimeout(() => {
      document.addEventListener('click', dismissOnClickOutside);
      document.addEventListener('keydown', dismissOnEscape);
    }, 100);

    // Fetch profile data
    try {
      if (!this.api) {
        throw new Error('API not available');
      }

      const profile = await this.api.getProfile(handle);

      // Format follower/following counts
      const formatCount = (n) => {
        if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
        if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
        return n.toString();
      };

      // Build the card HTML
      card.innerHTML = `
        <div class="bsky-nav-profile-card-banner"></div>
        <div class="bsky-nav-profile-card-content">
          <img class="bsky-nav-profile-card-avatar" src="${this.escapeHtml(profile.avatar || '')}" alt="${this.escapeHtml(profile.displayName || handle)}'s avatar">
          <div class="bsky-nav-profile-card-names">
            <div class="bsky-nav-profile-card-displayname">${this.escapeHtml(profile.displayName || handle)}</div>
            <div class="bsky-nav-profile-card-handle"><a href="https://bsky.app/profile/${this.escapeHtml(handle)}" target="_blank">@${this.escapeHtml(handle)}</a></div>
          </div>
          ${profile.description ? `<div class="bsky-nav-profile-card-bio">${this.escapeHtml(profile.description)}</div>` : ''}
          <div class="bsky-nav-profile-card-stats">
            <div class="bsky-nav-profile-card-stat">
              <span class="bsky-nav-profile-card-stat-value">${formatCount(profile.followersCount || 0)}</span>
              <span class="bsky-nav-profile-card-stat-label">followers</span>
            </div>
            <div class="bsky-nav-profile-card-stat">
              <span class="bsky-nav-profile-card-stat-value">${formatCount(profile.followsCount || 0)}</span>
              <span class="bsky-nav-profile-card-stat-label">following</span>
            </div>
            <div class="bsky-nav-profile-card-stat">
              <span class="bsky-nav-profile-card-stat-value">${formatCount(profile.postsCount || 0)}</span>
              <span class="bsky-nav-profile-card-stat-label">posts</span>
            </div>
          </div>
          <div class="bsky-nav-profile-card-actions">
            <button class="bsky-nav-profile-card-btn bsky-nav-profile-card-btn-primary" data-action="view-profile">View Profile</button>
          </div>
        </div>
      `;

      // Set banner via the style API (not an HTML/CSS string) so the URL can't
      // break out of the declaration. Quotes and backslashes are CSS-escaped.
      if (profile.banner) {
        const bannerUrl = String(profile.banner).replace(
          /["\\\n\r]/g,
          (ch) => `\\${ch.charCodeAt(0).toString(16)} `
        );
        card.querySelector('.bsky-nav-profile-card-banner').style.backgroundImage =
          `url("${bannerUrl}")`;
      }

      // Add click handler for View Profile button
      card.querySelector('[data-action="view-profile"]').addEventListener('click', () => {
        window.location.href = `/profile/${handle}`;
        card.remove();
      });

    } catch (error) {
      console.error('[bsky-nav] Failed to fetch profile:', error);
      card.innerHTML = `<div class="bsky-nav-profile-card-error">Failed to load profile</div>`;
    }
  }

  /**
   * Open Add to Rules dropdown for the author of the selected item,
   * or for selected text if any text is selected.
   * @param {jQuery} item - The selected item
   */
  openAddToRulesForItem(item) {
    if (!item || !item.length) return;

    // Check if there's selected text - if so, add a content rule instead of author rule
    const selection = window.getSelection();
    const selectedText = selection ? selection.toString().trim() : '';

    if (selectedText) {
      // Position near the selection
      const range = selection.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      this.showAddToRulesDropdown(rect, { selectedText });
      return;
    }

    // No text selected - add author rule
    const handle = this.getAuthorHandle(item);
    if (!handle) return;

    // Find the author name element to position the dropdown near it
    const authorElement = $(item).find(constants.PROFILE_SELECTOR).find('span').eq(0)[0];
    let rect;

    if (authorElement) {
      rect = authorElement.getBoundingClientRect();
      // Check if rect is valid (not at 0,0 or off-screen)
      if (rect.top > 0 && rect.left > 0) {
        this.showAddToRulesDropdown(rect, { handle });
        return;
      }
    }

    // Fallback: position near the top of the item
    rect = item[0].getBoundingClientRect();
    this.showAddToRulesDropdown(rect, { handle });
  }

  /**
   * Open Remove from Rules dropdown for the author of the selected item.
   * Shows only categories where the author exists.
   * @param {jQuery} item - The selected item
   */
  openRemoveFromRulesForItem(item) {
    if (!item || !item.length) return;

    const handle = this.getAuthorHandle(item);
    if (!handle) return;

    // Find the author name element to position the dropdown near it
    const authorElement = $(item).find(constants.PROFILE_SELECTOR).find('span').eq(0)[0];
    let rect;

    if (authorElement) {
      rect = authorElement.getBoundingClientRect();
      // Check if rect is valid (not at 0,0 or off-screen)
      if (rect.top > 0 && rect.left > 0) {
        this.showRemoveFromRulesDropdown(rect, handle);
        return;
      }
    }

    // Fallback: position near the top of the item
    rect = item[0].getBoundingClientRect();
    this.showRemoveFromRulesDropdown(rect, handle);
  }

  /**
   * Show dropdown to select which rule category or list to add to
   * @param {DOMRect} buttonRect - The bounding rect of the button (captured before hover card disappears)
   * @param {Object} options - Either { handle } for author rule or { selectedText } for content rule
   */
  showAddToRulesDropdown(buttonRect, options) {
    // Support both old signature (string handle) and new signature (object with handle or selectedText)
    const isContentRule = typeof options === 'object' && options.selectedText;
    const handle = typeof options === 'string' ? options : options.handle;
    const selectedText = isContentRule ? options.selectedText : null;

    // Remove any existing dropdown
    $('.bsky-nav-rules-dropdown').remove();

    // Disable global keyboard handling
    this.rulesDropdownActive = true;

    // Get rule categories from config
    // Check if config modal is open and has pending changes
    let rulesConfig = this.config.get('rulesConfig') || '';
    if (this.config.modal?.isVisible && this.config.modal?.pendingChanges?.rulesConfig) {
      rulesConfig = this.config.modal.pendingChanges.rulesConfig;
    }
    const categories = this.parseRuleCategories(rulesConfig);

    // Check if a rule filter is currently active (e.g., "$politics")
    const activeFilter = this.state.filter || '';
    const activeRuleMatch = activeFilter.match(/\$(\S+)/);
    const activeCategory = activeRuleMatch ? activeRuleMatch[1] : null;

    // Determine header text based on rule type
    const headerText = isContentRule
      ? `Add "${selectedText.length > 30 ? selectedText.substring(0, 30) + '...' : selectedText}" to:`
      : `Add @${handle} to:`;

    // Check if lists are available (only for author rules, not content)
    const listCache = this.state.listCache;
    const hasLists = !isContentRule && listCache && this.api;

    // Create dropdown
    const dropdown = $(`
      <div class="bsky-nav-rules-dropdown">
        <div class="bsky-nav-rules-dropdown-header">${this.escapeHtml(headerText)}</div>
        ${hasLists ? `
        <div class="bsky-nav-rules-dropdown-tabs">
          <button class="bsky-nav-rules-tab active" data-tab="rules">Rules</button>
          <button class="bsky-nav-rules-tab" data-tab="lists">Lists</button>
        </div>
        ` : ''}
        <div class="bsky-nav-rules-tab-content bsky-nav-rules-tab-rules active">
          <div class="bsky-nav-rules-dropdown-actions">
            <button class="bsky-nav-rules-action-btn bsky-nav-rules-allow" data-action="allow">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M20 6L9 17l-5-5"/>
              </svg>
              Allow
            </button>
            <button class="bsky-nav-rules-action-btn bsky-nav-rules-deny" data-action="deny">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M18 6L6 18M6 6l12 12"/>
              </svg>
              Deny
            </button>
          </div>
          <div class="bsky-nav-rules-dropdown-categories">
            ${categories.length > 0
              ? categories.map((cat, index) => {
                  const color = this.getColorForCategory(cat);
                  const isDark = isDarkTheme();
                  const sc = isDark ? 'rgba(255,255,255,0.9)' : 'rgba(0,0,0,0.9)';
                  const shadow = `1px 1px 0 ${sc}, -1px -1px 0 ${sc}, 1px -1px 0 ${sc}, -1px 1px 0 ${sc}`;
                  return `
                  <button class="bsky-nav-rules-category-btn${activeCategory === cat ? ' selected' : ''}" data-category="${this.escapeHtml(cat)}" style="color: ${color}; text-shadow: ${shadow}">
                    ${this.escapeHtml(cat)}
                  </button>
                `;
                }).join('')
              : '<div class="bsky-nav-rules-no-categories">No rule categories defined.<br>Create one in Settings → Rules.</div>'
            }
          </div>
          <div class="bsky-nav-rules-list-option" style="display: none;">
            <label>
              <input type="checkbox" class="bsky-nav-rules-add-to-list-checkbox" checked>
              <span class="bsky-nav-rules-list-option-text">Add to list "<span class="bsky-nav-rules-list-name"></span>"</span>
            </label>
          </div>
          <div class="bsky-nav-rules-dropdown-footer">
            <input type="text" class="bsky-nav-rules-quick-filter" placeholder="${categories.length > 0 ? 'Type # or name...' : 'Create first category...'}" autocomplete="off" spellcheck="false">
            <button class="bsky-nav-rules-create-btn" title="Create new category">+</button>
            <button class="bsky-nav-rules-cancel-btn">Cancel</button>
          </div>
        </div>
        ${hasLists ? `
        <div class="bsky-nav-rules-tab-content bsky-nav-rules-tab-lists">
          <div class="bsky-nav-rules-dropdown-lists">
            <div class="bsky-nav-rules-lists-loading">Loading lists...</div>
          </div>
          <div class="bsky-nav-rules-dropdown-footer">
            <button class="bsky-nav-rules-cancel-btn">Cancel</button>
          </div>
        </div>
        ` : ''}
      </div>
    `);

    // Position dropdown near the top of the element
    dropdown.css({
      position: 'fixed',
      top: buttonRect.top + 'px',
      left: buttonRect.left + 'px',
      zIndex: 10001
    });

    $('body').append(dropdown);

    // Track selected action (default to allow)
    let selectedAction = 'allow';
    dropdown.find('.bsky-nav-rules-allow').addClass('selected');

    // Action button handlers
    dropdown.find('.bsky-nav-rules-action-btn').on('click', function() {
      dropdown.find('.bsky-nav-rules-action-btn').removeClass('selected');
      $(this).addClass('selected');
      selectedAction = $(this).data('action');
    });

    // Helper to close dropdown and cleanup
    const closeDropdown = () => {
      dropdown.remove();
      this.rulesDropdownActive = false;
      $(document).off('mousedown.rulesDropdown');
      $(document).off('keydown.rulesDropdown');
    };

    // Cancel button handler
    dropdown.find('.bsky-nav-rules-cancel-btn').on('click', () => {
      closeDropdown();
    });

    // Helper to add the appropriate rule type
    const addRule = (category, action) => {
      if (isContentRule) {
        this.addContentToRules(selectedText, category, action);
      } else {
        this.addAuthorToRules(handle, category, action);
      }
    };

    // Tab switching (if lists are available)
    if (hasLists) {
      let listsLoaded = false;

      dropdown.find('.bsky-nav-rules-tab').on('click', async (e) => {
        const tab = $(e.target).data('tab');
        dropdown.find('.bsky-nav-rules-tab').removeClass('active');
        $(e.target).addClass('active');
        dropdown.find('.bsky-nav-rules-tab-content').removeClass('active');
        dropdown.find(`.bsky-nav-rules-tab-${tab}`).addClass('active');

        // Load lists on first switch to lists tab (force refresh to get latest)
        if (tab === 'lists' && !listsLoaded) {
          listsLoaded = true;
          const listsContainer = dropdown.find('.bsky-nav-rules-dropdown-lists');
          listsContainer.html('<div class="bsky-nav-rules-loading">Loading lists...</div>');

          try {
            const listNames = await listCache.getListNames(true); // Force refresh

            if (listNames.length === 0) {
              listsContainer.html('<div class="bsky-nav-rules-no-lists">No lists found.<br>Create one in Bluesky settings.</div>');
            } else {
              listsContainer.empty();
              for (const name of listNames) {
                const btn = $('<button class="bsky-nav-rules-list-btn"></button>')
                  .attr('data-list', name)
                  .text(name);
                listsContainer.append(btn);
              }

              // List button click handler
              listsContainer.find('.bsky-nav-rules-list-btn').on('click', async (e) => {
                const listName = $(e.target).data('list');
                const btn = $(e.target);

                // Show loading state
                btn.text('Adding...').prop('disabled', true);

                try {
                  // Resolve handle to DID
                  const did = await this.api.resolveHandleToDid(handle);
                  if (!did) {
                    throw new Error('Could not resolve handle');
                  }

                  // Get list URI
                  const listUri = await listCache.getListUri(listName);
                  if (!listUri) {
                    throw new Error('Could not find list');
                  }

                  // Add to list
                  await this.api.addToList(listUri, did);

                  // Invalidate cache so list membership updates
                  listCache.invalidate(listName);

                  closeDropdown();

                  // Show success toast if available
                  if (typeof showToast === 'function') {
                    showToast(`Added @${handle} to ${listName}`);
                  }
                } catch (error) {
                  console.error('Failed to add to list:', error);
                  btn.text(listName).prop('disabled', false);
                  alert(`Failed to add to list: ${error.message}`);
                }
              });
            }
          } catch (error) {
            console.error('Failed to load lists:', error);
            dropdown.find('.bsky-nav-rules-dropdown-lists').html(
              '<div class="bsky-nav-rules-no-lists">Failed to load lists.</div>'
            );
          }
        }
      });
    }

    // Helper to add author based on checkbox state
    const addToListCheckbox = dropdown.find('.bsky-nav-rules-add-to-list-checkbox');
    const addAuthorToCategory = async (category) => {
      const backingList = !isContentRule && this.state.rules?._backingLists?.[category];
      const shouldAddToList = backingList && this.api && this.state.listCache && addToListCheckbox.is(':checked');

      if (shouldAddToList) {
        // Add to list via API
        await this.addAuthorToList(handle, backingList);
      } else {
        // Add to local rules
        addRule(category, selectedAction);
      }
      closeDropdown();
    };

    // Category button handlers
    dropdown.find('.bsky-nav-rules-category-btn').on('click', async (e) => {
      const category = $(e.target).data('category');
      await addAuthorToCategory(category);
    });

    // Quick filter input reference
    const quickFilterInput = dropdown.find('.bsky-nav-rules-quick-filter');

    // Create new category handler (uses quick filter input value)
    dropdown.find('.bsky-nav-rules-create-btn').on('click', () => {
      const newCategory = quickFilterInput.val().trim();
      // Only create if it's not purely numeric and not empty
      if (newCategory && !/^\d+$/.test(newCategory)) {
        addRule(newCategory, selectedAction);
        closeDropdown();
      }
    });

    // Prevent dropdown from triggering hover card close
    dropdown.on('mousedown mouseup click', (e) => {
      e.stopPropagation();
    });

    // Close dropdown when clicking outside
    const closeHandler = (e) => {
      if (!$(e.target).closest('.bsky-nav-rules-dropdown').length &&
          !$(e.target).closest('.bsky-nav-add-to-rules-btn').length) {
        closeDropdown();
      }
    };
    setTimeout(() => {
      $(document).on('mousedown.rulesDropdown', closeHandler);
    }, 100);

    // Keyboard handler for quick filter (supports both number and text entry)
    const categoryButtons = dropdown.find('.bsky-nav-rules-category-btn');
    let numTimeout = null;

    // Helper to update the "add to list" checkbox visibility
    const listOptionEl = dropdown.find('.bsky-nav-rules-list-option');
    const listNameEl = dropdown.find('.bsky-nav-rules-list-name');
    const updateListOption = (category) => {
      if (isContentRule || !category) {
        listOptionEl.hide();
        return;
      }
      const backingList = this.state.rules?._backingLists?.[category];
      if (backingList && this.api && this.state.listCache) {
        listNameEl.text(backingList);
        listOptionEl.show();
      } else {
        listOptionEl.hide();
      }
    };

    const selectCategory = (index) => {
      if (index >= 0 && index < categoryButtons.filter(':visible').length) {
        categoryButtons.removeClass('selected');
        const visibleButtons = categoryButtons.filter(':visible');
        const selected = visibleButtons.eq(index);
        selected.addClass('selected');
        selected[0].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        updateListOption(selected.data('category'));
      }
    };

    const filterCategories = (filterText) => {
      const lowerFilter = filterText.toLowerCase();
      let visibleCount = 0;
      let firstVisible = null;

      categoryButtons.each(function() {
        const btn = $(this);
        const category = btn.data('category').toLowerCase();
        const matches = category.includes(lowerFilter);
        btn.toggle(matches);
        if (matches) {
          visibleCount++;
          if (!firstVisible) firstVisible = btn;
        }
      });

      // Auto-select first visible match
      if (firstVisible) {
        categoryButtons.removeClass('selected');
        firstVisible.addClass('selected');
        updateListOption(firstVisible.data('category'));
      } else {
        updateListOption(null);
      }

      // Update create button visibility - show if filter could be a new category
      const createBtn = dropdown.find('.bsky-nav-rules-create-btn');
      const isNewCategory = filterText && !/^\d+$/.test(filterText) &&
        !categories.some(cat => cat.toLowerCase() === lowerFilter);
      createBtn.toggle(isNewCategory);

      return { visibleCount, firstVisible };
    };

    const processInput = () => {
      const val = quickFilterInput.val();

      // Pure numeric input - select by number
      if (/^\d+$/.test(val)) {
        const num = parseInt(val);
        // Show all categories when doing numeric selection
        categoryButtons.show();
        if (num > 0 && num <= categoryButtons.length) {
          selectCategory(num - 1);
        }
        // Hide create button for pure numbers
        dropdown.find('.bsky-nav-rules-create-btn').hide();
      } else if (val) {
        // Text input - filter categories
        filterCategories(val);
      } else {
        // Empty - show all
        categoryButtons.show();
        dropdown.find('.bsky-nav-rules-create-btn').show();
      }
    };

    // Input event handler for real-time filtering
    quickFilterInput.on('input', () => {
      // Clear any pending number timeout
      if (numTimeout) clearTimeout(numTimeout);
      processInput();
    });

    // Focus the input when dropdown opens
    setTimeout(() => quickFilterInput.focus(), 50);

    // Show list option for initially selected category (if any)
    if (activeCategory) {
      updateListOption(activeCategory);
    }

    const keyHandler = (e) => {
      // Handle Enter key
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();

        const val = quickFilterInput.val().trim();
        const selected = dropdown.find('.bsky-nav-rules-category-btn.selected:visible');

        if (selected.length) {
          // Select the highlighted category - use helper for list support
          const category = selected.data('category');
          addAuthorToCategory(category);
        } else if (val && !/^\d+$/.test(val)) {
          // Create new category if text entered and no match (no backing list)
          addRule(val, selectedAction);
          closeDropdown();
        }
        return;
      }

      // Escape closes dropdown
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeDropdown();
        return;
      }

      // Arrow keys for navigation
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();

        const visibleButtons = categoryButtons.filter(':visible');
        if (visibleButtons.length === 0) return;

        const currentSelected = visibleButtons.filter('.selected');
        let currentIndex = currentSelected.length ? visibleButtons.index(currentSelected) : -1;

        if (e.key === 'ArrowDown') {
          currentIndex = (currentIndex + 1) % visibleButtons.length;
        } else {
          currentIndex = currentIndex <= 0 ? visibleButtons.length - 1 : currentIndex - 1;
        }

        categoryButtons.removeClass('selected');
        visibleButtons.eq(currentIndex).addClass('selected');
        visibleButtons[currentIndex].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return;
      }

      // Tab to toggle allow/deny
      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        const allowBtn = dropdown.find('.bsky-nav-rules-allow');
        const denyBtn = dropdown.find('.bsky-nav-rules-deny');
        if (allowBtn.hasClass('selected')) {
          allowBtn.removeClass('selected');
          denyBtn.addClass('selected');
          selectedAction = 'deny';
        } else {
          denyBtn.removeClass('selected');
          allowBtn.addClass('selected');
          selectedAction = 'allow';
        }
        return;
      }
    };
    $(document).on('keydown.rulesDropdown', keyHandler);
  }

  /**
   * Parse rule categories from config text
   */
  parseRuleCategories(configText) {
    const categories = [];
    const lines = configText.split('\n');
    for (const line of lines) {
      // Match "[category]" or "[category -> List Name]" and extract just the category name
      const match = line.trim().match(/^\[([^\]]+?)(?:\s*(?:->|→)\s*.*)?\]$/);
      if (match) {
        categories.push(match[1].trim());
      }
    }
    return categories;
  }

  /**
   * Show choice popup for adding to a list-backed category
   * @param {Element} targetEl - Element to position popup near
   * @param {string} handle - Handle to add
   * @param {string} category - Category name
   * @param {string} backingList - Name of the backing list
   * @param {string} action - 'allow' or 'deny'
   * @param {Function} closeParentDropdown - Function to close the parent dropdown
   * @param {Function} addRuleCallback - Function to add rule to local config
   */
  showListBackedAddChoice(targetEl, handle, category, backingList, action, closeParentDropdown, addRuleCallback) {
    // Remove any existing choice popup
    $('.bsky-nav-list-choice-popup').remove();

    const rect = targetEl.getBoundingClientRect();

    const popup = $(`
      <div class="bsky-nav-list-choice-popup">
        <div class="bsky-nav-list-choice-header">
          Add @${this.escapeHtml(handle)} to "${this.escapeHtml(category)}"
        </div>
        <div class="bsky-nav-list-choice-info">
          This category is backed by list "${this.escapeHtml(backingList)}"
        </div>
        <div class="bsky-nav-list-choice-buttons">
          <button class="bsky-nav-list-choice-btn primary" data-choice="list">
            Add to List
          </button>
          <button class="bsky-nav-list-choice-btn secondary" data-choice="rules">
            Add to Rules Only
          </button>
        </div>
      </div>
    `);

    popup.css({
      position: 'fixed',
      top: (rect.bottom + 5) + 'px',
      left: rect.left + 'px',
      zIndex: 10002
    });

    $('body').append(popup);

    // Handle button clicks
    popup.find('.bsky-nav-list-choice-btn').on('click', async (e) => {
      const choice = $(e.target).data('choice');
      popup.remove();

      if (choice === 'list') {
        // Add to list via API
        await this.addAuthorToList(handle, backingList);
        closeParentDropdown();
      } else {
        // Add to local rules only
        addRuleCallback(category, action);
        closeParentDropdown();
      }
    });

    // Close on click outside
    setTimeout(() => {
      $(document).one('mousedown.listChoice', (e) => {
        if (!$(e.target).closest('.bsky-nav-list-choice-popup').length) {
          popup.remove();
        }
      });
    }, 100);

    // Close on Escape
    $(document).one('keydown.listChoice', (e) => {
      if (e.key === 'Escape') {
        popup.remove();
      }
    });
  }

  /**
   * Parse duration string to milliseconds
   * @param {string} duration - Duration like '1h', '6h', '1d', '7d', '30d'
   * @returns {number} Milliseconds
   */
  parseDurationToMs(duration) {
    const match = duration.match(/^(\d+)([hd])$/);
    if (!match) return 24 * 60 * 60 * 1000; // Default 1 day
    const value = parseInt(match[1]);
    const unit = match[2];
    if (unit === 'h') return value * 60 * 60 * 1000;
    if (unit === 'd') return value * 24 * 60 * 60 * 1000;
    return 24 * 60 * 60 * 1000;
  }

  /**
   * Format duration string for display
   * @param {string} duration - Duration like '1h', '1d'
   * @returns {string} Human readable like '1 hour', '1 day'
   */
  formatDurationLabel(duration) {
    const labels = {
      '1h': '1 hour',
      '6h': '6 hours',
      '12h': '12 hours',
      '1d': '1 day',
      '3d': '3 days',
      '7d': '7 days',
      '14d': '14 days',
      '30d': '30 days',
    };
    return labels[duration] || duration;
  }

  /**
   * Show popup to confirm timing out an author
   * @param {jQuery} item - The post element
   */
  showTimeoutPopup(item) {
    // Remove any existing timeout popup
    $('.bsky-nav-timeout-popup').remove();

    const handle = this.getAuthorHandle(item);
    if (!handle) {
      console.warn('Could not get author handle for timeout');
      return;
    }

    // Check if author is already timed out
    if (this.isTimedOut(handle)) {
      // Show option to remove timeout instead
      this.showRemoveTimeoutPopup(item, handle);
      return;
    }

    const defaultDuration = this.config.get('timeoutDefaultDuration') || '1d';
    const durations = ['1h', '6h', '12h', '1d', '3d', '7d', '14d', '30d'];

    const rect = item[0].getBoundingClientRect();

    const popup = $(`
      <div class="bsky-nav-timeout-popup">
        <div class="bsky-nav-timeout-header">
          Timeout @${this.escapeHtml(handle)}
        </div>
        <div class="bsky-nav-timeout-body">
          <label class="bsky-nav-timeout-label">
            Duration:
            <select class="bsky-nav-timeout-select">
              ${durations.map(d => `<option value="${d}" ${d === defaultDuration ? 'selected' : ''}>${this.formatDurationLabel(d)}</option>`).join('')}
            </select>
          </label>
        </div>
        <div class="bsky-nav-timeout-buttons">
          <button class="bsky-nav-timeout-btn cancel">Cancel</button>
          <button class="bsky-nav-timeout-btn confirm">Timeout</button>
        </div>
      </div>
    `);

    popup.css({
      position: 'fixed',
      top: Math.min(rect.top, window.innerHeight - 200) + 'px',
      left: Math.min(rect.left + 50, window.innerWidth - 250) + 'px',
      zIndex: 10002
    });

    $('body').append(popup);

    // Handle confirm
    popup.find('.bsky-nav-timeout-btn.confirm').on('click', () => {
      const duration = popup.find('.bsky-nav-timeout-select').val();
      this.addTimeout(handle, duration);
      popup.remove();
      $(document).off('.timeout');
    });

    // Handle cancel
    popup.find('.bsky-nav-timeout-btn.cancel').on('click', () => {
      popup.remove();
      $(document).off('.timeout');
    });

    // Close on click outside
    setTimeout(() => {
      $(document).on('mousedown.timeout', (e) => {
        if (!$(e.target).closest('.bsky-nav-timeout-popup').length) {
          popup.remove();
          $(document).off('.timeout');
        }
      });
    }, 100);

    // Close on Escape
    $(document).on('keydown.timeout', (e) => {
      if (e.key === 'Escape') {
        popup.remove();
        $(document).off('.timeout');
      }
    });
  }

  /**
   * Show popup to remove an existing timeout
   * @param {jQuery} item - The post element
   * @param {string} handle - The author handle
   */
  showRemoveTimeoutPopup(item, handle) {
    const rect = item[0].getBoundingClientRect();
    const expiresAt = this.state.timeouts[handle];
    const expiresDate = new Date(expiresAt);
    const timeRemaining = this.formatTimeRemaining(expiresAt - Date.now());

    const popup = $(`
      <div class="bsky-nav-timeout-popup">
        <div class="bsky-nav-timeout-header">
          @${this.escapeHtml(handle)} is timed out
        </div>
        <div class="bsky-nav-timeout-body">
          <div class="bsky-nav-timeout-info">
            Expires in ${timeRemaining}
          </div>
        </div>
        <div class="bsky-nav-timeout-buttons">
          <button class="bsky-nav-timeout-btn cancel">Keep Timeout</button>
          <button class="bsky-nav-timeout-btn confirm">Remove Timeout</button>
        </div>
      </div>
    `);

    popup.css({
      position: 'fixed',
      top: Math.min(rect.top, window.innerHeight - 200) + 'px',
      left: Math.min(rect.left + 50, window.innerWidth - 250) + 'px',
      zIndex: 10002
    });

    $('body').append(popup);

    // Handle remove timeout
    popup.find('.bsky-nav-timeout-btn.confirm').on('click', () => {
      this.removeTimeout(handle);
      popup.remove();
      $(document).off('.timeout');
    });

    // Handle cancel
    popup.find('.bsky-nav-timeout-btn.cancel').on('click', () => {
      popup.remove();
      $(document).off('.timeout');
    });

    // Close on click outside
    setTimeout(() => {
      $(document).on('mousedown.timeout', (e) => {
        if (!$(e.target).closest('.bsky-nav-timeout-popup').length) {
          popup.remove();
          $(document).off('.timeout');
        }
      });
    }, 100);

    // Close on Escape
    $(document).on('keydown.timeout', (e) => {
      if (e.key === 'Escape') {
        popup.remove();
        $(document).off('.timeout');
      }
    });
  }

  /**
   * Show confirmation popup for following/unfollowing an author
   * @param {jQuery} item - The post element
   * @param {boolean} isFollow - True for follow, false for unfollow
   */
  showFollowConfirmation(item, isFollow) {
    // Remove any existing follow popup
    $('.bsky-nav-follow-popup').remove();

    const handle = this.getAuthorHandle(item);
    if (!handle) {
      console.warn('Could not get author handle for follow action');
      return;
    }

    const action = isFollow ? 'Follow' : 'Unfollow';
    const rect = item[0].getBoundingClientRect();

    const popup = $(`
      <div class="bsky-nav-follow-popup bsky-nav-timeout-popup">
        <div class="bsky-nav-timeout-header">
          ${action} @${this.escapeHtml(handle)}?
        </div>
        <div class="bsky-nav-timeout-buttons">
          <button class="bsky-nav-timeout-btn cancel">Cancel</button>
          <button class="bsky-nav-timeout-btn confirm">${action}</button>
        </div>
      </div>
    `);

    popup.css({
      position: 'fixed',
      top: Math.min(rect.top, window.innerHeight - 150) + 'px',
      left: Math.min(rect.left + 50, window.innerWidth - 250) + 'px',
      zIndex: 10002
    });

    $('body').append(popup);

    // Block main input handler while popup is open
    this.isPopupVisible = true;

    const closePopup = () => {
      popup.remove();
      $(document).off('.follow');
      this.isPopupVisible = false;
    };

    // Handle confirm
    popup.find('.bsky-nav-timeout-btn.confirm').on('click', () => {
      closePopup();
      this.executeFollowAction(item, isFollow, handle);
    });

    // Handle cancel
    popup.find('.bsky-nav-timeout-btn.cancel').on('click', () => {
      closePopup();
    });

    // Close on click outside
    setTimeout(() => {
      $(document).on('mousedown.follow', (e) => {
        if (!$(e.target).closest('.bsky-nav-follow-popup').length) {
          closePopup();
        }
      });
    }, 100);

    // Handle Enter to confirm, Escape to cancel
    $(document).on('keydown.follow', (e) => {
      if (e.key === 'Escape') {
        closePopup();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        closePopup();
        this.executeFollowAction(item, isFollow, handle);
      }
    });
  }

  /**
   * Execute the follow/unfollow action by triggering the hover card and clicking the button
   * Falls back to direct API call if hover card doesn't appear
   * @param {jQuery} item - The post element
   * @param {boolean} isFollow - True for follow, false for unfollow
   * @param {string} handle - The author's handle
   */
  async executeFollowAction(item, isFollow, handle) {
    // Find the profile link specifically for this handle
    const $item = $(item);
    const allProfileLinks = $item.find('a[href*="/profile/"]');

    // Find link that matches the target handle
    let profileLink = null;
    allProfileLinks.each((i, el) => {
      const href = $(el).attr('href') || '';
      // Match /profile/handle or /profile/handle/...
      const match = href.match(/\/profile\/([^/]+)/);
      if (match && match[1] === handle) {
        // Prefer non-avatar links for better popup positioning
        if (!profileLink || $(el).find('img').length === 0) {
          profileLink = el;
        }
      }
    });

    if (!profileLink) {
      // No profile link found - use API directly
      await this.executeFollowViaAPI(handle, isFollow);
      return;
    }

    // Trigger hover on the specific profile link
    const rect = profileLink.getBoundingClientRect();
    const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

    const pointerOptions = {
      bubbles: true,
      cancelable: true,
      view: pageWindow,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      pointerType: 'mouse',
    };

    const mouseOptions = {
      bubbles: true,
      cancelable: true,
      view: pageWindow,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    };

    profileLink.dispatchEvent(new PointerEvent('pointerenter', { ...pointerOptions, bubbles: false }));
    profileLink.dispatchEvent(new PointerEvent('pointerover', pointerOptions));
    profileLink.dispatchEvent(new MouseEvent('mouseenter', { ...mouseOptions, bubbles: false }));
    profileLink.dispatchEvent(new MouseEvent('mouseover', mouseOptions));

    // Wait for hover card to appear and click the follow/unfollow button
    const buttonLabel = isFollow ? 'Follow' : 'Following';
    const maxAttempts = 15; // Reduced since we have API fallback
    let attempts = 0;

    const dismissHoverCard = () => {
      profileLink.dispatchEvent(new PointerEvent('pointerout', pointerOptions));
      profileLink.dispatchEvent(new PointerEvent('pointerleave', { ...pointerOptions, bubbles: false }));
      profileLink.dispatchEvent(new MouseEvent('mouseout', mouseOptions));
      profileLink.dispatchEvent(new MouseEvent('mouseleave', { ...mouseOptions, bubbles: false }));
    };

    const tryClickButton = async () => {
      attempts++;
      // Look for the follow button in the hover card
      // Try multiple selectors: data-testid is more reliable than aria-label
      const buttonTestId = isFollow ? 'followBtn' : 'unfollowBtn';
      const hoverCard = document.querySelector('div[data-testid="profileHoverCard"]');

      let followBtn = null;
      if (hoverCard) {
        // First try data-testid (most reliable)
        followBtn = hoverCard.querySelector(`button[data-testid="${buttonTestId}"]`);
        // Fallback to aria-label
        if (!followBtn) {
          followBtn = hoverCard.querySelector(`button[aria-label="${buttonLabel}"]`);
        }
      }

      if (followBtn) {
        followBtn.click();
        // Dismiss hover card after action
        setTimeout(dismissHoverCard, 300);
        return;
      }

      // Also check our custom profile card
      const customCardBtn = document.querySelector(
        `.bsky-nav-profile-card button[aria-label="${buttonLabel}"]`
      );
      if (customCardBtn) {
        customCardBtn.click();
        setTimeout(() => {
          const card = document.querySelector('.bsky-nav-profile-card');
          if (card) card.remove();
        }, 300);
        return;
      }

      if (attempts < maxAttempts) {
        setTimeout(tryClickButton, 100);
      } else {
        // Hover card didn't appear - fall back to API
        dismissHoverCard();
        await this.executeFollowViaAPI(handle, isFollow);
      }
    };

    // Start trying after a short delay for the hover card to appear
    setTimeout(tryClickButton, 200);
  }

  /**
   * Follow/unfollow a user directly via the Bluesky API
   * @param {string} handle - The user's handle
   * @param {boolean} isFollow - True for follow, false for unfollow
   */
  async executeFollowViaAPI(handle, isFollow) {
    try {
      // Get follow status and DID
      const { did, followUri } = await this.api.getFollowStatus(handle);

      if (isFollow) {
        if (followUri) {
          this.showRuleAddedNotification(`Already following @${handle}`, 'info');
          return;
        }
        await this.api.follow(did);
        followedAccounts.setFollowed(did, true);
        this.showRuleAddedNotification(`Followed @${handle}`, 'success');
      } else {
        if (!followUri) {
          this.showRuleAddedNotification(`Not following @${handle}`, 'info');
          return;
        }
        await this.api.unfollow(followUri);
        followedAccounts.setFollowed(did, false);
        this.showRuleAddedNotification(`Unfollowed @${handle}`, 'success');
      }
    } catch (error) {
      console.error(`Failed to ${isFollow ? 'follow' : 'unfollow'} @${handle}:`, error);
      this.showRuleAddedNotification(`Failed to ${isFollow ? 'follow' : 'unfollow'} @${handle}`, 'error');
    }
  }

  /**
   * Format remaining time for display
   * @param {number} ms - Milliseconds remaining
   * @returns {string} Human readable time remaining
   */
  formatTimeRemaining(ms) {
    if (ms <= 0) return 'expired';
    const hours = Math.floor(ms / (1000 * 60 * 60));
    const days = Math.floor(hours / 24);
    const remainingHours = hours % 24;

    if (days > 0) {
      return remainingHours > 0 ? `${days}d ${remainingHours}h` : `${days} day${days > 1 ? 's' : ''}`;
    }
    if (hours > 0) {
      return `${hours} hour${hours > 1 ? 's' : ''}`;
    }
    const minutes = Math.floor(ms / (1000 * 60));
    return `${minutes} minute${minutes !== 1 ? 's' : ''}`;
  }

  /**
   * Add a timeout for an author
   * @param {string} handle - Author handle
   * @param {string} duration - Duration string like '1h', '1d'
   */
  addTimeout(handle, duration) {
    const durationMs = this.parseDurationToMs(duration);
    const expiresAt = Date.now() + durationMs;

    // Create new timeouts object with the new timeout
    const currentTimeouts = this.state.timeouts || {};
    const newTimeouts = { ...currentTimeouts, [handle]: expiresAt };

    // Use updateState for proper state persistence, sync to remote immediately
    this.state.stateManager.updateState({ timeouts: newTimeouts });
    this.state.stateManager.saveStateImmediately(true, true);

    // Trigger filter refresh and start enforcement interval
    this.filterItems();
    this.updateFilterEnforcement();
  }

  /**
   * Remove a timeout for an author
   * @param {string} handle - Author handle
   */
  removeTimeout(handle) {
    if (!this.state.timeouts) return;

    // Create new timeouts object without this handle
    const { [handle]: _removed, ...remainingTimeouts } = this.state.timeouts;

    // Use updateState for proper state persistence, sync to remote immediately
    this.state.stateManager.updateState({ timeouts: remainingTimeouts });
    this.state.stateManager.saveStateImmediately(true, true);

    // Trigger filter refresh and update enforcement (may stop interval if no more timeouts)
    this.filterItems();
    this.updateFilterEnforcement();
  }

  /**
   * Check if an author is currently timed out
   * @param {string} handle - Author handle
   * @returns {boolean} True if timed out (does not modify state - use cleanupExpiredTimeouts for cleanup)
   */
  isTimedOut(handle) {
    if (!this.state.timeouts) {
      return false;
    }
    const expiresAt = this.state.timeouts[handle];
    if (!expiresAt) {
      return false;
    }

    // Just check if expired, don't modify state here (cleanup happens separately)
    return Date.now() < expiresAt;
  }

  /**
   * Clean up all expired timeouts
   * @returns {number} Number of expired timeouts removed
   */
  cleanupExpiredTimeouts() {
    if (!this.state.timeouts) return 0;

    const now = Date.now();
    const currentTimeouts = this.state.timeouts;
    const activeTimeouts = {};
    let removed = 0;

    for (const [handle, expiresAt] of Object.entries(currentTimeouts)) {
      if (now < expiresAt) {
        activeTimeouts[handle] = expiresAt;
      } else {
        removed++;
      }
    }

    if (removed > 0) {
      // Use updateState for proper state persistence, sync to remote immediately
      this.state.stateManager.updateState({ timeouts: activeTimeouts });
      this.state.stateManager.saveStateImmediately(true, true);
    }

    return removed;
  }

  /**
   * Show dropdown to select which rule category to remove the author from
   * @param {DOMRect} buttonRect - Position rect
   * @param {string} handle - Handle to remove
   */
  showRemoveFromRulesDropdown(buttonRect, handle) {
    // Remove any existing dropdown
    $('.bsky-nav-rules-dropdown').remove();

    // Disable global keyboard handling
    this.rulesDropdownActive = true;

    // Find categories where author exists
    const categoriesWithAuthor = this.findCategoriesWithAuthor(handle);

    if (categoriesWithAuthor.length === 0) {
      this.showRuleAddedNotification(`@${handle} not found in any rule set`, 'info');
      this.rulesDropdownActive = false;
      return;
    }

    // Create dropdown
    const dropdown = $(`
      <div class="bsky-nav-rules-dropdown">
        <div class="bsky-nav-rules-dropdown-header">Remove @${this.escapeHtml(handle)} from:</div>
        <div class="bsky-nav-rules-dropdown-categories">
          ${categoriesWithAuthor.map(({ category, inList, inRules, listName }) => {
            const color = this.getColorForCategory(category);
            const isDark = isDarkTheme();
            const sc = isDark ? 'rgba(255,255,255,0.9)' : 'rgba(0,0,0,0.9)';
            const shadow = `1px 1px 0 ${sc}, -1px -1px 0 ${sc}, 1px -1px 0 ${sc}, -1px 1px 0 ${sc}`;
            const location = inList && inRules ? `(list & rules)` : inList ? `(list: ${listName})` : `(rules)`;
            return `
            <button class="bsky-nav-rules-category-btn bsky-nav-rules-remove-btn"
                    data-category="${this.escapeHtml(category)}"
                    data-in-list="${inList}"
                    data-in-rules="${inRules}"
                    data-list-name="${this.escapeHtml(listName || '')}"
                    style="color: ${color}; text-shadow: ${shadow}">
              ${this.escapeHtml(category)} <span class="bsky-nav-rules-location">${this.escapeHtml(location)}</span>
            </button>
          `;
          }).join('')}
        </div>
        <div class="bsky-nav-rules-dropdown-footer">
          <button class="bsky-nav-rules-cancel-btn">Cancel</button>
        </div>
      </div>
    `);

    // Position dropdown
    dropdown.css({
      position: 'fixed',
      top: buttonRect.top + 'px',
      left: buttonRect.left + 'px',
      zIndex: 10001
    });

    $('body').append(dropdown);

    // Helper to close dropdown
    const closeDropdown = () => {
      dropdown.remove();
      this.rulesDropdownActive = false;
      $(document).off('mousedown.rulesDropdown');
      $(document).off('keydown.rulesDropdown');
    };

    // Handle category button clicks
    dropdown.find('.bsky-nav-rules-remove-btn').on('click', async (e) => {
      const btn = $(e.currentTarget);
      const category = btn.data('category');
      const inList = btn.data('in-list');
      const inRules = btn.data('in-rules');
      const listName = btn.data('list-name');

      btn.text('Removing...').prop('disabled', true);

      await this.removeAuthorFromCategory(handle, category, inList, inRules, listName);
      closeDropdown();
    });

    // Handle cancel button click
    dropdown.find('.bsky-nav-rules-cancel-btn').on('click', () => {
      closeDropdown();
    });

    // Prevent dropdown from triggering hover card close
    dropdown.on('mousedown mouseup click', (e) => {
      e.stopPropagation();
    });

    // Close on click outside
    setTimeout(() => {
      $(document).on('mousedown.rulesDropdown', (e) => {
        if (!$(e.target).closest('.bsky-nav-rules-dropdown').length) {
          closeDropdown();
        }
      });
    }, 100);

    // Handle keyboard
    $(document).on('keydown.rulesDropdown', (e) => {
      if (e.key === 'Escape') {
        closeDropdown();
        e.preventDefault();
      } else if (e.key === 'Enter') {
        // Remove from first category
        const firstBtn = dropdown.find('.bsky-nav-rules-remove-btn').first();
        if (firstBtn.length) {
          firstBtn.trigger('click');
        }
        e.preventDefault();
      }
    });
  }

  /**
   * Find all categories where the author exists (in list or rules)
   * @param {string} handle - Handle to search for
   * @returns {Array<{ category: string, inList: boolean, inRules: boolean, listName: string|null }>}
   */
  findCategoriesWithAuthor(handle) {
    const results = [];
    const rules = this.state.rules;
    if (!rules) return results;

    const normalizedHandle = handle.replace(/^@/, '').toLowerCase();

    for (const category of Object.keys(rules).filter(k => !k.startsWith('_'))) {
      const categoryRules = rules[category];
      if (!Array.isArray(categoryRules)) continue;

      const backingList = rules._backingLists?.[category];
      let inList = false;
      let inRules = false;

      // Check if in backing list
      if (backingList && this.state.listCache) {
        const isInListSync = this.state.listCache.isInListSync(handle, backingList);
        if (isInListSync === true) {
          inList = true;
        }
      }

      // Check if in local rules
      for (const rule of categoryRules) {
        if (rule.type === 'from') {
          const ruleHandle = rule.value.replace(/^@/, '').toLowerCase();
          if (ruleHandle === normalizedHandle || ruleHandle === normalizedHandle.split('.')[0]) {
            inRules = true;
            break;
          }
        }
      }

      if (inList || inRules) {
        results.push({ category, inList, inRules, listName: backingList || null });
      }
    }

    return results;
  }

  /**
   * Remove an author from a category (both list and rules if present)
   * @param {string} handle - Handle to remove
   * @param {string} category - Category name
   * @param {boolean} inList - Whether author is in the backing list
   * @param {boolean} inRules - Whether author is in local rules
   * @param {string|null} listName - Name of the backing list
   */
  async removeAuthorFromCategory(handle, category, inList, inRules, listName) {
    let removedFromList = false;
    let removedFromRules = false;

    // Remove from backing list if present
    if (inList && listName && this.api && this.state.listCache) {
      try {
        await this.removeAuthorFromList(handle, listName);
        removedFromList = true;
      } catch (error) {
        console.warn('Failed to remove from list:', error);
        this.showRuleAddedNotification(`Failed to remove from list: ${error.message}`, 'error');
      }
    }

    // Remove from local rules if present
    if (inRules) {
      this.removeAuthorFromRules(handle, category);
      removedFromRules = true;
    }

    // Show notification
    if (removedFromList && removedFromRules) {
      this.showRuleAddedNotification(`Removed @${handle} from "${category}" (list & rules)`);
    } else if (removedFromList) {
      this.showRuleAddedNotification(`Removed @${handle} from list "${listName}"`);
    } else if (removedFromRules) {
      this.showRuleAddedNotification(`Removed @${handle} from "${category}" rules`);
    }

    // Refresh highlights
    this.scheduleHighlightRefresh();
  }

  /**
   * Remove an author from a Bluesky list
   * @param {string} handle - Handle to remove (without @)
   * @param {string} listName - Name of the list
   */
  async removeAuthorFromList(handle, listName) {
    // Get the listitem URI for this member
    const listitemUri = await this.state.listCache.getMemberUri(handle, listName);
    if (!listitemUri) {
      throw new Error(`Member not found in list "${listName}"`);
    }

    // Remove from list via API
    await this.api.removeFromList(listitemUri);

    // Optimistically remove from local cache
    this.state.listCache.removeMemberFromCache(handle, listName);
  }

  /**
   * Remove an author rule from the config
   * @param {string} handle - Handle to remove
   * @param {string} category - Category name
   */
  removeAuthorFromRules(handle, category) {
    let rulesConfig = this.config.get('rulesConfig') || '';

    // Normalize handle for matching
    const normalizedHandle = handle.replace(/^@/, '').toLowerCase();

    // Find the section and remove the rule
    const lines = rulesConfig.split('\n');
    const newLines = [];
    let inTargetCategory = false;

    for (const line of lines) {
      // Check if this is the start of a category
      const sectionMatch = line.trim().match(/^\[([^\]]+?)(?:\s*(?:->|→)\s*.*)?\]$/);
      if (sectionMatch) {
        inTargetCategory = sectionMatch[1].trim().toLowerCase() === category.toLowerCase();
        newLines.push(line);
        continue;
      }

      // If we're in the target category, check if this is the rule to remove
      if (inTargetCategory) {
        const ruleMatch = line.trim().match(/^(allow|deny)\s+from\s+@?(.+)$/i);
        if (ruleMatch) {
          const ruleHandle = ruleMatch[2].toLowerCase();
          // Match full handle or short handle (without domain)
          if (ruleHandle === normalizedHandle ||
              ruleHandle === normalizedHandle.split('.')[0] ||
              ruleHandle + '.bsky.social' === normalizedHandle) {
            // Skip this line (remove the rule)
            continue;
          }
        }
      }

      newLines.push(line);
    }

    // Update config
    const newConfig = newLines.join('\n');
    this.config.set('rulesConfig', newConfig);

    // Update state
    if (this.state.parseRulesConfig) {
      this.state.rules = this.state.parseRulesConfig(newConfig);
    }
    // Mirror into persisted state (carrier for remote sync; main.js copies it back on load)
    this.state.stateManager?.updateState({ rulesConfig: newConfig });
  }

  /**
   * Add an author to a Bluesky list
   * @param {string} handle - Handle to add (without @)
   * @param {string} listName - Name of the list
   */
  async addAuthorToList(handle, listName) {
    try {
      // Get list URI
      const listUri = await this.state.listCache.getListUri(listName);
      if (!listUri) {
        this.showRuleAddedNotification(`List "${listName}" not found`, 'error');
        return false;
      }

      // Resolve handle to DID
      const cleanHandle = handle.replace(/^@/, '');
      const did = await this.api.resolveHandleToDid(cleanHandle);
      if (!did) {
        this.showRuleAddedNotification(`Could not resolve @${cleanHandle}`, 'error');
        return false;
      }

      // Add to list - returns the listitem URI needed for future deletion
      const listitemUri = await this.api.addToList(listUri, did);

      // Optimistically add to local cache with the listitem URI for immediate remove support
      this.state.listCache.addMemberToCache(cleanHandle, listName, listitemUri);

      // Refresh highlights to show the new member
      this.scheduleHighlightRefresh();

      this.showRuleAddedNotification(`Added @${cleanHandle} to list "${listName}"`);
      return true;
    } catch (error) {
      console.warn('Failed to add to list:', error);
      this.showRuleAddedNotification(`Failed to add to list: ${error.message}`, 'error');
      return false;
    }
  }

  /**
   * Add an author to the rules config
   */
  addAuthorToRules(handle, category, action) {
    let rulesConfig = this.config.get('rulesConfig') || '';

    // Format the rule
    const rule = `${action} from @${handle}`;

    // Check if this exact rule already exists anywhere in config
    if (rulesConfig.includes(rule)) {
      this.showRuleAddedNotification(`@${handle} already has this rule`);
      return;
    }

    // Check if author already has a rule in this category (with different action)
    const oppositeAction = action === 'allow' ? 'deny' : 'allow';
    const oppositeRule = `${oppositeAction} from @${handle}`;

    // Check if category exists
    const categoryHeader = `[${category}]`;
    let replacedOpposite = false;

    if (rulesConfig.includes(categoryHeader)) {
      // Add rule under existing category
      const lines = rulesConfig.split('\n');
      const newLines = [];
      let inCategory = false;
      let ruleAdded = false;

      for (const line of lines) {
        // Check if this line is the opposite rule in this category - replace it
        if (inCategory && line.trim() === oppositeRule) {
          newLines.push(rule);
          ruleAdded = true;
          replacedOpposite = true;
          continue;
        }

        newLines.push(line);
        if (line.trim() === categoryHeader) {
          inCategory = true;
        } else if (line.trim().startsWith('[')) {
          // Hit next category
          if (inCategory && !ruleAdded) {
            // Add rule before this category header
            newLines.splice(newLines.length - 1, 0, rule);
            ruleAdded = true;
          }
          inCategory = false;
        }
      }

      // If still in category at end, add rule
      if (inCategory && !ruleAdded) {
        newLines.push(rule);
      }

      rulesConfig = newLines.join('\n');

      if (replacedOpposite) {
        this.showRuleAddedNotification(`Updated @${handle} to ${action} in ${category}`);
      }
    } else {
      // Create new category with rule
      if (rulesConfig && !rulesConfig.endsWith('\n')) {
        rulesConfig += '\n';
      }
      rulesConfig += `\n${categoryHeader}\n${rule}`;
    }

    // Save config
    this.config.set('rulesConfig', rulesConfig);
    this.config.save();

    // Sync state for remote storage
    if (this.state.stateManager) {
      this.state.stateManager.saveStateImmediately(true, true);
    }

    // Show confirmation (unless we already showed an "Updated" message)
    if (!replacedOpposite) {
      this.showRuleAddedNotification(handle, category, action);
    }

    // Refresh UI with new rules
    this.onRulesChanged();
  }

  /**
   * Add content text to the rules config with word boundary matching
   * @param {string} text - The text to match
   * @param {string} category - The category to add the rule to
   * @param {string} action - Either 'allow' or 'deny'
   */
  addContentToRules(text, category, action) {
    let rulesConfig = this.config.get('rulesConfig') || '';

    // Escape special regex characters in the text
    const escapedText = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    // Wrap with word boundaries so "cat" doesn't match "scat" or "cats"
    const ruleValue = `\\b${escapedText}\\b`;

    // Format the rule (use explicit syntax since value contains regex)
    const rule = `${action} content "${ruleValue}"`;

    // Check if this exact rule already exists anywhere in config
    if (rulesConfig.includes(rule)) {
      this.showRuleAddedNotification(`"${text}" already has this rule`);
      return;
    }

    // Check if content already has a rule in this category (with different action)
    const oppositeAction = action === 'allow' ? 'deny' : 'allow';
    const oppositeRule = `${oppositeAction} content "${ruleValue}"`;

    // Check if category exists
    const categoryHeader = `[${category}]`;
    let replacedOpposite = false;

    if (rulesConfig.includes(categoryHeader)) {
      // Add rule under existing category
      const lines = rulesConfig.split('\n');
      const newLines = [];
      let inCategory = false;
      let ruleAdded = false;

      for (const line of lines) {
        // Check if this line is the opposite rule in this category - replace it
        if (inCategory && line.trim() === oppositeRule) {
          newLines.push(rule);
          ruleAdded = true;
          replacedOpposite = true;
          continue;
        }

        newLines.push(line);
        if (line.trim() === categoryHeader) {
          inCategory = true;
        } else if (line.trim().startsWith('[')) {
          // Hit next category
          if (inCategory && !ruleAdded) {
            // Add rule before this category header
            newLines.splice(newLines.length - 1, 0, rule);
            ruleAdded = true;
          }
          inCategory = false;
        }
      }

      // If still in category at end, add rule
      if (inCategory && !ruleAdded) {
        newLines.push(rule);
      }

      rulesConfig = newLines.join('\n');

      if (replacedOpposite) {
        this.showRuleAddedNotification(`Updated "${text}" to ${action} in ${category}`);
      }
    } else {
      // Create new category with rule
      if (rulesConfig && !rulesConfig.endsWith('\n')) {
        rulesConfig += '\n';
      }
      rulesConfig += `\n${categoryHeader}\n${rule}`;
    }

    // Save config
    this.config.set('rulesConfig', rulesConfig);
    this.config.save();

    // Sync state for remote storage
    if (this.state.stateManager) {
      this.state.stateManager.saveStateImmediately(true, true);
    }

    // Show confirmation (unless we already showed an "Updated" message)
    if (!replacedOpposite) {
      this.showRuleAddedNotification(`"${text}"`, category, action);
    }

    // Refresh UI with new rules
    this.onRulesChanged();
  }

  /**
   * Parse rules config using the shared function from state
   */
  parseRulesForState(configText) {
    // Use the shared parseRulesConfig function stored on state
    if (this.state.parseRulesConfig) {
      return this.state.parseRulesConfig(configText);
    }
    // Fallback if state doesn't have the function yet (shouldn't happen)
    console.warn('[bsky-nav] parseRulesConfig not found on state, rules may not parse correctly');
    return {};
  }

  /**
   * Check if a handle matches any rule in a category (including via includes).
   * @param {string} normalizedHandle - The handle to check (with @)
   * @param {string} categoryName - The category to check
   * @param {Set} [visited] - Set of visited categories for circular dependency detection
   * @returns {boolean} True if handle matches any rule in the category
   * @private
   */
  handleMatchesCategory(normalizedHandle, categoryName, visited = new Set(), debug = false) {
    if (visited.has(categoryName)) {
      return false; // Circular dependency - stop recursion
    }

    // Skip internal properties like _backingLists
    if (categoryName.startsWith('_')) {
      return false;
    }

    const rules = this.state.rules?.[categoryName];
    if (!rules || !Array.isArray(rules)) return false;

    visited.add(categoryName);

    // Check backing list membership first (if category has a backing list)
    const backingList = this.state.rules._backingLists?.[categoryName];
    if (backingList && this.state.listCache) {
      const result = this.state.listCache.isInListSync(normalizedHandle, backingList);
      if (debug) console.log(`[debug] ${normalizedHandle} in backing list "${backingList}": ${result}`);
      if (result === true) {
        if (debug) console.log(`[debug] MATCH: ${normalizedHandle} found in backing list "${backingList}" for category "${categoryName}"`);
        return true;
      }
      // Trigger async fetch if not cached
      if (result === undefined) {
        this.state.listCache.getMembers(backingList).then((members) => {
          // Skip on failure - ListCache backs off, and refreshing would just re-trigger this
          if (members) this.scheduleHighlightRefresh();
        });
      }
    }

    for (const rule of rules) {
      if (rule.type === 'from' && rule.value.toLowerCase() === normalizedHandle.toLowerCase()) {
        if (debug) console.log(`[debug] MATCH: ${normalizedHandle} matches from rule "${rule.value}" in category "${categoryName}"`);
        return true;
      }
      if (rule.type === 'include') {
        if (this.handleMatchesCategory(normalizedHandle, rule.value, visited, debug)) {
          if (debug) console.log(`[debug] MATCH: ${normalizedHandle} matches via include of "${rule.value}" in category "${categoryName}"`);
          return true;
        }
      }
      if (rule.type === 'list') {
        // Check if handle is in the referenced list (synchronous cache check)
        const result = this.state.listCache?.isInListSync(normalizedHandle, rule.value);
        if (debug) console.log(`[debug] ${normalizedHandle} in list rule "${rule.value}": ${result}`);
        if (result === true) {
          if (debug) console.log(`[debug] MATCH: ${normalizedHandle} found in list rule "${rule.value}" in category "${categoryName}"`);
          return true;
        }
        // If result is undefined (not cached), trigger a fetch and refresh when done
        if (result === undefined && this.state.listCache) {
          this.state.listCache.getMembers(rule.value).then((members) => {
            if (members) this.scheduleHighlightRefresh();
          });
        }
      }
    }
    if (debug) console.log(`[debug] NO MATCH: ${normalizedHandle} not found in category "${categoryName}"`);
    return false;
  }

  /**
   * Debug helper - check why a handle matches a category
   * Call from console: bskyDebug.handleMatch('@handle', 'category')
   */
  debugHandleMatch(handle, categoryName) {
    const normalizedHandle = handle.startsWith('@') ? handle : `@${handle}`;
    console.log(`[debug] Checking ${normalizedHandle} against category "${categoryName}"`);
    console.log(`[debug] Rules for "${categoryName}":`, this.state.rules?.[categoryName]);
    console.log(`[debug] Backing list for "${categoryName}":`, this.state.rules?._backingLists?.[categoryName]);
    return this.handleMatchesCategory(normalizedHandle, categoryName, new Set(), true);
  }

  /**
   * Debug helper - compare state.rules with what would be parsed from config
   * Call from console: bskyDebug.rulesSync()
   */
  debugRulesSync() {
    const configText = this.config.get('rulesConfig') || '';
    const parsedFromConfig = this.parseRulesForState(configText);

    console.log('[debug] === Rules Sync Check ===');
    console.log('[debug] Config text:', configText);
    console.log('[debug] Parsed from config:', parsedFromConfig);
    console.log('[debug] Current state.rules:', this.state.rules);

    // Compare categories
    const stateCategories = Object.keys(this.state.rules || {}).filter(k => !k.startsWith('_'));
    const configCategories = Object.keys(parsedFromConfig || {}).filter(k => !k.startsWith('_'));

    console.log('[debug] State categories:', stateCategories);
    console.log('[debug] Config categories:', configCategories);

    // Check for differences
    for (const cat of stateCategories) {
      const stateRules = this.state.rules[cat];
      const configRules = parsedFromConfig[cat];
      if (JSON.stringify(stateRules) !== JSON.stringify(configRules)) {
        console.log(`[debug] MISMATCH in category "${cat}":`);
        console.log(`[debug]   State:`, stateRules);
        console.log(`[debug]   Config:`, configRules);
      }
    }

    // Check backing lists
    console.log('[debug] State _backingLists:', this.state.rules?._backingLists);
    console.log('[debug] Config _backingLists:', parsedFromConfig?._backingLists);
  }

  /**
   * Get the index of the first filter category that contains a handle.
   * Returns -1 if handle is not in any filter list.
   * @param {string} handle - The handle to search for (with or without @)
   * @returns {number} Index of the category, or -1 if not found
   */
  getFilterCategoryIndexForHandle(handle) {
    if (!handle || !this.state.rules) {
      return -1;
    }

    // Normalize handle (ensure it has @)
    const normalizedHandle = handle.startsWith('@') ? handle : `@${handle}`;

    // Filter out internal properties like _backingLists
    const categories = Object.keys(this.state.rules).filter(k => !k.startsWith('_'));
    for (let i = 0; i < categories.length; i++) {
      if (this.handleMatchesCategory(normalizedHandle, categories[i])) {
        return i;
      }
    }
    return -1;
  }

  /**
   * Check if content matches any rule in a category (including via includes).
   * @param {string} content - The content to check
   * @param {string} categoryName - The category to check
   * @param {Set} [visited] - Set of visited categories for circular dependency detection
   * @returns {boolean} True if content matches any rule in the category
   * @private
   */
  contentMatchesCategory(content, categoryName, visited = new Set()) {
    if (visited.has(categoryName)) {
      return false; // Circular dependency - stop recursion
    }

    // Skip internal properties like _backingLists
    if (categoryName.startsWith('_')) {
      return false;
    }

    const rules = this.state.rules?.[categoryName];
    if (!rules || !Array.isArray(rules)) return false;

    visited.add(categoryName);

    for (const rule of rules) {
      if (rule.type === 'content') {
        try {
          const pattern = new RegExp(rule.value, 'i');
          if (pattern.test(content)) {
            return true;
          }
        } catch (e) {
          // Invalid regex, skip this rule
        }
      }
      if (rule.type === 'include') {
        if (this.contentMatchesCategory(content, rule.value, visited)) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Get the matching content rule pattern for an item.
   * @param {HTMLElement} item - The post item element
   * @returns {{pattern: RegExp, categoryIndex: number}|null} The matching pattern and category index, or null
   */
  getMatchingContentRule(item) {
    if (!item || !this.state.rules) {
      return null;
    }

    const content = $(item).find('div[data-testid="postText"]').text();
    if (!content) return null;

    return this.getMatchingContentRuleForText(content);
  }

  /**
   * Get the matching content rule pattern for a text string.
   * @param {string} text - The text content to check
   * @returns {{pattern: RegExp, categoryIndex: number}|null} The first matching pattern and category index, or null
   */
  getMatchingContentRuleForText(text) {
    const results = this.getAllMatchingContentRulesForText(text);
    return results.length > 0 ? results[0] : null;
  }

  /**
   * Get ALL matching content rule patterns for a text string.
   * @param {string} text - The text content to check
   * @returns {Array<{pattern: RegExp, categoryIndex: number}>} All matching patterns with their category indices
   */
  getAllMatchingContentRulesForText(text) {
    if (!text || !this.state.rules) {
      return [];
    }

    const results = [];
    const categories = Object.keys(this.state.rules).filter(k => !k.startsWith('_'));
    for (let i = 0; i < categories.length; i++) {
      const patterns = this.findAllMatchingContentPatterns(text, categories[i]);
      for (const pattern of patterns) {
        results.push({ pattern, categoryIndex: i });
      }
    }
    return results;
  }

  /**
   * Find the first matching content pattern in a category (including via includes).
   * @param {string} content - The content to check
   * @param {string} categoryName - The category to check
   * @param {Set} [visited] - Set of visited categories for circular dependency detection
   * @returns {RegExp|null} The matching pattern, or null
   * @private
   */
  findMatchingContentPattern(content, categoryName, visited = new Set()) {
    const patterns = this.findAllMatchingContentPatterns(content, categoryName, visited);
    return patterns.length > 0 ? patterns[0] : null;
  }

  /**
   * Find ALL matching content patterns in a category (including via includes).
   * @param {string} content - The content to check
   * @param {string} categoryName - The category to check
   * @param {Set} [visited] - Set of visited categories for circular dependency detection
   * @returns {RegExp[]} All matching patterns
   * @private
   */
  findAllMatchingContentPatterns(content, categoryName, visited = new Set()) {
    if (visited.has(categoryName)) {
      return [];
    }

    // Skip internal properties like _backingLists
    if (categoryName.startsWith('_')) {
      return [];
    }

    const rules = this.state.rules?.[categoryName];
    if (!rules || !Array.isArray(rules)) return [];

    visited.add(categoryName);
    const patterns = [];

    for (const rule of rules) {
      if (rule.type === 'content') {
        try {
          const pattern = new RegExp(rule.value, 'gi');
          if (pattern.test(content)) {
            patterns.push(new RegExp(rule.value, 'gi')); // Add fresh regex
          }
        } catch (e) {
          // Invalid regex, skip
        }
      }
      if (rule.type === 'include') {
        const includedPatterns = this.findAllMatchingContentPatterns(content, rule.value, new Set(visited));
        patterns.push(...includedPatterns);
      }
    }
    return patterns;
  }

  /**
   * Get the index of the first filter category that matches post content.
   * Returns -1 if content doesn't match any filter list.
   * @param {HTMLElement} item - The post item element
   * @returns {number} Index of the category, or -1 if not found
   */
  getFilterCategoryIndexForContent(item) {
    if (!item || !this.state.rules) {
      return -1;
    }

    const content = $(item).find('div[data-testid="postText"]').text();
    if (!content) return -1;

    const categories = Object.keys(this.state.rules).filter(k => !k.startsWith('_'));
    for (let i = 0; i < categories.length; i++) {
      if (this.contentMatchesCategory(content, categories[i])) {
        return i;
      }
    }
    return -1;
  }

  /**
   * Hash a string to get a stable number (for default color assignment)
   * @param {string} str - The string to hash
   * @returns {number} A positive integer hash
   */
  hashString(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) - hash) + str.charCodeAt(i);
      hash = hash & hash; // Convert to 32bit integer
    }
    return Math.abs(hash);
  }

  /**
   * Get the color for a category by name, using custom color if set
   * @param {string} categoryName - The category name
   * @returns {string} The color hex code
   */
  getColorForCategory(categoryName) {
    try {
      const rulesetColors = JSON.parse(this.config.get('rulesetColors') || '{}');
      if (categoryName in rulesetColors) {
        const colorIndex = rulesetColors[categoryName] % this.FILTER_LIST_COLORS.length;
        return this.FILTER_LIST_COLORS[colorIndex];
      }
    } catch (e) {
      // Invalid JSON, use default
    }
    // Hash the category name for a stable default color regardless of position
    return this.FILTER_LIST_COLORS[this.hashString(categoryName) % this.FILTER_LIST_COLORS.length];
  }

  /**
   * Get the color for a category by index, using custom color if set
   * @param {number} categoryIndex - The category index
   * @returns {string} The color hex code
   */
  getColorForCategoryIndex(categoryIndex) {
    if (!this.state.rules || categoryIndex < 0) {
      return this.FILTER_LIST_COLORS[0];
    }
    const categories = Object.keys(this.state.rules).filter(k => !k.startsWith('_'));
    if (categoryIndex < categories.length) {
      const categoryName = categories[categoryIndex];
      return this.getColorForCategory(categoryName);
    }
    // Fallback for unknown index - shouldn't happen in practice
    return this.FILTER_LIST_COLORS[0];
  }

  /**
   * Show notification that rule was added
   * Can be called with:
   * - (message) - info notification
   * - (message, type) - notification with type ('error', 'info', 'success')
   * - (handle, category, action) - rule added notification
   */
  showRuleAddedNotification(handleOrMessage, categoryOrType, action) {
    let message, icon;
    if (categoryOrType === undefined) {
      // Called with single message string
      message = handleOrMessage;
      icon = 'ℹ';
    } else if (categoryOrType === 'error' || categoryOrType === 'info' || categoryOrType === 'success') {
      // Called with (message, type)
      message = handleOrMessage;
      icon = categoryOrType === 'error' ? '✗' : categoryOrType === 'success' ? '✓' : 'ℹ';
    } else {
      // Called with handle, category, action
      message = `@${handleOrMessage} added to "${categoryOrType}" (${action})`;
      icon = action === 'allow' ? '✓' : '✗';
    }

    const notification = $(`
      <div class="bsky-nav-rule-notification">
        <span class="bsky-nav-rule-notification-icon">${icon}</span>
        <span>${this.escapeHtml(message)}</span>
      </div>
    `);

    $('body').append(notification);

    // Animate in
    setTimeout(() => notification.addClass('visible'), 10);

    // Remove after delay
    setTimeout(() => {
      notification.removeClass('visible');
      setTimeout(() => notification.remove(), 300);
    }, 3000);
  }

  onFooterIntersection(entries) {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        this.disableFooterObserver();
        // Reaching the end by scrolling loads more without moving the selection
        this.loadOlderItems({ moveSelection: false });
      }
    });
  }

  // ===========================================================================
  // Mouse Handling
  // ===========================================================================

  /**
   * Debounced mouse over handler for items - only focus when not scrolling
   */
  onItemMouseOver(event) {
    // Check if hover-to-focus is enabled
    if (!this.config.get('hoverToFocus')) return;

    // Ignore mouse events while scrolling
    if (this.ignoreMouseMovement) return;

    const target = $(event.target).closest(this.selector);
    const index = this.getIndexFromItem(target);

    // Clear any pending debounce
    if (this.hoverDebounceTimeout) {
      clearTimeout(this.hoverDebounceTimeout);
    }

    // Debounce the focus change
    this.hoverDebounceTimeout = setTimeout(() => {
      // Double-check we're still not scrolling
      if (this.ignoreMouseMovement) return;

      this.replyIndex = null;
      if (index !== this.index && index >= 0) {
        // Hover opens sidecar (unlike scroll which skips it)
        this.setIndex(index, false, false, false);
      } else if (index === this.index && index >= 0) {
        // Hovering over already-selected item (e.g., focused via scroll) - ensure sidecar is open
        this.expandItem(this.selectedItem);
      }
    }, this.hoverDebounceDelay);
  }

  /**
   * Debounced mouse over handler for sidecar items
   */
  onSidecarItemMouseOver(event) {
    // Check if hover-to-focus is enabled (parent setting and sidecar-specific)
    if (!this.config.get('hoverToFocus') || !this.config.get('hoverToFocusSidecar')) return;

    // Ignore mouse events while scrolling
    if (this.ignoreMouseMovement) return;

    const target = $(event.target).closest('.sidecar-post');
    const index = this.getSidecarIndexFromItem(target);

    // For fixed sidecar, the sidecar always corresponds to the currently selected item
    // For inline sidecar, we need to find the parent item
    const isFixedSidecar = this.isFixedSidecar() && $('#fixed-sidecar-panel').hasClass('visible');

    // Clear any pending debounce
    if (this.hoverDebounceTimeout) {
      clearTimeout(this.hoverDebounceTimeout);
    }

    // Debounce the focus change
    this.hoverDebounceTimeout = setTimeout(() => {
      if (this.ignoreMouseMovement) return;
      // The sidecar was re-rendered (e.g. drilled into) since the hover
      if (!document.contains(target[0])) return;

      if (!isFixedSidecar) {
        // For inline sidecar, check if we need to change parent item
        const parent = target.closest('.thread').find('.item');
        const parentIndex = this.getIndexFromItem(parent);
        if (parentIndex !== this.index && parentIndex >= 0) {
          // Hover opens sidecar (unlike scroll which skips it)
          this.setIndex(parentIndex, false, false, false);
        }
      }
      this.replyIndex = index;
    }, this.hoverDebounceDelay);
  }

  // ===========================================================================
  // Scroll & Navigation Helpers
  // ===========================================================================

  scrollToElement(target, block = null) {
    // Temporarily suppress focus changes during programmatic scroll
    this.ignoreMouseMovement = true;
    const behavior = this.config.get('enableSmoothScrolling') ? 'smooth' : 'instant';
    if (block == null || block === 'start') {
      // Scroll the window by the element's own offset: scrollIntoView aligns the nearest
      // scroll container instead (Bluesky wraps thread replies in overflow: hidden divs),
      // which drops the element's scroll-margin-top and leaves it under the header
      const margin = parseFloat(window.getComputedStyle(target).scrollMarginTop) || 0;
      window.scrollBy({ top: target.getBoundingClientRect().top - margin, behavior });
    } else {
      target.scrollIntoView({ behavior, block });
    }
    // Reset after scroll completes
    setTimeout(() => {
      this.ignoreMouseMovement = false;
    }, 500);
  }

  /**
   * Wait for an element's position to stabilize (no movement for stabilityMs)
   * @param {Element|jQuery} element - The element to monitor
   * @param {number} stabilityMs - How long position must be stable (default 100ms)
   * @param {number} maxWaitMs - Maximum time to wait (default 600ms)
   * @returns {Promise} Resolves when element position has stabilized
   */
  waitForElementStable(element, stabilityMs = 100, maxWaitMs = 600) {
    return new Promise((resolve) => {
      if (!this.config.get('enableSmoothScrolling')) {
        // No smooth scrolling, resolve immediately
        resolve();
        return;
      }

      const el = element instanceof $ ? element[0] : element;
      if (!el) {
        resolve();
        return;
      }

      let lastTop = el.getBoundingClientRect().top;
      let stableTime = 0;
      let elapsed = 0;
      const checkInterval = 16; // ~60fps

      const check = () => {
        elapsed += checkInterval;
        const currentTop = el.getBoundingClientRect().top;

        if (Math.abs(currentTop - lastTop) < 1) {
          stableTime += checkInterval;
          if (stableTime >= stabilityMs) {
            resolve();
            return;
          }
        } else {
          stableTime = 0;
          lastTop = currentTop;
        }

        if (elapsed >= maxWaitMs) {
          resolve();
          return;
        }

        requestAnimationFrame(check);
      };

      requestAnimationFrame(check);
    });
  }

  get scrollMargin() {
    // Use getToolbarHeight which properly handles all pages (home, profile, etc.)
    return this.getToolbarHeight();
  }

  async updateItems() {
    // Wait for any pending expand/unroll to complete before scrolling
    // This prevents scroll position from being thrown off by DOM changes
    if (this._expandPromise) {
      try {
        await this._expandPromise;
      } catch (e) {
        // Ignore expand errors - still scroll to the item
      }
      this._expandPromise = null;

      // Wait for browser to complete layout after DOM changes
      await new Promise(resolve => requestAnimationFrame(() => {
        requestAnimationFrame(resolve);
      }));
    }

    // Temporarily suppress focus changes during programmatic scroll
    this.ignoreMouseMovement = true;
    if (this.index == 0) {
      window.scrollTo(0, 0);
    } else if ($(this.selectedItem).length) {
      this.scrollToElement($(this.selectedItem)[0]);
    }
    setTimeout(() => {
      this.ignoreMouseMovement = false;
    }, 500);
  }

  handleNewThreadPage(_element) {
    this.loadPageObserver.disconnect();
  }

  // ===========================================================================
  // Item Utilities
  // ===========================================================================

  postIdFromUrl() {
    // Use the pathname so a query string or hash (e.g. ?ref_src=embed) isn't part of the ID
    return window.location.pathname.split('/')[4];
  }

  /**
   * Post to select when a page's items first load and nothing is selected yet.
   * Tried before the persisted focus; handlers whose URL names a post override this.
   * @returns {string|null}
   */
  getInitialTargetPostId() {
    return null;
  }

  urlForItem(item) {
    const href = $(item).find("a[href*='/post/']").attr('href');
    if (!href) return null;
    // Sidecar posts have full URLs, feed items have relative paths
    return href.startsWith('https://') ? href : `https://bsky.app${href}`;
  }

  postIdForItem(item) {
    try {
      return extractPostIdFromUrl(this.urlForItem(item));
    } catch (_e) {
      return this.postIdFromUrl();
    }
  }

  handleFromItem(item) {
    return $.trim(
      $(item)
        .find(constants.PROFILE_SELECTOR)
        .find('span')
        .eq(1)
        .text()
        .replace(/[\u200E\u200F\u202A-\u202E]/g, '')
    ).slice(1);
  }

  /**
   * Extract DID from a post's profile link.
   * Returns the DID if the profile link uses a DID, null otherwise.
   * @param {jQuery|Element} item - The post element
   * @returns {string|null} The author's DID or null
   */
  didFromItem(item) {
    const profileLink = $(item).find('a[href*="/profile/"]').first().attr('href');
    if (profileLink) {
      const match = profileLink.match(/\/profile\/(did:[^/]+)/);
      if (match) return match[1];
    }
    return null;
  }

  /**
   * Get the author handle from an item
   * Works for both feed items and post thread items
   * @param {jQuery|Element} item - The post element
   * @returns {string|null} The author's handle without @ prefix
   */
  getAuthorHandle(item) {
    // First try the standard feed item approach
    let handle = this.handleFromItem(item);
    if (handle) return handle;

    // Try extracting from data-testid (post thread items use postThreadItem-by-{handle})
    const testId = $(item).attr('data-testid') || '';
    if (testId.startsWith('postThreadItem-by-')) {
      return testId.replace('postThreadItem-by-', '');
    }
    if (testId.startsWith('feedItem-by-')) {
      return testId.replace('feedItem-by-', '');
    }

    // Try finding it from the profile link
    const profileLink = $(item).find('a[href*="/profile/"]').first().attr('href');
    if (profileLink) {
      const match = profileLink.match(/\/profile\/([^/]+)/);
      if (match) return match[1];
    }

    return null;
  }

  displayNameFromItem(item) {
    return $.trim(
      $(item)
        .find(constants.PROFILE_SELECTOR)
        .find('span')
        .eq(0)
        .text()
        .replace(/[\u200E\u200F\u202A-\u202E]/g, '')
    );
  }

  async getThreadForItem(item) {
    const url = this.urlForItem(item);
    if (!url) return;
    const uri = await this.api.getAtprotoUri(url);
    if (!uri) return;
    try {
      const thread = await this.api.getThread(uri);
      this.learnThreadPosts(thread);
      // Cache author DID for most-blocked list checking
      if (thread?.post?.author?.handle && thread?.post?.author?.did) {
        this.handleToDidCache.set(thread.post.author.handle, thread.post.author.did);
      }
      // Also cache reply authors
      if (thread?.replies) {
        for (const reply of thread.replies) {
          if (reply?.post?.author?.handle && reply?.post?.author?.did) {
            this.handleToDidCache.set(reply.post.author.handle, reply.post.author.did);
          }
        }
      }
      return thread;
    } catch (error) {
      // Handle deleted/unavailable posts gracefully
      if (error.message?.includes('not found') || error.name === 'NotFoundError') {
        console.warn(`[ItemHandler] Post not found: ${uri}`);
        return null;
      }
      throw error;
    }
  }

  getHandles() {
    return Array.from(new Set(this.items.map((i, item) => this.handleFromItem(item))));
  }

  getDisplayNames() {
    return Array.from(new Set(this.items.map((i, item) => this.displayNameFromItem(item))));
  }

  getAuthors() {
    const authors = $(this.items)
      .get()
      .map((item) => ({
        handle: this.handleFromItem(item),
        displayName: this.displayNameFromItem(item),
      }))
      .filter((author) => author.handle.length > 0);
    const uniqueMap = new Map();
    authors.forEach((author) => uniqueMap.set(author.handle, author));
    return Array.from(uniqueMap.values());
  }

  getTimestampForItem(item) {
    const postTimestampElement = $(item).find(TIMESTAMP_LINK_SELECTOR).first();
    const postTimeString = postTimestampElement.attr('aria-label');
    if (!postTimeString) return null;
    return new Date(postTimeString.replace(' at', ''));
  }

  // ===========================================================================
  // Item Styling
  // ===========================================================================

  applyItemStyle(element, selected) {
    $(element).addClass('item');

    if (this.config.get('postActionButtonPosition') == 'Left') {
      const postContainer = $(element).find(constants.POST_CONTENT_SELECTOR).prev();
      if (postContainer.length) {
        postContainer.css('flex', '');
      }
    }

    this.applyTimestampFormat(element);
    this.applyThreadStyling(element, selected);
    this.applySelectionStyling(element, selected);
    this.applyReadStatus(element);
    this.applyBlockStatus(element);
    this.applyRuleColorStyling(element);
    this.applyWatchButton(element);
    this.applyTopicBadges(element);
  }

  // ===========================================================================
  // Watched Threads
  // ===========================================================================

  /**
   * What the watch service needs to know about a post element (feed item, post page
   * post, unrolled sub-post or sidecar reply).
   * @param {jQuery|HTMLElement} item
   * @returns {object|null} WatchInfo, or null when the element has no post link
   */
  watchInfoForItem(item) {
    const $item = $(item);
    if (!$item.length) return null;
    const href = this.urlForItem($item);
    if (!href) return null;
    let path;
    try {
      path = new URL(href, window.location.origin).pathname;
    } catch {
      return null;
    }
    const match = /^\/profile\/([^/]+)\/post\/([^/?#]+)/.exec(path);
    if (!match) return null;
    const author = match[1];
    const postId = this.postIdForItem($item);
    if (!postId) return null;
    const authorIsDid = author.startsWith('did:');
    // didFromItem reads the first profile link, which on a repost is the reposter's. A
    // missing DID is resolved later; a wrong one would point the watch at another post.
    const reposted = $item.find('a[aria-label^="Reposted by"]').length > 0;
    const text = $item.find('div[data-testid="postText"], .sidecar-post-content').first().text();
    const authorDid = authorIsDid ? author : reposted ? null : this.didFromItem($item);
    return {
      postId,
      url: `/profile/${author}/post/${postId}`,
      uri: atUriForWatch({ authorDid, postId }),
      authorDid,
      authorHandle: this.getAuthorHandle($item) || (authorIsDid ? null : author),
      snippet: Array.from($.trim(text)).slice(0, 100).join(''),
    };
  }

  /**
   * The post `w` acts on: the focused sidecar reply while the sidecar shows it, else the
   * focused unrolled sub-post, else the selected item (same order as handleLikeAction).
   * @returns {jQuery}
   */
  watchTargetItem() {
    if (
      this.config.get('showReplySidecar') &&
      this.replyIndex != null &&
      this.selectedReply.is(':visible')
    ) {
      return this.selectedReply;
    }
    if (this.isRenderedThreadPostSelected()) return this.selectedPost;
    return this.selectedItem;
  }

  /** Add, update or remove the watch bell in an item's action row. */
  applyWatchButton(element) {
    const el = $(element)[0];
    if (!el) return;
    if (!this.config.get('watchThreads')) {
      removeWatchButtons(el);
      return;
    }
    // applyItemStyle runs on every hover, selection and read change; while the bell still
    // belongs to this post, only bring it up to date
    const existing = findWatchButton(el);
    if (existing && existing.dataset.postId === this.postIdForItem(el)) {
      refreshWatchButtons(existing);
      return;
    }
    const info = this.watchInfoForItem(el);
    if (!info) return;
    const button = ensureWatchButton(el, info);
    if (button) refreshWatchButtons(button);
  }

  /** The bell of a post, which is an item or one the script rendered, and its WatchInfo. */
  bellOf(target) {
    const el = target[0];
    const isItem = el === this.selectedItem[0];
    const button = isItem ? findWatchButton(el) : el.querySelector(`.${WATCH_BUTTON_CLASS}`);
    const fromBell = button ? watchInfoFromButton(button) : null;
    // A rendered post's own bell knows its whole address; an item's can be of the post before
    const info = isItem
      ? this.watchInfoForItem(target) || fromBell
      : fromBell || this.watchInfoForItem(target);
    return { button, info };
  }

  /** `w`: do what the focused post's bell does. */
  toggleWatchForSelection() {
    const target = this.watchTargetItem();
    if (!target || !target.length) return;
    const { button, info } = this.bellOf(target);
    const isDone = pressBell(info, button);
    if (isDone && button && !this.isElementInViewport(button)) this.showActionFeedback(button);
  }

  /** `W`: the watch menu of the focused post (as `w`, the sidecar reply or sub-post first). */
  openWatchMenuForSelection() {
    const target = this.watchTargetItem();
    if (!target || !target.length) return;
    const { button, info } = this.bellOf(target);
    const anchor = button && this.isElementInViewport(button) ? button : target[0];
    openBellMenu(info, button, anchor);
  }

  // ===========================================================================
  // Topic Badges
  // ===========================================================================

  /**
   * Bring the topic badges of the page shown up to date, or remove them all when badges are off.
   * Runs when the handler activates, on a new address and whenever tags may have changed.
   */
  refreshTopicBadges() {
    // Remembered, as asking the service reads the stored settings: with badges off, styling a post
    // costs only a look at this. The service tells when they go on or off.
    this.topicBadgesOn = tagService.areBadgesOn();
    // Also true while badges are off but a topic is muted
    this.collectsTopicPosts = tagService.isCollecting();
    // Remembered too: with nothing muted, filtering the feed costs only a look at this
    this.mutesTopicPosts = this.collectsTopicPosts && this.hasMutedTopics();
    if (this.topicBadgesOn || this.mutesTopicPosts) this.watchTopicBadges();
    else this.stopWatchingTopicBadges();
    if (!this.topicBadgesOn) {
      closeTopicMenu();
      removeBadges(document);
      return;
    }
    this.shownOf(document.querySelectorAll('.item')).forEach((el) => this.applyTopicBadges(el));
    this.shownOf(document.querySelectorAll('.sidecar-post')).forEach((el) =>
      this.applySidecarTopicBadge(el)
    );
  }

  /** The same, and which posts are hidden as their topic is muted. */
  refreshTopicPosts() {
    this.refreshTopicBadges();
    this.refreshMutes();
  }

  /** Whether topics are muted whose posts this handler hides (FeedItemHandler). */
  hasMutedTopics() {
    return false;
  }

  /** Decide anew which posts are hidden as their topic is muted (FeedItemHandler). */
  refreshMutes(_options) {}

  /** The same during a load, right before it filters the posts. */
  updateMutesForLoad() {}

  /** The reader asked for the feed anew: the next load may hide posts on the screen too. */
  settleMutesOnLoad() {}

  /** bsky.app changed something in these posts, or uses their elements for others. */
  onItemsRedrawn(_items) {}

  /** Same handler, new address (main.js): bsky.app may show a page it kept hidden again. */
  onUrlChange() {
    this.refreshTopicPosts();
  }

  /**
   * Those of the elements that aren't on a page (or tab) bsky.app keeps hidden, whose badges can
   * wait. Once such a page is shown again, the badges are refreshed.
   * All are looked at before any badge changes, so the layout is worked out only once.
   * @param {Iterable<Element>} elements posts or sidecar posts
   * @returns {Element[]}
   */
  shownOf(elements) {
    return [...elements].filter((el) => {
      const list = postListOf(el);
      if (!list || !isHidden(list)) return true;
      this.hiddenListObserver?.observe(list);
      return false;
    });
  }

  /**
   * Watch for bsky.app redrawing a post's time or using its elements for another post, which can
   * lose, misplace or outdate a badge, or leave the wrong post hidden. Placing a badge again
   * changes nothing when it is right, and the script's own changes to badges are skipped, so this
   * never sets itself off.
   */
  watchTopicBadges() {
    if (this.topicBadgeObserver) return;
    const changed = new Set();
    this.topicBadgeObserver = new MutationObserver((records) => {
      for (const record of records) {
        if (isOwnMutation(record)) continue;
        const item = record.target.closest?.('.item');
        if (item) changed.add(item);
      }
      if (changed.size === 0 || this._topicBadgeTimeout) return;
      this._topicBadgeTimeout = setTimeout(() => {
        this._topicBadgeTimeout = null;
        const items = [...changed].filter((item) => item.isConnected);
        changed.clear();
        const shown = this.shownOf(items);
        shown.forEach((item) => this.applyTopicBadges(item));
        this.onItemsRedrawn(shown);
      }, TOPIC_BADGE_CHECK_MS);
    });
    // Waits a moment, as bsky.app can change the address after it shows the page
    this.hiddenListObserver = new window.ResizeObserver((entries) => {
      const shown = entries.filter(({ target }) => !isHidden(target));
      if (shown.length === 0) return;
      shown.forEach(({ target }) => this.hiddenListObserver.unobserve(target));
      clearTimeout(this._shownListTimeout);
      this._shownListTimeout = setTimeout(() => this.refreshTopicPosts(), TOPIC_BADGE_CHECK_MS);
    });
    this.topicBadgeObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['href'],
    });
  }

  stopWatchingTopicBadges() {
    this.topicBadgeObserver?.disconnect();
    this.topicBadgeObserver = null;
    this.hiddenListObserver?.disconnect();
    this.hiddenListObserver = null;
    clearTimeout(this._shownListTimeout);
    clearTimeout(this._topicBadgeTimeout);
    this._topicBadgeTimeout = null;
  }

  /** Hand the tag service posts the script has loaded, which saves it looking them up. */
  learnPosts(posts) {
    if (this.collectsTopicPosts) tagService.learn(posts);
  }

  /** The same for every post of a loaded thread. */
  learnThreadPosts(thread) {
    if (this.collectsTopicPosts) this.learnPosts(postsOfThread(thread));
  }

  /**
   * Add, update or remove the topic badge of an item and of the posts unrolled into it.
   * @param {jQuery|HTMLElement} element
   */
  applyTopicBadges(element) {
    if (!this.topicBadgesOn) return;
    const el = $(element)[0];
    // Quoted posts can match the item selectors too
    if (!el || el.parentElement?.closest('.item, .post-view-modal')) return;
    const { post, header } = this.ownPostHeader(el);
    const home = this.isHomeFeedItem(el);
    let firstTags = post ? tagService.tagsFor({ ...post, home }) : [];
    // Unrolled from a later post: bsky.app's header now heads the whole thread, whose first post is
    // the script's
    const root = el.querySelector('.proactive-unroll-root');
    if (root) firstTags = this.renderedPostTags(root);
    placeBadge(el, header && badgePlaceAbove(header), firstTags);
    for (const reply of el.querySelectorAll('.unrolled-reply')) {
      this.applyRenderedTopicBadge(reply, firstTags);
    }
  }

  /** Add, update or remove the topic badge of a sidecar post. */
  applySidecarTopicBadge(el) {
    const elsewhere = '.post-view-modal, .bsky-nav-bar-panel, .bsky-nav-bar-hover-post';
    if (!this.topicBadgesOn || el.closest(elsewhere)) return;
    this.applyRenderedTopicBadge(el);
  }

  /**
   * The same for one post the script rendered (src/sidecar.html).
   * @param {Element} el
   * @param {object[]} [firstTags] for a later post of an unrolled thread, the first one's tags: it
   *   gets a badge only when its topics are others
   */
  applyRenderedTopicBadge(el, firstTags) {
    const tags = this.renderedPostTags(el);
    const isRepeat = firstTags !== undefined && sameTopics(tags, firstTags);
    // A later post of an unrolled thread has no header: its badge goes above its text
    const first = el.querySelector(
      el.matches('.sidecar-post') ? '.sidecar-post-header' : '.sidecar-post-body'
    );
    const place = first && { parent: first.parentElement, before: first };
    placeBadge(el, place, isRepeat ? [] : tags);
  }

  /** The Tag[] of a post the script rendered. */
  renderedPostTags(el) {
    const post = this.renderedPost(el);
    return post ? tagService.tagsFor(post) : [];
  }

  /**
   * `#`: the topic menu of the focused post (as `w`, the sidecar reply or sub-post first). A later
   * post of an unrolled thread can be in the first one's topics without showing a badge.
   */
  openTopicMenuForSelection() {
    const el = this.watchTargetItem()?.[0];
    if (el) this.openTopicMenuFor(el, this.topicTagsOf(el));
  }

  /** The Tag[] of a post on the page: an item, or one the script rendered. */
  topicTagsOf(el) {
    if (el.matches('.sidecar-post, .unrolled-reply, .proactive-unroll-root')) {
      return this.renderedPostTags(el);
    }
    const { post } = this.ownPostHeader(el);
    return post ? tagService.tagsFor(post) : [];
  }

  /** Open the menu for a post's tags, or say that it has none. */
  openTopicMenuFor(el, tags) {
    if (tags.length === 0) {
      showMessageToast(document, 'No trending topic on this post');
      return;
    }
    // The first post of an unrolled thread can have its badge in the thread's header
    const isRoot = el.matches('.proactive-unroll-root');
    const badge = findBadge(isRoot ? el.closest('.item') : el);
    const anchor = badge && this.isElementInViewport(badge) ? badge : el;
    openTopicMenu({ topicId: tags[0].topicId, tags, anchor });
  }

  /** Whether an item is a post of a Home feed (not one on another page Bluesky keeps). */
  isHomeFeedItem(_el) {
    return false;
  }

  /**
   * An item's own post, by the time bsky.app shows for it, and its header, which its badge goes
   * above.
   * @param {Element} el
   * @returns {{post: {actor: string, rkey: string}|null, header: Element|null}}
   */
  ownPostHeader(el) {
    const time = this.ownPostTime(el);
    const post = postOfHref(time?.getAttribute('href'));
    if (post) return { post, header: headerRowOf(time) };
    return this.mainPostHeader(el, (node) => this.isOwnNode(el, node));
  }

  /** Whether a node in an item belongs to its own post, not to a quoted or rendered one. */
  isOwnNode(el, node) {
    // A quoted post is a link of its own inside the item
    const link = node.parentElement.closest('a, [role="link"]');
    const inQuote = link && link !== el && el.contains(link);
    return !inQuote && !node.closest(RENDERED_IN_ITEM_SELECTOR);
  }

  /** The time bsky.app shows for an item's own post, which links to it. */
  ownPostTime(el) {
    const times = [...el.querySelectorAll(TIMESTAMP_AGE_SELECTOR)];
    return times.find((node) => this.isOwnNode(el, node));
  }

  /** A post the script rendered (src/sidecar.html), by its time's link: `{ actor, rkey }` or null. */
  renderedPost(el) {
    return postOfHref(el.querySelector('.sidecar-post-timestamp a')?.getAttribute('href'));
  }

  /** ownPostHeader() for a post page's main post, whose time is plain text (PostItemHandler). */
  mainPostHeader(_el, _isOwn) {
    return { post: null, header: null };
  }

  /**
   * formatPost() with the user's timestamp format applied, so footer timestamps
   * match the format used on Bluesky's own post headers.
   */
  formatPostData(post) {
    return formatPost(post, {
      timestampFormat: this.config.get(
        this.state.mobileView ? 'postTimestampFormatMobile' : 'postTimestampFormat'
      ),
      // Like and repost buttons need the API login; without it they are display-only
      actionsDisabledReason: actionsDisabledReason(this.api),
    });
  }

  /**
   * Bring freshly rendered template HTML up to date: its bells get their state, and its
   * timestamps are leveled right away, instead of waiting for the periodic refresh.
   * Accepts a jQuery collection or an element.
   */
  finishRendered(root) {
    const periodMs = periodToMs(this.config.get('timestampAgePeriod'));
    $(root).each((_, el) => {
      if (el.nodeType !== 1) return;
      refreshTimestampAges(el, Date.now(), periodMs);
      refreshWatchButtons(el);
    });
  }

  applyTimestampFormat(element) {
    const postTimestampElement = $(element).find(TIMESTAMP_LINK_SELECTOR).first();
    if (!postTimestampElement.attr('data-bsky-navigator-age')) {
      postTimestampElement.attr('data-bsky-navigator-age', postTimestampElement.text());
    }
    const userFormat = this.config.get(
      this.state.mobileView ? 'postTimestampFormatMobile' : 'postTimestampFormat'
    );
    const postTimeString = postTimestampElement.attr('aria-label');
    if (postTimeString && userFormat) {
      const postTimestamp = new Date(postTimeString.replace(' at', ''));
      const formattedDate = dateFns
        .format(postTimestamp, userFormat)
        .replace('$age', postTimestampElement.attr('data-bsky-navigator-age'));
      if (this.config.get('showDebuggingInfo')) {
        postTimestampElement.text(
          `${formattedDate} (${$(element).parent().parent().attr('data-bsky-navigator-thread-index')}, ${$(element).attr('data-bsky-navigator-item-index')})`
        );
      } else {
        postTimestampElement.text(formattedDate);
      }
    }

    // Tag on every pass so ages stay current; CSS only shows it when the setting is on.
    // Every timestamp counts (links and quote/focused-post divs), so each gets its own level.
    const periodMs = periodToMs(this.config.get('timestampAgePeriod'));
    $(element)
      .find(TIMESTAMP_AGE_SELECTOR)
      .each((_, link) => tagTimestampAge(link, Date.now(), periodMs));
  }

  applyThreadStyling(element, selected) {
    const threadIndicator = $(element).find('div.r-lchren, div.r-1mhb1uw > svg');
    const avatarDiv = $(element).find('div[data-testid="userAvatarImage"]');

    $(element).parent().parent().addClass('thread');
    // Get raw DOM element (handle both jQuery objects and raw elements)
    const el = element instanceof $ ? element[0] : (element.jquery ? element[0] : element);
    if (el && el.style) {
      el.style.setProperty('scroll-margin-top', `${this.scrollMargin}px`, 'important');
    }

    if (selected) {
      $(element).parent().parent().addClass('thread-selection-active');
      $(element).parent().parent().removeClass('thread-selection-inactive');
    } else {
      $(element).parent().parent().removeClass('thread-selection-active');
      $(element).parent().parent().addClass('thread-selection-inactive');
    }

    if (threadIndicator.length) {
      const parent = threadIndicator.parents().has(avatarDiv).first();
      const children = parent.find('*');
      if (threadIndicator.length == 1) {
        if (children.index(threadIndicator) < children.index(avatarDiv)) {
          $(element).parent().parent().addClass('thread-last');
        } else {
          $(element).parent().parent().addClass('thread-first');
        }
      } else {
        $(element).parent().parent().addClass('thread-middle');
      }
    } else {
      $(element).parent().parent().addClass(['thread-first', 'thread-middle', 'thread-last']);
    }
  }

  applySelectionStyling(element, selected) {
    if (selected) {
      // Check if we're in thread/sidecar navigation mode
      const childFocused = this._threadIndex != null || this.replyIndex != null;
      if (childFocused) {
        $(element).addClass('item-selection-child-focused');
        $(element).removeClass('item-selection-active');
      } else {
        $(element).addClass('item-selection-active');
        $(element).removeClass('item-selection-child-focused');
      }
      $(element).removeClass('item-selection-inactive');
    } else {
      $(element).removeClass('item-selection-active');
      $(element).removeClass('item-selection-child-focused');
      $(element).addClass('item-selection-inactive');
      // Nor does any of its unrolled posts keep the selection. A leftover child-focused class
      // (the sidecar had focus) would hide the post's ring when it is selected again. Not when
      // `selected` is left out: that styles an item without deselecting it.
      if (selected === false) {
        $(element)
          .find('.reply-selection-active, .reply-selection-child-focused')
          .removeClass(['reply-selection-active', 'reply-selection-child-focused']);
      }
    }
  }

  applyReadStatus(element) {
    const postId = this.postIdForItem($(element));
    if (postId != null && this.state.seen[postId]) {
      $(element).addClass('item-read');
      $(element).removeClass('item-unread');
    } else {
      $(element).addClass('item-unread');
      $(element).removeClass('item-read');
    }
  }

  /**
   * The elements an author rule colors in a post: the display name (inside the first profile
   * link, or that link itself) and the avatar.
   * @returns {{ displayNameEl: jQuery, avatar: jQuery }}
   */
  ruleAuthorElements(element, handle) {
    const $el = $(element);
    const avatar = $el.find('div[data-testid="userAvatarImage"]').first();

    // Find the display name element (not the handle)
    // Try profile link first, then fall back to finding by handle URL
    let profileLink = $el.find(constants.PROFILE_SELECTOR).first();
    if (!profileLink.length && handle) {
      // Fallback: find link to author's profile (excluding avatar links which contain img)
      profileLink = $el.find(`a[href="/profile/${handle}"]`).not(':has(img)').first();
    }
    // Get just the display name - find div[dir="auto"] that doesn't start with @ (handle starts with @)
    let displayNameEl = null;
    if (profileLink.length) {
      const textDivs = profileLink.find('div[dir="auto"]');
      textDivs.each((i, div) => {
        const text = $(div).text().trim();
        // Display name doesn't start with @ and isn't empty
        if (text && !text.startsWith('@') && !displayNameEl) {
          displayNameEl = $(div);
        }
      });
      if (!displayNameEl) {
        displayNameEl = profileLink; // Fall back to the link itself
      }
    } else {
      displayNameEl = $(); // Empty jQuery object
    }
    return { displayNameEl, avatar };
  }

  applyRuleColorStyling(element) {
    const $el = $(element);
    // Try postText first (feed items), then data-word-wrap (post view items)
    let postText = $el.find('div[data-testid="postText"]').first();
    if (!postText.length) {
      postText = $el.find('div[data-word-wrap="1"]').first();
    }

    // Get handle using shared method that handles both feed and post pages
    const handle = this.getAuthorHandle(element);

    // A block mark (markBlockStatus) wins over the author rule's color, as in the feed map
    // (feedMapUtils.js): with one, the display name and avatar are left to it, neither colored
    // nor cleared here. Empty jQuery objects skip the author styling below.
    const blockMarked = $el.is(`[${BLOCK_MARK_ATTR}]`);
    const { displayNameEl, avatar } = blockMarked
      ? { displayNameEl: $(), avatar: $() }
      : this.ruleAuthorElements(element, handle);

    const authorCategoryIndex = handle ? this.getFilterCategoryIndexForHandle(handle) : -1;

    // Check for reposter - look in parent thread for "Reposted by" link
    const $thread = $el.closest('.thread');
    const repostLink = $thread.find('a[aria-label*="Reposted by"]').first();
    let reposterHandle = null;
    let reposterCategoryIndex = -1;
    if (repostLink.length) {
      const href = repostLink.attr('href') || '';
      const reposterMatch = href.match(/\/profile\/([^/]+)/);
      if (reposterMatch) {
        reposterHandle = reposterMatch[1];
        reposterCategoryIndex = this.getFilterCategoryIndexForHandle(reposterHandle);
      }
    }

    // Check if color-coding is enabled
    if (!this.config.get('ruleColorCoding')) {
      // Clear any added styles
      if (displayNameEl.length) {
        displayNameEl.css({ 'background-color': '', 'border': '', 'border-radius': '', 'padding': '' });
      }
      if (avatar.length) avatar.css('box-shadow', '');
      // Clear reposter styles
      if (repostLink.length) {
        const repostText = repostLink.find('div[dir="auto"]').first();
        if (repostText.length) {
          repostText.css({ 'background-color': '', 'border': '', 'border-radius': '', 'padding': '' });
        }
      }
      // Clear content highlights
      postText.find('.rule-content-highlight').each(function() {
        $(this).replaceWith($(this).text());
      });
      return;
    }

    // Color by author rules (display name and avatar)
    if (authorCategoryIndex >= 0) {
      const color = this.getColorForCategoryIndex(authorCategoryIndex);

      if (displayNameEl.length) {
        displayNameEl[0].style.setProperty('background-color', `${color}80`, 'important');
        displayNameEl[0].style.setProperty('border', `1px solid ${color}88`, 'important');
        displayNameEl[0].style.setProperty('border-radius', '3px', 'important');
        displayNameEl[0].style.setProperty('padding', '0 2px', 'important');
      }

      if (avatar.length) {
        avatar.css({
          'box-shadow': `0 0 0 3px ${color}`,
          'border-radius': '50%'
        });
      }
    } else {
      // No author match - clear styles
      if (displayNameEl.length) {
        displayNameEl.css({ 'background-color': '', 'border': '', 'border-radius': '', 'padding': '' });
      }
      if (avatar.length) avatar.css('box-shadow', '');
    }

    // Color by reposter rules (the "Reposted by X" text)
    if (reposterCategoryIndex >= 0 && repostLink.length) {
      const color = this.getColorForCategoryIndex(reposterCategoryIndex);
      const repostText = repostLink.find('div[dir="auto"]').first();
      if (repostText.length) {
        repostText[0].style.setProperty('background-color', `${color}80`, 'important');
        repostText[0].style.setProperty('border', `1px solid ${color}88`, 'important');
        repostText[0].style.setProperty('border-radius', '3px', 'important');
        repostText[0].style.setProperty('padding', '0 2px', 'important');
      }
    } else if (repostLink.length) {
      // No reposter match - clear styles
      const repostText = repostLink.find('div[dir="auto"]').first();
      if (repostText.length) {
        repostText.css({ 'background-color': '', 'border': '', 'border-radius': '', 'padding': '' });
      }
    }

    // Highlight matching content phrases by content rules
    this.applyAllContentHighlights(postText);

    // Apply highlighting to embedded/quote posts
    this.applyEmbeddedPostHighlighting($el);
  }

  /**
   * Apply all matching content rule highlights to a text container.
   * Clears previous highlights first, then applies all matching patterns.
   * @param {jQuery} $textContainer - The container element with text to highlight
   */
  applyAllContentHighlights($textContainer) {
    // Clear any previous content highlights
    $textContainer.find('.rule-content-highlight').each(function() {
      $(this).replaceWith($(this).text());
    });

    // Get ALL matching content rules and highlight each one
    const content = $textContainer.text();
    const allMatches = this.getAllMatchingContentRulesForText(content);
    for (const { pattern, categoryIndex } of allMatches) {
      const color = this.getColorForCategoryIndex(categoryIndex);
      this.highlightMatchingText($textContainer, pattern, color);
    }
  }

  /**
   * Apply rule highlighting to embedded/quote posts within a feed item
   */
  applyEmbeddedPostHighlighting($el) {
    const colorCodingEnabled = this.config.get('ruleColorCoding');

    // Embedded/quoted posts use data-word-wrap="1" for their text content
    // (main posts use data-testid="postText")
    // Find all such elements - if there are any, this post has embedded content
    const embeddedTexts = $el.find('div[data-word-wrap="1"]');
    if (embeddedTexts.length === 0) return;

    // Process each embedded text element
    embeddedTexts.each((i, embedTextEl) => {
      const $embedText = $(embedTextEl);

      // Find the containing "Post by" div to get the handle
      const $embedContainer = $embedText.closest("div[aria-label^='Post by']");
      if (!$embedContainer.length) return;

      const ariaLabel = $embedContainer.attr('aria-label') || '';
      const handleMatch = ariaLabel.match(/Post by (.+)/);
      const embedHandle = handleMatch ? handleMatch[1] : null;

      // Find avatar within the embedded post container
      const embedAvatar = $embedContainer.find('div[data-testid="userAvatarImage"]').first();
      const embedProfileLink = $embedContainer.find(constants.PROFILE_SELECTOR).first();

      const embedCategoryIndex = embedHandle ? this.getFilterCategoryIndexForHandle(embedHandle) : -1;

      if (!colorCodingEnabled) {
        // Clear styles when color coding is disabled
        if (embedProfileLink.length) {
          embedProfileLink.css({ 'background-color': '', 'border': '', 'border-radius': '', 'padding': '' });
        }
        if (embedAvatar.length) embedAvatar.css('box-shadow', '');
        $embedText.find('.rule-content-highlight').each(function() {
          $(this).replaceWith($(this).text());
        });
        return;
      }

      // Apply content highlighting to embedded post text
      this.applyAllContentHighlights($embedText);

      // Apply author highlighting if matches a rule
      if (embedCategoryIndex >= 0) {
        const color = this.getColorForCategoryIndex(embedCategoryIndex);

        if (embedProfileLink.length) {
          embedProfileLink[0].style.setProperty('background-color', `${color}80`, 'important');
          embedProfileLink[0].style.setProperty('border', `1px solid ${color}88`, 'important');
          embedProfileLink[0].style.setProperty('border-radius', '3px', 'important');
          embedProfileLink[0].style.setProperty('padding', '0 2px', 'important');
        }

        if (embedAvatar.length) {
          embedAvatar.css({
            'box-shadow': `0 0 0 3px ${color}`,
            'border-radius': '50%'
          });
        }
      } else {
        // No match - clear styles
        if (embedProfileLink.length) {
          embedProfileLink.css({ 'background-color': '', 'border': '', 'border-radius': '', 'padding': '' });
        }
        if (embedAvatar.length) embedAvatar.css('box-shadow', '');
      }
    });
  }

  /**
   * Called when rules are updated (from config modal or quick filter popup).
   * Re-parses rules and refreshes all UI to reflect changes immediately.
   */
  onRulesChanged() {
    // Re-parse rules from config
    const rulesConfig = this.config.get('rulesConfig') || '';
    if (this.state && this.state.rules !== undefined) {
      this.state.rules = this.parseRulesForState(rulesConfig);
      // Mirror into persisted state via updateState so it is saved/synced (a plain
      // assignment isn't marked dirty, and main.js copies state.rulesConfig back on load)
      if (this.state.rulesConfig !== rulesConfig) {
        this.state.stateManager?.updateState({ rulesConfig });
      }
    }

    // Re-apply styling to all items
    if (this.items && this.items.length) {
      for (let i = 0; i < this.items.length; i++) {
        const item = this.items[i];
        if (item) {
          this.applyItemStyle(item, i === this.index);
        }
      }
    }

    // Update feed map if available
    if (typeof this.updateScrollPosition === 'function') {
      this.updateScrollPosition(true);
    }
  }

  /**
   * @deprecated Use onRulesChanged() instead
   */
  applyRuleStylingToAllItems() {
    this.onRulesChanged();
  }

  /**
   * Schedule a debounced refresh of rule color styling for all items.
   * Called when list cache is populated asynchronously.
   */
  scheduleHighlightRefresh() {
    if (this._highlightRefreshTimeout) {
      clearTimeout(this._highlightRefreshTimeout);
    }
    this._highlightRefreshTimeout = setTimeout(() => {
      this._highlightRefreshTimeout = null;
      this.refreshAllRuleColorStyling();
    }, 100);
  }

  /**
   * Re-applies rule color styling to all visible items.
   * Called after list cache is populated to update highlighting.
   */
  refreshAllRuleColorStyling() {
    if (!this.items || !this.items.length) return;

    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (item) {
        this.applyRuleColorStyling(item);
      }
    }
  }

  /**
   * Highlight matching text within an element by wrapping matches in styled spans.
   * @param {jQuery} $container - The container element
   * @param {RegExp} pattern - The pattern to match
   * @param {string} color - The highlight color
   */
  highlightMatchingText($container, pattern, color) {
    if (!$container.length) return;

    const highlightStyle = `background-color: ${color}33;`;

    // Process text nodes recursively
    const processNode = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent;
        if (!text || !pattern.test(text)) return;

        // Reset regex lastIndex
        pattern.lastIndex = 0;

        const fragment = document.createDocumentFragment();
        let lastIndex = 0;
        let match;

        while ((match = pattern.exec(text)) !== null) {
          // Add text before match
          if (match.index > lastIndex) {
            fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
          }

          // Add highlighted match
          const span = document.createElement('span');
          span.className = 'rule-content-highlight';
          span.style.cssText = highlightStyle;
          span.textContent = match[0];
          fragment.appendChild(span);

          lastIndex = pattern.lastIndex;
        }

        // Add remaining text
        if (lastIndex < text.length) {
          fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
        }

        // Replace the text node with the fragment
        if (fragment.childNodes.length > 0) {
          node.parentNode.replaceChild(fragment, node);
        }
      } else if (node.nodeType === Node.ELEMENT_NODE && !$(node).hasClass('rule-content-highlight')) {
        // Process child nodes (make a copy since we're modifying)
        Array.from(node.childNodes).forEach(processNode);
      }
    };

    $container.each(function() {
      Array.from(this.childNodes).forEach(processNode);
    });
  }

  /** Whether either most-blocked list is on and has anyone on it. */
  blockListsActive() {
    return (
      this.config.get('clearskyEnabled') &&
      Boolean(this.state.blocks?.all?.dids?.length || this.state.blocks?.recent?.dids?.length)
    );
  }

  /** Whether authors blocked by at least the threshold are marked. */
  blockCountActive() {
    return Boolean(this.config.get('blockCountEnabled'));
  }

  /** The block-count threshold from config (at least 1). */
  blockCountThreshold() {
    const threshold = Number(this.config.get('blockCountThreshold'));
    return Number.isFinite(threshold) && threshold >= 1 ? threshold : 1000;
  }

  /** What blockCountMatch needs from config: the mode and its thresholds. */
  blockCountSettings() {
    const number = (key, fallback, min, max = Infinity) => {
      const value = Number(this.config.get(key));
      return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
    };
    return {
      mode:
        this.config.get('blockCountMode') === BLOCK_COUNT_MODES.share
          ? BLOCK_COUNT_MODES.share
          : BLOCK_COUNT_MODES.count,
      threshold: this.blockCountThreshold(),
      shareThreshold: number('blockShareThreshold', 35, 1, 100),
      minBlocks: number('blockShareMinBlocks', 100, 0),
    };
  }

  /** Whether accounts the user follows are left unmarked (the default). */
  blockMarksSkipFollowed() {
    return !this.config.get('blockMarksApplyToFollowed');
  }

  /** Whether `did` is an account the user follows and so isn't marked. */
  blockMarksExempt(did) {
    return this.blockMarksSkipFollowed() && followedAccounts.isFollowed(did);
  }

  applyBlockStatus(element) {
    // Nothing to check against (lists off or couldn't be fetched, block counts off),
    // so don't resolve every author's handle for nothing
    if (!this.blockListsActive() && !this.blockCountActive()) return;

    // Try to get DID from profile link (when posts use DID-based URLs)
    let did = this.didFromItem(element);
    // Use getAuthorHandle which has multiple fallback strategies
    const handle = this.getAuthorHandle(element);

    // If no DID in URL, try the cache
    if (!did && handle) {
      // A cached null means resolution is in flight or already failed;
      // either way don't ask again for every render of this author's posts
      const cached = this.handleToDidCache.has(handle);
      did = this.handleToDidCache.get(handle);

      // If not in cache, resolve async (non-blocking)
      if (!cached) {
        this.handleToDidCache.set(handle, null);
        this.resolveHandleToDidForBlockList(handle).then((resolvedDid) => {
          if (resolvedDid) {
            this.handleToDidCache.set(handle, resolvedDid);
            // Re-apply block status now that we have the DID
            this.applyBlockStatusWithDid(element, resolvedDid);
          }
        }).catch(() => {
          // Silently ignore resolution failures (rate limits, etc)
        });
      }
    }

    if (did) {
      this.applyBlockStatusWithDid(element, did);
    }
  }

  /**
   * Resolve a handle to DID for most-blocked list checking, through the AT Protocol API.
   * Returns null without the API.
   */
  async resolveHandleToDidForBlockList(handle) {
    if (!this.api) return null;
    return this.api.resolveHandleToDid(handle);
  }

  getClearskyStyle(styleType, color) {
    if (styleType === 'None' || !color) return null;

    switch (styleType) {
      case 'Background':
        return { 'background-color': color };
      case 'Border':
        return { 'border': `2px solid ${color}`, 'border-radius': '4px' };
      case 'Underline':
        return { 'text-decoration': 'underline', 'text-decoration-color': color, 'text-underline-offset': '2px' };
      case 'Text color':
        return { 'color': color };
      default:
        return null;
    }
  }

  /**
   * How an author's DID is marked, from cached data only (never starts a lookup).
   * Accounts the user follows aren't marked unless `blockMarksApplyToFollowed` is on.
   * Precedence: last-24-hours list, then all-time list, then the block count or share.
   * Returns { type: 'recent'|'all'|'count'|null, color, styleType, count, share }
   * (count: the cached block count for 'count', else null; share: the block share, 0 to 1, in
   * share mode, else null).
   */
  getBlockInfoForDid(did) {
    const none = { type: null, color: null, styleType: null, count: null, share: null };
    if (!did || this.blockMarksExempt(did)) return none;

    if (this.config.get('clearskyEnabled')) {
      if ((this.state.blocks?.recent?.dids || []).includes(did)) {
        return {
          type: 'recent',
          color: this.config.get('clearskyColorRecent'),
          styleType: this.config.get('clearskyStyleTypeRecent'),
          count: null,
          share: null,
        };
      }
      if ((this.state.blocks?.all?.dids || []).includes(did)) {
        return {
          type: 'all',
          color: this.config.get('clearskyColorAll'),
          styleType: this.config.get('clearskyStyleTypeAll'),
          count: null,
          share: null,
        };
      }
    }

    if (this.blockCountActive()) {
      const match = blockCountMatch(
        blockCounts.get(did),
        blockCounts.getFollowers(did),
        this.blockCountSettings()
      );
      if (match) {
        return {
          type: 'count',
          color: this.config.get('blockCountColor'),
          styleType: this.config.get('blockCountStyleType'),
          count: match.blocks,
          share: match.share,
        };
      }
    }

    return none;
  }

  /**
   * Get most-blocked info for a handle (synchronous, uses cache; the feed map calls this).
   * Returns { type: 'recent'|'all'|'count'|null, color, styleType, count, share }
   */
  getClearskyBlockInfo(handle) {
    if (!handle) return this.getBlockInfoForDid(null);
    return this.getBlockInfoForDid(this.handleToDidCache.get(handle));
  }

  applyBlockStatusWithDid(element, did) {
    // Followed accounts aren't marked: until the follow list has been fetched once, wait for it,
    // so no followed author is marked, or looked up on Constellation, in the meantime. With a
    // copy already fetched, use it and refresh in the background when it's old.
    if (this.blockMarksSkipFollowed() && this.api) {
      if (!followedAccounts.hasList()) {
        followedAccounts.load(this.api).then(() => this.markBlockStatus(element, did));
        return;
      }
      followedAccounts.load(this.api);
    }
    this.markBlockStatus(element, did);
  }

  /** Mark the author `did` of `element` from what's known, looking up missing counts first. */
  markBlockStatus(element, did) {
    const info = this.getBlockInfoForDid(did);

    // Not on a list, not followed, and counts the mode needs aren't known yet: look them up,
    // then apply again. Failed lookups resolve to null and are cached (so nothing is needed
    // any more), and a lookup skipped while backing off isn't applied again, so this can't loop.
    if (!info.type && this.blockCountActive() && !this.blockMarksExempt(did)) {
      const settings = this.blockCountSettings();
      const needed = () =>
        blockCountsNeeded(blockCounts.get(did), blockCounts.getFollowers(did), settings);
      if (needed()) {
        blockCounts.lookupFor(did, settings).then(() => {
          if (!needed()) this.markBlockStatus(element, did);
        });
      }
    }

    const $el = $(element);
    if (!info.type) {
      $el.removeAttr(BLOCK_MARK_ATTR);
      return;
    }

    // The mark wins over an author rule's color: take back what applyRuleColorStyling gave the
    // display name and avatar (it leaves them alone from now on), then mark
    if (!$el.is(`[${BLOCK_MARK_ATTR}]`)) {
      const { displayNameEl, avatar } = this.ruleAuthorElements(element, this.getAuthorHandle(element));
      displayNameEl.css({ 'background-color': '', border: '', 'border-radius': '', padding: '' });
      avatar.css('box-shadow', '');
    }
    $el.attr(BLOCK_MARK_ATTR, info.type);

    const style = this.getClearskyStyle(info.styleType, info.color);
    const $links = $el.find(constants.PROFILE_SELECTOR);
    if (style) {
      $links.css(style);
    }
    if (info.type === 'count') {
      // In share mode the hover text also gives the share using Bluesky's own follower count
      // (Constellation's runs low for older accounts), fetched through the user's API login
      // only for marked authors; until it arrives (or without a login) it's left out.
      const profileFollowers = profileFollowerCounts.get(did);
      if (info.share !== null && profileFollowers === undefined && this.api) {
        profileFollowerCounts.lookup(did, this.api).then(() => {
          if (profileFollowerCounts.get(did) !== undefined) this.markBlockStatus(element, did);
        });
      }
      $links.first().attr('title', blockCountTitle(info.count, info.share, profileFollowers));
    }
    // Also apply to avatar (consistent with rule color styling)
    const avatar = $el.find('div[data-testid="userAvatarImage"]').first();
    if (avatar.length && info.color) {
      avatar.css({
        'box-shadow': `0 0 0 3px ${info.color}`,
        'border-radius': '50%'
      });
    }
  }

  // ===========================================================================
  // Item Loading
  // ===========================================================================

  filterItems() {
    return;
  }

  sortItems() {
    return;
  }

  showMessage(title, message) {
    this.hideMessage();
    this.messageContainer = $('<div id="messageContainer">');
    if (title) {
      const messageTitle = $('<div class="messageTitle">');
      $(messageTitle).html(title);
      this.messageContainer.append(messageTitle);
    }
    const messageBody = $('<div class="messageBody">');
    this.messageContainer.append(messageBody);
    $(messageBody).html(message);
    $(constants.FEED_CONTAINER_SELECTOR).filter(':visible').append(this.messageContainer);
    window.scrollTo(0, 0);
  }

  /** What a feed with no post to show says: `{ title, body }`, `body` as HTML. */
  emptyMessage() {
    return { title: 'No more unread posts.', body: "<p>You're all caught up.</p>" };
  }

  /** Say so when the feed has no post to show, with links that load more, or take that back. */
  updateEmptyMessage() {
    if ($(this.items).filter(':visible').length == 0) {
      const { title, body } = this.emptyMessage();
      this.showMessage(title, `${body}<div id="messageActions"/>`);
      if ($('#loadOlderAction').length == 0) {
        $('#messageActions').append($('<div id="loadOlderAction"><a>Load older posts</a></div>'));
        $('#loadOlderAction > a').on('click', () => this.loadOlderItems());
      }
      // Check if load newer button exists (more reliable than checking image class)
      if (this.loadNewerButton && $('#loadNewerAction').length == 0) {
        $('#messageActions').append($('<div id="loadNewerAction"><a>Load newer posts</a></div>'));
        $('#loadNewerAction > a').on('click', () => this.loadNewerItems());
      }
      // Hide and clear fixed sidecar panel since there's no selected post
      this.hideFixedSidecarPanel();
      this.clearFixedSidecarPanel();
    } else {
      this.hideMessage();
    }
  }

  hideMessage() {
    $('#messageContainer').remove();
    this.messageContainer = null;
  }

  showFeedLoading() {
    // Posts no load has processed stay hidden, with or without the spinner (a page without an
    // item handler may have turned this off)
    $('body').addClass(constants.HIDE_UNPROCESSED_CLASS);
    // Only show loading indicator on first load (early indicator from main.js)
    // Subsequent loads just use the CSS hiding without the spinner
    if (this.initialLoadComplete) {
      // For subsequent loads, just ensure CSS hiding is active if enabled
      if (this.config.get('showLoadingIndicator') !== false) {
        $('body').addClass('bsky-nav-loading-enabled').removeClass('bsky-nav-feed-ready');
      }
      return;
    }

    // Check if loading indicator is enabled (default true)
    if (this.config.get('showLoadingIndicator') === false) {
      // Remove classes and indicator when disabled
      $('body').removeClass('bsky-nav-feed-ready bsky-nav-loading-enabled');
      $('#feedLoadingIndicator').remove();
      return;
    }

    // Add class to enable CSS hiding, remove ready class
    $('body').addClass('bsky-nav-loading-enabled').removeClass('bsky-nav-feed-ready');

    // Only add indicator if not already present (may be added early in main.js)
    if ($('#feedLoadingIndicator').length) return;

    const indicator = $(`
      <div id="feedLoadingIndicator" style="position:absolute;top:0;left:0;right:0;bottom:0;display:flex;flex-direction:column;justify-content:center;align-items:center;background:var(--bsky-nav-bg);z-index:999;min-height:200px;">
        <div class="spinner" style="width:40px;height:40px;border:3px solid var(--bsky-nav-border);border-top-color:var(--bsky-nav-primary);border-radius:50%;animation:spin 0.8s linear infinite;"></div>
        <div class="loading-text" style="color:var(--bsky-nav-text-medium);font-size:14px;margin-top:12px;">Loading...</div>
      </div>
    `);
    // Try to append to main content area, fall back to body with fixed position
    const container = $('main[role="main"]').first();
    if (container.length) {
      container.css('position', 'relative').append(indicator);
    } else {
      indicator.css('position', 'fixed');
      $('body').append(indicator);
    }
  }

  hideFeedLoading() {
    clearTimeout(this._revealFallbackTimeout);
    this._revealFallbackTimeout = null;
    // Mark initial load complete so subsequent loads don't show spinner
    this.initialLoadComplete = true;

    // Add ready class to show items (CSS hides by default, shows when ready)
    $('body').addClass('bsky-nav-feed-ready');
    $('#feedLoadingIndicator').remove();
  }

  /**
   * Load items with retry for pages where feed loads asynchronously.
   * Used by Profile and Saved handlers.
   * @param {number} maxRetries - Maximum number of retry attempts (default: 10)
   * @param {number} retryDelay - Delay between retries in ms (default: 300)
   * @param {number} initialDelay - Initial delay before first attempt in ms (default: 500)
   */
  loadItemsWithRetry(maxRetries = 10, retryDelay = 300, initialDelay = 500) {
    let retryCount = 0;
    // One retry chain at a time; deactivate() cancels it
    clearTimeout(this._loadRetryTimeout);

    const tryLoad = () => {
      this._loadRetryTimeout = null;
      this.loadItems(this.getRetryRestoreTarget());
      const itemCount = this.items?.length || 0;

      if (itemCount === 0 && retryCount < maxRetries) {
        retryCount++;
        this._loadRetryTimeout = setTimeout(tryLoad, retryDelay);
      } else if (itemCount > 0) {
        // Items found - update feed map
        this.updateScrollPosition(true);
      }
    };

    // Initial delay to let feed render
    this._loadRetryTimeout = setTimeout(tryLoad, initialDelay);
  }

  /**
   * Restore target for loadItemsWithRetry() loads (none by default: select the top).
   * @returns {string|object|undefined}
   */
  getRetryRestoreTarget() {
    return undefined;
  }

  /**
   * Load and process items in the feed
   * @param {string|object} restoreTarget - Either a post ID string, or an object with { postId, index }
   *   Post ID is tried first; index is used as fallback if post is not found
   */
  loadItems(restoreTarget) {
    this.perfLog('loadItems called');

    // Show loading indicator while items are being processed
    this.showFeedLoading();

    // Minimal delay to allow browser to paint the loading indicator
    clearTimeout(this._loadItemsTimeout);
    this._loadItemsTimeout = setTimeout(() => {
      this._loadItemsTimeout = null;
      this._doLoadItems(restoreTarget);
    }, 0);
  }

  _doLoadItems(restoreTarget) {
    const perfEnd = this.perfStart('_doLoadItems');
    // Only preserveSelection loads keep the current selection while items are rebuilt;
    // other loads choose a new one (target post / top) after the rebuild.
    const preserveSelection = !!(restoreTarget && restoreTarget.preserveSelection);
    this._suspendSelectionTracking = !preserveSelection;
    if (!preserveSelection && this._index != null) {
      // Drop the old selection first: setIndex() skips the index already selected, so when
      // the rebuild put another post there (hide-read hid the top posts) the old, now hidden
      // post would keep the selection styling and postId
      const old = this.selectedItem[0];
      if (old && document.contains(old)) this.applyItemStyle(old, false);
      this._index = null;
    }
    try {
      this._doLoadItemsInner(restoreTarget);
    } finally {
      this._suspendSelectionTracking = false;
      perfEnd();
    }
  }

  _doLoadItemsInner(restoreTarget) {
    const classes = ['thread-first', 'thread-middle', 'thread-last'];
    const set = [];

    // Check if there are unrolled threads BEFORE cleanup - we want to preserve their state
    const unrolledRepliesCount = $('.unrolled-replies').not('.post-view-modal *').length;
    const hasUnrolledContent = unrolledRepliesCount > 0;

    // Only clean up unrolled content if the user has navigated away (no unrolled content visible)
    // If there's still unrolled content, preserve it and its hidden "View full thread" elements
    if (!hasUnrolledContent) {
      // Clean up unrolled replies from previous load
      // These are elements WE created and appended to React containers
      // Use individual try-catch per element since React may have removed parents

      // Only remove sidecar-replies when in fixed sidecar mode (inline sidecar should persist)
      if (this.isFixedSidecar()) {
        // Exclude elements inside post-view-modal and fixed-sidecar-panel to avoid affecting their content
        $('.sidecar-replies').not('.post-view-modal *').not('#fixed-sidecar-panel *').each((i, el) => {
          try {
            if (el.parentNode) {
              el.parentNode.removeChild(el);
            }
          } catch (e) {
            // Element already removed or parent changed - ignore
          }
        });
      }

      // Clear tracked unrolled post IDs when unrolled content is removed
      this.unrolledPostIds.clear();
      this.wholeThreads.clear();
      // Remove unrolled-duplicate class from items (safely)
      // Note: Only remove unrolled-duplicate class, NOT filtered class
      // The filtered class may have been set by an active filter rule and should persist
      try {
        $('.unrolled-duplicate').removeClass('unrolled-duplicate');
      } catch (e) {
        // Ignore - elements may have been removed
      }
      // Show any hidden "View full thread" elements (hidden by the class alone; no
      // jQuery show(), whose inline display would override Bluesky's row layout)
      try {
        $('.unrolled-view-full-thread-hidden').removeClass('unrolled-view-full-thread-hidden');
      } catch (e) {
        // Ignore - elements may have been removed
      }
    }

    // Hide empty thread containers (threads with no visible items)
    // .thread class is added to React-managed elements, so we CANNOT remove them
    // Only hide via CSS to avoid interfering with React's DOM management
    $('div.thread').each((i, thread) => {
      try {
        if (!document.contains(thread)) return;
        const hasVisibleItems = $(thread).find(this.selector).filter(':visible').length > 0;
        if (!hasVisibleItems) {
          $(thread).css('display', 'none');
        }
      } catch (e) {
        // Ignore errors during visibility check
      }
    });

    // Style posts the item observer skipped. It runs on the next animation frame and skips posts
    // inside a .thread; a load that runs first (a timer can fire between bsky.app adding posts and
    // that frame) marks their rows .thread, so they never get onItemAdded(). Unstyled, they have
    // no .item: filterItems() would hide their threads and they'd get no read, block or rule marks.
    $(this.selector)
      .filter(constants.LOADING_HIDDEN_ITEM_SELECTOR)
      .not('.item')
      .filter((i, item) => $(item).parents(this.selector).length === 0)
      .each((i, item) => this.applyItemStyle(item));

    // Stable sort indexes (feed order), counted over all posts, hidden ones included
    this.assignSortIndexes();

    // Items are hidden via CSS body.bsky-nav-feed-loading class
    let itemIndex = 0;
    let threadIndex = 0;
    let threadOffset = 0;

    $(this.selector)
      .filter(':visible')
      .each((i, item) => {
        $(item).attr('data-bsky-navigator-item-index', itemIndex++);
        const threadDiv = $(item).parent().parent();
        threadDiv.attr('data-bsky-navigator-thread-index', threadIndex);
        // Add .thread class early so sortItems() can find it
        threadDiv.addClass('thread');
        if (classes.some((cls) => $(threadDiv).hasClass(cls))) {
          set.push(threadDiv[0]);
          $(item).attr('data-bsky-navigator-thread-offset', threadOffset);
          threadOffset++;
          if ($(threadDiv).hasClass('thread-last')) {
            threadIndex++;
            threadOffset = 0;
          }
        }
      });

    // Clear any previous self-thread-continuation filtering (settings may have changed)
    try {
      $('.self-thread-continuation').removeClass('filtered self-thread-continuation');
      $('.has-self-thread-continuation').removeClass('has-self-thread-continuation');
    } catch (e) {
      // Ignore - elements may have been removed
    }

    // Group items by thread-index for self-thread handling
    const threadGroups = {};
    $(this.selector).filter(':visible').each((i, item) => {
      const threadIdx = $(item).closest('.thread').attr('data-bsky-navigator-thread-index');
      if (threadIdx !== undefined) {
        if (!threadGroups[threadIdx]) {
          threadGroups[threadIdx] = [];
        }
        threadGroups[threadIdx].push(item);
      }
    });

    // Handle self-thread posts based on unrolling setting
    const unrollingEnabled = this.shouldUnroll && this.shouldUnroll();

    for (const [threadIdx, items] of Object.entries(threadGroups)) {
      if (items.length > 1) {
        // Get author handles for all items in the thread group
        const handles = items.map(item => this.getAuthorHandle(item)).filter(Boolean);
        const uniqueHandles = new Set(handles);

        // If all posts are by the same author, it's a self-thread
        if (uniqueHandles.size === 1 && handles.length === items.length) {
          // Detect thread position using DOM thread indicators (classes may not be applied yet)
          // This mirrors the logic in applyThreadStyling()
          const getThreadPosition = (item) => {
            const threadIndicator = $(item).find('div.r-lchren, div.r-1mhb1uw > svg');
            const avatarDiv = $(item).find('div[data-testid="userAvatarImage"]');
            if (threadIndicator.length === 0) {
              return 'standalone'; // No thread indicators - single post
            }
            if (threadIndicator.length === 1) {
              const parent = threadIndicator.parents().has(avatarDiv).first();
              const children = parent.find('*');
              if (children.index(threadIndicator) < children.index(avatarDiv)) {
                return 'last'; // Line going up (reply) - thread-last
              } else {
                return 'first'; // Line going down - thread-first (root)
              }
            }
            return 'middle'; // Two indicators - thread-middle
          };

          if (unrollingEnabled) {
            // Check if we have a root post in this group
            const positions = items.map(item => ({ item, position: getThreadPosition(item), handle: this.getAuthorHandle(item) }));
            const hasRoot = positions.some(p => p.position === 'first');

            if (hasRoot) {
              // Normal case: root post is visible, filter continuation posts
              // They'll be shown when the root post is unrolled
              items.forEach(item => {
                const position = getThreadPosition(item);
                if (position === 'last' || position === 'middle') {
                  $(item).addClass('filtered self-thread-continuation');
                  $(item).closest('.thread').addClass('has-self-thread-continuation');
                }
              });
            } else {
              // Missing root case: we only have continuation posts (post 2, 3, etc.)
              // Keep the first continuation post visible and queue it for proactive unrolling
              // Sort by thread position to find the earliest continuation post
              const sortedByPosition = [...items].sort((a, b) => {
                const posA = getThreadPosition(a);
                const posB = getThreadPosition(b);
                // middle posts come before last posts
                const priority = { 'middle': 1, 'last': 2, 'standalone': 0 };
                return (priority[posA] || 0) - (priority[posB] || 0);
              });

              // Keep the first post visible for unrolling, filter the rest
              const firstPost = sortedByPosition[0];
              sortedByPosition.slice(1).forEach(item => {
                $(item).addClass('filtered self-thread-continuation');
                $(item).closest('.thread').addClass('has-self-thread-continuation');
              });

              // Queue this post for proactive unrolling (async, after loadItems completes)
              if (!this._pendingProactiveUnrolls) {
                this._pendingProactiveUnrolls = [];
              }
              this._pendingProactiveUnrolls.push(firstPost);
            }
          } else {
            // When unrolling is disabled, reorder self-thread posts to be in correct order
            // first (root) -> middle -> last (final reply)
            const sortedItems = [...items].sort((a, b) => {
              const posA = getThreadPosition(a);
              const posB = getThreadPosition(b);
              // Priority: first (0) < middle (1) < last (2)
              const priority = { 'first': 0, 'standalone': 0, 'middle': 1, 'last': 2 };
              return (priority[posA] ?? 1) - (priority[posB] ?? 1);
            });

            // Check if reordering is needed
            const needsReorder = items.some((item, i) => item !== sortedItems[i]);

            if (needsReorder) {
              // Reorder the thread containers in the DOM
              // Insert each thread container in the correct order after the previous one
              for (let i = 1; i < sortedItems.length; i++) {
                const threadDiv = $(sortedItems[i]).closest('.thread');
                const prevThreadDiv = $(sortedItems[i - 1]).closest('.thread');
                threadDiv.insertAfter(prevThreadDiv);
              }
            }
          }
        }
      }
    }

    this.sortItems();
    this.updateMutesForLoad();
    this.filterItems();

    // Filter out embedded posts (posts that are inside another post)
    // Also filter out "View full thread" placeholders (they match selector but have no data-testid)
    // And filter out stale React elements that are disconnected or hidden
    // Explicitly exclude .filtered items (CSS display:none may not be applied yet for :visible check)
    const newItems = $(this.selector).filter(':visible').not('.filtered').filter((i, item) => {
      // Exclude stale React elements - check both isConnected and offsetParent
      // (offsetParent is null for hidden/detached elements)
      if (!item.isConnected || item.offsetParent === null) return false;
      // Check if this item is inside another item matching the selector
      if ($(item).parents(this.selector).length > 0) return false;
      // Exclude "View full thread" elements - real posts have data-testid="feedItem-by-..."
      // Also accept items with aria-label="Post by ..." or containing post UI elements
      // (saved/bookmarks page items lack testid but contain postText/likeBtn)
      const testId = $(item).attr('data-testid') || '';
      const ariaLabel = $(item).attr('aria-label') || '';
      const hasPostUI = $(item).find('[data-testid="postText"], [data-testid="likeBtn"]').length > 0;
      if (!testId.startsWith('feedItem-by-') &&
          !testId.startsWith('postThreadItem-by-') &&
          !ariaLabel.startsWith('Post by ') &&
          !hasPostUI) return false;
      return true;
    });
    this.setItems(newItems);

    // Update mainNavList selection to stay in sync with items
    if (this.mainNavList) {
      this.mainNavList.setIndexSilent(this._index ?? 0);
    }

    // Re-setup intersection observer for the new items
    this.visibleItems = [];
    this.setupIntersectionObserver();

    this.itemStats.oldest = this.itemStats.newest = null;
    $(this.selector)
      .filter(':visible')
      .each((i, item) => {
        const timestamp = this.getTimestampForItem(item);
        // Not a post: the selector also matches the feed links beside the page
        if (!timestamp) return;
        if (!this.itemStats.oldest || timestamp < this.itemStats.oldest) {
          this.itemStats.oldest = timestamp;
        }
        if (!this.itemStats.newest || timestamp > this.itemStats.newest) {
          this.itemStats.newest = timestamp;
        }

      });

    this.enableFooterObserver();

    if (this.index != null) {
      this.applyItemStyle(this.selectedItem, true);
    }

    this.applyThreadIndicatorStyles();

    $(this.selector).off(this.itemMouseOverEvent).on(this.itemMouseOverEvent, this.onItemMouseOver);
    $(this.selector).closest('div.thread').addClass('bsky-navigator-seen');
    $(this.selector)
      .closest('div.thread')
      .removeClass(['loading-indicator-reverse', 'loading-indicator-forward']);

    this.refreshItems();

    this.loading = false;
    // Load finished normally - the loadOlderItems() fallback timer has nothing to do
    clearTimeout(this._loadOlderTimeout);
    this._loadOlderTimeout = null;
    $('img#loadOlderIndicatorImage').addClass('image-highlight');
    $('img#loadOlderIndicatorImage').removeClass('toolbar-icon-pending');

    // Parse restore target - can be a string (post ID) or object { postId, index, preserveSelection }
    let targetPostId, targetIndex, preserveSelection;
    if (typeof restoreTarget === 'string') {
      targetPostId = restoreTarget;
    } else if (restoreTarget && typeof restoreTarget === 'object') {
      targetPostId = restoreTarget.postId;
      targetIndex = restoreTarget.index;
      preserveSelection = restoreTarget.preserveSelection;
    }

    // Try to restore focus position:
    // - If preserveSelection is true, keep current selection without any changes (for onItemAdded reloads)
    // - Otherwise try to find the target post by ID, or start fresh at top
    let restoreMethod = 'none';

    if (preserveSelection) {
      // Within-session preserve: don't change selection, just ensure styling is correct
      if (this._index != null && this._index >= 0 && this.items?.length > 0) {
        // Clamp index if items were removed
        const safeIndex = Math.min(this._index, this.items.length - 1);
        if (safeIndex !== this._index) {
          this._index = safeIndex;
          this.postId = this.postIdForItem(this.selectedItem);
        }
        // Just apply styling, no scroll, no state updates
        this.applyItemStyle(this.selectedItem, true);
        restoreMethod = 'preserveSelection-keep';
      } else if (this.items?.length > 0) {
        // No current selection but we have items - this is first load after items became available
        // Select the post the page's URL names, else restore from StateManager (cross-session restore)
        const initialPostId = this.getInitialTargetPostId();
        const statePostId = this.state?.focusedPostId;
        if (initialPostId && this.jumpToPost(initialPostId)) {
          restoreMethod = 'preserveSelection-initial-postId';
        } else if (statePostId && this.jumpToPost(statePostId)) {
          restoreMethod = 'preserveSelection-state-postId';
        } else {
          // Post not found - start fresh at top
          this.setIndex(0);
          this.updateItems();
          this.expandItem(this.selectedItem);
          restoreMethod = 'preserveSelection-fallback-0';
        }
      } else {
        // No items yet - will retry when items are added
        restoreMethod = 'preserveSelection-no-items';
      }
    } else if (targetPostId && this.jumpToPost(targetPostId)) {
      // Cross-session restore: found the target post
      restoreMethod = 'targetPostId';
    } else if (this.items?.length > 0) {
      // Target post not found or no target - start fresh at top
      // (Don't use index fallback - the feed content has changed, so index is meaningless)
      this.setIndex(0);
      this.updateItems();
      this.expandItem(this.selectedItem);
      restoreMethod = 'fallback-0';
    } else {
      // No items yet - skip restore, will be handled by subsequent onItemAdded
      restoreMethod = 'skipped-no-items';
    }

    this.updateInfoIndicator();
    this.enableFooterObserver();
    this.updateEmptyMessage();

    // Re-enable mouse focus after loading
    this.ignoreMouseMovement = false;

    // Mark the posts this load has filtered and sorted: the loading CSS hides only unmarked
    // ones, so a later load (older/newer posts, a re-sort) keeps these on screen. Counted with
    // the loading CSS's own selector: this.selector can match other links before any post.
    const posts = $(constants.LOADING_HIDDEN_ITEM_SELECTOR).attr(constants.PROCESSED_ITEM_ATTR, '');

    // Hide loading indicator now that items are fully processed and sorted. A load that ran
    // before bsky.app rendered any posts (activate() runs as soon as the route matches) has
    // processed nothing: revealing now would show the posts unfiltered and unsorted when they
    // arrive, until the debounced onItemAdded() reload. Wait for that reload instead, with a
    // fallback so a feed that really is empty doesn't keep the loading indicator up.
    if (posts.length === 0) {
      if (!this._revealFallbackTimeout) {
        this._revealFallbackTimeout = setTimeout(
          () => this.hideFeedLoading(),
          constants.EMPTY_FEED_REVEAL_FALLBACK_MS
        );
      }
    } else {
      this.hideFeedLoading();
    }

    // Look up self-replies to hide up front (async; re-filters when it learns something)
    this.refreshSelfReplyPrehide();

    // Process any pending proactive unrolls (async, doesn't block loadItems)
    // These are self-thread continuation posts where the root post is missing/filtered
    if (this._pendingProactiveUnrolls?.length > 0) {
      const pendingItems = this._pendingProactiveUnrolls;
      this._pendingProactiveUnrolls = [];
      this._processProactiveUnrolls(pendingItems);
    }

    // Note: scrolling is handled by jumpToPost/setIndex -> updateItems()
    // No additional scroll needed here
  }

  /**
   * Process proactive unrolls for self-thread continuation posts where the root is missing.
   * This fetches the full thread via API and renders an unrolled view starting from the root.
   * @param {Array} items - Array of DOM elements (continuation posts) to proactively unroll
   * @private
   */
  async _processProactiveUnrolls(items) {
    for (const item of items) {
      try {
        // Skip if item is no longer in DOM, or hidden as a self-reply an earlier item's
        // unrolled thread shows
        if (!document.contains(item) || item.classList.contains('self-reply-prehidden')) {
          continue;
        }

        // Get thread data for this continuation post
        const thread = await this.getThreadForItem(item);
        if (!thread) {
          continue;
        }

        // Find the root of the self-thread by traversing parent chain
        let rootThread = thread;
        const authorDid = thread.post?.author?.did;
        while (rootThread.parent?.post?.author?.did === authorDid) {
          // Parent is by same author - continue up the chain
          const parentThread = await this.api.getThread(rootThread.parent.post.uri);
          if (parentThread) {
            rootThread = parentThread;
          } else {
            break;
          }
        }

        // Now unroll from the root
        if (rootThread.post?.author?.did === authorDid) {
          // Get all posts in the self-thread
          const unrolledPosts = await this.api.unrollThread(rootThread);
          if (unrolledPosts.length > 1) {
            // Render the unrolled thread in place of the continuation post
            await this._renderProactiveUnroll(item, rootThread, unrolledPosts);
          }
        }
      } catch (e) {
        console.warn('[bsky-navigator] Error in proactive unroll:', e);
      }
    }
  }

  /**
   * Tag an unrolled thread's scroll container for "Fit posts to screen" (the CSS caps it
   * at the visible height minus the post chrome) and publish that chrome height: the
   * post's header and action bar, which sit outside the container. Call after the replies
   * are inserted so the measurement includes them.
   * @private
   */
  _markUnrollContainer($item, $container) {
    const container = $($container)[0];
    const item = $($item)[0];
    if (!container || !item) return;
    container.classList.add('bsky-nav-unroll-scroll');
    container.style.setProperty('--bsky-nav-unroll-chrome', `${item.offsetHeight - container.offsetHeight}px`);
  }

  /**
   * Render an unrolled thread view for a continuation post where the root was missing.
   * Shows all posts starting from the root (which may have been read/filtered).
   * @param {Element} item - The continuation post DOM element
   * @param {Object} rootThread - The thread data starting from the root post
   * @param {Array} unrolledPosts - Array of all posts in the self-thread
   * @private
   */
  async _renderProactiveUnroll(item, rootThread, unrolledPosts) {
    const ownPost = $(item).find('div[data-testid="contentHider-post"]').first();
    const parent = ownPost.parent();
    if (!parent.length) return;
    // The item's own post is one of the unrolled posts rendered below, so hide bsky.app's
    // copy of it (otherwise it shows twice, and takes the first place in j/k order)
    ownPost.addClass('proactive-unroll-own-post');

    // Style the container for scrolling
    parent.css({
      'overflow-y': 'scroll',
      'max-height': '80vH',
      'padding-top': '1em',
      'overscroll-behavior': 'contain',
      'padding-left': '44px',
      'position': 'relative'
    });

    // Remove existing unrolled content if any
    parent.find('.unrolled-replies').remove();
    parent.find('.unrolled-post-first').remove();
    parent.find('.proactive-unroll-root').remove();

    const totalPosts = unrolledPosts.length;
    const rootPost = unrolledPosts[0];

    // Add the root post (post 1) at the top - this is the missing/filtered post
    const rootPostUrl = urlForPost(rootPost);
    const rootDiv = $('<div class="proactive-unroll-root"/>');
    rootDiv.append($(`<a href="${this.escapeHtml(rootPostUrl)}" class="unrolled-post-number unrolled-post-first" title="Post 1 of ${totalPosts}">1<span class="unrolled-post-total">/${totalPosts}</span></a>`));
    rootDiv.append($(this.bodyTemplate(this.formatPostData(rootPost))));
    rootDiv.append($(this.footerTemplate(this.formatPostData(rootPost))));
    this.finishRendered(rootDiv);
    // Below bsky.app's author row (the rows before the hidden post), which heads the thread.
    // The CSS hides that row's timestamp: it is the hidden post's, and each unrolled post
    // shows its own.
    ownPost.before(rootDiv);

    // Mark root post as read (since it was likely already read/filtered)
    const rootPostId = rootPost.uri.split('/').slice(-1)[0];
    if (this.state.seen[rootPostId]) {
      rootDiv.addClass('item-read');
    }

    // Create container for continuation posts. It goes before bsky.app's action row (the
    // hidden post's), which then ends the thread as its bookmark / share / menu / watch row;
    // the CSS hides the reply / repost / like buttons there (each post has its own). Only the
    // script's own nodes are placed: bsky.app's stay where React put them.
    const actionRow = ownPost.nextAll().filter((_, el) => !!el.querySelector('button[data-testid="postDropdownBtn"]')).first();
    const div = $('<div class="unrolled-replies"/>');
    if (actionRow.length) {
      actionRow.before(div);
    } else {
      parent.append(div);
    }

    // Track post IDs and add continuation posts
    const unrolledIds = [];
    unrolledPosts.slice(1).forEach((p, i) => {
      const postNum = i + 2;
      const postId = p.uri.split('/').slice(-1)[0];
      unrolledIds.push(postId);
      this.unrolledPostIds.add(postId);

      const reply = $('<div class="unrolled-reply"/>');
      reply.attr('data-unrolled-post-id', postId);
      reply.append($('<hr class="unrolled-divider"/>'));
      const isLastPost = postNum === totalPosts;
      const postNumberClass = isLastPost ? 'unrolled-post-number unrolled-post-last' : 'unrolled-post-number';
      reply.append(
        $(`<a href="${this.escapeHtml(urlForPost(p))}" class="${postNumberClass}" title="Post ${postNum} of ${totalPosts}">${postNum}<span class="unrolled-post-total">/${totalPosts}</span></a>`)
      );
      reply.append($(this.bodyTemplate(this.formatPostData(p))));
      reply.append($(this.footerTemplate(this.formatPostData(p))));
      this.finishRendered(reply);

      // Apply read status
      if (this.state.seen[postId]) {
        reply.addClass('item-read');
      }

      div.append(reply);
    });
    this._markUnrollContainer(item, parent);
    this.unrolledThreads.set($(item)[0], unrolledPosts);
    this.learnPosts(unrolledPosts);
    this.applyTopicBadges(item);

    // Filter out any other feed items that match unrolled posts
    // (not this item: its own post is among them)
    this.items.each((i, feedItem) => {
      if (feedItem === $(item)[0]) return;
      const feedItemPostId = this.postIdForItem(feedItem);
      if (feedItemPostId && unrolledIds.includes(feedItemPostId)) {
        $(feedItem).addClass('filtered unrolled-duplicate');
        $(feedItem).closest('.thread').addClass('has-unrolled-duplicate');
      }
    });

    // Cache this as a self-thread
    const currentPostId = this.postIdForItem(item);
    if (currentPostId) {
      this.selfThreadCache[currentPostId] = true;
    }
    this.selfThreadCache[rootPostId] = true;

    // Selected before its thread was rendered: step through its posts from here
    this.enterProactiveThread(item);

    // The sidecar lists the replies to every post the item shows; draw it again if it is up
    this.wholeThreads.set(currentPostId, rootThread);
    const shown = this.sidecarThread?.post?.uri.split('/').pop();
    if (shown === currentPostId && !this.sidecarDrill?.stack.length) {
      await this.renderSidecarLevel();
      this.restoreSidecarFocus();
    }
  }

  applyThreadIndicatorStyles() {
    $('div.r-1mhb1uw').each((i, el) => {
      const ancestor = $(el).parent().parent().parent().parent();
      $(el).parent().parent().parent().addClass('item-selection-inactive');
      if ($(ancestor).prev().find('div.item-unread').length) {
        $(el).parent().parent().parent().addClass('item-unread');
        $(el).parent().parent().parent().removeClass('item-read');
      } else {
        $(el).parent().parent().parent().addClass('item-read');
        $(el).parent().parent().parent().removeClass('item-unread');
      }
    });
    $('div.r-1mhb1uw svg').each((i, el) => {
      $(el).find('line').attr('stroke', this.config.get('threadIndicatorColor'));
      $(el).find('circle').attr('fill', this.config.get('threadIndicatorColor'));
    });
  }

  refreshItems() {
    $(this.items).each((index, _item) => {
      this.applyItemStyle(this.items[index], index == this.index);
    });
    $(this.items).css('opacity', '100%');
  }

  updateInfoIndicator() {
    // Use this.items but filter out items with .filtered class
    const allItems = this.items;
    const visibleItems = $(allItems).not('.filtered');
    const filteredItems = $(allItems).filter('.filtered');

    this.itemStats.unreadCount = visibleItems.filter('.item-unread').length;
    this.itemStats.filteredCount = filteredItems.length;
    this.itemStats.shownCount = visibleItems.length;

    // Find current index within visible items only
    const visibleIndex = visibleItems.index(this.selectedItem);
    const index = this.itemStats.shownCount ? visibleIndex + 1 : 0;

    // The status bar's counts, on the pages that show them (FeedItemHandler.useStatusBar)
    if (this.infoIndicator) {
      // Only show filtered count if there are filtered items
      const filterStats = this.itemStats.filteredCount > 0 ? `<strong>${this.itemStats.filteredCount}</strong> filtered, ` : '';
      const { oldest, newest } = this.itemStats;
      const dates = (format) =>
        oldest ? `${dateFns.format(oldest, format)} - ${dateFns.format(newest, format)}` : '';
      this.infoIndicator.attr('title', dates('yyyy-MM-dd hh:mmaaa'));
      this.infoIndicator.find('#infoIndicatorText').html(`
<div id="itemCountStats">
<strong>${index}</strong>${this.threadIndex != null ? `<span>.${this.threadIndex + 1}</span>` : ''}/<strong>${this.itemStats.shownCount}</strong> (${filterStats}<strong>${this.itemStats.unreadCount}</strong> new)
</div>
<div class="bsky-nav-bar-dates">${dates('MMM d h:mmaaa')}</div>`);
    }

    if (
      this.config.get('showPostCounts') == 'All' ||
      (this.selectedItem && this.config.get('showPostCounts') == 'Selection')
    ) {
      const bannerDiv = $(this.selectedItem).find('div.item-banner').first().length
        ? $(this.selectedItem).find('div.item-banner').first()
        : $(this.selectedItem)
            .find('div')
            .first()
            .prepend($('<div class="item-banner"/>'))
            .children('.item-banner')
            .last();
      $(bannerDiv).html(
        `<strong>${index}</strong>${this.threadIndex != null ? `<span>.${this.threadIndex + 1}/${this.unrolledReplies.length + 1}</span>` : ''}/<strong>${this.itemStats.shownCount}</strong>`
      );
    }
  }

  loadNewerItems() {
    // Try to find the button if not already set
    if (!this.loadNewerButton) {
      const button = $(constants.LOAD_NEW_BUTTON_SELECTOR)[0];
      if (button) {
        this.loadNewerButton = button;
      } else {
        return;
      }
    }
    this.loadingNew = true;
    this.settleMutesOnLoad();
    this.hideNewPostsPill();

    // Show loading indicator (CSS class hides items)
    this.showFeedLoading();

    // Save post ID and index before any DOM changes - be defensive about missing elements
    // Post ID is preferred for restoration; index is fallback if post is no longer in feed
    const oldPostId = this.selectedItem ? this.postIdForItem(this.selectedItem) : null;
    const oldIndex = this.index;

    // Clear selection styling before clicking (be defensive)
    // Check that element is still in the DOM before trying to style it
    try {
      if (this.selectedItem && $(this.selectedItem).length && document.contains($(this.selectedItem)[0])) {
        this.applyItemStyle(this.selectedItem, false);
      }
    } catch (e) {
      console.warn('[bsky-navigator] Error clearing selection:', e);
    }

    // Click the native button to load new posts
    $(this.loadNewerButton).click();

    this._loadNewerTimeout = setTimeout(() => {
      this._loadNewerTimeout = null;
      try {
        this.settleMutesOnLoad();
        this.loadItems({ postId: oldPostId, index: oldIndex });
      } catch (e) {
        console.warn('[bsky-navigator] Error in loadItems after loadNewer:', e);
      }
      $('img#loadNewerIndicatorImage').removeClass('image-highlight');
      $('img#loadNewerIndicatorImage').removeClass('toolbar-icon-pending');
      $('#loadNewerAction').remove();
      this.loadingNew = false;
      // Clear button reference and restart observer to detect new buttons
      this.loadNewerButton = null;
      this.setupLoadNewerObserver();
    }, 1000);
  }

  /** The item that comes last on the page (the feed's sort may differ from DOM order). */
  lastItemInDocument() {
    let last = null;
    for (const item of this.items) {
      const el = item?.jquery ? item[0] : item;
      if (!el?.isConnected) continue;
      if (!last || last.compareDocumentPosition(el) & last.DOCUMENT_POSITION_FOLLOWING) last = el;
    }
    return last;
  }

  /**
   * Load the next page of older posts. Asked for explicitly (U, the toolbar), the
   * selection moves to the last post first; from the footer observer it stays put.
   */
  loadOlderItems({ moveSelection = true } = {}) {
    if (this.loading) return;

    // bsky.app's load-more sentinel for this feed (from the IntersectionObserver proxy):
    // the one after its last post, not a hidden tab's or screen's (loadMoreSentinels.js)
    const target = unsafeWindow.__bskyNavGetLoadMoreTarget?.(this.lastItemInDocument());
    if (!target) return;
    const { callback: loadMoreCallback, sentinel: loadMoreSentinel } = target;

    // Show loading indicator (CSS class hides items)
    this.showFeedLoading();

    $('img#loadOlderIndicatorImage').removeClass('image-highlight');
    $('img#loadOlderIndicatorImage').addClass('toolbar-icon-pending');
    this.loading = true;
    const reversed = this.state.feedSortReverse;
    const index = reversed ? 0 : this.items.length - 1;
    if (moveSelection) {
      this.setIndex(index);
      this.updateItems();
    }
    const indicatorElement = this.items.length ? this.items[index] : $(this.selector).eq(index)[0];
    $(indicatorElement)
      .closest('div.thread')
      .addClass(
        this.state.feedSortReverse ? 'loading-indicator-forward' : 'loading-indicator-reverse'
      );

    // Use the actual sentinel element that Bluesky's observer is watching
    loadMoreCallback([
      {
        time: performance.now(),
        target: loadMoreSentinel,
        isIntersecting: true,
        intersectionRatio: 1,
        boundingClientRect: loadMoreSentinel.getBoundingClientRect(),
        intersectionRect: loadMoreSentinel.getBoundingClientRect(),
        rootBounds: document.documentElement.getBoundingClientRect(),
      },
    ]);

    // Fallback timeout to reset loading state if items don't trigger loadItems()
    // This handles edge cases where new items aren't detected by the MutationObserver
    clearTimeout(this._loadOlderTimeout);
    this._loadOlderTimeout = setTimeout(() => {
      this._loadOlderTimeout = null;
      if (this.loading) {
        this.loading = false;
        $('img#loadOlderIndicatorImage').addClass('image-highlight');
        $('img#loadOlderIndicatorImage').removeClass('toolbar-icon-pending');
        // Nothing arrived in time (the real end of the feed, or a slow page): keep the
        // reader's selection and place, and don't let the footer observer ask again until
        // the number of posts changes (else it would retry every few seconds at the end).
        // A page that arrives later still goes through onItemAdded -> loadItems, which
        // re-arms the observer on the new last post.
        this._footerPausedAtCount = this.items.length;
        this.loadItems({ preserveSelection: true });
      }
    }, 3000);
  }
}
