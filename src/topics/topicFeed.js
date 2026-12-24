// Reads trending topics and their feeds, with the app-password login when there is one, else
// from the public API. Both leave out posts that must not be shown.
import { REAL_TIMERS, withTimeout } from '../watch/pollerTools.js';
import { postInfo } from '../watch/replyTree.js';
import { createPublicApi } from './publicApi.js';
import { factsOf } from './topicSignals.js';
import { TRENDING_DID, parseTrends } from './topicTrends.js';

const TOPIC_FEED_PREFIX = `at://${TRENDING_DID}/app.bsky.feed.generator/`;
const TRENDS_LIMIT = 25;
const FEED_PAGE_SIZE = 100;
const PROFILES_PER_REQUEST = 25;
/** How long an answer to whether an account is muted or blocked is used again. */
const AUTHOR_TTL_MS = 10 * 60 * 1000;
const HIDING_VIEWER_FIELDS = ['muted', 'mutedByList', 'blocking', 'blockingByList', 'blockedBy'];
const LOGGED_IN_ONLY_LABEL = '!no-unauthenticated';

/** Requests through the logged-in BlueskyAPI. */
function loginClient(api, timers) {
  // Without a session the agent would ask logged out, and muted accounts would come through
  const requireSession = () => {
    if (api.agent?.session) return;
    throw Object.assign(new Error('Not logged in to Bluesky API'), { isNotLoggedIn: true });
  };
  return {
    async ready() {
      if (api.agent?.session) return true;
      try {
        await withTimeout(timers, api.login());
      } catch (error) {
        console.warn('Topic login failed:', error);
        return false;
      }
      return Boolean(api.agent?.session);
    },
    isRateLimited: () => api.isRateLimited(),
    async getTrends(limit) {
      requireSession();
      return withTimeout(timers, api.getTrends(limit));
    },
    async getFeed(uri, options) {
      requireSession();
      return withTimeout(timers, api.getFeed(uri, options));
    },
    async getProfiles(dids) {
      requireSession();
      return withTimeout(timers, api.getProfiles(dids));
    },
  };
}

/** Whether an error says the topic's feed no longer exists. */
function isGoneError(error) {
  return error?.error === 'UnknownFeed' || /could not find feed/i.test(error?.message || '');
}

/** Whether an account's `viewer` says that its posts must not be shown. */
function isHiding(viewer) {
  return HIDING_VIEWER_FIELDS.some((field) => viewer?.[field]);
}

/** Whether a post quotes another; embedded feeds, lists and starter packs don't count. */
function isQuotePost(post) {
  const { $type, record } = post.embed ?? {};
  let quoted = null;
  if ($type === 'app.bsky.embed.record#view') quoted = record;
  if ($type === 'app.bsky.embed.recordWithMedia#view') quoted = record?.record;
  return Boolean(quoted?.uri?.includes('/app.bsky.feed.post/'));
}

function isMutedQuote(post) {
  return Boolean(post.author?.viewer?.mutedOnlyQuoteposts) && isQuotePost(post);
}

function isLoggedInOnly(post) {
  return [...(post.labels || []), ...(post.author?.labels || [])].some(
    (label) => label.val === LOGGED_IN_ONLY_LABEL
  );
}

/** A post view as a TopicPost. */
function topicPost(post, unfiltered) {
  const info = postInfo(post);
  return {
    uri: info.uri,
    authorDid: info.authorDid,
    authorHandle: info.authorHandle,
    authorName: info.authorName ?? '',
    authorAvatar: info.authorAvatar ?? null,
    text: info.text,
    indexedAt: info.indexedAt,
    likeCount: post.likeCount ?? 0,
    seenAt: null,
    reportedAt: null,
    unfiltered,
  };
}

/** What a post says about its topic, and when it was indexed (ms; 0 if unknown). */
function postFacts(post) {
  return { ...factsOf(post), at: Date.parse(post.indexedAt) || 0 };
}

/** Choose what a login may show, noting whose posts were dropped as muted or blocked. */
function filterForLogin(views) {
  const hiddenAuthors = new Set();
  const posts = [];
  for (const post of views) {
    if (isHiding(post.author?.viewer)) hiddenAuthors.add(post.author.did);
    // Without a viewer, nothing says the author isn't muted or blocked
    else if (!isMutedQuote(post)) posts.push(topicPost(post, !post.author?.viewer));
  }
  return { posts, hiddenAuthors: [...hiddenAuthors] };
}

function filterForPublic(views) {
  const posts = views.filter((post) => !isLoggedInOnly(post)).map((post) => topicPost(post, true));
  return { posts, hiddenAuthors: [] };
}

