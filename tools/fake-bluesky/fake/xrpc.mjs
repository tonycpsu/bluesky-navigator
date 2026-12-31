import { Buffer } from 'node:buffer';
import { blobCidFor, cidFor, rkeyFor, tidFor } from '../world/ids.mjs';
import { TOPIC_FEED_PREFIX, TRENDING_DID, WALKTHROUGH_NOW } from '../world/world.mjs';
import { HARMLESS, harmlessBody } from './allowlist.mjs';
import {
  feedViewPost,
  postView,
  profileView,
  profileViewBasic,
  profileViewDetailed,
  threadView,
  threadViewV2,
} from './views.mjs';

const PDS_DID = 'did:web:fake.pds.test';
const NOW_SECONDS = Math.floor(Date.parse(WALKTHROUGH_NOW) / 1000);
const TEN_YEARS = 10 * 365 * 24 * 3600;
const DEFAULT_PAGE = 30;
const DEFAULT_TRENDS = 10;
const MAX_TRENDS = 25;
/** The most posts or accounts one getPosts or getProfiles takes. */
const MAX_LOOKUPS = 25;
const TRENDS = 'app.bsky.unspecced.getTrends';
const FOLLOW = 'app.bsky.graph.follow';
const LIKE = 'app.bsky.feed.like';
const REPOST = 'app.bsky.feed.repost';
const POST = 'app.bsky.feed.post';
const LIST = 'app.bsky.graph.list';
const LIST_ITEM = 'app.bsky.graph.listitem';
const SEARCH = 'app.bsky.feed.searchPostsV2';
/** The filters of a search the fake knows; the real one has many more. */
const SEARCH_FILTERS = ['embeddedAtUris', 'urls', 'threadRootUri'];
/** Refuses all searches, unlike `api.bsky.app`. */
const PUBLIC_API_HOST = 'public.api.bsky.app';
const NOTIFICATION_NS = 'app.bsky.notification.getGroupedNotifications';
/**
 * bsky.app's announcement dialogs and banners ("NUXs"): every id of the `Nux` enum in its
 * `src/state/queries/nuxs/definitions.ts` (2026-12-18). getPreferences lists them all as
 * completed (`bskyAppStatePref.nuxs`), as for a returning user who has seen them, so none covers
 * the page; `options.unseenNuxs` leaves some out. A new id needs adding here (see the README).
 */
export const KNOWN_NUXS = [
  'NeueTypography',
  'ExploreInterestsCard',
  'InitialVerificationAnnouncement',
  'ActivitySubscriptions',
  'AtmosphereNux',
  'AtmosphereFirstActionWelcomeDialog',
  'AgeAssuranceDismissibleNotice',
  'AgeAssuranceDismissibleFeedBanner',
  'BookmarksAnnouncement',
  'FindContactsAnnouncement',
  'FindContactsDismissibleBanner',
  'LiveNowBetaDialog',
  'DraftsAnnouncement',
  'GroupChatsAnnouncement',
  'InviteFriendsAnnouncement',
  'IPadBetaAnnouncement',
  'EditPostsAnnouncement',
  'PostViewCountHint',
  'PolicyUpdate202508',
];
const APP_STATE_PREF = 'app.bsky.actor.defs#bskyAppStatePref';

class XrpcError extends Error {
  constructor(status, error, message) {
    super(message);
    this.status = status;
    this.error = error;
  }
}

const bad = (message, error = 'InvalidRequest') => new XrpcError(400, error, message);
const ok = (json) => ({ status: 200, json });
const first = (value) => (Array.isArray(value) ? value[0] : value);
const many = (value) => (value === undefined ? [] : Array.isArray(value) ? value : [value]);
/** Whether a post quotes another, if the quote can be shown. */
const showsQuote = ({ embed }) =>
  (embed?.type === 'quote' || embed?.type === 'recordWithMedia') && !embed.state;
const newestFirst = (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt);

/** The addresses a post links to: its link card's, then those in its text. */
function linksOf({ embed, facets = [] }) {
  const media = embed?.type === 'recordWithMedia' ? embed.media : embed;
  const inText = facets.flatMap(({ features }) => features.map(({ uri }) => uri));
  return [media?.type === 'external' ? media.uri : undefined, ...inText].filter(Boolean);
}

/**
 * An address as a search compares it: `www.`, a final slash and `utm_` parameters don't count,
 * the scheme does. Undefined without `http(s)`, or if it is no address.
 */
function searchedPage(address) {
  if (!/^https?:/i.test(address) || !URL.canParse(address)) return undefined;
  const url = new URL(address);
  for (const name of [...url.searchParams.keys()]) {
    if (name.startsWith('utm_')) url.searchParams.delete(name);
  }
  const path = url.pathname.replace(/\/$/, '');
  return `${url.protocol}//${url.host.replace(/^www\./, '')}${path}${url.search}`;
}

