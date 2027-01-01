// The trending topics the reader has dismissed from the topics bar and What's new: a small list in GM
// storage. Each is out of both as long as it trends, and until it has been off the trending list for
// some days. Nothing is muted by that.

const VERSION = 1;
/** How long a topic must be off the trending list to come back with the next time it trends. */
const OFF_LIST_MS = 7 * 24 * 60 * 60 * 1000;

const isEntry = (t) => typeof t?.topicId === 'string' && Number.isFinite(Date.parse(t?.at));
const entriesOf = (stored) =>
  stored?.version === VERSION && Array.isArray(stored.topics) ? stored.topics : [];

/**
 * The topics that are dismissed now.
 * @param {any} stored as from `addDismissed`, or nothing
 * @param {number} nowMs
 * @returns {{topicId: string, at: string}[]} `at` is when each was last known to trend
 */
export function currentDismissed(stored, nowMs) {
  return entriesOf(stored).filter((t) => isEntry(t) && nowMs - Date.parse(t.at) < OFF_LIST_MS);
}

/**
 * Dismiss a topic.
 * @param {any} stored what is stored now, or nothing
 * @param {string} topicId
 * @param {number} nowMs
 * @returns {{version: number, topics: object[]}} what to store
 */
export function addDismissed(stored, topicId, nowMs) {
  const others = currentDismissed(stored, nowMs).filter((t) => t.topicId !== topicId);
  return { version: VERSION, topics: [...others, { topicId, at: new Date(nowMs).toISOString() }] };
}

/**
 * Note which topics trend now, dropping those that were off the list for too long before.
 * @param {any} stored what is stored now, or nothing
 * @param {Set<string>} trendingIds
 * @param {number} nowMs
 * @returns {{version: number, topics: object[]}|null} what to store, or null if nothing changes
 */
export function noteDismissed(stored, trendingIds, nowMs) {
  const current = currentDismissed(stored, nowMs);
  const isSame = current.length === entriesOf(stored).length;
  if (isSame && !current.some((t) => trendingIds.has(t.topicId))) return null;
  const at = new Date(nowMs).toISOString();
  const topics = current.map((t) => (trendingIds.has(t.topicId) ? { ...t, at } : t));
  return { version: VERSION, topics };
}
