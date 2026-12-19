// ProfileItemHandler.js - Handler for user profile pages

import { FeedItemHandler } from './FeedItemHandler.js';
import {
  getFeedMapConfig,
  createFeedMapElements,
  attachFeedMapToHandler,
  setupFeedMapHandlers,
} from './feedMapUtils.js';

/**
 * Handler for profile pages with profile-specific actions (follow, mute, block, etc.).
 */
export class ProfileItemHandler extends FeedItemHandler {
  constructor(name, config, state, api, selector) {
    super(name, config, state, api, selector);
    this.uiManagerStatusBar = null;
    this.uiManagerStatusBarLeft = null;
    this._toolbarObserver = null;
    // Post last selected on each profile, by pathname (most recent last)
    this.profileSelections = new Map();
    // Pathname of the profile the current selection belongs to
    this.selectionPath = null;
    // Post the next item load should select, saved when this profile was last left
    this.pendingProfileRestore = null;
    this._statusBarRetryTimeout = null;
  }

  /**
   * Called by ProfileUIAdapter to provide UIManager's status bar
   * This is called after activate(), and also when navigating between profiles
   * (where context doesn't change but URL does)
   */
  setUIManagerStatusBar(statusBar, statusBarLeft) {
    this.uiManagerStatusBar = statusBar;
    this.uiManagerStatusBarLeft = statusBarLeft;
    clearTimeout(this._statusBarRetryTimeout);

    // Ensure status bar is in DOM and visible (may have been removed during SPA navigation)
    if (!$.contains(document, statusBar[0])) {
      // Status bar not in DOM - need to wait for UIManager to re-insert it
      this._statusBarRetryTimeout = setTimeout(
        () => this.setUIManagerStatusBar(statusBar, statusBarLeft),
        100
      );
      return;
    }
    statusBar.show();

    // Remove any stale feed map wrapper and create fresh
    // (important for SPA navigation where previous wrapper might exist)
    statusBar.find('.feed-map-wrapper').remove();
    statusBar.removeClass('has-feed-map');
    this.addFeedMapToStatusBar(statusBar);

    // Check if toolbar needs refresh (for profile-to-profile navigation where
    // context doesn't change but DOM may have been updated by React)
    // Must check isConnected AND offsetParent to detect stale React elements
    const toolbarEl = this.toolbarDiv ? this.toolbarDiv[0] : null;
    const toolbarValid = toolbarEl && toolbarEl.isConnected && toolbarEl.offsetParent !== null;
    if (!toolbarValid) {
      this.refreshToolbars();
    }

    // Load items with retry - profile feed takes time to render
    this.syncSelectionPath();
    this.loadItemsWithRetry();
  }

  /**
   * Keep the selection when items are reloaded: the one activate() restored (profile →
   * post → Back), or the one saved for this profile (profile → profile → Back). A profile
   * seen for the first time has none, so it starts at the top.
   */
  getRetryRestoreTarget() {
    if (this.pendingProfileRestore) return this.pendingProfileRestore;
    // Only a selection on this profile's screen (not a hidden or removed one) is kept
    const el = this.selectedItem?.[0];
    return el?.isConnected && el.offsetParent !== null ? (this.postId ?? undefined) : undefined;
  }

  _doLoadItems(restoreTarget) {
    super._doLoadItems(restoreTarget);
    // Any load that restored the pending post (activate()'s { postId, index } included) has
    // done its job: later retries keep the current selection instead of going back to it
    const targetId = restoreTarget?.postId ?? restoreTarget;
    if (targetId && targetId === this.pendingProfileRestore && this.postId === targetId) {
      this.pendingProfileRestore = null;
    }
  }

  /**
   * On a different profile than the selection belongs to, save that selection and
   * aim the next load at the one saved for this profile, if any.
   */
  syncSelectionPath() {
    const path = window.location.pathname;
    if (this.selectionPath === path) return;
    this.rememberProfileSelection();
    this.selectionPath = path;
    this.pendingProfileRestore = this.profileSelections.get(path) ?? null;
  }

  rememberProfileSelection() {
    if (!this.selectionPath || !this.postId) return;
    this.profileSelections.delete(this.selectionPath);
    this.profileSelections.set(this.selectionPath, this.postId);
    if (this.profileSelections.size > 50) {
      this.profileSelections.delete(this.profileSelections.keys().next().value);
    }
  }

