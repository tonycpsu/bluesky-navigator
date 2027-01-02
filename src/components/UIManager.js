/* global $ */
import constants from '../constants.js';
import { waitForElement } from '../utils.js';
import icons from '../icons.js';
import { followCenterColumn } from './followCenterColumn.js';

/**
 * UIManager - Centralized manager for persistent UI elements (toolbar and status bar)
 *
 * Creates the toolbar, which is put back after page changes that remove it, and the status bar,
 * which stays in the page.
 * Uses context adapters to customize UI for different page types (feed, post, profile, etc.)
 */
class UIManager {
  constructor(config) {
    this.config = config;
    this.currentContext = null;
    this.currentAdapter = null;
    this.adapters = new Map();

    // DOM elements
    this.toolbarDiv = null;
    this.toolbarRow1 = null;
    this.toolbarRow2 = null;
    this.statusBar = null;
    this.barSections = null;
    this.pageName = null;
    this.placement = null;

    // Track if we're initialized
    this.initialized = false;
  }

  /**
   * Register a context adapter for a specific page type
   * @param {string} contextName - Name of the context (e.g., 'feed', 'post', 'profile')
   * @param {object} adapter - Adapter object with activate/deactivate methods
   */
  registerAdapter(contextName, adapter) {
    this.adapters.set(contextName, adapter);
    adapter.setUIManager(this);
  }

  /**
   * Initialize the UIManager - creates DOM elements and inserts into page
   * Should be called after main[role="main"] is available
   */
  initialize() {
    // waitForElement() returns an observer, not a promise - resolve once main appears.
    // Repeat calls share the same promise and observer.
    if (this._initPromise) return this._initPromise;

    this._initPromise = new Promise((resolve) => {
      this._mainObserver = waitForElement(constants.MAIN_SELECTOR, () => {
        if (!this.initialized) {
          this.createToolbar();
          this.createStatusBar();
          this.insertToolbar();
          this.insertStatusBar();
          this.initialized = true;
          resolve();
        } else {
          // A new main element (SPA navigation)
          this.putBack();
        }
      });
    });
    return this._initPromise;
  }

  /**
   * Put the existing toolbar and status bar back if they are out of place: a page change can take
   * the toolbar along, and only a new main or shell around it (after a logout) the status bar
   */
  putBack() {
    if (!this.toolbarDiv[0].isConnected) this.insertToolbar();
    const main = document.querySelector(constants.MAIN_SELECTOR);
    if (main && this.statusBar[0].previousElementSibling !== main) this.insertStatusBar();
  }

  /**
   * Create the toolbar DOM structure
   */
  createToolbar() {
    this.toolbarDiv = $(`<div id="bsky-navigator-global-toolbar" class="bsky-navigator-global-toolbar"/>`);

    // First row: icons (load, sort, filter indicators)
    this.toolbarRow1 = $(`<div class="toolbar-row toolbar-row-1 global-toolbar-row-1"/>`);
    this.toolbarDiv.append(this.toolbarRow1);

    // Second row: search and controls
    this.toolbarRow2 = $(`<div class="toolbar-row toolbar-row-2 global-toolbar-row-2"/>`);
    this.toolbarDiv.append(this.toolbarRow2);

    // Hide by default until an adapter activates
    this.toolbarDiv.hide();
  }

  /**
   * Create the status bar DOM structure
   */
  createStatusBar() {
    this.statusBar = $(`
      <div id="bsky-navigator-global-statusbar" class="bsky-navigator-global-statusbar">
        <div class="bsky-nav-bar-summary">
          <div class="bsky-nav-bar-row">
            <div class="bsky-nav-bar-news"><span class="bsky-nav-bar-page-name"></span></div>
            <div class="bsky-nav-bar-tasks" role="group" aria-label="New by thread and topic" hidden></div>
            <div class="bsky-nav-bar-info"></div>
            <div class="bsky-nav-bar-controls">
              <div id="globalPreferencesIndicator" class="toolbar-icon" title="Settings"><img class="indicator-image preferences-icon-overlay" src="${icons.preferencesOutline}"/></div>
            </div>
          </div>
          <div class="bsky-nav-topics-place"><div class="bsky-nav-bar-topics" hidden></div><div class="bsky-nav-bar-topic-posts" hidden></div></div>
        </div>
      </div>
    `);
    const find = (selector) => this.statusBar.find(selector)[0];
    this.barSections = {
      row: find('.bsky-nav-bar-row'),
      news: find('.bsky-nav-bar-news'),
      tasks: find('.bsky-nav-bar-tasks'),
      info: find('.bsky-nav-bar-info'),
      controls: find('.bsky-nav-bar-controls'),
      topics: find('.bsky-nav-bar-topics'),
      topicPosts: find('.bsky-nav-bar-topic-posts'),
    };
    this.pageName = find('.bsky-nav-bar-page-name');
    this.statusBar.find('#globalPreferencesIndicator').on('click', () => this.config.open());
    this.placement = followCenterColumn(this.statusBar[0], find('.bsky-nav-bar-summary'));
  }

