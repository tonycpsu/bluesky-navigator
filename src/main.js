// main.js

import constants from './constants.js';
import { state } from './state.js';
import { BlueskyAPI } from './api.js';
import * as utils from './utils.js';
import { ConfigWrapper } from './ConfigWrapper.js';
import { ListCache } from './ListCache.js';

import style from './assets/css/style.css?raw';

const { debounce, waitForElement, observeChanges, observeVisibilityChange } = utils;

import {
  Handler,
  ItemHandler,
  FeedItemHandler,
  PostItemHandler,
  ProfileItemHandler,
  SavedItemHandler,
} from './handlers/index.js';

import { NotificationBar } from './bar/NotificationBar.js';
import { PendingClears } from './bar/PendingClears.js';
import { hasTopicsBar, postPlaces, tickerPosts, tickerSeconds } from './bar/tickerTopics.js';
import { topicsPlaceOf } from './bar/TopicsBarPlace.js';
import UIManager from './components/UIManager.js';
import DefaultUIAdapter from './components/ui-adapters/DefaultUIAdapter.js';
import FeedUIAdapter from './components/ui-adapters/FeedUIAdapter.js';
import PostUIAdapter from './components/ui-adapters/PostUIAdapter.js';
import ProfileUIAdapter from './components/ui-adapters/ProfileUIAdapter.js';
import SavedUIAdapter from './components/ui-adapters/SavedUIAdapter.js';
import { BAR_CHANGED_EVENT } from './components/followCenterColumn.js';
import LeftSidebar, { LAYOUT_CHANGED_EVENT } from './components/LeftSidebar.js';
import { startThemeWatcher } from './theme.js';
import { periodToMs, refreshTimestampAges, timestampAgeColorVars } from './timestampAge.js';
import { setFitPostsEnabled } from './fitPosts.js';
import {
  actionsDisabledReason,
  disableSidecarActions,
  installSidecarActions,
} from './sidecarActions.js';
import {
  watchService,
  OPEN_WATCHED_TAB_EVENT,
  WATCH_CHANGED_EVENT,
} from './watch/WatchService.js';
import { RecordStore } from './watch/RecordStore.js';
import { WatchStore } from './watch/WatchStore.js';
import { topicService, TOPICS_CHANGED_EVENT } from './topics/TopicService.js';
import { tagService, TAGS_CHANGED_EVENT } from './topics/TagService.js';
import { CollectionStore } from './topics/CollectionStore.js';
import { PostFacts } from './topics/PostFacts.js';
import { createPublicApi } from './topics/publicApi.js';
import { createTopicSource, isLoggedInOnly } from './topics/topicFeed.js';
import { muteAdapter } from './topics/topicMuteRemote.js';
import { topicAdapter } from './topics/topicRemote.js';
import { parseFilterList } from './topics/topicTrends.js';
import { removeLegacySeenBatches } from './watch/seenBatch.js';
import { postIdFromPath } from './watch/watchCopy.js';
import { WatchedTab } from './watch/WatchedTab.js';
import { startWatchBadge } from './watch/watchBadge.js';
import { safeAppPath } from './watch/watchedList.js';
import { withTimeout } from './watch/pollerTools.js';
import { NEWS_CHANGED_EVENT, newsService } from './news/NewsService.js';
import { connectBlueskyUnread } from './news/blueskyUnread.js';
import { buildNewsToast } from './news/newsToast.js';
import { watchNotificationsPage } from './news/notificationsPage.js';
import { markPostsRead } from './readPosts.js';
import { injectFeatureOverride, VIRTUALIZATION_FEATURE } from './bskyFeatureOverride.js';
import { injectPageHook } from './markdownLinks/pageHook.js';
import { startBridge } from './markdownLinks/bridge.js';
import { rewriteApplyWrites } from './markdownLinks/rewrite.js';
import { buildCard, CARD_WAIT_MS } from './markdownLinks/card.js';
import { prepareThumb } from './markdownLinks/thumb.js';
import { startMarkdownComposer } from './markdownLinks/composer.js';
import {
  bskyAccountDid,
  editorHasMedia,
  showMessageToast,
  startBackupPoster,
} from './markdownLinks/backupPost.js';
import { LoadMoreSentinelRegistry, pickLoadMoreTarget } from './loadMoreSentinels.js';
import { bskyModalDialogFor } from './bskyDialog.js';

// Only an explicit `false` turns the feature off; before config loads it counts as enabled.
function markdownLinksDisabled() {
  try {
    return Boolean(config) && config.get('markdownLinks') === false;
  } catch {
    return false;
  }
}

// Started with the navigator, once config exists; null until then.
let markdownComposer = null;
// The app-password API, once set up (only when an app password is configured): backup posting
// uses it when the page hook is not working.
let markdownBackupApi = null;

// The links typed in each of the composer's editors, read live at send time (the composer
// stays open while the request is in flight). With no composer, posts with markup are refused
// rather than sent unconverted.
function typedLinksPerPost() {
  return markdownComposer ? markdownComposer.typedLinksPerPost() : [];
}

