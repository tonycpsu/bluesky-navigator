import { AtpAgent } from '@atproto/api';
import { learnThread } from './watch/replyPaths.js';

/** Sends a request on to Bluesky's own appview, whatever the account's server would use. */
const BLUESKY_APPVIEW_HEADERS = { 'atproto-proxy': 'did:web:api.bsky.app#bsky_appview' };

export class BlueskyAPI {
  constructor(service = 'https://bsky.social', identifier, password) {
    this.service = service;
    this.identifier = identifier;
    this.password = password;
    this.agent = new AtpAgent({ service: this.service });

    // Rate limit tracking
    this.rateLimitedAt = null;
    this.rateLimitCooldownMs = 60 * 1000; // 1 minute cooldown after 429

    // Login deduplication
    this.pendingLogin = null;
    this.loginFailedAt = null;
    this.loginFailureCooldownMs = 60 * 1000; // 1 minute cooldown after login failure
  }

  /**
   * Check if we're currently rate limited
   * @returns {boolean} True if in rate limit cooldown period
   */
  isRateLimited() {
    if (!this.rateLimitedAt) return false;
    const elapsed = Date.now() - this.rateLimitedAt;
    if (elapsed >= this.rateLimitCooldownMs) {
      this.rateLimitedAt = null; // Cooldown expired
      return false;
    }
    return true;
  }

  /**
   * Get remaining cooldown time in seconds
   * @returns {number} Seconds until rate limit expires, or 0 if not limited
   */
  getRateLimitRemaining() {
    if (!this.rateLimitedAt) return 0;
    const remaining = this.rateLimitCooldownMs - (Date.now() - this.rateLimitedAt);
    return Math.max(0, Math.ceil(remaining / 1000));
  }

  /**
   * Handle API errors, detecting rate limits
   * @param {Error} error - The error to check
   * @throws {Error} Re-throws the error after handling
   */
  handleApiError(error) {
    // Check for rate limit (429) - check status and message
    const isRateLimit = error.status === 429 ||
      error.message?.includes('429') ||
      error.message?.toLowerCase().includes('rate limit') ||
      error.error?.includes('RateLimitExceeded');

    if (isRateLimit) {
      this.rateLimitedAt = Date.now();
      const cooldownSecs = Math.ceil(this.rateLimitCooldownMs / 1000);
      console.warn(`API rate limited (429). Cooling down for ${cooldownSecs} seconds.`);
    }

    throw error;
  }

  /**
   * Check rate limit before making a request
   * @throws {Error} If currently rate limited
   */
  checkRateLimit() {
    if (this.isRateLimited()) {
      const remaining = this.getRateLimitRemaining();
      const error = new Error(`Rate limited. Please wait ${remaining} seconds.`);
      error.status = 429;
      error.isRateLimitCooldown = true;
      throw error;
    }
  }

  /**
   * Return the logged-in user's DID, or throw a clear error if not logged in.
   * @returns {string} DID of the logged-in user
   * @throws {Error} If there is no active session
   */
  requireSession() {
    const did = this.agent?.session?.did;
    if (!did) {
      const error = new Error('Not logged in to Bluesky API');
      error.isNotLoggedIn = true;
      throw error;
    }
    return did;
  }

  async login() {
    // Return existing pending login to avoid concurrent attempts
    if (this.pendingLogin) {
      return this.pendingLogin;
    }

    // Check if we're in login failure cooldown
    if (this.loginFailedAt && (Date.now() - this.loginFailedAt) < this.loginFailureCooldownMs) {
      const remaining = Math.ceil((this.loginFailureCooldownMs - (Date.now() - this.loginFailedAt)) / 1000);
      const error = new Error(`Login failed recently. Please wait ${remaining} seconds.`);
      error.isLoginCooldown = true;
      throw error;
    }

    // Already logged in
    if (this.agent?.session) {
      return this.agent.session;
    }

    this.pendingLogin = (async () => {
      try {
        const result = await this.agent.login({
          identifier: this.identifier,
          password: this.password,
        });
        this.loginFailedAt = null; // Clear failure on success
        return result;
      } catch (error) {
        // Mark login as failed and set cooldown
        this.loginFailedAt = Date.now();

        // Check for rate limit
        if (error.status === 429) {
          this.rateLimitedAt = Date.now();
        }

        throw error;
      } finally {
        this.pendingLogin = null;
      }
    })();

    return this.pendingLogin;
  }