function jwt(claims, typ) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'ES256K', typ })}.${part(claims)}.fake`;
}

function pageSize(params, fallback = DEFAULT_PAGE) {
  const limit = Number(first(params.limit));
  return Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : fallback;
}

/**
 * Cursor paging over an ordered list. A cursor looks like `<iso time>|<item key>` and means
 * "the items after the one with that key", so new items at the front don't shift later pages.
 * No cursor comes back on the last page.
 */
function paginate(items, params, { keyOf, timeOf, fallback }) {
  const cursor = first(params.cursor);
  let start = 0;
  if (cursor) {
    const key = cursor.slice(cursor.indexOf('|') + 1);
    const at = items.findIndex((item) => keyOf(item) === key);
    start = at < 0 ? items.length : at + 1;
  }
  const size = pageSize(params, fallback);
  const slice = items.slice(start, start + size);
  const last = slice.at(-1);
  const more = start + size < items.length && last !== undefined;
  return { slice, cursor: more ? `${timeOf(last)}|${keyOf(last)}` : undefined };
}

/**
 * The fake appview+PDS for the walkthrough. Pure: `handle()` takes a parsed request and
 * returns `{status, json}`. Writes change `world` in memory.
 *
 * Request shape: `params` is the query as an object, repeated keys as arrays (`uris`,
 * `actors`); `body` is the parsed JSON body, or the raw bytes for `uploadBlob`;
 * `contentType` is only read by `uploadBlob`. `auth` (the authorization header) and `host` (the
 * server asked) are only read by searches, which answer differently without a login. `method` is
 * accepted and ignored.
 *
 * Time for records created here: `options.now()` if given (return an ISO string), else
 * WALKTHROUGH_NOW plus one second per call, so every rebuild gets the same times.
 * `options.pdsOrigin` puts a `didDoc` pointing at the fake PDS in session responses.
 * `options.betaUser` makes demo.test a beta-channel user (bsky.app's Settings > Beta features):
 * its preferences say `bskyAppStatePref.isBetaUser: true`.
 * `options.unseenNuxs` (ids from KNOWN_NUXS, or `true` for all) leaves those announcements out
 * of the completed `nuxs`, so bsky.app shows them as to a user who hasn't seen them yet.
 * putPreferences keeps the app state preference bsky.app writes (it marks a NUX completed when
 * it shows one), so the next getPreferences returns it; the other preferences stay fixed.
 */
export function createFakeBluesky(world, options = {}) {
  const unknown = [];
  let tick = 0;
  const now =
    options.now ?? (() => new Date(Date.parse(WALKTHROUGH_NOW) + ++tick * 1000).toISOString());
  const blobs = new Map();
  let seenAt;
  let uploads = 0;
  const unseen = options.unseenNuxs === true ? KNOWN_NUXS : (options.unseenNuxs ?? []);
  let appStatePref = {
    $type: APP_STATE_PREF,
    nuxs: KNOWN_NUXS.filter((id) => !unseen.includes(id)).map((id) => ({ id, completed: true })),
    ...(options.betaUser && { isBetaUser: true }),
  };

  const me = () => world.accounts.get(world.me);

  // ----- sessions -----

  function didDoc() {
    if (!options.pdsOrigin) return undefined;
    return {
      '@context': ['https://www.w3.org/ns/did/v1'],
      id: world.me,
      alsoKnownAs: [`at://${me().handle}`],
      verificationMethod: [
        {
          id: `${world.me}#atproto`,
          type: 'Multikey',
          controller: world.me,
          publicKeyMultibase: 'zQ3shfakefakefakefakefakefakefakefakefake',
        },
      ],
      service: [
        {
          id: '#atproto_pds',
          type: 'AtprotoPersonalDataServer',
          serviceEndpoint: options.pdsOrigin,
        },
      ],
    };
  }

  function sessionInfo() {
    const doc = didDoc();
    return {
      did: world.me,
      handle: me().handle,
      email: 'demo@example.test',
      emailConfirmed: true,
      emailAuthFactor: false,
      active: true,
      ...(doc && { didDoc: doc }),
    };
  }

  function tokens() {
    const base = { sub: world.me, aud: PDS_DID, iat: NOW_SECONDS, exp: NOW_SECONDS + TEN_YEARS };
    return {
      accessJwt: jwt({ scope: 'com.atproto.access', ...base }, 'at+jwt'),
      refreshJwt: jwt(
        { scope: 'com.atproto.refresh', ...base, jti: rkeyFor('refresh-token') },
        'refresh+jwt'
      ),
    };
  }

  function createSession(body) {
    const id = String(body?.identifier ?? '').toLowerCase();
    if (id !== me().handle && id !== world.me && id !== 'demo@example.test') {
      throw new XrpcError(401, 'AuthenticationRequired', 'Invalid identifier or password');
    }
    return ok({ ...tokens(), ...sessionInfo() });
  }

  // ----- reads -----

  function preferences() {
    return ok({
      preferences: [
        { $type: 'app.bsky.actor.defs#adultContentPref', enabled: false },
        {
          $type: 'app.bsky.actor.defs#savedFeedsPrefV2',
          items: [
            ...(world.customFeed
              ? [
                  {
                    id: rkeyFor('saved-feed:custom'),
                    type: 'feed',
                    value: world.customFeed.uri,
                    pinned: true,
                  },
                ]
              : []),
            {
              id: rkeyFor('saved-feed:following'),
              type: 'timeline',
              value: 'following',
              pinned: true,
            },
          ],
        },
        {
          $type: 'app.bsky.actor.defs#feedViewPref',
          feed: 'home',
          hideReplies: false,
          hideRepliesByUnfollowed: false,
          hideRepliesByLikeCount: 0,
        },
        { $type: 'app.bsky.actor.defs#threadViewPref', lab_treeViewEnabled: false },
        { $type: 'app.bsky.actor.defs#personalDetailsPref', birthDate: '1990-01-01T00:00:00.000Z' },
        {
          $type: 'app.bsky.actor.defs#declaredAgePref',
          isOverAge13: true,
          isOverAge16: true,
          isOverAge18: true,
        },
        JSON.parse(JSON.stringify(appStatePref)),
      ],
    });
  }

  function putPreferences(body) {
    const written = body?.preferences?.find((p) => p?.$type === APP_STATE_PREF);
    if (written) appStatePref = JSON.parse(JSON.stringify(written));
    return ok({});
  }

  function accountDid(ref) {
    try {
      return world.resolve(ref);
    } catch {
      throw bad('Profile not found');
    }
  }

  function getProfile(params) {
    return ok(profileViewDetailed(world, accountDid(first(params.actor))));
  }

  /** The items of a repeated parameter; refused if there are more than the real API takes. */
  function lookups(params, name) {
    const items = many(params[name]);
    if (items.length > MAX_LOOKUPS) {
      throw bad(`${name} takes at most ${MAX_LOOKUPS} items, got ${items.length}`);
    }
    return items;
  }

  function getProfiles(params) {
    const profiles = [];
    for (const ref of lookups(params, 'actors')) {
      try {
        profiles.push(profileViewDetailed(world, world.resolve(ref)));
      } catch {
        // Unknown accounts are left out, as the real API does.
      }
    }
    return ok({ profiles });
  }

  function searchActorsTypeahead(params) {
    const q = String(first(params.q ?? params.term) ?? '').toLowerCase();
    const matches = [...world.accounts.values()]
      .filter(
        (a) =>
          q && (a.handle.toLowerCase().startsWith(q) || a.displayName.toLowerCase().includes(q))
      )
      .slice(0, pageSize(params, 8));
    return ok({ actors: matches.map((a) => profileViewBasic(world, a.did)) });
  }

  const entryKey = (entry) =>
    typeof entry === 'string' ? entry : `repost:${entry.by}:${entry.repostOf}`;
  const entryTime = (entry) =>
    typeof entry === 'string' ? world.posts.get(entry).createdAt : entry.at;

  function feedPage(entries, params) {
    const { slice, cursor } = paginate(entries, params, {
      keyOf: entryKey,
      timeOf: entryTime,
    });
    return { cursor, feed: slice.map((entry) => feedViewPost(world, entry)) };
  }

  function getTimeline(params) {
    return ok(feedPage(world.timeline, params));
  }

  /** The custom feed's generator view (world.customFeed). */
  function generatorView() {
    const feed = world.customFeed;
    return {
      uri: feed.uri,
      cid: cidFor(feed.uri),
      did: 'did:web:feeds.fake.test',
      creator: {
        ...profileViewBasic(world, feed.creatorDid),
        $type: 'app.bsky.actor.defs#profileView',
      },
      displayName: feed.displayName,
      description: 'Every post from the accounts you follow.',
      likeCount: 0,
      viewer: {},
      indexedAt: world.accounts.get(feed.creatorDid).createdAt,
    };
  }

  /** A trending topic's feed's generator view, or undefined. Its creator is no account here. */
  function topicGeneratorView(uri) {
    if (!world.servesTopics || !uri?.startsWith(TOPIC_FEED_PREFIX)) return undefined;
    const id = uri.slice(TOPIC_FEED_PREFIX.length);
    if (!world.topicFeeds.has(id)) return undefined;
    const trend = world.trends.find((t) => t.id === id);
    return {
      uri,
      cid: cidFor(uri),
      did: 'did:web:feeds.fake.test',
      creator: {
        $type: 'app.bsky.actor.defs#profileView',
        did: TRENDING_DID,
        handle: 'trending.test',
        displayName: 'Trending',
        viewer: { muted: false, blockedBy: false },
        labels: [],
      },
      displayName: trend?.name ?? id,
      description: trend?.description ?? '',
      likeCount: 0,
      viewer: {},
      indexedAt: WALKTHROUGH_NOW,
    };
  }

  /** The view of a feed the world has, or undefined. */
  function feedView(uri) {
    return world.customFeed?.uri === uri ? generatorView() : topicGeneratorView(uri);
  }

  function getFeedGenerators(params) {
    return ok({ feeds: many(params.feeds).map(feedView).filter(Boolean) });
  }

  function getFeedGenerator(params) {
    const view = feedView(first(params.feed));
    if (!view) throw bad(`Feed not found: ${first(params.feed)}`, 'UnknownFeed');
    return ok({ view, isOnline: true, isValid: true });
  }

  /** The user's saved posts (world.bookmarks). */
  function getBookmarks(params) {
    const createdAt = (uri) => world.posts.get(uri).createdAt;
    const { slice, cursor } = paginate(
      world.bookmarks.filter((uri) => world.posts.has(uri)),
      params,
      { keyOf: (uri) => uri, timeOf: createdAt, fallback: 50 }
    );
    return ok({
      cursor,
      bookmarks: slice.map((uri) => ({
        subject: { uri, cid: world.posts.get(uri).cid },
        createdAt: createdAt(uri),
        item: postView(world, uri),
      })),
    });
  }

  /** A trend as getTrends lists it; its count and actors come from its feed. */
  function trendView(trend) {
    const uris = (world.topicFeeds.get(trend.id) ?? []).filter((uri) => world.posts.has(uri));
    const authors = [...new Set(uris.map((uri) => world.posts.get(uri).authorDid))];
    return {
      topic: trend.id,
      displayName: trend.name,
      description: trend.description,
      link: `/profile/${TRENDING_DID}/feed/${trend.id}`,
      startedAt: trend.startedAt,
      postCount: uris.length,
      status: trend.status,
      category: trend.category,
      actors: authors.slice(0, 5).map((did) => profileViewBasic(world, did)),
    };
  }

  function getTrends(params) {
    if (!world.servesTopics) return ok(harmlessBody(TRENDS));
    const limit = Number(first(params.limit) ?? DEFAULT_TRENDS);
    if (limit > MAX_TRENDS) {
      throw bad(`Invalid ${TRENDS} params: integer too big (maximum ${MAX_TRENDS}, got ${limit})`);
    }
    return ok({ trends: world.trends.slice(0, limit).map(trendView), recIdStr: '0' });
  }

  function getTopicFeed(params) {
    const uri = first(params.feed);
    const uris = world.topicFeeds.get(uri.slice(TOPIC_FEED_PREFIX.length));
    if (!uris) throw bad(`Feed not found: ${uri}`, 'UnknownFeed');
    const page = feedPage(
      uris.filter((post) => world.posts.has(post)),
      params
    );
    // Left out after paging, as Bluesky does, so a page can be short
    const isHidden = ({ did }) => world.mutes.has(did) || world.blocks.has(did);
    return ok({ ...page, feed: page.feed.filter(({ post }) => !isHidden(post.author)) });
  }

  function getFeed(params) {
    if (world.servesTopics && first(params.feed)?.startsWith(TOPIC_FEED_PREFIX)) {
      return getTopicFeed(params);
    }
    const feed = world.customFeed;
    if (!feed || first(params.feed) !== feed.uri) return ok(harmlessBody('app.bsky.feed.getFeed'));
    const entries = feed.order ? feed.order([...world.timeline]) : world.timeline;
    return ok(feedPage(entries, params));
  }

  function getAuthorFeed(params) {
    const did = accountDid(first(params.actor));
    const filter = first(params.filter) ?? 'posts_with_replies';
    const wanted = {
      posts_no_replies: (p) => !p.reply,
      posts_with_media: (p) => p.embed?.type === 'images',
      posts_and_author_threads: (p) =>
        !p.reply || world.posts.get(p.reply.parent)?.authorDid === did,
    }[filter];
    const entries = [...world.posts.values()]
      .filter((p) => p.authorDid === did && (wanted ? wanted(p) : true))
      .map((p) => p.uri);
    if (filter !== 'posts_with_media') {
      entries.push(...world.timeline.filter((e) => typeof e === 'object' && e.by === did));
    }
    entries.sort((a, b) => Date.parse(entryTime(b)) - Date.parse(entryTime(a)));
    return ok(feedPage(entries, params));
  }

  function getPosts(params) {
    // Unknown posts and those by blocked accounts are left out, as the real API does
    const isShown = (uri) =>
      world.posts.has(uri) && !world.blocks.has(world.posts.get(uri).authorDid);
    const posts = lookups(params, 'uris')
      .filter(isShown)
      .map((uri) => postView(world, uri));
    return ok({ posts });
  }

  /** at://<handle>/coll/rkey (bsky.app builds it from a post page's URL) as at://<did>/coll/rkey. */
  function didFormUri(uri) {
    const match = /^at:\/\/([^/]+)(\/.*)$/.exec(uri ?? '');
    if (!match) return uri;
    try {
      return `at://${world.resolve(match[1])}${match[2]}`;
    } catch {
      return uri;
    }
  }

  function getPostThread(params) {
    const uri = didFormUri(first(params.uri));
    if (!world.posts.has(uri)) throw bad(`Post not found: ${uri}`, 'NotFound');
    const opts = {};
    if (params.depth !== undefined) opts.depth = Number(first(params.depth));
    if (params.parentHeight !== undefined) opts.parentHeight = Number(first(params.parentHeight));
    return ok({ thread: threadView(world, uri, opts) });
  }

  function getPostThreadV2(params) {
    const anchor = didFormUri(first(params.anchor));
    const opts = {};
    if (params.above !== undefined) opts.above = first(params.above) !== 'false';
    if (params.below !== undefined) opts.below = Number(first(params.below));
    if (params.branchingFactor !== undefined) {
      opts.branchingFactor = Number(first(params.branchingFactor));
    }
    if (params.sort !== undefined) opts.sort = first(params.sort);
    const result = threadViewV2(world, anchor, opts);
    if (!result) throw bad(`Post not found: ${anchor}`, 'NotFound');
    return ok(result);
  }

  /** Who reposted a post, newest repost first (profiles only, as the real API answers). */
  function getRepostedBy(params) {
    const uri = didFormUri(first(params.uri));
    if (!world.posts.has(uri)) throw bad(`Post not found: ${uri}`, 'NotFound');
    const reposts = [...(world.reposts.get(uri) ?? [])].sort(
      (a, b) => Date.parse(b.at) - Date.parse(a.at)
    );
    const { slice, cursor } = paginate(reposts, params, {
      keyOf: (r) => r.did,
      timeOf: (r) => r.at,
      fallback: 50,
    });
    return ok({
      uri,
      cid: world.posts.get(uri).cid,
      ...(cursor && { cursor }),
      repostedBy: slice.map((r) => ({
        ...profileViewBasic(world, r.did),
        $type: 'app.bsky.actor.defs#profileView',
        description: world.accounts.get(r.did).description,
        indexedAt: world.accounts.get(r.did).createdAt,
      })),
    });
  }

  /** The posts that quote a post (quote or record-with-media embeds), newest first. */
  function getQuotes(params) {
    const uri = didFormUri(first(params.uri));
    if (!world.posts.has(uri)) throw bad(`Post not found: ${uri}`, 'NotFound');
    const quotes = [...world.posts.values()]
      .filter((p) => showsQuote(p) && p.embed.uri === uri)
      .sort(newestFirst);
    const { slice, cursor } = paginate(quotes, params, {
      keyOf: (p) => p.uri,
      timeOf: (p) => p.createdAt,
      fallback: 50,
    });
    return ok({
      uri,
      cid: world.posts.get(uri).cid,
      ...(cursor && { cursor }),
      posts: slice.map((p) => postView(world, p.uri)),
    });
  }

  /** A test of whether a post matches all filters a search gives. */
  function searchMatcher(params) {
    const quoted = many(params.embeddedAtUris);
    const pages = many(params.urls).map(searchedPage);
    if (pages.includes(undefined)) throw bad('urls must be http or https URLs');
    const root = first(params.threadRootUri);
    return (post) =>
      (quoted.length === 0 || (showsQuote(post) && quoted.includes(post.embed.uri))) &&
      (pages.length === 0 || linksOf(post).some((link) => pages.includes(searchedPage(link)))) &&
      (!root || post.reply?.root === root);
  }

  /**
   * Posts that match a search's filters, newest first whatever the `sort`. Those by muted or
   * blocked accounts are among them. Their `viewer` says so with a login; without one nothing has
   * a `viewer`, and only the first page can be read, not at `public.api.bsky.app`.
   */
  function searchPosts(params, { auth, host }) {
    if (!auth && (host === PUBLIC_API_HOST || params.cursor !== undefined)) {
      throw new XrpcError(403, 'Forbidden', 'Search needs a login');
    }
    if (!SEARCH_FILTERS.some((name) => many(params[name]).length > 0)) {
      throw bad('A query or at least one filter is required');
    }
    // Bluesky refuses it with the first two; the script must never send it
    if (params.since !== undefined) throw bad('since cannot be combined with these filters');
    const found = [...world.posts.values()].filter(searchMatcher(params)).sort(newestFirst);
    const { slice, cursor } = paginate(found, params, {
      keyOf: (p) => p.uri,
      timeOf: (p) => p.createdAt,
      fallback: 25,
    });
    const views = slice.map((p) => postView(world, p.uri));
    const withoutViewer = (key, value) => (key === 'viewer' ? undefined : value);
    return ok({
      ...(cursor && { cursor }),
      hitsTotal: found.length,
      posts: auth ? views : JSON.parse(JSON.stringify(views, withoutViewer)),
    });
  }

  function getFollows(params) {
    const did = accountDid(first(params.actor));
    const followed = did === world.me ? [...world.follows] : [];
    const { slice, cursor } = paginate(followed, params, {
      keyOf: (d) => d,
      timeOf: (d) => world.accounts.get(d).createdAt,
      fallback: 50,
    });
    return ok({
      subject: profileViewDetailed(world, did),
      follows: slice.map((d) => profileViewDetailed(world, d)),
      cursor,
    });
  }

  function resolveHandle(params) {
    const handle = first(params.handle);
    try {
      return ok({ did: world.resolve(handle) });
    } catch {
      throw bad('Unable to resolve handle');
    }
  }

  function getRecord(params) {
    const collection = first(params.collection);
    if (collection !== 'chat.bsky.actor.declaration') {
      throw bad('Could not locate record', 'RecordNotFound');
    }
    const repo = first(params.repo);
    const uri = `at://${repo}/${collection}/self`;
    return ok({
      uri,
      cid: cidFor(uri),
      value: { $type: collection, allowIncoming: 'none' },
    });
  }

  // ----- lists -----

  function listView(list) {
    return {
      uri: list.uri,
      cid: list.cid,
      creator: profileViewBasic(world, list.creator),
      name: list.name,
      purpose: list.purpose,
      description: list.description,
      indexedAt: list.createdAt,
      listItemCount: list.items.length,
      labels: [],
      viewer: { muted: false },
    };
  }

  function getLists(params) {
    const did = accountDid(first(params.actor));
    const lists = [...world.lists.values()].filter((l) => l.creator === did);
    const { slice, cursor } = paginate(lists, params, {
      keyOf: (l) => l.uri,
      timeOf: (l) => l.createdAt,
      fallback: 50,
    });
    return ok({ lists: slice.map(listView), cursor });
  }

  function getList(params) {
    const list = world.lists.get(first(params.list));
    if (!list) throw bad('List not found');
    const { slice, cursor } = paginate(list.items, params, {
      keyOf: (item) => item.uri,
      timeOf: () => list.createdAt,
      fallback: 50,
    });
    return ok({
      list: listView(list),
      items: slice.map((item) => ({
        uri: item.uri,
        subject: profileViewDetailed(world, item.did),
      })),
      cursor,
    });
  }

  // ----- notifications -----

  /**
   * `world.notifications` entries: `{uri, author, reason, reasonSubject?, record?, indexedAt,
   * isRead?, cid?}` where `author` is a DID or handle and `reason` is a lexicon reason such as
   * `like`, `repost`, `reply` or `follow`.
   */
  function sortedNotifications() {
    return [...world.notifications].sort(
      (a, b) => Date.parse(b.indexedAt) - Date.parse(a.indexedAt)
    );
  }

  function defaultRecord(n) {
    const createdAt = n.indexedAt;
    const subject = world.posts.has(n.reasonSubject)
      ? { uri: n.reasonSubject, cid: world.posts.get(n.reasonSubject).cid }
      : { uri: n.reasonSubject ?? '', cid: cidFor(n.reasonSubject ?? n.uri) };
    if (n.reason === 'like') return { $type: LIKE, subject, createdAt };
    if (n.reason === 'repost') return { $type: REPOST, subject, createdAt };
    if (n.reason === 'follow')
      return { $type: FOLLOW, subject: world.resolve(world.me), createdAt };
    if (world.posts.has(n.uri)) return postView(world, n.uri).record;
    return { $type: POST, text: '', createdAt };
  }

  function notificationView(n) {
    const view = {
      uri: n.uri,
      cid: n.cid ?? cidFor(n.uri),
      author: profileView(world, world.resolve(n.author)),
      reason: n.reason,
      record: n.record ?? defaultRecord(n),
      isRead: Boolean(n.isRead),
      indexedAt: n.indexedAt,
      labels: [],
    };
    if (n.reasonSubject) view.reasonSubject = n.reasonSubject;
    return view;
  }

  function listNotifications(params) {
    // One value comes as it is, several as an array
    const reasons = params.reasons && [params.reasons].flat();
    const listed = sortedNotifications().filter((n) => !reasons || reasons.includes(n.reason));
    const { slice, cursor } = paginate(listed, params, {
      keyOf: (n) => n.uri,
      timeOf: (n) => n.indexedAt,
      fallback: 50,
    });
    return ok({
      notifications: slice.map(notificationView),
      cursor,
      ...(seenAt && { seenAt }),
    });
  }

  function getUnreadCount() {
    return ok({ count: world.notifications.filter((n) => !n.isRead).length });
  }

  function updateSeen(body) {
    if (Number.isNaN(Date.parse(body?.seenAt))) throw bad('seenAt must be a valid datetime');
    seenAt = body.seenAt;
    // Only what is older, as bsky.app's source says of the real one
    for (const n of world.notifications) {
      if (Date.parse(n.indexedAt) < Date.parse(seenAt)) n.isRead = true;
    }
    return ok({});
  }

  function getGroupedNotifications(params) {
    const groups = new Map();
    for (const n of sortedNotifications()) {
      const actor = world.resolve(n.author);
      const aggregates = n.reason === 'like' || n.reason === 'repost' || n.reason === 'follow';
      const id = aggregates ? `${n.reason}:${n.reasonSubject ?? ''}` : n.uri;
      const existing = groups.get(id);
      if (existing) {
        existing.kind.items.push({ actor });
        existing.count += 1;
        existing.isRead = existing.isRead && Boolean(n.isRead);
        continue;
      }
      let kind;
      if (n.reason === 'like') kind = { items: [{ actor }], post: n.reasonSubject };
      else if (n.reason === 'repost') kind = { items: [{ actor }], post: n.reasonSubject };
      else if (n.reason === 'follow') kind = { items: [{ actor }] };
      else kind = { parent: n.reasonSubject ?? n.uri, post: n.uri };
      const type = { like: 'likeGroup', repost: 'repostGroup', follow: 'followGroup' }[n.reason];
      kind = { $type: `${NOTIFICATION_NS}#${type ?? 'replyNotification'}`, ...kind };
      groups.set(id, {
        $type: `${NOTIFICATION_NS}#group`,
        id,
        kind,
        count: 1,
        indexedAt: n.indexedAt,
        isRead: Boolean(n.isRead),
      });
    }
    const { slice, cursor } = paginate([...groups.values()], params, {
      keyOf: (g) => g.id,
      timeOf: (g) => g.indexedAt,
    });
    const actors = new Set();
    const posts = new Set();
    for (const group of slice) {
      for (const item of group.kind.items ?? []) actors.add(item.actor);
      for (const uri of [group.kind.post, group.kind.parent]) {
        if (world.posts.has(uri)) posts.add(uri);
      }
    }
    for (const uri of posts) actors.add(world.posts.get(uri).authorDid);
    return ok({
      groups: slice,
      relatedViews: [
        ...[...actors].map((did) => profileViewBasic(world, did)),
        ...[...posts].map((uri) => postView(world, uri)),
      ],
      cursor,
      seenAt: seenAt ?? now(),
    });
  }

  // ----- writes -----

  function commit(createdAt) {
    return { cid: cidFor(`commit:${createdAt}`), rev: tidFor(tick, createdAt) };
  }

  function subjectPost(record) {
    return world.posts.get(record?.subject?.uri);
  }

  function embedFromRecord(embed) {
    if (embed?.$type === 'app.bsky.embed.images') {
      return {
        type: 'images',
        images: embed.images.map((image) => {
          const link = image.image?.ref?.$link;
          return {
            key: blobs.get(link) ?? link ?? 'upload',
            alt: image.alt ?? '',
            width: image.aspectRatio?.width ?? 1000,
            height: image.aspectRatio?.height ?? 1000,
          };
        }),
      };
    }
    if (embed?.$type === 'app.bsky.embed.external') {
      const { uri, title, description, thumb } = embed.external;
      const link = thumb?.ref?.$link;
      // A card's uploaded thumbnail is the card's own image, re-encoded by the client; the fake
      // can't decode the upload, so it shows the image cardyb served for that link.
      const cardImage = world.linkCards.get(uri)?.imageKey;
      return {
        type: 'external',
        uri,
        title,
        description,
        ...(link && { thumbKey: cardImage ?? blobs.get(link) ?? link }),
      };
    }
    if (embed?.$type === 'app.bsky.embed.record' && world.posts.has(embed.record?.uri)) {
      return { type: 'quote', uri: embed.record.uri };
    }
    // recordWithMedia and anything else the world can't represent is dropped.
    return undefined;
  }

  function createPost(rkey, record, createdAt) {
    let reply;
    if (record.reply) {
      const parent = world.posts.get(record.reply.parent?.uri);
      if (!parent) throw bad('Unable to find the post being replied to');
      reply = { root: parent.reply?.root ?? parent.uri, parent: parent.uri };
      parent.replyCount += 1;
    }
    const uri = `at://${world.me}/${POST}/${rkey ?? tidFor(world.seq++, createdAt)}`;
    const embed = embedFromRecord(record.embed);
    if (embed?.type === 'quote') world.posts.get(embed.uri).quoteCount += 1;
    const post = {
      uri,
      cid: cidFor(uri),
      authorDid: world.me,
      text: record.text ?? '',
      createdAt,
      likeCount: 0,
      repostCount: 0,
      replyCount: 0,
      quoteCount: 0,
      viewer: {},
    };
    if (record.facets) post.facets = record.facets;
    if (reply) post.reply = reply;
    if (embed) post.embed = embed;
    world.posts.set(uri, post);
    world.timeline.push(uri);
    world.sortTimeline();
    return { uri, cid: post.cid };
  }

  function createInRepo(collection, rkey, record) {
    const createdAt = now();
    if (collection === POST) return createPost(rkey, record, createdAt);
    const subject = subjectPost(record);
    if (collection === LIKE || collection === REPOST) {
      const key = collection === LIKE ? 'like' : 'repost';
      const id =
        rkey ??
        (collection === LIKE
          ? rkeyFor(`${collection}:${record.subject?.uri}`)
          : rkeyFor(`repost:${world.me}:${record.subject?.uri}`));
      const uri = `at://${world.me}/${collection}/${id}`;
      if (subject && !subject.viewer[key]) {
        subject.viewer[key] = uri;
        subject[`${key}Count`] += 1;
        if (collection === REPOST) {
          world.timeline.push({ repostOf: subject.uri, by: world.me, at: createdAt });
          world.sortTimeline();
          world.recordRepost(subject.uri, world.me, createdAt);
        }
      }
      return { uri, cid: cidFor(uri) };
    }
    if (collection === FOLLOW) {
      const did = record.subject;
      const uri = `at://${world.me}/${FOLLOW}/${rkey ?? rkeyFor(`follow:${did}`)}`;
      const account = world.accounts.get(did);
      if (account && !world.follows.has(did)) {
        world.follows.add(did);
        account.followersCount += 1;
      }
      return { uri, cid: cidFor(uri) };
    }
    const uri = `at://${world.me}/${collection}/${rkey ?? rkeyFor(`${collection}:${createdAt}`)}`;
    const cid = cidFor(uri);
    if (collection === LIST) {
      world.lists.set(uri, {
        uri,
        cid,
        creator: world.me,
        name: record.name ?? '',
        description: record.description ?? '',
        purpose: record.purpose ?? 'app.bsky.graph.defs#curatelist',
        createdAt,
        items: [],
      });
    } else if (collection === LIST_ITEM) {
      world.lists.get(record.list)?.items.push({ uri, did: record.subject });
    }
    return { uri, cid };
  }

  function deleteInRepo(collection, rkey) {
    const uri = `at://${world.me}/${collection}/${rkey}`;
    if (collection === LIKE || collection === REPOST) {
      const key = collection === LIKE ? 'like' : 'repost';
      for (const post of world.posts.values()) {
        const flag = post.viewer[key];
        // A seeded `true` flag means the URI views.mjs derives from the post.
        const derived = `at://${world.me}/${collection}/${rkeyFor(`${collection}:${post.uri}`)}`;
        if (flag !== uri && !(flag === true && derived === uri)) continue;
        delete post.viewer[key];
        post[`${key}Count`] = Math.max(0, post[`${key}Count`] - 1);
        if (collection === REPOST) {
          world.timeline = world.timeline.filter(
            (e) => !(typeof e === 'object' && e.by === world.me && e.repostOf === post.uri)
          );
          world.forgetRepost(post.uri, world.me);
        }
      }
    } else if (collection === FOLLOW) {
      for (const did of world.follows) {
        if (rkeyFor(`follow:${did}`) !== rkey) continue;
        world.follows.delete(did);
        const account = world.accounts.get(did);
        account.followersCount = Math.max(0, account.followersCount - 1);
      }
    } else if (collection === LIST_ITEM) {
      for (const list of world.lists.values()) {
        list.items = list.items.filter((item) => item.uri !== uri);
      }
    } else if (collection === LIST) {
      world.lists.delete(uri);
    } else if (collection === POST) {
      const post = world.posts.get(uri);
      if (post) {
        world.posts.delete(uri);
        world.timeline = world.timeline.filter(
          (e) => (typeof e === 'string' ? e : e.repostOf) !== uri
        );
        const parent = world.posts.get(post.reply?.parent);
        if (parent) parent.replyCount = Math.max(0, parent.replyCount - 1);
      }
    }
  }

  function createRecord(body) {
    const { uri, cid } = createInRepo(body.collection, body.rkey, body.record ?? {});
    return ok({ uri, cid, commit: commit(now()), validationStatus: 'valid' });
  }

  function deleteRecord(body) {
    deleteInRepo(body.collection, body.rkey);
    return ok({ commit: commit(now()) });
  }

  function applyWrites(body) {
    const results = [];
    for (const write of body.writes ?? []) {
      const type = write.$type ?? '';
      if (type.endsWith('#delete')) {
        deleteInRepo(write.collection, write.rkey);
        results.push({ $type: 'com.atproto.repo.applyWrites#deleteResult' });
      } else if (type.endsWith('#update')) {
        const uri = `at://${world.me}/${write.collection}/${write.rkey}`;
        results.push({
          $type: 'com.atproto.repo.applyWrites#updateResult',
          uri,
          cid: cidFor(uri),
          validationStatus: 'valid',
        });
      } else {
        const { uri, cid } = createInRepo(write.collection, write.rkey, write.value ?? {});
        results.push({
          $type: 'com.atproto.repo.applyWrites#createResult',
          uri,
          cid,
          validationStatus: 'valid',
        });
      }
    }
    return ok({ commit: commit(now()), results });
  }

  function uploadBlob(body, contentType) {
    const key = `upload-${++uploads}`;
    const link = blobCidFor(key);
    blobs.set(link, key);
    const size = typeof body === 'string' ? Buffer.byteLength(body) : (body?.byteLength ?? 0);
    return ok({
      blob: {
        $type: 'blob',
        ref: { $link: link },
        mimeType: contentType ?? 'image/jpeg',
        size,
      },
    });
  }

  // ----- dispatch -----

  const handlers = {
    'com.atproto.server.createSession': ({ body }) => createSession(body),
    'com.atproto.server.getSession': () => ok(sessionInfo()),
    'com.atproto.server.refreshSession': () => ok({ ...tokens(), ...sessionInfo() }),
    'com.atproto.server.describeServer': () =>
      ok({
        availableUserDomains: ['.test'],
        did: PDS_DID,
        inviteCodeRequired: false,
        phoneVerificationRequired: false,
        links: {
          privacyPolicy: 'https://example.test/privacy',
          termsOfService: 'https://example.test/terms',
        },
      }),
    'com.atproto.identity.resolveHandle': ({ params }) => resolveHandle(params),
    'com.atproto.repo.getRecord': ({ params }) => getRecord(params),
    'com.atproto.repo.createRecord': ({ body }) => createRecord(body),
    'com.atproto.repo.deleteRecord': ({ body }) => deleteRecord(body),
    'com.atproto.repo.applyWrites': ({ body }) => applyWrites(body),
    'com.atproto.repo.uploadBlob': ({ body, contentType }) => uploadBlob(body, contentType),
    'app.bsky.actor.getPreferences': () => preferences(),
    'app.bsky.actor.putPreferences': ({ body }) => putPreferences(body),
    'app.bsky.actor.getProfile': ({ params }) => getProfile(params),
    'app.bsky.actor.getProfiles': ({ params }) => getProfiles(params),
    'app.bsky.actor.searchActorsTypeahead': ({ params }) => searchActorsTypeahead(params),
    'app.bsky.bookmark.getBookmarks': ({ params }) => getBookmarks(params),
    'app.bsky.feed.getTimeline': ({ params }) => getTimeline(params),
    'app.bsky.feed.getAuthorFeed': ({ params }) => getAuthorFeed(params),
    'app.bsky.feed.getPosts': ({ params }) => getPosts(params),
    'app.bsky.feed.getFeedGenerators': ({ params }) => getFeedGenerators(params),
    'app.bsky.feed.getFeedGenerator': ({ params }) => getFeedGenerator(params),
    'app.bsky.feed.getFeed': ({ params }) => getFeed(params),
    'app.bsky.feed.getPostThread': ({ params }) => getPostThread(params),
    'app.bsky.feed.getRepostedBy': ({ params }) => getRepostedBy(params),
    'app.bsky.feed.getQuotes': ({ params }) => getQuotes(params),
    [SEARCH]: ({ params, auth, host }) => searchPosts(params, { auth, host }),
    'app.bsky.unspecced.getPostThreadV2': ({ params }) => getPostThreadV2(params),
    [TRENDS]: ({ params }) => getTrends(params),
    'app.bsky.graph.getFollows': ({ params }) => getFollows(params),
    'app.bsky.graph.getLists': ({ params }) => getLists(params),
    'app.bsky.graph.getList': ({ params }) => getList(params),
    'app.bsky.notification.listNotifications': ({ params }) => listNotifications(params),
    'app.bsky.notification.getGroupedNotifications': ({ params }) =>
      getGroupedNotifications(params),
    'app.bsky.notification.getUnreadCount': () => getUnreadCount(),
    'app.bsky.notification.updateSeen': ({ body }) => updateSeen(body),
  };

  function handle(request) {
    const { nsid } = request;
    const handler = Object.hasOwn(handlers, nsid) ? handlers[nsid] : undefined;
    try {
      if (handler) {
        return handler({
          params: request.params ?? {},
          body: request.body,
          contentType: request.contentType,
          auth: request.auth,
          host: request.host,
        });
      }
    } catch (error) {
      if (error instanceof XrpcError) {
        return { status: error.status, json: { error: error.error, message: error.message } };
      }
      throw error;
    }
    if (HARMLESS.has(nsid)) return ok(harmlessBody(nsid));
    if (!unknown.includes(nsid)) unknown.push(nsid);
    return {
      status: 501,
      json: { error: 'MethodNotImplemented', message: `The fake Bluesky does not know ${nsid}` },
    };
  }

  return { handle, unknown };
}
