// Read marks on the replies and quotes in a watch's `unseen` lists: `readAt` and `unreadAt`,
// both optional. The newest mark wins, and an entry without marks is unread.

import { timeOf } from './times.js';

/** How long after it was read an entry is still listed. */
export const HIDE_READ_AFTER_MS = 24 * 60 * 60 * 1000;
/**
 * How long after it was read an entry is removed from storage. Much later than it is hidden: to a
 * merge, a removed entry looks dismissed, so an unread mark made on another device meanwhile
 * would be lost.
 */
export const REMOVE_READ_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** The later of two marks (either may be missing). */
function laterOf(a, b) {
  if (!a) return b;
  if (!b) return a;
  return timeOf(b) > timeOf(a) ? b : a;
}

/** `entry` with these marks; the same object if neither changes. A missing mark is not added. */
function withMarks(entry, readAt, unreadAt) {
  if (readAt === entry.readAt && unreadAt === entry.unreadAt) return entry;
  return { ...entry, ...(readAt && { readAt }), ...(unreadAt && { unreadAt }) };
}

/**
 * Whether an entry is unread: never read, or marked unread after it was.
 * @param {{readAt?: string, unreadAt?: string}} entry
 * @returns {boolean}
 */
export function isUnread(entry) {
  return !entry.readAt || timeOf(entry.unreadAt) > timeOf(entry.readAt);
}

/**
 * Apply a read time copied from elsewhere, which never undoes a later unread mark.
 * @param {object} entry
 * @param {string|undefined} atIso
 * @returns {object} the entry, unchanged if it already has a read time as late
 */
export function withRead(entry, atIso) {
  return withMarks(entry, laterOf(entry.readAt, atIso), entry.unreadAt);
}

/**
 * The reader marks an entry read, which wins over an unread mark dated ahead of now.
 * @param {object} entry
 * @param {string} nowIso
 * @returns {object}
 */
export function readNow(entry, nowIso) {
  return withMarks(entry, laterOf(nowIso, entry.unreadAt), entry.unreadAt);
}

/**
 * The reader marks an entry unread, which wins over a read time as late as now or later.
 * @param {object} entry
 * @param {string} nowIso
 * @returns {object}
 */
export function unreadNow(entry, nowIso) {
  const read = timeOf(entry.readAt);
  const unreadAt =
    entry.readAt && read >= timeOf(nowIso) ? new Date(read + 1).toISOString() : nowIso;
  return withMarks(entry, entry.readAt, unreadAt);
}

/**
 * Merge the marks of two copies of an entry.
 * @param {object} a
 * @param {object} b
 * @returns {object} `a` with the later of each mark
 */
export function mergeMarks(a, b) {
  return withMarks(a, laterOf(a.readAt, b.readAt), laterOf(a.unreadAt, b.unreadAt));
}

/** Whether an entry is read, and was at least `ms` ago. */
function isReadFor(entry, ms, nowMs) {
  return !isUnread(entry) && nowMs - timeOf(entry.readAt) >= ms;
}

/**
 * Whether an entry was read long enough ago to be left out of lists (it is still stored).
 * @param {object} entry
 * @param {number} nowMs
 * @returns {boolean}
 */
export function isReadHidden(entry, nowMs) {
  return isReadFor(entry, HIDE_READ_AFTER_MS, nowMs);
}

/**
 * Whether an entry was read long enough ago to be removed from storage.
 * @param {object} entry
 * @param {number} nowMs
 * @returns {boolean}
 */
export function isReadExpired(entry, nowMs) {
  return isReadFor(entry, REMOVE_READ_AFTER_MS, nowMs);
}

/**
 * Cap a list of unseen entries, oldest first: read entries are dropped before unread ones, and of
 * those the hidden ones first. The oldest go first within each, and the rest keep their order.
 * @param {object[]} entries
 * @param {number} max
 * @param {(entry: object) => boolean} [isHidden]
 * @returns {object[]} the same array if it is within the cap
 */
export function capUnseen(entries, max, isHidden = () => false) {
  const excess = entries.length - max;
  if (excess <= 0) return entries;
  const unread = entries.filter(isUnread);
  const readFirst = [
    ...entries.filter((e) => !isUnread(e)),
    ...unread.filter(isHidden),
    ...unread.filter((e) => !isHidden(e)),
  ];
  const dropped = new Set(readFirst.slice(0, excess));
  return entries.filter((e) => !dropped.has(e));
}
