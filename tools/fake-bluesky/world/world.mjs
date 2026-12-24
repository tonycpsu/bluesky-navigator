import { Buffer } from 'node:buffer';
import { BASE_REPLIES, MORE_ACCOUNTS, MORE_POSTS } from './content.mjs';
import { cidFor, didFor, hashInt, slug, tidFor } from './ids.mjs';

/** The instant every relative time in the walkthrough is measured from. */
export const WALKTHROUGH_NOW = '2026-06-01T16:00:30.000Z';

const NOW_MS = Date.parse(WALKTHROUGH_NOW);
const POST_COLLECTION = 'app.bsky.feed.post';
/** The account behind the real trending topics' feeds. */
export const TRENDING_DID = 'did:plc:qrz3lhbyuxbeilrc6nekdqme';
/** A trending topic's feed URI is this followed by its id. */
export const TOPIC_FEED_PREFIX = `at://${TRENDING_DID}/app.bsky.feed.generator/`;

/** ISO time `minutesAgo` whole minutes (plus the fixed 30 s) before NOW. */
export function timeAgo(minutesAgo) {
  if (!Number.isInteger(minutesAgo) || minutesAgo < 0) {
    throw new Error(`minutesAgo must be a non-negative integer, got ${minutesAgo}`);
  }
  return new Date(NOW_MS - minutesAgo * 60_000 - 30_000).toISOString();
}

/**
 * A rich-text facet over the first occurrence of `substring` in `text`.
 * `feature` is a full facet feature, e.g. `{ $type: 'app.bsky.richtext.facet#link', uri }`.
 */
export function facet(text, substring, feature) {
  const at = text.indexOf(substring);
  if (at < 0) throw new Error(`"${substring}" not found in "${text}"`);
  const byteStart = Buffer.byteLength(text.slice(0, at));
  return {
    $type: 'app.bsky.richtext.facet',
    index: { byteStart, byteEnd: byteStart + Buffer.byteLength(substring) },
    features: [feature],
  };
}

/**
 * Record-form facets for every link, @handle.test mention and #hashtag in `text`, as bsky.app's
 * composer would write them. Mentions must name accounts in `world`.
 */
export function textFacets(world, text) {
  const facets = [];
  const add = (start, length, feature) => {
    const byteStart = Buffer.byteLength(text.slice(0, start));
    const byteEnd = byteStart + Buffer.byteLength(text.slice(start, start + length));
    facets.push({
      $type: 'app.bsky.richtext.facet',
      index: { byteStart, byteEnd },
      features: [feature],
    });
  };
  for (const m of text.matchAll(/https?:\/\/[^\s]*[^\s.,!?)]/g)) {
    add(m.index, m[0].length, { $type: 'app.bsky.richtext.facet#link', uri: m[0] });
  }
  for (const m of text.matchAll(/@([a-z0-9-]+\.test)/g)) {
    add(m.index, m[0].length, {
      $type: 'app.bsky.richtext.facet#mention',
      did: world.resolve(m[1]),
    });
  }
  for (const m of text.matchAll(/(?<=^|\s)#(\w+)/g)) {
    add(m.index, m[0].length, { $type: 'app.bsky.richtext.facet#tag', tag: m[1] });
  }
  return facets.sort((a, b) => a.index.byteStart - b.index.byteStart);
}

function postTime({ minutesAgo, createdAt }) {
  if (createdAt === undefined) return timeAgo(minutesAgo);
  if (minutesAgo !== undefined) throw new Error('Give a post either minutesAgo or createdAt');
  if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) {
    throw new Error(`createdAt must be an ISO time, got ${createdAt}`);
  }
  return new Date(createdAt).toISOString();
}

function entryTime(world, entry) {
  return Date.parse(typeof entry === 'string' ? world.posts.get(entry).createdAt : entry.at);
}

