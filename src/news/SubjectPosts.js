// The posts that were liked or reposted: looked up only once somebody needs them, together, and
// remembered while the page is open.

import { withTimeout } from '../watch/pollerTools.js';

/** Most posts in one request. */
const MAX_LOOKUP = 25;
/** How long after a failed request its posts aren't asked for again. */
const RETRY_MS = 60 * 1000;

export class SubjectPosts {
  /**
   * @param {object} options
   * @param {(uris: string[]) => Promise<object[]>} options.getPosts post views, without those of
   *   posts that are gone
   * @param {object} options.timers
   * @param {() => void} options.onLoaded called once posts asked for with `get` are there
   * @param {(uri: string) => boolean} options.isNeeded whether to try again, when asking for a post
   *   that `get` wanted has failed
   * @param {() => boolean} options.canAsk false while the page is hidden
   */
  constructor({ getPosts, timers, onLoaded, isNeeded, canAsk }) {
    this.getPosts = getPosts;
    this.timers = timers;
    this.onLoaded = onLoaded;
    this.isNeeded = isNeeded;
    this.canAsk = canAsk;
    /** By URI: the view, or null for a post that is gone. */
    this.posts = new Map();
    /** By URI: until when not to ask again. */
    this.failed = new Map();
    /** By URI: the request it is in, or will be. */
    this.pending = new Map();
    /** The next request, `{uris, done}`, while more can join it, or null. */
    this.batch = null;
    /** The posts `get` has been asked for that aren't there yet. */
    this.awaited = new Set();
    this.retryTimer = null;
    /** Whether the last request failed. */
    this.isFailing = false;
  }

  /**
   * @param {string} uri
   * @returns {object|null|undefined} the post view; null if the post is gone; undefined if it isn't
   *   known yet: it is asked for then, and again while it is needed if that fails
   */
  get(uri) {
    if (!this.posts.has(uri)) {
      this.awaited.add(uri);
      this.load([uri]).then(() => this._retryLater());
    }
    return this.posts.get(uri);
  }

  /**
   * Look up those of some posts that aren't known. All asked for at the same moment go together.
   * @param {string[]} uris
   * @returns {Promise<void>} once that is done or has failed
   */
  async load(uris) {
    const nowMs = this.timers.now();
    for (const uri of uris) {
      if (this.posts.has(uri) || this.pending.has(uri) || this.failed.get(uri) > nowMs) continue;
      this.pending.set(uri, this._join(uri));
    }
    await Promise.all(uris.map((uri) => this.pending.get(uri)));
  }

  /** Add a post to the next request, which goes out once the code that asks is through. */
  _join(uri) {
    if (!this.batch) {
      const uris = [];
      const done = Promise.resolve().then(() => {
        this.batch = null;
        return this._request(uris);
      });
      this.batch = { uris, done };
    }
    this.batch.uris.push(uri);
    return this.batch.done;
  }

  async _request(uris) {
    for (let i = 0; i < uris.length; i += MAX_LOOKUP) {
      const asked = uris.slice(i, i + MAX_LOOKUP);
      try {
        const posts = await withTimeout(this.timers, this.getPosts(asked));
        const byUri = new Map(posts.map((post) => [post.uri, post]));
        for (const uri of asked) this.posts.set(uri, byUri.get(uri) ?? null);
        this.isFailing = false;
      } catch (error) {
        if (!this.isFailing) console.warn('Looking up liked posts failed, will retry:', error);
        this.isFailing = true;
        const untilMs = this.timers.now() + RETRY_MS;
        for (const uri of asked) this.failed.set(uri, untilMs);
      }
      for (const uri of asked) this.pending.delete(uri);
    }
    const loaded = [...this.awaited].filter((uri) => this.posts.has(uri));
    for (const uri of loaded) this.awaited.delete(uri);
    if (loaded.length > 0) this.onLoaded();
  }

  /** Ask again in a minute for what is awaited and still needed then. */
  _retryLater() {
    if (this.awaited.size === 0 || this.retryTimer !== null) return;
    this.retryTimer = this.timers.setTimeout(async () => {
      this.retryTimer = null;
      for (const uri of this.awaited) if (!this.isNeeded(uri)) this.awaited.delete(uri);
      if (this.canAsk()) await this.load([...this.awaited]);
      this._retryLater();
    }, RETRY_MS);
  }
}
