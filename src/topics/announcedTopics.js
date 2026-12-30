// The new trending topics announced in the last day, for the notification bar: a small list in GM
// storage, written when an alert takes them, as the trend memory forgets their names then.

const VERSION = 1;
/** How long a topic stays in the list. */
const ANNOUNCED_TTL_MS = 24 * 60 * 60 * 1000;
/** How much of a description or category is kept. */
const MAX_TEXT = 200;

/** A list as it is stored. */
export function announcedList(topics) {
  return { version: VERSION, topics };
}

function isAnnounced(t) {
  return [t?.topicId, t?.name, t?.link, t?.at].every((value) => typeof value === 'string');
}

/**
 * The announced topics to show.
 * @param {any} stored as from `addAnnounced`, or nothing
 * @param {number} nowMs
 * @param {Set<string>} [excludedIds] topics to leave out
 * @returns {{topicId: string, name: string, link: string, at: string, description?: string,
 *   category?: string}[]} oldest first
 */
export function currentAnnounced(stored, nowMs, excludedIds = new Set()) {
  if (stored?.version !== VERSION || !Array.isArray(stored.topics)) return [];
  return stored.topics.filter(
    (t) =>
      isAnnounced(t) && nowMs - Date.parse(t.at) < ANNOUNCED_TTL_MS && !excludedIds.has(t.topicId)
  );
}

/**
 * A list without some of its entries. A topic announced again since is another entry, and stays.
 * @param {object[]} topics as from `currentAnnounced`
 * @param {object[]} entries from an earlier list
 * @returns {object[]}
 */
export function withoutEntries(topics, entries) {
  return topics.filter((t) => !entries.some((e) => e.topicId === t.topicId && e.at === t.at));
}

const cut = (text) => Array.from(text).slice(0, MAX_TEXT).join('');

/**
 * Add topics announced now, dropping those that are too old.
 * @param {any} stored what is stored now, or nothing
 * @param {object[]} trends Trend[]
 * @param {number} nowMs
 * @returns {{version: number, topics: object[]}} what to store
 */
export function addAnnounced(stored, trends, nowMs) {
  const at = new Date(nowMs).toISOString();
  const added = trends.map(({ topicId, name, link, description, category }) => ({
    topicId,
    name,
    link: link ?? '',
    at,
    ...(description && { description: cut(description) }),
    ...(category && { category: cut(category) }),
  }));
  const addedIds = new Set(added.map((t) => t.topicId));
  return announcedList([...currentAnnounced(stored, nowMs, addedIds), ...added]);
}
