// Where the post of the topics bar goes beside the feed (TopicPostPreview.js). No DOM access.

const MAX_WIDTH_PX = 560;
/** With less it would be a narrow strip. */
const MIN_WIDTH_PX = 250;
/** A window about as wide as that, whose scrollbar comes and goes, doesn't change its mind. */
const SLACK_PX = 20;
/** As the fixed sidecar's distance from the feed and from the window's edge. */
const GAP_PX = 16;
/** From the window's top, where it isn't a part of the topics bar. */
const TOP_PX = 8;
/** At least so much below the topics bar: pages without a toolbar have a low header. */
const MIN_HEADER_PX = 96;

/**
 * @param {object} options
 * @param {number} options.columnRight the right edge of the center column, in px
 * @param {number} options.windowRight that of the window, without its scrollbar
 * @param {number} options.pageTop the height of the topics bar at the top of the page, or 0
 * @param {number} options.headerEnd where the page's header ends, as `measureToolbarHeight`
 * @param {boolean} options.hadRoom whether there was room before
 * @returns {{left: number, top: number, width: number, end: number, taken: number,
 *   isJoined: boolean, isToEdge: boolean}|null} null without room. `end`: its lower edge, `taken`:
 *   how much of the topics bar's line it is over, `isJoined`: whether it is a part of the topics bar,
 *   `isToEdge`: whether it reaches the window's right edge
 */
export function previewSpot({ columnRight, windowRight, pageTop, headerEnd, hadRoom }) {
  const beside = windowRight - columnRight;
  const room = beside - 2 * GAP_PX;
  if (room < MIN_WIDTH_PX - (hadRoom ? SLACK_PX : 0)) return null;
  const isJoined = pageTop > 0;
  const end = Math.round(Math.max(headerEnd, pageTop + MIN_HEADER_PX));
  const width = Math.min(room, MAX_WIDTH_PX);
  if (!isJoined) {
    const left = columnRight + GAP_PX;
    return { left, top: TOP_PX, width, end, taken: 0, isJoined, isToEdge: false };
  }
  const isToEdge = room <= MAX_WIDTH_PX;
  return {
    left: columnRight,
    top: 0,
    width: isToEdge ? beside : width + 2 * GAP_PX,
    end,
    taken: beside,
    isJoined,
    isToEdge,
  };
}
