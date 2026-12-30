// Pure helpers for diffing a post's reply tree against what a watch already knows.

import { replyLevelOf } from './reach.js';
import { profileSegment } from './watchCopy.js';

/** How many levels of replies to request when fetching a thread. */
export const THREAD_DEPTH = 50;

const TEXT_LIMIT = 100;

/**
 * Classify a getPostThread `thread` node.
 * @param {object} thread
 * @returns {'ok' | 'notFound' | 'blocked'}
 */
export function classifyThread(thread) {
  if (!thread) return 'notFound';
  const type = typeof thread.$type === 'string' ? thread.$type : '';
  if (thread.notFound || type.endsWith('#notFoundPost')) return 'notFound';
  if (thread.blocked || type.endsWith('#blockedPost')) return 'blocked';
  return thread.post ? 'ok' : 'notFound';
}

/**
 * Whether an API error means the post does not exist.
 * @param {{error?: string, message?: string}} error
 * @returns {boolean}
 */
export function isNotFoundError(error) {
  if (!error) return false;
  return error.error === 'NotFound' || /not found/i.test(error.message || '');
}

/**
 * The summary a watch keeps of a post (a reply or a quote): ReplyInfo.
 * @param {object} post a PostView
 * @returns {object} ReplyInfo
 */
export function postInfo(post) {
  return {
    uri: post.uri,
    rkey: post.uri.split('/').pop(),
    authorDid: post.author?.did,
    authorHandle: post.author?.handle,
    authorName: post.author?.displayName,
    authorAvatar: post.author?.avatar,
    // Cut by code points so an emoji's surrogate pair is never split
    text: Array.from(post.record?.text || '')
      .slice(0, TEXT_LIMIT)
      .join(''),
    indexedAt: post.indexedAt,
  };
}

/**
 * Collect every reply below the root of a thread, at any depth.
 * @param {object} thread
 * @returns {object[]} ReplyInfo[], deduplicated by URI, oldest first, each with its `path`: the
 *   rkeys of the replies above it, from the top, without the root, and its `level` (see reach.js).
 *   One that answers another reply also has `to`: the handle of that one's author, or the DID without
 *   a handle
 */
export function collectReplies(thread) {
  const found = new Map();
  const authorDid = thread?.post?.author?.did;
  const stack = (thread?.replies || []).map((node) => ({ node, path: [], to: '', level: 1 }));
  while (stack.length > 0) {
    const { node, path, to, level } = stack.pop();
    const post = node?.post;
    if (!post) continue;
    if (!found.has(post.uri)) {
      found.set(post.uri, { ...postInfo(post), path, level, ...(to && { to }) });
    }
    const below = [...path, post.uri.split('/').pop()];
    const author = profileSegment(post.author?.handle, post.author?.did);
    const isByAuthor = Boolean(authorDid) && post.author?.did === authorDid;
    const replyLevel = replyLevelOf(level, isByAuthor);
    for (const reply of node.replies || []) {
      stack.push({ node: reply, path: below, to: author, level: replyLevel });
    }
  }
  return [...found.values()].sort((a, b) =>
    a.indexedAt < b.indexedAt ? -1 : a.indexedAt > b.indexedAt ? 1 : 0
  );
}

/**
 * Split replies into those a watch has not seen yet, the ones it skipped (see watchRecords.js)
 * included.
 * @param {object[]} replies ReplyInfo[]
 * @param {{known?: string[], knownBefore?: string|null, skipped?: {uri: string}[]}} record
 * @param {string} selfDid
 * @returns {{newReplies: object[], ownNew: object[]}}
 */
export function findNewReplies(replies, record, selfDid) {
  const known = new Set(record.known || []);
  const skipped = new Set((record.skipped || []).map((reply) => reply.uri));
  const newReplies = [];
  const ownNew = [];
  for (const reply of replies) {
    if (known.has(reply.uri)) continue;
    const isDated = record.knownBefore && reply.indexedAt <= record.knownBefore;
    if (isDated && !skipped.has(reply.uri)) continue;
    (reply.authorDid === selfDid ? ownNew : newReplies).push(reply);
  }
  return { newReplies, ownNew };
}

/**
 * The at:// URI for a watch record, if it can be determined.
 * @param {{uri?: string|null, authorDid?: string|null, postId?: string}} record
 * @returns {string | null}
 */
export function atUriForWatch(record) {
  if (record.uri) return record.uri;
  if (record.authorDid) return `at://${record.authorDid}/app.bsky.feed.post/${record.postId}`;
  return null;
}
