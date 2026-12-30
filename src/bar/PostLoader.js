// The posts read in the notification bar, loaded a few ahead of the reader and remembered.

/** How many posts after the one asked for come with it. */
const AHEAD = 3;
/** How many posts are remembered. */
const LIMIT = 100;

export class PostLoader {
  /**
   * @param {object} options
   * @param {(uris: string[]) => Promise<object[]>} options.getPosts post views, without those of
   *   posts that are gone
   * @param {number} [options.limit]
   */
  constructor({ getPosts, limit = LIMIT }) {
    this.getPosts = getPosts;
    this.limit = limit;
    /** By URI, visited longest ago first: `promise` of the view, and `post` once it is there. */
    this.entries = new Map();
  }

  /**
   * A post, from memory if it is there. The next ones come along with it, and are asked for on
   * their own once the very next one is missing, so not with every step.
   * @param {string} uri
   * @param {string[]} [nextUris] the posts after it, nearest first
   * @returns {Promise<object|null>} the post view, or null when the post is gone. Rejects when the
   *   request fails; the next call asks again
   */
  load(uri, nextUris = []) {
    const ahead = nextUris.slice(0, AHEAD);
    const isMissing = (u) => !this.entries.has(u);
    if (isMissing(uri) || ahead.slice(0, 1).some(isMissing)) {
      this._request([...new Set([uri, ...ahead])].filter(isMissing));
    }
    const entry = this.entries.get(uri);
    this.entries.delete(uri);
    this.entries.set(uri, entry);
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.limit) break;
      this.entries.delete(oldest);
    }
    return entry.promise;
  }

  /**
   * Bring the remembered copy of a post up to date with a like or repost made on the page.
   * @param {object} change as `onPostAction` in sidecarActions.js gives it
   * @param {'like'|'repost'} change.action
   * @param {string} change.postId
   * @param {boolean} change.on
   * @param {string} change.recordUri the like's or repost's own address, '' if unknown
   */
  noteAction({ action, postId, on, recordUri }) {
    for (const [uri, entry] of this.entries) {
      if (!entry.post || uri.split('/').pop() !== postId) continue;
      const { post } = entry;
      const count = `${action}Count`;
      const wasOn = Boolean(post.viewer?.[action]);
      if (wasOn !== on) post[count] = Math.max(0, (post[count] || 0) + (on ? 1 : -1));
      // `true`: made, by a record that isn't known (see formatPost)
      post.viewer = { ...post.viewer, [action]: on && (recordUri || true) };
    }
  }

  /** Ask for posts in one request. */
  _request(uris) {
    const found = Promise.resolve(this.getPosts(uris)).then(
      (posts) => new Map(posts.map((post) => [post.uri, post]))
    );
    for (const uri of uris) {
      const entry = { promise: null, post: null };
      entry.promise = found.then(
        (byUri) => (entry.post = byUri.get(uri) ?? null),
        (error) => {
          if (this.entries.get(uri) === entry) this.entries.delete(uri);
          throw error;
        }
      );
      // Nobody waits for the ones ahead
      entry.promise.catch(() => {});
      this.entries.set(uri, entry);
    }
  }
}