export class World {
  constructor() {
    this.me = didFor('demo.test');
    this.accounts = new Map();
    this.posts = new Map();
    this.timeline = [];
    // A custom feed (feed generator) pinned before Following, or null (fake/xrpc.mjs):
    // `{uri, displayName, creatorDid, order}`; its posts are the timeline's, put through
    // `order(timeline)` when given. bsky.app doesn't group a custom feed's posts by thread.
    this.customFeed = null;
    this.follows = new Set();
    // Muted and blocked DIDs: their profiles say so in `viewer`. Topic feeds leave out their
    // posts, and getPosts those of blocked ones, as Bluesky does; no other answer does.
    this.mutes = new Set();
    this.blocks = new Set();
    // Trending topics (getTrends), in list order: `{id, name, category, description, status,
    // startedAt}`, and each one's feed, newest first: id -> post URIs. An id with no feed here
    // answers UnknownFeed. Both are served only once `servesTopics` is true (`withTrends`).
    this.servesTopics = false;
    this.trends = [];
    this.topicFeeds = new Map();
    // The user's saved posts (getBookmarks), as URIs in the order the page lists them.
    this.bookmarks = [];
    this.lists = new Map();
    this.notifications = [];
    // Link-card metadata cardyb answers with: url -> {title, description, imageKey?}.
    this.linkCards = new Map();
    // Skylens' most-blocked lists (fake/skylens.mjs): `[{handle, blockCount}]` of accounts
    // here, all-time and last 24 hours. Empty unless a scene fills them.
    this.skylens = { all: [], recent: [] };
    // Constellation's block counts (fake/constellation.mjs): DID -> how many accounts block it.
    // An account not here is blocked by no one.
    this.blockCounts = new Map();
    // Constellation's follower counts (block share mode): DID -> how many accounts follow it.
    // An account not here has no followers there.
    this.followerCounts = new Map();
    // Who reposted each post (getRepostedBy): post URI -> [{did, at}], in the order added.
    // Seeded counts are made-up numbers, so this lists only the reposts the world added.
    this.reposts = new Map();
    this.seq = 0;
  }

  /** Accepts a DID or a handle and returns the DID. */
  resolve(ref) {
    if (this.accounts.has(ref)) return ref;
    for (const account of this.accounts.values()) {
      if (account.handle === ref) return account.did;
    }
    throw new Error(`Unknown account: ${ref}`);
  }

  addAccount(spec) {
    if (!spec.handle?.endsWith('.test')) {
      throw new Error(`Walkthrough handles must end in .test, got "${spec.handle}"`);
    }
    const did = didFor(spec.handle);
    const displayName = spec.displayName ?? spec.handle;
    this.accounts.set(did, {
      did,
      handle: spec.handle,
      displayName,
      description: spec.description ?? '',
      avatarKey: spec.avatarKey ?? slug(displayName),
      followersCount: spec.followersCount ?? 40 + hashInt(`followers:${did}`, 900),
      followsCount: spec.followsCount ?? 20 + hashInt(`follows:${did}`, 400),
      postsCount: spec.postsCount ?? 30 + hashInt(`posts:${did}`, 3000),
      createdAt: timeAgo((spec.daysOld ?? 200 + hashInt(`age:${did}`, 400)) * 1440),
    });
    if (spec.followed) this.follows.add(did);
    return did;
  }

  /**
   * Add a post. `author` is a DID or handle. `replyTo` is a post URI.
   * `embed` is `{type: 'images', images: [{key, alt, width, height}]}` (`key` names a photo in
   * `assets/`, and width and height are its size),
   * `{type: 'external', uri, title, description, thumbKey?}`,
   * `{type: 'video', key, alt?, width, height}` (`key` names the photo its thumbnail shows),
   * `{type: 'quote', uri, state?}` or `{type: 'recordWithMedia', uri, state?, media}` (`media`
   * is an images, external or video embed). A quote's `state` makes the quoted post show as
   * `'blocked'`, `'notFound'` or `'detached'` instead.
   * `facets` are record-form facets (see `facet`). Counts default to stable made-up numbers;
   * `viewCount` and `editedAt` (an ISO string) are left out unless given.
   * The time is `minutesAgo`, or `createdAt` (an ISO string) for a post a scene adds as if
   * written after NOW, once it has moved the page's clock past it.
   */
  addPost(spec) {
    const authorDid = this.resolve(spec.author);
    const createdAt = postTime(spec);
    const uri = `at://${authorDid}/${POST_COLLECTION}/${tidFor(this.seq++, createdAt)}`;
    let reply;
    if (spec.replyTo) {
      const parent = this.posts.get(spec.replyTo);
      if (!parent) throw new Error(`Unknown parent post: ${spec.replyTo}`);
      reply = { root: parent.reply?.root ?? parent.uri, parent: parent.uri };
      parent.replyCount += 1;
    }
    if (spec.embed?.type === 'quote' || spec.embed?.type === 'recordWithMedia') {
      const quoted = this.posts.get(spec.embed.uri);
      if (!quoted) throw new Error(`Unknown quoted post: ${spec.embed.uri}`);
      quoted.quoteCount += 1;
    }
    const post = {
      uri,
      cid: cidFor(uri),
      authorDid,
      text: spec.text,
      createdAt,
      likeCount: spec.likeCount ?? hashInt(`likes:${uri}`, 60),
      repostCount: spec.repostCount ?? hashInt(`reposts:${uri}`, 9),
      replyCount: spec.replyCount ?? 0,
      quoteCount: spec.quoteCount ?? hashInt(`quotes:${uri}`, 3),
      viewer: { ...spec.viewer },
    };
    if (spec.facets) post.facets = spec.facets;
    if (spec.viewCount !== undefined) post.viewCount = spec.viewCount;
    if (spec.editedAt) post.editedAt = spec.editedAt;
    if (reply) post.reply = reply;
    if (spec.embed) post.embed = spec.embed;
    this.posts.set(uri, post);
    if (spec.timeline ?? (this.follows.has(authorDid) || authorDid === this.me)) {
      this.timeline.push(uri);
      this.sortTimeline();
    }
    return uri;
  }

