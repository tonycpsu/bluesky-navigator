// Pure count of the posts muted by each topic since the page loaded, for the Watched tab.

/** The ids of the posts noted for each topic. */
const postIds = new Map();

/**
 * Note that a topic's mute hides or collapses a post. The same post counts once.
 * @param {string} topicId
 * @param {string} postId anything that always names the same post
 */
export function noteMuted(topicId, postId) {
  if (!postIds.has(topicId)) postIds.set(topicId, new Set());
  postIds.get(topicId).add(postId);
}

/**
 * How many posts a topic's mute has hidden or collapsed since the page loaded.
 * @param {string} topicId
 * @returns {number}
 */
export function mutedCount(topicId) {
  return postIds.get(topicId)?.size ?? 0;
}

/** Forget all counts, for tests. */
export function resetMuteCounts() {
  postIds.clear();
}