/**
 * Where trends and topic posts are read from. With an api, every request uses its login and
 * nothing falls back to the public API, which would let muted or blocked accounts through.
 *
 * - `ready()`: whether requests can be made, logging in first if needed
 * - `isRateLimited()`: whether requests are paused after a 429
 * - `getTrends()`: the trending topics (Trend[]); throws if the request fails
 * - `getPosts(topicId, sleep)`: up to two pages of a topic's feed. `sleep()` waits out the gap
 *   before the second one, and resolves to false if it must not be requested. Throws if the
 *   first page fails, unless that is because the feed no longer exists (`gone`).
 *   `hiddenAuthors` are the DIDs whose posts were dropped as muted or blocked (login mode
 *   only). Bluesky itself leaves such posts out with a login, so this is a safeguard and says
 *   little about posts read earlier. `facts` are PostFacts with the time indexed as `at` (ms),
 *   for every post Bluesky returned, so mostly without those posts too. Any that are left out of
 *   `posts` must never be shown.
 *   `partial` means there is a second page that wasn't read.
 * - `getHiddenAuthors(dids, inTurn)`: which of these accounts are muted or blocked now; none in
 *   public mode, where that isn't known. `inTurn(request)` runs each request when it may be made,
 *   and rejects if it may not. Answers, also those that came with a feed, are used for 10 minutes.
 *   Throws if any account couldn't be checked; those that were are remembered.
 * @param {object} options
 * @param {import('../api.js').BlueskyAPI} [options.api] undefined without an app password
 * @param {typeof fetch} [options.fetch] used only without an api
 * @param {object} [options.publicApi] from createPublicApi(), if others share it; used in place
 *   of `fetch`
 * @param {{setTimeout: Function, clearTimeout: Function, now: () => number}} [options.timers]
 * @returns {{mode: 'login' | 'public', ready: () => Promise<boolean>,
 *   isRateLimited: () => boolean, getTrends: () => Promise<object[]>,
 *   getPosts: (topicId: string, sleep: () => Promise<boolean>) =>
 *     Promise<{status: 'ok' | 'gone', posts: object[], hiddenAuthors: string[],
 *       facts: object[], partial: boolean}>,
 *   getHiddenAuthors: (dids: string[],
 *     inTurn: (request: () => Promise<any>) => Promise<any>) => Promise<string[]>}}
 */
export function createTopicSource({
  api,
  fetch,
  timers = REAL_TIMERS,
  publicApi = createPublicApi({ fetch, timers }),
}) {
  const isPublic = !api;
  const client = isPublic ? publicApi : loginClient(api, timers);
  const filterViews = isPublic ? filterForPublic : filterForLogin;
  // DID -> { hidden, at }: whether the account is muted or blocked, and when that was read (ms)
  const authors = new Map();

  function rememberAuthor(did, viewer) {
    authors.set(did, { hidden: isHiding(viewer), at: timers.now() });
  }

  function forgetOldAuthors() {
    for (const [did, { at }] of authors) {
      const age = timers.now() - at;
      // Negative if the clock was set back
      if (age < 0 || age > AUTHOR_TTL_MS) authors.delete(did);
    }
  }

  async function readPage(topicId, cursor) {
    const data = await client.getFeed(TOPIC_FEED_PREFIX + topicId, {
      cursor,
      limit: FEED_PAGE_SIZE,
    });
    // Not taken as an empty feed, which could end the topic
    if (!Array.isArray(data?.feed)) throw new Error('Unreadable topic feed');
    return data;
  }

  /** The second page's items, or null if it wasn't read. */
  async function readSecondPage(topicId, cursor, sleep) {
    if (!(await sleep())) return null;
    try {
      return (await readPage(topicId, cursor)).feed;
    } catch (error) {
      console.warn('Topic feed page 2 failed:', topicId, error);
      return null;
    }
  }

  return {
    mode: isPublic ? 'public' : 'login',
    ready: client.ready,
    isRateLimited: client.isRateLimited,
    getTrends: async () => parseTrends(await client.getTrends(TRENDS_LIMIT)),
    async getPosts(topicId, sleep) {
      let first;
      try {
        first = await readPage(topicId);
      } catch (error) {
        if (isGoneError(error)) {
          return { status: 'gone', posts: [], hiddenAuthors: [], facts: [], partial: false };
        }
        throw error;
      }
      const second = first.cursor ? await readSecondPage(topicId, first.cursor, sleep) : [];
      const views = new Map();
      for (const { post } of [...first.feed, ...(second ?? [])]) {
        if (post?.uri) views.set(post.uri, post);
      }
      if (!isPublic) {
        forgetOldAuthors();
        for (const { author } of views.values()) {
          if (author?.viewer) rememberAuthor(author.did, author.viewer);
        }
      }
      const posts = [...views.values()];
      return {
        status: 'ok',
        ...filterViews(posts),
        facts: posts.map(postFacts),
        partial: second === null,
      };
    },
    async getHiddenAuthors(dids, inTurn) {
      if (isPublic) return [];
      forgetOldAuthors();
      const hidden = [];
      const unknown = [];
      for (const did of new Set(dids)) {
        if (!authors.has(did)) unknown.push(did);
        else if (authors.get(did).hidden) hidden.push(did);
      }
      for (let i = 0; i < unknown.length; i += PROFILES_PER_REQUEST) {
        const batch = unknown.slice(i, i + PROFILES_PER_REQUEST);
        const profiles = await inTurn(() => client.getProfiles(batch));
        // Without a viewer, nothing says the account isn't muted or blocked
        if (!Array.isArray(profiles) || !profiles.every((p) => p?.viewer)) {
          throw new Error('Unreadable profiles');
        }
        const viewers = new Map(profiles.map((p) => [p.did, p.viewer]));
        for (const did of batch) {
          // One left out no longer exists
          rememberAuthor(did, viewers.get(did));
          if (isHiding(viewers.get(did))) hidden.push(did);
        }
      }
      return hidden;
    },
  };
}
