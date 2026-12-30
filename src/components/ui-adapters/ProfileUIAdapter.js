import { pageName } from './pageName.js';

/**
 * ProfileUIAdapter - Adapter for profile pages
 *
 * ProfileItemHandler manages its own toolbar (for search/filter) and fills UIManager's status bar
 * with its counts and feed map.
 */
class ProfileUIAdapter {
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
   * Activate this adapter - called when switching to profile context
   * @param {object} handler - The ProfileItemHandler instance
   */
  activate(handler) {
    this.handler = handler;

    // Hide UIManager's toolbar (ProfileItemHandler has its own for search/filter)
    this.uiManager.getToolbarDiv().hide();

    this.uiManager.setPageName(pageName());
    handler?.useStatusBar(this.uiManager.getBarSections());
  }

  /**
   * Deactivate this adapter - called when switching away from profile context
   */
  deactivate() {
    // Show UIManager's toolbar again when leaving profile
    this.uiManager.getToolbarDiv().show();
    this.handler = null;
  }
}

export default ProfileUIAdapter;
