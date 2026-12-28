// Pure helpers for drilling into reply levels in the reply sidecar.
// No DOM, jQuery, or config access, so these run in Node.

/**
 * Return a sorted copy of posts for the given sidecar reply sort order.
 * @param {object[]} posts
 * @param {string} sortOrder
 * @returns {object[]}
 */
export function sortReplyPosts(posts, sortOrder) {
  return [...posts].sort((a, b) => {
    switch (sortOrder) {
      case 'Default':
        return 0;
      case 'Oldest First':
        return new Date(a.record.createdAt) - new Date(b.record.createdAt);
      case 'Newest First':
        return new Date(b.record.createdAt) - new Date(a.record.createdAt);
      case 'Most Liked First':
        return b.likeCount - a.likeCount;
      case 'Most Reposted First':
        return b.repostCount - a.repostCount;
      default:
        console.error(`unknown sort order: ${sortOrder}`);
    }
  });
}

/**
 * Direct replies of a thread node that have a post, minus excluded post ids
 * (rkeys), sorted by sortOrder.
 * @param {object} node
 * @param {{ sortOrder: string, excludePostIds?: Set<string> }} options
 * @returns {object[]}
 */
export function getLevelReplies(node, { sortOrder, excludePostIds }) {
  const visible = (node?.replies ?? [])
    .filter((reply) => reply.post)
    .filter((reply) => {
      const replyPostId = reply.post.uri?.split('/').slice(-1)[0];
      return !replyPostId || !excludePostIds?.has(replyPostId);
    });
  const sortedPosts = sortReplyPosts(
    visible.map((reply) => reply.post),
    sortOrder
  );
  // Map sorted posts back to their nodes
  const nodeByPost = new Map(visible.map((reply) => [reply.post, reply]));
  return sortedPosts.map((post) => nodeByPost.get(post));
}

/**
 * The posts of an author's thread from a node on: the node, then the same author's replies to
 * itself, depth first (the order and numbering of unrolled threads, api.js unrollThread).
 * @param {object} start
 * @returns {object[]} nodes
 */
export function authorThreadNodes(start) {
  const did = start?.post?.author?.did;
  const nodes = [];
  const walk = (node) => {
    nodes.push(node);
    for (const reply of node.replies ?? []) {
      if (did && reply.post?.author?.did === did) walk(reply);
    }
  };
  if (start?.post) walk(start);
  return nodes;
}

/** How many posts of the author's thread come before the node (its parents by the same author). */
function postsAbove(node) {
  let count = 0;
  const did = node.post.author?.did;
  for (let up = node.parent; did && up?.post?.author?.did === did; up = up.parent) count += 1;
  return count;
}

/** True when some post of the author's thread has replies the loaded thread was cut off before. */
export function isAuthorThreadCutOff(start) {
  return authorThreadNodes(start).some((node) => node.post.replyCount > 0 && !node.replies);
}

/**
 * What the sidecar's top level lists for a post: its direct replies, and the replies of other
 * accounts to the posts its author continued the thread with. When there are such posts, each
 * reply comes with the post it answers and that post's number in the thread. In thread order,
 * unless sortOrder says otherwise.
 * @param {object} thread the post's node
 * @param {object} options
 * @param {string} options.sortOrder
 * @param {Set<string>} [options.excludePostIds] rkeys not to list (shown in an unrolled thread)
 * @param {object} [options.top] the thread's first post, when the whole of it is shown from there
 * @returns {{node: object, target: {post: object, number: number}|null}[]}
 */
export function getThreadReplies(thread, { sortOrder, excludePostIds, top }) {
  const start = top ?? thread;
  const posts = authorThreadNodes(start);
  if (posts.length <= 1) {
    return getLevelReplies(start, { sortOrder, excludePostIds }).map((node) => ({
      node,
      target: null,
    }));
  }
  const first = postsAbove(start) + 1;
  const inThread = new Set(posts);
  const entryByPost = new Map();
  posts.forEach((parent, i) => {
    for (const node of getLevelReplies(parent, { sortOrder: 'Default', excludePostIds })) {
      const continues = inThread.has(node);
      // The next post of the thread is a reply to the selected one; later ones aren't
      if (continues && parent.post.uri !== thread.post.uri) continue;
      const target = continues ? null : { post: parent.post, number: first + i };
      entryByPost.set(node.post, { node, target });
    }
  });
  return sortReplyPosts([...entryByPost.keys()], sortOrder).map((post) => entryByPost.get(post));
}

// Marks a node whose replies came from its own fetch, so an empty result isn't refetched
const REPLIES_FETCHED = Symbol('repliesFetched');

/** Record that the node's replies were fetched (they may legitimately be empty). */
export function markRepliesFetched(node) {
  if (node) node[REPLIES_FETCHED] = true;
}

/** True when the node has replies on the server that are not loaded or fetched yet. */
export function needsFetch(node) {
  return node?.post?.replyCount > 0 && !node.replies?.length && !node[REPLIES_FETCHED];
}

/** True when the node's post has any replies. */
export function hasChildReplies(node) {
  return node?.post?.replyCount > 0;
}