  activate() {
    this.setIndex(0);
    super.activate();

    // Start watching for the profile buttons container
    this._watchForProfileButtons();

    // bsky.app keeps the profile's other tabs (Replies, Media...) mounted but hidden, and
    // showing one adds no posts, so nothing else reloads the items: they'd stay the hidden
    // tab's, and moving or loading more would act on posts nobody can see
    document.removeEventListener('click', this._onProfileTabClick, true);
    this._onProfileTabClick = (event) => {
      if (event.target.closest?.('[data-testid="profilePager"] [role="tab"]')) {
        // Same delay as the home feed's tabs: let bsky.app show the tab first
        setTimeout(() => this.onFeedChange(), 300);
      }
    };
    document.addEventListener('click', this._onProfileTabClick, true);
  }

  /**
   * Watch for profile buttons container and insert our button when ready
   */
  _watchForProfileButtons() {
    // Disconnect any existing observer
    if (this._profileButtonObserver) {
      this._profileButtonObserver.disconnect();
      this._profileButtonObserver = null;
    }

    // Function to try inserting the button
    const tryInsert = () => {
      // Check if already present AND visible
      const existingBtn = $('.bsky-nav-profile-rules-btn');
      if (existingBtn.length) {
        const rect = existingBtn[0].getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          return true; // Already exists and visible
        }
        // Exists but not visible - remove orphaned element
        existingBtn.closest('.bsky-nav-profile-rules-wrapper').remove();
        existingBtn.remove();
      }

      // Find the "More options" button - use querySelectorAll and filter to the connected, visible one
      // (jQuery can return stale elements from previous pages on SPA navigation)
      const allMoreOptionsBtns = document.querySelectorAll('button[data-testid="profileHeaderDropdownBtn"]');

      let moreOptionsBtn = null;
      for (const btn of allMoreOptionsBtns) {
        const rect = btn.getBoundingClientRect();
        if (btn.isConnected && rect.width > 0 && rect.height > 0) {
          moreOptionsBtn = $(btn);
          break;
        }
      }

      if (!moreOptionsBtn) {
        return false;
      }

      // Get the wrapper div around the more options button
      const moreOptionsWrapper = moreOptionsBtn.parent();
      if (!moreOptionsWrapper.length) return false;

      // Extract handle from URL
      const path = window.location.pathname;
      const handleMatch = path.match(/^\/profile\/([^/]+)/);
      if (!handleMatch) return false;
      const handle = handleMatch[1];

      // Create button with same structure as notification button (wrapped in div)
      const addButton = $(`
        <div class="css-g5y9jx bsky-nav-profile-rules-wrapper">
          <button class="bsky-nav-profile-rules-btn" aria-label="Add @${this.escapeHtml(handle)} to filter rules" title="Add @${this.escapeHtml(handle)} to filter rules" type="button">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M12 5v14M5 12h14"/>
            </svg>
          </button>
        </div>
      `);

      // Insert before the more options wrapper (so it appears between follow and more options)
      moreOptionsWrapper.before(addButton);

      // Verify the button is actually visible after inserting
      const insertedBtn = addButton.find('.bsky-nav-profile-rules-btn')[0];
      const insertedRect = insertedBtn.getBoundingClientRect();

      if (insertedRect.width === 0 || insertedRect.height === 0) {
        // Remove it and try again later
        addButton.remove();
        return false;
      }

      // Handle click
      addButton.find('.bsky-nav-profile-rules-btn').on('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const btnRect = e.currentTarget.getBoundingClientRect();
        this.showAddToRulesDropdown(btnRect, handle);
      });

