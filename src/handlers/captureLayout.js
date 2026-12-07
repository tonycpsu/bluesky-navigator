/**
 * Layout choices for thread screenshots: how many columns a long thread wraps into, and the
 * pixel ratio that keeps the image within the browser's canvas limits.
 */

import constants from '../constants.js';

const frameWidth = (columns) =>
  columns * constants.CAPTURE_COLUMN_WIDTH +
  (columns - 1) * constants.CAPTURE_COLUMN_GAP +
  2 * constants.CAPTURE_FRAME_PADDING;

/**
 * The number of columns (1 to CAPTURE_MAX_COLUMNS) that makes the captured image closest to
 * square, given the frame's height as one column (padding included). Columns are balanced, so
 * each holds about an equal share of the content.
 */
export function chooseCaptureColumns(singleColumnHeight) {
  const padding = 2 * constants.CAPTURE_FRAME_PADDING;
  const content = Math.max(0, singleColumnHeight - padding);
  let best = 1;
  let bestSkew = Infinity;
  for (let n = 1; n <= constants.CAPTURE_MAX_COLUMNS; n++) {
    const skew = Math.abs(Math.log(frameWidth(n) / (content / n + padding)));
    if (skew < bestSkew) {
      best = n;
      bestSkew = skew;
    }
  }
  return best;
}

/**
 * The pixel ratio to capture a width x height (CSS pixels) element at: CAPTURE_PIXEL_RATIO,
 * or lower just enough that the canvas fits the per-side and total-pixel limits, but not
 * below 1.
 */
export function chooseCapturePixelRatio(width, height) {
  const side = constants.CAPTURE_MAX_CANVAS_SIDE / Math.max(width, height, 1);
  const area = Math.sqrt(constants.CAPTURE_MAX_CANVAS_AREA / Math.max(width * height, 1));
  const ratio = Math.min(constants.CAPTURE_PIXEL_RATIO, side, area);
  // Round down so rounding never pushes the canvas over the limit
  return Math.max(1, Math.floor(ratio * 100) / 100);
}
