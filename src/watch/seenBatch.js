// "Just seen" batches: the replies a watch had unseen at the moment they were marked seen.
// Opening a watched thread marks its replies seen right away (the Watched tab's links, a
// watch toast, or just visiting the post's page), so the thread page can no longer tell
// which replies were new from the watch record. Each markSeen keeps a short-lived copy of
// those replies here instead, which PostItemHandler reads to mark them on the page.
//
// Local only (bsky.app's localStorage, shared by this browser's tabs and kept across the full
// page loads the Watched tab's links and the toasts make), never synced: having seen replies
// on one device says nothing about which were new on another. A batch expires after
// SEEN_BATCH_TTL_MS, so reopening a thread soon after still shows them, but not for long.

/** localStorage key for the batches. */
export const SEEN_BATCHES_KEY = 'bluesky_navigator_watch_seen_batches';
/** How long a batch keeps its replies marked as new. */
export const SEEN_BATCH_TTL_MS = 30 * 60 * 1000;
/** Most batches kept (the newest win). */
export const MAX_SEEN_BATCHES = 50;
/** Most replies kept in one batch (a watch keeps at most 200 unseen). */
export const MAX_BATCH_REPLIES = 200;

const STORAGE_VERSION = 1;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** The record key (rkey) at the end of an at:// URI, or null. */
export function rkeyOfUri(uri) {
  if (typeof uri !== 'string') return null;
  const match = /^at:\/\/[^/]+\/app\.bsky\.feed\.post\/([^/?#]+)$/.exec(uri);
  return match ? match[1] : null;
}

/**
 * A batch from a watch's unseen replies, oldest first.
 * @param {object[]} replies ReplyInfo[] (`record.unseen`)
 * @param {number} nowMs
 * @returns {{at: number, replies: {rkey: string, uri: string, indexedAt: string}[]} | null}
 *   null when there are no usable replies
 */
export function batchFromReplies(replies, nowMs) {
  const seen = new Set();
  const kept = [];
  for (const reply of Array.isArray(replies) ? replies : []) {
    const rkey = reply?.rkey || rkeyOfUri(reply?.uri);
    if (!rkey || seen.has(rkey)) continue;
    seen.add(rkey);
    kept.push({ rkey, uri: reply.uri || '', indexedAt: reply.indexedAt || '' });
  }
  if (kept.length === 0) return null;
  kept.sort((a, b) => (a.indexedAt < b.indexedAt ? -1 : a.indexedAt > b.indexedAt ? 1 : 0));
  return { at: nowMs, replies: kept.slice(-MAX_BATCH_REPLIES) };
}

/**
 * Whether a batch is well formed and not expired. A batch dated ahead of now (the clock went
 * back) counts while it is within the TTL either way, so a wrong clock can't keep it forever.
 */
export function isActiveBatch(batch, nowMs, ttlMs = SEEN_BATCH_TTL_MS) {
  return (
    isPlainObject(batch) &&
    Number.isFinite(batch.at) &&
    Math.abs(nowMs - batch.at) < ttlMs &&
    Array.isArray(batch.replies) &&
    batch.replies.length > 0
  );
}

/**
 * The batches still active, the newest MAX_SEEN_BATCHES of them.
 * @param {object} batches postId -> batch
 * @param {number} nowMs
 * @param {number} [ttlMs]
 * @returns {object} postId -> batch
 */
export function pruneBatches(batches, nowMs, ttlMs = SEEN_BATCH_TTL_MS) {
  if (!isPlainObject(batches)) return {};
  const active = Object.entries(batches)
    .filter(([, batch]) => isActiveBatch(batch, nowMs, ttlMs))
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, MAX_SEEN_BATCHES);
  return Object.fromEntries(active);
}

/**
 * Add (or replace) a post's batch, dropping expired ones.
 * @param {object} batches postId -> batch
 * @param {string} postId the watched post
 * @param {object|null} batch from batchFromReplies; null leaves the map as it is (pruned)
 * @param {number} nowMs
 * @returns {object} postId -> batch
 */
export function putBatch(batches, postId, batch, nowMs) {
  const next = { ...pruneBatches(batches, nowMs) };
  if (postId && batch) next[postId] = batch;
  return pruneBatches(next, nowMs);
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
  replies.sort((a, b) => (a.indexedAt < b.indexedAt ? -1 : a.indexedAt > b.indexedAt ? 1 : 0));
  return [...new Set(replies.map((reply) => reply.rkey))];
}

/** Batches kept in memory only (tests, or no GM storage). */
export class MemorySeenBatchStore {
  constructor() {
    this.batches = {};
  }

  load() {
    return this.batches;
  }

  save(batches) {
    this.batches = batches;
  }
}

/** Batches kept in a Storage (localStorage), shared by this browser's tabs. */
export class StorageSeenBatchStore {
  /**
   * @param {{getItem: (key: string) => string|null, setItem: (key: string, value: string) => void}}
   *   storage
   */
  constructor(storage) {
    this.storage = storage;
  }

  load() {
    try {
      const parsed = JSON.parse(this.storage.getItem(SEEN_BATCHES_KEY) ?? '{}');
      if (!isPlainObject(parsed) || parsed.version !== STORAGE_VERSION) return {};
      return isPlainObject(parsed.batches) ? parsed.batches : {};
    } catch {
      return {};
    }
  }

  save(batches) {
    this.storage.setItem(SEEN_BATCHES_KEY, JSON.stringify({ version: STORAGE_VERSION, batches }));
  }
}