  /**
   * Put a repost of `uri` by `by` (DID or handle) in the home timeline. It is listed by
   * getRepostedBy too; the post's (made-up) repostCount is left alone.
   */
  addRepost({ uri, by, minutesAgo }) {
    if (!this.posts.has(uri)) throw new Error(`Unknown post: ${uri}`);
    const did = this.resolve(by);
    const at = timeAgo(minutesAgo);
    this.timeline.push({ repostOf: uri, by: did, at });
    this.sortTimeline();
    this.recordRepost(uri, did, at);
  }

  /**
   * A repost of `uri` by `by` (DID or handle) that raises the post's repostCount by one and is
   * listed by getRepostedBy, as when someone reposts a post while the page is open. The time
   * is `minutesAgo` or `createdAt` (as for `addPost`). It goes in the home timeline only with
   * `timeline: true`. Returns the reposter's DID.
   * @param {{uri: string, by: string, minutesAgo?: number, createdAt?: string,
   *   timeline?: boolean}} spec
   * @returns {string}
   */
  addReposter({ uri, by, minutesAgo, createdAt, timeline = false }) {
    const post = this.posts.get(uri);
    if (!post) throw new Error(`Unknown post: ${uri}`);
    const did = this.resolve(by);
    const at = postTime({ minutesAgo, createdAt });
    post.repostCount += 1;
    this.recordRepost(uri, did, at);
    if (timeline) {
      this.timeline.push({ repostOf: uri, by: did, at });
      this.sortTimeline();
    }
    return did;
  }

  /** Note a repost for getRepostedBy (one per account and post). */
  recordRepost(uri, did, at) {
    const list = (this.reposts.get(uri) ?? []).filter((r) => r.did !== did);
    list.push({ did, at });
    this.reposts.set(uri, list);
  }

  /** Forget `did`'s repost of `uri` (getRepostedBy stops listing it). */
  forgetRepost(uri, did) {
    const list = this.reposts.get(uri);
    if (list)
      this.reposts.set(
        uri,
        list.filter((r) => r.did !== did)
      );
  }

  /**
   * A quote post of `uri` by `author`: `addPost` with a quote embed (which raises the quoted
   * post's quoteCount). Kept out of the home timeline unless `timeline` is given. Returns its URI.
   */
  addQuote({ uri, author, text, timeline = false, ...rest }) {
    return this.addPost({ ...rest, author, text, timeline, embed: { type: 'quote', uri } });
  }

  /** The one post by `author` (handle without `.test`) whose text starts with `start`. */
  findPost(author, start) {
    const did = this.resolve(`${author}.test`);
    const found = [...this.posts.values()].filter(
      (p) => p.authorDid === did && p.text.startsWith(start)
    );
    if (found.length !== 1) {
      throw new Error(`${found.length} posts by ${author}.test start with "${start}"`);
    }
    return found[0].uri;
  }

