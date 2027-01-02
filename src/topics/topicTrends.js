// Pure helpers for the trending list: reading it, matching the user's filters, remembering
// which topics have been seen and collecting new ones into an hourly digest.

import { noteNames } from './topicNames.js';

/** The account whose feeds the trending topics are. */
export const TRENDING_DID = 'did:plc:qrz3lhbyuxbeilrc6nekdqme';

const HOUR_MS = 60 * 60 * 1000;
const ID_TTL_MS = 30 * 24 * HOUR_MS;
/** How long a match waits to be shown on its own. */
const HELD_TTL_MS = 24 * HOUR_MS;
/** How long a new topic waits for the hourly digest after it was last on the list. */
const PENDING_TTL_MS = 24 * HOUR_MS;
const MEMORY_VERSION = 1;

/** Scripts that write words or particles together, where word edges can't be required. */
const SPACELESS = ['Han', 'Hiragana', 'Katakana', 'Thai', 'Lao', 'Khmer', 'Myanmar', 'Hangul']
  .map((script) => `\\p{Script_Extensions=${script}}`)
  .join('');
const WORD_CHAR = '[\\p{L}\\p{M}\\p{N}]';
/** A character that would make a keyword next to it only part of a word. */
const NEIGHBOR = `(?![${SPACELESS}])${WORD_CHAR}`;
const NEEDS_EDGE = new RegExp(`^${NEIGHBOR}`, 'u');

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Whether stored memory has the shape this version writes. */
function isMemory(memory) {
  return (
    memory?.version === MEMORY_VERSION && isObject(memory.ids) && Array.isArray(memory.pending)
  );
}

function isWholeTrend(t) {
  return typeof t?.topicId === 'string' && typeof t.name === 'string' && Number.isFinite(t.rank);
}

/** The trend as an entry of `pending`: `at` is when it was last on the list, or joined. */
function pendingEntry(trend, nowMs) {
  return { ...trend, at: new Date(nowMs).toISOString() };
}

/** The pending entries that are whole trends and not too old. */
function pendingTrends(memory, nowMs) {
  return memory.pending.filter(
    (t) => isWholeTrend(t) && nowMs - Date.parse(t.at) <= PENDING_TTL_MS
  );
}

/** The matches waiting to be shown, `{ trend, at }`. Memory from older versions has none. */
function heldMatches(memory) {
  if (!Array.isArray(memory.held)) return [];
  return memory.held.filter((h) => isWholeTrend(h?.trend) && Number.isFinite(Date.parse(h.at)));
}

/** Text normalized for matching, with curly apostrophes made straight. */
const fold = (text) => text.normalize().replace(/[‘’]/g, "'");

/**
 * Read a `getTrends` response. Trends without an id are dropped.
 * @param {object|undefined} data
 * @returns {object[]} Trend[], ranked from 1 in list order
 */
export function parseTrends(data) {
  return (data?.trends ?? [])
    .filter((t) => t?.topic)
    .map((t, i) => ({
      topicId: t.topic,
      name: t.displayName || t.topic,
      description: t.description ?? '',
      category: t.category ?? '',
      status: t.status ?? '',
      link: t.link ?? '',
      startedAt: t.startedAt ?? '',
      postCount: t.postCount ?? 0,
      rank: i + 1,
    }));
}

/**
 * Read a comma-separated filter setting.
 * @param {string|undefined} text
 * @returns {string[]}
 */
