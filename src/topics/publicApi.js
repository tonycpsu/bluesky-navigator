// Bluesky's public API, for when there is no app password. Sends no credentials.
import { REAL_TIMERS, withTimeout } from '../watch/pollerTools.js';

const PUBLIC_API = 'https://public.api.bsky.app/xrpc/';
/** Answers searches, which the address above refuses. */
const SEARCH_API = 'https://api.bsky.app/xrpc/';
/** How long no requests are made after a 429. */
const PAUSE_MS = 60 * 1000;

/**
 * Requests to the public API, named and answered as those of BlueskyAPI are. After a 429 all of
 * them pause, so everything that asks without a login should share one.
 * @param {object} options
 * @param {typeof fetch} options.fetch
 * @param {{setTimeout: Function, clearTimeout: Function, now: () => number}} [options.timers]
 */
export function createPublicApi({ fetch, timers = REAL_TIMERS }) {
  let pausedAt = -Infinity;
  const pauseLeftMs = () => {
    const elapsed = timers.now() - pausedAt;
    // Negative if the clock was set back: the pause is taken as over, not made longer
    return elapsed >= 0 && elapsed < PAUSE_MS ? PAUSE_MS - elapsed : 0;
  };

  async function send(method, params, base) {
    if (pauseLeftMs() > 0) {
      throw Object.assign(new Error('Rate limited'), { status: 429, isRateLimitCooldown: true });
    }
    const url = new URL(base + method);
    for (const [name, value] of Object.entries(params)) {
      for (const item of [value].flat()) url.searchParams.append(name, item);
    }
    const response = await fetch(url.href, { credentials: 'omit' });
    if (response.ok) return response.json();
    if (response.status === 429) pausedAt = timers.now();
    const body = await response.json().catch(() => null);
    throw Object.assign(new Error(body?.message || `${method} failed: ${response.status}`), {
      status: response.status,
      error: body?.error,
    });
  }

  const request = (method, params, base = PUBLIC_API) =>
    withTimeout(timers, send(method, params, base));

  return {
    isPublic: true,
    ready: async () => true,
    isRateLimited: () => pauseLeftMs() > 0,
    /** Seconds until requests may be made again. */
    getRateLimitRemaining: () => Math.ceil(pauseLeftMs() / 1000),
    getTrends: (limit) => request('app.bsky.unspecced.getTrends', { limit }),
    getFeed: (uri, { cursor, limit }) =>
      request('app.bsky.feed.getFeed', { feed: uri, limit, ...(cursor && { cursor }) }),
    /** One page of the posts that match a SearchFilter, newest first. Only the first is public. */
    async searchPosts(filter, { cursor, limit } = {}) {
      const params = {
        ...filter,
        sort: 'recent',
        ...(limit && { limit }),
        ...(cursor && { cursor }),
      };
      const data = await request('app.bsky.feed.searchPostsV2', params, SEARCH_API);
      return { posts: data.posts, cursor: data.cursor };
    },
    /** Post views for up to 25 URIs; posts that are gone are left out. */
    getPosts: async (uris) => (await request('app.bsky.feed.getPosts', { uris })).posts ?? [],
    /** Profiles of up to 25 accounts; those that are gone are left out. */
    getProfiles: async (actors) =>
      (await request('app.bsky.actor.getProfiles', { actors })).profiles ?? [],
  };
}