  /**
   * Add a conversation under the post `uri`, kept out of the home timeline (it is seen in reply
   * panels and thread views). Each reply is `[author, minutes after the post at uri, text,
   * number of the reply it answers, embed]` (authors without `.test`; see `content.mjs`; `embed`
   * as for `addPost`). Likes are
   * small made-up numbers; links, mentions and hashtags get facets. Returns the new URIs.
   */
  addReplies(uri, replies) {
    const post = this.posts.get(uri);
    if (!post) throw new Error(`Unknown post: ${uri}`);
    const postMinutesAgo = (NOW_MS - Date.parse(post.createdAt) - 30_000) / 60_000;
    const uris = [];
    for (const [author, after, text, answers, embed] of replies) {
      const minutesAgo = postMinutesAgo - after;
      if (minutesAgo < 1) throw new Error(`Reply "${text}" would be newer than NOW`);
      if (answers !== undefined && !uris[answers - 1]) {
        throw new Error(`Reply "${text}" answers reply ${answers}, which isn't before it`);
      }
      const facets = textFacets(this, text);
      uris.push(
        this.addPost({
          author: `${author}.test`,
          minutesAgo,
          text,
          replyTo: answers === undefined ? uri : uris[answers - 1],
          likeCount: hashInt(`reply-likes:${author}:${text}`, 14),
          repostCount: 0,
          quoteCount: 0,
          ...(facets.length > 0 && { facets }),
          ...(embed && { embed }),
          timeline: false,
        })
      );
    }
    return uris;
  }

  sortTimeline() {
    // Array.prototype.sort is stable, so equal times keep insertion order.
    this.timeline.sort((a, b) => entryTime(this, b) - entryTime(this, a));
  }
}

export const BASE_ACCOUNTS = [
  {
    handle: 'demo.test',
    displayName: 'Demo Reader',
    description: 'Reading the feed, one post at a time.',
    followed: false,
    daysOld: 400,
  },
  {
    handle: 'orla.test',
    displayName: 'Orla Finch',
    description: 'Community gardener. Tomatoes, mostly.',
  },
  {
    handle: 'tobias.test',
    displayName: 'Tobias Wren',
    description: 'Rides bikes, fixes bikes, talks about bikes.',
  },
  {
    handle: 'pellmill.test',
    displayName: 'Pell Mill Bakery',
    description: 'Bread, six days a week. Closed Tuesdays.',
  },
  {
    handle: 'sunita.test',
    displayName: 'Sunita Varga',
    description: 'Backend engineer. Opinions on queues.',
  },
  {
    handle: 'marlowe.test',
    displayName: 'Marlowe Quist',
    description: 'Birder with a notebook problem.',
  },
  {
    handle: 'harborradio.test',
    displayName: 'Harbor Radio Club',
    description: 'Amateur radio, weekend field days, bad coffee.',
  },
  { handle: 'dex.test', displayName: 'Dex Alder', description: 'Soldering iron enthusiast.' },
  {
    handle: 'ines.test',
    displayName: 'Ines Brandt',
    description: 'Illustrator. Pencils over pixels.',
  },
  {
    handle: 'wilder.test',
    displayName: 'Wilder Hollis',
    description: 'Trail notes and bad knees.',
  },
  {
    handle: 'lumenpark.test',
    displayName: 'Lumen Park Library',
    description: 'Your neighborhood library. Story time at 10.',
  },
];