  /**
   * Put the status bar right after main. Page changes only touch what is inside main, so it stays.
   * Bluesky's dialogs, drawer and image viewer come later in the same element and cover it; in the
   * body it would be above all of them, or below the whole page. Moving it would take the keyboard
   * focus and the scroll positions from what is in it, so they are put back.
   */
  insertStatusBar() {
    const bar = this.statusBar[0];
    const focused = bar.contains(document.activeElement) ? document.activeElement : null;
    const scrolled = [...bar.querySelectorAll('*')]
      .filter((el) => el.scrollTop > 0)
      .map((el) => ({ el, top: el.scrollTop }));
    $(constants.MAIN_SELECTOR).first().after(bar);
    for (const { el, top } of scrolled) el.scrollTop = top;
    focused?.focus({ preventScroll: true });
  }

  /**
   * Insert the toolbar into the DOM
   */
  insertToolbar() {
    const main = $(constants.MAIN_SELECTOR);
    if (!main.length) {
      console.warn('[UIManager] main[role="main"] not found');
      return;
    }

    // Find the scrollable content container within main
    // Bluesky's structure varies by page type. We need a container that:
    // 1. Is visible
    // 2. Has scrollable content
    // 3. Won't be replaced during SPA navigation

    // Strategy: insert directly into main's first child div
    // This is more stable than going deeper into the structure
    let contentContainer = main.find('> div').first();

    // Last resort: insert directly into main
    if (!contentContainer.length) {
      contentContainer = main;
    }

    // Insert toolbar at the start of the content
    contentContainer.prepend(this.toolbarDiv);
  }

  /**
   * Set the current context and activate appropriate adapter
   * @param {string} contextName - Name of the context
   * @param {object} handler - The handler for this context (optional)
   */
  setContext(contextName, handler = null) {
    if (this.initialized) this.putBack();
    this.placeBar();

    // Deactivate current adapter
    if (this.currentAdapter) {
      this.currentAdapter.deactivate();
    }

    this.currentContext = contextName;

    // Get adapter for this context, fallback to default
    this.currentAdapter = this.adapters.get(contextName) || this.adapters.get('default');

    if (this.currentAdapter) {
      this.currentAdapter.activate(handler);
    } else {
      // No adapter - show minimal UI
      this.showMinimalUI();
    }
  }

  /**
   * Show minimal UI when no adapter is available
   */
  showMinimalUI() {
    this.hideToolbarRow1();
    this.hideToolbarRow2();
    this.setPageName('');
  }

  /**
   * Show/hide toolbar row 1 (indicators)
   */
  showToolbarRow1() {
    this.toolbarRow1.show();
  }

  hideToolbarRow1() {
    this.toolbarRow1.hide();
  }

  /**
   * Show/hide toolbar row 2 (search and controls)
   */
  showToolbarRow2() {
    this.toolbarRow2.show();
  }

  hideToolbarRow2() {
    this.toolbarRow2.hide();
  }

  /**
   * The parts of the status bar: `row` is its one line, with `news` at the left, `tasks` for
   * the taskbar's buttons, `info` for the page's counts and `controls` at the right. The feed map
   * goes before `row`.
   * @returns {{row: Element, news: Element, tasks: Element, info: Element, controls: Element}}
   */
  getBarSections() {
    return this.barSections;
  }

  /**
   * Name the page in the status bar.
   * @param {string} text - '' for none
   */
  setPageName(text) {
    this.pageName.textContent = text;
  }

  /**
   * Put the button that opens the notification bar's panel before the page name, for good
   * @param {Element} button
   */
  setToggle(button) {
    this.barSections.news.prepend(button);
  }

  /**
   * Show the page name, or leave its place to the news in the button
   * @param {boolean} isShown
   */
  showPageName(isShown) {
    if (isShown) this.barSections.news.append(this.pageName);
    else this.pageName.remove();
  }

  /**
   * Line the status bar up with the center column again, after a layout or page change
   */
  placeBar() {
    this.placement?.schedule();
  }

  /**
   * Get toolbar row 1 element for adapter to populate
   */
  getToolbarRow1() {
    return this.toolbarRow1;
  }

  /**
   * Get toolbar row 2 element for adapter to populate
   */
  getToolbarRow2() {
    return this.toolbarRow2;
  }

  /**
   * Get the toolbar div for adding feed map or other elements
   */
  getToolbarDiv() {
    return this.toolbarDiv;
  }

  /**
   * Check if UIManager is initialized
   */
  isInitialized() {
    return this.initialized;
  }

  /**
   * Clean up - remove UI elements from DOM
   */
  destroy() {
    if (this.toolbarDiv) {
      this.toolbarDiv.remove();
    }
    if (this.statusBar) {
      this.placement.stop();
      this.statusBar.remove();
    }
    if (this._mainObserver) {
      this._mainObserver.disconnect();
      this._mainObserver = null;
    }
    this._initPromise = null;
    this.initialized = false;
  }
}

export default UIManager;
