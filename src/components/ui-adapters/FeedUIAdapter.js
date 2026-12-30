import { pageName } from './pageName.js';

/**
 * FeedUIAdapter - Adapter for the home feed page
 *
 * FeedItemHandler has its own optimized toolbar, so UIManager's is hidden; the handler fills
 * UIManager's status bar with its counts and feed map.
 * In a future refactor, this adapter can take over toolbar management.
 */
class FeedUIAdapter {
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
   * Activate this adapter - called when switching to feed context
   * @param {object} handler - The FeedItemHandler instance
   */
  activate(handler) {
    this.handler = handler;

    // FeedItemHandler has its own optimized toolbar
    this.uiManager.getToolbarDiv().hide();

    this.uiManager.setPageName(pageName());
    handler?.useStatusBar(this.uiManager.getBarSections());
  }

  /**
   * Deactivate this adapter - called when switching away from feed context
   */
  deactivate() {
    // Show UIManager's toolbar again when leaving feed
    this.uiManager.getToolbarDiv().show();
    this.handler = null;
  }
}

export default FeedUIAdapter;