export function parseFilterList(text) {
  return String(text ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

/** A whole-word, case-insensitive pattern for a non-empty keyword or phrase. */
function keywordPattern(keyword) {
  const chars = [...keyword];
  const source = keyword
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .split(/\s+/)
    .join('\\s+');
  const before = NEEDS_EDGE.test(chars[0]) ? `(?<!${NEIGHBOR})` : '';
  const after = NEEDS_EDGE.test(chars[chars.length - 1]) ? `(?!${NEIGHBOR})` : '';
  return new RegExp(before + source + after, 'iu');
}

/**
 * Whether a trend's name or description has a keyword, or its category is listed.
 * @param {object} trend Trend
 * @param {{keywords: string[], categories: string[]}} filters
 * @returns {boolean}
 */
export function matchesFilters(trend, { keywords = [], categories = [] } = {}) {
  const category = (trend.category ?? '').toLowerCase();
  if (category && categories.some((c) => c.toLowerCase() === category)) return true;
  const texts = [trend.name, trend.description].map((t) => fold(t ?? ''));
  return keywords.some((keyword) => {
    const wanted = fold(keyword).trim();
    if (!wanted) return false;
    const pattern = keywordPattern(wanted);
    return texts.some((text) => pattern.test(text));
  });
}

/**
 * Remember the topics on the trending list and sort out the new ones. A topic is new if it
 * has not been on the list in the last 30 days. Pending ones that left the list over 24 hours ago
 * are dropped, so they can't pile up while none can be announced. The first list read is only
 * recorded, as is the first one after memory that can't be used.
 * @param {object|null|undefined} memory `{ version, ids, pending, held, lastDigestAt,
 *   names }`, or nothing before the first list. `names` are those of `noteNames`
 * @param {object[]} trends Trend[]
 * @param {{nowMs: number, filters: {keywords: string[], categories: string[]},
 *   excludedIds: Set<string>, alertsOn: boolean}} options `excludedIds` are topics never to alert
 *   about: the watched, muted and dismissed ones
 * @returns {{memory: object|null|undefined, matches: object[]}} `matches` are the new topics
 *   to alert about now; other new ones wait in `memory.pending`, with `isMatch` once they match
 */
export function noteTrends(memory, trends, { nowMs, filters, excludedIds, alertsOn }) {
  const known = isMemory(memory)
    ? Object.entries(memory.ids).filter(([, seen]) => Number.isFinite(Date.parse(seen?.lastSeenAt)))
    : [];
  // With no id to compare against, every topic would look new
  const first = known.length === 0;
  if (first && trends.length === 0) return { memory, matches: [] };
  const nowIso = new Date(nowMs).toISOString();
  const ids = Object.fromEntries(
    known.filter(([, seen]) => nowMs - Date.parse(seen.lastSeenAt) <= ID_TTL_MS)
  );
  const pending = new Map((first ? [] : pendingTrends(memory, nowMs)).map((t) => [t.topicId, t]));
  const matches = [];

  for (const trend of trends) {
    const { topicId } = trend;
    const isNew = !Object.hasOwn(ids, topicId);
    ids[topicId] = { firstSeenAt: ids[topicId]?.firstSeenAt ?? nowIso, lastSeenAt: nowIso };
    if (pending.has(topicId)) {
      const isMatch = pending.get(topicId).isMatch || matchesFilters(trend, filters);
      pending.set(topicId, pendingEntry(isMatch ? { ...trend, isMatch } : trend, nowMs));
    }
    if (first || !isNew || !alertsOn || excludedIds.has(topicId)) continue;
    if (matchesFilters(trend, filters)) {
      matches.push(trend);
      pending.delete(topicId);
    } else {
      pending.set(topicId, pendingEntry(trend, nowMs));
    }
  }

  return {
    memory: {
      version: MEMORY_VERSION,
      ids,
      pending: alertsOn ? [...pending.values()].filter((t) => !excludedIds.has(t.topicId)) : [],
      held: first || !alertsOn ? [] : heldMatches(memory),
      lastDigestAt: first ? nowIso : memory.lastDigestAt,
      names: noteNames(memory?.names, trends, nowMs),
    },
    matches,
  };
}

/**
 * Keep matches until they can be shown.
 * @param {object} memory as from `noteTrends`
 * @param {object[]} matches Trend[]
 * @param {number} nowMs
 * @returns {object} memory
 */
export function holdMatches(memory, matches, nowMs) {
  const at = new Date(nowMs).toISOString();
  return { ...memory, held: [...heldMatches(memory), ...matches.map((trend) => ({ trend, at }))] };
}

/**
 * Take the matches being held. Those held for over 24 hours join the pending topics instead, and
 * stay marked as matches there.
 * @param {object|null|undefined} memory as from `noteTrends`
 * @param {{nowMs: number, excludedIds: Set<string>}} options `excludedIds` are topics to leave out
 * @returns {{memory: object|null|undefined, matches: object[]}} the same memory if none are held
 */
export function takeHeldMatches(memory, { nowMs, excludedIds }) {
  const held = isMemory(memory) ? heldMatches(memory) : [];
  if (held.length === 0) return { memory, matches: [] };
  const wanted = held.filter(({ trend }) => !excludedIds.has(trend.topicId));
  const isFresh = ({ at }) => nowMs - Date.parse(at) <= HELD_TTL_MS;
  const expired = wanted
    .filter((h) => !isFresh(h))
    .map(({ trend }) => pendingEntry({ ...trend, isMatch: true }, nowMs));
  return {
    memory: { ...memory, pending: [...memory.pending, ...expired], held: [] },
    matches: wanted.filter(isFresh).map(({ trend }) => trend),
  };
}

/**
 * Take the collected new topics once an hour has passed since the last digest.
 * @param {object|null|undefined} memory as from `noteTrends`
 * @param {number} nowMs
 * @param {Set<string>} [excludedIds] topics to leave out
 * @returns {{memory: object, topics: object[]}} `topics` by rank; memory that can't be used
 *   is replaced by an empty one
 */
export function takeHourlyDigest(memory, nowMs, excludedIds = new Set()) {
  const nowIso = new Date(nowMs).toISOString();
  if (!isMemory(memory)) {
    return {
      memory: { version: MEMORY_VERSION, ids: {}, pending: [], lastDigestAt: nowIso },
      topics: [],
    };
  }
  if (nowMs - Date.parse(memory.lastDigestAt) < HOUR_MS) return { memory, topics: [] };
  return {
    memory: { ...memory, pending: [], lastDigestAt: nowIso },
    topics: pendingTrends(memory, nowMs)
      .filter((t) => !excludedIds.has(t.topicId))
      .sort((a, b) => a.rank - b.rank),
  };
}
