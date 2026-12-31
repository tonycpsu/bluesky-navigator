// What the reader has in front of them on Bluesky's Notifications page: its own list, or the Watched
// tab in its place.

import { waitForElement } from '../utils.js';
import { NOTIF_SELECTORS } from '../watch/WatchedTab.js';

/**
 * @param {object} options
 * @param {object} options.watchedTab WatchedTab
 * @param {(page: 'list'|'watched'|null) => void} options.onPage called with what is shown, however
 *   often; null on any other page
 * @returns {() => void} looks again: call it when the address has changed
 */
export function watchNotificationsPage({ watchedTab, onPage }) {
  const update = () => {
    if (window.location.pathname !== '/notifications') onPage(null);
    else if (watchedTab.isShown()) onPage('watched');
    // It can be there from an earlier visit
    else if (document.querySelector(NOTIF_SELECTORS.screen)) onPage('list');
  };
  watchedTab.onShownChange = update;
  waitForElement(NOTIF_SELECTORS.screen, update);
  update();
  return update;
}
