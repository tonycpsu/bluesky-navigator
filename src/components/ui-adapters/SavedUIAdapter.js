import { pageName } from './pageName.js';

/**
 * SavedUIAdapter - Adapter for saved/bookmarks page
 *
 * SavedItemHandler has its own toolbar (for search/filter) and fills UIManager's status bar with
 * its counts and feed map.
 */
class SavedUIAdapter {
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
   * Activate this adapter - called when switching to saved context
   * @param {object} handler - The SavedItemHandler instance
   */
  activate(handler) {
    this.handler = handler;

    // Hide UIManager's toolbar (SavedItemHandler has its own)
    this.uiManager.getToolbarDiv().hide();

    this.uiManager.setPageName(pageName());
    handler?.useStatusBar(this.uiManager.getBarSections());
  }

  /**
   * Deactivate this adapter - called when switching away from saved context
   */
  deactivate() {
    // Show UIManager's toolbar again when leaving saved
    this.uiManager.getToolbarDiv().show();
    this.handler = null;
  }
}

export default SavedUIAdapter;
