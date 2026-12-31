const constants = {
  // 32 distinct colors for ruleset/filter list coloring
  // Carefully chosen to maximize perceptual distance between colors
  // Organized by hue with varying saturation/lightness to avoid similar pairs
  FILTER_LIST_COLORS: [
    // Primary and secondary hues (high saturation)
    '#e41a1c', // red
    '#ff7f00', // orange
    '#ffcd00', // golden yellow
    '#4daf4a', // green
    '#00a087', // teal
    '#377eb8', // blue
    '#6a3d9a', // purple
    '#e7298a', // magenta/pink

    // Tertiary hues (medium-high saturation)
    '#b35806', // burnt orange
    '#a6d854', // lime green
    '#33c4b3', // turquoise
    '#1a75cf', // azure
    '#984ea3', // violet
    '#d95f02', // rust
    '#66c2a5', // seafoam
    '#7570b3', // periwinkle

    // Darker variants
    '#8b0000', // dark red
    '#8b4513', // saddle brown
    '#556b2f', // dark olive
    '#006400', // dark green
    '#008b8b', // dark cyan
    '#00008b', // dark blue
    '#4b0082', // indigo
    '#8b008b', // dark magenta

    // Lighter/pastel variants
    '#fb9a99', // light coral
    '#fdbf6f', // light orange
    '#b2df8a', // light green
    '#a6cee3', // light blue
    '#cab2d6', // light purple
    '#bc80bd', // orchid
    '#80b1d3', // steel blue
    '#fccde5', // light pink
  ],

  // Timing constants
  DEFAULT_STATE_SAVE_TIMEOUT: 5000,
  URL_MONITOR_INTERVAL: 500,
  REPOST_MENU_DELAY: 1000, // Delay before clicking repost menu item

  // Video playback modes
  VIDEO_PLAYBACK: {
    PLAY_ALL: 'Play all',
    PLAY_SELECTED: 'Play selected',
    PAUSE_ALL: 'Pause all',
  },

  // Layout constants for sidebar positioning
  SIDEBAR_LAYOUT: {
    LEFT_TRANSLATE_X_DEFAULT: -540,
    RIGHT_TRANSLATE_X_DEFAULT: 300,
  },

  // Embed dimensions
  EMBED_DIMENSIONS: {
    YOUTUBE: { width: 320, height: 200 },
    TIKTOK: { maxWidth: 605, minWidth: 325 },
  },

  // State management
  STATE_KEY: 'bluesky_state',
  DRAWER_MENU_SELECTOR: 'button[aria-label="Open drawer menu"]',
  SCREEN_SELECTOR: 'main > div > div > div',
  HOME_SCREEN_SELECTOR: 'div[data-testid="HomeScreen"]',
  get FEED_TAB_SELECTOR() {
    return `${constants.HOME_SCREEN_SELECTOR} > div > div`;
  },
  get TOOLBAR_CONTAINER_SELECTOR() {
    return `${constants.FEED_TAB_SELECTOR} > div:first-child`;
  },
  LOAD_NEW_BUTTON_SELECTOR: "button[aria-label^='Load new']",
  get LOAD_NEW_INDICATOR_SELECTOR() {
    return `${constants.LOAD_NEW_BUTTON_SELECTOR} div[style*="border-color: rgb(197, 207, 217)"]`;
  },
  get FEED_CONTAINER_SELECTOR() {
    return `${constants.HOME_SCREEN_SELECTOR} div[data-testid$="FeedPage"] div[style*="removed-body-scroll-bar-size"] > div`;
  },
  // What bsky.app's posts in a feed are, and other links too, such as the feeds in its right column
  FEED_LINK_SELECTOR: 'div:not(.css-175oi2r) > div[tabindex="0"][role="link"]:not(.r-1awozwy)',
  // The posts: those of them in bsky.app's main area. `main` can't come first, as this is also
  // searched for inside elements and put after other selectors; and jQuery, which matches lists of
  // elements itself, has no `:is()`.
  get FEED_ITEM_SELECTOR() {
    return `${constants.FEED_LINK_SELECTOR}:not(:not(${constants.MAIN_SELECTOR} *))`;
  },
  LEFT_SIDEBAR_SELECTOR: 'nav[role="navigation"]',
  // The desktop left nav column only. Bluesky positions it with `left: 50%` plus
  // `translateX(-300px) translateX(-100%)`; the bottom tab bar (also
  // nav[role="navigation"]) uses translateY, so this excludes it.
  LEFT_NAV_COLUMN_SELECTOR: 'nav[role="navigation"][style*="translateX(-100%)"]',
  // Bluesky's center content column(s) (feed header, feed list, thread, profile...)
  CENTER_COLUMN_SELECTOR:
    'main[role="main"] [style*="max-width: 600px"], main[role="main"] [style*="max-width:600px"]',
  // The part of the status bar that always shows: its row and the feed map above it. Every height
  // of the bar is measured here, so that what opens from the bar never counts.
  BAR_ROW_SELECTOR: '#bsky-navigator-global-statusbar > .bsky-nav-bar-summary',
  // Messages (chat) screen: a split list + conversation layout whose panes also contain
  // max-width: 600px elements, so the center column width overrides must skip it.
  MESSAGES_PATH_REGEX: /^\/messages(\/|$)/,
  MESSAGES_ROUTE_CLASS: 'bsky-nav-route-messages',
  POST_ITEM_SELECTOR: 'div[data-testid^="postThreadItem-by-"]',
  POST_CONTENT_SELECTOR: 'div[data-testid="contentHider-post"]',
  MAIN_SELECTOR: 'main[role="main"]',
  WIDTH_SELECTOR: 'div[style*="removed-body-scroll-bar-size"][style*="width: 100%"]',
  PROFILE_SELECTOR: 'a[aria-label="View profile"]',
  LINK_SELECTOR: 'a[target="_blank"]',
  // Skylens' most-blocked lists (stats.json); its last-24-hours list changes hourly
  SKYLENS_STATS_URL: 'https://skylens.redflag.ps/stats.json',
  BLOCK_LIST_REFRESH_INTERVAL: 60 * 60,
  CLEARSKY_BLOCKED_ALL_CSS: { 'background-color': '#ff8080' },
  CLEARSKY_BLOCKED_RECENT_CSS: { 'background-color': '#cc4040' },
  ITEM_SCROLL_MARGIN: 100,
  // Mobile view: a touch scroll has settled after this long with no scroll event
  TOUCH_SETTLE_MS: 150,
  // Window event main.js sends after state.mobileView is (re)computed
  MOBILE_VIEW_EVENT: 'bsky-navigator-mobile-view',
  DEFAULT_HISTORY_MAX: 5000,
  // A load that found no posts keeps them hidden this long for bsky.app to render some,
  // then reveals the (empty) feed anyway
  EMPTY_FEED_REVEAL_FALLBACK_MS: 5000,
  // Set on a post once a load has filtered and sorted it (the loading CSS in style.css names
  // it too): while a load runs, only posts without it are hidden
  PROCESSED_ITEM_ATTR: 'data-bsky-nav-processed',
  // The posts the loading CSS in style.css hides
  LOADING_HIDDEN_ITEM_SELECTOR:
    'div[data-testid^="feedItem-by-"], div[data-testid^="postThreadItem-by-"]',
  // ...and the ones it hides now: not yet processed by a load
  UNPROCESSED_ITEM_SELECTOR:
    'div[data-testid^="feedItem-by-"]:not([data-bsky-nav-processed]), ' +
    'div[data-testid^="postThreadItem-by-"]:not([data-bsky-nav-processed])',
  // Body class that turns on the CSS hiding posts no load has processed yet (style.css). On
  // whenever an item handler runs, whatever showLoadingIndicator (which is only the spinner)
  HIDE_UNPROCESSED_CLASS: 'bsky-nav-hide-unprocessed',
  // Delay of the reload onItemAdded() schedules (restarted by each post added); new posts are
  // hidden until it runs. Not shorter: at 150 ms the extra reloads race the thread unroll
  // (threads.spec.ts failed ~2% of runs, shown posts duplicated or missing).
  ITEM_ADDED_RELOAD_MS: 500,
  // How often, at most, the unprocessed-post watcher looks for posts no load has processed
  UNPROCESSED_CHECK_MS: 250,
  SIDECAR_SVG_REPLY: `<svg fill="none" width="18" viewBox="0 0 24 24" height="18"><path fill="currentColor" d="M20.002 7a2 2 0 0 0-2-2h-12a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2a1 1 0 0 1 1 1v1.918l3.375-2.7a1 1 0 0 1 .625-.218h5a2 2 0 0 0 2-2V7Zm2 8a4 4 0 0 1-4 4h-4.648l-4.727 3.781A1.001 1.001 0 0 1 7.002 22v-3h-1a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4h12a4 4 0 0 1 4 4v8Z"></path></svg>`,
  SIDECAR_SVG_REPOST: [
    `<svg fill="none" width="18" viewBox="0 0 24 24" height="18"><path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M17.957 2.293a1 1 0 1 0-1.414 1.414L17.836 5H6a3 3 0 0 0-3 3v3a1 1 0 1 0 2 0V8a1 1 0 0 1 1-1h11.836l-1.293 1.293a1 1 0 0 0 1.414 1.414l2.47-2.47a1.75 1.75 0 0 0 0-2.474l-2.47-2.47ZM20 12a1 1 0 0 1 1 1v3a3 3 0 0 1-3 3H6.164l1.293 1.293a1 1 0 1 1-1.414 1.414l-2.47-2.47a1.75 1.75 0 0 1 0-2.474l2.47-2.47a1 1 0 0 1 1.414 1.414L6.164 17H18a1 1 0 0 0 1-1v-3a1 1 0 0 1 1-1Z"></path></svg>`,
    `<svg class="bsky-nav-icon-reposted" fill="none" width="18" viewBox="0 0 24 24" height="18"><path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M17.957 2.293a1 1 0 1 0-1.414 1.414L17.836 5H6a3 3 0 0 0-3 3v3a1 1 0 1 0 2 0V8a1 1 0 0 1 1-1h11.836l-1.293 1.293a1 1 0 0 0 1.414 1.414l2.47-2.47a1.75 1.75 0 0 0 0-2.474l-2.47-2.47ZM20 12a1 1 0 0 1 1 1v3a3 3 0 0 1-3 3H6.164l1.293 1.293a1 1 0 1 1-1.414 1.414l-2.47-2.47a1.75 1.75 0 0 1 0-2.474l2.47-2.47a1 1 0 0 1 1.414 1.414L6.164 17H18a1 1 0 0 0 1-1v-3a1 1 0 0 1 1-1Z"></path></svg>`,
  ],
  // A quotation mark: the Quote post item of the footers' repost menu
  SIDECAR_SVG_QUOTE: `<svg fill="none" width="18" viewBox="0 0 24 24" height="18"><path fill="currentColor" d="M4 7a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v4.5A6.5 6.5 0 0 1 4.5 18a1 1 0 1 1 0-2a4.5 4.5 0 0 0 4.4-3.5H5a1 1 0 0 1-1-1V7Zm9 0a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v4.5a6.5 6.5 0 0 1-6.5 6.5a1 1 0 1 1 0-2a4.5 4.5 0 0 0 4.4-3.5H14a1 1 0 0 1-1-1V7Z"></path></svg>`,
  SIDECAR_SVG_LIKE: [
    `<svg fill="none" width="18" viewBox="0 0 24 24" height="18"><path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M16.734 5.091c-1.238-.276-2.708.047-4.022 1.38a1 1 0 0 1-1.424 0C9.974 5.137 8.504 4.814 7.266 5.09c-1.263.282-2.379 1.206-2.92 2.556C3.33 10.18 4.252 14.84 12 19.348c7.747-4.508 8.67-9.168 7.654-11.7-.541-1.351-1.657-2.275-2.92-2.557Zm4.777 1.812c1.604 4-.494 9.69-9.022 14.47a1 1 0 0 1-.978 0C2.983 16.592.885 10.902 2.49 6.902c.779-1.942 2.414-3.334 4.342-3.764 1.697-.378 3.552.003 5.169 1.286 1.617-1.283 3.472-1.664 5.17-1.286 1.927.43 3.562 1.822 4.34 3.764Z"></path></svg>`,
    `<svg class="bsky-nav-icon-liked" fill="none" width="18" viewBox="0 0 24 24" height="18"><path fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" d="M12.489 21.372c8.528-4.78 10.626-10.47 9.022-14.47-.779-1.941-2.414-3.333-4.342-3.763-1.697-.378-3.552.003-5.169 1.287-1.617-1.284-3.472-1.665-5.17-1.287-1.927.43-3.562 1.822-4.34 3.764-1.605 4 .493 9.69 9.021 14.47a1 1 0 0 0 .978 0Z"></path></svg>`,
  ],
  WIDTH_OFFSET: 32,
  // Thread screenshots: column layout (keep in step with .bsky-nav-capture-frame in style.css)
  CAPTURE_COLUMN_WIDTH: 600,
  CAPTURE_COLUMN_GAP: 24,
  CAPTURE_FRAME_PADDING: 16,
  CAPTURE_MAX_COLUMNS: 4,
  CAPTURE_PIXEL_RATIO: 2,
  // Largest canvas to draw a capture on, per side and in total pixels; the pixel ratio is
  // lowered to fit (Chromium's limits; other browsers' may be lower)
  CAPTURE_MAX_CANVAS_SIDE: 16384,
  CAPTURE_MAX_CANVAS_AREA: 268435456,
};

export default constants;
