// "Just seen" batches: the replies a watch had unseen at the moment they were marked seen, as
// kept in the watch record (`seenBatch: {at, replies: [{rkey, uri, indexedAt}]}`) by versions
// that cleared a whole thread when it was opened. They are no longer written (replies now have
// read marks, readMarks.js), but PostItemHandler still marks the live ones on the page.
//
// The batch is part of the watch record, so it is stored and synced with it. Together with the
// replies in the record's `unseen` it makes up what a thread page can show as new
// (newReplyBatches): those of them not read yet. A stored batch lasts SEEN_BATCH_TTL_MS;
// stopping the watch drops it with the record.

import { isReadHidden } from './readMarks.js';

/** How long a batch keeps its unread replies marked as new. */
export const SEEN_BATCH_TTL_MS = 24 * 60 * 60 * 1000;
/** Most replies kept in one batch (a watch keeps at most 200 unseen). */
export const MAX_BATCH_REPLIES = 200;
/**
 * localStorage key where versions before the batch moved into the watch record kept the
 * batches. Only removed now (see removeLegacySeenBatches).
 */
export const LEGACY_SEEN_BATCHES_KEY = 'bluesky_navigator_watch_seen_batches';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function timeOf(timestamp) {
  const t = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
  return isNaN(t) ? null : t;
}

function byIndexedAt(a, b) {
  return a.indexedAt < b.indexedAt ? -1 : a.indexedAt > b.indexedAt ? 1 : 0;
}