      return true;
    };

    // Try immediately
    if (tryInsert()) return;

    // Set up observer to keep trying
    this._profileButtonObserver = new MutationObserver(() => {
      if (tryInsert()) {
        // Keep observer running to re-insert if React removes our button
      }
    });

    this._profileButtonObserver.observe(document.body, {
      childList: true,
      subtree: true
    });
  }

  deactivate() {
    clearTimeout(this._statusBarRetryTimeout);
    this._statusBarRetryTimeout = null;
    document.removeEventListener('click', this._onProfileTabClick, true);
    this._onProfileTabClick = null;

    // Disconnect any pending toolbar observer
    if (this._toolbarObserver) {
      this._toolbarObserver.disconnect();
      this._toolbarObserver = null;
    }

    // Disconnect profile button observer
    if (this._profileButtonObserver) {
      this._profileButtonObserver.disconnect();
      this._profileButtonObserver = null;
    }

    // Remove the profile rules button
    $('.bsky-nav-profile-rules-wrapper').remove();

    // Clear feed map references before calling super (which removes elements)
    this.feedMap = null;
    this.feedMapWrapper = null;
    this.feedMapZoom = null;

    super.deactivate();

    // The next activation (Back, or after the composer) restores this profile's selection
    this.rememberProfileSelection();
    this.selectionPath = null;

    this.uiManagerStatusBar = null;
    this.uiManagerStatusBarLeft = null;
  }

  isActive() {
    return window.location.pathname.match(/^\/profile\//);
  }

  /**
   * Override refreshToolbars to use profile-specific selectors
   * Uses UIManager's fixed status bar instead of creating our own
   */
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

    // If we already have a toolbar reference and it's valid, we're done
    // Must check isConnected AND offsetParent to detect stale React elements
    const toolbarEl = this.toolbarDiv ? this.toolbarDiv[0] : null;
    const toolbarValid = toolbarEl && toolbarEl.isConnected && toolbarEl.offsetParent !== null;
    if (toolbarValid) {
      this.setSortIcons();
      return;
    }

    // Remove any existing toolbar (stale from previous handler)
    $('#bsky-navigator-toolbar').remove();
    this.toolbarDiv = null;

    // Try to insert immediately if element exists
    // Use native DOM to filter to only visible, connected elements (avoid stale React elements)
    const profileFeedTabs = this._findVisibleProfilePager();
    if (profileFeedTabs) {
      this._settingUpToolbars = true;
      this.addToolbar(profileFeedTabs);
      this._settingUpToolbars = false;
      this.setSortIcons();
      this.applyProfileWidth();
      // Load items to populate feed map (for 'Top toolbar' position)
      this.loadItemsWithRetry();
      return;
    }

    // Use MutationObserver to wait for profilePager to appear
    this._toolbarObserver = new MutationObserver((mutations, obs) => {
      // Skip if already setting up
      if (this._settingUpToolbars) {
        return;
      }

      // If we already have a toolbar reference and it's valid, we're done
      const toolbarEl = this.toolbarDiv ? this.toolbarDiv[0] : null;
      const toolbarValid = toolbarEl && toolbarEl.isConnected && toolbarEl.offsetParent !== null;
      if (toolbarValid) {
        obs.disconnect();
        this._toolbarObserver = null;
        return;
      }

      // Remove any existing toolbar (stale)
      $('#bsky-navigator-toolbar').remove();
      this.toolbarDiv = null;

      // Use native DOM to filter to only visible, connected elements
      const profilePager = this._findVisibleProfilePager();
      if (profilePager) {
        obs.disconnect();
        this._toolbarObserver = null;
        this._settingUpToolbars = true;
        this.addToolbar(profilePager);
        this._settingUpToolbars = false;
        this.setSortIcons();
        this.applyProfileWidth();
        // Load items to populate feed map (for 'Top toolbar' position)
        this.loadItemsWithRetry();
      }
    });

    // Observe the document for added nodes
    this._toolbarObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });

    // Timeout fallback - disconnect after 10 seconds
    setTimeout(() => {
      if (this._toolbarObserver) {
        this._toolbarObserver.disconnect();
        this._toolbarObserver = null;
      }
    }, 10000);
  }

  /**
   * Find a visible, connected profilePager element.
   * During SPA navigation, React may leave stale elements in the DOM,
   * so we filter to only elements that are connected and visible.
   * @returns {jQuery|null} - jQuery-wrapped visible profilePager or null
   */
  _findVisibleProfilePager() {
    const allProfilePagers = document.querySelectorAll('div[data-testid="profilePager"]');
    for (const pager of allProfilePagers) {
      if (pager.isConnected && pager.offsetParent !== null) {
        return $(pager);
      }
    }
    return null;
  }

  /**
   * Add feed map elements to an existing status bar (UIManager's)
   */
  addFeedMapToStatusBar(statusBar) {
    const feedMapConfig = getFeedMapConfig(this.config);
    if (feedMapConfig.position !== 'Bottom status bar') {
      return; // Feed map not configured for status bar
    }

    // Create feed map elements using shared utility
    const elements = createFeedMapElements(feedMapConfig, {
      isToolbar: false,
      withZoomInner: true,
      zoomFirst: true,
    });

    // Attach elements to handler properties
    attachFeedMapToHandler(this, elements);

    // Prepend to status bar (before other sections)
    statusBar.prepend(elements.wrapper);
    statusBar.addClass('has-feed-map');

    // Setup event handlers
    setupFeedMapHandlers(this, elements.map, elements.zoom);

    // Store reference to status bar for other operations
    this.statusBar = statusBar;
  }

  /**
   * Apply configured width to profile page elements
   */
  applyProfileWidth() {
    const contentWidth = this.config.get('postWidthDesktop') || 600;
    if (contentWidth === 600) {
      return; // Default width, no changes needed
    }

    const profilePager = $('div[data-testid="profilePager"]');
    if (profilePager.length) {
      profilePager.css('width', contentWidth + 'px');
    }
  }

  handleInput(event) {
    if (super.handleInput(event)) {
      return;
    }
    if (event.altKey || event.metaKey || event.ctrlKey) {
      return;
    }
    if (event.key == 'f') {
      // f = follow (with confirmation)
      this.showProfileFollowConfirmation(true);
    } else if (event.key == 'F') {
      // F = unfollow (with confirmation)
      this.showProfileFollowConfirmation(false);
    } else if (event.key == 'L') {
      // L = add to list
      $("button[aria-label^='More options']").click();
      setTimeout(function () {
        $("div[data-testid='profileHeaderDropdownListAddRemoveBtn']").click();
      }, 200);
    } else if (event.key == 'M') {
      // M = mute
      $("button[aria-label^='More options']").click();
      setTimeout(function () {
        $("div[data-testid='profileHeaderDropdownMuteBtn']").click();
      }, 200);
    } else if (event.key == 'B') {
      // B = block
      $("button[aria-label^='More options']").click();
      setTimeout(function () {
        $("div[data-testid='profileHeaderDropdownBlockBtn']").click();
      }, 200);
    } else if (event.key == 'R') {
      // R = report
      $("button[aria-label^='More options']").click();
      setTimeout(function () {
        $("div[data-testid='profileHeaderDropdownReportBtn']").click();
      }, 200);
    }
  }

  /**
   * Show confirmation popup for following/unfollowing on profile page
   * @param {boolean} isFollow - True for follow, false for unfollow
   */
  showProfileFollowConfirmation(isFollow) {
    // Remove any existing follow popup
    $('.bsky-nav-follow-popup').remove();

    // Get the handle from the profile page URL or header
    const pathParts = window.location.pathname.split('/');
    const profileIndex = pathParts.indexOf('profile');
    const handle = profileIndex >= 0 ? pathParts[profileIndex + 1] : null;

    if (!handle) {
      console.warn('Could not get profile handle for follow action');
      return;
    }

    const action = isFollow ? 'Follow' : 'Unfollow';
    const buttonTestId = isFollow ? 'followBtn' : 'unfollowBtn';

    // Check if the appropriate button exists
    const targetBtn = $(`button[data-testid='${buttonTestId}']`);
    if (!targetBtn.length) {
      console.warn(`${action} button not found - user may already be ${isFollow ? 'followed' : 'unfollowed'}`);
      return;
    }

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
      top: '50%',
      left: '50%',
      transform: 'translate(-50%, -50%)',
      zIndex: 10002
    });

    $('body').append(popup);

    // Handle confirm
    popup.find('.bsky-nav-timeout-btn.confirm').on('click', () => {
      popup.remove();
      $(document).off('.follow');
      $(`button[data-testid='${buttonTestId}']`).click();
    });

    // Handle cancel
    popup.find('.bsky-nav-timeout-btn.cancel').on('click', () => {
      popup.remove();
      $(document).off('.follow');
    });

    // Close on click outside
    setTimeout(() => {
      $(document).on('mousedown.follow', (e) => {
        if (!$(e.target).closest('.bsky-nav-follow-popup').length) {
          popup.remove();
          $(document).off('.follow');
        }
      });
    }, 100);

    // Handle Enter to confirm, Escape to cancel
    $(document).on('keydown.follow', (e) => {
      if (e.key === 'Escape') {
        popup.remove();
        $(document).off('.follow');
      } else if (e.key === 'Enter') {
        e.preventDefault();
        popup.remove();
        $(document).off('.follow');
        $(`button[data-testid='${buttonTestId}']`).click();
      }
    });
  }
}
