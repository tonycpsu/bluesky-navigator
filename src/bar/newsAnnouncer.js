// Tells screen readers how many items are new in the notification bar, as that number rises.

/** The least time between two announcements. */
const GAP_MS = 5 * 1000;

/**
 * @param {object} options
 * @param {(text: string) => void} options.announce
 * @param {{setTimeout: Function, now: () => number}} options.timers
 * @returns {(count: number, options?: {isLoading?: boolean}) => void} call it with the number of new
 *   items, however often. A rise is announced once, several within a few seconds together. The first
 *   number isn't, nor with `isLoading` what was there before: a page load is no news.
 */
export function createNewsAnnouncer({ announce, timers }) {
  let current = null;
  // The number before the rise that is still to be announced, or null
  let before = null;
  let lastAt = -Infinity;
  const say = () => {
    const isStillUp = current > before;
    before = null;
    if (!isStillUp) return;
    lastAt = timers.now();
    announce(`${current} new`);
  };
  return (count, { isLoading = false } = {}) => {
    const isRise = current !== null && count > current && !isLoading;
    // What is new after a fall is news too
    if (before !== null) before = Math.min(before, count);
    if (isRise && before === null) {
      before = current;
      timers.setTimeout(say, Math.max(0, lastAt + GAP_MS - timers.now()));
    }
    current = count;
  };
}