/** The record key (rkey) at the end of an at:// URI, or null. */
export function rkeyOfUri(uri) {
  if (typeof uri !== 'string') return null;
  const match = /^at:\/\/[^/]+\/app\.bsky\.feed\.post\/([^/?#]+)$/.exec(uri);
  return match ? match[1] : null;
}

/** The app path of the post at an at:// URI (`/profile/<did>/post/<rkey>`), or null. */
export function postPathOfUri(uri) {
  const rkey = rkeyOfUri(uri);
  return rkey ? `/profile/${uri.split('/')[2]}/post/${rkey}` : null;
}

/** Usable batch replies from a list: each rkey once, oldest first, at most `max` of them. */
function cleanReplies(replies, max = MAX_BATCH_REPLIES) {
  const seen = new Set();
  const kept = [];
  for (const reply of Array.isArray(replies) ? replies : []) {
    if (!isPlainObject(reply)) continue;
    const uri = typeof reply.uri === 'string' ? reply.uri : '';
    const rkey = typeof reply.rkey === 'string' && reply.rkey ? reply.rkey : rkeyOfUri(uri);
    if (!rkey || seen.has(rkey)) continue;
    seen.add(rkey);
    const indexedAt = typeof reply.indexedAt === 'string' ? reply.indexedAt : '';
    kept.push({ rkey, uri, indexedAt });
  }
  kept.sort(byIndexedAt);
  return kept.slice(-max);
}

/**
 * A stored batch cleaned up (it can arrive through remote sync, from another version), or
 * null when it has no valid `at` or no usable replies.
 * @param {any} value
 * @returns {{at: string, replies: object[]} | null}
 */
export function normalizeSeenBatch(value) {
  if (!isPlainObject(value)) return null;
  const at = timeOf(value.at);
  if (at == null) return null;
  const replies = cleanReplies(value.replies);
  return replies.length > 0 ? { at: new Date(at).toISOString(), replies } : null;
}

/**
 * Whether a batch is well formed and not expired. A batch dated ahead of now (the clock went
 * back, or another device's clock is ahead) counts while it is within the TTL either way, so
 * a wrong clock can't keep it forever.
 */
export function isActiveBatch(batch, nowMs, ttlMs = SEEN_BATCH_TTL_MS) {
  if (!isPlainObject(batch)) return false;
  const at = timeOf(batch.at);
  return (
    at != null &&
    Math.abs(nowMs - at) < ttlMs &&
    Array.isArray(batch.replies) &&
    batch.replies.length > 0
  );
}

/**
 * Pick the batch of a merge: the one marked seen last (later `at`) wins; on a tie, the one
 * from `newer` (the copy updated last). A copy without a batch never wins over one with it.
 * @param {object[]} copies the WatchRecords being merged (live copies of one watch)
 * @param {object} newer the most recently updated of them
 * @returns {object|null} the batch, or null when no copy has a usable one
 */
export function mergeSeenBatch(copies, newer) {
  let best = null;
  for (const copy of copies) {
    const batch = normalizeSeenBatch(copy?.seenBatch);
    if (!batch) continue;
    if (!best) {
      best = { copy, batch };
      continue;
    }
    const diff = timeOf(batch.at) - timeOf(best.batch.at);
    if (diff > 0 || (diff === 0 && copy === newer)) best = { copy, batch };
  }
  return best ? best.batch : null;
}

/**
 * The active batches of a watch map's live watches, by watched post.
 * @param {object} map WatchMap
 * @param {number} nowMs
 * @param {number} [ttlMs]
 * @returns {object} postId -> batch
 */
export function activeBatches(map, nowMs, ttlMs = SEEN_BATCH_TTL_MS) {
  const result = {};
  for (const [postId, record] of Object.entries(isPlainObject(map) ? map : {})) {
    if (!isPlainObject(record) || record.removedAt) continue;
    const batch = normalizeSeenBatch(record.seenBatch);
    if (batch && isActiveBatch(batch, nowMs, ttlMs)) result[postId] = batch;
  }
  return result;
}

/**
 * The replies a thread page can show as new, by watched post: those a live watch lists in
 * `unseen`, but for ones read long enough ago to be hidden, and those of its active batch, each
 * once. Shaped like a batch, with `at` the newest reply's `indexedAt`. A watch with none is left
 * out.
 * @param {object} map WatchMap
 * @param {number} nowMs
 * @returns {object} postId -> {at, replies: {rkey, uri, indexedAt}[]}
 */
export function newReplyBatches(map, nowMs) {
  const batches = activeBatches(map, nowMs);
  const result = {};
  for (const [postId, record] of Object.entries(isPlainObject(map) ? map : {})) {
    if (!isPlainObject(record) || record.removedAt) continue;
    const current = (record.unseen || []).filter((reply) => !isReadHidden(reply, nowMs));
    const listed = [...(batches[postId]?.replies || []), ...current];
    const replies = cleanReplies(listed, Infinity);
    if (replies.length > 0) result[postId] = { at: replies.at(-1).indexedAt, replies };
  }
  return result;
}

/**
 * The batches that belong to a thread page: the one for the page's post (the watched post),
 * and any whose replies include the page's post (a watch toast or the Watched tab can open a
 * new reply's own page).
 * @param {object} batches postId -> active batch
 * @param {string|null} pagePostId the post id in the page's URL
 * @returns {object[]} batches
 */
export function batchesForPage(batches, pagePostId) {
  if (!pagePostId || !isPlainObject(batches)) return [];
  return Object.entries(batches)
    .filter(
      ([postId, batch]) =>
        postId === pagePostId || batch.replies.some((reply) => reply.rkey === pagePostId)
    )
    .map(([, batch]) => batch);
}

/**
 * The rkeys of the new replies in some batches, oldest first, without duplicates.
 * @param {object[]} batches
 * @returns {string[]}
 */
export function newReplyKeys(batches) {
  const replies = batches.flatMap((batch) => batch.replies);
  replies.sort(byIndexedAt);
  return [...new Set(replies.map((reply) => reply.rkey))];
}

/**
 * Remove the localStorage batches older versions kept (cleanup on startup; never read).
 * @param {() => {removeItem: (key: string) => void}|undefined} getStorage returns the storage
 *   (a getter, since reading `window.localStorage` itself can throw)
 */
export function removeLegacySeenBatches(getStorage) {
  try {
    getStorage()?.removeItem(LEGACY_SEEN_BATCHES_KEY);
  } catch {
    // Storage blocked: nothing to clean up
  }
}
