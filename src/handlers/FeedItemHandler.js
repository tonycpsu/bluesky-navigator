// FeedItemHandler.js - Handler for the home feed page

import constants from '../constants.js';
import * as utils from '../utils.js';
import { ItemHandler, badgePlaceAbove, isHidden, postOfHref } from './ItemHandler.js';
import { periodToMs, tagTimestampAgeAt } from '../timestampAge.js';
import { format, formatDistanceToNowStrict } from 'date-fns';
import icons from '../icons.js';
import { LAYOUT_CHANGED_EVENT } from '../components/LeftSidebar.js';
import { watchService, WATCH_CHANGED_EVENT } from '../watch/WatchService.js';
import { hiddenAsRead } from '../watch/watchRecords.js';
import { virtualizedListActive } from '../bskyFeatureOverride.js';
import { topicService } from '../topics/TopicService.js';
import { tagService } from '../topics/TagService.js';
import { decideMutes } from '../topics/feedMutes.js';
import { noteMuted } from '../topics/muteCounts.js';
import { READER_MUTES_EVENT, muteTopic, showMutedPosts } from '../topics/muteTopic.js';
import { trendOf } from '../topics/topicMenu.js';
import { TOPICS_OFF_MESSAGE } from '../topics/topicsPanel.js';
import { showMessageToast } from '../markdownLinks/backupPost.js';
import { MODAL_DIALOG_SELECTOR } from '../bskyDialog.js';
import {
  MUTED_CLASS,
  collapsedIdIn,
  collapsedRows,
  placeMutedLine,
  removeMutedLine,
  rowOfItem,
  updateCollapsedLines,
  updateMutedCount,
} from './mutedPosts.js';
import { didOfUri, selfRepliesToPrehide } from './selfReplyPrehide.js';
import {
  VFT_HIDDEN_CLASS,
  orderFeedRows,
  viewFullThreadRowsToHide,
} from './viewFullThread.js';
import {
  getFeedMapConfig,
  createFeedMapElements,
  attachFeedMapToHandler,
  setupFeedMapHandlers,
  renderZoomSegment,
  createHeatLevelFn,
  formatRankBand,
  findNewPostsBoundary,
  newestPostId,
  HEAT_CLASSES,
  HEAT_LEVELS,
} from './feedMapUtils.js';

/** sessionStorage key: the virtualized-list warning toast was shown this session. */
const VIRTUALIZED_WARNING_KEY = 'bsky-nav-virtualized-list-warned';
/** Class of the virtualized-list warning toast. */
const VIRTUALIZED_WARNING_CLASS = 'bsky-nav-virtualized-warning';
/** How long the virtualized-list warning toast stays. */
const VIRTUALIZED_WARNING_MS = 10000;
/**
 * sessionStorage key: the page was reloaded this session because bsky.app virtualized the feed
 * although the script turns that off (it ran too late on that load), so it isn't done again.
 */
const VIRTUALIZED_RELOAD_KEY = 'bsky-nav-virtualized-list-reloaded';
/** Only so soon after the page loaded does that reload happen, before the user is busy in it. */
const VIRTUALIZED_RELOAD_WITHIN_MS = 60000;
/** The virtualized-list warning was given in this page load. */
let virtualizedListWarned = false;

/** A feed item hidden up front because an earlier item's unrolled thread will show it. */
const SELF_REPLY_PREHIDDEN_CLASS = 'self-reply-prehidden';
/** Rounds of fetching a thread's posts between a self-reply and the post that starts it. */
const SELF_REPLY_MAX_ANCESTOR_ROUNDS = 10;

/**
 * Reload the page, unless it was reloaded for this already this session or has been open too
 * long. Returns whether it is reloading.
 */
function reloadOnceForVirtualizedList() {
  try {
    if (window.performance.now() > VIRTUALIZED_RELOAD_WITHIN_MS) return false;
    if (window.sessionStorage.getItem(VIRTUALIZED_RELOAD_KEY)) return false;
    window.sessionStorage.setItem(VIRTUALIZED_RELOAD_KEY, '1');
  } catch {
    // no sessionStorage: no way to tell a reload loop from a first load, so don't reload
    return false;
  }
  window.location.reload();
  return true;
}

/** GM storage key for the per-feed "newest post you had seen" anchors. */
const FEED_ANCHORS_KEY = 'bluesky_navigator_feed_anchors';
/** Most feeds to keep anchors for; the least recently updated ones are dropped. */
const FEED_ANCHORS_MAX = 50;

const { waitForElement, announceToScreenReader, getAnimationDuration } = utils;

/** The links to profiles in bsky.app's navigation, among them the one to the user's own. */
const OWN_LINK_SELECTOR = 'nav[role="navigation"] a[href^="/profile/"]';

/** What counts as the reader having begun to use the feed. */
const INPUT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

/** What `M` leaves the page alone for: dialogs and menus, the script's and bsky.app's. */
const OPEN_LAYER_SELECTOR = `${MODAL_DIALOG_SELECTOR}, [role="menu"], .bsky-nav-timeout-popup`;
/**
 * How long, on Home, a mute the reader has asked for waits for the topic's posts. Those found later
 * are treated like any others.
 */
const SETTLE_MS = 30 * 1000;

/**
 * The posts muted on Home. Shared by the feed handlers, as bsky.app keeps Home behind a profile,
 * whose handler's filterItems() goes over Home's posts too.
 */
const homeMutes = {
  /** The Tag to show for each muted post, by its id (`muteIdOf`), as last decided. */
  tags: new Map(),
  /** Muted ids whose row in one thread is left alone (`muteRowKey`). */
  spared: new Set(),
  /** The ids of the posts there have been when it was decided. */
  known: new Set(),
  /** Whether the reader chose to see them. */
  revealed: false,
  /** Whether each is collapsed to one line instead of hidden (the setting `mutedTopicPosts`). */
  collapses: false,
  /** Whether the last filter run left marks or lines on posts. */
  hasMarks: false,
  /** The ids of the collapsed posts the reader has opened since the page loaded. */
  opened: new Set(),
  /**
   * The topics the reader has just muted, none of whose posts have been found yet, with the time
   * when that ends (null until Home shows): their posts go wherever they are.
   */
  settling: new Map(),
  /** The ids of the posts such a mute has just hidden, by topic, until a filter run counts them. */
  uncounted: new Map(),
  /**
   * What Undo of the reader's last mute brings back besides the posts, or null: `selection` is the
   * selected post if the mute took it away, `{postId, top}`, and `readIds` are the read posts it took
   * away, which hide-read would keep hidden.
   */
  undo: null,
};

/** The id a post's mute is remembered by. Not its URI, which can become known only later. */
const muteIdOf = (post) => `${post.actor.toLowerCase()}/${post.rkey}`;

/** One post's row in one thread of the feed. */
const muteRowKey = (id, item) =>
  `${id} ${item.closest('.thread')?.getAttribute('data-bsky-navigator-sort-index')}`;

const rkeyOfUri = (uri) => uri?.split('/').pop();

const sameTags = (a, b) =>
  a.size === b.size &&
  [...a].every(([id, tag]) => JSON.stringify(b.get(id)) === JSON.stringify(tag));

/** Scroll by as much as an element has moved from where its top was. */
function scrollBackTo(element, top) {
  const shift = element.getBoundingClientRect().top - top;
  if (Math.abs(shift) >= 1) window.scrollBy({ top: shift, behavior: 'instant' });
}

const sameMembers = (a, b) => a.size === b.size && [...a].every((member) => b.has(member));

/**
 * Handler for the home feed page with toolbar, filtering, sorting, and search.
 */
export class FeedItemHandler extends ItemHandler {
  INDICATOR_IMAGES = {
    loadTop: [icons.circleUp],
    loadBottom: [icons.circleDown],
    loadTime: [icons.timeHistory],
    filter: [icons.mail, icons.mailUnread],
    sort: [icons.sortNumericDown, icons.sortNumericUp],
    preferences: [icons.preferencesOutline, icons.preferencesFilled],
    // Feed map content type icons
    contentVideo: icons.cameraMovie,
    contentImage: icons.imageAlt,
    contentEmbed: icons.linkExternal,
    contentText: icons.detail,
    contentRepost: icons.repost,
    contentReply: icons.reply,
    contentPost: icons.comment,
    contentThread: icons.spoolOfThread,
    contentLike: icons.heart,
  };

  constructor(name, config, state, api, selector) {
    super(name, config, state, api, selector);
    this.toggleSortOrder = this.toggleSortOrder.bind(this);
    this.onSearchAutocomplete = this.onSearchAutocomplete.bind(this);
    // Cache for media detection (postId -> {hasImage, hasVideo}) to avoid flaky detection
    this.mediaCache = {};
    // Cache for repost timestamps (postUri -> Date) from AT Protocol API
    this.repostTimestampCache = {};
    // Cache for reposter profiles (postId -> { handle, displayName, avatar })
    this.reposterProfileCache = {};
    this.repostTimestampsFetched = false;
    // Self-replies hidden up front (selfReplyPrehide.js): what the API said about the posts
    // of feed items and of the threads between them (uri -> {authorDid, replyParentUri}),
    // and the posts an unroll left out (never hidden again)
    this._selfReplyPosts = new Map();
    this._selfReplyExcluded = new Set();
    this._selfReplyFetch = null;
    this._selfReplyFetchAgain = false;
    // Posts in muted topics: until the reader's first input, any match may be hidden at once
    this._isFreshFeed = true;
    this._settleNextLoad = false;
    this._mutedCount = 0;
    this._awaitedLogin = false;
    this._ownLinkObserver = null;
    this.endFreshFeed = this.endFreshFeed.bind(this);
    this.toggleMutedPosts = this.toggleMutedPosts.bind(this);
    if (name === 'feed') {
      // Also while another page shows: Home follows once it is back
      document.addEventListener(READER_MUTES_EVENT, (e) => this.onReaderMutes(e.detail));
    }
    /** PostFacts, set by main.js. */
    this.postFacts = null;
    /** A setting as stored now, maybe by another tab; set by main.js. */
    this.storedSetting = (key) => this.config.get(key);
    // Track toolbar observer to prevent duplicates
    this._toolbarObserver = null;
    this.feedTabObserver = waitForElement(constants.FEED_TAB_SELECTOR, (tab) => {
      utils.observeChanges(
        tab,
        (attributeName, _oldValue, newValue, _target) => {
          if (attributeName == 'class' && newValue.includes('r-13awgt0')) {
            this.onFeedChange();
          }
        },
        false
      );
    });

    // Also watch for clicks on feed tab buttons as a backup
    waitForElement('div[data-testid="homeScreenFeedTabs"]', (feedTabs) => {
      $(feedTabs).on('click', 'div[role="tab"]', () => {
        // Delay to let Bluesky load new feed content
        setTimeout(() => this.onFeedChange(), 300);
      });
    });

    // Listen for dynamic feed map setting changes
    document.addEventListener('feedMapSettingChanged', (e) => {
      this.handleFeedMapSettingChange(e.detail);
    });
  }

  /**
   * Called when feed tab changes (e.g., Following -> Discover).
   * Resets the feed map and reloads items from DOM.
   */
  onFeedChange() {
    // Profile/Saved inherit the feed-tab observers; only the current handler reloads
    if (!this.isCurrentHandler()) {
      return;
    }
    this.perfLog('onFeedChange');
    if (this.name === 'feed') {
      homeMutes.revealed = false;
      this._isFreshFeed = true;
      this.watchFirstInput();
    }
    // Show loading indicator (CSS class hides items)
    this.showFeedLoading();

    // Clear the feed map segments to force rebuild
    if (this.feedMap && this.feedMap.length) {
      this.feedMap.find('.feed-map-segment').remove();
      this.feedMap.find('.feed-map-viewport-indicator').remove();
      this.feedMap.find('.feed-map-empty').remove();
    }

    // Clear feed map zoom if present
    if (this.feedMapZoom) {
      this.feedMapZoom.find('.feed-map-segment-zoom').remove();
    }

    // Until the new tab's posts are loaded, the old tab's posts would be read
    // as the new tab's newest post; hold the new-posts divider until then
    this._newPostsPaused = true;

    // Delay to let Bluesky update the DOM with new feed items
    setTimeout(() => {
      this._newPostsPaused = false;
      this.loadItems();
      this.updateScrollPosition(true);
    }, 200);
  }

  /**
   * Fetch repost timestamps from AT Protocol API and cache them.
   * Only fetches once per session unless forced.
   */
  async fetchRepostTimestamps(force = false) {
    if (!this.api || (this.repostTimestampsFetched && !force)) {
      return;
    }

    try {
      // Ensure we're logged in before fetching
      if (!this.api.agent.session) {
        await this.api.login();
      }

      const result = await this.api.getRepostTimestamps();
      Object.assign(this.repostTimestampCache, result.timestamps);
      Object.assign(this.reposterProfileCache, result.reposterProfiles || {});
      this.repostTimestampsFetched = true;

      // Re-apply timestamp formatting now that we have repost timestamps
      if (Object.keys(result.timestamps).length > 0) {
        this.refreshItems();
      }
    } catch (e) {
      // API not available or not logged in - silently fail
    }
  }

  /**
   * Override getTimestampForItem to use cached repost timestamps.
   * For reposts, returns the repost time instead of the original post time.
   * Falls back to estimated time based on adjacent posts if API hasn't fetched yet.
   */
  getTimestampForItem(item) {
    const $item = $(item);

    // Check if this is a repost
    const isRepost = $item.closest('.thread').find('svg[aria-label*="Reposted"]').length > 0 ||
                     $item.closest('.thread').find('a[aria-label*="Reposted by"]').length > 0;

    if (isRepost) {
      const repostTime = this.getRepostTime(item);
      if (repostTime) return repostTime.time;
    }

    // Fall back to original post timestamp from DOM
    return super.getTimestampForItem(item);
  }

  /**
   * Get repost time for an item - from cache or estimated from adjacent posts.
   * Returns { time: Date, isEstimated: boolean } or null if unavailable.
   * Uses parent's getTimestampForItem for adjacent posts to avoid recursion.
   */
  getRepostTime(item) {
    const $item = $(item);
    const postId = this.postIdForItem($item);

    // Check cache first
    if (postId && this.repostTimestampCache[postId]) {
      return { time: this.repostTimestampCache[postId], isEstimated: false };
    }

    // Estimate from adjacent posts
    // this.items may be an array (during init) or jQuery object (after loadItems).
    // During a feed map pass, use its element -> index map instead of an O(n) lookup.
    let itemIndex;
    if (this._itemIndexMap) {
      itemIndex = this._itemIndexMap.has($item[0]) ? this._itemIndexMap.get($item[0]) : -1;
    } else {
      itemIndex = typeof this.items.index === 'function'
        ? this.items.index($item[0])
        : Array.prototype.indexOf.call(this.items, $item[0]);
    }
    if (itemIndex < 0) return null;

    const prevItem = itemIndex > 0 ? this.items[itemIndex - 1] : null;
    const nextItem = itemIndex < this.items.length - 1 ? this.items[itemIndex + 1] : null;

    // Use parent's method to get DOM timestamps (avoids recursion)
    const prevTime = prevItem ? super.getTimestampForItem(prevItem) : null;
    const nextTime = nextItem ? super.getTimestampForItem(nextItem) : null;

    if (prevTime && nextTime) {
      return { time: new Date((prevTime.getTime() + nextTime.getTime()) / 2), isEstimated: true };
    } else if (prevTime) {
      return { time: prevTime, isEstimated: true };
    } else if (nextTime) {
      return { time: nextTime, isEstimated: true };
    }

    return null;
  }

  /**
   * Override applyTimestampFormat to add repost timestamp after "Reposted by".
   * Original post timestamp stays in the post; repost time is shown in parentheses.
   */
  applyTimestampFormat(element) {
    // Call parent to handle the original post timestamp
    super.applyTimestampFormat(element);

    // Add repost timestamp after "Reposted by" text
    const $element = $(element);
    const $thread = $element.closest('.thread');
    const repostLink = $thread.find('a[aria-label*="Reposted by"]').first();

    if (!repostLink.length) return;

    // Check if we already added the repost timestamp
    if ($thread.find('.repost-timestamp').length) return;

    const repostTimeResult = this.getRepostTime($element);
    if (!repostTimeResult) return;

    const { time: repostTime, isEstimated } = repostTimeResult;

    const userFormat = this.config.get(
      this.state.mobileView ? 'postTimestampFormatMobile' : 'postTimestampFormat'
    ) || 'h:mmaaa';

    // Calculate relative age for $age token
    const repostAge = this.formatRelativeTime(repostTime);
    const formattedRepostTime = format(repostTime, userFormat)
      .replace('$age', repostAge);

    // Add ~ prefix for estimated timestamps
    const displayTime = isEstimated ? `~${formattedRepostTime}` : formattedRepostTime;

    // Find the div containing "Reposted by" text and append after the username
    // Structure: <a><svg/><div>Reposted by <div><div><a>Name</a></div></div></div></a>
    const repostTextDiv = repostLink.children('div').first();
    if (repostTextDiv.length) {
      const $span = $(
        `<span class="repost-timestamp" style="margin-left: 4px; opacity: 0.8;">${displayTime}</span>`
      );
      // Tagged once here; the minute refresh in main.js keeps the level current
      tagTimestampAgeAt(
        $span[0],
        repostTime.getTime(),
        Date.now(),
        periodToMs(this.config.get('timestampAgePeriod'))
      );
      repostTextDiv.append($span);
    }
  }

  /**
   * Handle dynamic feed map setting changes from config modal
   */
  handleFeedMapSettingChange(detail) {
    const { setting, value } = detail;

    // Update the pending config value immediately for preview
    this.config.set(setting, value);

    // Handle position changes by moving the indicator
    if (setting === 'feedMapPosition') {
      this.moveScrollIndicator(value);
      return;
    }

    // Refresh the feed map display
    this.updateScrollPosition();
  }

  /**
   * Move the feed map to a new position dynamically
   */
  moveScrollIndicator(newPosition) {
    // Get the indicator element (wrapper if exists, otherwise container)
    const indicator = this.feedMapWrapper || this.feedMapContainer;
    if (!indicator) return;

    // Detach from current location
    indicator.detach();

    if (newPosition === 'Hidden') {
      // Just leave it detached
      return;
    }

    // Update classes for the new position
    if (this.feedMapContainer) {
      this.feedMapContainer.removeClass('feed-map-container-toolbar feed-map-container-statusbar');
      if (newPosition === 'Top toolbar') {
        this.feedMapContainer.addClass('feed-map-container-toolbar');
      } else if (newPosition === 'Bottom status bar') {
        this.feedMapContainer.addClass('feed-map-container-statusbar');
      }
    }

    // Update wrapper class for status bar positioning
    if (this.feedMapWrapper) {
      this.feedMapWrapper.removeClass('feed-map-wrapper-statusbar');
      if (newPosition === 'Bottom status bar') {
        this.feedMapWrapper.addClass('feed-map-wrapper-statusbar');
      }
    }

    // Append to new location
    if (newPosition === 'Top toolbar' && this.toolbarDiv) {
      $(this.toolbarDiv).append(indicator);
      $(this.statusBar).removeClass('has-feed-map');
    } else if (newPosition === 'Bottom status bar' && this.statusBar) {
      // Prepend to status bar so indicator is first in DOM order
      $(this.statusBar).prepend(indicator);
      $(this.statusBar).addClass('has-feed-map');
    }

    // Refresh display
    this.updateScrollPosition();
  }

  isHomeFeedItem(el) {
    return this.isActive() && Boolean(el.closest(constants.HOME_SCREEN_SELECTOR));
  }

  applyItemStyle(element, selected) {
    super.applyItemStyle(element, selected);
    const avatarDiv = $(element).find('div[data-testid="userAvatarImage"]');
    if (this.config.get('postActionButtonPosition') == 'Left') {
      const buttonsDiv = $(element)
        .find('button[data-testid="postDropdownBtn"]')
        .parent()
        .parent()
        .parent();

      $(buttonsDiv).parent().css({
        'min-height': '160px',
        'min-width': '80px',
      });
      $(buttonsDiv).parent().children().first().css('flex', '');
      buttonsDiv.css({
        display: 'flex',
        'flex-direction': 'column',
        'align-items': 'flex-start',
        position: 'absolute',
        bottom: '0px',
        'z-index': '10',
      });
      $(buttonsDiv).find('> div').css({
        'margin-left': '0px',
        width: '100%',
      });
      $(buttonsDiv).find('> div > div').css({
        width: '100%',
      });
      const buttons = $(buttonsDiv).find('button[data-testid!="postDropdownBtn"]');
      buttons.each((i, button) => {
        $(button).css({
          display: 'flex',
          'align-items': 'center',
          'justify-content': 'space-between',
          gap: '12px',
          width: '100%',
          padding: '5px 2px',
        });
        const div = $(button).find('> div').first();
        if (div.length) {
          $(div).css({
            display: 'flex',
            'align-items': 'center',
            'justify-content': 'space-between',
            gap: '12px',
            padding: '0px',
          });
        }
        if ($(button).attr('aria-label').startsWith('Repost')) {
          $(div).css('width', '100%');
        }

        const svg = $(button).find('svg').first();
        $(svg).css({
          'flex-shrink': '0',
          display: 'block',
        });
      });

      avatarDiv.closest('div.r-c97pre').children().eq(0).after(buttonsDiv);
    }
  }

  addToolbar(beforeDiv) {
    // Disconnect any previous removal observer to prevent cascading duplicates
    if (this._toolbarRemovalObserver) {
      this._toolbarRemovalObserver.disconnect();
      this._toolbarRemovalObserver = null;
    }

    this.toolbarDiv = $(`<div id="bsky-navigator-toolbar"/>`);
    $(beforeDiv).before(this.toolbarDiv);

    // Add scroll position indicator at top of toolbar if configured
    const feedMapConfig = getFeedMapConfig(this.config);
    const indicatorPosition = feedMapConfig.position;
    // Prepare feed map elements (will be appended after toolbar rows)
    if (indicatorPosition === 'Top toolbar') {
      // Always use wrapper with zoom elements for dynamic style switching (CSS controls
      // visibility; styleClass + themeClass go on the wrapper so CSS can target children)
      attachFeedMapToHandler(this, createFeedMapElements(feedMapConfig, { isToolbar: true }));
    }

    // Single toolbar row: [load] [sort] [show all/new] [width] [filters]
    this.toolbarRow = $(`<div class="toolbar-row"/>`);
    $(this.toolbarDiv).append(this.toolbarRow);

    // Load older/newer indicator
    this.topLoadIndicator = $(`
<div id="topLoadIndicator" class="toolbar-icon">
</div>`);
    $(this.toolbarRow).append(this.topLoadIndicator);

    // Sort indicator
    this.sortIndicator = $(
      `<div id="sortIndicator" title="change sort order" class="toolbar-icon"><img id="sortIndicatorImage" class="indicator-image" src="${this.INDICATOR_IMAGES.sort[+this.state.feedSortReverse]}"/></div>`
    );
    $(this.toolbarRow).append(this.sortIndicator);
    $('.indicator-image path').attr('fill', 'currentColor');
    $('#sortIndicator').on('click', (event) => {
      event.preventDefault();
      this.toggleSortOrder();
    });

    // Show all/unread filter indicator
    this.filterIndicator = $(
      `<div id="filterIndicator" title="show all or unread" class="toolbar-icon"><img id="filterIndicatorImage" class="indicator-image" src="${this.INDICATOR_IMAGES.filter[+this.state.feedHideRead]}"/></div>`
    );
    $(this.toolbarRow).append(this.filterIndicator);
    $('#filterIndicator').on('click', (event) => {
      event.preventDefault();
      this.toggleHideRead();
    });

    // Width controls
    this.widthControls = $(`
      <div id="widthControls" class="width-controls">
        <button id="narrowWidth" title="Narrow content" class="width-btn">−</button>
        <span id="widthDisplay" class="width-display">${this.config.get('postWidthDesktop') || 600}</span>
        <button id="widenWidth" title="Widen content" class="width-btn">+</button>
      </div>
    `);
    $(this.toolbarRow).append(this.widthControls);

    $('#narrowWidth').on('click', (event) => {
      event.preventDefault();
      this.adjustContentWidth(-50);
    });

    $('#widenWidth').on('click', (event) => {
      event.preventDefault();
      this.adjustContentWidth(50);
    });

    // Search wrapper with saved searches (filters)
    this.searchWrapper = $(`<div class="search-wrapper"></div>`);
    $(this.toolbarRow).append(this.searchWrapper);

    // Saved searches dropdown
    this.savedSearchesBtn = $(`
      <button id="saved-searches-btn" class="saved-searches-btn" title="Saved searches" aria-label="Saved searches" aria-haspopup="listbox">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
        </svg>
      </button>
    `);
    $(this.searchWrapper).append(this.savedSearchesBtn);

    this.searchField = $(`<input id="bsky-navigator-search" type="text" placeholder="Filter..."/>`);
    $(this.searchWrapper).append(this.searchField);

    // Save current search button
    this.saveSearchBtn = $(`
      <button id="save-search-btn" class="save-search-btn" title="Save current search" aria-label="Save current search">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <line x1="12" y1="5" x2="12" y2="19"></line>
          <line x1="5" y1="12" x2="19" y2="12"></line>
        </svg>
      </button>
    `);
    $(this.searchWrapper).append(this.saveSearchBtn);

    // Event handlers for saved searches
    this.savedSearchesBtn.on('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      // Focus search input and trigger autocomplete to show saved searches
      const searchInput = $('#bsky-navigator-search');
      searchInput.focus();
      searchInput.autocomplete('search', '');
    });

