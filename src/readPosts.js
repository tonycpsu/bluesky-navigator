// Marking posts read or unread: in the script's own read state, then in the watched threads that
// list them.

/* global CustomEvent */

import { watchService } from './watch/WatchService.js';

/** Dispatched on `document` once posts were marked outside the page: `{postIds}` in `detail`. */
export const POSTS_READ_EVENT = 'bsky-nav-posts-read';

/**
 * Record posts as read or unread, saving each store once. The page's own copies are left to the
 * caller.
 * @param {object} stateManager
 * @param {Map<string, boolean>} changes post id -> whether it is now read
 */
export function savePostsRead(stateManager, changes) {
  const now = new Date().toISOString();
  const seen = { ...stateManager.state.seen };
  for (const [postId, isRead] of changes) {
    // An unread post has no entry at all, or the change would neither last nor sync
    if (isRead) seen[postId] = now;
    else delete seen[postId];
  }
  stateManager.updateState({ seen, lastUpdated: now });
  // The watch service looks at the read state too, so it is told after that is updated
  watchService.notePostsRead(changes);
}

/**
 * The same, and the active page restyles its copies of the posts (ItemHandler.restyleRead).
 * @param {object} stateManager
 * @param {Map<string, boolean>} changes
 */
export function markPostsRead(stateManager, changes) {
  savePostsRead(stateManager, changes);
  const detail = { postIds: [...changes.keys()] };
  document.dispatchEvent(new CustomEvent(POSTS_READ_EVENT, { detail }));
}
