/* global $ */

import { pageName } from './pageName.js';

/**
 * DefaultUIAdapter - Fallback adapter for pages without specific UI requirements
 *
 * Shows minimal UI: hidden toolbar rows, simple page name in status bar.
 * Used for notifications, search results, settings, and other pages.
 */
class DefaultUIAdapter {
  constructor() {
    this.uiManager = null;
    this.handler = null;
  }

  /**
   * Set reference to UIManager
   */
  setUIManager(uiManager) {
    this.uiManager = uiManager;
  }

  /**
   * Activate this adapter - called when switching to this context
   * @param {object} handler - The handler for this page (may be null)
   */
  activate(handler) {
    this.handler = handler;

    // Hide toolbar (minimal UI)
    this.uiManager.getToolbarDiv().hide();

    // Hide toolbar rows
    this.uiManager.hideToolbarRow1();
    this.uiManager.hideToolbarRow2();

    // Hide thread context toggle/panel (only shown on feed/profile/post pages)
    $('#fixed-sidecar-toggle').removeClass('visible');
    $('#fixed-sidecar-panel').removeClass('visible');

    this.uiManager.setPageName(pageName());
  }

  /**
   * Deactivate this adapter - called when switching away
   */
  deactivate() {
    this.handler = null;
  }
}

export default DefaultUIAdapter;