/** The stored config as saved (no defaults), read synchronously at document-start. */
function readStoredConfig() {
  try {
    const stored = GM_getValue('bluesky_navigator_config', '{}');
    const parsed = typeof stored === 'string' ? JSON.parse(stored) : stored;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

// Turn off bsky.app's virtualized feed list (its beta channel) unless the user allowed it. It
// must rewrite bsky.app's feature config before bsky.app reads it, so it runs at document-start,
// before anything else. Changing the setting applies after a reload.
if (readStoredConfig().allowBskyListVirtualization !== true) {
  injectFeatureOverride(document, [VIRTUALIZATION_FEATURE]);
}

// The fetch hook must be in place before bsky.app's own code captures fetch, so it is
// installed at document-start.
injectPageHook(document);
startBridge(
  document,
  async (body, ctx) => {
    if (markdownLinksDisabled()) return { body };
    return rewriteApplyWrites(body, typedLinksPerPost(), {
      // Building a card takes longer than the hook waits by default, so the wait is extended
      // before the first request goes out.
      buildCard: (url) => {
        ctx.extend(CARD_WAIT_MS);
        return buildCard(url, {
          fetch: (...args) => window.fetch(...args),
          prepareThumb,
          uploadBlob: ctx.uploadBlob,
        });
      },
    });
  },
  // A refused post is not sent; say why (bsky.app shows only its own generic error).
  (message) => showMessageToast(document, message, { error: true })
);

// Styles, theme and the loading indicator touch <head>/<body>, which may not exist yet at
// document-start, so they run once the DOM is ready (as they did when the script ran at
// document-idle).
function startEarlyUi() {
  GM_addStyle(style);
  startThemeWatcher();

  // Hide posts until the script has filtered and sorted them, whatever the spinner setting.
  // Pages without an item handler turn this off again (startNavigator, setContextFromUrl).
  const addHideUnprocessedClass = () =>
    document.body.classList.add(constants.HIDE_UNPROCESSED_CLASS);
  if (document.body) {
    addHideUnprocessedClass();
  } else {
    document.addEventListener('DOMContentLoaded', addHideUnprocessedClass);
  }

  // Show fullscreen loading indicator immediately on first load
  // Check config from GM storage (default to true if not set)
  const storedConfig = JSON.parse(GM_getValue('bluesky_navigator_config', '{}'));
  const showLoadingIndicator = storedConfig.showLoadingIndicator !== false; // schema default true
  if (showLoadingIndicator) {
    // Add class to enable CSS hiding of items
    const addLoadingClass = () => document.body.classList.add('bsky-nav-loading-enabled');
    if (document.body) {
      addLoadingClass();
    } else {
      document.addEventListener('DOMContentLoaded', addLoadingClass);
    }

    const indicator = document.createElement('div');
    indicator.id = 'feedLoadingIndicator';
    indicator.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;display:flex;flex-direction:column;justify-content:center;align-items:center;background:var(--bsky-nav-bg);z-index:99999;';
    indicator.innerHTML = `
      <div class="spinner" style="width:40px;height:40px;border:3px solid var(--bsky-nav-border);border-top-color:var(--bsky-nav-primary);border-radius:50%;animation:spin 0.8s linear infinite;"></div>
      <div class="loading-text" style="color:var(--bsky-nav-text-medium);font-size:14px;margin-top:12px;">Loading...</div>
    `;
    // Append to body immediately or wait for it
    if (document.body) {
      document.body.appendChild(indicator);
    } else {
      document.addEventListener('DOMContentLoaded', () => document.body.appendChild(indicator));
    }
  }
}

let config;
let handlers;
let leftSidebar;
let uiManager;

// Proxy IntersectionObserver immediately to intercept before Bluesky creates its observers
// This must run as early as possible, before the app's code executes
(function proxyIntersectionObserverEarly() {
  const OriginalIntersectionObserver = unsafeWindow.IntersectionObserver;

  // Store reference so we can check config later
  let disableLoadMore = false;

  // Every load-more sentinel bsky.app observes, with its callback, so U and the footer
  // observer can trigger the one of the feed on screen (see loadMoreSentinels.js)
  const loadMoreSentinels = new LoadMoreSentinelRegistry();

  // Function to update the setting (called after config is loaded)
  unsafeWindow.__bskyNavSetDisableLoadMore = (value) => {
    disableLoadMore = value;
  };

  // The { sentinel, callback } of the feed on screen; `after` is its last post, if known
  unsafeWindow.__bskyNavGetLoadMoreTarget = (after = null) =>
    pickLoadMoreTarget(loadMoreSentinels.candidates(), after);

  // The callback and sentinel of the rendered feed observed last (tests use these)
  unsafeWindow.__bskyNavGetLoadMoreCallback = () =>
    unsafeWindow.__bskyNavGetLoadMoreTarget()?.callback ?? null;
  unsafeWindow.__bskyNavGetLoadMoreSentinel = () =>
    unsafeWindow.__bskyNavGetLoadMoreTarget()?.sentinel ?? null;

  class ProxyIntersectionObserver {
    constructor(callback, options) {
      this.callback = callback;
      this.options = options;

      // Create the real observer with filtered callback
      this.realObserver = new OriginalIntersectionObserver((entries, observer) => {
        if (!disableLoadMore) {
          // If not disabled, pass through all entries
          callback(entries, observer);
          return;
        }

        // Filter out entries that appear to be infinite scroll triggers
        const filteredEntries = entries.filter((entry) => {
          const target = entry.target;

          // Always pass through our own observers (items with .thread or .item class)
          if (target.classList && (
            target.classList.contains('thread') ||
            target.classList.contains('item')
          )) {
            return true;
          }

          // Skip if it's a loading/sentinel element for infinite scroll
          // These are typically empty divs or divs with specific styles at the end of lists
          if (target.matches && (
            // Common infinite scroll sentinel patterns
            target.matches('[data-testid="feedLoadMore"]') ||
            target.matches('[data-testid*="loader"]') ||
            target.matches('[data-testid*="Loader"]') ||
            // Empty divs used as sentinels often have minimal height
            (target.tagName === 'DIV' && target.children.length === 0 && target.offsetHeight < 50)
          )) {
            // Check if this is intersecting (would trigger load)
            if (entry.isIntersecting) {
              return false;
            }
          }
          return true;
        });

        // Only call callback if there are remaining entries
        if (filteredEntries.length > 0) {
          callback(filteredEntries, observer);
        }
      }, options);
    }

    observe(target) {
      // Detect when an observer starts watching feed sentinel elements
      // This helps us identify the correct load-more callback
      if (target && target.matches) {
        const isFeedSentinel =
          target.matches('[data-testid="feedLoadMore"]') ||
          target.matches('[data-testid*="loader"]') ||
          target.matches('[data-testid*="Loader"]') ||
          // Empty divs near feed content are often sentinels. Not a list row: bsky.app
          // observes each row to mark it seen, and a row can render nothing
          (target.tagName === 'DIV' &&
            target.children.length === 0 &&
            !target.hasAttribute('data-list-row'));

        if (isFeedSentinel) {
          loadMoreSentinels.add(target, this.callback);
          (this.sentinels ??= new Set()).add(target);
        }
      }
      this.realObserver.observe(target);
    }

    unobserve(target) {
      if (this.sentinels?.delete(target)) loadMoreSentinels.remove(target, this.callback);
      this.realObserver.unobserve(target);
    }

    disconnect() {
      for (const target of this.sentinels ?? []) loadMoreSentinels.remove(target, this.callback);
      this.sentinels?.clear();
      this.realObserver.disconnect();
    }

    takeRecords() {
      return this.realObserver.takeRecords();
    }
  }

  // Replace global IntersectionObserver
  unsafeWindow.IntersectionObserver = ProxyIntersectionObserver;
})();

const screenPredicateMap = {
  search: (element) => $(element).find('div[data-testid="searchScreen"]').length,
  notifications: (element) => $(element).find('div[data-testid="notificationsScreen"]').length,
  chat: (element) => $(element).find('div:contains("Messages")').length,
  feeds: (element) => $(element).find('div[data-testid="FeedsScreen"]').length,
  lists: (element) => $(element).find('div[data-testid="listsScreen"]').length,
  profile: (element) => $(element).find('div[data-testid="profileScreen"]').length,
  settings: (element) => $(element).find('a[aria-label="Account"]').length,
  home: (element) => true,
};

function getScreenFromElement(element) {
  for (const [page, predicate] of Object.entries(screenPredicateMap)) {
    if (predicate(element)) {
      return page;
    }
  }
  // console.log(element[0].outerHTML)
  return 'unknown';
}

function startNavigator() {
  let monitor_interval = null;
  let current_url = null;
  const items = { feed: [], post: [] };
  const indexes = { feed: 0, post: 0 };
  let context = null;
  const num_items = { feed: 0, post: 0 };
  const func = null;

  const SCREEN_SELECTOR = 'main > div > div > div';

  function parseRulesConfig(configText) {
    const lines = configText.split('\n');
    const rules = {};
    let rulesName = null;

    for (let line of lines) {
      line = line.trim();
      if (!line || line.startsWith(';') || line.startsWith('#')) continue;

      const sectionMatch = line.match(/^\[([^\]]+?)(?:\s*(?:->|→)\s*(.*?))?\]$/);
      if (sectionMatch) {
        rulesName = sectionMatch[1].trim();
        const backingList = sectionMatch[2]?.trim() || null;
        rules[rulesName] = [];
        if (!rules._backingLists) rules._backingLists = {};
        if (backingList) rules._backingLists[rulesName] = backingList;
        continue;
      }

      if (!rulesName) continue;

      // "allow all" / "deny all" take no value (as written by the ConfigModal serializer)
      const allMatch = line.match(/^(allow|deny)\s+all$/);
      if (allMatch) {
        rules[rulesName].push({ action: allMatch[1], type: 'all', value: '' });
        continue;
      }

      // Match explicit allow/deny rules (including include and list types)
      const ruleMatch = line.match(/(allow|deny) (all|from|content|include|list) "?([^"]+)"?/);
      if (ruleMatch) {
        const [_, action, type, value] = ruleMatch;
        rules[rulesName].push({ action, type, value });
        continue;
      }

      // **Shortcut Parsing**
      if (line.startsWith('$')) {
        // Interpret "$category" as "allow include category"
        rules[rulesName].push({ action: 'allow', type: 'include', value: line.substring(1) });
      } else if (line.startsWith('&')) {
        // Interpret "&listname" or '&"list name"' as "allow list listname"
        const listMatch = line.match(/^&"?([^"]+)"?$/);
        if (listMatch) {
          rules[rulesName].push({ action: 'allow', type: 'list', value: listMatch[1] });
        }
      } else if (line.startsWith('@')) {
        // Interpret "@foo" as "allow author 'foo'"
        rules[rulesName].push({ action: 'allow', type: 'from', value: line });
      } else {
        // Any other string is interpreted as "allow content 'foobar'"
        rules[rulesName].push({ action: 'allow', type: 'content', value: line });
      }
    }
    return rules;
  }

  function onConfigInit() {
    const stateManagerConfig = {
      stateSyncEnabled: config.get('stateSyncEnabled'),
      stateSyncConfig: config.get('stateSyncConfig'),
      stateSaveTimeout: config.get('stateSaveTimeout'),
      stateSyncTimeout: config.get('stateSyncTimeout'),
      maxEntries: config.get('historyMax'),
      clearskyEnabled: config.get('clearskyEnabled'),
    };

    // Update the IntersectionObserver proxy with the config value
    if (unsafeWindow.__bskyNavSetDisableLoadMore) {
      unsafeWindow.__bskyNavSetDisableLoadMore(config.get('disableLoadMoreOnScroll'));
    }

    // Left nav sidebar mode only needs config, so set it up before state loads
    // (avoids the nav flashing in before it collapses)
    leftSidebar = new LeftSidebar(config, { onLayoutChange: refreshLayoutDependents });

    // If the state never loads, no handler activates to process (and show) the posts
    state.init(constants.STATE_KEY, stateManagerConfig, onStateInit, () => {
      document.getElementById('feedLoadingIndicator')?.remove();
      document.body.classList.remove('bsky-nav-loading-enabled', constants.HIDE_UNPROCESSED_CLASS);
    });
  }

  /**
   * Re-measure UI that is positioned relative to the content column after its position
   * or width changes (left sidebar collapsed/expanded, mode changed, window resized).
   */
  function refreshLayoutDependents() {
    uiManager?.placeBar();
    placeSidecar();
    scheduleMap();
  }

  const currentItemHandler = () =>
    Object.values(handlers ?? {}).find((h) => h instanceof ItemHandler && h.isCurrentHandler());

  /** Place the fixed sidecar, its line and its button, which end above the status bar's list. */
  function placeSidecar() {
    const handler = currentItemHandler();
    if (!handler) return;
    if ($('#fixed-sidecar-panel').hasClass('visible')) {
      handler.positionFixedSidecarPanel();
      handler.updateSidecarConnector();
    }
    if ($('#fixed-sidecar-toggle').hasClass('visible')) handler.positionFixedSidecarToggle();
  }

  let mapFrame = null;

  /**
   * Draw the feed map anew: its viewport indicator and zoom connector are drawn in pixels. That goes
   * through every post, and a resize asks for it several times a frame.
   */
  function scheduleMap() {
    mapFrame ??= window.requestAnimationFrame(() => {
      mapFrame = null;
      currentItemHandler()?.updateScrollPosition?.();
    });
  }

  document.addEventListener(BAR_CHANGED_EVENT, ({ detail }) => {
    // At once, or the sidecar would be over the opening list for a frame
    placeSidecar();
    if (detail?.isMoved) scheduleMap();
  });

  /**
   * The watched-thread check interval in ms. ConfigModal stores number inputs as raw strings
   * without enforcing min/max, so clamp to 1-60 minutes (default 3).
   */
  function watchIntervalMs(config) {
    const minutes = Number(config.get('watchCheckInterval')) || 3;
    return Math.min(60, Math.max(1, minutes)) * 60000;
  }

  /** Whether new watches report reposts / quotes too (and what older watches follow). */
  function watchFollow(config) {
    return { reposts: !!config.get('watchReposts'), quotes: !!config.get('watchQuotes') };
  }

  /** The settings the topic service follows, from `settings` or anything else with its `get`. */
  function topicSettings(settings) {
    return {
      enabled: settings.get('trendingTopics'),
      alertsOn: settings.get('topicAlerts'),
      // The bar has the others. By this tab's own settings, as what is saved elsewhere brings no bar here
      matchesOnly: hasTopicsBar(config),
      filters: {
        keywords: parseFilterList(settings.get('topicKeywords')),
        categories: parseFilterList(settings.get('topicCategories')),
      },
      toastsOn: settings.get('toastNotifications') && settings.get('watchToasts'),
      searchOn: settings.get('topicSearch'),
      repliesOn: settings.get('topicReplies'),
    };
  }

  /**
   * What the tag service follows, in the same way, with the muted topics as stored now. Tags need
   * the topics to be read.
   */
  function tagSettings(config) {
    const badgesOn = Boolean(config.get('topicBadges'));
    const topicsOn = Boolean(config.get('trendingTopics'));
    return { enabled: badgesOn && topicsOn, badgesOn, topicsOn, mutes: topicService.getMutes() };
  }

  /** The settings as stored now: `config` misses what other tabs have saved since. */
  function storedConfig() {
    const stored = readStoredConfig();
    return { get: (key) => stored[key] ?? config.defaults[key] };
  }

  const storedTopicSettings = () => topicSettings(storedConfig());

  /** The settings the news service follows, as stored now. */
  function storedNewsSettings() {
    const stored = storedConfig();
    return {
      repliesOn: Boolean(stored.get('newsReplies')),
      likesOn: Boolean(stored.get('newsLikes')),
      toastsOn: Boolean(stored.get('toastNotifications')),
    };
  }

  // The Watched tab on /notifications; created in onStateInit
  let watchedTab = null;

  /** Offer the Watched tab while it has threads or topics to show. */
  function syncWatchedTab() {
    if (config.get('watchThreads') || config.get('trendingTopics')) watchedTab?.start();
    else watchedTab?.stop();
  }

  // Looks at what the Notifications page shows, for the news; set in onStateInit
  let updateNotificationsPage = null;

  /** The account bsky.app is signed in as, which can be another than the app password's. */
  function pageAccountDid() {
    try {
      return bskyAccountDid(window.localStorage.getItem('BSKY_STORAGE'));
    } catch {
      return null;
    }
  }

  // Stops the unseen-replies badge on the Notifications nav link, or null when it is off
  let stopWatchBadge = null;

  /** Show the nav badge when watching is on, remove it when off. */
  function syncWatchBadge() {
    const on = !!config.get('watchThreads');
    if (on && !stopWatchBadge) stopWatchBadge = startWatchBadge(watchService);
    else if (!on && stopWatchBadge) {
      stopWatchBadge();
      stopWatchBadge = null;
    }
  }

  /** Turn the timestamp age styling on or off and re-level the tagged timestamps. */
  function syncTimestampAge() {
    const root = document.documentElement;
    if (config.get('timestampAgeHighlight')) root.setAttribute('data-bsky-nav-ts-age', '');
    else root.removeAttribute('data-bsky-nav-ts-age');
    const colorVars = timestampAgeColorVars({
      themeColors: config.get('timestampAgeThemeColors'),
      freshColor: config.get('timestampAgeFreshColor'),
      oldColor: config.get('timestampAgeOldColor'),
    });
    for (const name of ['--bsky-nav-ts-fresh', '--bsky-nav-ts-old']) {
      if (colorVars[name]) root.style.setProperty(name, colorVars[name]);
      else root.style.removeProperty(name);
    }
    refreshTimestampAges(document, Date.now(), periodToMs(config.get('timestampAgePeriod')));
  }

  /** Re-level timestamps as time passes, only while the highlight is on. */
  function refreshTimestampAgesIfOn() {
    if (config.get('timestampAgeHighlight') && document.visibilityState === 'visible') {
      refreshTimestampAges(document, Date.now(), periodToMs(config.get('timestampAgePeriod')));
    }
  }

  function onConfigSave() {
    // config is the editing source of truth for rules; state.rulesConfig carries them
    // through remote sync and is copied back into config on load, so keep it in step
    // before saving (otherwise a stale state copy reverts the edit on reload)
    const savedRulesConfig = config.get('rulesConfig');
    if (state.rulesConfig !== savedRulesConfig) {
      state.stateManager.updateState({ rulesConfig: savedRulesConfig });
    }
    state.stateManager.saveStateImmediately(true, true);
    // Fetch the Skylens most-blocked lists if just enabled (no-op if disabled or cache is fresh)
    state.stateManager.updateBlockList(config.get('clearskyEnabled'));
    updateRightSidebarClass();
    watchService.applyConfig({
      enabled: config.get('watchThreads'),
      intervalMs: watchIntervalMs(config),
      follow: watchFollow(config),
    });
    // Bells and the hide-read exemption follow the "Watch threads" setting on loaded items
    document.dispatchEvent(new window.CustomEvent(WATCH_CHANGED_EVENT));
    newsService.applyConfig();
    topicService.applyConfig(topicSettings(config));
    tagService.applyConfig(tagSettings(config));
    syncWatchedTab();
    document.dispatchEvent(new window.CustomEvent(TOPICS_CHANGED_EVENT));
    syncWatchBadge();
    syncTimestampAge();
    // Update content width dynamically
    // (also re-applies the left sidebar mode against the new width)
    updateContentWidth();
    // Markdown links: add or remove the composer preview without a reload
    markdownComposer?.refresh();
    // Recreate toast container with new position
    if (config.get('toastNotifications')) {
      createToastContainer();
    }
    config.close();

    // Refresh rules UI after modal closes
    setTimeout(() => {
      if (handlers) {
        for (const handler of Object.values(handlers)) {
          if (handler.isActive() && typeof handler.onRulesChanged === 'function') {
            handler.onRulesChanged();
          }
          // Sidecar width or content width may have changed
          if (
            handler.isActive() &&
            typeof handler.positionFixedSidecarPanel === 'function' &&
            $('#fixed-sidecar-panel').hasClass('visible')
          ) {
            handler.positionFixedSidecarPanel();
            handler.updateSidecarConnector?.();
          }
        }
      }
    }, 100);
  }

  // Keep the class that hides the right sidebar in step with the setting. Set at every
  // window width, so it already applies if a narrow window is widened.
  function updateRightSidebarClass() {
    document.body.classList.toggle('bsky-nav-hide-right-sidebar', !!config.get('hideRightSidebar'));
  }

  // Write the post width CSS. The rules are limited to desktop widths, so this can run at
  // any window width and they take effect if a narrow window is widened.
  function updateContentWidthStyle() {
    const hideRightSidebar = config.get('hideRightSidebar');
    const maxWidth = config.get('postWidthDesktop');
    const contentWidth = maxWidth || 600;

    // Scope every override off the Messages screen; :where() adds no specificity
    const scope = `:where(body:not(.${constants.MESSAGES_ROUTE_CLASS}))`;

    const styleId = 'bsky-nav-width-style';
    let styleEl = document.getElementById(styleId);

    if (hideRightSidebar && contentWidth !== 600) {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = styleId;
        document.head.appendChild(styleEl);
      }

      const compactLayout = config.get('compactLayout');

      if (compactLayout) {
        // Nav is 240px wide on desktop, ~80px when collapsed (<=1300px width)
        const navWidthFull = 240;
        const navWidthCollapsed = 80;
        const gap = 20;
        styleEl.textContent = `
          @media (min-width: 801px) {
            /* Desktop: full nav width */
            @media (min-width: 1301px) {
              ${scope} main[role="main"] [style*="max-width: 600px"],
              ${scope} main[role="main"] [style*="max-width:600px"] {
                max-width: ${contentWidth}px !important;
                margin-left: ${navWidthFull + gap}px !important;
                margin-right: auto !important;
                transform: none !important;
              }
            }
            /* Narrow: collapsed nav width */
            @media (max-width: 1300px) {
              ${scope} main[role="main"] [style*="max-width: 600px"],
              ${scope} main[role="main"] [style*="max-width:600px"] {
                max-width: ${contentWidth}px !important;
                margin-left: ${navWidthCollapsed + gap}px !important;
                margin-right: auto !important;
                transform: none !important;
              }
            }
            ${scope} div[data-testid="homeScreenFeedTabs"] {
              width: 100% !important;
            }
            /* Position nav from left edge instead of center-relative */
            ${scope} nav[role="navigation"] {
              left: 0 !important;
              transform: none !important;
              padding-left: 20px !important;
            }
          }
        `;
      } else {
        // Original centered layout with shift
        const extraWidth = contentWidth - 600;
        const shiftRight = Math.floor(extraWidth / 2);
        styleEl.textContent = `
          @media (min-width: 801px) {
            ${scope} main[role="main"] [style*="max-width: 600px"],
            ${scope} main[role="main"] [style*="max-width:600px"] {
              max-width: ${contentWidth}px !important;
              transform: translateX(${shiftRight}px) !important;
            }
            ${scope} div[data-testid="homeScreenFeedTabs"] {
              width: 100% !important;
            }
          }
        `;
      }
    } else if (styleEl) {
      // Remove width styles if sidebar not hidden or width is default
      styleEl.textContent = '';
    }
  }

  // Update content width CSS - can be called on config save
  function updateContentWidth() {
    updateContentWidthStyle();

    // Apply post max height setting
    updatePostMaxHeight();
    setFitPostsEnabled(!!config.get('fitPostsToScreen'));

    // The left sidebar's layout is derived from the content width, and the status bar follows it
    document.dispatchEvent(new window.CustomEvent(LAYOUT_CHANGED_EVENT));
  }

  function updatePostMaxHeight() {
    const postMaxHeight = config.get('postMaxHeight');
    const styleId = 'bsky-nav-post-height-style';
    let styleEl = document.getElementById(styleId);

    if (postMaxHeight && postMaxHeight !== 'Off') {
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = styleId;
        document.head.appendChild(styleEl);
      }

      // Collapse unfocused posts, expand when selected
      styleEl.textContent = `
        /* Collapse unfocused posts */
        div[data-testid="contentHider-post"] {
          max-height: ${postMaxHeight} !important;
          overflow: hidden !important;
          position: relative !important;
        }
        /* Fade overlay to indicate more content */
        div[data-testid="contentHider-post"]::after {
          content: '';
          position: absolute;
          bottom: 0;
          left: 0;
          right: 0;
          height: 40px;
          background: linear-gradient(transparent, var(--bsky-nav-bg));
          pointer-events: none;
        }
        /* Expand when post is selected */
        .item-selection-active div[data-testid="contentHider-post"],
        .item-selection-child-focused div[data-testid="contentHider-post"] {
          max-height: none !important;
          overflow: visible !important;
        }
        .item-selection-active div[data-testid="contentHider-post"]::after,
        .item-selection-child-focused div[data-testid="contentHider-post"]::after {
          display: none;
        }
      `;
    } else if (styleEl) {
      // Remove height styles if disabled
      styleEl.textContent = '';
    }
  }

  // ==========================================================================
  // Toast Notifications
  // ==========================================================================

  let toastContainer = null;
  // Whether the container was made in a tab that loaded with toasts off: it shows none of watches
  let noWatchToasts = false;

  /**
   * Initialize the toast notification system
   * @param {BlueskyAPI} api - The API instance the notifications come from
   */
  function initToastNotifications(api) {
    if (!config.get('toastNotifications')) {
      return;
    }

    // Create toast container
    createToastContainer();

    // In test mode, show the most recent notification after a short delay
    if (api && config.get('toastTestMode')) {
      setTimeout(() => {
        fetchAndShowTestNotification();
      }, 2000);
    }
  }

  /**
   * Create the toast container element
   * @param {{withoutWatches?: boolean}} [options] - `withoutWatches`: show none of watched threads
   */
  function createToastContainer({ withoutWatches = false } = {}) {
    noWatchToasts = withoutWatches;
    if (toastContainer) {
      toastContainer.remove();
    }

    const position = config.get('toastPosition') || 'Top Right';
    const positionClass = position.toLowerCase().replace(' ', '-');

    toastContainer = $(`<div class="bsky-nav-toast-container ${positionClass}"></div>`);
    $('body').append(toastContainer);

    // Setup keyboard handler (remove first to avoid duplicates)
    $(document).off('keydown.toastDismiss');
    setupToastKeyboardHandler();
  }

  // Dismissing toasts only hides them: what they tell stays in the notification bar

  /** Dismiss the oldest visible toast notification */
  function dismissOldestToast() {
    if (!toastContainer) return;
    const $oldest = toastContainer.find('.bsky-nav-toast').first();
    if ($oldest.length) removeToast($oldest);
  }

  /** Dismiss all visible toast notifications */
  function dismissAllToasts() {
    if (!toastContainer) return;
    toastContainer.find('.bsky-nav-toast').each((_, toast) => removeToast($(toast)));
  }

  /**
   * Setup keyboard listener for toast dismissal
   */
  function setupToastKeyboardHandler() {
    $(document).on('keydown.toastDismiss', (e) => {
      // Only handle 'x' or 'X' key
      if (e.key !== 'x' && e.key !== 'X') return;

      // Skip if user is typing in an input field
      if (utils.isUserTyping()) return;

      // Skip if a modal is open
      if (utils.isModalOpen()) return;

      // X (shift) dismisses all toasts, x dismisses oldest
      if (e.key === 'X') {
        dismissAllToasts();
      } else {
        dismissOldestToast();
      }
    });
  }

  /**
   * Show a toast notification
   */
  function showToast(notification) {
    if (!toastContainer || !notification) return;
    if (noWatchToasts && notification.kind === 'watch') return;

    const iconSvgs = {
      like: '<svg fill="none" viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M12.489 21.372c8.528-4.78 10.626-10.47 9.022-14.47-.779-1.941-2.414-3.333-4.342-3.763-1.697-.378-3.552.003-5.169 1.287-1.617-1.284-3.472-1.665-5.17-1.287-1.927.43-3.562 1.822-4.34 3.764-1.605 4 .493 9.69 9.021 14.47a1 1 0 0 0 .978 0Z"></path></svg>',
      repost: '<svg fill="none" viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M17.957 2.293a1 1 0 1 0-1.414 1.414L17.836 5H6a3 3 0 0 0-3 3v3a1 1 0 1 0 2 0V8a1 1 0 0 1 1-1h11.836l-1.293 1.293a1 1 0 0 0 1.414 1.414l2.47-2.47a1.75 1.75 0 0 0 0-2.474l-2.47-2.47ZM20 12a1 1 0 0 1 1 1v3a3 3 0 0 1-3 3H6.164l1.293 1.293a1 1 0 1 1-1.414 1.414l-2.47-2.47a1.75 1.75 0 0 1 0-2.474l2.47-2.47a1 1 0 0 1 1.414 1.414L6.164 17H18a1 1 0 0 0 1-1v-3a1 1 0 0 1 1-1Z"></path></svg>',
      reply: '<svg fill="none" viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M20.002 7a2 2 0 0 0-2-2h-12a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2a1 1 0 0 1 1 1v1.918l3.375-2.7a1 1 0 0 1 .625-.218h5a2 2 0 0 0 2-2V7Zm2 8a4 4 0 0 1-4 4h-4.648l-4.727 3.781A1.001 1.001 0 0 1 7.002 22v-3h-1a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4h12a4 4 0 0 1 4 4v8Z"></path></svg>',
      follow: '<svg fill="none" viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM6 8a6 6 0 1 1 12 0A6 6 0 0 1 6 8Zm2 10a3 3 0 0 0-3 3 1 1 0 1 1-2 0 5 5 0 0 1 5-5h8a5 5 0 0 1 5 5 1 1 0 1 1-2 0 3 3 0 0 0-3-3H8Z"></path></svg>',
      mention: '<svg fill="none" viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M12 4a8 8 0 1 0 4.906 14.32 1 1 0 0 1 1.218 1.588A10 10 0 1 1 22 12v1.5a3.5 3.5 0 0 1-6.063 2.395A5 5 0 1 1 17 12v1.5a1.5 1.5 0 0 0 3 0V12a8 8 0 0 0-8-8Zm3 8a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z"></path></svg>',
      quote: '<svg fill="none" viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M10 7H6a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h2v2a2 2 0 0 1-2 2 1 1 0 1 0 0 2 4 4 0 0 0 4-4V9a2 2 0 0 0-2-2Zm10 0h-4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h2v2a2 2 0 0 1-2 2 1 1 0 1 0 0 2 4 4 0 0 0 4-4V9a2 2 0 0 0-2-2Z"></path></svg>',
      watch: '<svg fill="none" viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M12 2a7 7 0 0 0-7 7v3.586l-1.707 1.707A1 1 0 0 0 4 16h16a1 1 0 0 0 .707-1.707L19 12.586V9a7 7 0 0 0-7-7Zm-3 16a3 3 0 0 0 6 0H9Z"></path></svg>',
    };

    // Slider position maps to actual seconds: 1, 2, 3, 4, 5, 10, 15, 30, 60, 300, Infinity
    const durationValues = [1, 2, 3, 4, 5, 10, 15, 30, 60, 300, Infinity];
    const sliderPos = config.get('toastDuration') ?? 4; // default position 4 = 5 seconds
    const durationSeconds = durationValues[sliderPos] ?? 5;
    // Infinity means "Until dismissed" (null duration skips auto-remove)
    const duration = durationSeconds === Infinity ? null : durationSeconds * 1000;

    const esc = utils.escapeHtml;
    const $toast = $(`
      <div class="bsky-nav-toast" data-toast-kind="${esc(notification.kind || '')}">
        <div class="bsky-nav-toast-icon ${esc(notification.type)}">
          ${iconSvgs[notification.type] || ''}
        </div>
        <div class="bsky-nav-toast-content">
          <div class="bsky-nav-toast-header">
            ${notification.avatar ? `<img class="bsky-nav-toast-avatar" src="${esc(notification.avatar)}" alt="">` : ''}
            <span class="bsky-nav-toast-author">${esc(notification.author || 'Someone')}</span>
            ${notification.handle ? `<span class="bsky-nav-toast-handle">@${esc(notification.handle)}</span>` : ''}
          </div>
          <span class="bsky-nav-toast-action">${esc(notification.action)}</span>
          ${notification.preview ? `<div class="bsky-nav-toast-preview">${esc(notification.preview)}</div>` : ''}
          ${notification.time ? `<span class="bsky-nav-toast-time">${esc(notification.time)}</span>` : ''}
        </div>
        <button class="bsky-nav-toast-close" aria-label="Dismiss">×</button>
      </div>
    `);

    // Click runs the toast's own action if it has one, else opens the notifications page
    $toast.on('click', (e) => {
      if (!$(e.target).is('.bsky-nav-toast-close')) {
        if (notification.onClick) {
          notification.onClick();
        } else {
          window.location.href = '/notifications';
        }
        removeToast($toast);
      }
    });

    $toast.find('.bsky-nav-toast-close').on('click', (e) => {
      e.stopPropagation();
      removeToast($toast);
    });

    toastContainer.append($toast);

    // Animate in
    setTimeout(() => $toast.addClass('visible'), 10);

    // Auto-remove after duration (unless "Until dismissed")
    if (duration !== null) {
      setTimeout(() => removeToast($toast), duration);
    }
  }

  /**
   * Remove a toast with animation
   * @param {jQuery} $toast - The toast element to remove
   */
  function removeToast($toast) {
    $toast.removeClass('visible');
    setTimeout(() => $toast.remove(), 300);
  }

  /** Show toasts for Bluesky's own notifications */
  function showNewsToasts(toasts) {
    // Toasts may have been turned on in another tab, after this one loaded without them
    if (!toastContainer) createToastContainer({ withoutWatches: true });
    for (const { item, subject } of toasts) showToast(buildNewsToast(item, subject, Date.now()));
  }

  /**
   * Fetch and show the most recent notification for testing
   */
  async function fetchAndShowTestNotification() {
    try {
      const latest = await newsService.fetchLatest();
      if (latest) showNewsToasts([latest]);
    } catch (error) {
      console.error('Toast test: Failed to fetch notification:', error);
    }
  }

  function onStateInit() {
    let widthWatcher;
    let api;

    if (
      config.get('atprotoService') &&
      config.get('atprotoIdentifier') &&
      config.get('atprotoPassword')
    ) {
      api = new BlueskyAPI(
        config.get('atprotoService'),
        config.get('atprotoIdentifier'),
        config.get('atprotoPassword')
      );
      // FIXME: async race condition
      api.login().catch((error) => {
        console.warn('Bluesky API login failed:', error);
        // Footers rendered before the failure can't like or repost either
        const reason = actionsDisabledReason(api);
        if (reason) disableSidecarActions(reason);
      });
      markdownBackupApi = api;
    }

    // Like and repost buttons in the script's own post footers (sidecar, unrolled threads)
    installSidecarActions({ api });

    // Initialize list cache for rule filtering
    let listCache = null;
    if (api) {
      listCache = new ListCache(api);
    }

    // Store in state for access by handlers
    state.listCache = listCache;

    // Watched threads. Handlers read watchService when they activate, so set it up first.
    // Remote watch sync rides on state sync, but never after the remote state failed to
    // load (state.init only calls onStateInit once that load has settled)
    const stateManager = state.stateManager;
    const remote =
      stateManager.config.stateSyncEnabled && !stateManager.remoteStateLoadFailed
        ? {
            enabled: true,
            queryAll: (query) => stateManager.executeRemoteQueryAll(query),
            exec: (query) => stateManager.postRemoteQuery(query),
          }
        : null;
    const storage = {
      getValue: GM_getValue,
      setValue: GM_setValue,
      remote,
      timers: {
        setTimeout: (fn, ms) => window.setTimeout(fn, ms),
        clearTimeout: (id) => window.clearTimeout(id),
        now: () => Date.now(),
      },
    };
    const watchStore = new WatchStore(storage);
    watchService.init({
      store: watchStore,
      api,
      enabled: config.get('watchThreads'),
      intervalMs: watchIntervalMs(config),
      follow: watchFollow(config),
      selfDid: () => api?.agent?.session?.did ?? null,
      readTimeOf: (postId) => state.seen?.[postId],
      wasToasted: (uri) => newsService.wasToasted(uri),
      // Clicking a watch toast opens the thread, which clears no replies or quotes
      showToasts: (toasts) => {
        // As stored: another tab may have changed it
        if (!storedConfig().get('watchToasts')) return;
        for (const t of toasts) {
          showToast({
            ...t,
            onClick: () => {
              // Toast URLs come from watch records, which remote sync can deliver
              const path = safeAppPath(t.url);
              if (path !== '#') window.location.href = path;
            },
          });
        }
      },
      notify: () => {
        // Before the page draws what a watch has just taken in
        newsService.noteWatches();
        document.dispatchEvent(new window.CustomEvent(WATCH_CHANGED_EVENT));
      },
    });
    const blueskyUnread = connectBlueskyUnread({ onAllSeen: () => newsService.noteAllSeen() });
    newsService.init({
      ...storage,
      listValues: GM_listValues,
      api,
      getSettings: storedNewsSettings,
      readTimeOf: (postId) => state.seen?.[postId],
      takenPosts: (posts) => watchService.takenPosts(posts),
      listedUnwatched: () => watchService.listedUnwatched(),
      dismissPosts: (uris) => watchService.dismissPosts(uris),
      isPageAccount: (did) => pageAccountDid() === did,
      showUnread: (count, did) => {
        if (pageAccountDid() === did) blueskyUnread.show(count);
      },
      showToasts: showNewsToasts,
      notify: () => document.dispatchEvent(new window.CustomEvent(NEWS_CHANGED_EVENT)),
    });
    // New replies live in the watch record; older versions kept the ones just seen here
    removeLegacySeenBatches(() => window.localStorage);
    watchService.startSync().catch((error) => {
      console.error('Failed to sync watched threads:', error);
    });
    // For topics and tags without an app password
    const publicApi = createPublicApi({
      fetch: (...args) => window.fetch(...args),
      timers: storage.timers,
    });
    const topicSource = createTopicSource({ api, publicApi, timers: storage.timers });
    topicService.init({
      store: new RecordStore({ ...storage, adapter: topicAdapter }),
      muteStore: new RecordStore({ ...storage, adapter: muteAdapter }),
      source: topicSource,
      ...topicSettings(config),
      getSettings: storedTopicSettings,
      getTagReads: () => tagService.getTagReads(),
      areTagsOn: () => tagService.areBadgesOn(),
      // Clicking a topic toast opens its topic in the Watched tab, or the trending list
      showToasts: (toasts) => {
        // Toasts may have been turned on in another tab, after this one loaded without them
        if (!toastContainer) createToastContainer({ withoutWatches: true });
        for (const t of toasts) {
          const detail = t.openTopicId ? { topicId: t.openTopicId } : { section: 'trending' };
          showToast({
            ...t,
            onClick: () =>
              document.dispatchEvent(new window.CustomEvent(OPEN_WATCHED_TAB_EVENT, { detail })),
          });
        }
      },
      notify: () => document.dispatchEvent(new window.CustomEvent(TOPICS_CHANGED_EVENT)),
      getValue: storage.getValue,
      setValue: storage.setValue,
      timers: storage.timers,
    });
    topicService.startSync().catch((error) => {
      console.error('Failed to sync watched and muted topics:', error);
    });
    const pendingClears = new PendingClears();
    pendingClears.start({ ...storage, watchService, topicService, newsService });
    const postFacts = new PostFacts({
      api: api ?? publicApi,
      timers: storage.timers,
      isWanted: () => tagService.isCollecting(),
      isListed: (uri) => tagService.isListed(uri),
    });
    tagService.init({
      createStore: () => new CollectionStore({ timers: storage.timers }),
      facts: postFacts,
      topics: topicService,
      ...tagSettings(config),
      getSettings: () => tagSettings(storedConfig()),
      notify: () => document.dispatchEvent(new window.CustomEvent(TAGS_CHANGED_EVENT)),
      timers: storage.timers,
    });
    document.addEventListener(TOPICS_CHANGED_EVENT, () => tagService.topicsChanged());
    watchedTab = new WatchedTab({ service: watchService, topics: topicService, config });
    syncWatchedTab();
    updateNotificationsPage = watchNotificationsPage({
      watchedTab,
      onPage: (page) => newsService.setNotificationsPage(page),
    });
    syncWatchBadge();
    syncTimestampAge();
    // Ages advance while the page is open
    setInterval(refreshTimestampAgesIfOn, 60000);
    document.addEventListener('visibilitychange', refreshTimestampAgesIfOn);

    // Initialize mobileView early so handlers can use it in their constructors
    state.mobileView = window.innerWidth <= 800;

    // FIXME: ordering of these is important since posts can tbe in profiles
    handlers = {
      feed: new FeedItemHandler('feed', config, state, api, constants.FEED_ITEM_SELECTOR),
      post: new PostItemHandler('post', config, state, api, constants.POST_ITEM_SELECTOR),
      profile: new ProfileItemHandler('profile', config, state, api, constants.FEED_ITEM_SELECTOR),
      saved: new SavedItemHandler('saved', config, state, api, constants.FEED_ITEM_SELECTOR),
      input: new Handler('input', config, state, api),
      // Pages no item handler matches (notifications, search, chat, settings...) still need
      // the global shortcuts (Alt+H/N/..., Alt+., Alt+B, ?)
      default: new Handler('default', config, state, api),
    };

    // Tells which thread a post is in, for leaving watched ones out when muting
    handlers.feed.postFacts = postFacts;
    handlers.feed.storedSetting = (key) => storedConfig().get(key);

    // Immediately hide loading indicator if no feed/item handler matches current URL
    // This handles pages like notifications, lists, search, settings
    // Exclude 'input' handler as it always returns true
    const hasActiveItemHandler = ['feed', 'post', 'profile', 'saved']
      .some(name => handlers[name]?.isActive());
    if (!hasActiveItemHandler) {
      const indicator = document.getElementById('feedLoadingIndicator');
      if (indicator) indicator.remove();
      document.body.classList.remove('bsky-nav-loading-enabled', constants.HIDE_UNPROCESSED_CLASS);
      document.body.classList.add('bsky-nav-feed-ready');
    }

    // FIXME: find a better place for this
    if (state.rulesConfig) {
      config.set('rulesConfig', state.rulesConfig);
    }
    state.rules = parseRulesConfig(config.get('rulesConfig'));
    // Store the parse function so handlers can use it
    state.parseRulesConfig = parseRulesConfig;

    // Initialize toast notification system (pass API if available)
    initToastNotifications(api);

    // Initialize UIManager for global toolbar and status bar
    uiManager = new UIManager(config);

    // Register UI adapters
    const defaultAdapter = new DefaultUIAdapter();
    const feedAdapter = new FeedUIAdapter();
    const postAdapter = new PostUIAdapter();
    const profileAdapter = new ProfileUIAdapter();
    const savedAdapter = new SavedUIAdapter();
    uiManager.registerAdapter('default', defaultAdapter);
    uiManager.registerAdapter('input', defaultAdapter); // Use default for input context
    uiManager.registerAdapter('feed', feedAdapter);
    uiManager.registerAdapter('saved', savedAdapter);
    uiManager.registerAdapter('post', postAdapter);
    uiManager.registerAdapter('profile', profileAdapter);

    // Initialize UIManager once main element is available
    uiManager.initialize().then(() => {
      // Set initial context based on current URL/page
      if (context && uiManager.isInitialized()) {
        uiManager.setContext(context, handlers[context] || null);
      }
      new NotificationBar().init({
        watchService,
        topicService,
        newsService,
        uiManager,
        storage: () => window.sessionStorage,
        pendingClears,
        // With a login that fails nothing is asked for signed out: that would leave out likes, and
        // show posts by accounts the reader has blocked
        getPosts: async (uris) => {
          if (!api) return publicApi.getPosts(uris);
          await withTimeout(storage.timers, api.login());
          return withTimeout(storage.timers, api.getPosts(uris));
        },
        canShow: (post) => Boolean(api) || !isLoggedInOnly(post),
        markPostsRead: (changes) => markPostsRead(state.stateManager, changes),
        renderOptions: () => ({
          timestampFormat: config.get(
            state.mobileView ? 'postTimestampFormatMobile' : 'postTimestampFormat'
          ),
          actionsDisabledReason: actionsDisabledReason(api),
        }),
        getNewsStyle: () => config.get('barNews'),
        getButtonStyle: () => config.get('barButtonStyle'),
        topicSource,
        isTimedOut: (handle) => handlers.feed.isTimedOut(handle),
        getTopicsBar: () => ({
          isOn: hasTopicsBar(config),
          place: topicsPlaceOf(config.get('topicsBarPosition')),
          seconds: tickerSeconds(config.get('topicsBarSeconds')),
          postCount: tickerPosts(config.get('topicsBarPosts')),
          ...postPlaces(config.get('topicsBarPostsPlace')),
          isReduced: utils.prefersReducedMotion(config),
        }),
      });
    });

    if (config.get('showDebuggingInfo')) {
      const logContainer = $(`<div id="logContainer"></div>`);
      $('body').append(logContainer);
      const logHeader = $(`<div id="logHeader"></div>`);
      logHeader.append($(`<button id="clearLogs"/>Clear</button>`));
      logContainer.append(logHeader);
      logContainer.append($(`<div id="logContent"></div>`));
      $('#clearLogs').on('click', function () {
        $('#logContent').empty(); // Clear the logs
      });

      function appendLog(type, args) {
        const message = `[${type.toUpperCase()}] ${args
          .map((arg) => (typeof arg === 'object' ? JSON.stringify(arg, null, 2) : arg))
          .join(' ')}`;

        $('#logContent').append($('<div style="margin-bottom: 5px;"></div>').text(message));
        $('#logContent').scrollTop($('#logContent')[0].scrollHeight);
      }

      // Override console methods
      const originalConsole = {};
      ['log', 'warn', 'error', 'info'].forEach((type) => {
        originalConsole[type] = console[type];
        unsafeWindow.console[type] = function (...args) {
          appendLog(type, args);
          originalConsole[type].apply(console, args);
        };
      });
      window.console = unsafeWindow.console;
    }

    // Apply accessibility preferences
    function applyAccessibilityStyles() {
      const reducedMotion = config.get('reducedMotion');
      const highContrast = config.get('highContrastMode');
      const focusRingColor = config.get('focusRingColor') || '#1085fe';
      const focusRingWidth = config.get('focusRingWidth') || 2;

      // Build accessibility CSS overrides
      let accessibilityStyles = `:root {
        --focus-ring-color: ${focusRingColor};
        --focus-ring-width: ${focusRingWidth}px;
      }
      @media (prefers-contrast: more) {
        :root {
          --focus-ring-color: var(--bsky-nav-text);
          --focus-ring-width: 3px;
        }
      }`;

      // Override reduced motion if user has explicit preference
      if (reducedMotion === 'Always') {
        accessibilityStyles += `
          :root {
            --transition-duration: 0ms;
            --animation-duration: 0ms;
          }
          *, *::before, *::after {
            animation-duration: 0.01ms !important;
            animation-iteration-count: 1 !important;
            transition-duration: 0.01ms !important;
          }
        `;
      } else if (reducedMotion === 'Never') {
        accessibilityStyles += `
          :root {
            --transition-duration: 200ms;
            --animation-duration: 300ms;
          }
        `;
      }

      // High contrast mode overrides
      if (highContrast) {
        accessibilityStyles += `
          :root {
            --focus-ring-color: var(--bsky-nav-text);
            --focus-ring-width: 3px;
          }
        `;
      }

      // Inject accessibility styles
      let accessibilityStyleEl = document.getElementById('bsky-nav-accessibility-styles');
      if (!accessibilityStyleEl) {
        accessibilityStyleEl = document.createElement('style');
        accessibilityStyleEl.id = 'bsky-nav-accessibility-styles';
        document.head.appendChild(accessibilityStyleEl);
      }
      accessibilityStyleEl.textContent = accessibilityStyles;
    }

    applyAccessibilityStyles();

    // Define the reusable style
    const stylesheet = `

        /* Feed itmes may be sorted, so we hide them visually and show them later */
        div[data-testid$="FeedPage"] ${constants.FEED_LINK_SELECTOR} {
            opacity: 0%;
        }

        ${
          config.get('hideLoadNewButton')
            ? `
            ${constants.LOAD_NEW_BUTTON_SELECTOR} {
                display: none;
            }
            `
            : ``
        }

        ${
          config.get('hideSuggestedFollows')
            ? `
            /* Hide "Suggested for you" section - uses .bsky-nav-suggested-hidden class applied by JS */
            .bsky-nav-suggested-hidden {
                display: none !important;
            }
            `
            : ``
        }

        .item  {
            margin: 3px;
            ${config.get('posts')}
        }

        .item > div {
            border: none;
        }

        .item-selection-active {
            ${config.get('selectionActive')}
        }

        .item-selection-inactive {
            ${config.get('selectionInactive')}
        }

        .item-selection-child-focused {
            ${config.get('selectionChildFocused')}
        }

        .reply-selection-active {
            ${config.get('replySelectionActive')};
        }

        .reply-selection-child-focused {
            outline: none !important;
        }

        .sidecar-collapsed {
            border-right: 3px dashed var(--bsky-nav-accent) !important;
        }

        .sidecar-post {
            ${config.get('replySelectionInactive')}
        }

        /* Sidecar width configuration - only apply when using inline sidecar */
        ${
          config.get('fixedSidecar') !== true && config.get('fixedSidecar') !== 'Fixed'
            ? `
        @media only screen and (min-width: 801px) {
            /* Only narrow items that have sidecar content */
            .item.has-sidecar {
                flex: ${100 - (config.get('sidecarWidthPercent') || 30)} !important;
            }
            .sidecar-replies {
                flex: ${config.get('sidecarWidthPercent') || 30} !important;
            }
            /* Reset item width when inline sidecar is hidden */
            body.inline-sidecar-hidden .item.has-sidecar {
                flex: 1 !important;
            }
            body.inline-sidecar-hidden .sidecar-replies {
                display: none !important;
            }
        }
        `
            : ''
        }

        /* Specificity (0,3,1): .item.item-* beats the show rule
           body.bsky-nav-feed-ready div[data-testid^="feedItem-by-"] { opacity: 1 !important } (0,2,2),
           but stays below the hide rule in style.css
           html body.bsky-nav-hide-unprocessed div[data-testid^="feedItem-by-"]:not([data-bsky-nav-processed]) (0,3,3),
           so items stay hidden until the feed is sorted. */
        html[data-bsky-nav-theme="light"] .item.item-unread {
            ${config.get('unreadPosts')};
            ${config.get('unreadPostsLightMode')};
        }

        html[data-bsky-nav-theme="light"] .item.item-read {
            ${config.get('readPosts')};
            ${config.get('readPostsLightMode')};
        }

        html[data-bsky-nav-theme="dim"] .item.item-unread,
        html[data-bsky-nav-theme="dark"] .item.item-unread {
            ${config.get('unreadPosts')};
            ${config.get('unreadPostsDarkMode')};
        }

        html[data-bsky-nav-theme="dim"] .item.item-read,
        html[data-bsky-nav-theme="dark"] .item.item-read {
            ${config.get('readPosts')};
            ${config.get('readPostsDarkMode')};
        }

        /* The selected post stays at full opacity so the ring keeps its contrast */
        html[data-bsky-nav-theme] .item.item-read.item-selection-active,
        html[data-bsky-nav-theme] .item.item-read.item-selection-child-focused {
            opacity: 1 !important;
        }

        .thread-first {
            margin-top: ${config.get('threadMargin')};
            border-top: 1px var(--bsky-nav-border) solid;
        }

        .thread-last {
            margin-bottom: ${config.get('threadMargin')};
        }

        /* hack to fix last thread item indicator being offset */
        .thread-last div.r-lchren {
            left: 10px;
        }

        div.r-m5arl1 {
            width: ${config.get('threadIndicatorWidth')}px;
            background-color: ${config.get('threadIndicatorColor')} !important;
        }

        div:has(main) {
            overflow-x: clip;
        }

        ${constants.POST_CONTENT_SELECTOR} {
            margin: 1em 1px 1px 1px;
        }

        ${constants.HOME_SCREEN_SELECTOR} .item > div:first-of-type > div:last-of-type > div:last-of-type > div:first-of-type {
            flex: unset !important;
        }



`;

    // Inject the style into the page
    const styleElement = document.createElement('style');
    styleElement.type = 'text/css';
    styleElement.textContent = stylesheet;
    document.head.appendChild(styleElement);

    // Handle window resize events (placeholder for future use)
    function onWindowResize(_element) {
      // Currently unused - can be expanded to handle dynamic width changes
    }

    function updateScreen(screen) {
      if (state.screen == screen) {
        return;
      }
      state.screen = screen;
      if (screen == 'search') {
        if ($(':focus') != $('input[role="search"]')) {
          $('input[role="search"]').focus();
        }
      }
      // Only set up width watcher on desktop
      if (!widthWatcher && !state.mobileView) {
        widthWatcher = waitForElement(constants.WIDTH_SELECTOR, onWindowResize);
      }
    }

    waitForElement(constants.SCREEN_SELECTOR, (element) => {
      updateScreen(getScreenFromElement(element));
      observeVisibilityChange($(element), (isVisible) => {
        if (isVisible) {
          updateScreen(getScreenFromElement(element));
        }
      });
    });

    function setContext(ctx, forceRefresh = false) {
      const contextChanged = context !== ctx;

      // No page handler runs while the focus is in an input or a bsky.app dialog, so none would
      // take the loading cover off it (bsky.app's welcome dialog on a first visit signed out)
      if (ctx === 'input') document.getElementById('feedLoadingIndicator')?.remove();

      if (contextChanged) {
        context = ctx;
        for (const [name, handler] of Object.entries(handlers)) {
          handler.deactivate();
        }
        if (handlers[context]) {
          handlers[context].activate();
        }
      } else if (forceRefresh) {
        // Same context, new URL (e.g. post → post, or Back to a screen Bluesky kept hidden)
        handlers[ctx]?.onUrlChange?.();
      }

      // Always notify UIManager if context changed OR forceRefresh requested
      // This handles URL changes within the same context (e.g., notifications -> search)
      if ((contextChanged || forceRefresh) && uiManager.isInitialized()) {
        uiManager.setContext(ctx, handlers[ctx] || null);
      }
    }

    function setContextFromUrl() {
      const newUrl = window.location.href;
      const urlChanged = newUrl !== current_url;
      current_url = newUrl;

      // The layout width overrides are scoped off the Messages screen by this class
      document.body.classList.toggle(
        constants.MESSAGES_ROUTE_CLASS,
        constants.MESSAGES_PATH_REGEX.test(window.location.pathname)
      );

      // Some screens (e.g. Messages) use a different nav width
      if (urlChanged) leftSidebar?.scheduleApply();

      // Opening a watched post's page marks its new reposts seen. Its replies and quotes clear
      // one by one, as each is read.
      if (urlChanged) {
        const watchedPostId = postIdFromPath(window.location.pathname);
        if (watchedPostId) watchService.markRepostsSeen(watchedPostId);
        updateNotificationsPage?.();
      }

      let matched = false;
      // Check URL-based handlers (exclude 'input', which is focus-based, and 'default', the fallback)
      for (const [name, handler] of Object.entries(handlers)) {
        if (name === 'input' || name === 'default') continue;
        if (handler.isActive()) {
          setContext(name, urlChanged);
          matched = true;
          break;
        }
      }

      // If no handler matched, use 'default' context for other pages
      // (notifications, search, settings, etc.)
      if (!matched) {
        setContext('default', urlChanged);
        // Hide loading indicator since these pages don't process feed items
        const indicator = document.getElementById('feedLoadingIndicator');
        if (indicator) indicator.remove();
        document.body.classList.remove(
          'bsky-nav-loading-enabled',
          constants.HIDE_UNPROCESSED_CLASS
        );
        document.body.classList.add('bsky-nav-feed-ready');
      }
    }

    let tiptapRemovalObserver = null;
    let dialogRemovalObserver = null;

    /**
     * Once `dialog` leaves the page, go back to the URL's handler. The focused element goes
     * with it, and a removed element fires no blur. Focus that has since moved to an input or
     * another bsky.app dialog keeps the input context.
     */
    function leaveInputContextWhenRemoved(dialog) {
      if (dialogRemovalObserver) dialogRemovalObserver.disconnect();
      const observer = new MutationObserver(() => {
        if (document.contains(dialog)) return;
        observer.disconnect();
        if (dialogRemovalObserver === observer) dialogRemovalObserver = null;
        if (bskyModalDialogFor(document.activeElement) || utils.isUserTyping()) return;
        setContextFromUrl();
      });
      observer.observe(document.body, { childList: true, subtree: true });
      dialogRemovalObserver = observer;
    }

    function onFocus(e) {
      const target = e.target;
      if (typeof target.tagName === 'undefined') {
        return false;
      }
      // Ignore focus events on our UI elements - don't switch context
      const ownUi = '#bsky-navigator-toolbar, .bsky-nav-rules-dropdown, .bsky-nav-watch-menu';
      if ($(target).closest(ownUi).length) {
        return;
      }
      // Focus inside a bsky.app dialog (the composer's padding or toolbar, after a click there)
      // keeps the page's handler off: activating it would act on the feed behind the dialog
      // (scroll back to its selection, take keys). The editor itself goes through the tiptap
      // case below.
      const dialog = bskyModalDialogFor(target);
      if (dialog && !$(target).closest('.tiptap').length) {
        leaveInputContextWhenRemoved(dialog);
        setContext('input');
        return;
      }
      const targetTagName = target.tagName.toLowerCase();
      switch (targetTagName) {
        case 'input':
        case 'textarea':
          setContext('input');
          break;
        case 'div': {
          const maybeTiptap = $(target).closest('.tiptap');
          if (maybeTiptap.length) {
            // One removal watcher at a time; it disconnects once the composer closes
            if (tiptapRemovalObserver) tiptapRemovalObserver.disconnect();
            tiptapRemovalObserver = waitForElement('.tiptap', null, (_el, observer) => {
              observer.disconnect();
              if (tiptapRemovalObserver === observer) tiptapRemovalObserver = null;
              onBlur({ target: maybeTiptap[0] });
            });
            setContext('input');
          } else {
            setContextFromUrl();
          }
          break;
        }
        default:
          setContextFromUrl();
      }
    }

    function onBlur(e) {
      const target = e.target;
      if (typeof target.tagName === 'undefined') {
        return false;
      }
      // Focus moving within a bsky.app dialog (the editor to the dialog itself or a toolbar
      // button) stays in the input context; onFocus handles where it lands
      if (bskyModalDialogFor(e.relatedTarget)) return;
      const targetTagName = target.tagName.toLowerCase();
      switch (targetTagName) {
        case 'input':
        case 'textarea':
          setContextFromUrl();
          //document.addEventListener('keypress', func, true)
          break;
        case 'div':
          if ($(target).closest('.tiptap').length) {
            setContextFromUrl();
          }
          break;
        default:
          setContextFromUrl();
          break;
      }
    }

    document.addEventListener('focus', onFocus, true);
    document.addEventListener('blur', onBlur, true);
    // Back/Forward: switch handlers now rather than at the next URL poll, so the previous
    // page's handler can't act on the page shown. Deferred a tick so Bluesky has swapped
    // screens; a later poll or focus sees the same URL and does nothing.
    window.addEventListener('popstate', () => setTimeout(setContextFromUrl, 0));

    // Declared before viewportChangeObserver below, whose callback can run synchronously
    let suggestedFollowsObserver = null;

    function startMonitor() {
      // Called each time the sidebar/drawer element appears; don't stack intervals
      if (monitor_interval) clearInterval(monitor_interval);
      monitor_interval = setInterval(function () {
        if (window.location.href !== current_url) {
          setContextFromUrl();
        }
      }, constants.URL_MONITOR_INTERVAL);
    }

    updateRightSidebarClass();
    updateContentWidthStyle();

    // set up observer to detect if mobile interface is active
    // mobileView is already initialized above before handler creation
    const viewportChangeObserver = waitForElement(
      `${constants.DRAWER_MENU_SELECTOR}, ${constants.LEFT_SIDEBAR_SELECTOR}`,
      (element) => {
        // Check both element type AND screen width for more reliable detection
        const isMobileByElement = $(element).is(constants.DRAWER_MENU_SELECTOR);
        const isMobileByWidth = window.innerWidth <= 800;
        state.mobileView = isMobileByElement || isMobileByWidth;
        window.dispatchEvent(new window.Event(constants.MOBILE_VIEW_EVENT));
        startMonitor();
        setContextFromUrl();
        // Updates are applied on config save via updateContentWidth(); this is the startup path
        setFitPostsEnabled(!!config.get('fitPostsToScreen'));

        // Apply desktop layout on desktop view
        if (!state.mobileView) {
          applyDesktopFullWidth();
        }
      }
    );

    /**
     * Apply layout adjustments for desktop mode
     * Adjusts content width (updateRightSidebarClass() hides the right sidebar)
     */
    function applyDesktopFullWidth() {
      // Apply custom width (only used when the right sidebar is hidden)
      if (config.get('hideRightSidebar')) {
        updateContentWidth();
      }

      // Hide "Suggested for you" sections if option is enabled
      if (config.get('hideSuggestedFollows')) {
        hideSuggestedFollows();
      }
    }

    /**
     * Hide "Suggested for you" sections in the feed
     */
    function hideSuggestedFollows() {
      // Called each time the sidebar/drawer element appears; keep a single observer
      if (suggestedFollowsObserver) return;
      // Find and hide elements containing "Suggested for you" text
      const observer = new MutationObserver(() => {
        document.querySelectorAll('div[dir="auto"]').forEach((el) => {
          if (el.textContent === 'Suggested for you') {
            // Find the container - go up to find the section with the gray background
            let container = el.closest('div[style*="background-color: rgb(249, 250, 251)"]');
            if (container && !container.classList.contains('bsky-nav-suggested-hidden')) {
              container.classList.add('bsky-nav-suggested-hidden');
            }
          }
        });
      });

      observer.observe(document.body, { childList: true, subtree: true });
      suggestedFollowsObserver = observer;

      // Run once immediately
      document.querySelectorAll('div[dir="auto"]').forEach((el) => {
        if (el.textContent === 'Suggested for you') {
          let container = el.closest('div[style*="background-color: rgb(249, 250, 251)"]');
          if (container) {
            container.classList.add('bsky-nav-suggested-hidden');
          }
        }
      });
    }
  }

  // Initialize config with our custom ConfigWrapper
  config = new ConfigWrapper({
    id: 'bluesky_navigator',
    onInit: onConfigInit,
    onSave: onConfigSave,
  });

  markdownComposer = startMarkdownComposer({
    config,
    backup: startBackupPoster({ getApi: () => markdownBackupApi }),
    hasMedia: editorHasMedia,
  });

  // Note: config and state are intentionally NOT exposed on unsafeWindow. They
  // hold the app password, session tokens, and remote-sync credentials, and
  // bsky.app page scripts can read anything placed there.

  // Expose debug helpers on window for console access. Only expose functions that
  // return filter rules / log diagnostics -- never state, config, api, or session.
  unsafeWindow.bskyDebug = {
    rulesSync: () => handlers.feed?.debugRulesSync(),
    handleMatch: (handle, category) => handlers.feed?.debugHandleMatch(handle, category),
    rules: () => state.rules,
    config: () => config.get('rulesConfig'),
  };

  $(document).ready(function (e) {
    // Store the original play method
    const originalPlay = HTMLMediaElement.prototype.play;

    // Override the play method
    HTMLMediaElement.prototype.play = function () {
      const isUserInitiated = this.dataset.allowPlay === 'true';

      // Allow user-initiated playback or userscript playback
      if (isUserInitiated || config.get('videoPreviewPlayback') == 'Play all') {
        // console.log('Allowing play:', this);
        delete this.dataset.allowPlay; // Clear the flag after use
        return originalPlay.apply(this, arguments);
      }

      // Check if play is triggered by a user click
      else if ($(document.activeElement).is('button[aria-label^="Play"]')) {
        // console.log('Allowing play from user interaction:', this);
        return originalPlay.apply(this, arguments);
      } else {
        // Block all other play calls (likely from the app)
        // console.log('Blocking play call from app:', this);
        return Promise.resolve(); // Return a resolved promise to prevent errors
      }
    };
  });
}

// Everything except the page hook and the IntersectionObserver proxy waits for the DOM.
function startWhenDomReady() {
  startEarlyUi();
  startNavigator();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startWhenDomReady, { once: true });
} else {
  startWhenDomReady();
}
