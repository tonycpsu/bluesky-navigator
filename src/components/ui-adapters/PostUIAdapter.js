import { pageName } from './pageName.js';

/**
 * PostUIAdapter - Adapter for post detail pages
 *
 * Hides the toolbar and names the post's author in the status bar.
 */
class PostUIAdapter {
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
   * Activate this adapter - called when switching to post context
   * @param {object} handler - The PostItemHandler instance
   */
  activate(handler) {
    this.handler = handler;

    // Hide toolbar (minimal UI for post pages)
    this.uiManager.getToolbarDiv().hide();

    // Hide toolbar rows
    this.uiManager.hideToolbarRow1();
    this.uiManager.hideToolbarRow2();

    this.uiManager.setPageName(pageName());
  }

  /**
   * Deactivate this adapter
   */
  deactivate() {
    this.handler = null;
  }
}

export default PostUIAdapter;
