/* global TextDecoder */
// Pure helpers for telling which trending topics a post belongs to, and why: what a post refers
// to, an index of what the topics' listed posts refer to, and matching one against the other.

/** How many accounts' listed posts must share a quote or a link before it stands for their topic. */
const MIN_SHARING_ACCOUNTS = 3;
/** A post that links to more pages than this is a list of links, not about the topic. */
const MAX_LINKED_PAGES = 3;
const POST_URI = /^at:\/\/[^/]+\/app\.bsky\.feed\.post\/[^/]+$/;
/** Link text that is an address, also one without its scheme or shortened with an ellipsis. */
const ADDRESS_TEXT =
  /^(?:https?:\/\/)?(?:[\p{L}\p{N}_-]+\.)+\p{L}[\p{L}\p{N}-]+(?:(?:[/:?#…]|\.{3})\S*)?$/iu;
const LINK_FEATURE = 'app.bsky.richtext.facet#link';
/** Hosts of GIFs, which people share whatever the topic. */
const GIF_HOSTS = ['tenor.com', 'klipy.com', 'giphy.com'];
const YOUTUBE_HOSTS = ['youtube.com', 'm.youtube.com'];
/** A YouTube path with a video's id; the two names left out are players for something else. */
const YOUTUBE_VIDEO_PATH = /^\/(?:shorts|live|embed)\/(?!(?:videoseries|live_stream)$)([^/]+)$/;
/** Query parameters that say how a link was shared, not which page it is, in lower case. */
const SHARING_PARAMS = new Set(
  (
    'fbclid gclid mc_cid mc_eid igshid si smid smtyp ref ref_src ref_url referringsource ' +
    'share shared st reflink unlocked_article_code gift giftcopy taid cmpid cmp partner ' +
    'guccounter mibextid ocid xtor googsrc'
  ).split(' ')
);
const TWITTER_HOSTS = ['x.com', 'twitter.com', 'mobile.twitter.com'];
/** The archived address in a web.archive.org path, after the time it was saved, if given. */
const ARCHIVED_ADDRESS = /^\/web\/(?:\d[^/]*\/)?(.+)$/;
/** File names of scripts, which show different pages for different queries. */
const SCRIPT_NAME = /\.(?:php|cgi|aspx?|jsp)$/i;
/** Pages of an account, as host and path, rather than something it posted. */
const PROFILE_PAGES = [
  /^youtube\.com\/(?:(?:c|channel|user)\/)?[^/]+(?:\/(?:videos|featured|shorts|streams|playlists|community|about))?$/,
  /^music\.youtube\.com\/channel\/[^/]+$/,
  /^patreon\.com\/(?:cw?\/)?[^/]+(?:\/posts)?$/,
  /^(?:x|twitter|instagram|facebook|ko-fi)\.com\/[^/]+$/,
  /^facebook\.com\/people\/[^/]+\/[^/]+$/,
  /^(?:tiktok\.com|threads\.(?:net|com)|substack\.com)\/@[^/]+$/,
  /^bsky\.app\/profile\/[^/]+$/,
  /^linktr\.ee\/[^/]+$/,
];
/** Pages that look like a profile's, with the parameters of which one must name what they show. */
const PAGES_BY_PARAM = [
  {
    page: /^facebook\.com\/(?:watch|(?:photo|video|story|permalink)(?:\.php)?)$/,
    params: ['v', 'fbid', 'story_fbid', 'id'],
  },
  { page: /^youtube\.com\/playlist$/, params: ['list'] },
];

const stringOrNull = (value) => (typeof value === 'string' && value ? value : null);
const arrayOrEmpty = (value) => (Array.isArray(value) ? value : []);

/** An embed's type. Views have the same shape as records here, so `#view` is left out. */
function embedType(embed) {
  return typeof embed?.$type === 'string' ? embed.$type.replace(/#view$/, '') : '';
}

/** The URI of the post an embed quotes; embedded feeds, lists and starter packs give null. */
function quoteIn(embed) {
  const type = embedType(embed);
  let uri = null;
  if (type === 'app.bsky.embed.record') uri = embed.record?.uri;
  if (type === 'app.bsky.embed.recordWithMedia') uri = embed.record?.record?.uri;
  return typeof uri === 'string' && POST_URI.test(uri) ? uri : null;
}

/** The URL of an embed's link card. */
function cardIn(embed) {
  const media = embedType(embed) === 'app.bsky.embed.recordWithMedia' ? embed.media : embed;
  return embedType(media) === 'app.bsky.embed.external' ? stringOrNull(media.external?.uri) : null;
}

/** The links among a facet's features. */
function linkFeatures(facet) {
  return arrayOrEmpty(facet?.features).filter((feature) => feature?.$type === LINK_FEATURE);
}

/** The URLs a post links to, as it gives them: its link card's, then those in its text. */
function linksIn(postView) {
  const record = postView?.record;
  const card = cardIn(record?.embed) ?? cardIn(postView?.embed);
  const inText = arrayOrEmpty(record?.facets).flatMap(linkFeatures);
  return [card, ...inText.map((feature) => feature.uri)];
}

/** The id of the video a YouTube link plays, or null. `path` has no trailing slash. */
function youtubeVideoId(host, path, params) {
  if (host === 'youtu.be') return path.split('/')[1] || null;
  if (!YOUTUBE_HOSTS.includes(host)) return null;
  if (path === '/watch') return params.get('v') || null;
  return path.match(YOUTUBE_VIDEO_PATH)?.[1] ?? null;
}

/** Whether a path's last part says which article it is: a title of 3 or more words, or a number. */
function identifiesArticle(path) {
  const name = path.split('/').pop();
  const title = name.replace(/\.[a-z0-9]+$/i, '');
  const wordCount = title.split(/[-_]+/).filter(Boolean).length;
  const hasNumber = /\d{6}/.test(title);
  // A script's name can be long, or have a number, without being a title: 3 words and the number
  if (SCRIPT_NAME.test(name)) return hasNumber && wordCount >= 4;
  return wordCount >= 3 || hasNumber;
}

/** Whether a query parameter says how a link was shared, not which page it is. */
function isSharingParam(host, name, value) {
  const lower = name.toLowerCase();
  if (SHARING_PARAMS.has(lower) || /^(?:utm|at)_/.test(lower)) return true;
  // These can also be a search, or the id of what the page shows
  if (lower === 's') return TWITTER_HOSTS.includes(host);
  if (lower === 'source') return !/^\d+$/.test(value);
  return lower === 'cid' && !/\d/.test(value);
}

/** The part of a query that can tell pages apart, sorted by name, with its `?`; '' if none. */
function distinguishingQuery(url, host) {
  const { searchParams } = new URL(url);
  const kept = [...searchParams].filter(([name, value]) => !isSharingParam(host, name, value));
  for (const name of [...searchParams.keys()]) searchParams.delete(name);
  for (const [name, value] of kept) searchParams.append(name, value);
  searchParams.sort();
  return kept.length > 0 ? `?${searchParams}` : '';
}

/** Whether a page is an account's own page, not something it posted. */
function isProfilePage(host, path, searchParams) {
  const page = host.replace(/^(?:m|mobile)\./, '') + path;
  const byParam = PAGES_BY_PARAM.find((entry) => entry.page.test(page));
  if (byParam) return !byParam.params.some((name) => searchParams.get(name));
  return PROFILE_PAGES.some((pattern) => pattern.test(page));
}

/** The address a web.archive.org page is a copy of, or null. */
function archivedAddress({ host, pathname, search }) {
  const address = host === 'web.archive.org' && pathname.match(ARCHIVED_ADDRESS)?.[1];
  if (!address) return null;
  return (/^https?:/i.test(address) ? address : `http://${address}`) + search;
}

/**
 * A link in the form links are compared in: host, path and what matters of the query, or a
 * YouTube video's id. A page on web.archive.org gives the same as the page it is a copy of.
 * @param {string} url
 * @returns {string|null} null if sharing it says nothing about the topic (a home page,
 *   a profile or a GIF), or it isn't a web page
 */
export function normalizeLink(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return null;
  const original = archivedAddress(parsed);
  if (original) return normalizeLink(original);
  const host = parsed.host.replace(/^www\./, '');
  if (GIF_HOSTS.some((gifHost) => host === gifHost || host.endsWith(`.${gifHost}`))) return null;
  const path = parsed.pathname.replace(/\/+$/, '');
  const videoId = youtubeVideoId(host, path, parsed.searchParams);
  if (videoId) return `youtube.com/watch?v=${videoId}`;
  // Without a video, these say nothing
  if (YOUTUBE_HOSTS.includes(host) && ['/watch', '/shorts'].includes(path)) return null;
  if (isProfilePage(host, path, parsed.searchParams)) return null;
  const query = identifiesArticle(path) ? '' : distinguishingQuery(url, host);
  return path || query ? host + path + query : null;
}

/**
 * What a post refers to. The record is preferred to the view, since it still has the URI of a
 * quoted post that is blocked or deleted.
 * @param {object} postView a PostView, as getFeed and getPosts return it
 * @returns {{uri: string|null, authorDid: string|null, replyRoot: string|null,
 *   replyParent: string|null, quote: string|null, links: string[]}} PostFacts; `links` are
 *   normalized and distinct
 */
export function factsOf(postView) {
  const record = postView?.record;
  const links = linksIn(postView).map(normalizeLink).filter(Boolean);
  return {
    uri: stringOrNull(postView?.uri),
    authorDid: stringOrNull(postView?.author?.did),
    replyRoot: stringOrNull(record?.reply?.root?.uri),
    replyParent: stringOrNull(record?.reply?.parent?.uri),
    quote: quoteIn(record?.embed) ?? quoteIn(postView?.embed),
    links: [...new Set(links)],
  };
}

/** Add a value to the array a map holds for a key. */
function addTo(map, key, value) {
  const values = map.get(key);
  if (values) values.push(value);
  else map.set(key, [value]);
}

/** Add an account to the set of those that shared something. */
function addSharer(sharers, key, did) {
  const accounts = sharers.get(key);
  if (accounts) accounts.add(did);
  else sharers.set(key, new Set([did]));
}

/** What enough accounts share, from the sets of those that shared each thing. */
function sharedKeys(sharers) {
  return [...sharers.keys()].filter((key) => sharers.get(key).size >= MIN_SHARING_ACCOUNTS);
}

/** Add a topic to the entries of what enough accounts share in it. */
function addShared(map, sharers, topic) {
  for (const key of sharedKeys(sharers)) addTo(map, key, topic);
}

/**
 * The addresses of the pages that enough accounts link to. Links are compared by
 * `normalizeLink`, but Bluesky can only be searched for full addresses, so each spelling of a
 * page is given.
 * @param {object[]} postViews a topic's posts
 * @returns {string[]} distinct addresses, those of the pages that most accounts share first
 */
export function sharedUrls(postViews) {
  const sharers = new Map();
  const addresses = new Map();
  for (const postView of postViews) {
    const did = stringOrNull(postView?.author?.did);
    if (!did) continue;
    for (const url of linksIn(postView)) {
      const page = normalizeLink(url);
      if (!page) continue;
      addSharer(sharers, page, did);
      addTo(addresses, page, new URL(url).href);
    }
  }
  const pages = sharedKeys(sharers).sort((a, b) => sharers.get(b).size - sharers.get(a).size);
  return [...new Set(pages.flatMap((page) => addresses.get(page)))];
}

/** Whether a post's text says anything besides the addresses it links to. */
function hasOwnWords(record) {
  const text = new TextEncoder().encode(stringOrNull(record?.text) ?? '');
  const rest = text.slice();
  for (const facet of arrayOrEmpty(record?.facets)) {
    // In UTF-8 bytes
    const { byteStart, byteEnd } = facet?.index ?? {};
    if (!Number.isInteger(byteStart) || !Number.isInteger(byteEnd)) continue;
    if (byteStart < 0 || byteStart >= byteEnd) continue;
    if (linkFeatures(facet).length === 0) continue;
    const linkText = new TextDecoder().decode(text.subarray(byteStart, byteEnd));
    if (ADDRESS_TEXT.test(linkText)) rest.fill(0x20, byteStart, byteEnd);
  }
  const words = new TextDecoder().decode(rest).replace(/https?:\/\/\S+/gi, ' ');
  return /[\p{L}\p{N}]/u.test(words);
}

/**
 * Whether a post found by a search says enough to be listed in a topic: it links to few pages,
 * and one found by its link has words of its own.
 * @param {object} postView a PostView
 * @param {'quote'|'link'|'reply'} via how the post was found
 * @returns {boolean}
 */
export function isWorthListing(postView, via) {
  if (factsOf(postView).links.length > MAX_LINKED_PAGES) return false;
  return via !== 'link' || hasOwnWords(postView?.record);
}

/**
 * Index the collected topics, so that matching a post doesn't scan theirs.
 * @param {object[]} topics CollectedTopic[]
 * @returns {{listed: Map<string, object[]>, urisByRkey: Map<string, string[]>,
 *   quotes: Map<string, object[]>, links: Map<string, object[]>}} TopicIndex: the topics
 *   (`{ topicId, name, description, rank }`) by listed post, and by each quoted post and link that listed
 *   posts by enough accounts share. The rank is null for a topic off the latest trending list.
 */
export function buildTopicIndex(topics) {
  const index = {
    listed: new Map(),
    urisByRkey: new Map(),
    quotes: new Map(),
    links: new Map(),
  };
  const lastListAt = Math.max(...topics.map((topic) => topic.listedAt ?? -Infinity));
  for (const { topicId, name, description, rank, listedAt, posts } of topics) {
    // The rank a topic had when it was last on the list says nothing now. Before the first read of
    // the list no topic has a time, and the ranks are those of the trends already known.
    const isRanked = lastListAt === -Infinity || listedAt === lastListAt;
    const topic = { topicId, name, description, rank: isRanked ? rank : null };
    const quoteSharers = new Map();
    const linkSharers = new Map();
    const postsByUri = new Map(posts.map((post) => [post.uri, post]));
    for (const { uri, quote, links } of postsByUri.values()) {
      const [, , did, , rkey] = uri.split('/');
      if (!index.listed.has(uri)) addTo(index.urisByRkey, rkey, uri);
      addTo(index.listed, uri, topic);
      if (quote) addSharer(quoteSharers, quote, did);
      for (const link of links) addSharer(linkSharers, link, did);
    }
    addShared(index.quotes, quoteSharers, topic);
    addShared(index.links, linkSharers, topic);
  }
  return index;
}

/** Topics that list the post first, then by rank. Topics off the trending list go last. */
function compareTags(a, b) {
  if ((a.reason === 'listed') !== (b.reason === 'listed')) return a.reason === 'listed' ? -1 : 1;
  return (a.rank ?? Number.MAX_VALUE) - (b.rank ?? Number.MAX_VALUE);
}

/**
 * Tags for matches given strongest reason first: each topic once, under its first reason.
 * @param {Array<[string, object[]|undefined]>} matches reasons with the topics they match
 */
function toTags(matches) {
  const tags = new Map();
  for (const [reason, topics] of matches) {
    for (const topic of topics ?? []) {
      if (!tags.has(topic.topicId)) tags.set(topic.topicId, { ...topic, reason });
    }
  }
  return [...tags.values()].sort(compareTags);
}

/** Whether a post is its author's own reply in the thread that `rootFacts` starts. */
function continuesThread(facts, rootFacts) {
  return Boolean(
    rootFacts?.uri &&
    facts.replyRoot === rootFacts.uri &&
    facts.authorDid &&
    facts.authorDid === rootFacts.authorDid
  );
}

/**
 * The topics a post belongs to.
 * @param {object} facts PostFacts
 * @param {object} index TopicIndex
 * @param {{rootFacts?: object}} [options] `rootFacts`: PostFacts of the post's thread root, if
 *   known, for an author continuing their own tagged thread
 * @returns {{topicId: string, name: string, description: string, rank: number,
 *   reason: 'listed'|'thread'|'quote'|'link'|'continues'}[]} Tag[], listed topics first, then by
 *   rank; each topic once, with its strongest reason
 */
export function tagsForFacts(facts, index, { rootFacts } = {}) {
  return toTags([
    ['listed', index.listed.get(facts.uri)],
    ['thread', index.listed.get(facts.replyRoot)],
    ['thread', index.listed.get(facts.replyParent)],
    ['quote', index.listed.get(facts.quote)],
    ['quote', index.quotes.get(facts.quote)],
    ...facts.links.map((link) => ['link', index.links.get(link)]),
    ['continues', continuesThread(facts, rootFacts) ? tagsForFacts(rootFacts, index) : []],
  ]);
}

/**
 * The topics that list a post, when only its id is known.
 * @param {string} rkey
 * @param {object} index TopicIndex
 * @param {string} [authorDid] the post's author, if known; another author's post doesn't match
 * @returns {object[]} Tag[], all with the reason `listed`
 */
export function tagsForId(rkey, index, authorDid) {
  const uris = index.urisByRkey.get(rkey) ?? [];
  return toTags(
    uris
      .filter((uri) => !authorDid || uri.startsWith(`at://${authorDid}/`))
      .map((uri) => ['listed', index.listed.get(uri)])
  );
}
