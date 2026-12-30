// Which replies a watch reports, decided here alone: those within its depth, in branches that are on
// (branches.js). A watch record may hold `depth` (1 to 3) and `depthAt`, when it was set; one without
// them, from before there were depths, reports every level.
//
// A reply's level is how far below the watched post it is. Posts with which the author goes on count
// as the watched post: they are at level 1, and so are the replies to them. A reply's place is its
// `path` and `level`, as entries of `unseen` have them; either can be missing.

import { MAX_BRANCHES, isBranchOn, onSince } from './branches.js';
import { timeOf } from './times.js';

export const MAX_DEPTH = 3;
/** The depth of new watches: replies to the post itself. */
export const DEFAULT_DEPTH = 1;

/** Whether it is a depth a watch can have. */
export const isDepth = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_DEPTH;

/**
 * A record's depth and when it was set.
 * @param {{depth?: any, depthAt?: any}|undefined} record WatchRecord
 * @returns {{depth: number, at: string}|null} null: every level, as either isn't there or valid
 */
export function depthOf(record) {
  const { depth, depthAt } = record ?? {};
  if (!isDepth(depth) || typeof depthAt !== 'string' || timeOf(depthAt) === 0) return null;
  return { depth, at: new Date(depthAt).toISOString() };
}

/** Whether it is a level a reply can be at. */
export const isLevel = (value) => Number.isInteger(value) && value >= 1;

/**
 * The level of the replies to a reply. Those to the watched post are at 1.
 * @param {number} level the reply's
 * @param {boolean} isByAuthor whether the watched post's author wrote it. At level 1 it goes on with
 *   that post then, as it answers that or another one of those
 * @returns {number}
 */
export function replyLevelOf(level, isByAuthor) {
  return level === 1 && isByAuthor ? 1 : level + 1;
}

/**
 * Whether a watch reports a reply. One whose level isn't known is taken to be within the depth.
 * @param {object|undefined} record WatchRecord
 * @param {{path?: string[], level?: number}} place the reply's
 * @returns {boolean}
 */
export function isReported(record, { path, level }) {
  const isWithin = level === undefined || level <= (depthOf(record)?.depth ?? Infinity);
  return isWithin && isBranchOn(record, path);
}

/**
 * Whether a watch covers the replies to a reply, for its bell to turn them off and on.
 * @param {object} record WatchRecord
 * @param {number|undefined} replyLevel the level they are at, or the most it can be; one that isn't
 *   known is within no depth
 * @returns {boolean}
 */
export function coversRepliesTo(record, replyLevel) {
  const limit = depthOf(record);
  return !limit || (replyLevel !== undefined && replyLevel <= limit.depth);
}

/**
 * Since when a watch reports the replies in a place, by what was set last of its branch and the
 * depth. It tells whether one skipped came later, and was skipped by a device that hadn't heard.
 * @param {object} record WatchRecord
 * @param {{path?: string[], level?: number}} place
 * @returns {number|null} in ms; null if it doesn't, or nothing tells
 */
export function reportedSince(record, { path, level }) {
  if (!isReported(record, { path, level })) return null;
  const branchMs = onSince(record, path);
  const limit = depthOf(record);
  // Level 1 is within every depth, so what was skipped there was in a branch that was off
  if (!limit || !(level > 1)) return branchMs;
  // So may this have been, in one whose setting is gone
  const isFull = Object.keys(record.branches ?? {}).length >= MAX_BRANCHES;
  if (branchMs === null && isFull) return null;
  return Math.max(branchMs ?? 0, timeOf(limit.at));
}

/**
 * A record as shown: without the replies it doesn't report. They stay stored, to be back when it
 * does again.
 * @param {object} record WatchRecord
 * @param {(entry: object) => {path?: string[], level?: number}} [placeIn] the place of an entry, for
 *   those stored without all of it
 * @returns {object} WatchRecord, the same object if it hides none
 */
export function withoutUnreported(record, placeIn = (entry) => entry) {
  if (!record.branches && !depthOf(record)) return record;
  const unseen = (record.unseen || []).filter((entry) => isReported(record, placeIn(entry)));
  return unseen.length < (record.unseen || []).length ? { ...record, unseen } : record;
}

/**
 * Set how deep a watch goes.
 * @param {object} record WatchRecord (live)
 * @param {number} depth 1 to MAX_DEPTH
 * @param {string} nowIso
 * @returns {object} WatchRecord
 */
export function setDepth(record, depth, nowIso) {
  // As for a branch's setting (setBranch): merges would drop one from before the last or the watch
  const beforeMs = timeOf(depthOf(record)?.at);
  const atMs = Math.max(timeOf(nowIso), beforeMs + 1, timeOf(record.watchedAt));
  return { ...record, depth, depthAt: new Date(atMs).toISOString(), updatedAt: nowIso };
}

/**
 * The depth of a merge: the one set last. Of two set at the same time the deeper one, which loses no
 * news.
 * @param {object[]} copies WatchRecord[]
 * @param {string} [sinceIso] when the merged watch began: an older one is of a watch stopped before
 * @returns {{depth?: number, depthAt?: string}} empty if no copy has one
 */
export function mergeDepth(copies, sinceIso) {
  const [last] = copies
    .map(depthOf)
    .filter((set) => set && timeOf(set.at) >= timeOf(sinceIso))
    .sort((a, b) => timeOf(b.at) - timeOf(a.at) || b.depth - a.depth);
  return last ? { depth: last.depth, depthAt: last.at } : {};
}

/**
 * The depth of a watch that begins anew at `atIso`: as it was, but not dated before that.
 * @param {object} record WatchRecord
 * @param {string} atIso
 * @returns {{depth?: number, depthAt?: string}}
 */
export function renewDepth(record, atIso) {
  const set = depthOf(record);
  if (!set) return {};
  return { depth: set.depth, depthAt: timeOf(set.at) > timeOf(atIso) ? set.at : atIso };
}