    this.saveSearchBtn.on('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.saveCurrentSearch();
    });
    const self = this;
    $('#bsky-navigator-search').autocomplete({
      minLength: 0,
      appendTo: this.searchWrapper,
      source: this.onSearchAutocomplete,
      focus: function (event, _ui) {
        event.preventDefault();
      },
      select: function (event, ui) {
        // Don't select if clicking the delete button
        if ($(event.originalEvent?.target).hasClass('autocomplete-delete-btn')) {
          event.preventDefault();
          return false;
        }

        event.preventDefault();

        const input = this;
        // For saved searches, replace the entire input value
        if (ui.item.category === 'saved') {
          input.value = ui.item.value;
        } else {
          const terms = utils.splitTerms(input.value);
          terms.pop();
          terms.push(ui.item.value);
          input.value = terms.join(' ') + ' ';
        }

        $(this).autocomplete('close');
      },
    });

    // Custom rendering for autocomplete items
    const autocompleteInstance = $('#bsky-navigator-search').autocomplete('instance');
    if (autocompleteInstance) {
      autocompleteInstance._renderItem = function (ul, item) {
        const li = $('<li>').addClass('ui-menu-item');

        if (item.category === 'saved') {
          // Saved search with delete button
          const content = $('<div>')
            .addClass('autocomplete-item-content autocomplete-saved-item')
            .append($('<span>').addClass('autocomplete-item-icon').text('★'))
            .append($('<span>').addClass('autocomplete-item-label').text(item.label))
            .append(
              $('<button>')
                .addClass('autocomplete-delete-btn')
                .attr('data-index', item.savedIndex)
                .attr('title', 'Delete saved search')
                .text('×')
            );
          li.append(content).data('ui-autocomplete-item', item);
        } else {
          // Regular item
          const content = $('<div>')
            .addClass('autocomplete-item-content')
            .append($('<span>').addClass('autocomplete-item-label').text(item.label));
          li.append(content).data('ui-autocomplete-item', item);
        }

        return li.appendTo(ul);
      };
    } else {
      console.warn('[bsky-navigator] Autocomplete instance not available');
    }

    // Handle delete button clicks via event delegation
    $(this.searchWrapper).on('click', '.autocomplete-delete-btn', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const index = parseInt($(e.target).data('index'), 10);
      const searches = self.getSavedSearches();
      const removed = searches.splice(index, 1);
      self.saveSavedSearches(searches);
      announceToScreenReader(`Deleted saved search: ${removed[0]}`);
      // Refresh the autocomplete dropdown
      $('#bsky-navigator-search').autocomplete('search', '');
    });

    $('#bsky-navigator-search').on('keydown', function (event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        $(this).autocomplete('close');
        $(this).blur();
      } else if (event.key === 'Tab') {
        const autocompleteMenu = $('.ui-autocomplete:visible');
        const firstItem = autocompleteMenu.children('.ui-menu-item').first();

        if (firstItem.length) {
          const uiItem = firstItem.data('ui-autocomplete-item');
          $(this).autocomplete('close');

          const terms = utils.splitTerms(this.value);
          terms.pop();
          terms.push(uiItem.value);
          this.value = terms.join(' ') + ' ';
          event.preventDefault();
        }
      }
    });

    // Input event: apply filter after delay
    $(this.searchField).on('input', () => {
      const val = $(this.searchField).val();

      // Special case: "/" triggers native search (Explore)
      if (val === '/') {
        $('#bsky-navigator-search').val('');
        $(this.searchField).autocomplete('close');
        $("a[aria-label='Explore']")[0].click();
        return;
      }

      this.applyFilterDelayed();
    });

    // Keydown: Enter commits immediately, Escape clears
    $(this.searchField).on('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        $(this.searchField).autocomplete('close');
        this.applyFilterImmediate();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        $(this.searchField).autocomplete('close');
        this.handleFilterEscape();
      } else if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !this.isPopupVisible &&
        this.handleRuleShortcut(event)
      ) {
        // Alt+digit applies a filter rule, same as from the feed. handleInput() can't be
        // used here (it bails out while the user is typing), and other Alt combos are left
        // alone so they still type characters (e.g. Option+e accents on macOS).
        event.preventDefault();
        event.stopPropagation();
      }
      // Let Cmd+Arrow (line jump) and Option+Arrow (word jump) pass through for text navigation
    });

    $(this.searchField).on('focus', function () {
      $(this).autocomplete('search', '');
    });

    // Autocomplete select: commit the selected value
    $(this.searchField).on('autocompleteselect', (event, ui) => {
      // Let autocomplete update the field first, then commit
      setTimeout(() => {
        this.commitFilter($(this.searchField).val());
      }, 0);
    });

    // Append feed maps after toolbar row (so they appear below)
    if (indicatorPosition === 'Top toolbar' && this.feedMapWrapper) {
      $(this.toolbarDiv).append(this.feedMapWrapper);
      setupFeedMapHandlers(this, this.feedMap, this.feedMapZoom);
    }

    this._toolbarRemovalObserver = waitForElement('#bsky-navigator-toolbar', null, (_div) => {
      this.addToolbar(beforeDiv);
    });
  }

  refreshToolbars() {
    // Disconnect any previous observer
    if (this._toolbarObserver) {
      this._toolbarObserver.disconnect();
      this._toolbarObserver = null;
    }

    // Prevent multiple simultaneous setup attempts
    if (this._settingUpToolbars) {
      return;
    }

    const setupToolbar = () => {
      // If we already have a toolbar reference and it's in the DOM, we're done
      if (this.toolbarDiv && $.contains(document, this.toolbarDiv[0])) {
        return true;
      }

      // Remove any existing toolbar (stale from previous handler)
      $('#bsky-navigator-toolbar').remove();

      const feedTabs = $('div[data-testid="homeScreenFeedTabs"]').first();
      if (feedTabs.length) {
        this._settingUpToolbars = true;
        this.addToolbar(feedTabs);
        this._settingUpToolbars = false;
        return true;
      }
      return false;
    };

    const setupStatusBar = () => {
      // If we already have a status bar reference and it's in the DOM, we're done
      if (this.statusBar && $.contains(document, this.statusBar[0])) {
        return true;
      }

      // Remove any existing status bar (stale from previous handler)
      $('#statusBar').remove();

      const statusBarContainer = $(constants.STATUS_BAR_CONTAINER_SELECTOR).first();
      if (statusBarContainer.length) {
        this.addStatusBar(statusBarContainer.parent().parent().parent().parent().parent());
        return true;
      }
      return false;
    };

    // Try immediately
    const toolbarDone = setupToolbar();
    const statusBarDone = setupStatusBar();

    if (toolbarDone && statusBarDone) {
      this.setSortIcons();
      return;
    }

    // Use MutationObserver to wait for elements to appear
    this._toolbarObserver = new MutationObserver((mutations, obs) => {
      // Skip if already setting up
      if (this._settingUpToolbars) {
        return;
      }

      const toolbar = setupToolbar();
      const statusBar = setupStatusBar();

      if (toolbar && statusBar) {
        obs.disconnect();
        this._toolbarObserver = null;
        this.setSortIcons();
      }
    });

    this._toolbarObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });

    // Timeout fallback - disconnect after 10 seconds
    this._toolbarFallbackTimeout = setTimeout(() => {
      if (this._toolbarObserver) {
        this._toolbarObserver.disconnect();
        this._toolbarObserver = null;
      }
      // Final attempt
      if (setupToolbar() && setupStatusBar()) {
        this.setSortIcons();
      }
    }, 10000);
  }

  onSearchAutocomplete(request, response) {
    const authors = this.getAuthors().sort((a, b) =>
      a.handle.localeCompare(b.handle, undefined, { sensitivity: 'base' })
    );
    const rules = Object.keys(this.state.rules);
    const savedSearches = this.getSavedSearches();

    let term = utils.extractLastTerm(request.term).toLowerCase();
    const isNegation = term.startsWith('!');
    if (isNegation) term = term.substring(1);

    let results = [];

    if (term === '') {
      // Show saved searches first, then rules
      const savedItems = savedSearches.map((search, index) => ({
        label: search,
        value: search,
        category: 'saved',
        savedIndex: index,
      }));
      const ruleItems = rules.map((r) => ({ label: `$${r}`, value: `$${r}`, category: 'rule' }));
      results = [...savedItems, ...ruleItems];
    } else if (term.startsWith('@') || term.startsWith('$')) {
      const type = term.charAt(0);
      const search = term.substring(1).toLowerCase();

      if (type === '@') {
        results = authors
          .filter(
            (a) =>
              a.handle.toLowerCase().includes(search) ||
              a.displayName.toLowerCase().includes(search)
          )
          .map((a) => ({
            label: `${isNegation ? '!' : ''}@${a.handle} (${a.displayName})`,
            value: `${isNegation ? '!' : ''}@${a.handle}`,
            category: 'author',
          }));
      } else if (type === '$') {
        results = rules
          .filter((r) => r.toLowerCase().includes(search))
          .map((r) => ({
            label: `${isNegation ? '!' : ''}$${r}`,
            category: 'rule',
          }));
      }
    } else {
      // For plain text, also search saved searches
      const matchingSaved = savedSearches
        .filter((s) => s.toLowerCase().includes(term))
        .map((search, index) => ({
          label: search,
          value: search,
          category: 'saved',
          savedIndex: savedSearches.indexOf(search),
        }));
      results = matchingSaved;
    }
    response(results);
  }

  addStatusBar(statusBarContainer) {
    this.statusBar = $(`<div id="statusBar"></div>`);
    this.statusBarLeft = $(`<div id="statusBarLeft"></div>`);
    this.statusBarCenter = $(`<div id="statusBarCenter"></div>`);
    this.statusBarRight = $(`<div id="statusBarRight"></div>`);

    // Add scroll position indicator inside status bar if configured
    const feedMapConfig = getFeedMapConfig(this.config);
    if (feedMapConfig.position === 'Bottom status bar') {
      // Always use wrapper with zoom elements for dynamic style switching (CSS controls
      // visibility). For bottom position, order is: zoom (top), connector, main map (bottom)
      const elements = createFeedMapElements(feedMapConfig, { withZoomInner: true, zoomFirst: true });
      attachFeedMapToHandler(this, elements);

      $(this.statusBar).append(this.feedMapWrapper);
      setupFeedMapHandlers(this, this.feedMap, this.feedMapZoom);
      // Add class to status bar for CSS styling
      $(this.statusBar).addClass('has-feed-map');
    }

    $(this.statusBar).append(this.statusBarLeft);
    $(this.statusBar).append(this.statusBarCenter);
    $(this.statusBar).append(this.statusBarRight);
    $(statusBarContainer).append(this.statusBar);

    this.bottomLoadIndicator = $(`
<div id="bottomLoadIndicator" class="toolbar-icon"/>
`);
    $(this.statusBarLeft).append(this.bottomLoadIndicator);

    if (!this.infoIndicator) {
      this.infoIndicator = $(
        `<div id="infoIndicator"><div id="infoIndicatorText"/></div>`
      );
      $(this.statusBarCenter).append(this.infoIndicator);
    }

    if (!this.preferencesIcon) {
      this.preferencesIcon = $(
        `<div id="preferencesIndicator" class="toolbar-icon"><div id="preferencesIcon"><img id="preferencesIconImage" class="indicator-image preferences-icon-overlay" src="${this.INDICATOR_IMAGES.preferences[0]}"/></div></div>`
      );
      $(this.preferencesIcon).on('click', () => {
        $('#preferencesIconImage').attr('src', this.INDICATOR_IMAGES.preferences[1]);
        this.config.open();
      });
      $(this.statusBarRight).append(this.preferencesIcon);
    }
    this.showMutedCount();
  }

  // Mobile jump button provider (see JumpButton)

  jumpLabel = 'Next unread post';
  jumpNoun = 'Post';

  /** The feed posts the jump button moves through, in order: never filtered ones. */
  jumpTargets() {
    return this.jumpTargetIndexes().map((i) => this.items[i]);
  }

  /** Indexes into this.items of the jump targets. */
  jumpTargetIndexes() {
    if (!this.items) return [];
    const indexes = [];
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (item.classList.contains('filtered') || item.closest('.filtered')) continue;
      indexes.push(i);
    }
    return indexes;
  }

  /** Index of the next unread, non-filtered post after the selection, or undefined. */
  nextUnreadJumpIndex() {
    const current = this.index ?? -1;
    return this.jumpTargetIndexes().find(
      (i) => i > current && !this.state.seen[this.postIdForItem(this.items[i])]
    );
  }

  jumpForward() {
    const next = this.nextUnreadJumpIndex();
    if (next === undefined) return false;
    this.setIndex(next, false, true);
    return this.index === next;
  }

  jumpBack() {
    const before = this.index;
    this.jumpToPrev();
    return this.index !== before;
  }

  jumpPosition() {
    const indexes = this.jumpTargetIndexes();
    const current = this.index ?? -1;
    return { index: indexes.filter((i) => i <= current).length, total: indexes.length };
  }

  /** Whether an unread post comes after the selection. */
  canJumpForward() {
    return this.nextUnreadJumpIndex() !== undefined;
  }

  activate() {
    super.activate();
    this.watchFirstInput();
    this.refreshToolbars();
    if (this._searchObserver) this._searchObserver.disconnect();
    this._searchObserver = waitForElement('#bsky-navigator-search', (el) => {
      $(el).val(this.state.filter);
    });

    // Restore filter pill and apply filter if one was saved
    if (this.state.filter) {
      this.updateFilterPill();
      // A persisted filter must never abort activation (listeners/intervals below)
      // loadItems({ postId, index }) below picks the selection; don't let this rebuild
      // re-resolve a stale pre-deactivation selection first
      this._suspendSelectionTracking = true;
      try {
        this.filterItems();
      } catch (e) {
        console.error('[BskyNav] Failed to apply saved filter:', e);
      } finally {
        this._suspendSelectionTracking = false;
      }
    }

    // Fetch repost timestamps from AT Protocol API (if available)
    this.fetchRepostTimestamps();

    // Add scroll listener for viewport indicator updates
    this._scrollHandler = this._throttledScrollUpdate.bind(this);
    window.addEventListener('scroll', this._scrollHandler, { passive: true });

    // Start filter enforcement if a filter is active
    this.updateFilterEnforcement();

    // Start timeout cleanup interval (every minute)
    this._timeoutCleanupInterval = setInterval(() => {
      const removed = this.cleanupExpiredTimeouts();
      if (removed > 0) {
        this.filterItems();
      }
      this.followMuteSetting();
    }, 60 * 1000);

    // Listen for timeout cleared events from config modal
    this._timeoutClearedHandler = () => this.filterItems();
    window.addEventListener('bsky-nav-timeout-cleared', this._timeoutClearedHandler);

    // With hide-read on, bring back (debounced) a hidden post when it gets unseen replies
    this._watchChangedFilterHandler = () => {
      // Watched posts and threads are never muted. Once the current code is done: reading a post
      // sends this event in the middle of moving off it, when the list must not change.
      window.queueMicrotask(() => {
        if (this._watchChangedFilterHandler) this.refreshMutes();
      });
      if (!this.state.feedHideRead || !this.watchChangeRevealsPosts()) return;
      clearTimeout(this._watchRefilterTimeout);
      this._watchRefilterTimeout = setTimeout(() => {
        this._watchRefilterTimeout = null;
        this.revealWatchedPosts();
      }, 200);
    };
    document.addEventListener(WATCH_CHANGED_EVENT, this._watchChangedFilterHandler);

    // Re-scan DOM for items when reactivating (e.g., after navigating back from post detail)
    // This ensures this.items array is fresh and not holding stale DOM references
    // Priority: in-memory saved values (from deactivate) > persisted state (from page reload)
    const postId = this._savedPostId ?? this.state.focusedPostId;
    const index = this._savedIndex ?? this.state.focusedIndex;
    this.loadItems({ postId, index });
  }

  deactivate() {
    super.deactivate();

    if (this._searchObserver) {
      this._searchObserver.disconnect();
      this._searchObserver = null;
    }

    // Save current post ID and index so we can restore selection when reactivating
    // Post ID is preferred; index is fallback if post is no longer in feed
    this._savedPostId = this.postId;
    this._savedIndex = this.index;

    // Remove scroll listener
    if (this._scrollHandler) {
      window.removeEventListener('scroll', this._scrollHandler);
      this._scrollHandler = null;
    }

    clearTimeout(this._listRefilterTimeout);
    this._listRefilterTimeout = null;

    // Stop filter enforcement
    if (this._filterEnforcementInterval) {
      clearInterval(this._filterEnforcementInterval);
      this._filterEnforcementInterval = null;
    }

    // Stop timeout cleanup interval
    if (this._timeoutCleanupInterval) {
      clearInterval(this._timeoutCleanupInterval);
      this._timeoutCleanupInterval = null;
    }

    // Remove timeout cleared event listener
    if (this._timeoutClearedHandler) {
      window.removeEventListener('bsky-nav-timeout-cleared', this._timeoutClearedHandler);
      this._timeoutClearedHandler = null;
    }

    // Remove watch-changed re-filter listener and pending timer
    if (this._watchChangedFilterHandler) {
      document.removeEventListener(WATCH_CHANGED_EVENT, this._watchChangedFilterHandler);
      this._watchChangedFilterHandler = null;
    }
    clearTimeout(this._watchRefilterTimeout);
    this._watchRefilterTimeout = null;
    this.stopWatchingInput();
    this._ownLinkObserver?.disconnect();
    this._ownLinkObserver = null;
    this._settleNextLoad = false;

    // Disconnect any pending toolbar observer
    if (this._toolbarObserver) {
      this._toolbarObserver.disconnect();
      this._toolbarObserver = null;
    }

    // Its last attempt would put this page's bars back once another handler is active
    clearTimeout(this._toolbarFallbackTimeout);

    // Disconnect toolbar removal observer to prevent re-creation after deactivate
    if (this._toolbarRemovalObserver) {
      this._toolbarRemovalObserver.disconnect();
      this._toolbarRemovalObserver = null;
    }

    // Clean up toolbar and status bar (including feed map) to avoid conflicts with other handlers
    if (this.toolbarDiv) {
      this.toolbarDiv.remove();
      this.toolbarDiv = null;
    }
    if (this.statusBar) {
      if (this.uiManagerStatusBar && this.statusBar[0] === this.uiManagerStatusBar[0]) {
        // Profile/Saved borrow UIManager's global status bar - don't remove it (that
        // strips its jQuery handlers); only remove the feed map they added to it
        this.statusBar.find('.feed-map-wrapper').remove();
        this.statusBar.removeClass('has-feed-map');
      } else {
        this.statusBar.remove();
      }
      this.statusBar = null;
    }
    // Clear status bar section references so they get re-created on activate
    this.statusBarLeft = null;
    this.statusBarCenter = null;
    this.statusBarRight = null;
    this.infoIndicator = null;
    this.preferencesIcon = null;
    this.bottomLoadIndicator = null;
    // Clear feed map references
    this.feedMap = null;
    this.feedMapWrapper = null;
    this.feedMapZoom = null;
    this.feedMapContainer = null;

    // Hide and clean up feed map tooltip
    this.hideFeedMapTooltip();
    this.feedMapConnector = null;
    this.feedMapZoomContainer = null;
    this.feedMapZoomHighlight = null;
    this.feedMapLabelStart = null;
    this.feedMapLabelEnd = null;
    this.feedMapZoomLabelStart = null;
    this.feedMapZoomLabelEnd = null;
  }

  _throttledScrollUpdate() {
    if (this._scrollUpdatePending) return;
    this._scrollUpdatePending = true;

    requestAnimationFrame(() => {
      const indicator = this.feedMap;
      if (indicator && indicator.length && this.items.length) {
        // Main-map segments were built from _displayItems in updateScrollPosition()
        this.updateViewportIndicator(indicator, this._displayItems);

        // Also update feed map zoom if present (Advanced mode only)
        if (this.feedMapZoom) {
          const indicatorStyle = this.config.get('feedMapStyle') || 'Advanced';
          const isAdvancedStyle = indicatorStyle === 'Advanced';
          const heatmapMode = isAdvancedStyle ? (this.config.get('feedMapHeatmap') || 'None') : 'None';
          const showIcons = isAdvancedStyle ? (this.config.get('feedMapIcons') !== false) : false;
          const showAvatars = isAdvancedStyle ? (this.config.get('feedMapAvatars') !== false) : false;
          const avatarScale = this.config.get('feedMapAvatarScale') ?? 100;
          const showTimestamps = isAdvancedStyle ? (this.config.get('feedMapTimestamps') !== false) : false;
          const showHandles = isAdvancedStyle ? (this.config.get('feedMapHandles') !== false) : false;
          const showRuleColors = isAdvancedStyle && this.config.get('ruleColorCoding');

          // Get all items excluding filtered ones, non-post placeholders, and stale React elements
          const allItems = $(this.selector).filter((i, item) => {
            // Exclude stale React elements - check both isConnected and offsetParent
            if (!item.isConnected || item.offsetParent === null) return false;
            const $item = $(item);
            // Exclude nested items
            if ($item.parents(this.selector).length > 0) return false;
            // Exclude "View full thread" and other non-post elements
            // Accept items with data-testid, aria-label="Post by ...", or post UI elements
            const testId = $item.attr('data-testid') || '';
            const ariaLabel = $item.attr('aria-label') || '';
            const hasPostUI = $item.find('[data-testid="postText"], [data-testid="likeBtn"]').length > 0;
            if (!testId.startsWith('feedItem-by-') &&
                !testId.startsWith('postThreadItem-by-') &&
                !ariaLabel.startsWith('Post by ') &&
                !hasPostUI) return false;
            return true;
          }).toArray();

          // Build display items (only non-filtered items)
          let displayItems = [];
          let displayIndices = [];
          allItems.forEach((item, i) => {
            if (!$(item).hasClass('filtered')) {
              displayItems.push(item);
              displayIndices.push(i);
            }
          });

          // Recalculate engagement data for ALL items
          let engagementData = [];
          if (isAdvancedStyle && (heatmapMode !== 'None' || showIcons || showAvatars || showHandles)) {
            engagementData = this.getPostEngagementBatch(allItems).map((engagement) => {
              const score = heatmapMode !== 'None' ? this.calculateEngagementScore(engagement, heatmapMode) : 0;
              return { engagement, score };
            });
          }
          // Rank heat only among displayed items (excludes unrolled thread duplicates)
          const heatLevelOf = this.buildFeedMapHeatLevels(heatmapMode, engagementData, displayIndices);

          // Find current item's position in displayItems by element comparison
          const selectedElement = this.items[this.index];
          const currentDisplayIndex = displayItems.indexOf(selectedElement);

          // Only show feed map zoom in Advanced mode
          if (isAdvancedStyle) {
            this.updateFeedMapZoom(currentDisplayIndex, engagementData, heatmapMode, showIcons, showAvatars, avatarScale, showTimestamps, showHandles, showRuleColors, heatLevelOf, displayItems.length, displayItems, displayIndices);
          } else {
            // Hide zoom elements in Basic mode
            if (this.feedMapZoomContainer) this.feedMapZoomContainer.hide();
            if (this.feedMapConnector) this.feedMapConnector.hide();
            if (this.feedMapZoomHighlight) this.feedMapZoomHighlight.hide();
          }
        }
      }
      this._scrollUpdatePending = false;
    });
  }

  isActive() {
    return window.location.pathname == '/';
  }

  toggleSortOrder() {
    this.state.stateManager.updateState({ feedSortReverse: !this.state.feedSortReverse });
    this.setSortIcons();
    $(this.selector).closest('div.thread').removeClass('bsky-navigator-seen');
    this.settleMutesOnLoad();
    this.loadItems();
  }

  setSortIcons() {
    ['top', 'bottom'].forEach((bar) => {
      const which =
        (!this.state.feedSortReverse && bar == 'bottom') ||
        (this.state.feedSortReverse && bar == 'top')
          ? 'Older'
          : 'Newer';
      const img =
        this.INDICATOR_IMAGES[
          `load${bar.toLowerCase().replace(/\b\w/g, (char) => char.toUpperCase())}`
        ][0];
      $(`#${bar}LoadIndicator`).empty();
      $(`#${bar}LoadIndicator`).append(`
<div id="load${which}Indicator" title="Load ${which.toLowerCase()} items" class="toolbar-icon">
      <a id="load${which}IndicatorLink">
<img id="load${which}IndicatorImage" class="indicator-image" src="${img}"/>
<img id="loadTime${which}IndicatorImage" class="indicator-image load-time-icon ${which == 'Newer' ? 'image-flip-x' : ''}" src="${this.INDICATOR_IMAGES.loadTime[0]}"/>
</a>
</div>
`);
    });
    $('img#loadOlderIndicatorImage').addClass('image-highlight');
    $('a#loadOlderIndicatorLink').on('click', () => this.loadOlderItems());
    $('a#loadNewerIndicatorLink').on('click', () => this.loadNewerItems());

    // If loadNewerButton exists (Bluesky's native button was detected), highlight our indicator
    if (this.loadNewerButton) {
      $('img#loadNewerIndicatorImage').addClass('image-highlight');
    }
  }

  toggleHideRead() {
    this.state.stateManager.updateState({ feedHideRead: !this.state.feedHideRead });
    $(this.selector).closest('div.thread').removeClass('bsky-navigator-seen');
    this.settleMutesOnLoad();
    this.loadItems();
  }

  adjustContentWidth(delta) {
    const currentWidth = this.config.get('postWidthDesktop') || 600;
    const newWidth = Math.max(400, Math.min(1200, currentWidth + delta));

    // Update config
    this.config.set('postWidthDesktop', newWidth);
    this.config.save();

    // Update display
    $('#widthDisplay').text(newWidth);

    // Update CSS
    this.updateContentWidthCSS(newWidth);
    // Let the left sidebar layout re-measure the new column width
    document.dispatchEvent(new window.CustomEvent(LAYOUT_CHANGED_EVENT));
  }

  updateContentWidthCSS(contentWidth) {
    const styleId = 'bsky-nav-width-style';
    let styleEl = document.getElementById(styleId);

    if (contentWidth !== 600) {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = styleId;
        document.head.appendChild(styleEl);
      }
      const compactLayout = this.config.get('compactLayout');

      if (compactLayout) {
        // Nav is 240px wide on desktop, ~80px when collapsed (<=1300px width)
        const navWidthFull = 240;
        const navWidthCollapsed = 80;
        const gap = 20;
        styleEl.textContent = `
          /* Desktop: full nav width */
          @media (min-width: 1301px) {
            main[role="main"] [style*="max-width: 600px"],
            main[role="main"] [style*="max-width:600px"] {
              max-width: ${contentWidth}px !important;
              margin-left: ${navWidthFull + gap}px !important;
              margin-right: auto !important;
              transform: none !important;
            }
            #statusBar,
            #bsky-navigator-global-statusbar {
              max-width: ${contentWidth}px !important;
              margin-left: ${navWidthFull + gap}px !important;
              margin-right: auto !important;
              transform: none !important;
            }
          }
          /* Narrow: collapsed nav width */
          @media (max-width: 1300px) {
            main[role="main"] [style*="max-width: 600px"],
            main[role="main"] [style*="max-width:600px"] {
              max-width: ${contentWidth}px !important;
              margin-left: ${navWidthCollapsed + gap}px !important;
              margin-right: auto !important;
              transform: none !important;
            }
            #statusBar,
            #bsky-navigator-global-statusbar {
              max-width: ${contentWidth}px !important;
              margin-left: ${navWidthCollapsed + gap}px !important;
              margin-right: auto !important;
              transform: none !important;
            }
          }
          div[data-testid="homeScreenFeedTabs"],
          div[data-testid="profilePager"] {
            width: 100% !important;
            max-width: none !important;
          }
          /* Profile page: widen the profile content container */
          main[role="main"] div[data-testid="profilePager"] {
            width: ${contentWidth}px !important;
          }
          /* Also target the profile header/content wrapper */
          main[role="main"] [data-testid^="profile"] {
            max-width: ${contentWidth}px !important;
          }
          /* Position nav from left edge instead of center-relative */
          nav[role="navigation"] {
            left: 0 !important;
            transform: none !important;
            padding-left: 20px !important;
          }
        `;
      } else {
        // Original centered layout with shift
        const extraWidth = contentWidth - 600;
        const shiftRight = Math.floor(extraWidth / 2);
        styleEl.textContent = `
          main[role="main"] [style*="max-width: 600px"],
          main[role="main"] [style*="max-width:600px"] {
            max-width: ${contentWidth}px !important;
            transform: translateX(${shiftRight}px) !important;
          }
          div[data-testid="homeScreenFeedTabs"],
          div[data-testid="profilePager"] {
            width: 100% !important;
            max-width: none !important;
          }
          /* Profile page: widen the profile content container */
          main[role="main"] div[data-testid="profilePager"] {
            width: ${contentWidth}px !important;
            transform: translateX(${shiftRight}px) !important;
          }
          /* Also target the profile header/content wrapper */
          main[role="main"] [data-testid^="profile"] {
            max-width: ${contentWidth}px !important;
          }
          #statusBar,
          #bsky-navigator-global-statusbar {
            max-width: ${contentWidth}px !important;
            transform: translateX(${shiftRight}px) !important;
          }
        `;
      }
    } else if (styleEl) {
      styleEl.textContent = '';
    }
  }

  /**
   * Commits a filter - updates state, hides non-matching items, shows pill.
   * Only called on explicit user action (Enter, autocomplete select, saved search).
   */
  commitFilter(text) {
    const filterText = (text || '').trim();
    this.state.filter = filterText;
    this.state.stateManager.updateState({ filter: filterText });
    this.updateMutes({ settle: true });
    this.filterItems();
    this.updateFilterPill();

    // Start or stop the filter enforcement interval
    this.updateFilterEnforcement();

    if (filterText) {
      announceToScreenReader(`Filter applied: ${filterText}`);
    }
  }

  /**
   * Starts or stops periodic filter enforcement.
   * React can replace DOM elements, losing our .filtered class.
   * This ensures TEXT-BASED filters stay applied.
   * Note: Read status and timeout filtering only happen on loadItems/refresh,
   * not continuously via this enforcement interval.
   */
  updateFilterEnforcement() {
    // Clear any existing interval
    if (this._filterEnforcementInterval) {
      clearInterval(this._filterEnforcementInterval);
      this._filterEnforcementInterval = null;
    }

    // Only enforce text-based filters (not read status or timeouts - those apply on refresh)
    if (this.state.filter) {
      this._filterEnforcementInterval = setInterval(() => {
        // Skip enforcement during navigation/scrolling to avoid interference
        if (this.ignoreMouseMovement) return;

        // Find top-level items without .filtered class that should be filtered
        // Skip embedded/quoted posts (nested inside another .item)
        const unfiltered = $('.item').not('.filtered').filter((i, item) => {
          return $(item).parents('.item').length === 0;
        });
        let itemsFiltered = false;
        if (unfiltered.length > 0) {
          unfiltered.each((i, item) => {
            const thread = $(item).closest('.thread');
            // Only check text-based filter rules and muted topics, not read status or timeouts
            if (!this.filterItemTextOnly(item) || this.isMutedNow(item)) {
              $(item).addClass('filtered');
              itemsFiltered = true;
              if (thread.length && !this.filterThread(thread[0])) {
                $(thread).addClass('filtered');
              }
            }
          });
        }
        // Update feed map if any items were filtered (skip during navigation)
        if (itemsFiltered && !this.ignoreMouseMovement) {
          this.updateScrollPosition(true);
        }
      }, 200); // Check every 200ms
    }
  }

  /**
   * Filters an item based on text-based filter rules only.
   * Does NOT check read status or timeout status.
   * Used by filter enforcement interval to avoid hiding items automatically.
   * @param {Element} item - The feed item element
   * @returns {boolean} True if item passes text filter, false if filtered out
   */
  filterItemTextOnly(item) {
    if (!this.state.filter) {
      return true;
    }

    const activeRules = this.parseFilterRules(this.state.filter);
    const results = activeRules.map((rule) => this.evaluateFilterRule(item, rule));
    return results.every((result) => result === true);
  }

  /**
   * Applies filter after a short delay (debounced).
   * Called on input events while typing.
   */
  applyFilterDelayed() {
    // Clear any pending timeout
    if (this._filterTimeout) {
      clearTimeout(this._filterTimeout);
    }

    // Debounce: wait 500ms before committing filter
    this._filterTimeout = setTimeout(() => {
      this.applyFilterImmediate();
    }, 500);
  }

  /**
   * Applies filter immediately (no delay).
   * Called on Enter key or after delay expires.
   */
  applyFilterImmediate() {
    // Clear any pending timeout
    if (this._filterTimeout) {
      clearTimeout(this._filterTimeout);
      this._filterTimeout = null;
    }

    const filterText = $(this.searchField).val().trim();
    this.commitFilter(filterText);
  }

  /**
   * Override onItemAdded to apply filter to newly added items.
   */
  onItemAdded(element) {
    // Call parent implementation first
    super.onItemAdded(element);

    // Check if item should be filtered (timeout, text filter, etc.)
    // This runs before the debounced loadItems() to immediately hide items
    // from timed-out authors as they're added
    const hasActiveTimeouts = this.state.timeouts && Object.keys(this.state.timeouts).length > 0;
    if (this.state.filter || hasActiveTimeouts || homeMutes.tags.size > 0) {
      const thread = $(element).closest('.thread');
      const passes = this.filterItem(element, thread);
      if (!passes) {
        $(element).addClass('filtered');
        // Also filter the thread if all items are now filtered
        if (thread.length && !this.filterThread(thread[0])) {
          $(thread).addClass('filtered');
        }
      }
    }
  }

  /**
   * Handles Escape key in filter input.
   * If input differs from committed filter: revert to committed value.
   * If input matches committed filter: clear the filter entirely.
   */
  handleFilterEscape() {
    // Clear any pending filter timeout
    if (this._filterTimeout) {
      clearTimeout(this._filterTimeout);
      this._filterTimeout = null;
    }

    const inputValue = $(this.searchField).val().trim();
    const committedValue = this.state.filter || '';

    if (inputValue !== committedValue) {
      // Revert input to committed value and re-apply committed filter
      $(this.searchField).val(committedValue);
      this.filterItems();
      $(this.searchField).blur();
    } else {
      // Clear filter entirely
      this.clearFilter();
      $(this.searchField).blur();
    }
  }

  updateFilterPill() {
    const existingPill = $('#bsky-navigator-filter-pill');

    if (!this.state.filter) {
      existingPill.remove();
      return;
    }

    if (!existingPill.length) {
      const pill = $(`
        <div id="bsky-navigator-filter-pill" class="filter-pill" role="status" aria-live="polite">
          <span class="filter-pill-text"></span>
          <button class="filter-pill-clear" aria-label="Clear filter" title="Clear filter">×</button>
        </div>
      `);
      pill.find('.filter-pill-clear').on('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.clearFilter();
      });
      // Insert after search wrapper to keep it close to the search box
      $('.search-wrapper').after(pill);
    }

    $('#bsky-navigator-filter-pill .filter-pill-text').text(this.state.filter);
    announceToScreenReader(`Filter active: ${this.state.filter}`);
  }

  clearFilter() {
    $('#bsky-navigator-search').val('');
    this.commitFilter('');
    announceToScreenReader('Filter cleared');
  }

  getSavedSearches() {
    try {
      const saved = this.config.get('savedSearches') || '[]';
      return JSON.parse(saved);
    } catch (e) {
      return [];
    }
  }

  saveSavedSearches(searches) {
    this.config.set('savedSearches', JSON.stringify(searches));
    this.config.save();
  }

  saveCurrentSearch() {
    const currentSearch = this.state.filter;
    if (!currentSearch || !currentSearch.trim()) {
      announceToScreenReader('No filter to save');
      return;
    }

    const searches = this.getSavedSearches();
    if (searches.includes(currentSearch)) {
      announceToScreenReader('Search already saved');
      return;
    }

    searches.push(currentSearch);
    this.saveSavedSearches(searches);
    announceToScreenReader(`Search "${currentSearch}" saved`);

    // Visual feedback
    this.saveSearchBtn.addClass('save-search-btn-saved');
    setTimeout(() => this.saveSearchBtn.removeClass('save-search-btn-saved'), 300);
  }

  /**
   * Gets the reposter handle from a reposted item
   * @param {jQuery} $item - The feed item element wrapped in jQuery
   * @returns {string|null} Reposter handle or null if not a repost
   */
  getReposterHandle($item) {
    const repostLink = $item.closest('.thread').find('a[aria-label*="Reposted by"]').first();
    if (!repostLink.length) return null;

    // Extract handle from href (format: /profile/handle or /profile/did)
    const href = repostLink.attr('href') || '';
    const match = href.match(/\/profile\/([^/]+)/);
    return match ? match[1] : null;
  }

  /**
   * Determines if an item should be shown based on muted topics, read status and filter rules.
   * @param {Element} item - The feed item element
   * @param {Element} _thread - The parent thread element (unused)
   * @returns {boolean} True if item should be shown, false if filtered out
   */
  filterItem(item, _thread) {
    return !this.isMutedNow(item) && this.passesFilters(item);
  }

  /** filterItem() without regard to muted topics. */
  passesFilters(item) {
    const $item = $(item);

    // Check if author is timed out
    const handle = this.getAuthorHandle($item);
    if (handle && this.isTimedOut(handle)) {
      return false;
    }

    // Check if reposter is timed out (for reposts)
    const reposterHandle = this.getReposterHandle($item);
    if (reposterHandle && this.isTimedOut(reposterHandle)) {
      return false;
    }

    // Check if item is read - use state.seen directly instead of DOM class
    // (DOM class may not be applied yet if React replaced the element)
    // Don't hide read items when viewing a single post (post view)
    if (this.state.feedHideRead && this.name !== 'post') {
      const postId = this.postIdForItem($item);
      // A watched post with unseen new replies stays visible even when read
      if (postId && this.hiddenAsReadNow(postId) && !this._keptReadPosts?.has(postId)) {
        return false;
      }
    }

    if (!this.state.filter) {
      return true;
    }

    const activeRules = this.parseFilterRules(this.state.filter);
    const results = activeRules.map((rule) => this.evaluateFilterRule(item, rule));
    return results.every((result) => result === true);
  }

  /**
   * Parses filter text into structured rule objects.
   * @private
   */
  parseFilterRules(filterText) {
    return filterText
      .split(/[ ]+/)
      .map((ruleStatement) => {
        const match = ruleStatement.match(/(!)?([$@%&])?"?([^"]+)"?/);
        // No match for empty terms or bare quotes (e.g. a lone `"`) - skip the term
        if (!match) {
          return null;
        }
        return {
          invert: match[1] === '!',
          matchType: match[2] || null,
          query: match[3],
        };
      })
      .filter(Boolean);
  }

  /**
   * Evaluates a single filter rule against an item.
   * @private
   */
  evaluateFilterRule(item, rule) {
    let allowed = null;

    switch (rule.matchType) {
      case '$':
        allowed = this.evaluateNamedRule(item, rule.query);
        break;
      case '@':
        allowed = this.filterAuthor(item, rule.query);
        break;
      case '%':
        allowed = this.filterContent(item, rule.query);
        break;
      case '&':
        // Handle list rules - check if author is in the specified list
        {
          const listName = rule.query;
          const listCache = this.state.listCache;

          if (!listCache) {
            console.warn('List rules require AT Protocol agent to be configured');
            allowed = false;
            break;
          }

          // Get author handle from item
          const authorHandle = this.getAuthorHandle(item);
          if (!authorHandle) {
            allowed = false;
            break;
          }

          // Check list membership (sync check - use cached result if available)
          const isInList = listCache.isInListSync?.(authorHandle, listName);
          if (isInList === undefined) {
            // Not cached yet - trigger async fetch and re-filter once it lands
            this.fetchListAndRefilter(listName);
            allowed = false; // Default to not matching until cached
          } else {
            allowed = isInList;
          }
        }
        break;
      default:
        allowed = this.filterAuthor(item, rule.query) || this.filterContent(item, rule.query);
    }

    return rule.invert ? !allowed : allowed;
  }

  /**
   * Fetches a list's members (deduplicated by ListCache) and re-applies filtering once
   * they arrive, so list-based rules take effect without waiting for the next filter pass.
   * Failed fetches resolve to null and don't trigger a re-filter (ListCache backs off).
   * @param {string} listName - List name
   * @private
   */
  fetchListAndRefilter(listName) {
    const listCache = this.state.listCache;
    if (!listCache) return;
    Promise.resolve(listCache.getMembers(listName)).then((members) => {
      if (!members) return;
      // Coalesce multiple list loads into one re-filter
      clearTimeout(this._listRefilterTimeout);
      this._listRefilterTimeout = setTimeout(() => {
        this._listRefilterTimeout = null;
        if (this.isCurrentHandler()) this.filterItems();
      }, 100);
    });
  }

  /**
   * Evaluates a named rule set against an item.
   * @param {HTMLElement} item - The item to evaluate
   * @param {string} ruleName - The category name to evaluate
   * @param {Set} [visited] - Set of already visited categories (for circular dependency detection)
   * @private
   */
  evaluateNamedRule(item, ruleName, visited = new Set()) {
    // Circular dependency check
    if (visited.has(ruleName)) {
      console.warn(`[Rules] Circular dependency detected: ${ruleName} already visited in chain: ${[...visited].join(' -> ')}`);
      return null;
    }

    const rules = this.state.rules?.[ruleName];
    if (!rules || !Array.isArray(rules)) {
      return null;
    }

    // Add current category to visited set
    visited.add(ruleName);

    let allowed = null;

    // Check backing list membership first (if category has a backing list)
    const backingList = this.state.rules._backingLists?.[ruleName];
    if (backingList && this.state.listCache) {
      const authorHandle = this.getAuthorHandle(item);
      if (authorHandle) {
        const isInList = this.state.listCache.isInListSync?.(authorHandle, backingList);
        if (isInList === true) {
          return true; // Author is in backing list - matches category
        }
        // If not cached, trigger async fetch for next time
        if (isInList === undefined) {
          this.fetchListAndRefilter(backingList);
        }
      }
    }

    for (const rule of rules) {
      if (rule.type === 'all') {
        allowed = rule.action === 'allow';
      } else if (rule.type === 'from' && this.filterAuthor(item, rule.value.substring(1))) {
        allowed = rule.action === 'allow';
      } else if (rule.type === 'content' && this.filterContent(item, rule.value)) {
        allowed = rule.action === 'allow';
      } else if (rule.type === 'include') {
        // Recursively evaluate included category
        const includedResult = this.evaluateNamedRule(item, rule.value, visited);
        if (includedResult !== null) {
          // Apply the action (allow/deny) to the included result
          allowed = rule.action === 'allow' ? includedResult : !includedResult;
        }
      } else if (rule.type === 'list') {
        // Handle list type rules
        const listCache = this.state.listCache;
        if (listCache) {
          const authorHandle = this.getAuthorHandle(item);
          if (authorHandle) {
            const isInList = listCache.isInListSync?.(authorHandle, rule.value);
            if (isInList !== undefined) {
              allowed = rule.action === 'allow' ? isInList : !isInList;
            } else {
              // Not cached - trigger async fetch
              this.fetchListAndRefilter(rule.value);
            }
          }
        }
      }
    }
    return allowed;
  }

  /**
   * Gets handle from item, with fallback to data-testid attribute.
   */
  getHandleForFilter(item) {
    // Try the standard profile selector first
    let handle = this.handleFromItem(item);

    // Fallback: extract from data-testid (format: feedItem-by-handle)
    if (!handle) {
      const testId = $(item).attr('data-testid') || '';
      const match = testId.match(/^feedItem-by-(.+)$/);
      if (match) {
        handle = match[1];
      }
    }

    return handle;
  }

  /**
   * Extracts the author handle from a feed item
   * @param {Element} item - The feed item element
   * @returns {string|null} Author handle or null
   */
  getAuthorHandle(item) {
    return this.getHandleForFilter(item);
  }

  /**
   * Builds a case-insensitive pattern for a filter/rule term. Terms may be regexes
   * (the rules editor advertises "keyword or regex"); if a term isn't a valid regex
   * (e.g. `c++` or `(`), match it literally instead of throwing.
   */
  buildFilterPattern(text) {
    try {
      return new RegExp(text, 'i');
    } catch {
      return new RegExp(this.escapeRegex(String(text)), 'i');
    }
  }

  /**
   * Checks if an item's author matches a pattern.
   */
  filterAuthor(item, author) {
    const pattern = this.buildFilterPattern(author);
    const handle = this.getHandleForFilter(item);
    const displayName = this.displayNameFromItem(item);
    return pattern.test(handle) || pattern.test(displayName);
  }

  filterContent(item, query) {
    const pattern = this.buildFilterPattern(query);
    const content = $(item).find('div[data-testid="postText"]').text();
    return pattern.test(content);
  }

  highlightFilterMatches(item) {
    // Remove existing highlights
    $(item).find('.filter-highlight').contents().unwrap();

    if (!this.state.filter) return;

    // Parse filter for content terms to highlight
    const terms = this.state.filter.split(/\s+/).filter((term) => {
      // Only highlight content-based searches, not @ or $ prefixed
      return term && !term.startsWith('@') && !term.startsWith('$') && !term.startsWith('&') && !term.startsWith('!');
    }).map((term) => {
      // Remove % prefix if present
      return term.startsWith('%') ? term.substring(1) : term;
    }).filter(Boolean);

    if (terms.length === 0) return;

    // Find text content in both feed items and sidecar posts
    const postText = $(item).find('div[data-testid="postText"], .sidecar-post-content, .sidecar-quote-content');
    if (!postText.length) return;

    // Create a regex for all terms
    const pattern = new RegExp(`(${terms.map(t => this.escapeRegex(t)).join('|')})`, 'gi');

    // Build DOM nodes (text nodes + <mark>) rather than an HTML string so post
    // text is never parsed as markup. split() with a capture group puts the
    // matched terms at odd indices.
    postText.contents().each(function () {
      if (this.nodeType === Node.TEXT_NODE) {
        const parts = this.textContent.split(pattern);
        if (parts.length > 1) {
          const fragment = document.createDocumentFragment();
          parts.forEach((part, i) => {
            if (i % 2 === 1) {
              const mark = document.createElement('mark');
              mark.className = 'filter-highlight';
              mark.textContent = part;
              fragment.appendChild(mark);
            } else if (part) {
              fragment.appendChild(document.createTextNode(part));
            }
          });
          this.replaceWith(fragment);
        }
      }
    });
  }

  escapeRegex(string) {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  clearAllHighlights() {
    $('.filter-highlight').contents().unwrap();
  }

  /**
   * Whether hide-read hides this post for being read (watched posts with unseen replies stay).
   * @param {string} postId
   * @returns {boolean}
   */
  hiddenAsReadNow(postId) {
    return hiddenAsRead(
      this.state.seen[postId],
      this.config.get('watchThreads'),
      watchService.unseenCountFor(postId)
    );
  }

  /** Read posts of the feed (not ones quoted inside another), with their post ids. */
  readFeedItems() {
    return $('.item')
      .toArray()
      .filter((item) => !$(item).parents('.item').length)
      .map((item) => ({ item, postId: this.postIdForItem($(item)) }))
      .filter(({ postId }) => postId && this.state.seen[postId]);
  }

  /**
   * Whether a post hidden for being read should show again: its watch has unseen activity. The
   * other way round doesn't count: posts read since the last filter stay on screen until the
   * next one, and a watch notification is no reason to take them away.
   * @returns {boolean}
   */
  watchChangeRevealsPosts() {
    return this.readFeedItems().some(
      ({ item, postId }) => $(item).hasClass('filtered') && !this.hiddenAsReadNow(postId)
    );
  }

  /**
   * Show the hidden read posts whose watch has unseen activity, leaving the rest of the feed as
   * it is: read posts still on screen stay, and so do the selection and its place on screen.
   */
  revealWatchedPosts() {
    const selected = this.selectedItem?.[0];
    const top = selected?.getBoundingClientRect().top;
    this.filterKeepingReadPosts();
    // Browsers without scroll anchoring (Safari) shift the page when a post shows above
    requestAnimationFrame(() => {
      if (!selected?.isConnected || this.selectedItem?.[0] !== selected) return;
      const shift = selected.getBoundingClientRect().top - top;
      if (Math.abs(shift) >= 1) window.scrollBy({ top: shift, behavior: 'instant' });
    });
  }

  /** Those of readFeedItems() that no filter hides. */
  shownReadItems() {
    return this.readFeedItems().filter(({ item }) => !$(item).hasClass('filtered'));
  }

  /**
   * filterItems() at a moment the reader didn't choose: read posts still on screen stay.
   * @param {Iterable<string>} [alsoIds] the ids of read posts that are to show again
   */
  filterKeepingReadPosts(alsoIds = []) {
    const shownIds = this.shownReadItems().map(({ postId }) => postId);
    this._keptReadPosts = new Set([...shownIds, ...alsoIds]);
    try {
      this.filterItems();
    } finally {
      this._keptReadPosts = null;
    }
  }

  filterThread(thread) {
    // Only consider direct child items, not items nested in embedded posts
    const items = $(thread).find('> div > .item');
    const filteredItems = items.filter('.filtered');
    return items.length !== filteredItems.length;
  }

  // ===========================================================================
  // Self-replies hidden up front
  // ===========================================================================

  /**
   * Whether this feed hides self-replies up front: the home feed handler with "Unroll
   * threads" on and an API login (the unroll that shows them needs it too).
   */
  prehidesSelfReplies() {
    return this.name === 'feed' && !!this.api && !!this.config.get('unrollThreads');
  }

  /** The DID-form at:// URI of an item's post, or null when its DID isn't known yet. */
  postUriForItem(item) {
    const url = this.urlForItem(item);
    const match = url && url.match(/\/profile\/([^/?#]+)\/post\/([^/?#]+)/);
    if (!match) return null;
    const [, actor, rkey] = match;
    const did = actor.startsWith('did:') ? actor : this.handleToDidCache.get(actor);
    return did ? `at://${did}/app.bsky.feed.post/${rkey}` : null;
  }

  /** Top-level feed items (not quoted posts inside another item), in DOM order. */
  topLevelFeedItems() {
    return $(this.selector)
      .filter((i, item) => $(item).parents(this.selector).length === 0)
      .get();
  }

  /**
   * Fetch what the hiding needs to know about the feed's posts (which post each replies to)
   * and re-filter when something new came in. Only authors with more than one item matter: a
   * self-reply is hidden only when the post that starts its thread is an item too. Runs one
   * fetch at a time; a call during a fetch runs again after it.
   */
  refreshSelfReplyPrehide() {
    if (!this.prehidesSelfReplies()) return;
    if (this._selfReplyFetch) {
      this._selfReplyFetchAgain = true;
      return;
    }
    this._selfReplyFetch = this.fetchSelfReplyPosts()
      .then((changed) => {
        if (changed && this.isActive()) this.filterItems();
      })
      .catch((error) => console.warn('[bsky-nav] Failed to look up self-replies:', error))
      .finally(() => {
        this._selfReplyFetch = null;
        if (this._selfReplyFetchAgain) {
          this._selfReplyFetchAgain = false;
          this.refreshSelfReplyPrehide();
        }
      });
  }

  /** @returns {Promise<boolean>} whether any post was learned */
  async fetchSelfReplyPosts() {
    const items = this.topLevelFeedItems();
    const byActor = new Map();
    for (const item of items) {
      const match = (this.urlForItem(item) || '').match(/\/profile\/([^/?#]+)\/post\//);
      if (!match) continue;
      if (!byActor.has(match[1])) byActor.set(match[1], []);
      byActor.get(match[1]).push(item);
    }
    const candidates = [...byActor.entries()].filter(([, list]) => list.length > 1);
    if (!candidates.length) return false;

    // Handles to DIDs (cached across loads)
    for (const [actor] of candidates) {
      if (actor.startsWith('did:') || this.handleToDidCache.has(actor)) continue;
      try {
        await this.api.login();
        const { data } = await this.api.agent.resolveHandle({ handle: actor });
        if (data?.did) this.handleToDidCache.set(actor, data.did);
      } catch (error) {
        console.warn(`[bsky-nav] Could not resolve ${actor}:`, error);
      }
    }

    const known = this._selfReplyPosts;
    const learn = async (uris) => {
      const wanted = [...new Set(uris)].filter((uri) => uri && !known.has(uri));
      if (!wanted.length) return false;
      await this.api.login();
      const posts = await this.api.getPosts(wanted);
      for (const post of posts) {
        known.set(post.uri, {
          authorDid: post.author?.did ?? didOfUri(post.uri),
          replyParentUri: post.record?.reply?.parent?.uri ?? null,
        });
      }
      // Gone (deleted, blocked): known, with nothing to follow
      for (const uri of wanted) {
        if (!known.has(uri)) {
          known.set(uri, { authorDid: didOfUri(uri), replyParentUri: undefined });
        }
      }
      return true;
    };

    let changed = await learn(
      candidates.flatMap(([, list]) => list.map((item) => this.postUriForItem(item)))
    );
    // The thread's own posts between a self-reply and the post that starts it, when they are
    // not items: follow parents by the same author, a round of requests per step
    for (let round = 0; round < SELF_REPLY_MAX_ANCESTOR_ROUNDS; round++) {
      const missing = [];
      for (const info of known.values()) {
        const parent = info.replyParentUri;
        if (parent && didOfUri(parent) === info.authorDid && !known.has(parent)) {
          missing.push(parent);
        }
      }
      if (!(await learn(missing))) break;
      changed = true;
    }
    return changed;
  }

  /**
   * The items to hide now as self-replies, from what fetchSelfReplyPosts() learned: the feed's
   * items in reading order (DOM order, after the sort) handed to selfRepliesToPrehide(), with
   * the selected item's place (thread starts before it have been passed). Never newly hides
   * the selected item, items before it, the post the feed will restore the selection to, or
   * items above the viewport (that would shift what's on screen).
   * @param {Element[]} items - top-level items, DOM order
   * @param {Map<Element, boolean>} passesByItem - whether each item passes the other filters
   * @returns {Set<Element>}
   */
  selfRepliesToPrehideNow(items, passesByItem) {
    const hide = new Set();
    if (!this.prehidesSelfReplies()) {
      this._prehiddenSelfReplies = new Map();
      return hide;
    }
    const uris = items.map((item) => this.postUriForItem(item));
    const entries = items.map((item, i) => {
      const uri = uris[i];
      const info = uri ? this._selfReplyPosts.get(uri) : undefined;
      const postId = uri ? uri.split('/').pop() : null;
      return {
        uri,
        authorDid: info?.authorDid ?? (uri ? didOfUri(uri) : null),
        replyParentUri: info ? info.replyParentUri : undefined,
        read: !!(postId && this.state.seen[postId]),
        hidden:
          !passesByItem.get(items[i]) ||
          items[i].classList.contains('unrolled-duplicate') ||
          !items[i].isConnected,
      };
    });
    const selected = this._index != null ? this.selectedItem?.[0] : null;
    const selectedIndex = selected ? items.indexOf(selected) : -1;
    const restorePostId = this._index == null ? this.state.focusedPostId : null;
    const keepVisible = {
      has: (uri) => {
        if (restorePostId && uri.split('/').pop() === restorePostId) return true;
        const index = uris.indexOf(uri);
        const el = items[index];
        return !!el && el.getBoundingClientRect().bottom < 0;
      },
    };
    const result = selfRepliesToPrehide(entries, {
      unrollThreads: true,
      posts: this._selfReplyPosts,
      previous: this._prehiddenSelfReplies,
      selectedIndex,
      keepVisible,
      exclude: this._selfReplyExcluded,
    });
    this._prehiddenSelfReplies = result;
    items.forEach((item, i) => {
      if (uris[i] && result.has(uris[i])) hide.add(item);
    });
    return hide;
  }

  /**
   * An item's thread was unrolled: a reply hidden up front for it that the unroll doesn't
   * include (a thread the API answers differently than the posts said) is shown again.
   */
  onSelfThreadUnrolled(item, unrolledPosts) {
    if (!this._prehiddenSelfReplies?.size || !unrolledPosts?.length) return;
    const head = unrolledPosts[0].uri;
    const included = new Set(unrolledPosts.map((post) => post.uri));
    let changed = false;
    for (const [uri, headUri] of this._prehiddenSelfReplies) {
      if (headUri === head && !included.has(uri)) {
        this._selfReplyExcluded.add(uri);
        changed = true;
      }
    }
    if (changed) this.filterItems();
  }

  // ===========================================================================
  // Posts in muted topics
  // ===========================================================================

  // Which posts are muted is decided by updateMutes() only, and remembered in homeMutes: every
  // filter run applies that, so none of them takes away a post the reader is looking at.

  /** `M` on Home. Elsewhere it isn't used, except on profiles, where it mutes the account. */
  handleItemAction(event) {
    const isMuteKey = event.key === 'M' && this.name === 'feed' && !this.rulesDropdownActive;
    if (!isMuteKey) return super.handleItemAction(event);
    const layers = [...document.querySelectorAll(OPEN_LAYER_SELECTOR)];
    if (layers.some((layer) => layer.getClientRects().length > 0)) return false;
    // Held down, it would go on with the post selected next
    if (!event.repeat) this.muteTopicOfSelection();
    return event.key;
  }

  /** Mute the topic of the focused post, the same as for `#`; of several, its menu lets one choose. */
  muteTopicOfSelection() {
    const el = this.watchTargetItem()?.[0];
    if (!el) return;
    if (!this.topicBadgesOn) {
      const message = topicService.isEnabled()
        ? 'Turn on Show topic badges on posts to mute with M'
        : TOPICS_OFF_MESSAGE;
      showMessageToast(document, message);
      return;
    }
    const tags = this.topicTagsOf(el);
    if (tags.length !== 1) {
      this.openTopicMenuFor(el, tags);
      return;
    }
    const trend = trendOf(tags[0]);
    if (topicService.isMuted(trend.topicId)) {
      showMessageToast(document, `${trend.name} is muted already`);
      return;
    }
    const result = muteTopic(trend);
    if (!result.ok) showMessageToast(document, result.message);
  }

  /**
   * The reader has muted or unmuted a topic in this tab: apply it at once, posts on the screen
   * included, or when Home shows again.
   */
  onReaderMutes({ topicId, action }) {
    homeMutes.settling.delete(topicId);
    if (action === 'mute') homeMutes.settling.set(topicId, null);
    const undo = homeMutes.undo?.topicId === topicId ? homeMutes.undo : null;
    if (action === 'mute') homeMutes.undo = { topicId, selection: null, readIds: new Set() };
    else if (undo) homeMutes.undo = null;
    const { selection = null, readIds = [] } = (action === 'undo' && undo) || {};
    if (selection && !this.isHiddenAsRead(selection.postId)) {
      // For the load when this handler takes over again, from another page or a text field. Every
      // change of page saves `postId` anew.
      this._savedPostId = selection.postId;
      if (!this.isActive()) this.postId = selection.postId;
    }
    if (!this.isActive()) return;
    this.ignoreMouseWhile(() => {
      this.refreshTopicBadges();
      this.refreshMutes({ keepReadIds: readIds });
    });
    if (selection) this.selectAgain(selection);
  }

  /** Whether hide-read is on and hides this post. */
  isHiddenAsRead(postId) {
    return this.state.feedHideRead && this.hiddenAsReadNow(postId);
  }

  /** Change the feed without the hover picking the post that comes to be under the pointer. */
  ignoreMouseWhile(change) {
    this.ignoreMouseMovement = true;
    change();
    clearTimeout(this._ignoreMouseTimeout);
    this._ignoreMouseTimeout = setTimeout(() => {
      this.ignoreMouseMovement = false;
    }, 500);
  }

  /** Select a post that Undo brought back, where it was on the screen. */
  selectAgain({ postId, top }) {
    const items = $(this.items).get();
    const index = items.findIndex((item) => this.postIdForItem(item) === postId);
    if (index < 0) return;
    this.replyIndex = null;
    this.setIndex(index, false, false);
    // Its thread is unrolled anew once it has loaded. A key pressed before then would find a plain
    // post selected, and j would skip the thread's later posts, although they are on the page.
    if (this.config.get('unrolledPostSelection') && this.unrolledReplies.length > 0) {
      const container = this.unrolledReplies.first().closest('.unrolled-replies').parent();
      this.focusUnrolledThread($(items[index]), container);
    }
    scrollBackTo(items[index], top);
  }

  /** The topics whose posts the reader still waits to see go. */
  settlingTopicIds() {
    const nowMs = Date.now();
    for (const [topicId, until] of homeMutes.settling) {
      if (until === null) homeMutes.settling.set(topicId, nowMs + SETTLE_MS);
      else if (until <= nowMs) homeMutes.settling.delete(topicId);
    }
    return new Set(homeMutes.settling.keys());
  }

  /** The posts of topics just muted have been found: that is what the reader asked for. */
  noteSettled(settled, before) {
    for (const [topicId, ids] of settled) {
      homeMutes.settling.delete(topicId);
      const newIds = [...ids].filter((id) => !before.has(id));
      if (newIds.length === 0) continue;
      homeMutes.uncounted.set(topicId, new Set(newIds));
      // Opened under an earlier mute
      newIds.forEach((id) => homeMutes.opened.delete(id));
    }
  }

  /**
   * Count the posts that only their topic hides or collapses, for the Watched tab and the message
   * about a mute.
   * @param {{id: string, topicId: string}[]} posts with the topic each is named for
   */
  countMutedPosts(posts) {
    posts.forEach(({ id, topicId }) => noteMuted(topicId, id));
    const ids = new Set(posts.map(({ id }) => id));
    for (const [topicId, newIds] of homeMutes.uncounted) {
      const hidden = [...newIds].filter((id) => ids.has(id));
      hidden.forEach((id) => noteMuted(topicId, id));
      showMutedPosts(topicId, { count: hidden.length, collapsed: homeMutes.collapses });
    }
    homeMutes.uncounted.clear();
  }

  hasMutedTopics() {
    return this.name === 'feed' && topicService.getMutes().length > 0;
  }

  /** The id an item's mute is remembered by, or null. */
  muteIdOfItem(item) {
    const post = postOfHref(this.ownPostTime(item)?.getAttribute('href'));
    return post && muteIdOf(post);
  }

  /** The Tag of a muted post on Home, hidden or shown, or null. `id` is given if known already. */
  mutedTagOf(item, id = homeMutes.tags.size > 0 ? this.muteIdOfItem(item) : null) {
    const tag = homeMutes.tags.get(id);
    if (!tag || !item.closest(constants.HOME_SCREEN_SELECTOR)) return null;
    return homeMutes.spared.has(muteRowKey(id, item)) ? null : tag;
  }

  /**
   * The one answer to whether a post is hidden, or collapsed, because its topic is muted. Whatever
   * adds or removes `.filtered` asks it.
   * @param {jQuery|Element} item
   * @returns {object|null} the Tag to name, or null
   */
  isMutedNow(item) {
    // Asked for every post: with nothing muted this is all it costs
    if (homeMutes.tags.size === 0 || homeMutes.revealed) return null;
    const el = $(item)[0];
    const tag = this.mutedTagOf(el);
    const isOpened = tag && homeMutes.collapses && homeMutes.opened.has(this.muteIdOfItem(el));
    return isOpened ? null : tag;
  }

  /** Whether muted posts are to be collapsed, by the setting as stored now. */
  collapsesMutedPosts() {
    return this.storedSetting('mutedTopicPosts') === 'Collapse';
  }

  /**
   * Take on the setting if another tab has changed it. As for the topics' settings, that is once a
   * minute, and when the reader comes back to this tab: WATCH_CHANGED_EVENT has it decided anew then.
   */
  followMuteSetting() {
    if (!this.mutesTopicPosts) return;
    if (this.collapsesMutedPosts() !== homeMutes.collapses) this.refreshMutes();
  }

  /** Until the reader's first input, wait for it. */
  watchFirstInput() {
    if (this.name !== 'feed' || !this._isFreshFeed) return;
    // Scrolling itself doesn't count: the browser and the script scroll when they restore a place
    INPUT_EVENTS.forEach((type) =>
      window.addEventListener(type, this.endFreshFeed, { capture: true, passive: true })
    );
  }

  stopWatchingInput() {
    INPUT_EVENTS.forEach((type) =>
      window.removeEventListener(type, this.endFreshFeed, { capture: true })
    );
  }

  endFreshFeed() {
    this._isFreshFeed = false;
    this.stopWatchingInput();
  }

  settleMutesOnLoad() {
    this._settleNextLoad = true;
  }

  updateMutesForLoad() {
    const settle = this._settleNextLoad;
    this._settleNextLoad = false;
    this.updateMutes({ settle });
  }

  /**
   * Decide anew which posts are muted, and hide or show those for which that changed. The other
   * posts, the selection and the reader's place stay as they are.
   * @param {{settle?: boolean, keepReadIds?: Iterable<string>}} [options] `settle`: the reader
   *   caused this, so posts on the screen and above it may go too; `keepReadIds`: as for `applyMutes`
   */
  refreshMutes({ settle = false, keepReadIds } = {}) {
    const { collapses } = homeMutes;
    if (!this.updateMutes({ settle })) return;
    // At the very top, lines that now show above the first post would be off the screen
    const keepPlace = homeMutes.collapses === collapses || window.scrollY > 0;
    this.applyMutes({ keepPlace, keepReadIds });
  }

  /**
   * Filter the feed by the mutes as decided, keeping the reader's place.
   * @param {{keepPlace?: boolean, keepReadIds?: Iterable<string>}} [options] `keepReadIds`: read
   *   posts that hide-read isn't to hide
   */
  applyMutes({ keepPlace = true, keepReadIds } = {}) {
    const restorePlace = keepPlace ? this.rememberPlace() : null;
    const selected = this.selectedItem?.[0];
    const noteTakenAway = homeMutes.undo && this.rememberForUndo(homeMutes.undo);
    this.filterKeepingReadPosts(keepReadIds);
    noteTakenAway?.();
    restorePlace?.();
    this.updateEmptyMessage();
    const next = this.selectedItem?.[0];
    if (!next || next === selected) return;
    // It was styled while a post inside the one that went still had the focus
    this.applySelectionStyling(next, true);
    this._expandPromise = this.expandItem($(next));
  }

  /**
   * Remember the selection and the read posts shown.
   * @param {object} undo `homeMutes.undo`
   * @returns {() => void} notes in it which of them the filter run since then has muted
   */
  rememberForUndo(undo) {
    const selected = this.selectedItem[0];
    const top = selected?.getBoundingClientRect().top;
    const read = this.state.feedHideRead ? this.shownReadItems() : [];
    return () => {
      for (const { item, postId } of read) if (this.isMutedNow(item)) undo.readIds.add(postId);
      if (undo.selection || !selected || !this.isMutedNow(selected)) return;
      undo.selection = { postId: this.postIdForItem(selected), top };
    };
  }

  /**
   * Remember where the posts on the screen are.
   * @returns {() => void} scrolls the first of them that is still shown back to its place: the
   *   selected one, else the nearest after it, else before it, else the line of a collapsed one. If
   *   none is, the next post takes the place of the first.
   *   To be called before the browser draws again: until then only the layout can have moved a
   *   post, and a smooth scroll in progress, which any scrolling here would end, goes on unless it
   *   did.
   */
  rememberPlace() {
    const top = this.getToolbarHeight();
    const bottom = window.innerHeight - this.getStatusBarHeight();
    const items = $(this.items).get();
    const selectedIndex = items.indexOf(this.selectedItem?.[0]);
    const onScreenOf = (elements) =>
      elements
        .map((item, index) => ({ item, index, rect: item.getBoundingClientRect() }))
        .filter(({ rect }) => rect.height > 0 && rect.bottom > top && rect.top < bottom);
    const onScreen = onScreenOf(items);
    const anchors = [
      ...onScreen.filter(({ index }) => index >= selectedIndex),
      ...onScreen.filter(({ index }) => index < selectedIndex).reverse(),
      ...onScreenOf(collapsedRows()),
    ];
    return () => {
      const anchor = anchors.find(
        ({ item }) => item.isConnected && item.getBoundingClientRect().height > 0
      );
      if (anchor) {
        scrollBackTo(anchor.item, anchor.rect.top);
        return;
      }
      if (onScreen.length === 0) return;
      const [first] = anchors;
      const next = items
        .slice(first.index)
        .find((item) => item.getBoundingClientRect().height > 0);
      if (next) scrollBackTo(next, Math.max(top, first.rect.top));
    };
  }

  /**
   * Work out which posts are muted, and whether they are collapsed. Hides and shows none: the next
   * filter run does.
   * @returns {boolean} whether that changed
   */
  updateMutes({ settle }) {
    if (this.name !== 'feed' || !this.isActive()) return false;
    // The reader has asked for the feed anew, which hides read posts whether muted or not
    if (settle) homeMutes.undo?.readIds.clear();
    const before = homeMutes.tags;
    if (!this.mutesTopicPosts) {
      if (before.size === 0) return false;
      this.forgetMutes();
      return true;
    }
    this.awaitOwnAccount();
    const isSettled = settle || this._isFreshFeed;
    const rows = this.muteRows({ withPlaces: !isSettled });
    const { muted, waiting, settled } = decideMutes(
      rows.map(({ entry }) => entry),
      { before, settle: isSettled, settleTopicIds: this.settlingTopicIds() }
    );
    const spared = new Set();
    for (const { entry, item, firstId, headId } of rows) {
      const { id, unrolled } = entry;
      // Inside an unrolled thread a post goes only with the one that starts it
      if (!unrolled || id === firstId || muted.has(firstId)) continue;
      const headTag = muted.get(headId);
      if (!headTag) spared.add(muteRowKey(id, item));
      else if (!muted.has(id) && !waiting.has(id)) muted.set(id, headTag);
    }
    this.noteSettled(settled, before);
    // Posts that aren't there now, such as those of another feed tab, may come back
    const present = new Set(rows.map(({ entry }) => entry.id));
    for (const [id, tag] of before) {
      if (!present.has(id) && topicService.isMuted(tag.topicId)) muted.set(id, tag);
    }
    this.noteKnownPosts(rows.map(({ item }) => item));
    // A post that has joined a group the reader opened is open too
    for (const { entry, firstId } of rows) {
      const isOpened = homeMutes.opened.has(firstId) && muted.has(firstId) && muted.has(entry.id);
      if (isOpened) homeMutes.opened.add(entry.id);
    }
    const collapses = this.collapsesMutedPosts();
    const isSame =
      sameTags(before, muted) &&
      sameMembers(homeMutes.spared, spared) &&
      collapses === homeMutes.collapses;
    homeMutes.tags = muted;
    homeMutes.spared = spared;
    homeMutes.collapses = collapses;
    // Collapsed posts are opened one by one
    if (collapses) homeMutes.revealed = false;
    return !isSame;
  }

  /** Remember which posts a load has shown: a new match among them can be under the reader's eyes. */
  noteKnownPosts(items) {
    for (const item of items) {
      if (!item.hasAttribute(constants.PROCESSED_ITEM_ATTR)) continue;
      const post = postOfHref(this.ownPostTime(item)?.getAttribute('href'));
      if (post) homeMutes.known.add(muteIdOf(post));
    }
  }

  _doLoadItemsInner(restoreTarget) {
    super._doLoadItemsInner(restoreTarget);
    if (this.mutesTopicPosts) this.noteKnownPosts(this.shownHomeItems());
  }

  /** No topic is muted any more. The posts show with the next filter run. */
  forgetMutes() {
    homeMutes.tags = new Map();
    homeMutes.spared.clear();
    homeMutes.known.clear();
    homeMutes.revealed = false;
  }

  /**
   * No post is muted any more: take the marks, lines and count away. Done by the next filter run, not
   * right when that is decided, so that the reader's place can be remembered with the lines there.
   */
  clearMuteMarks() {
    homeMutes.hasMarks = false;
    for (const item of document.querySelectorAll(`.${MUTED_CLASS}`)) {
      item.classList.remove(MUTED_CLASS);
      removeMutedLine(item);
    }
    updateCollapsedLines([]);
    this._mutedCount = 0;
    this.showMutedCount();
  }

  /** Home's posts in display order, hidden ones too, without those of feed tabs not shown now. */
  shownHomeItems() {
    const items = [...document.querySelectorAll(`${constants.HOME_SCREEN_SELECTOR} .item`)];
    return this.shownOf(items.filter((item) => !item.parentElement.closest('.item')));
  }

  /**
   * What decideMutes() needs to know about the loaded posts.
   * @param {{withPlaces: boolean}} options whether the places on the screen matter
   * @returns {Array<{entry: object, item: Element, firstId: string, headId: string|undefined}>}
   *   `entry` is a FeedEntry, `firstId` the first post of its group, and `headId`, for a post
   *   inside an unrolled thread, the one that starts the thread
   */
  muteRows({ withPlaces }) {
    const isExempt = this.muteExemptions();
    const groups = this.threadGroups(this.shownHomeItems());
    const places = withPlaces ? this.placesOf(groups.flat()) : new Map();
    const selected = this._index != null ? this.selectedItem?.[0] : null;
    // While a load picks the selection anew, the post it will go back to
    const restoreId = this._index == null ? this.state.focusedPostId : null;
    let count = 0;
    return groups.flatMap((items, groupIndex) => {
      const posts = items.map((item) => postOfHref(this.ownPostTime(item)?.getAttribute('href')));
      const ids = posts.map((post) => (post ? muteIdOf(post) : `unknown-${count++}`));
      const headOf = this.unrolledHeads(items, posts);
      return items.map((item, i) => {
        const post = posts[i];
        const isNeverMuted = !post || isExempt(post);
        const { tags, isWatched } = isNeverMuted ? { tags: [] } : this.muteInfoOfItem(item, post);
        const headIndex = headOf(i);
        return {
          item,
          firstId: ids[0],
          headId: ids[headIndex],
          entry: {
            id: ids[i],
            tags,
            exempt: Boolean(post && (isNeverMuted || isWatched)),
            group: items.length > 1 ? String(groupIndex) : null,
            unrolled: headIndex !== undefined,
            place: places.get(item) ?? 'below',
            selected: item === selected || Boolean(post && post.rkey === restoreId),
          },
        };
      });
    });
  }

  /**
   * A post's tags in muted topics, and whether it is in a watched one; for a thread unrolled from a
   * later post, its first post's.
   */
  muteInfoOfItem(item, post) {
    const root = item.querySelector('.proactive-unroll-root');
    return tagService.muteInfoFor((root && this.renderedPost(root)) ?? post);
  }

  /**
   * Which of a group's posts are inside a thread unrolled into another of them, or will be.
   * @param {Element[]} items the group's items
   * @param {Array<{rkey: string}|null>} posts their posts
   * @returns {(index: number) => number|undefined} the index of the one that starts the thread
   */
  unrolledHeads(items, posts) {
    const indexByRkey = new Map(posts.map((post, i) => [post?.rkey, i]));
    const heads = new Map();
    items.forEach((item, i) => {
      if (!item.querySelector('.unrolled-replies')) return;
      for (const { uri } of (this.unrolledThreads.get(item) ?? []).slice(1)) {
        const index = indexByRkey.get(rkeyOfUri(uri));
        if (index !== undefined && index !== i) heads.set(index, i);
      }
    });
    for (const [uri, headUri] of this._prehiddenSelfReplies ?? []) {
      const index = indexByRkey.get(rkeyOfUri(uri));
      const headIndex = indexByRkey.get(rkeyOfUri(headUri));
      if (index !== undefined && headIndex !== undefined) heads.set(index, headIndex);
    }
    return (index) => heads.get(index);
  }

  /**
   * Where each item is on the screen. A hidden one has the place of the nearest shown one before
   * it. One no load has shown yet can't be looked at, wherever it is.
   * @param {Element[]} items in display order
   * @returns {Map<Element, 'above'|'onScreen'|'below'>}
   */
  placesOf(items) {
    const places = new Map();
    let last = 'above';
    for (const item of items) {
      const post = postOfHref(this.ownPostTime(item)?.getAttribute('href'));
      const isNew =
        !item.hasAttribute(constants.PROCESSED_ITEM_ATTR) &&
        !(post && homeMutes.known.has(muteIdOf(post)));
      if (isNew) {
        places.set(item, 'below');
        continue;
      }
      const { top, bottom, height } = item.getBoundingClientRect();
      if (height > 0 && !item.closest('.filtered')) {
        if (top >= window.innerHeight) last = 'below';
        else last = bottom <= 0 ? 'above' : 'onScreen';
      }
      places.set(item, last);
    }
    return places;
  }

  /**
   * The test for posts that are never muted: the user's own, and those the user watches or that are
   * in a watched thread, as far as is known.
   * @returns {(post: {actor: string, rkey: string}) => boolean}
   */
  muteExemptions() {
    const own = this.ownAccounts();
    const watches = this.config.get('watchThreads') ? watchService.getWatches() : [];
    const watched = new Set(
      watches.flatMap((watch) => [watch.postId, ...(watch.known ?? []).map(rkeyOfUri)])
    );
    return (post) => {
      if (own.has(post.actor.toLowerCase())) return true;
      if (watched.size === 0) return false;
      const facts = this.postFacts?.get(this.postFacts.uriOf(post));
      const related = [facts?.replyRoot, facts?.replyParent].map(rkeyOfUri);
      return [post.rkey, ...related].some((rkey) => watched.has(rkey));
    };
  }

  /** Decide anew once it becomes known which account is the user's, if it isn't yet. */
  awaitOwnAccount() {
    if (this.api && !this.api.agent?.session && !this._awaitedLogin) {
      this._awaitedLogin = true;
      // Joins the login other parts of the script have begun
      this.api.login().then(
        () => this.refreshMutes(),
        () => {}
      );
    }
    if (this._ownLinkObserver || this.ownAccounts().size > 0) return;
    this._ownLinkObserver = waitForElement(OWN_LINK_SELECTOR, (_link, observer) => {
      if (this.ownAccounts().size === 0) return;
      observer?.disconnect();
      this._ownLinkObserver = null;
      this.refreshMutes();
    });
  }

  /** The user's handle and DID: the login's, or without one what bsky.app's navigation links to. */
  ownAccounts() {
    const session = this.api?.agent?.session;
    if (session) return new Set([session.handle?.toLowerCase(), session.did]);
    const links = document.querySelectorAll(OWN_LINK_SELECTOR);
    const own = [...links]
      .map((link) => link.getAttribute('href').match(/^\/profile\/([^/?#]+)$/)?.[1])
      .find(Boolean);
    return new Set(own ? [own.toLowerCase()] : []);
  }

  /**
   * During a filter run: mark the muted posts, count or collapse those that only their topic hides,
   * and let replies hidden up front show when the thread that would show them is hidden for its
   * topic and they aren't.
   * @param {Element[]} items all top-level items
   * @param {Map<Element, boolean>} passesByItem whether each passes the other filters
   * @param {Set<Element>} prehide the items hidden up front, changed in place
   */
  markMutedItems(items, passesByItem, prehide) {
    const ids = new Map(items.map((item) => [item, this.muteIdOfItem(item)]));
    const tags = new Map(items.map((item) => [item, this.mutedTagOf(item, ids.get(item))]));
    if (prehide.size > 0) {
      const muted = items.filter((item) => this.isMutedNow(item));
      const mutedRkeys = new Set(muted.map((item) => this.postIdForItem(item)));
      for (const item of [...prehide]) {
        const headUri = this._prehiddenSelfReplies.get(this.postUriForItem(item));
        if (!tags.get(item) && mutedRkeys.has(rkeyOfUri(headUri))) prehide.delete(item);
      }
    }
    homeMutes.hasMarks = true;
    items.forEach((item) => item.classList.toggle(MUTED_CLASS, Boolean(tags.get(item))));
    this.updateMutedLines(items);
    if (this.name !== 'feed') return;
    // Those that an unrolled thread shows already aren't hidden for their topic
    const isCounted = (item) =>
      tags.get(item) &&
      passesByItem.get(item) &&
      !prehide.has(item) &&
      !item.classList.contains('unrolled-duplicate');
    updateCollapsedLines(homeMutes.collapses ? this.collapsedLines(items, isCounted) : []);
    const counted = this.shownOf(items.filter(isCounted));
    this._mutedCount = homeMutes.collapses ? 0 : counted.length;
    this.showMutedCount();
    this.countMutedPosts(
      counted
        .filter((item) => this.isMutedNow(item))
        .map((item) => ({ id: ids.get(item), topicId: tags.get(item).topicId }))
    );
  }

  /**
   * The lines to show in place of collapsed posts: one for a group that is muted whole, in the row of
   * the first post it stands for, else one for each muted post.
   * @param {Element[]} items all top-level items
   * @param {(item: Element) => boolean} isCounted whether only its topic hides a muted post
   * @returns {object[]} for `updateCollapsedLines`
   */
  collapsedLines(items, isCounted) {
    const lineOf = (item, posts) => {
      const row = rowOfItem(item);
      const ids = posts.map((post) => this.muteIdOfItem(post));
      return {
        row,
        id: this.muteIdOfItem(item),
        tag: this.isMutedNow(item),
        author: this.getAuthorHandle(item),
        onShow: () => this.openCollapsedPosts(row, ids),
      };
    };
    return this.threadGroups(items).flatMap((group) => {
      const muted = group.filter((item) => this.isMutedNow(item));
      const collapsed = muted.filter(isCounted);
      if (collapsed.length === 0) return [];
      if (muted.length === group.length) return [lineOf(collapsed[0], group)];
      return collapsed.map((item) => lineOf(item, [item]));
    });
  }

  /**
   * Open collapsed posts, until the page reloads, and select the one in the line's row.
   * @param {Element} row the row of the line, which stays where it is on the screen
   * @param {string[]} ids
   */
  openCollapsedPosts(row, ids) {
    const { top } = row.getBoundingClientRect();
    ids.forEach((id) => homeMutes.opened.add(id));
    if (this.items.length === 0) {
      // The post that was selected when the last ones were collapsed still has the marks for it
      $(`${this.selector}.item-selection-active`).each((i, item) => this.applyItemStyle(item, false));
      this._index = null;
    }
    this.applyMutes({ keepPlace: false });
    scrollBackTo(row, top);
    this.replyIndex = null;
    const index = $(this.items)
      .get()
      .findIndex((item) => row.contains(item));
    this.setIndex(index, false, false);
    this.updatePostCounters();
  }

  /** Bring the counters that posts have in their corners up to date (`updateInfoIndicator`). */
  updatePostCounters() {
    const items = $(this.items).not('.filtered').get();
    items.forEach((item, i) => {
      const numbers = item.querySelectorAll('.item-banner > strong');
      if (numbers.length !== 2) return;
      numbers[0].textContent = i + 1;
      numbers[1].textContent = items.length;
    });
  }

  /** Give the muted posts among these that are shown their line, and remove any other one's. */
  updateMutedLines(items) {
    const lines = items.map((item) => {
      const tag = this.isMutedNow(item) ? null : this.mutedTagOf(item);
      const header = tag && this.ownPostHeader(item).header;
      return { item, tag, place: header && { ...badgePlaceAbove(header), header } };
    });
    for (const { item, tag, place } of lines) {
      if (tag) placeMutedLine(item, place, tag);
      else removeMutedLine(item);
    }
  }

  showMutedCount() {
    if (this.name !== 'feed') return;
    updateMutedCount(this.statusBarCenter?.[0], {
      count: this._mutedCount,
      revealed: homeMutes.revealed,
      onToggle: this.toggleMutedPosts,
    });
  }

  /** Show the muted posts in place, or hide them again. */
  toggleMutedPosts() {
    this.updateMutes({ settle: false });
    homeMutes.revealed = !homeMutes.revealed && homeMutes.tags.size > 0;
    // At the very top, the posts that show above the first one would be off the screen
    this.applyMutes({ keepPlace: window.scrollY > 0 });
    announceToScreenReader(
      homeMutes.revealed ? 'Posts in muted topics are shown' : 'Posts in muted topics are hidden'
    );
  }

  onItemsRedrawn(changed) {
    if (!this.mutesTopicPosts || !this.isActive()) return;
    // A load handles those it hasn't processed
    const items = changed.filter(
      (item) =>
        item.hasAttribute(constants.PROCESSED_ITEM_ATTR) &&
        item.closest(constants.HOME_SCREEN_SELECTOR) &&
        !item.parentElement.closest('.item')
    );
    const isUnknown = (item) => {
      const post = postOfHref(this.ownPostTime(item)?.getAttribute('href'));
      return Boolean(post) && !homeMutes.known.has(muteIdOf(post));
    };
    const isWrong = (item) => {
      if (item.classList.contains(MUTED_CLASS) !== Boolean(this.mutedTagOf(item))) return true;
      const collapsedId = collapsedIdIn(rowOfItem(item));
      if (collapsedId && collapsedId !== this.muteIdOfItem(item)) return true;
      return Boolean(this.isMutedNow(item)) && !item.classList.contains('filtered');
    };
    const hasChanged =
      items.some((item) => isUnknown(item) || isWrong(item)) && this.updateMutes({ settle: false });
    // Never without a cause: a filter run changes posts, which leads back here
    if (hasChanged || items.some(isWrong)) this.applyMutes();
    else if (homeMutes.revealed || homeMutes.collapses) this.updateMutedLines(items);
  }

  /** A feed of nothing but collapsed posts isn't empty: their lines show. */
  updateEmptyMessage() {
    const hasLines =
      homeMutes.collapses && this.name === 'feed' && collapsedRows().some((row) => !isHidden(row));
    if (!hasLines || this.items.length > 0) {
      super.updateEmptyMessage();
      return;
    }
    this.hideMessage();
    this.hideFixedSidecarPanel();
    this.clearFixedSidecarPanel();
  }

  emptyMessage() {
    const { tags, revealed, collapses } = homeMutes;
    if (tags.size === 0 || revealed || collapses) return super.emptyMessage();
    const items = this.shownHomeItems();
    const areAllMuted = items.length > 0 && items.every((item) => this.mutedTagOf(item));
    if (!areAllMuted) return super.emptyMessage();
    return { title: 'Every post here is in a muted topic.', body: '' };
  }

  /** A post to go back to that is hidden for its topic: the next one that is shown instead. */
  jumpToPost(postId, skipScroll = false) {
    if (super.jumpToPost(postId, skipScroll)) return true;
    if (homeMutes.tags.size === 0 || this.name !== 'feed') return false;
    const target = this.shownHomeItems().find(
      (item) => this.postIdForItem(item) === postId && this.isMutedNow(item)
    );
    if (!target) return false;
    const next = $(this.items)
      .get()
      .find((item) => target.compareDocumentPosition(item) & target.DOCUMENT_POSITION_FOLLOWING);
    return next ? super.jumpToPost(this.postIdForItem(next), skipScroll) : false;
  }

  filterItems() {
    const perfEnd = this.perfStart('filterItems');
    const hideRead = this.state.feedHideRead;
    $('#filterIndicatorImage').attr('src', this.INDICATOR_IMAGES.filter[+hideRead]);
    $('#filterIndicator').attr(
      'title',
      `show all or unread (currently ${hideRead ? 'unread' : 'all'})`
    );

    // Clear all highlights before re-filtering
    this.clearAllHighlights();

    // Filter all items directly (more robust than relying on .thread wrappers)
    // Only filter top-level items, not embedded/quoted posts (which are nested inside another .item)
    const allItems = $('.item').filter((i, item) => {
      // Skip items that are nested inside another .item (embedded/quoted posts)
      return $(item).parents('.item').length === 0;
    });
    const passesByItem = new Map();
    allItems.each((i, item) => {
      passesByItem.set(item, this.passesFilters(item));
    });
    // Self-replies an earlier item's unrolled thread will show (selfReplyPrehide.js), as if
    // nothing was muted: a thread hidden for its topic takes its replies along
    const prehide = this.selfRepliesToPrehideNow(allItems.get(), passesByItem);
    if (homeMutes.tags.size > 0) this.markMutedItems(allItems.get(), passesByItem, prehide);
    else if (homeMutes.hasMarks) this.clearMuteMarks();
    allItems.each((i, item) => {
      const prehidden = prehide.has(item);
      item.classList.toggle(SELF_REPLY_PREHIDDEN_CLASS, prehidden);
      if (passesByItem.get(item) && !prehidden && !this.isMutedNow(item)) {
        $(item).removeClass('filtered');
        this.highlightFilterMatches(item);
      } else {
        $(item).addClass('filtered');
      }
    });
    // Now filter threads based on whether they have any visible items
    const parent = $(this.selector).first().closest('.thread').parent();
    const unseenThreads = parent.find('.thread');
    $(unseenThreads).map((i, thread) => {

      if (this.filterThread(thread)) {
        $(thread).removeClass('filtered');
      } else {
        $(thread).addClass('filtered');
      }
    });

    // Show reply context (previous post) for unread replies
    // But only when no text filter is active and feedHideRead is off
    // Otherwise non-matching or read posts would appear
    if (!this.state.filter && !this.state.feedHideRead) {
      $(unseenThreads).map((i, thread) => {
        $(thread)
          .find('.item')
          .each((i, item) => {
            const offset = parseInt($(item).data('bsky-navigator-thread-offset'));
            if (
              offset > 0 &&
              $(item).hasClass('item-unread') &&
              this.config.get('showReplyContext')
            ) {
              const index = parseInt($(thread).attr('data-bsky-navigator-thread-index'));
              const prev = $(
                `div[data-bsky-navigator-thread-index="${index}"] div[data-bsky-navigator-thread-offset="${offset - 1}"]`
              )
                .not(`.${SELF_REPLY_PREHIDDEN_CLASS}`)
                .filter((i, el) => !this.isMutedNow(el));
              $(prev).removeClass('filtered');
              $(prev).closest('.thread').removeClass('filtered');
            }
          });
      });
    }

    // Hide "View full thread" rows whose thread no longer visibly continues around them
    if (parent[0]) this.updateViewFullThreadRows(parent[0]);

    this.refreshItems();
    // Update info indicator to reflect filtered counts
    this.updateInfoIndicator();

    // Rebuild this.items to include newly visible items (after filter cleared)
    // Filter out stale React elements that are disconnected or hidden
    // Explicitly exclude .filtered items (CSS display:none may not be applied yet for :visible check)
    // setItems() keeps _index on the selected post as items drop in/out above it
    const oldSelected = this.selectedItem[0];
    const wasSelectedRead = $(oldSelected).hasClass('item-read');
    const newItems = $(this.selector).filter(':visible').not('.filtered').filter((i, item) => {
      // Exclude stale React elements - check both isConnected and offsetParent
      if (!item.isConnected || item.offsetParent === null) return false;
      const $item = $(item);
      if ($item.parents(this.selector).length > 0) return false;
      // Accept items with data-testid, aria-label="Post by ...", or post UI elements
      const testId = $item.attr('data-testid') || '';
      const ariaLabel = $item.attr('aria-label') || '';
      const hasPostUI = $item.find('[data-testid="postText"], [data-testid="likeBtn"]').length > 0;
      if (!testId.startsWith('feedItem-by-') &&
          !testId.startsWith('postThreadItem-by-') &&
          !ariaLabel.startsWith('Post by ') &&
          !hasPostUI) return false;
      return true;
    });
    this.setItems(newItems);
    this.updateInfoIndicator();

    // Force rebuild feed map to reflect filter changes
    this.updateScrollPosition(true);
    // Only move the selection when the previously selected post was filtered out (or gone);
    // a read watched post that stayed visible keeps it
    const selectionSurvived = oldSelected?.isConnected && !$(oldSelected).hasClass('filtered');
    // One hidden for its topic leaves the page where it is
    const isSelectedMuted = oldSelected && this.isMutedNow(oldSelected);
    if (hideRead && wasSelectedRead && !selectionSurvived && !isSelectedMuted) {
      const selected = this.selectedItem;
      if (selected[0] !== oldSelected && selected.length && !selected.hasClass('item-read')) {
        // The read post was filtered out and setItems() already moved the selection to
        // the next surviving (unread) post - bring it into view like a jump would.
        // (jumpToNextUnseenItem() searches from index + 1, so it would skip it.)
        this._expandPromise = this.expandItem(selected);
        this.updateItems();
      } else {
        this.jumpToNextUnseenItem();
      }
    }
    this.warnIfVirtualizedList();
    perfEnd();
  }

  /**
   * Say once when bsky.app's virtualized feed list (its beta channel) is rendering anyway: the
   * user allowed it, or bsky.app changed so the override in bskyFeatureOverride.js no longer
   * turns it off. A console warning once per page load, a toast once per browser session.
   *
   * When the script turned it off but ran too late for that to take effect (a script manager
   * that injects after the page has started, seen on Android), the page is reloaded first, once
   * per session and only soon after it loaded: the script usually runs in time on a reload.
   */
  warnIfVirtualizedList() {
    if (virtualizedListWarned || !virtualizedListActive(document)) return;
    virtualizedListWarned = true;
    const allowed = this.config.get('allowBskyListVirtualization') === true;
    const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    const override = pageWindow.__bskyNavFeatureOverride;
    // A reload helps only when the override ran late (or can't be seen from here)
    const ranInTime = Boolean(override && override.inTime === true);
    if (!allowed && !ranInTime && reloadOnceForVirtualizedList()) {
      console.warn(
        '[BskyNav] bsky.app is rendering its virtualized feed list although the script turns it' +
          ' off: the script ran too late on this load. Reloading once.',
        override
      );
      return;
    }
    console.warn(
      '[BskyNav] bsky.app is rendering its virtualized feed list (its beta channel)' +
        (allowed
          ? ', which "Allow Bluesky\'s virtualized feed" leaves on.'
          : ' although the script turns it off; the script may have run too late, or bsky.app' +
            ' may have changed how it is enabled.') +
        ' Some navigation features may not work.',
      override
    );
    try {
      if (window.sessionStorage.getItem(VIRTUALIZED_WARNING_KEY)) return;
      window.sessionStorage.setItem(VIRTUALIZED_WARNING_KEY, '1');
    } catch {
      // no sessionStorage: show it once per page load
    }
    const toast = document.createElement('div');
    toast.className = `bsky-nav-status-toast bsky-nav-status-toast-warning ${VIRTUALIZED_WARNING_CLASS}`;
    toast.setAttribute('role', 'status');
    toast.textContent =
      "Bluesky's virtualized feed (a beta feature) is on: it renders only the posts near the " +
      'screen, so some navigation features may not work.';
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), VIRTUALIZED_WARNING_MS);
  }

  sortItems() {
    const perfEnd = this.perfStart('sortItems');
    const reversed = this.state.feedSortReverse;
    $('#sortIndicatorImage').attr('src', this.INDICATOR_IMAGES.sort[+reversed]);
    $('#sortIndicator').attr(
      'title',
      `change sort order (currently ${reversed ? 'forward' : 'reverse'} chronological)`
    );

    const parent = $(this.selector).closest('.thread').first().parent();
    const parentEl = parent[0];
    if (!parentEl) {
      perfEnd();
      return;
    }

    // Sort by stable sort-index (set once when item first appears, never changes), and
    // keep each "View full thread" row right after the root post of its thread
    const { posts, vfts } = this.collectFeedRows(parentEl);
    const newItems = orderFeedRows(posts, vfts, reversed).order.map((row) => row.node);

    // Lay the threads out as one block in sorted order, starting where the first thread
    // already is, and move only the nodes that are out of place. Moving a node resets the
    // inner scroll of a post capped by "Fit posts to screen", and Bluesky's own list
    // children (a zero-height header before the posts, the end-of-list marker and loader
    // after them) must keep their places: with the end marker above the first post,
    // Bluesky keeps loading pages while the feed is scrolled to the top. "View full
    // thread" rows whose root post is gone are not part of the block (and stay hidden).
    if (newItems.length) {
      const placed = new Set(newItems);
      let ref = [...parentEl.children].find((child) => placed.has(child));
      for (const node of newItems) {
        if (node === ref) {
          ref = ref.nextSibling;
        } else {
          parentEl.insertBefore(node, ref);
        }
      }
    }
    this.updateViewFullThreadRows(parentEl);
    perfEnd();
  }

  /**
   * Show a "View full thread" row only where it connects two visible posts of its thread
   * (its root and the next post); hide it when either is filtered (rules, search,
   * hide-read), when it has no root post row, or when it is out of place.
   */
  updateViewFullThreadRows(parentEl) {
    const { rows, vfts } = this.collectFeedRows(parentEl);
    if (!vfts.length) return;
    const hide = viewFullThreadRowsToHide(rows);
    for (const row of vfts) {
      row.node.classList.toggle(VFT_HIDDEN_CLASS, hide.has(row));
    }
  }

  updateInfoIndicator() {
    super.updateInfoIndicator();
    // Use requestAnimationFrame to ensure DOM is fully rendered before updating feed map
    requestAnimationFrame(() => {
      this.updateScrollPosition();
    });
    this.updateBreadcrumb();
  }

  updateBreadcrumb() {
    // Create breadcrumb container if it doesn't exist
    let breadcrumb = $('#bsky-navigator-breadcrumb');
    if (!breadcrumb.length) {
      breadcrumb = $(`<nav id="bsky-navigator-breadcrumb" class="breadcrumb" aria-label="Current location"></nav>`);
      $('.toolbar-row').append(breadcrumb);
    }

    if (!this.selectedItem || !this.items.length) {
      breadcrumb.empty();
      return;
    }

    const parts = [];

    // Feed name from current tab
    const activeTab = $('div[role="tablist"] [aria-selected="true"]').text().trim();
    if (activeTab) {
      parts.push({ label: activeTab, type: 'feed' });
    } else {
      parts.push({ label: 'Feed', type: 'feed' });
    }

    // Author
    const handle = this.handleFromItem(this.selectedItem);
    const displayName = this.displayNameFromItem(this.selectedItem);
    if (handle) {
      parts.push({ label: displayName || `@${handle}`, type: 'author', handle });
    }

    // Thread/reply position
    if (this.threadIndex != null && this.unrolledReplies.length > 0) {
      parts.push({ label: `Post ${this.threadIndex + 1}/${this.unrolledReplies.length + 1}`, type: 'position' });
    } else if (this.replyIndex != null) {
      // Counts the current sidecar level, in the fixed panel or inline
      const replyCount = this.getSidecarReplies().length;
      parts.push({ label: `Reply ${this.replyIndex + 1}/${replyCount}`, type: 'reply' });
    }

    // Build breadcrumb HTML
    const html = parts.map((part, i) => {
      const isLast = i === parts.length - 1;
      let content = '';

      if (part.type === 'author' && part.handle) {
        content = `<a href="/profile/${this.escapeHtml(part.handle)}" class="breadcrumb-link">${this.escapeHtml(part.label)}</a>`;
      } else {
        content = `<span class="breadcrumb-text">${this.escapeHtml(part.label)}</span>`;
      }

      if (!isLast) {
        content += '<span class="breadcrumb-separator" aria-hidden="true">›</span>';
      }

      return `<span class="breadcrumb-item">${content}</span>`;
    }).join('');

    breadcrumb.html(html);
  }

  escapeHtml(text) {
    return utils.escapeHtml(text);
  }

  updateScrollPosition(forceRebuild = false) {
    // Use instance reference instead of global selector to avoid finding stale elements
    const indicator = this.feedMap;
    if (!indicator || !indicator.length) return;

    // Use this.items which is properly filtered by loadItems()
    // This ensures we only show items from the current feed
    const allItems = this.items.toArray ? this.items.toArray() : Array.from(this.items);

    // Build list of non-filtered items to display
    let displayItems = [];
    let displayIndices = [];
    allItems.forEach((item, i) => {
      if (!$(item).hasClass('filtered')) {
        // Double-check: exclude "View full thread" placeholders that may have slipped through
        // Accept items with data-testid, aria-label="Post by ...", or post UI elements
        // (saved/bookmarks page items lack testid but contain postText/likeBtn)
        const $item = $(item);
        const testId = $item.attr('data-testid') || '';
        const ariaLabel = $item.attr('aria-label') || '';
        const hasPostUI = $item.find('[data-testid="postText"], [data-testid="likeBtn"]').length > 0;
        if (!testId.startsWith('feedItem-by-') &&
            !testId.startsWith('postThreadItem-by-') &&
            !ariaLabel.startsWith('Post by ') &&
            !hasPostUI) {
          return; // Skip non-post items
        }
        displayItems.push(item);
        displayIndices.push(i);
      }
    });

    // If no items to display, show empty state
    if (!displayItems.length) {
      indicator.find('.feed-map-segment').remove();
      indicator.find('.feed-map-viewport-indicator').remove();
      // Add empty state message if not already present
      if (!indicator.find('.feed-map-empty').length) {
        indicator.append('<div class="feed-map-empty">No results</div>');
      }
      // Show main container (may have been hidden when fewer items than zoom window)
      if (this.feedMapContainer) {
        this.feedMapContainer.show();
      }
      // Hide feed map zoom and related elements
      if (this.feedMapZoomContainer) {
        this.feedMapZoomContainer.hide();
      }
      if (this.feedMapConnector) {
        this.feedMapConnector.hide();
      }
      if (this.feedMapZoomHighlight) {
        this.feedMapZoomHighlight.hide();
      }
      return;
    }

    // Remove empty state message if present
    indicator.find('.feed-map-empty').remove();

    // Get style setting early to determine if zoom should be shown
    const indicatorStyle = this.config.get('feedMapStyle') || 'Advanced';
    const isAdvancedStyle = indicatorStyle === 'Advanced';

    // Only show zoom elements in Advanced mode (updateFeedMapZoom will hide if not needed)
    if (isAdvancedStyle) {
      if (this.feedMapZoomContainer) {
        this.feedMapZoomContainer.show();
      }
      if (this.feedMapConnector) {
        this.feedMapConnector.show();
      }
      if (this.feedMapZoomHighlight) {
        this.feedMapZoomHighlight.show();
      }
    } else {
      // Hide zoom elements in Basic mode
      if (this.feedMapZoomContainer) {
        this.feedMapZoomContainer.hide();
      }
      if (this.feedMapConnector) {
        this.feedMapConnector.hide();
      }
      if (this.feedMapZoomHighlight) {
        this.feedMapZoomHighlight.hide();
      }
    }

    // Store display items for click handler and tooltips
    this._displayItems = displayItems;

    const total = displayItems.length;
    // Find the current item's position in displayItems by element comparison
    // (this.index is into this.items, which may differ from displayItems due to filtering)
    const selectedElement = this.items[this.index];
    const currentDisplayIndex = displayItems.indexOf(selectedElement);

    // Create or update segments
    let segments = indicator.find('.feed-map-segment');
    if (segments.length !== total) {
      // Skip rebuild while loading to prevent visual jumping (unless forced, e.g., by filtering)
      if (!forceRebuild && (this.loading || this.loadingNew)) {
        return;
      }

      // Rebuild segments
      indicator.find('.feed-map-segment').remove();
      indicator.find('.feed-map-viewport-indicator').remove();

      for (let i = 0; i < total; i++) {
        const segment = $('<div class="feed-map-segment"></div>');
        // Store display index (position in _displayItems) for tooltip handler
        segment.attr('data-index', i);
        indicator.append(segment);
      }

      // Add viewport indicator
      indicator.append('<div class="feed-map-viewport-indicator"></div>');
      segments = indicator.find('.feed-map-segment');
    }

    // Get heatmap settings (style already determined above)
    const heatmapMode = isAdvancedStyle ? (this.config.get('feedMapHeatmap') || 'None') : 'None';
    const iconsValue = this.config.get('feedMapIcons');
    const showIcons = isAdvancedStyle ? (iconsValue === true || iconsValue === 'true' || iconsValue === undefined) : false;
    const showAvatars = isAdvancedStyle ? (this.config.get('feedMapAvatars') !== false) : false;
    const avatarScale = this.config.get('feedMapAvatarScale') ?? 100;
    const showTimestamps = isAdvancedStyle ? (this.config.get('feedMapTimestamps') !== false) : false;
    const showHandles = isAdvancedStyle ? (this.config.get('feedMapHandles') !== false) : false;
    const showRuleColors = isAdvancedStyle && this.config.get('ruleColorCoding');

    // Calculate engagement data for ALL items (indexed by actual item index for feed map zoom)
    let engagementData = [];

    if (isAdvancedStyle && (heatmapMode !== 'None' || showIcons || showAvatars || showHandles)) {
      engagementData = this.getPostEngagementBatch(allItems).map((engagement) => {
        const score = heatmapMode !== 'None' ? this.calculateEngagementScore(engagement, heatmapMode) : 0;
        return { engagement, score };
      });
    }
    // Rank heat only among displayed items (excludes unrolled thread duplicates).
    // This prevents heatmap colors from shifting when viewing unrolled threads.
    const heatLevelOf = this.buildFeedMapHeatLevels(heatmapMode, engagementData, displayIndices);

    // The heat legend shows only while heat colors are on
    if (this.feedMapWrapper) {
      this.feedMapWrapper.toggleClass('feed-map-has-heat', isAdvancedStyle && heatmapMode !== 'None');
    }

    // Where the posts that are new since the user last looked end
    this.updateNewPostsBoundary(allItems, displayItems, displayIndices);

    // Update segment states
    segments.each((i, segment) => {
      const $segment = $(segment);
      $segment.empty(); // Clear previous content before updating
      const item = displayItems[i];
      const actualIndex = displayIndices[i]; // Map back to actual item index for engagementData

      // Store item reference on segment for tooltip handler
      $segment.data('item', item || null);

      // Skip if item doesn't exist or is no longer in DOM (virtualized away)
      if (!item || !document.contains(item)) {
        $segment.addClass('feed-map-segment-virtualized');
        return;
      }
      $segment.removeClass('feed-map-segment-virtualized');

      const isRead = $(item).hasClass('item-read');
      const isCurrent = i === currentDisplayIndex;

      // Remove all state classes
      $segment.removeClass(
        'feed-map-segment-read feed-map-segment-current feed-map-segment-ratioed ' + HEAT_CLASSES
      );

      // Clear existing icon and progress bar
      $segment.find('.feed-map-segment-icon, .feed-map-segment-progress').remove();

      // Apply read state first (can be combined with current)
      if (isRead) {
        $segment.addClass('feed-map-segment-read');
      }

      // Apply current selection (outline indicator - independent of background color)
      if (isCurrent) {
        $segment.addClass('feed-map-segment-current');
      }

      // Apply background color: ratioed takes precedence, then heatmap
      // These are applied independently of current selection
      if (engagementData[actualIndex]?.engagement?.isRatioed) {
        $segment.addClass('feed-map-segment-ratioed');
      } else if (heatmapMode !== 'None' && engagementData[actualIndex]) {
        const heatLevel = heatLevelOf(engagementData[actualIndex].score);
        if (heatLevel > 0) {
          $segment.addClass(`feed-map-segment-heat-${heatLevel}`);
        }
      }

      // Add content icon if enabled
      if (showIcons && engagementData[actualIndex]?.engagement) {
        const icon = this.getContentIcon(engagementData[actualIndex].engagement);
        if (icon) {
          $segment.append(`<span class="feed-map-segment-icon">${icon}</span>`);
        }
      }

      // Add thread progress bar for unrolled threads (only in Advanced mode)
      if (isAdvancedStyle && engagementData[actualIndex]?.engagement?.unrolledCount > 0) {
        const unrolledCount = engagementData[actualIndex].engagement.unrolledCount;
        const totalPosts = unrolledCount + 1; // main post + replies
        // For current item, determine which posts have been visited based on threadIndex
        const currentThreadIndex = isCurrent && this.threadIndex != null ? this.threadIndex : -1;
        // Build segments for each post in thread
        let segmentsHtml = '';
        for (let i = 0; i < totalPosts; i++) {
          const isVisited = i <= currentThreadIndex;
          const segmentClass = isVisited ? 'feed-map-thread-segment feed-map-thread-segment-visited' : 'feed-map-thread-segment';
          segmentsHtml += `<div class="${segmentClass}"></div>`;
        }
        $segment.append(`<div class="feed-map-segment-progress" data-total="${totalPosts}">${segmentsHtml}</div>`);
      }
    });

    // Hide icons if segments are too narrow (main indicator only, zoom always shows icons)
    if (showIcons && total > 0) {
      const indicatorWidth = indicator.width();
      // Only update icon visibility if we have a valid width (can be 0 during DOM updates)
      if (indicatorWidth > 0) {
        const segmentWidth = indicatorWidth / total;
        // Hide icons if segments are narrower than 16px - icons need more space to be readable
        if (segmentWidth < 16) {
          indicator.css('--feed-map-icon-display', 'none');
        } else {
          indicator.css('--feed-map-icon-display', 'flex');
        }
      }
    }

    // Update viewport indicator position
    this.updateViewportIndicator(indicator, displayItems);

    // New-posts divider on the main map
    this.renderNewPostsDivider(indicator, total);

    // Update feed map zoom if present and in Advanced mode
    if (this.feedMapZoom && isAdvancedStyle) {
      this.updateFeedMapZoom(currentDisplayIndex, engagementData, heatmapMode, showIcons, showAvatars, avatarScale, showTimestamps, showHandles, showRuleColors, heatLevelOf, total, displayItems, displayIndices);
    }

    // Update date labels
    this.updateFeedMapLabels();

    // Update accessibility attributes (use display position for filtered view)
    const position = currentDisplayIndex >= 0 ? currentDisplayIndex + 1 : 0;
    const percentage = total > 0 ? Math.round((position / total) * 100) : 0;
    indicator.attr('aria-valuenow', percentage);
    indicator.attr('title', `${position} of ${total} items (${percentage}%)`);
  }

  updateFeedMapLabels() {
    if (!this.feedMapLabelStart || !this.feedMapLabelEnd) return;
    if (!this.items.length) return;

    // Get timestamps from first and last items
    const firstItem = this.items[0];
    const lastItem = this.items[this.items.length - 1];

    let firstTimestamp = this.getTimestampForItem(firstItem);
    let lastTimestamp = this.getTimestampForItem(lastItem);

    // Swap based on sort order - reverse chronological (default) shows newer first
    const reversed = this.state.feedSortReverse;
    if (firstTimestamp && lastTimestamp) {
      const shouldSwap = reversed
        ? firstTimestamp > lastTimestamp  // Reverse: older should be first (left)
        : firstTimestamp < lastTimestamp; // Forward: newer should be first (left)
      if (shouldSwap) {
        [firstTimestamp, lastTimestamp] = [lastTimestamp, firstTimestamp];
      }
    }

    // Format as compact date/time (e.g., "Dec 4 2:30p" or "11/28 9:15a")
    const formatCompact = (date) => {
      if (!date) return '';
      const now = new Date();
      const isToday = date.toDateString() === now.toDateString();
      const isThisYear = date.getFullYear() === now.getFullYear();

      if (isToday) {
        return format(date, 'h:mma').toLowerCase();
      } else if (isThisYear) {
        return format(date, 'M/d h:mma').toLowerCase();
      } else {
        return format(date, 'M/d/yy h:mma').toLowerCase();
      }
    };

    this.feedMapLabelStart.text(formatCompact(firstTimestamp));
    this.feedMapLabelEnd.text(formatCompact(lastTimestamp));
  }

  /**
   * Extract engagement metrics from a post element
   */
  getPostEngagement(item, ctx = null) {
    if (!item) return null;

    const $item = $(item);

    // Extract counts from button aria-labels or text content
    const getCount = (selector) => {
      const btn = $item.find(selector);
      if (!btn.length) {
        // Also try looking in parent thread container
        const threadBtn = $item.closest('.thread').find(selector);
        if (threadBtn.length) {
          const label = threadBtn.attr('aria-label') || '';
          const match = label.match(/(\d+(?:,\d+)*(?:\.\d+)?[KMB]?)/i);
          if (match) return this.parseCount(match[1]);
          return this.parseCount(threadBtn.text().trim()) || 0;
        }
        return 0;
      }
      // Try aria-label first (e.g., "5 likes" or "Like (5 likes)")
      const label = btn.attr('aria-label') || '';
      const match = label.match(/(\d+(?:,\d+)*(?:\.\d+)?[KMB]?)/i);
      if (match) {
        return this.parseCount(match[1]);
      }
      // Try text content
      const text = btn.text().trim();
      return this.parseCount(text) || 0;
    };

    const likes = getCount('button[data-testid="likeBtn"]');
    const reposts = getCount('button[data-testid="repostBtn"]');
    const replies = getCount('button[data-testid="replyBtn"]');

    // Get post timestamp for time-based calculations
    const timestamp = this.getTimestampForItem(item);
    const hoursOld = timestamp ? (Date.now() - timestamp.getTime()) / (1000 * 60 * 60) : 1;

    // Detect content type - use cache to avoid flaky detection for off-screen posts
    const postId = this.postIdForItem($item);
    // For reposts, content is in the .thread container, so search both $item and $thread
    const $thread = $item.closest('.thread');
    const $searchScope = $thread.length ? $thread : $item;
    let hasImage = $searchScope.find('img[src*="feed_thumbnail"], img[src*="feed_fullsize"]').length > 0;
    // Video detection: check for video element, video testid, play button (for YouTube embeds), or video thumbnail
    let hasVideo = $searchScope.find('video, div[data-testid*="video"], button[aria-label="Play Video"], [data-testid="videoPlayer"], img[src*="video.bsky"]').length > 0;
    const hasEmbed = $searchScope.find('div[data-testid="contentHider-embed"]').length > 0;

    // Fallback: check for any image with 'video' in URL
    if (!hasVideo) {
      $searchScope.find('img').each((i, img) => {
        if (img.src && img.src.includes('video')) {
          hasVideo = true;
          return false; // break
        }
      });
    }

    // Use cache: once media is detected, remember it (media elements may not exist when off-screen)
    if (postId && this.mediaCache) {
      const cached = this.mediaCache[postId];
      if (cached) {
        // Use cached values, but allow upgrading from false to true
        hasImage = hasImage || cached.hasImage;
        hasVideo = hasVideo || cached.hasVideo;
      }
      // Update cache if we detected media
      if (hasImage || hasVideo) {
        this.mediaCache[postId] = { hasImage, hasVideo };
      }
    }

    // Detect post type
    // Look for "Reposted by" indicator - avoid matching repost button (data-testid="repostBtn")
    const isRepost = $item.closest('.thread').find('svg[aria-label*="Reposted"]').length > 0 ||
                     $item.closest('.thread').find('a[aria-label*="Reposted by"]').length > 0;
    const isReply = $item.find('div[data-testid*="replyLine"]').length > 0 ||
                    $item.closest('.thread').find('a[href*="/post/"][aria-label*="Reply"]').length > 0;

    // Detect self-thread: author posted and replied to themselves
    // Detection methods:
    // 1. Cache from previous API calls (selfThreadCache)
    // 2. DOM evidence of previous unrolling (.unrolled-replies element)
    // 3. Bluesky DOM: thread line going down (r-lchren with margin-top) + same author next
    // $thread already declared above for media detection
    let isSelfThread = false;
    // postId already declared above for media cache

    // Check cache first (populated when thread is selected and API returns)
    if (postId && this.selfThreadCache && this.selfThreadCache[postId]) {
      isSelfThread = true;
    }

    // Check if thread was previously unrolled (has .unrolled-replies div)
    // Also count the number of unrolled replies for progress tracking
    let unrolledCount = 0;
    if (!isSelfThread) {
      const unrolledInItem = $item.find('.unrolled-replies');
      const unrolledInThread = $thread.length ? $thread.find('.unrolled-replies') : $();
      if (unrolledInItem.length > 0 || unrolledInThread.length > 0) {
        isSelfThread = true;
        // Count unrolled replies (total posts = replies + 1 for main post)
        const unrolledReplies = (unrolledInItem.length > 0 ? unrolledInItem : unrolledInThread).find('.unrolled-reply');
        unrolledCount = unrolledReplies.length;
      } else {
        // Check globally - the unrolled-replies might be in a different DOM location
        // (document-wide query; computed once per feed map pass via ctx)
        const unrolledGlobal = this.getUnrolledGlobalInfo(ctx);
        if (unrolledGlobal.length > 0 && unrolledGlobal.postId === postId) {
          isSelfThread = true;
          unrolledCount = unrolledGlobal.replyCount;
        }
      }
    } else {
      // If isSelfThread was detected from cache, still count the unrolled replies if present
      const unrolledInItem = $item.find('.unrolled-replies');
      const unrolledInThread = $thread.length ? $thread.find('.unrolled-replies') : $();
      if (unrolledInItem.length > 0) {
        unrolledCount = unrolledInItem.find('.unrolled-reply').length;
      } else if (unrolledInThread.length > 0) {
        unrolledCount = unrolledInThread.find('.unrolled-reply').length;
      }
    }

    // DOM-based detection: check for thread line going down + same author in next item
    // r-lchren with margin-top indicates thread continues below
    if (!isSelfThread && !isReply && !isRepost) {
      const threadLineDown = $item.find('.r-lchren[style*="margin-top"]');
      if (threadLineDown.length > 0) {
        // This post has a thread line going down - check if next sibling is same author
        const author = this.handleFromItem($item);
        // Find the parent container and get next sibling feed item
        const $container = $item.parent().parent(); // go up to thread container level
        const $nextContainer = $container.next();
        if ($nextContainer.length) {
          const $nextItem = $nextContainer.find('[data-testid^="feedItem-by-"]');
          if ($nextItem.length) {
            const nextAuthor = this.handleFromItem($nextItem);
            if (author && nextAuthor && author === nextAuthor) {
              isSelfThread = true;
            }
          }
        }
      }
    }

    // Detect ratioed posts: more replies than likes, with minimum engagement threshold
    const isRatioed = (replies > likes) && (likes + replies >= 10);

    // Extract avatar URL from the post's author avatar image
    const avatarImg = $item.find('div[data-testid="userAvatarImage"] img').first();
    const avatarUrl = avatarImg.length ? avatarImg.attr('src') : null;

    // Extract handle (with fallback to data-testid)
    let handle = this.handleFromItem($item);
    if (!handle) {
      const testId = $item.attr('data-testid') || '';
      const match = testId.match(/^feedItem-by-(.+)$/);
      if (match) {
        handle = match[1];
      }
    }

    // Get reposter profile from cache if this is a repost
    let reposterAvatarUrl = null;
    let reposterHandle = null;
    if (isRepost && postId && this.reposterProfileCache) {
      const reposterProfile = this.reposterProfileCache[postId];
      if (reposterProfile) {
        reposterAvatarUrl = reposterProfile.avatar;
        reposterHandle = reposterProfile.handle;
      }
    }

    return {
      likes,
      reposts,
      replies,
      total: likes + reposts + replies,
      hoursOld: Math.max(0.1, hoursOld), // Minimum 6 minutes to avoid division issues
      hasImage,
      hasVideo,
      hasEmbed,
      hasMedia: hasImage || hasVideo,
      isRepost,
      isReply,
      isSelfThread,
      isRatioed,
      avatarUrl,
      handle,
      reposterAvatarUrl,
      reposterHandle,
      unrolledCount, // Number of unrolled replies (0 if not unrolled)
    };
  }

  /**
   * Document-wide .unrolled-replies lookup used by getPostEngagement(). It doesn't
   * depend on the item, so a feed map pass computes it once (cached on ctx).
   */
  getUnrolledGlobalInfo(ctx = null) {
    if (ctx && ctx.unrolledGlobal) return ctx.unrolledGlobal;
    const unrolledGlobal = $('.unrolled-replies');
    const info = { length: unrolledGlobal.length, postId: null, replyCount: 0 };
    if (unrolledGlobal.length > 0) {
      const unrolledParent = unrolledGlobal.closest('[data-testid^="feedItem-by-"]');
      info.postId = unrolledParent.length ? this.postIdForItem(unrolledParent) : null;
      info.replyCount = unrolledGlobal.find('.unrolled-reply').length;
    }
    if (ctx) ctx.unrolledGlobal = info;
    return info;
  }

  /**
   * getPostEngagement() for every item, as needed by the feed map on each scroll
   * frame. Results are equal to calling getPostEngagement(item) per item, but the
   * per-pass work (document-wide .unrolled-replies query, item -> index map for repost
   * time estimates) is done once instead of per item.
   * @param {Element[]} items
   * @returns {Array<object|null>} engagement per item
   */
  getPostEngagementBatch(items) {
    const ctx = {};
    const itemIndexMap = new Map();
    const allItems = this.items || [];
    for (let i = 0; i < allItems.length; i++) {
      if (!itemIndexMap.has(allItems[i])) itemIndexMap.set(allItems[i], i);
    }
    this._itemIndexMap = itemIndexMap;
    try {
      return items.map((item) => this.getPostEngagement(item, ctx));
    } finally {
      this._itemIndexMap = null;
    }
  }

  /**
   * Parse count strings like "1.2K", "5M", etc.
   */
  parseCount(str) {
    if (!str) return 0;
    str = String(str).trim().replace(/,/g, '');
    const match = str.match(/^(\d+(?:\.\d+)?)\s*([KMB])?$/i);
    if (!match) return 0;
    let num = parseFloat(match[1]);
    const suffix = (match[2] || '').toUpperCase();
    if (suffix === 'K') num *= 1000;
    else if (suffix === 'M') num *= 1000000;
    else if (suffix === 'B') num *= 1000000000;
    return Math.round(num);
  }

  /**
   * Calculate engagement score based on heatmap mode
   */
  calculateEngagementScore(engagement, mode) {
    if (!engagement) return 0;

    switch (mode) {
      case 'Engagement Rate':
        // Engagement per hour - normalized for post age
        return engagement.total / engagement.hoursOld;
      case 'Raw Engagement':
        return engagement.total;
      case 'Weighted Engagement':
        // Replies worth more than reposts, reposts worth more than likes
        return (engagement.likes * 1 + engagement.reposts * 2 + engagement.replies * 3) / engagement.hoursOld;
      default:
        return 0;
    }
  }

  /**
   * Build the score -> heat level function for one feed map render, ranking
   * only the displayed items (see createHeatLevelFn() in feedMapUtils.js).
   * The result is also kept on this.feedMapHeatLevels so zoom panning
   * (updateFeedMapZoomDirect) colors segments on the same scale as the main map.
   *
   * @param {string} heatmapMode - feedMapHeatmap setting ('None' turns heat off)
   * @param {Array<{score: number}>} engagementData - Indexed by actual item index
   * @param {number[]} displayIndices - Actual item index of each displayed item
   * @returns {(score: number) => number} Heat level, 0 to HEAT_LEVELS
   */
  buildFeedMapHeatLevels(heatmapMode, engagementData, displayIndices) {
    const scores = heatmapMode !== 'None' ? displayIndices.map((i) => engagementData[i]?.score) : [];
    const heatLevelOf = createHeatLevelFn(scores);
    this.feedMapHeatLevels = { heatmapMode, heatLevelOf };
    return heatLevelOf;
  }

  /**
   * Key that identifies the feed being shown, for the new-posts anchors: the
   * page path plus the selected feed tab (Following, Discover, a profile's
   * Posts/Replies/Media tab, ...).
   */
  feedKeyForNewPosts() {
    const tab = $('div[role="tablist"] [aria-selected="true"]').first().text().trim();
    return `${window.location.pathname}|${tab}`;
  }

  /**
   * Stable ID for a feed item, for the new-posts anchors: the path of its post
   * link (/profile/<handle>/post/<rkey>), or null if it has none.
   */
  feedItemKey(item) {
    const url = this.urlForItem(item);
    return url ? url.replace(/^https:\/\/bsky\.app/, '') : null;
  }

  readFeedAnchors() {
    try {
      const parsed = JSON.parse(GM_getValue(FEED_ANCHORS_KEY, '{}'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  writeFeedAnchor(feedKey, postKey) {
    try {
      const anchors = this.readFeedAnchors();
      anchors[feedKey] = { post: postKey, at: Date.now() };
      const keys = Object.keys(anchors);
      if (keys.length > FEED_ANCHORS_MAX) {
        keys
          .sort((a, b) => (anchors[a]?.at || 0) - (anchors[b]?.at || 0))
          .slice(0, keys.length - FEED_ANCHORS_MAX)
          .forEach((k) => delete anchors[k]);
      }
      GM_setValue(FEED_ANCHORS_KEY, JSON.stringify(anchors));
    } catch (e) {
      console.warn('[bsky-navigator] Could not save feed anchor:', e);
    }
  }

  /**
   * Work out where the posts that are new since the user last looked at this
   * feed end, for the feed map's new-posts divider.
   *
   * "Last looked" has two sources, and the later one wins:
   * - Opening the feed: the newest post of this feed (by feed key) the last
   *   time it was shown, kept in GM storage under FEED_ANCHORS_KEY. The current
   *   newest post is written back right away, so the next visit compares
   *   against this one.
   * - Loading newer posts while on the feed (the "New posts" pill, u, or a
   *   Bluesky refresh): when a post that was never in this view appears as the
   *   newest one, the previous newest post becomes the anchor.
   * Read-state tracking is not involved.
   *
   * Sets this._newPosts = { boundaryItem, newItems: Set, newCount, index } or
   * null, and returns it.
   *
   * @param {Element[]} allItems - All feed items, in display order (filtered ones too)
   * @param {Element[]} displayItems - Items that get a map segment
   * @param {number[]} displayIndices - Index into allItems of each displayed item
   */
  updateNewPostsBoundary(allItems, displayItems, displayIndices) {
    if (
      this.config.get('feedMapNewPostsMarker') === false ||
      this._newPostsPaused ||
      !allItems.length
    ) {
      this._newPosts = null;
      return null;
    }
    const reversed = !!this.state.feedSortReverse;
    const allKeys = allItems.map((item) => this.feedItemKey(item));
    const feedKey = this.feedKeyForNewPosts();
    const newest = newestPostId(allKeys, reversed);

    if (this._newPostsView?.feedKey !== feedKey) {
      // A different feed (or the first render): start from the stored anchor
      const stored = this.readFeedAnchors()[feedKey];
      this._newPostsView = {
        feedKey,
        anchor: stored?.post || null,
        newest: null,
        known: new Set(),
      };
    }
    const view = this._newPostsView;
    if (newest && newest !== view.newest) {
      // Newer posts arrived on top of what this view already showed
      if (view.newest && !view.known.has(newest)) view.anchor = view.newest;
      view.newest = newest;
      this.writeFeedAnchor(feedKey, newest);
    }
    allKeys.forEach((k) => k && view.known.add(k));

    const boundary = findNewPostsBoundary(allKeys, displayIndices, view.anchor, reversed);
    if (!boundary) {
      this._newPosts = null;
      return null;
    }
    const newItems = reversed
      ? displayItems.slice(boundary.index)
      : displayItems.slice(0, boundary.index);
    this._newPosts = {
      index: boundary.index,
      newCount: boundary.newCount,
      boundaryItem: displayItems[boundary.index],
      newItems: new Set(newItems),
    };
    return this._newPosts;
  }

  /**
   * Draw (or remove) the new-posts divider on the main feed map.
   */
  renderNewPostsDivider(indicator, total) {
    let divider = indicator.children('.feed-map-new-divider');
    const newPosts = this._newPosts;
    if (!newPosts || !(total > 1)) {
      divider.remove();
      return;
    }
    if (!divider.length) {
      divider = $('<div class="feed-map-new-divider" aria-hidden="true"></div>');
      indicator.append(divider);
    }
    // Segments share the width equally; each one's 2px border-right is the gap
    // to the next, so the divider fills the gap before segment `index`
    divider.css('left', `calc(${(newPosts.index / total) * 100}% - 2px)`);
  }

  /**
   * Get icon/emoji for post content type
   */
  getContentIcon(engagement) {
    if (!engagement) return '';

    // Top icon: post type (self-thread, repost, reply to others, or single post)
    // Self-thread takes priority - showing content type is more informative than delivery method
    // Self-thread: author posted and replied to themselves (multiple posts, single author)
    // Reply: replying to another author
    let postTypeIcon;
    if (engagement.isSelfThread) {
      postTypeIcon = `<img src="${this.INDICATOR_IMAGES.contentThread}" alt="thread">`;
    } else if (engagement.isRepost) {
      postTypeIcon = `<img src="${this.INDICATOR_IMAGES.contentRepost}" alt="repost">`;
    } else if (engagement.isReply) {
      postTypeIcon = `<img src="${this.INDICATOR_IMAGES.contentReply}" alt="reply">`;
    } else {
      postTypeIcon = `<img src="${this.INDICATOR_IMAGES.contentPost}" alt="post">`;
    }

    // Bottom icon: media type (video, image, embed, or text-only)
    let mediaIcon;
    if (engagement.hasVideo) {
      mediaIcon = `<img src="${this.INDICATOR_IMAGES.contentVideo}" alt="video">`;
    } else if (engagement.hasImage) {
      mediaIcon = `<img src="${this.INDICATOR_IMAGES.contentImage}" alt="image">`;
    } else if (engagement.hasEmbed) {
      mediaIcon = `<img src="${this.INDICATOR_IMAGES.contentEmbed}" alt="embed">`;
    } else {
      mediaIcon = `<img src="${this.INDICATOR_IMAGES.contentText}" alt="text">`;
    }

    return `<span class="feed-map-icon-stack">${postTypeIcon}${mediaIcon}</span>`;
  }

  /**
   * Set up click handler for feed map to jump to posts
   */
  setupScrollIndicatorClick() {
    if (!this.feedMap) return;

    this.feedMap.css('cursor', 'pointer');

    // Prevent mousedown from causing visual changes
    this.feedMap.on('mousedown', (event) => {
      event.preventDefault();
    });

    this.feedMap.on('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const indicator = $(event.currentTarget);
      const indicatorWidth = indicator.width();
      const clickX = event.pageX - indicator.offset().left;

      // Use display items (actual DOM elements) for click handling
      const displayItems = this._displayItems || [];
      const total = displayItems.length || this.items.length;
      if (total === 0) return;

      const segmentWidth = indicatorWidth / total;
      const clickedDisplayIndex = Math.floor(clickX / segmentWidth);

      // Clamp to valid range
      const clampedDisplayIndex = Math.max(0, Math.min(total - 1, clickedDisplayIndex));

      // Get the actual DOM element and find its index in this.items
      const targetElement = displayItems[clampedDisplayIndex];
      if (!targetElement) return;

      const targetIndex = this.items.index(targetElement);
      if (targetIndex === -1) return;

      // Jump to the post using setIndex which handles selection and scrolling
      if (targetIndex !== this.index) {
        this.setIndex(targetIndex, false, true);
        this.updateScrollPosition();
        this.updateBreadcrumb();
      }
    });
  }

  /**
   * Set up click handler for feed map zoom to jump to posts
   */
  setupScrollIndicatorZoomClick() {
    if (!this.feedMapZoom) return;

    this.feedMapZoom.css('cursor', 'pointer');

    this.feedMapZoom.on('click', (event) => {
      const zoomIndicator = $(event.currentTarget);
      const indicatorWidth = zoomIndicator.width();
      const clickX = event.pageX - zoomIndicator.offset().left;

      if (!this.config.get('feedMapZoomEnabled')) return;
      const zoomWindowSize = parseInt(this.config.get('feedMapZoom'), 10) || 5;

      // Use display items (actual DOM elements) for click handling
      const displayItems = this._displayItems || [];
      const total = displayItems.length || this.items.length;
      if (total === 0) return;

      // Use stored window start from updateFeedMapZoom
      const windowStart = this.zoomWindowStart || 0;

      const segmentWidth = indicatorWidth / zoomWindowSize;
      const clickedOffset = Math.floor(clickX / segmentWidth);
      const displayIndex = Math.max(0, Math.min(total - 1, windowStart + clickedOffset));

      // Get the actual DOM element and find its index in this.items
      const targetElement = displayItems[displayIndex];
      if (!targetElement) return;

      const targetIndex = this.items.index(targetElement);
      if (targetIndex === -1) return;

      if (targetIndex !== this.index) {
        this.setIndex(targetIndex, false, true);
        this.updateScrollPosition();
        this.updateBreadcrumb();
      }
    });
  }

  /**
   * Set up horizontal scroll handler for feed map
   * Allows panning the feed map view by using mouse wheel while hovering over it
   */
  setupScrollIndicatorScroll() {
    // Track accumulated scroll delta for smoother panning
    let accumulatedDelta = 0;
    let scrollTimeout = null;

    const handleWheel = (event) => {
      // Prevent default vertical scroll
      event.preventDefault();
      event.stopPropagation();

      // Get display items for navigation
      const displayItems = this._displayItems || [];
      const total = displayItems.length || this.items.length;
      if (total === 0) return;

      const zoomEnabled = this.config.get('feedMapZoomEnabled');
      let zoomWindowSize = parseInt(this.config.get('feedMapZoom'), 10) || 5;

      // Ctrl+wheel or pinch gesture changes zoom window size
      if (event.originalEvent.ctrlKey || event.originalEvent.metaKey) {
        const delta = event.originalEvent.deltaY;
        const zoomThreshold = 50;
        accumulatedDelta += delta;

        if (Math.abs(accumulatedDelta) >= zoomThreshold) {
          const zoomChange = accumulatedDelta > 0 ? 1 : -1; // Pinch in/scroll down = zoom out (more items), pinch out/scroll up = zoom in (fewer items)
          accumulatedDelta = 0;

          const newZoomSize = Math.max(3, Math.min(20, zoomWindowSize + zoomChange));
          if (newZoomSize !== zoomWindowSize) {
            // Enable zoom if not already enabled
            if (!zoomEnabled) {
              this.config.set('feedMapZoomEnabled', true);
            }
            this.config.set('feedMapZoom', newZoomSize);
            this.updateScrollPosition(true);
          }
        }
        return;
      }

      if (!zoomEnabled || total <= zoomWindowSize) return;

      // Accumulate scroll delta - support both vertical wheel and horizontal trackpad
      const delta = event.originalEvent.deltaX !== 0 ? event.originalEvent.deltaX : event.originalEvent.deltaY;
      accumulatedDelta += delta;

      // Threshold for movement (adjust sensitivity)
      const threshold = 50;

      // Clear any pending scroll update
      if (scrollTimeout) {
        clearTimeout(scrollTimeout);
      }

      // Process accumulated delta
      const steps = Math.trunc(accumulatedDelta / threshold);
      if (steps !== 0) {
        accumulatedDelta = accumulatedDelta % threshold;

        // Get current window position
        const currentStart = this.zoomWindowStart || 0;
        const maxStart = total - zoomWindowSize;

        // Calculate new window position
        const newWindowStart = Math.max(0, Math.min(maxStart, currentStart + steps));

        if (newWindowStart !== currentStart) {
          // Set manual pan flag to prevent auto-centering on selection
          this.zoomWindowManualPan = true;
          this.zoomWindowStart = newWindowStart;

          // Update just the zoom-related visuals (connector lines, highlight, segments)
          this.updateFeedMapZoomDirect(newWindowStart, zoomWindowSize, total, displayItems);
        }
      }

      // Reset accumulated delta after inactivity
      scrollTimeout = setTimeout(() => {
        accumulatedDelta = 0;
      }, 150);
    };

    // Add wheel handler to main indicator
    if (this.feedMap) {
      this.feedMap.on('wheel', handleWheel);
    }

    // Add wheel handler to feed map zoom
    if (this.feedMapZoom) {
      this.feedMapZoom.on('wheel', handleWheel);
    }
  }

  /**
   * Direct update of feed map zoom for smooth panning (bypasses full updateScrollPosition)
   */
  updateFeedMapZoomDirect(windowStart, zoomWindowSize, total, displayItems) {
    const zoomIndicator = this.feedMapZoom;
    const zoomInner = this.feedMapZoomInner;
    if (!zoomIndicator || !zoomInner) return;

    const windowEnd = Math.min(total - 1, windowStart + zoomWindowSize - 1);

    // Find current selection in display items
    const selectedElement = this.items[this.index];
    const currentIndex = displayItems.indexOf(selectedElement);

    // Get settings for segment content
    const indicatorStyle = this.config.get('feedMapStyle') || 'Advanced';
    const isAdvancedStyle = indicatorStyle === 'Advanced';
    const heatmapMode = isAdvancedStyle ? (this.config.get('feedMapHeatmap') || 'None') : 'None';
    const iconsValue = this.config.get('feedMapIcons');
    const showIcons = isAdvancedStyle ? (iconsValue === true || iconsValue === 'true' || iconsValue === undefined) : false;
    const showAvatars = isAdvancedStyle ? (this.config.get('feedMapAvatars') !== false) : false;
    const avatarScale = this.config.get('feedMapAvatarScale') ?? 100;
    const showTimestamps = isAdvancedStyle ? (this.config.get('feedMapTimestamps') !== false) : false;
    const showHandles = isAdvancedStyle ? (this.config.get('feedMapHandles') !== false) : false;
    const showRuleColors = isAdvancedStyle && this.config.get('ruleColorCoding');

    // Calculate engagement data for visible window
    const windowEngagement = [];
    for (let i = 0; i < zoomWindowSize; i++) {
      const displayIndex = windowStart + i;
      const item = displayItems[displayIndex];
      if (item && (heatmapMode !== 'None' || showIcons || showAvatars || showHandles)) {
        const engagement = this.getPostEngagement(item);
        const score = heatmapMode !== 'None' ? this.calculateEngagementScore(engagement, heatmapMode) : 0;
        windowEngagement[i] = { engagement, score };
      } else {
        windowEngagement[i] = null;
      }
    }

    // Heat levels rank the whole displayed feed, not just this window, so panning
    // keeps the main map's colors. Reuse the last full render's ranking; rebuild
    // it from all displayed items only if there is none for this heatmap mode.
    let heatLevelOf = null;
    if (heatmapMode !== 'None') {
      if (this.feedMapHeatLevels?.heatmapMode === heatmapMode) {
        heatLevelOf = this.feedMapHeatLevels.heatLevelOf;
      } else {
        const scores = this.getPostEngagementBatch(displayItems).map((engagement) =>
          this.calculateEngagementScore(engagement, heatmapMode)
        );
        heatLevelOf = createHeatLevelFn(scores);
        this.feedMapHeatLevels = { heatmapMode, heatLevelOf };
      }
    }

    // Update segment content
    const segments = zoomInner.find('.feed-map-segment');
    const segmentOptions = { heatmapMode, heatLevelOf, showIcons, showAvatars, avatarScale, showHandles, showTimestamps, showRuleColors };
    segments.each((i, segment) => {
      const displayIndex = windowStart + i;
      const item = displayItems[displayIndex];
      renderZoomSegment(this, $(segment), {
        item,
        hasItem: displayIndex >= 0 && displayIndex < total && item,
        isCurrent: displayIndex === currentIndex,
        engData: windowEngagement[i],
        isNewBoundary: !!item && i > 0 && item === this._newPosts?.boundaryItem,
      }, segmentOptions);
    });

    // Update zoom labels
    this.updateFeedMapZoomLabels(windowStart, windowEnd, displayItems);

    // Update start/end indicators
    const atStart = windowStart === 0;
    const atEnd = windowStart + zoomWindowSize >= total;
    zoomIndicator.toggleClass('feed-map-zoom-at-start', atStart);
    zoomIndicator.toggleClass('feed-map-zoom-at-end', atEnd);

    // Update connector lines and highlight
    this.updateFeedMapZoomConnector(windowStart, windowEnd, total);
  }

  /**
   * Update the feed map zoom showing posts around the current selection
   */
  updateFeedMapZoom(currentIndex, engagementData, heatmapMode, showIcons, showAvatars, avatarScale, showTimestamps, showHandles, showRuleColors, heatLevelOf, displayTotal, displayItems, displayIndices) {
    const zoomIndicator = this.feedMapZoom;
    const zoomInner = this.feedMapZoomInner;
    if (!zoomIndicator || !zoomInner) return;

    // Skip updates while loading to prevent visual jumping
    if (this.loading || this.loadingNew) return;

    if (!this.config.get('feedMapZoomEnabled')) return;
    const zoomWindowSize = parseInt(this.config.get('feedMapZoom'), 10) || 5;

    // Use displayTotal from caller (accounts for filtered items)
    const total = displayTotal;

    // When fewer items than window size, show only feed map zoom (hide main indicator)
    if (total <= zoomWindowSize) {
      if (this.feedMapContainer) {
        this.feedMapContainer.hide();
      }
      if (this.feedMapConnector) {
        this.feedMapConnector.hide();
      }
      if (this.feedMapZoomHighlight) {
        this.feedMapZoomHighlight.hide();
      }
      this.feedMapZoomContainer.show();
    } else {
      // Show both indicators when there are enough items
      if (this.feedMapContainer) {
        this.feedMapContainer.show();
      }
      this.feedMapZoomContainer.show();
      if (this.feedMapConnector) {
        this.feedMapConnector.show();
      }
      if (this.feedMapZoomHighlight) {
        this.feedMapZoomHighlight.show();
      }
    }

    if (total === 0) return;

    // Calculate the window of items to show with edge-based scrolling
    // Only shift when current post gets within margin of the edge
    const edgeMargin = Math.max(1, Math.floor(zoomWindowSize * 0.2)); // 20% of window, min 1
    let windowStart = this.zoomWindowStart;

    // Initialize window if first time
    if (windowStart === null) {
      const halfWindow = Math.floor(zoomWindowSize / 2);
      windowStart = Math.max(0, currentIndex - halfWindow);
    } else if (this.zoomWindowManualPan) {
      // User is manually panning - don't auto-center, but still ensure selection is visible
      const windowEnd = windowStart + zoomWindowSize - 1;
      // Only adjust if current selection is completely outside the visible window
      if (currentIndex < windowStart || currentIndex > windowEnd) {
        // Selection moved outside window, re-center and clear manual pan
        const halfWindow = Math.floor(zoomWindowSize / 2);
        windowStart = Math.max(0, currentIndex - halfWindow);
        this.zoomWindowManualPan = false;
      }
      // Otherwise keep the manual pan position
    } else {
      const windowEnd = windowStart + zoomWindowSize - 1;

      // Shift left if current is too close to start edge
      if (currentIndex < windowStart + edgeMargin) {
        windowStart = Math.max(0, currentIndex - edgeMargin);
      }
      // Shift right if current is too close to end edge
      else if (currentIndex > windowEnd - edgeMargin) {
        windowStart = currentIndex - (zoomWindowSize - 1 - edgeMargin);
      }
    }

    // Clamp to valid range
    windowStart = Math.max(0, windowStart);
    if (windowStart + zoomWindowSize > total) {
      windowStart = Math.max(0, total - zoomWindowSize);
    }

    // Always create exactly zoomWindowSize segments (fixed size)
    let segments = zoomInner.find('.feed-map-segment');
    if (segments.length !== zoomWindowSize) {
      zoomInner.find('.feed-map-segment').remove();

      for (let i = 0; i < zoomWindowSize; i++) {
        const segment = $('<div class="feed-map-segment feed-map-segment-zoom"></div>');
        zoomInner.append(segment);
      }
      segments = zoomInner.find('.feed-map-segment');
    }

    // Smooth scroll animation when window shifts
    if (this.zoomWindowStart !== null && this.zoomWindowStart !== windowStart) {
      const shift = windowStart - this.zoomWindowStart;
      const segmentWidth = zoomIndicator.width() / zoomWindowSize;
      const offsetPx = -shift * segmentWidth;

      // Disable transition, apply offset instantly
      zoomInner.removeClass('feed-map-zoom-animating');
      zoomInner.css('transform', `translateX(${offsetPx}px)`);

      // Force reflow then animate back to 0
      zoomInner[0].offsetHeight;
      zoomInner.addClass('feed-map-zoom-animating');
      zoomInner.css('transform', 'translateX(0)');
    }
    this.zoomWindowStart = windowStart;

    // Update segment states
    const windowEnd = Math.min(total - 1, windowStart + zoomWindowSize - 1);

    const segmentOptions = { heatmapMode, heatLevelOf, showIcons, showAvatars, avatarScale, showHandles, showTimestamps, showRuleColors };
    segments.each((i, segment) => {
      const displayIndex = windowStart + i;
      // Use displayItems passed from caller (already filtered)
      const item = displayItems[displayIndex];
      // Map to actual index for engagementData (which is indexed by allItems position)
      const actualIndex = displayIndices ? displayIndices[displayIndex] : displayIndex;
      renderZoomSegment(this, $(segment), {
        item,
        hasItem: displayIndex >= 0 && displayIndex < total && item,
        isCurrent: displayIndex === currentIndex,
        engData: engagementData[actualIndex],
        isNewBoundary: !!item && i > 0 && item === this._newPosts?.boundaryItem,
      }, segmentOptions);
    });

    // Always show icons in zoom view (segments are larger)
    zoomIndicator.css('--feed-map-icon-display', 'flex');

    // Update feed map zoom labels (only for actual items)
    this.updateFeedMapZoomLabels(windowStart, windowEnd, displayItems);

    // Add visual indication when zoom reaches start or end of feed
    const atStart = windowStart === 0;
    const atEnd = windowStart + zoomWindowSize >= total;
    zoomIndicator.toggleClass('feed-map-zoom-at-start', atStart);
    zoomIndicator.toggleClass('feed-map-zoom-at-end', atEnd);

    // Update connector lines between main indicator and zoom
    this.updateFeedMapZoomConnector(windowStart, windowEnd, total);
  }

  /**
   * Update the curved connector lines between the main feed map and feed map zoom
   */
  updateFeedMapZoomConnector(windowStart, windowEnd, total) {
    if (!this.feedMapConnector || !this.feedMap || !this.feedMapZoom) {
      return;
    }

    const connectorDiv = this.feedMapConnector[0];
    if (!connectorDiv) return;

    const svg = connectorDiv.querySelector('.feed-map-connector-svg');
    if (!svg) return;

    // Get the wrapper width for our coordinate system
    const wrapperWidth = this.feedMapWrapper ? this.feedMapWrapper.width() : 1000;

    // Get label widths
    const labelWidth = this.feedMapLabelStart ? this.feedMapLabelStart.outerWidth() || 0 : 0;
    const zoomLabelWidth = this.feedMapZoomLabelStart ? this.feedMapZoomLabelStart.outerWidth() || 0 : 0;

    // Get indicator widths
    const mainWidth = this.feedMap.width() || (wrapperWidth - labelWidth * 2);
    const zoomWidth = this.feedMapZoom.width() || (wrapperWidth - zoomLabelWidth * 2);

    // Calculate positions as percentages of total items
    const startPercent = windowStart / total;
    const endPercent = (windowEnd + 1) / total;

    // X coordinates on the main indicator
    const mainStartX = labelWidth + (mainWidth * startPercent);
    const mainEndX = labelWidth + (mainWidth * endPercent);

    // X coordinates on the feed map zoom (full width)
    const zoomStartX = zoomLabelWidth;
    const zoomEndX = zoomLabelWidth + zoomWidth;

    // Check if statusbar mode (zoom on top, main on bottom)
    const isStatusbar = this.feedMapWrapper && this.feedMapWrapper.hasClass('feed-map-wrapper-statusbar');

    // SVG dimensions (must match CSS height - 20px for toolbar, 16px for statusbar)
    const height = isStatusbar ? 16 : 20;
    const svgWidth = wrapperWidth;

    // Set viewBox on the SVG element
    svg.setAttribute('viewBox', `0 0 ${svgWidth} ${height}`);

    const leftPath = svg.querySelector('.feed-map-connector-left');
    const rightPath = svg.querySelector('.feed-map-connector-right');

    // S-curve control points for zoom effect
    // The S-curve goes: start at top, curve down and outward, then curve to meet bottom
    const midY = height / 2;

    if (leftPath) {
      if (isStatusbar) {
        // Statusbar: zoom on top (Y=0), main on bottom (Y=height)
        leftPath.setAttribute('d',
          `M ${zoomStartX} 0 ` +
          `C ${zoomStartX} ${midY}, ${mainStartX} ${midY}, ${mainStartX} ${height}`
        );
      } else {
        // Toolbar: main on top (Y=0), zoom on bottom (Y=height)
        leftPath.setAttribute('d',
          `M ${mainStartX} 0 ` +
          `C ${mainStartX} ${midY}, ${zoomStartX} ${midY}, ${zoomStartX} ${height}`
        );
      }
    }

    if (rightPath) {
      if (isStatusbar) {
        // Statusbar: zoom on top (Y=0), main on bottom (Y=height)
        rightPath.setAttribute('d',
          `M ${zoomEndX} 0 ` +
          `C ${zoomEndX} ${midY}, ${mainEndX} ${midY}, ${mainEndX} ${height}`
        );
      } else {
        // Toolbar: main on top (Y=0), zoom on bottom (Y=height)
        rightPath.setAttribute('d',
          `M ${mainEndX} 0 ` +
          `C ${mainEndX} ${midY}, ${zoomEndX} ${midY}, ${zoomEndX} ${height}`
        );
      }
    }

    // Update zoom highlight on main indicator
    if (this.feedMapZoomHighlight) {
      const highlightLeft = startPercent * 100;
      const highlightWidth = (endPercent - startPercent) * 100;
      this.feedMapZoomHighlight.css({
        left: `${highlightLeft}%`,
        width: `${highlightWidth}%`
      });
    }
  }

  /**
   * Update the date/time labels for the feed map zoom
   */
  updateFeedMapZoomLabels(windowStart, windowEnd, displayItems) {
    if (!this.feedMapZoomLabelStart || !this.feedMapZoomLabelEnd) return;
    // windowStart/windowEnd are display indices, so look them up in the displayed list
    if (!displayItems || !displayItems.length) return;

    const firstItem = displayItems[windowStart];
    const lastItem = displayItems[windowEnd];

    let firstTimestamp = this.getTimestampForItem(firstItem);
    let lastTimestamp = this.getTimestampForItem(lastItem);

    // Swap based on sort order - reverse chronological (default) shows newer first
    const reversed = this.state.feedSortReverse;
    if (firstTimestamp && lastTimestamp) {
      const shouldSwap = reversed
        ? firstTimestamp > lastTimestamp  // Reverse: older should be first (left)
        : firstTimestamp < lastTimestamp; // Forward: newer should be first (left)
      if (shouldSwap) {
        [firstTimestamp, lastTimestamp] = [lastTimestamp, firstTimestamp];
      }
    }

    const formatCompact = (date) => {
      if (!date) return '';
      const now = new Date();
      const isToday = date.toDateString() === now.toDateString();
      const isThisYear = date.getFullYear() === now.getFullYear();

      if (isToday) {
        return format(date, 'h:mma').toLowerCase();
      } else if (isThisYear) {
        return format(date, 'M/d h:mma').toLowerCase();
      } else {
        return format(date, 'M/d/yy h:mma').toLowerCase();
      }
    };

    this.feedMapZoomLabelStart.text(formatCompact(firstTimestamp));
    this.feedMapZoomLabelEnd.text(formatCompact(lastTimestamp));
  }

  updateViewportIndicator(indicator, displayItems) {
    // Segments are laid out per displayed item, so measure visibility over the same list
    const total = displayItems ? displayItems.length : 0;
    const viewportIndicator = indicator.find('.feed-map-viewport-indicator');
    if (!viewportIndicator.length || total === 0) return;

    const indicatorWidth = indicator.width();
    const segmentWidth = indicatorWidth / total;

    // Find which items are visible in the viewport, accounting for fixed headers
    // Use the first item's parent container to find where content actually starts
    let topOffset = 0;

    // First, try to get the bottom of our toolbar
    if (this.toolbarDiv) {
      const toolbarRect = this.toolbarDiv[0].getBoundingClientRect();
      topOffset = Math.max(0, toolbarRect.bottom);
    }

    // Also check for Bluesky's sticky tab bar (the "Following", "Discover" tabs)
    const bskyTabBar = document.querySelector('[data-testid="homeScreenFeedTabs"]');
    if (bskyTabBar) {
      const tabBarRect = bskyTabBar.getBoundingClientRect();
      topOffset = Math.max(topOffset, tabBarRect.bottom);
    }

    const viewportTop = topOffset;
    const viewportBottom = window.innerHeight;

    let firstVisible = -1;
    let lastVisible = -1;

    for (let i = 0; i < total; i++) {
      const item = displayItems[i];
      if (!item) continue;

      const rect = item.getBoundingClientRect();
      // getBoundingClientRect returns viewport-relative coordinates
      const itemTop = rect.top;
      const itemBottom = rect.bottom;
      const itemHeight = rect.height;

      // Check if item is meaningfully visible (at least 20% or 20px visible, whichever is smaller)
      const minVisible = Math.min(itemHeight * 0.2, 20);
      const visibleTop = Math.max(itemTop, viewportTop);
      const visibleBottom = Math.min(itemBottom, viewportBottom);
      const visibleHeight = visibleBottom - visibleTop;

      if (visibleHeight >= minVisible) {
        if (firstVisible === -1) firstVisible = i;
        lastVisible = i;
      }
    }

    if (firstVisible === -1) {
      // No items visible, hide viewport indicator
      viewportIndicator.css({ display: 'none' });
      return;
    }

    // Calculate position and width
    const left = firstVisible * segmentWidth;
    const width = (lastVisible - firstVisible + 1) * segmentWidth;

    viewportIndicator.css({
      display: 'block',
      left: `${left}px`,
      width: `${width}px`,
    });
  }

  /**
   * Create and return the singleton tooltip element
   */
  getFeedMapTooltip() {
    if (!this._feedMapTooltip) {
      this._feedMapTooltip = $(`
        <div class="feed-map-tooltip">
          <div class="feed-map-tooltip-header">
            <img class="feed-map-tooltip-avatar" style="display: none;">
            <div class="feed-map-tooltip-header-text">
              <span class="feed-map-tooltip-handle"></span>
              <span class="feed-map-tooltip-time"></span>
            </div>
          </div>
          <div class="feed-map-tooltip-author"></div>
          <div class="feed-map-tooltip-content"></div>
          <div class="feed-map-tooltip-heat"></div>
          <div class="feed-map-tooltip-engagement"></div>
        </div>
      `);
      $('body').append(this._feedMapTooltip);
    }
    return this._feedMapTooltip;
  }

  /**
   * Show the feed map tooltip for a given item
   */
  showFeedMapTooltip(item, segment) {
    if (!item) return;

    // Clear any pending hide timer to prevent race conditions
    if (this._tooltipHideTimer) {
      clearTimeout(this._tooltipHideTimer);
      this._tooltipHideTimer = null;
    }

    const tooltip = this.getFeedMapTooltip();
    const $item = $(item);

    // Get data - try item first, then fallbacks
    let handle = this.handleFromItem(item);
    let displayName = this.displayNameFromItem(item);

    // Fallback: extract handle from data-testid attribute (format: feedItem-by-handle)
    if (!handle) {
      const testId = $item.attr('data-testid') || '';
      const match = testId.match(/^feedItem-by-(.+)$/);
      if (match) {
        handle = match[1];
      }
    }

    // Fallback: get display name from profile link text content
    if (!displayName) {
      const $thread = $item.closest('.thread');
      if ($thread.length) {
        const profileLink = $thread.find('a[aria-label="View profile"]').first();
        if (profileLink.length) {
          // The display name is typically the text content of the link
          displayName = $.trim(profileLink.text().replace(/[\u200E\u200F\u202A-\u202E]/g, ''));
          // Remove handle if it's included (sometimes format is "Display Name @handle")
          if (displayName.includes('@')) {
            displayName = displayName.split('@')[0].trim();
          }
        }
      }
    }

    const timestamp = this.getTimestampForItem(item);
    const engagement = this.getPostEngagement(item);
    const postText = $item.find('div[data-testid="postText"]').text() || '';
    const isRead = $item.hasClass('item-read');

    // Format relative time
    const relativeTime = timestamp ? this.formatRelativeTime(timestamp) : '';

    // Truncate post text
    const truncatedText = postText.length > 150
      ? postText.substring(0, 150).trim() + '...'
      : postText;

    // Update avatar if setting is enabled
    const avatarImg = tooltip.find('.feed-map-tooltip-avatar');
    if (this.config.get('feedMapAvatars') !== false && engagement?.avatarUrl) {
      avatarImg.attr('src', engagement.avatarUrl).show();
    } else {
      avatarImg.hide();
    }

    // Update tooltip content
    const isNew = !!this._newPosts?.newItems.has(item);
    tooltip.find('.feed-map-tooltip-handle').text(`@${handle}`);
    tooltip
      .find('.feed-map-tooltip-time')
      .text((relativeTime ? ` · ${relativeTime}` : '') + (isNew ? ' · new since you last looked' : ''));
    tooltip.find('.feed-map-tooltip-author').text(displayName || handle);
    tooltip.find('.feed-map-tooltip-content').text(truncatedText || '(no text)');

    // Build engagement row
    const engagementHtml = this.buildEngagementHtml(engagement);
    tooltip.find('.feed-map-tooltip-engagement').html(engagementHtml);

    // Heat row: the score behind the color and where it ranks in this feed.
    // The swatch takes the map's color theme from the theme class.
    const heatHtml = this.buildHeatHtml(engagement);
    tooltip.find('.feed-map-tooltip-heat').html(heatHtml).toggle(!!heatHtml);
    const themePattern = /feed-map-theme-\S+/g;
    const wrapperTheme = (this.feedMapWrapper?.attr('class') || '').match(themePattern);
    const themeClass = wrapperTheme ? wrapperTheme[0] : getFeedMapConfig(this.config).themeClass;
    tooltip.removeClass((_i, cls) => (cls.match(themePattern) || []).join(' '));
    tooltip.addClass(themeClass);

    // Apply state classes
    tooltip.removeClass('feed-map-tooltip-read feed-map-tooltip-ratioed');
    if (isRead) tooltip.addClass('feed-map-tooltip-read');
    if (engagement?.isRatioed) tooltip.addClass('feed-map-tooltip-ratioed');

    // Position the tooltip
    this.positionFeedMapTooltip(tooltip, segment);

    // Show with fade
    tooltip.addClass('visible');
  }

  /**
   * Hide the feed map tooltip
   */
  hideFeedMapTooltip() {
    // Clear any pending timers
    if (this._tooltipTimer) {
      clearTimeout(this._tooltipTimer);
      this._tooltipTimer = null;
    }
    if (this._tooltipHideTimer) {
      clearTimeout(this._tooltipHideTimer);
      this._tooltipHideTimer = null;
    }

    if (this._feedMapTooltip) {
      this._feedMapTooltip.removeClass('visible');
    }
  }

  /**
   * Position the tooltip relative to a segment
   */
  positionFeedMapTooltip(tooltip, segment) {
    const $segment = $(segment);
    const segmentRect = segment.getBoundingClientRect();
    const tooltipWidth = 280; // approximate, will adjust after render
    const tooltipHeight = tooltip.outerHeight() || 120;
    const padding = 8;

    // Calculate horizontal center
    let left = segmentRect.left + (segmentRect.width / 2) - (tooltipWidth / 2);

    // Keep within viewport horizontally
    if (left < padding) left = padding;
    if (left + tooltipWidth > window.innerWidth - padding) {
      left = window.innerWidth - tooltipWidth - padding;
    }

    // Position above by default, flip below if not enough space
    let top;
    const spaceAbove = segmentRect.top;
    const spaceBelow = window.innerHeight - segmentRect.bottom;

    if (spaceAbove >= tooltipHeight + padding) {
      top = segmentRect.top - tooltipHeight - padding;
    } else if (spaceBelow >= tooltipHeight + padding) {
      top = segmentRect.bottom + padding;
    } else {
      // Not enough space either way, position above anyway
      top = Math.max(padding, segmentRect.top - tooltipHeight - padding);
    }

    tooltip.css({
      left: `${left}px`,
      top: `${top}px`,
      maxWidth: `${tooltipWidth}px`,
    });
  }

  /**
   * Format a timestamp as relative time (e.g., "2h ago", "yesterday")
   */
  formatRelativeTime(date) {
    if (!date) return '';
    const now = new Date();
    const diffMs = now - date;
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return 'now';
    if (diffMins < 60) return `${diffMins}m`;
    if (diffHours < 24) return `${diffHours}h`;
    if (diffDays === 1) return 'yesterday';
    if (diffDays < 7) return `${diffDays}d`;
    return format(date, 'M/d');
  }

  /**
   * Build HTML for the tooltip's heat row: the post's engagement score for the
   * current heatmap mode and its rank band in this feed (e.g. "top 20%"), with
   * a swatch of the color the map gives it. Empty when the heatmap is off.
   */
  buildHeatHtml(engagement) {
    const isAdvanced = (this.config.get('feedMapStyle') || 'Advanced') === 'Advanced';
    const heatmapMode = isAdvanced ? this.config.get('feedMapHeatmap') || 'None' : 'None';
    if (heatmapMode === 'None' || !engagement) return '';

    const score = this.calculateEngagementScore(engagement, heatmapMode);
    const ranking =
      this.feedMapHeatLevels?.heatmapMode === heatmapMode ? this.feedMapHeatLevels.heatLevelOf : null;
    const rank = ranking?.rankOf ? ranking.rankOf(score) : null;

    const perHour = (value) => {
      if (!Number.isFinite(value)) return '?';
      if (value >= 100) return this.formatCount(Math.round(value));
      return value >= 10 ? value.toFixed(0) : value.toFixed(1);
    };
    let scoreText;
    if (heatmapMode === 'Engagement Rate') {
      scoreText = `${perHour(score)} interactions/hour`;
    } else if (heatmapMode === 'Weighted Engagement') {
      scoreText = `weighted score ${perHour(score)}/hour`;
    } else {
      scoreText = `${this.formatCount(score || 0)} interactions`;
    }

    const band = formatRankBand(rank);
    const level = rank?.level || 0;
    const swatchClass = engagement.isRatioed
      ? 'feed-map-segment-ratioed'
      : level
        ? `feed-map-segment-heat-${level}`
        : '';
    const levelText = engagement.isRatioed ? 'ratioed' : level ? `heat ${level}/${HEAT_LEVELS}` : 'no heat';
    const rankText = band ? ` · ${band}` : ' · no engagement yet';
    return (
      `<span class="feed-map-tooltip-heat-swatch ${swatchClass}" aria-hidden="true"></span>` +
      `<span title="Rank among the posts in this feed">${this.escapeHtml(`${scoreText}${rankText} · ${levelText}`)}</span>`
    );
  }

  /**
   * Build HTML for engagement stats row
   */
  buildEngagementHtml(engagement) {
    if (!engagement) return '';

    const items = [];

    // Likes
    items.push(`
      <span class="feed-map-tooltip-stat">
        <img src="${this.INDICATOR_IMAGES.contentLike}" alt="likes" class="feed-map-tooltip-icon">
        <span>${this.formatCount(engagement.likes)}</span>
      </span>
    `);

    // Reposts
    items.push(`
      <span class="feed-map-tooltip-stat">
        <img src="${this.INDICATOR_IMAGES.contentRepost}" alt="reposts" class="feed-map-tooltip-icon">
        <span>${this.formatCount(engagement.reposts)}</span>
      </span>
    `);

    // Replies
    items.push(`
      <span class="feed-map-tooltip-stat">
        <img src="${this.INDICATOR_IMAGES.contentReply}" alt="replies" class="feed-map-tooltip-icon">
        <span>${this.formatCount(engagement.replies)}</span>
      </span>
    `);

    // Media indicator
    if (engagement.hasVideo) {
      items.push(`<img src="${this.INDICATOR_IMAGES.contentVideo}" alt="video" class="feed-map-tooltip-media-icon">`);
    } else if (engagement.hasImage) {
      items.push(`<img src="${this.INDICATOR_IMAGES.contentImage}" alt="image" class="feed-map-tooltip-media-icon">`);
    }

    return items.join('');
  }

  /**
   * Format count for display (e.g., 1200 -> "1.2K")
   */
  formatCount(num) {
    if (num >= 1000000) return (num / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
    if (num >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
    return String(num);
  }

  /**
   * Set up hover handlers for feed map segments
   */
  setupFeedMapTooltipHandlers(indicator) {
    if (!indicator) return;

    // Remove any existing handlers to prevent duplicates (important during SPA navigation)
    indicator.off('mouseenter', '.feed-map-segment');
    indicator.off('mouseleave', '.feed-map-segment');
    indicator.off('mouseleave');

    indicator.on('mouseenter', '.feed-map-segment', (e) => {
      const segment = e.currentTarget;
      const $segment = $(segment);

      // Get the item directly from the segment (stored during update)
      const item = $segment.data('item');

      // Clear any pending hide
      clearTimeout(this._tooltipHideTimer);

      // Skip if no item
      if (!item) return;

      // Get delay from config (0 for Instant, 300 for Delayed)
      const tooltipMode = this.config.get('feedMapTooltip') || 'Instant';
      const delay = tooltipMode === 'Delayed' ? 300 : 0;

      // Debounce: if moving between segments quickly, just update
      if (this._tooltipTimer) {
        clearTimeout(this._tooltipTimer);
      }

      if (delay === 0) {
        // Instant: show immediately
        this.showFeedMapTooltip(item, segment);
      } else {
        // Delayed: use timeout
        this._tooltipTimer = setTimeout(() => {
          // Re-fetch item in case it changed during delay
          const currentItem = $segment.data('item');
          if (currentItem) {
            this.showFeedMapTooltip(currentItem, segment);
          }
        }, delay);
      }
    });

    indicator.on('mouseleave', '.feed-map-segment', () => {
      clearTimeout(this._tooltipTimer);
      this._tooltipTimer = null;

      // Clear any existing hide timer and start fresh
      clearTimeout(this._tooltipHideTimer);
      // Small delay before hiding to allow moving to adjacent segments
      this._tooltipHideTimer = setTimeout(() => {
        this.hideFeedMapTooltip();
      }, 100);
    });

    // Also hide when leaving the feed map container entirely
    indicator.on('mouseleave', () => {
      // Clear any pending segment timers
      clearTimeout(this._tooltipTimer);
      this._tooltipTimer = null;

      // Clear any existing hide timer and start fresh with shorter delay
      clearTimeout(this._tooltipHideTimer);
      this._tooltipHideTimer = setTimeout(() => {
        this.hideFeedMapTooltip();
      }, 50);
    });
  }

  handleInput(event) {
    // Skip processing when user is typing in an input field
    if (utils.isUserTyping()) {
      return true; // Return true to signal callers to also skip
    }

    // Skip processing when a modal dialog is open
    if (utils.isModalOpen()) {
      return true;
    }

    // No feed shortcut uses Ctrl/Cmd (e.g. Ctrl+A select all, Ctrl+U); leave them to the browser
    if (event.ctrlKey || event.metaKey) {
      return super.handleInput(event);
    }

    const item = this.selectedItem;
    if (event.key == 'A') {
      // Go to author's profile
      $(item).find(constants.PROFILE_SELECTOR)[0].click();
    } else if (event.key == 'a') {
      // Show/hide author hover card by simulating mouse hover
      this.toggleAuthorHoverCard(item);
    } else if (event.key == 'u') {
      this.loadNewerItems();
    } else if (event.key == ':') {
      this.toggleSortOrder();
    } else if (event.key == '"') {
      this.toggleHideRead();
    } else if (event.key == '/') {
      event.preventDefault();
      // Bluesky binds "/" on document to focus its own search box and ignores
      // defaultPrevented, so stop the event here or it steals focus back.
      event.stopImmediatePropagation();
      $('input#bsky-navigator-search').focus();
    } else if (event.key == ',') {
      this.settleMutesOnLoad();
      this.loadItems();
    } else {
      super.handleInput(event);
    }
  }
}
