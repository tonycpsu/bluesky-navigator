// Pure helpers for what a watch reports: new replies, reposts and quotes ("kinds").
//
// A watch record may hold `kinds: {replies, reposts, quotes}` (booleans) and `kindsUpdatedAt`
// (ISO timestamp of the last change). A new watch stores the defaults it started with; the
// per-post watch menu and the Watched tab change them. Records without `kinds` (written before
// per-watch kinds, or by an older version on another device) follow the global settings:
// replies always, reposts / quotes when "Watch reposts by default" / "Watch quotes by default"
// is on.

/** Every kind a watch can report, in menu order. */
export const WATCH_KINDS = ['replies', 'reposts', 'quotes'];

/** Menu and Watched tab labels for each kind. */
export const KIND_LABELS = { replies: 'Replies', reposts: 'Reposts', quotes: 'Quotes' };

function timeOf(timestamp) {
  const t = timestamp ? Date.parse(timestamp) : NaN;
  return isNaN(t) ? 0 : t;
}

/**
 * The kinds a new watch starts with: replies always, reposts and quotes from the settings.
 * @param {{reposts?: boolean, quotes?: boolean}} [follow] the global settings
 * @returns {{replies: boolean, reposts: boolean, quotes: boolean}}
 */
export function defaultKinds(follow) {
  return { replies: true, reposts: Boolean(follow?.reposts), quotes: Boolean(follow?.quotes) };
}

/**
 * A record's stored kinds, cleaned up (they can arrive through remote sync), or null when
 * the record has none (or nothing usable).
 * @param {object|undefined} record WatchRecord
 * @returns {{replies: boolean, reposts: boolean, quotes: boolean}|null}
 */
export function storedKinds(record) {
  const kinds = record?.kinds;
  if (!kinds || typeof kinds !== 'object' || Array.isArray(kinds)) return null;
  if (!WATCH_KINDS.some((kind) => typeof kinds[kind] === 'boolean')) return null;
  return {
    replies: kinds.replies !== false,
    reposts: kinds.reposts === true,
    quotes: kinds.quotes === true,
  };
}

/**
 * What a watch reports: its own kinds, else the defaults from the global settings.
 * @param {object|undefined} record WatchRecord
 * @param {{reposts?: boolean, quotes?: boolean}} [follow] the global settings
 * @returns {{replies: boolean, reposts: boolean, quotes: boolean}}
 */
export function resolveKinds(record, follow) {
  return storedKinds(record) ?? defaultKinds(follow);
}

/**
 * Whether any kind is on.
 * @param {{replies?: boolean, reposts?: boolean, quotes?: boolean}} kinds
 * @returns {boolean}
 */
export function hasAnyKind(kinds) {
  return WATCH_KINDS.some((kind) => Boolean(kinds?.[kind]));
}

/**
 * Normalize a kinds object to three booleans (missing means off).
 * @param {object} kinds
 * @returns {{replies: boolean, reposts: boolean, quotes: boolean}}
 */
export function normalizeKinds(kinds) {
  return {
    replies: Boolean(kinds?.replies),
    reposts: Boolean(kinds?.reposts),
    quotes: Boolean(kinds?.quotes),
  };
}

/**
 * Pick the kinds of a merge: the copy whose kinds changed last wins (`kindsUpdatedAt`; on a
 * tie, the copy updated last). A copy without kinds never wins over one with them.
 * @param {object[]} copies the WatchRecords being merged (live copies of one watch)
 * @param {object} newer the most recently updated of them
 * @returns {{kinds: object, kindsUpdatedAt: string|null}|null} null when no copy has kinds
 */
export function mergeKinds(copies, newer) {
  let best = null;
  for (const copy of copies) {
    const kinds = storedKinds(copy);
    if (!kinds) continue;
    if (!best) {
      best = { copy, kinds };
      continue;
    }
    const diff = timeOf(copy.kindsUpdatedAt) - timeOf(best.copy.kindsUpdatedAt);
    if (diff > 0 || (diff === 0 && copy === newer)) best = { copy, kinds };
  }
  return best ? { kinds: best.kinds, kindsUpdatedAt: best.copy.kindsUpdatedAt ?? null } : null;
}
