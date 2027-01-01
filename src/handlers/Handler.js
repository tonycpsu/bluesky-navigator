// Handler.js - Base handler class for keyboard input handling

import { TOGGLE_BAR_EVENT } from '../bar/NotificationBar.js';
import { hasTopicsBar } from '../bar/tickerTopics.js';
import { TOGGLE_TOPICS_EVENT } from '../bar/TopicsList.js';
import { ShortcutOverlay } from '../components/ShortcutOverlay.js';
import { TOGGLE_LEFT_SIDEBAR_EVENT } from '../components/LeftSidebar.js';
import { isUserTyping, isModalOpen } from '../utils.js';
import { OPEN_WATCHED_TAB_EVENT } from '../watch/WatchService.js';

/**
 * Base handler class that provides keyboard binding and global navigation shortcuts.
 * All page-specific handlers extend from this class.
 */
export class Handler {
  constructor(name, config, state, api) {
    this.name = name;
    this.config = config;
    this.state = state;
    this.api = api;
    this.items = [];
    this.handleInput = this.handleInput.bind(this);
    this.shortcutOverlay = new ShortcutOverlay(config);
  }

  activate() {
    this.bindKeys();
  }

  deactivate() {
    this.unbindKeys();
  }

  isActive() {
    return true;
  }

  bindKeys() {
    document.addEventListener('keydown', this.handleInput, true);
  }

  unbindKeys() {
    document.removeEventListener('keydown', this.handleInput, true);
  }

  handleInput(event) {
    // Skip processing when user is typing in an input field
    // This prevents freezing during compose and allows normal text entry
    if (isUserTyping()) {
      return;
    }

    // Skip processing when a modal dialog is open
    if (isModalOpen()) {
      return;
    }

    if (event.altKey && !event.metaKey) {
      if (event.code === 'KeyH') {
        event.preventDefault();
        $("nav a[aria-label='Home']")[0].click();
      } else if (event.code === 'KeyE') {
        event.preventDefault();
        $("nav a[aria-label='Explore']")[0].click();
      } else if (event.code === 'KeyS') {
        event.preventDefault();
        $("nav a[aria-label='Saved']")[0].click();
      } else if (event.code === 'KeyN') {
        event.preventDefault();
        $("nav a[aria-label='Notifications']")[0].click();
      } else if (event.code === 'KeyM') {
        event.preventDefault();
        $("nav a[aria-label='Chat']")[0].click();
      } else if (event.code === 'KeyF') {
        event.preventDefault();
        $("nav a[aria-label='Feeds']")[0].click();
      } else if (event.code === 'KeyL') {
        event.preventDefault();
        $("nav a[aria-label='Lists']")[0].click();
      } else if (event.code === 'KeyP') {
        event.preventDefault();
        $("nav a[aria-label='Profile']")[0].click();
      } else if (event.code === 'Comma') {
        event.preventDefault();
        $("nav a[aria-label='Settings']")[0].click();
      } else if (event.code === 'Period') {
        event.preventDefault();
        this.config.open();
      } else if (event.code === 'KeyB') {
        event.preventDefault();
        document.dispatchEvent(new window.CustomEvent(TOGGLE_LEFT_SIDEBAR_EVENT));
      } else if (
        // With AltGr the W is a letter
        event.code === 'KeyW' &&
        !event.shiftKey &&
        !event.ctrlKey &&
        // The Watched tab is there when it has threads or topics to show
        (this.config.get('watchThreads') || this.config.get('trendingTopics'))
      ) {
        event.preventDefault();
        document.dispatchEvent(new window.CustomEvent(OPEN_WATCHED_TAB_EVENT));
      } else if (event.code === 'Enter' && $('.config-modal').is(':visible')) {
        event.preventDefault();
        // Enter to save is handled by the modal's Save button
      }
    } else if (!event.altKey && !event.metaKey) {
      if (event.code == 'Escape' && $('.config-modal').is(':visible')) {
        event.preventDefault();
        this.config.close();
      } else if (event.key === '?') {
        event.preventDefault();
        this.shortcutOverlay.toggle(this.name);
      } else if (event.key === 'b' && !event.ctrlKey) {
        event.preventDefault();
        // Held down, it would open and close the panel in turns
        if (!event.repeat) document.dispatchEvent(new window.CustomEvent(TOGGLE_BAR_EVENT));
      } else if (event.key === 't' && !event.ctrlKey && hasTopicsBar(this.config)) {
        event.preventDefault();
        if (!event.repeat) document.dispatchEvent(new window.CustomEvent(TOGGLE_TOPICS_EVENT));
      }
    }
  }
}
