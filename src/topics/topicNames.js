// What trending topics were called before. Bluesky gives a topic another name as its story goes on,
// while most of its posts are still about what it was; its API has only the name now. So the names
// are remembered from each read of the trends, with the trend memory. Pure; stored data can have any
// shape.

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
/** How long after a change the earlier name is still told. */
const EARLIER_MS = 6 * HOUR_MS;
/** How long a topic's names are kept after it was last on the list, and of how many topics. */
const KEEP_MS = 6 * HOUR_MS;
const MAX_TOPICS = 200;
/** How many earlier names of a topic are kept. */
const MAX_EARLIER = 4;
const MAX_LENGTH = 200;
/** Two names with a larger part of the shorter one's words in common are for the same subject. */
const MAX_SAME_PART = 0.5;

/** Words that are in names whatever they are about. */
const LITTLE = new Set(
  'a an and are as at by for from has have in into is its of off on or over s says the to up us was with'.split(
    ' '
  )
);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const timeOf = (iso) => Date.parse(iso);

/** A name's words, also short ones such as "war", without the `s` of plurals and verbs. */
function wordsOfName(name) {
  const words = name.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const telling = words.filter((word) => !LITTLE.has(word));
  return new Set(telling.map((word) => word.replace(/(?<=\p{L}{3})(?<!s)s$/u, '')));
}

/**
 * Whether a topic is about something else under its new name, and it isn't just worded otherwise.
 * @param {string} before
 * @param {string} after
 * @returns {boolean}
 */
export function isOtherSubject(before, after) {
  const a = wordsOfName(before);
  const b = wordsOfName(after);
  const shorter = Math.min(a.size, b.size);
  if (shorter === 0) return false;
  return [...a].filter((word) => b.has(word)).length / shorter <= MAX_SAME_PART;
}

/** A stored entry `{name, from, seenAt, earlier}` without what can't be used in it, or null. */
function cleanEntry(entry) {
  const isNamed = (e) => isObject(e) && typeof e.name === 'string' && e.name !== '';
  if (!isNamed(entry) || !(timeOf(entry.seenAt) >= timeOf(entry.from))) return null;
  const earlier = (Array.isArray(entry.earlier) ? entry.earlier : []).filter(
    (e) => isNamed(e) && timeOf(e.until) >= timeOf(e.from)
  );
  return { name: entry.name, from: entry.from, seenAt: entry.seenAt, earlier };
}

/** The usable entries, by topic id. */
function cleanNames(names) {
  const entries = Object.entries(isObject(names) ? names : {});
  return new Map(entries.map(([id, entry]) => [id, cleanEntry(entry)]).filter(([, e]) => e));
}

/**
 * Take in the names of the topics on the list. A name that is only worded otherwise goes on with the
 * subject before, which keeps its first wording: many small changes can add up to another subject.
 * @param {*} names as stored before, or anything
 * @param {{topicId: string, name: string}[]} trends
 * @param {number} nowMs
 * @returns {Object<string, object>} what to store
 */
export function noteNames(names, trends, nowMs) {
  const now = new Date(nowMs).toISOString();
  const entries = cleanNames(names);
  for (const { topicId, name: given } of trends) {
    const name = String(given).slice(0, MAX_LENGTH);
    const entry = entries.get(topicId);
    // To the end, as the one seen last
    entries.delete(topicId);
    if (!entry) entries.set(topicId, { name, from: now, seenAt: now, earlier: [] });
    else if (!isOtherSubject(entry.name, name)) entries.set(topicId, { ...entry, seenAt: now });
    else {
      // Until it was last seen: no tab may have been open since
      const left = { name: entry.name, from: entry.from, until: entry.seenAt };
      const earlier = [...entry.earlier, left].filter((e) => isFresh(e, nowMs));
      entries.set(topicId, { name, from: now, seenAt: now, earlier: earlier.slice(-MAX_EARLIER) });
    }
  }
  const kept = [...entries].filter(([, { seenAt }]) => Math.abs(nowMs - timeOf(seenAt)) <= KEEP_MS);
  return Object.fromEntries(kept.slice(-MAX_TOPICS));
}

const isFresh = ({ until }, nowMs) => Math.abs(nowMs - timeOf(until)) <= EARLIER_MS;

/**
 * What a topic was called before, if it was about something else in the last hours. Of several
 * names it is the one it had longest: most of its posts come from then.
 * @param {*} names as stored
 * @param {{topicId: string, name: string}} trend
 * @param {number} nowMs
 * @returns {string} '' if there is none
 */
export function earlierNameOf(names, { topicId, name }, nowMs) {
  const entry =
    isObject(names) && Object.hasOwn(names, topicId) ? cleanEntry(names[topicId]) : null;
  const lengthOf = ({ from, until }) => timeOf(until) - timeOf(from);
  const earlier = (entry?.earlier ?? [])
    .filter((e) => isFresh(e, nowMs) && isOtherSubject(e.name, name))
    .reverse()
    .sort((a, b) => lengthOf(b) - lengthOf(a));
  return earlier[0]?.name ?? '';
}