function seedBaseFeed(world) {
  for (const spec of BASE_ACCOUNTS) {
    world.addAccount({ followed: true, ...spec });
  }
  world.follows.delete(world.me);

  const post = (author, minutesAgo, text, extra = {}) =>
    world.addPost({ author: `${author}.test`, minutesAgo, text, ...extra });

  const sourdough = post(
    'pellmill',
    60,
    'Third loaf of the day is out of the oven. The crumb on this one makes the 4 a.m. start worth it.',
    {
      embed: {
        type: 'images',
        images: [
          {
            key: 'sourdough-crumb',
            alt: 'A sourdough loaf cut in half, showing an open crumb',
            width: 1000,
            height: 661,
          },
        ],
      },
    }
  );
  post(
    'sunita',
    95,
    'Hot take: most retry logic is a bug report waiting to be filed. Make the operation idempotent first, then retry.'
  );
  const tomatoes = post(
    'orla',
    130,
    'First ripe tomato of the season. I am not going to share it. Do not ask.',
    {
      embed: {
        type: 'images',
        images: [
          {
            key: 'garden-tomatoes',
            alt: 'One ripe red cherry tomato next to a green one on the vine',
            width: 1000,
            height: 750,
          },
        ],
      },
    }
  );
  const tobiasReply = post('tobias', 118, 'You have to at least tell us the variety.', {
    replyTo: tomatoes,
  });
  post('orla', 112, 'Sungold. Everything else this year is still green.', { replyTo: tobiasReply });
  post(
    'tobias',
    175,
    'Replaced a chain that looked fine and rode like new. Moral: stop trusting "looks fine."'
  );
  const kestrel = post(
    'marlowe',
    210,
    'Kestrel hovering over the soccer field again this morning. Sixteen seconds without a wingbeat, I counted.'
  );
  post(
    'wilder',
    245,
    'Summit at sunrise. The knees filed a complaint on the way down but the view was worth the paperwork.',
    {
      embed: {
        type: 'images',
        images: [
          {
            key: 'ridge-sunrise',
            alt: 'Sunrise over a forested ridge with low cloud in the valley',
            width: 1000,
            height: 563,
          },
        ],
      },
    }
  );
  const fieldDayText =
    'Field day schedule is up: 40 meters from 9 to noon, then sandwiches. Details at https://harborradio.example.test/field-day';
  post('harborradio', 300, fieldDayText, {
    facets: [
      facet(fieldDayText, 'https://harborradio.example.test/field-day', {
        $type: 'app.bsky.richtext.facet#link',
        uri: 'https://harborradio.example.test/field-day',
      }),
    ],
    embed: {
      type: 'external',
      uri: 'https://harborradio.example.test/field-day',
      title: 'Field Day 2026',
      description: 'Schedule, frequencies and what to bring.',
      thumbKey: 'field-day-card',
    },
  });
  const solder = post(
    'dex',
    360,
    'Reflowed a board with a toaster oven and a thermometer I do not fully trust. It works. Do not tell the toaster oven.'
  );
  post(
    'ines',
    380,
    'Day four of drawing the same teapot. It is slowly beginning to resemble a teapot.',
    {
      embed: {
        type: 'images',
        images: [
          { key: 'teapot-sketch', alt: 'A pencil drawing of a teapot', width: 1000, height: 1000 },
        ],
      },
    }
  );
  post(
    'lumenpark',
    420,
    'Story time moves to the garden room this week while the ceiling gets fixed. Bring a blanket.'
  );
  post(
    'sunita',
    470,
    'If your dashboard has twelve red tiles and nobody is paging, you have a dashboard problem, not an outage.'
  );
  post('pellmill', 520, 'Rye is back on the Thursday list. Come early, it goes fast.');
  const quoted = post(
    'marlowe',
    180,
    'Counting wingbeats between pauses is oddly relaxing. Highly recommend as a way to start a Monday.',
    {
      embed: { type: 'quote', uri: kestrel },
    }
  );
  post(
    'ines',
    640,
    'Pencils sharpened. Coffee made. The page is still blank, which is a kind of potential.'
  );
  post('tobias', 700, 'Ride report: 62 km, one flat, zero regrets.');
  const dexReply = post('ines', 340, 'Is the toaster oven now a lab instrument?', {
    replyTo: solder,
  });
  post('dex', 330, 'It has been promoted. Salary negotiations pending.', { replyTo: dexReply });
  post(
    'wilder',
    900,
    'Trail map update: the north loop is reopened, the footbridge is not. Wade or turn around.'
  );
  post('orla', 1100, 'Slugs have discovered the lettuce. War has been declared.');
  post('harborradio', 1300, 'Antenna is up. Wind has opinions. Antenna is still up.');
  post(
    'lumenpark',
    1500,
    'New this month: a shelf of graphic novels for kids and the adults who borrow them.'
  );
  post('dex', 1800, 'Hours spent finding a bug: 6. Size of the fix: one character.');
  post('sunita', 2400, 'Finished the migration. Nothing broke. I am suspicious.');

  world.addRepost({ uri: tomatoes, by: 'ines.test', minutesAgo: 75 });
  world.addRepost({ uri: sourdough, by: 'tobias.test', minutesAgo: 40 });
  world.addRepost({ uri: quoted, by: 'wilder.test', minutesAgo: 150 });
}

/** The base feed's conversations and the further posts in `content.mjs`. */
function seedConversations(world) {
  for (const spec of MORE_ACCOUNTS) world.addAccount(spec);
  for (const { to, replies } of BASE_REPLIES) world.addReplies(world.findPost(...to), replies);
  for (const { author, minutesAgo, text, quote, link, replies } of MORE_POSTS) {
    const texts = [text].flat();
    const times = [minutesAgo].flat();
    let last;
    texts.forEach((postText, i) => {
      const facets = textFacets(world, postText);
      let embed;
      if (quote) embed = { type: 'quote', uri: world.findPost(...quote) };
      if (link) embed = { type: 'external', ...link };
      last = world.addPost({
        author: `${author}.test`,
        minutesAgo: times[i],
        text: postText,
        replyTo: last,
        ...(facets.length > 0 && { facets }),
        ...(embed && { embed }),
      });
    });
    world.addReplies(last, replies);
  }
}

export function createWorld() {
  const world = new World();
  seedBaseFeed(world);
  seedConversations(world);
  return world;
}