  async getTimeline(cursor = null, limit = 100) {
    this.checkRateLimit();

    try {
      const params = { limit };
      if (cursor) {
        params.cursor = cursor;
      }
      const { data } = await this.agent.getTimeline(params);
      return data;
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Fetches timeline and extracts repost timestamps.
   * Returns a map of post ID -> repost timestamp (indexedAt from reason)
   * Post ID is extracted from the URI (last segment after app.bsky.feed.post/)
   */
  async getRepostTimestamps(cursor = null, limit = 100) {
    const data = await this.getTimeline(cursor, limit);
    const repostTimestamps = {};
    const reposterProfiles = {};

    for (const item of data.feed) {
      // Check if this is a repost (has reason with $type containing 'repost')
      if (item.reason && item.reason.$type?.includes('reasonRepost')) {
        const postUri = item.post.uri;
        const repostTime = item.reason.indexedAt;
        if (postUri && repostTime) {
          // Extract post ID from URI: at://did:plc:xxx/app.bsky.feed.post/POST_ID
          const postId = postUri.split('/').pop();
          repostTimestamps[postId] = new Date(repostTime);

          // Extract reposter profile info (including avatar)
          if (item.reason.by) {
            reposterProfiles[postId] = {
              handle: item.reason.by.handle,
              displayName: item.reason.by.displayName,
              avatar: item.reason.by.avatar,
            };
          }
        }
      }
    }

    return {
      timestamps: repostTimestamps,
      reposterProfiles: reposterProfiles,
      cursor: data.cursor,
    };
  }

  async getAtprotoUri(postUrl) {
    // debugger;
    // Parse the URL to extract the handle and post ID
    const match = postUrl.match(/bsky\.app\/profile\/([^/?#]+)\/post\/([^/?#]+)/);
    if (!match) {
      console.error('Invalid Bluesky post URL format.');
      return null;
    }

    const handle = match[1]; // The user's handle (e.g., "alice.bsky.social")
    const postId = match[2]; // The post ID (e.g., "xyz123")

    // A DID-form URL (bsky.app links accounts with an invalid handle by DID) needs no lookup
    if (handle.startsWith('did:')) {
      return `at://${handle}/app.bsky.feed.post/${postId}`;
    }
    try {
      // Resolve the handle to a DID
      const { data } = await this.agent.resolveHandle({ handle });
      const did = data.did; // Extract the DID

      // Construct the atproto URI
      const atprotoUri = `at://${did}/app.bsky.feed.post/${postId}`;
      return atprotoUri;
    } catch (error) {
      console.error('Failed to resolve handle:', error);
      return null;
    }
  }

  /**
   * Fetch a post thread.
   * @param {string} uri - AT URI of the post
   * @param {{depth?: number, parentHeight?: number}} [options] - Passed through only when given
   */
  async getThread(uri, { depth, parentHeight } = {}) {
    this.checkRateLimit();

    try {
      const params = { uri: uri };
      if (depth !== undefined) params.depth = depth;
      if (parentHeight !== undefined) params.parentHeight = parentHeight;
      const res = await this.agent.getPostThread(params);
      const { thread } = res.data;
      // For the bells on replies
      learnThread(thread);
      return thread;
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * One page of the accounts that reposted a post (app.bsky.feed.getRepostedBy). The answer
   * lists profiles only (no repost times), newest repost first.
   * @param {string} uri - The post's at:// URI
   * @param {{cursor?: string, limit?: number}} [options] - `limit` is 1-100 (default 50)
   * @returns {Promise<{uri: string, cid?: string, cursor?: string, repostedBy: Object[]}>}
   */
  async getRepostedBy(uri, { cursor, limit } = {}) {
    this.checkRateLimit();

    try {
      const params = { uri };
      if (cursor) params.cursor = cursor;
      if (limit !== undefined) params.limit = limit;
      const { data } = await this.agent.app.bsky.feed.getRepostedBy(params);
      return data;
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * One page of the posts that quote a post (app.bsky.feed.getQuotes), newest first.
   * @param {string} uri - The post's at:// URI
   * @param {{cursor?: string, limit?: number}} [options] - `limit` is 1-100 (default 50)
   * @returns {Promise<{uri: string, cid?: string, cursor?: string, posts: Object[]}>}
   */
  async getQuotes(uri, { cursor, limit } = {}) {
    this.checkRateLimit();

    try {
      const params = { uri };
      if (cursor) params.cursor = cursor;
      if (limit !== undefined) params.limit = limit;
      const { data } = await this.agent.app.bsky.feed.getQuotes(params);
      return data;
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * The trending topics (app.bsky.unspecced.getTrends), highest ranked first. No paging.
   * @param {number} [limit] - 1-25 (default 10)
   * @returns {Promise<{trends: Object[]}>}
   */
  async getTrends(limit) {
    this.checkRateLimit();

    try {
      const params = {};
      if (limit !== undefined) params.limit = limit;
      const { data } = await this.agent.app.bsky.unspecced.getTrends(params);
      return data;
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * One page of a feed generator's posts (app.bsky.feed.getFeed), in the feed's own order.
   * @param {string} uri - The feed generator's at:// URI
   * @param {{cursor?: string, limit?: number}} [options] - `limit` is 1-100 (default 50)
   * @returns {Promise<{cursor?: string, feed: Object[]}>}
   */
  async getFeed(uri, { cursor, limit } = {}) {
    this.checkRateLimit();

    try {
      const params = { feed: uri };
      if (cursor) params.cursor = cursor;
      if (limit !== undefined) params.limit = limit;
      const { data } = await this.agent.app.bsky.feed.getFeed(params);
      return data;
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * One page of the posts that match a filter (app.bsky.feed.searchPostsV2), newest first.
   * @param {{embeddedAtUris: string[]}|{urls: string[]}|{threadRootUri: string}} filter - Posts
   *   that quote any of these posts, link to any of these full addresses, or are in this thread
   * @param {{cursor?: string, limit?: number}} [options] - `limit` is 1-100
   * @returns {Promise<{posts: Object[], cursor?: string}>}
   */
  async searchPosts(filter, { cursor, limit } = {}) {
    this.checkRateLimit();

    try {
      const params = { ...filter, sort: 'recent' };
      if (limit !== undefined) params.limit = limit;
      if (cursor) params.cursor = cursor;
      const { data } = await this.agent.app.bsky.feed.searchPostsV2(params, {
        headers: BLUESKY_APPVIEW_HEADERS,
      });
      return { posts: data.posts, cursor: data.cursor };
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Post views for at:// URIs (app.bsky.feed.getPosts, 25 per request). Posts the API doesn't
   * return (deleted, blocked) are left out.
   * @param {string[]} uris - DID-form at:// URIs
   * @returns {Promise<Object[]>}
   */
  async getPosts(uris) {
    const posts = [];
    for (let i = 0; i < uris.length; i += 25) {
      this.checkRateLimit();
      try {
        const { data } = await this.agent.getPosts({ uris: uris.slice(i, i + 25) });
        posts.push(...(data.posts || []));
      } catch (error) {
        this.handleApiError(error);
      }
    }
    return posts;
  }

  /**
   * Fetches a user's profile by handle or DID
   * @param {string} actor - Handle (e.g., "alice.bsky.social") or DID
   * @returns {Promise<Object>} Profile data including displayName, description, avatar, followersCount, etc.
   */
  async getProfile(actor) {
    this.checkRateLimit();

    try {
      const { data } = await this.agent.getProfile({ actor });
      return data;
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Fetches all lists owned by an actor
   * @param {string} actor - Handle or DID (defaults to logged-in user)
   * @returns {Promise<Array>} Array of list objects with uri, name, purpose
   */
  async getLists(actor = null) {
    this.checkRateLimit();

    const params = { actor: actor || this.agent.session?.did, limit: 100 };
    const lists = [];
    let cursor = null;

    try {
      do {
        if (cursor) params.cursor = cursor;
        const { data } = await this.agent.app.bsky.graph.getLists(params);
        lists.push(...data.lists);
        cursor = data.cursor;
      } while (cursor);

      return lists;
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Fetches all members of a list
   * @param {string} listUri - AT URI of the list
   * @returns {Promise<Array>} Array of member objects with did, handle, uri (listitem record URI)
   */
  async getListMembers(listUri) {
    this.checkRateLimit();

    const params = { list: listUri, limit: 100 };
    const members = [];
    let cursor = null;

    try {
      do {
        if (cursor) params.cursor = cursor;
        const { data } = await this.agent.app.bsky.graph.getList(params);
        members.push(...data.items.map(item => ({
          did: item.subject.did,
          handle: item.subject.handle,
          uri: item.uri, // listitem record URI for deletion
        })));
        cursor = data.cursor;
      } while (cursor);

      return members;
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Creates a new list
   * @param {string} name - Display name for the list
   * @param {string} purpose - 'curatelist' or 'modlist'
   * @param {string} description - Optional description
   * @returns {Promise<string>} URI of the created list
   */
  async createList(name, purpose = 'app.bsky.graph.defs#curatelist', description = '') {
    this.checkRateLimit();
    const repo = this.requireSession();

    const record = {
      $type: 'app.bsky.graph.list',
      name,
      purpose,
      description,
      createdAt: new Date().toISOString(),
    };
    try {
      const { data } = await this.agent.com.atproto.repo.createRecord({
        repo,
        collection: 'app.bsky.graph.list',
        record,
      });
      return data.uri;
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Creates a post in the logged-in user's repo
   * @param {Object} record - app.bsky.feed.post record
   * @returns {Promise<{uri: string, cid: string}>} The new post's URI and CID
   */
  async createPost(record) {
    this.checkRateLimit();
    const repo = this.requireSession();
    try {
      const { data } = await this.agent.com.atproto.repo.createRecord({
        repo,
        collection: 'app.bsky.feed.post',
        record,
      });
      return { uri: data.uri, cid: data.cid };
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Uploads a blob (such as a link card thumbnail) to the user's repo
   * @param {Uint8Array} bytes - The blob's bytes
   * @param {string} mime - The blob's MIME type
   * @returns {Promise<object>} The blob reference to put in a record
   */
  async uploadBlob(bytes, mime) {
    this.checkRateLimit();
    try {
      const { data } = await this.agent.uploadBlob(bytes, { encoding: mime });
      return data.blob;
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Adds a user to a list
   * @param {string} listUri - AT URI of the list
   * @param {string} subjectDid - DID of the user to add
   * @returns {Promise<string>} URI of the list item record
   */
  async addToList(listUri, subjectDid) {
    this.checkRateLimit();
    const repo = this.requireSession();

    const record = {
      $type: 'app.bsky.graph.listitem',
      list: listUri,
      subject: subjectDid,
      createdAt: new Date().toISOString(),
    };
    try {
      const { data } = await this.agent.com.atproto.repo.createRecord({
        repo,
        collection: 'app.bsky.graph.listitem',
        record,
      });
      return data.uri;
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Removes a user from a list
   * @param {string} listitemUri - AT URI of the listitem record to delete
   * @returns {Promise<void>}
   */
  async removeFromList(listitemUri) {
    // Parse the URI to extract repo and rkey
    // Format: at://did:plc:xxx/app.bsky.graph.listitem/rkey
    const match = listitemUri.match(/at:\/\/([^/]+)\/([^/]+)\/([^/]+)/);
    if (!match) {
      throw new Error(`Invalid listitem URI: ${listitemUri}`);
    }
    const [, repo, collection, rkey] = match;

    this.checkRateLimit();
    this.requireSession();

    try {
      await this.agent.com.atproto.repo.deleteRecord({
        repo,
        collection,
        rkey,
      });
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Resolves a handle to a DID
   * @param {string} handle - User handle (with or without @)
   * @returns {Promise<string|null>} DID or null if not found
   */
  async resolveHandleToDid(handle) {
    this.checkRateLimit();

    let cleanHandle = handle.replace(/^@/, '');
    // Add .bsky.social suffix for short handles without a domain
    if (!cleanHandle.includes('.')) {
      cleanHandle = `${cleanHandle}.bsky.social`;
    }
    try {
      const { data } = await this.agent.resolveHandle({ handle: cleanHandle });
      return data.did;
    } catch (error) {
      // Let rate limit errors propagate
      if (error.status === 429 || error.isRateLimitCooldown) {
        this.handleApiError(error);
      }
      console.warn(`Failed to resolve handle ${cleanHandle}:`, error);
      return null;
    }
  }

  /**
   * Fetches notifications from the API
   * @param {number} limit - Maximum number of notifications to fetch
   * @param {string} cursor - Pagination cursor
   * @param {string[]} [reasons] - Only these, such as 'reply'
   * @returns {Promise<{notifications: Array, cursor: string, seenAt: string}>}
   */
  async getNotifications(limit = 20, cursor = null, reasons = null) {
    this.checkRateLimit();

    try {
      const params = { limit };
      if (cursor) {
        params.cursor = cursor;
      }
      if (reasons) params.reasons = reasons;
      const { data } = await this.agent.listNotifications(params);
      return {
        notifications: data.notifications,
        cursor: data.cursor,
        seenAt: data.seenAt,
      };
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Mark notifications as seen up to a specific time
   * @param {string} seenAt - ISO timestamp to mark as seen up to (defaults to current time)
   */
  async markNotificationsSeen(seenAt = null) {
    this.checkRateLimit();
    this.requireSession();

    const timestamp = seenAt || new Date().toISOString();
    try {
      // Use direct XRPC call instead of agent wrapper
      await this.agent.app.bsky.notification.updateSeen({ seenAt: timestamp });
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Like a post
   * @param {string} uri - The post's AT URI
   * @param {string} cid - The post's CID
   * @returns {Promise<{uri: string, cid: string}>} The like record
   */
  async createLike(uri, cid) {
    this.checkRateLimit();
    this.requireSession();
    try {
      const { uri: likeUri, cid: likeCid } = await this.agent.like(uri, cid);
      return { uri: likeUri, cid: likeCid };
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Remove a like
   * @param {string} likeUri - The like record's URI (a post's viewer.like)
   */
  async deleteLike(likeUri) {
    this.checkRateLimit();
    this.requireSession();
    try {
      await this.agent.deleteLike(likeUri);
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Repost a post
   * @param {string} uri - The post's AT URI
   * @param {string} cid - The post's CID
   * @returns {Promise<{uri: string, cid: string}>} The repost record
   */
  async createRepost(uri, cid) {
    this.checkRateLimit();
    this.requireSession();
    try {
      const { uri: repostUri, cid: repostCid } = await this.agent.repost(uri, cid);
      return { uri: repostUri, cid: repostCid };
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Undo a repost
   * @param {string} repostUri - The repost record's URI (a post's viewer.repost)
   */
  async deleteRepost(repostUri) {
    this.checkRateLimit();
    this.requireSession();
    try {
      await this.agent.deleteRepost(repostUri);
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Follow a user by DID
   * @param {string} did - The DID of the user to follow
   * @returns {Promise<{uri: string, cid: string}>} The follow record info
   */
  async follow(did) {
    this.checkRateLimit();
    this.requireSession();

    try {
      const { uri, cid } = await this.agent.follow(did);
      return { uri, cid };
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Unfollow a user by deleting the follow record
   * @param {string} followUri - The URI of the follow record to delete
   * @returns {Promise<void>}
   */
  async unfollow(followUri) {
    this.checkRateLimit();
    this.requireSession();

    try {
      await this.agent.deleteFollow(followUri);
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Get a user's profile to check follow status
   * @param {string} actor - Handle or DID
   * @returns {Promise<{did: string, following: string|null}>} Profile with follow URI if following
   */
  async getFollowStatus(actor) {
    const profile = await this.getProfile(actor);
    return {
      did: profile.did,
      followUri: profile.viewer?.following || null,
    };
  }

  /**
   * The logged-in user's DID, logging in first if needed
   * @returns {Promise<string>}
   */
  async getSessionDid() {
    await this.login();
    return this.requireSession();
  }

  /**
   * The DIDs of every account the logged-in user follows (all pages of getFollows)
   * @returns {Promise<string[]>}
   */
  async getMyFollowDids() {
    const actor = await this.getSessionDid();
    this.checkRateLimit();
    const params = { actor, limit: 100 };
    const dids = [];
    let cursor = null;

    try {
      do {
        if (cursor) params.cursor = cursor;
        const { data } = await this.agent.app.bsky.graph.getFollows(params);
        dids.push(...data.follows.map((follow) => follow.did));
        // An empty page ends it too, so a cursor that never runs out can't loop forever
        cursor = data.follows.length ? data.cursor : null;
      } while (cursor);
      return dids;
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Profiles of up to 25 accounts (one app.bsky.actor.getProfiles call), with what the logged-in
   * user has muted or blocked in `viewer`. Accounts the API doesn't return are left out.
   * @param {string[]} actors - DIDs or handles
   * @returns {Promise<Object[]>}
   */
  async getProfiles(actors) {
    this.checkRateLimit();

    try {
      const { data } = await this.agent.getProfiles({ actors });
      return data.profiles;
    } catch (error) {
      this.handleApiError(error);
    }
  }

  /**
   * Bluesky's follower counts for up to 25 accounts (one app.bsky.actor.getProfiles call),
   * logging in first if needed. Accounts the API doesn't return are left out.
   * @param {string[]} actors - DIDs or handles
   * @returns {Promise<Map<string, number>>} DID -> followersCount
   */
  async getFollowersCounts(actors) {
    await this.login();
    this.checkRateLimit();
    try {
      const { data } = await this.agent.getProfiles({ actors });
      const counts = new Map();
      for (const profile of data.profiles) {
        if (Number.isFinite(profile.followersCount)) counts.set(profile.did, profile.followersCount);
      }
      return counts;
    } catch (error) {
      this.handleApiError(error);
    }
  }

  async unrollThread(thread) {
    const originalAuthor = thread.post.author.did;

    /**
     * Recursively collects all posts in a thread by the original author.
     * @param {Object} threadNode - The current thread node being processed
     * @param {string} parentAuthorDid - DID of the parent post's author
     * @param {Array} posts - Accumulated posts array
     * @returns {Promise<Array>} Array of posts by the original author
     */
    const collectPosts = async (threadNode, parentAuthorDid, posts = []) => {
      if (!threadNode.post) {
        return [];
      }
      if (threadNode.post.author.did === originalAuthor && parentAuthorDid === originalAuthor) {
        posts.push(threadNode.post);
      }
      // Only the author's own posts can continue the thread: other accounts' replies (and
      // what's under them) are neither walked nor fetched. A popular thread has hundreds of
      // them, and fetching each cut-off one took dozens of requests one after another.
      if (threadNode.post.author.did !== originalAuthor) {
        return posts;
      }
      if (threadNode.post.replyCount && !threadNode.replies) {
        threadNode.replies = (await this.getThread(threadNode.post.uri))?.replies;
      }
      if (threadNode.replies) {
        for (const reply of threadNode.replies) {
          await collectPosts(reply, threadNode.post.author.did, posts);
        }
      }
      return posts;
    };

    const allPosts = await collectPosts(thread, originalAuthor);
    return allPosts;
  }
}
