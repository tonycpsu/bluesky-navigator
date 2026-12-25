// Pure helpers for the records of muted topics: their limit, when a mute ends by itself,
// tombstones, and merging copies from other tabs and devices.
//
// A TopicMute is { topicId, name, description, category, mutedAt, updatedAt, removedAt, clearedAt,
// lastActiveAt }, with ISO times or null. `clearedAt` is the last removal before this mute, and
// `lastActiveAt` the newest post that a read of the topic's feed has found.

import { timeOf } from '../watch/times.js';
import { TOPIC_TOMBSTONE_TTL_MS, compare, laterOf, newerValue } from './topicRecords.js';

/** Most topics that can be muted at once. */
export const MAX_MUTES = 20;
/** A mute ends once its topic's feed has listed nothing new for this long. */
export const MUTE_ENDS_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Mute a topic.
 * @param {object} trend Trend, or anything else with a topic's id, name, description and category
 * @param {string} nowIso
 * @returns {object} TopicMute
 */
export function createMute(trend, nowIso) {
  return {
    topicId: trend.topicId,
    name: trend.name ?? '',
    description: trend.description ?? '',
    category: trend.category ?? '',
    mutedAt: nowIso,
    updatedAt: nowIso,
    removedAt: null,
    clearedAt: null,
    lastActiveAt: null,
  };
}

/**
 * Unmute a topic, leaving a tombstone so the removal syncs.
 * @param {object} record TopicMute
 * @param {string} nowIso
 * @returns {object} tombstone TopicMute, removed no earlier than it was muted: a merge would
 *   otherwise keep the mute
 */
export function removeMute(record, nowIso) {
  const removedAt = laterOf(nowIso, record.mutedAt);
  return { ...createMute(record, record.mutedAt), updatedAt: removedAt, removedAt };
}

/**
 * Whether a record is a mute in force (not a tombstone).
 * @param {object|undefined} record TopicMute
 * @returns {boolean}
 */
export function isMuted(record) {
  return Boolean(record) && !record.removedAt;
}

/**
 * The mutes in force, newest first.
 * @param {object} map of topicId to TopicMute
 * @returns {object[]} TopicMute[]
 */
export function liveMutes(map) {
  return Object.values(map || {})
    .filter(isMuted)
    .sort((a, b) => timeOf(b.mutedAt) - timeOf(a.mutedAt) || compare(a.topicId, b.topicId));
}

/**
 * Whether another topic can be muted.
 * @param {object} map of topicId to TopicMute
 * @returns {boolean}
 */
export function canAddMute(map) {
  return liveMutes(map).length < MAX_MUTES;
}

/**
 * Note a read of a muted topic's feed. The mute ends if neither the read nor an earlier one found
 * a post from the last 7 days, and the mute itself is that old. A new `lastActiveAt` doesn't move
 * `updatedAt`.
 * @param {object|undefined} record TopicMute
 * @param {{at: number}[]} facts what the read found, with the time indexed (ms; 0 if unknown);
 *   none if the feed is gone
 * @param {number} nowMs
 * @param {object} [options]
 * @param {boolean} [options.partial] part of the read failed, so it can't end the mute
 * @returns {object|undefined} TopicMute (the same one if nothing changed)
 */
export function noteMuteRead(record, facts, nowMs, { partial = false } = {}) {
  if (!isMuted(record)) return record;
  // A time in the future would keep the mute until then
  const newestMs = facts
    .map(({ at }) => Math.min(at, nowMs))
    .reduce((newest, at) => (at > newest ? at : newest), timeOf(record.lastActiveAt));
  if (!partial && nowMs - Math.max(newestMs, timeOf(record.mutedAt)) >= MUTE_ENDS_AFTER_MS) {
    return removeMute(record, new Date(nowMs).toISOString());
  }
  if (newestMs === timeOf(record.lastActiveAt)) return record;
  return { ...record, lastActiveAt: new Date(newestMs).toISOString() };
}

/**
 * Merge two copies of a topic's mute (either may be missing). As with watched topics, copies
 * muted at or before the latest removal are discarded, and the survivor remembers that removal in
 * `clearedAt`. With no survivor the result is a tombstone.
 * @param {object|undefined} a TopicMute
 * @param {object|undefined} b TopicMute
 * @returns {object|undefined} TopicMute
 */
export function mergeMute(a, b) {
  if (!a || !b) return a || b;

  const clearedAt = [a.removedAt, a.clearedAt, b.removedAt, b.clearedAt].reduce(laterOf, null);
  const survives = (c) => isMuted(c) && (!clearedAt || timeOf(c.mutedAt) > timeOf(clearedAt));
  if (survives(a) !== survives(b)) return { ...(survives(a) ? a : b), clearedAt };

  const merged = {
    topicId: a.topicId,
    name: newerValue(a, b, 'name'),
    description: newerValue(a, b, 'description'),
    category: newerValue(a, b, 'category'),
    mutedAt: laterOf(a.mutedAt, b.mutedAt),
  };
  if (!survives(a)) return removeMute(merged, clearedAt);
  return {
    ...merged,
    updatedAt: laterOf(a.updatedAt, b.updatedAt),
    removedAt: null,
    clearedAt,
    lastActiveAt: laterOf(a.lastActiveAt, b.lastActiveAt),
  };
}

/**
 * Merge two maps of mutes record by record.
 * @param {object} a map of topicId to TopicMute
 * @param {object} b map of topicId to TopicMute
 * @returns {object}
 */
export function mergeMuteMaps(a, b) {
  const result = {};
  const ids = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  // Object.hasOwn: an id such as `constructor` would otherwise find an inherited property
  const own = (map, id) => (map && Object.hasOwn(map, id) ? map[id] : undefined);
  for (const id of ids) result[id] = mergeMute(own(a, id), own(b, id));
  return result;
}

/** Whether a record is a tombstone old enough to be dropped. */
function isOldTombstone(record, nowMs) {
  return !isMuted(record) && nowMs - timeOf(record.removedAt) > TOPIC_TOMBSTONE_TTL_MS;
}

/**
 * Whether any of these records is a tombstone old enough to be dropped.
 * @param {object} map of topicId to TopicMute
 * @param {number} nowMs
 * @returns {boolean}
 */
export function hasOldTombstones(map, nowMs) {
  return Object.values(map || {}).some((record) => isOldTombstone(record, nowMs));
}

/**
 * Drop old tombstones. Mutes in force are never dropped, as only a read can end one.
 * @param {object} map of topicId to TopicMute
 * @param {number} nowMs
 * @returns {object}
 */
export function pruneMutes(map, nowMs) {
  return Object.fromEntries(
    Object.entries(map || {}).filter(([, record]) => !isOldTombstone(record, nowMs))
  );
}
