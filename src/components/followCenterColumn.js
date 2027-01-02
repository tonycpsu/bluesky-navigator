// Keeps the status bar in line with Bluesky's center column, on desktop from there to the window's
// right edge, publishes the bar's height and keeps that much room at the end of the page

import constants from '../constants.js';
import { waitForElement } from '../utils.js';
import { LAYOUT_CHANGED_EVENT, visibleCenterColumn } from './LeftSidebar.js';

/** On the document while the bar is as wide as the window, over Bluesky's left nav. */
export const FULL_WIDTH_CLASS = 'bsky-nav-bar-full-width';
const HEIGHT_VAR = '--bsky-nav-bar-height';
/** The room kept free for the bar at the end of the page (see `keepPageEnd`). */
const PAGE_END_VAR = '--bsky-nav-page-end';
/** Up to here the bar is no wider than the column. */
const NARROW_QUERY = '(max-width: 800px)';
/**
 * Dispatched on `document` when the bar or the column has moved, with `detail.isMoved`, or when the
 * bar or the panel in it has another height.
 */
export const BAR_CHANGED_EVENT = 'bsky-nav-bar-changed';

/**
 * Keep room for the bar at the end of the page. With less room the page gets shorter, and the
 * browser then moves a page that is scrolled to its end: the posts jump under the reader when, for
 * instance, the feed map goes. So room that is no longer needed stays until the reader has scrolled
 * far enough from the end for it to go unnoticed.
 * @returns {{setHeight: (height: number) => void, stop: () => void}}
 */
function keepPageEnd() {
  const root = document.documentElement;
  let wanted = 0;
  let kept = 0;

  const update = () => {
    if (kept === wanted) return;
    const longestScroll = root.scrollHeight - window.innerHeight - (kept - wanted);
    // Rounded up, as `scrollHeight` is rounded. A page at its top can't move.
    if (wanted < kept && window.scrollY > 0 && Math.ceil(window.scrollY) >= longestScroll) return;
    kept = wanted;
    root.style.setProperty(PAGE_END_VAR, `${kept}px`);
  };
  window.addEventListener('scroll', update, { passive: true });

  return {
    setHeight(height) {
      wanted = height;
      update();
    },
    stop() {
      window.removeEventListener('scroll', update);
      root.style.removeProperty(PAGE_END_VAR);
    },
  };
}

/**
 * Give the bar the left edge of the center column on the page shown. It goes on to the right edge of
 * the window, as in the stylesheet, but has the column's width in narrow windows. It is full width
 * on Messages and where there is no such column.
 * @param {HTMLElement} bar
 * @param {HTMLElement} summary - the part of the bar whose height counts
 * @returns {{schedule: () => void, stop: () => void}} `schedule` is for changes that nothing here
 *   notices: a move of the column that leaves its size alone, or another page
 */
export function followCenterColumn(bar, summary) {
  let frame = null;
  let column = null;
  let lastEdges = '';

  const place = () => {
    frame = null;
    const isMessages = constants.MESSAGES_PATH_REGEX.test(window.location.pathname);
    const shown = isMessages ? null : visibleCenterColumn();
    if (shown !== column) {
      if (column) columnObserver.unobserve(column);
      if (shown) columnObserver.observe(shown);
      column = shown;
    }
    const rect = column?.getBoundingClientRect();
    bar.style.left = rect ? `${rect.left}px` : '';
    document.documentElement.classList.toggle(FULL_WIDTH_CLASS, !rect);
    const isNarrow = window.matchMedia(NARROW_QUERY).matches;
    bar.style.width = rect && isNarrow ? `${rect.width}px` : '';
    // The column can get wider, or the window wider or higher, with the bar's left edge staying
    const own = bar.getBoundingClientRect();
    const edges = [own.left, own.right, own.bottom, rect?.right].join();
    if (edges === lastEdges) return;
    lastEdges = edges;
    document.dispatchEvent(
      new window.CustomEvent(BAR_CHANGED_EVENT, { detail: { isMoved: true } })
    );
  };

  const schedule = () => {
    if (frame === null) frame = window.requestAnimationFrame(place);
  };

  // In the next frame, not at once: moving the bar resizes `summary`, and a resize caused in an
  // observer's callback is an error in the page
  const columnObserver = new window.ResizeObserver(schedule);
  const pageEnd = keepPageEnd();
  const heightObserver = new window.ResizeObserver(() => {
    const height = summary.getBoundingClientRect().height;
    document.documentElement.style.setProperty(HEIGHT_VAR, `${height}px`);
    pageEnd.setHeight(height);
    document.dispatchEvent(new window.CustomEvent(BAR_CHANGED_EVENT));
  });
  heightObserver.observe(summary);

  // A page's column can come after its URL. The left nav comes when a narrow window is widened,
  // which gives a column that was there already its width.
  const pageObserver = waitForElement(
    `${constants.CENTER_COLUMN_SELECTOR}, ${constants.LEFT_NAV_COLUMN_SELECTOR}`,
    schedule
  );
  window.addEventListener('resize', schedule);
  document.addEventListener(LAYOUT_CHANGED_EVENT, schedule);
  place();

  return {
    schedule,
    stop() {
      if (frame !== null) window.cancelAnimationFrame(frame);
      columnObserver.disconnect();
      heightObserver.disconnect();
      pageEnd.stop();
      pageObserver.disconnect();
      window.removeEventListener('resize', schedule);
      document.removeEventListener(LAYOUT_CHANGED_EVENT, schedule);
      document.documentElement.style.removeProperty(HEIGHT_VAR);
      document.documentElement.classList.remove(FULL_WIDTH_CLASS);
    },
  };
}
