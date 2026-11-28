// Pure age math for highlighting post timestamps by how old they are.

/** Periods a user can pick for the timestamp age highlight. */
export const TIMESTAMP_AGE_PERIODS = ['1 day', '3 days', '1 week', '2 weeks', '1 month'];

export const DEFAULT_TIMESTAMP_AGE_PERIOD = '1 week';

/** Level for posts at or past the period. */
export const OLD_LEVEL = 5;

const HOUR_MS = 3600e3;
const DAY_MS = 24 * HOUR_MS;

const PERIOD_MS = {
  '1 day': DAY_MS,
  '3 days': 3 * DAY_MS,
  '1 week': 7 * DAY_MS,
  '2 weeks': 14 * DAY_MS,
  '1 month': 30 * DAY_MS,
};

/** Fixed in-period boundaries, kept only when they fall below half the period. */
const FIXED_BOUNDS_MS = [HOUR_MS, 6 * HOUR_MS, DAY_MS];

/**
 * @param {string} option One of TIMESTAMP_AGE_PERIODS.
 * @returns {number} The period in ms; unknown options fall back to one week.
 */
export function periodToMs(option) {
  return PERIOD_MS[option] ?? PERIOD_MS[DEFAULT_TIMESTAMP_AGE_PERIOD];
}

/**
 * Map a post's age onto a highlight level.
 * @param {number} ageMs Age of the post in ms; negative (future) ages count as fresh.
 * @param {number} periodMs Length of the highlight period in ms.
 * @returns {number | null} 0 (freshest) to 4 (just under the period), OLD_LEVEL at or past
 *   the period, or null for a non-finite age or a non-positive period.
 */
export function timestampAgeLevel(ageMs, periodMs) {
  if (!Number.isFinite(ageMs) || !(periodMs > 0)) return null;
  if (ageMs >= periodMs) return OLD_LEVEL;
  const age = Math.max(0, ageMs);
  const bounds = [
    ...FIXED_BOUNDS_MS.filter((bound) => bound < periodMs / 2),
    periodMs / 2,
    periodMs,
  ];
  const index = bounds.findIndex((bound) => age < bound);
  return Math.round((index * 4) / (bounds.length - 1));
}

/**
 * Read the epoch time from a timestamp link's aria-label.
 * @param {string | undefined} label e.g. "November 27, 2026 at 4:12 PM"
 * @returns {number | null} Epoch ms, or null when missing or unparseable.
 */
export function parsePostTime(label) {
  if (!label) return null;
  const time = new Date(label.replace(' at', '')).getTime();
  return Number.isNaN(time) ? null : time;
}

/** Selector for a post's timestamp links (the aria-label carries the post time). */
export const TIMESTAMP_LINK_SELECTOR = 'a[href^="/profile/"][data-tooltip*=" at "]';

/**
 * Selector for every element that shows a post time and gets age-tagged. Wider than
 * TIMESTAMP_LINK_SELECTOR: a quoted post's time and the post page's focused-post time
 * are divs (not links) that carry only data-tooltip.
 */
export const TIMESTAMP_AGE_SELECTOR = '[data-tooltip*=" at "]';

/**
 * Tag an element with a post time and its age level (read by the CSS).
 * @param {Element} el Any element showing a time (timestamp link, repost span).
 * @param {number | null} postedMs Epoch ms of the time shown, or null to clear the tag.
 * @param {number} nowMs Current time in epoch ms.
 * @param {number} periodMs Length of the highlight period in ms.
 */
export function tagTimestampAgeAt(el, postedMs, nowMs, periodMs) {
  el.classList.add('bsky-nav-ts-age');
  const level = postedMs === null ? null : timestampAgeLevel(nowMs - postedMs, periodMs);
  if (postedMs === null || level === null) {
    el.removeAttribute('data-bsky-nav-posted');
    el.removeAttribute('data-bsky-nav-age-level');
    return;
  }
  el.setAttribute('data-bsky-nav-posted', String(postedMs));
  el.setAttribute('data-bsky-nav-age-level', String(level));
}

/**
 * Tag a timestamp element with its post time and age level (read by the CSS).
 * @param {Element} link The timestamp element (post time in aria-label, else data-tooltip).
 * @param {number} nowMs Current time in epoch ms.
 * @param {number} periodMs Length of the highlight period in ms.
 */
export function tagTimestampAge(link, nowMs, periodMs) {
  const label = link.getAttribute('aria-label') ?? link.getAttribute('data-tooltip');
  tagTimestampAgeAt(link, parsePostTime(label), nowMs, periodMs);
}

/**
 * Recompute the age level of every tagged timestamp under root.
 * @param {ParentNode} root
 * @param {number} nowMs Current time in epoch ms.
 * @param {number} periodMs Length of the highlight period in ms.
 */
export function refreshTimestampAges(root, nowMs, periodMs) {
  for (const link of root.querySelectorAll('[data-bsky-nav-posted]')) {
    const level = timestampAgeLevel(
      nowMs - Number(link.getAttribute('data-bsky-nav-posted')),
      periodMs
    );
    if (level === null) link.removeAttribute('data-bsky-nav-age-level');
    else link.setAttribute('data-bsky-nav-age-level', String(level));
  }
}

/**
 * Remove all age tagging under root (the post-view modal stays unstyled).
 * @param {ParentNode} root
 */
export function stripTimestampAge(root) {
  root
    .querySelectorAll('.bsky-nav-ts-age, [data-bsky-nav-age-level], [data-bsky-nav-posted]')
    .forEach((el) => {
      el.classList.remove('bsky-nav-ts-age');
      el.removeAttribute('data-bsky-nav-age-level');
      el.removeAttribute('data-bsky-nav-posted');
    });
}

/**
 * CSS variables that override the timestamp age colors.
 * @param {{themeColors: boolean, freshColor: string, oldColor: string}} config
 * @returns {Record<string, string>} Empty when theme colors are in use.
 */
export function timestampAgeColorVars({ themeColors, freshColor, oldColor }) {
  if (themeColors) return {};
  return { '--bsky-nav-ts-fresh': freshColor, '--bsky-nav-ts-old': oldColor };
}
