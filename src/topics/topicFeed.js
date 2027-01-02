/* global URLSearchParams */
// Reads trending topics and their feeds, with the app-password login when there is one, else
// from the public API. Both leave out posts that must not be shown.
import { REAL_TIMERS, withTimeout } from '../watch/pollerTools.js';
import { postInfo } from '../watch/replyTree.js';
import { createPublicApi } from './publicApi.js';
import { factsOf, isWorthListing, sharedUrls } from './topicSignals.js';
import { TRENDING_DID, parseTrends } from './topicTrends.js';

const TOPIC_FEED_PREFIX = `at://${TRENDING_DID}/app.bsky.feed.generator/`;
const TRENDS_LIMIT = 25;
const FEED_PAGE_SIZE = 100;
const SEARCH_PAGE_SIZE = 100;
/** Room for a search's values in its address. Bluesky refuses one that is too long (414). */
const MAX_FILTER_LENGTH = 6500;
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
    async searchPosts(filter, options) {
      requireSession();
      return withTimeout(timers, api.searchPosts(filter, options));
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

/** Whether a post must not be shown without a login, as its author asked. */
export function isLoggedInOnly(post) {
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

/** Post views by URI, each once. */
function distinctViews(posts) {
  const views = new Map();
  for (const post of posts) {
    if (post?.uri) views.set(post.uri, post);
  }
  return [...views.values()];
}

/** Choose the views a login may show, noting whose were dropped as muted or blocked. */
function filterForLogin(views) {
  const hiddenAuthors = new Set();
  const shown = [];
  for (const post of views) {
    if (isHiding(post.author?.viewer)) hiddenAuthors.add(post.author.did);
    else if (!isMutedQuote(post)) shown.push(post);
  }
  return { shown, hiddenAuthors: [...hiddenAuthors] };
}

function filterForPublic(views) {
  return { shown: views.filter((post) => !isLoggedInOnly(post)), hiddenAuthors: [] };
}

/** The values that fit in one request as a repeated parameter; earlier ones are preferred. */
function fitInRequest(name, values) {
  let room = MAX_FILTER_LENGTH;
  return values.filter((value) => {
    // With the `&` before it
    const length = new URLSearchParams([[name, value]]).toString().length + 1;
    if (length > room) return false;
    room -= length;
    return true;
  });
}

/** Whether a post is a reply, so that no thread starts with it. */
function isReply(post) {
  const { replyRoot, replyParent } = factsOf(post);
  return Boolean(replyRoot || replyParent);
}

/** What to search for to find more posts on the topic these views are listed in. */
function targetsOf(views) {
  const quoted = views
    .filter((post) => post.quoteCount > 0)
    .sort((a, b) => b.quoteCount - a.quoteCount)
    .map((post) => post.uri);
  return {
    quoted: fitInRequest('embeddedAtUris', quoted),
    urls: fitInRequest('urls', sharedUrls(views)),
    threads: views
      .filter((post) => post.replyCount > 0 && !isReply(post))
      .map(({ uri, replyCount }) => ({ uri, replyCount })),
  };
}

/** When the oldest of these views was indexed (ms), or null if that isn't known. */
function oldestOf(views) {
  const times = views.map((post) => Date.parse(post.indexedAt)).filter(Number.isFinite);
  return times.length > 0 ? Math.min(...times) : null;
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
 *   `partial` means there is a second page that wasn't read. `targets` are what to search for,
 *   from `posts` only: those that were quoted, most quoted first; the links they share, most
 *   shared first; and those with replies that aren't replies themselves. The first two are cut to
 *   what fits in one request.
 * - `search(filter, via, cursor)`: one page of the posts that match a filter, newest first, each
 *   marked with `via`. Leaves out posts that must not be shown, the user's own, those that say
 *   nothing besides a link they were found by, and those with many links. `oldestAt` (ms) is
 *   from all posts Bluesky returned. The `cursor` for the next page is null after the last one,
 *   and always in public mode, where only the first can be read. Throws if the request fails.
 * - `getHiddenAuthors(dids, inTurn)`: which of these accounts are muted or blocked now; none in
 *   public mode, where that isn't known. `inTurn(request)` runs each request when it may be made,
 *   and rejects if it may not. Answers, also those that came with a feed, are used for 10 minutes.
 *   Throws if any account couldn't be checked; those that were are remembered.
 * - `getViews(topicId)`: one page of a topic's feed as Bluesky's post views, each once, without those
 *   that must not be shown. None if the feed no longer exists; throws if the request fails.
 * - `getAccounts(dids)`: what up to 25 accounts are to the reader, by DID: how many followers they
 *   have, and whether the reader follows them (only with a login). One request; throws if it fails.
 * - `canShow(view)`: whether a post view may be shown, also that of a quoted post, whose author need
 *   not be in the feed. With a login this is false until `getAccounts` or the view itself has said
 *   that they aren't muted or blocked.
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
 *       facts: object[], partial: boolean,
 *       targets: {quoted: string[], urls: string[],
 *         threads: {uri: string, replyCount: number}[]}}>,
 *   search: (filter: {embeddedAtUris: string[]} | {urls: string[]} | {threadRootUri: string},
 *     via: 'quote' | 'link' | 'reply', cursor?: string | null) =>
 *     Promise<{posts: object[], hiddenAuthors: string[], cursor: string | null,
 *       oldestAt: number | null}>,
 *   getHiddenAuthors: (dids: string[],
 *     inTurn: (request: () => Promise<any>) => Promise<any>) => Promise<string[]>,
 *   getViews: (topicId: string) => Promise<object[]>,
 *   getAccounts: (dids: string[]) =>
 *     Promise<Map<string, {followers: number|undefined, isFollowed: boolean}>>,
 *   canShow: (view: object) => boolean}}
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

  /** Remember what a login's answer says about the authors of the posts in it. */
  function rememberAuthorsOf(views) {
    if (isPublic) return;
    forgetOldAuthors();
    for (const { author } of views) {
      if (author?.viewer) rememberAuthor(author.did, author.viewer);
    }
  }

  // Without a viewer, nothing says the author isn't muted or blocked
  const toTopicPost = (post) => topicPost(post, isPublic || !post.author?.viewer);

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
          return {
            status: 'gone',
            posts: [],
            hiddenAuthors: [],
            facts: [],
            partial: false,
            targets: targetsOf([]),
          };
        }
        throw error;
      }
      const second = first.cursor ? await readSecondPage(topicId, first.cursor, sleep) : [];
      const views = distinctViews([...first.feed, ...(second ?? [])].map(({ post }) => post));
      rememberAuthorsOf(views);
      const { shown, hiddenAuthors } = filterViews(views);
      return {
        status: 'ok',
        posts: shown.map(toTopicPost),
        hiddenAuthors,
        facts: views.map(postFacts),
        partial: second === null,
        targets: targetsOf(shown),
      };
    },
    async search(filter, via, cursor = null) {
      // Read first, since the session can end during the request
      const ownDid = api?.agent?.session?.did;
      const data = await client.searchPosts(filter, { cursor, limit: SEARCH_PAGE_SIZE });
      if (!Array.isArray(data?.posts)) throw new Error('Unreadable search results');
      const views = distinctViews(data.posts);
      rememberAuthorsOf(views);
      const { shown, hiddenAuthors } = filterViews(views);
      return {
        posts: shown
          .filter((post) => post.author?.did !== ownDid && isWorthListing(post, via))
          .map((post) => ({ ...toTopicPost(post), via })),
        hiddenAuthors,
        cursor: (!isPublic && data.cursor) || null,
        oldestAt: oldestOf(views),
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
    async getViews(topicId) {
      let page;
      try {
        page = await readPage(topicId);
      } catch (error) {
        if (isGoneError(error)) return [];
        throw error;
      }
      const views = distinctViews(page.feed.map(({ post }) => post));
      rememberAuthorsOf(views);
      return filterViews(views).shown;
    },
    async getAccounts(dids) {
      const profiles = await client.getProfiles(dids);
      const accounts = new Map();
      for (const { did, followersCount, viewer } of profiles) {
        if (!isPublic && viewer) rememberAuthor(did, viewer);
        accounts.set(did, { followers: followersCount, isFollowed: Boolean(viewer?.following) });
      }
      return accounts;
    },
    canShow(view) {
      if (isPublic) return !isLoggedInOnly(view);
      const { did, viewer } = view.author;
      if (isHiding(viewer)) return false;
      // Newer than what the feed said, and the only word on an author without a viewer
      const known = authors.get(did);
      return known ? !known.hidden : Boolean(viewer);
    },
  };
}
