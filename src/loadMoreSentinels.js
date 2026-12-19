// loadMoreSentinels.js - Which of bsky.app's load-more sentinels belongs to the feed on screen

/**
 * bsky.app's web List (src/view/com/util/List.web.tsx) watches an empty "tail" div after its
 * rows with an IntersectionObserver and loads the next page when it comes into view. Every
 * List has one, and lists stay mounted when hidden: the other tabs of a profile's pager
 * (Posts / Replies / Media / Videos) and earlier screens (the home feed behind a profile) are
 * kept with display:none. Each List also remounts its tail whenever its height changes, so
 * the sentinel observed last is often not the one on screen (a tab that was just hidden
 * re-observes a new tail as it shrinks to nothing).
 *
 * The registry keeps every sentinel bsky.app observes, with its observer's callback, so the
 * one for the feed on screen can be picked when more posts are wanted.
 */
export class LoadMoreSentinelRegistry {
  constructor() {
    // sentinel element -> callback, oldest registration first
    this.entries = new Map();
  }

  add(sentinel, callback) {
    // Re-adding moves it to the end (most recent)
    this.entries.delete(sentinel);
    this.entries.set(sentinel, callback);
    this.prune();
  }

  remove(sentinel, callback) {
    if (this.entries.get(sentinel) === callback) this.entries.delete(sentinel);
  }

  /** Drop sentinels React has removed from the page. */
  prune() {
    for (const sentinel of this.entries.keys()) {
      if (!sentinel.isConnected) this.entries.delete(sentinel);
    }
  }

  /** [{ sentinel, callback }], most recently observed first. */
  candidates() {
    this.prune();
    return [...this.entries].reverse().map(([sentinel, callback]) => ({ sentinel, callback }));
  }
}

/** Whether an element is rendered (not in a display:none tree, such as a hidden tab or screen). */
export function isRendered(el) {
  if (typeof el.checkVisibility === 'function') return el.checkVisibility();
  return el.getClientRects().length > 0;
}

/** Whether `el` comes after `ref` in document order (and isn't inside it). */
export function follows(ref, el) {
  const pos = ref.compareDocumentPosition(el);
  return !!(pos & ref.DOCUMENT_POSITION_FOLLOWING) && !(pos & ref.DOCUMENT_POSITION_CONTAINED_BY);
}

/**
 * Pick the load-more sentinel for the feed on screen from `candidates` (most recent first).
 * `after` is the feed's last post, when known: the sentinel is its list's tail, so the
 * nearest rendered sentinel after it is the one. Otherwise (or if none follows it) the most
 * recently observed rendered one, and failing that the most recent of all, as before.
 * `isShown` and `isAfter` are injectable for tests.
 */
export function pickLoadMoreTarget(
  candidates,
  after = null,
  { isShown = isRendered, isAfter = follows } = {}
) {
  if (candidates.length === 0) return null;
  const shown = candidates.filter((c) => isShown(c.sentinel));
  if (after) {
    const following = shown.filter((c) => isAfter(after, c.sentinel));
    if (following.length > 0) {
      // The nearest one: no other following sentinel comes before it
      return following.find((c) =>
        following.every((other) => other === c || !isAfter(other.sentinel, c.sentinel))
      );
    }
  }
  return shown[0] ?? candidates[0];
}
