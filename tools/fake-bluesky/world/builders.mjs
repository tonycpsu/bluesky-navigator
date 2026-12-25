import { BASE_ACCOUNTS, World, facet, timeAgo } from './world.mjs';

/**
 * Small, deterministic worlds for tests: a few followed `.test` accounts with vendored avatars,
 * a feed of plain text posts, and the post kinds the script treats specially (self-threads,
 * replies, reposts, quotes, link cards, a word to filter on). Nothing is random, so the same
 * calls always build the same world.
 */

const MAX_ACCOUNTS = BASE_ACCOUNTS.length - 1;
const FIRST_POST_MINUTES_AGO = 60;
const MAX_THREAD_LENGTH = 25; // the thread spans 10 + 2 * (length - 1) minutes, under the feed's first post
const LINK_URL = 'https://notes.example.test/field-day';
const LINK_CARD = {
  type: 'external',
  uri: LINK_URL,
  title: 'Field day notes',
  description: 'Schedule and what to bring.',
  thumbKey: 'field-day-card',
};
const PHOTOS = [
  { key: 'garden-tomatoes', alt: 'Tomatoes on the vine', width: 1200, height: 800 },
  { key: 'sourdough-crumb', alt: 'A sliced sourdough loaf', width: 1000, height: 661 },
  { key: 'ridge-sunrise', alt: 'Sunrise over a ridge', width: 1000, height: 563 },
  { key: 'teapot-sketch', alt: 'A pencil sketch of a teapot', width: 1000, height: 1000 },
];
const VIDEO_EMBED = {
  type: 'video',
  key: 'ridge-sunrise',
  alt: 'A clip of the ridge',
  width: 1280,
  height: 720,
};
/** Kinds of embed `withReplies`' `embeds` option takes, besides `null` (none). */
const REPLY_EMBEDS = [
  'image',
  'images',
  'video',
  'link',
  'quote',
  'quoteWithImage',
  'quoteBlocked',
  'quoteNotFound',
  'quoteDetached',
];

/** The embed for a reply embed `kind`, quoting `quoted` (a post URI) where it quotes. */
function replyEmbed(kind, quoted) {
  switch (kind) {
    case 'image':
      return { type: 'images', images: [PHOTOS[0]] };
    case 'images':
      return { type: 'images', images: PHOTOS };
    case 'video':
      return VIDEO_EMBED;
    case 'link':
      return LINK_CARD;
    case 'quote':
      return { type: 'quote', uri: quoted };
    case 'quoteWithImage':
      return {
        type: 'recordWithMedia',
        uri: quoted,
        media: { type: 'images', images: [PHOTOS[1]] },
      };
    case 'quoteBlocked':
      return { type: 'quote', uri: quoted, state: 'blocked' };
    case 'quoteNotFound':
      return { type: 'quote', uri: quoted, state: 'notFound' };
    case 'quoteDetached':
      return { type: 'quote', uri: quoted, state: 'detached' };
    default:
      return undefined;
  }
}

const TOPICS = [
  'The kettle finally boiled, so the morning can begin.',
  'Found a quiet bench by the river and stayed an hour.',
  'Tried a new route to work and arrived four minutes later than usual.',
  'The garden has decided that today is for beans.',
  'Rearranged the bookshelf by color. Regretting it already.',
  'Soup season is officially open.',
  'Left the window open and a moth reviewed the lamp.',
  'The bus was early. Nobody knows what to do with this.',
];

const REPLY_TEXTS = [
  'Same here, honestly.',
  'That sounds about right.',
  'Tell me more about this.',
  'I had the opposite experience.',
  'Saving this for later.',
];

const THREAD_TEXTS = [
  'A thread about the new reading room, in a few parts.',
  'It has a long table, good light and one very loud radiator.',
  'The radiator has since been moved. Peace has returned.',
  'More tomorrow, once the shelves arrive.',
  'The shelves have arrived. They are enormous.',
];

/** Thread post `i`'s text; long text runs through the texts until near the 300-character limit. */
function threadText(i, long) {
  let text = THREAD_TEXTS[i % THREAD_TEXTS.length];
  for (let k = i + 1; long; k++) {
    const next = `${text} ${THREAD_TEXTS[k % THREAD_TEXTS.length]}`;
    if (next.length > 285) break;
    text = next;
  }
  return text;
}

/** A builder for a small world; every method but `build` and `refs` returns the builder. */
export function worldBuilder() {
  const plan = {
    accounts: undefined,
    feed: undefined,
    selfThread: undefined,
    replies: new Map(),
    reposts: new Map(),
    quotes: [],
    links: new Set(),
    images: new Map(),
    videos: new Map(),
    texts: new Map(),
    mutedWord: undefined,
    mostBlocked: { all: [], recent: [] },
    blockCounts: new Map(),
    followerCounts: new Map(),
    profileFollowerCounts: new Map(),
    unfollowed: new Set(),
    customFeed: undefined,
    trends: undefined,
    edits: [],
  };
  let built;
  let dirty = false;

  const requireInteger = (value, name, min) => {
    if (!Number.isInteger(value) || value < min) {
      throw new Error(`${name} must be an integer of at least ${min}, got ${value}`);
    }
  };

  function construct() {
    const world = new World();
    const refs = { feed: [] };
    const accountCount = plan.accounts ?? 3;
    const followed = BASE_ACCOUNTS.filter((spec) => spec.handle !== 'demo.test').slice(
      0,
      accountCount
    );
    world.addAccount({ ...BASE_ACCOUNTS[0], followed: false });
    for (const spec of followed) world.addAccount({ followed: true, ...spec });
    const handles = followed.map((spec) => spec.handle);
    const nameOf = (handle) => handle.replace(/\.test$/, '');
    const others = (index) => handles[index % handles.length];

    // The feed, newest first: post i is `minutesApart` older than post i - 1.
    const { count = 0, minutesApart = 30 } = plan.feed ?? {};
    // Reposts and quotes sit `offset` minutes after their post, strictly between it and the next
    // newer feed post, so the timeline's order stays the feed's.
    const offset = Math.floor(minutesApart / 2);
    if ((plan.reposts.size > 0 || plan.quotes.length > 0) && offset < 1) {
      throw new Error('withRepost and withQuote need withFeed minutesApart of at least 2');
    }
    const minutesAgoOf = (i) => FIRST_POST_MINUTES_AGO + i * minutesApart;
    for (let i = 0; i < count; i++) {
      let text = plan.texts.has(i)
        ? `${plan.texts.get(i)} (post ${i + 1})`
        : `${TOPICS[i % TOPICS.length]} (post ${i + 1})`;
      let embed;
      let facets;
      if (plan.links.has(i)) {
        text = `${text} More at ${LINK_URL}`;
        facets = [facet(text, LINK_URL, { $type: 'app.bsky.richtext.facet#link', uri: LINK_URL })];
        embed = LINK_CARD;
        world.linkCards.set(LINK_URL, {
          title: embed.title,
          description: embed.description,
          imageKey: embed.thumbKey,
        });
      }
      if (plan.images.has(i)) {
        if (embed) throw new Error(`withImage: feed post ${i} already has a link card`);
        embed = {
          type: 'images',
          images: [{ alt: 'A photo', ...plan.images.get(i) }],
        };
      }
      if (plan.videos.has(i)) {
        if (embed) throw new Error(`withVideo: feed post ${i} already has an embed`);
        embed = { ...VIDEO_EMBED, ...plan.videos.get(i) };
      }
      refs.feed.push(
        world.addPost({
          author: handles[i % handles.length],
          minutesAgo: minutesAgoOf(i),
          text,
          ...(facets && { facets }),
          ...(embed && { embed }),
        })
      );
    }
    const feedPost = (index, what) => {
      if (!refs.feed[index]) throw new Error(`${what}: the feed has no post ${index}`);
      return refs.feed[index];
    };
    const authorIndexOf = (index) => index % handles.length;

    for (const index of plan.images.keys()) feedPost(index, 'withImage');
    for (const index of plan.videos.keys()) feedPost(index, 'withVideo');
    for (const index of plan.texts.keys()) feedPost(index, 'withText');
    if (plan.selfThread) {
      const {
        author = handles[0],
        length = 3,
        firstInFeed = true,
        imageAt,
        linkAt,
        otherReplyAt,
        longText = false,
        minutesAgo,
        conversation = false,
      } = plan.selfThread;
      const imagePosts = imageAt === undefined ? [] : [imageAt].flat();
      if (![...handles, 'demo.test'].includes(author)) {
        throw new Error(`withSelfThread: unknown author "${author}"`);
      }
      if (length > MAX_THREAD_LENGTH) {
        throw new Error(`withSelfThread length is at most ${MAX_THREAD_LENGTH}`);
      }
      for (const [name, at] of [
        ...imagePosts.map((at) => ['imageAt', at]),
        ['linkAt', linkAt],
        ['otherReplyAt', otherReplyAt],
      ]) {
        if (at !== undefined && (!Number.isInteger(at) || at < 0 || at >= length)) {
          throw new Error(`withSelfThread ${name} must be a thread post index, got ${at}`);
        }
      }
      if (
        minutesAgo !== undefined &&
        (!Array.isArray(minutesAgo) ||
          minutesAgo.length !== length ||
          !minutesAgo.every(
            (m, i) => Number.isInteger(m) && m >= 1 && (i === 0 || m < minutesAgo[i - 1])
          ))
      ) {
        throw new Error(
          'withSelfThread minutesAgo must list one time per post, each newer than the one before'
        );
      }
      refs.selfThread = [];
      const other = [...handles, 'demo.test'].find((handle) => handle !== author);
      if (conversation) {
        const first = minutesAgo ? minutesAgo[0] : 10 + 2 * (length - 1);
        const opening = world.addPost({
          author,
          minutesAgo: first + 4,
          text: 'Opening post of a conversation.',
        });
        const answer = world.addPost({
          author: other,
          minutesAgo: first + 2,
          text: 'An answer from another account.',
          replyTo: opening,
          timeline: false,
        });
        refs.conversation = [opening, answer];
      }
      // By default the thread is newer than the feed: posts two minutes apart, the last 10
      // minutes ago. `minutesAgo` places each post itself (e.g. between feed posts).
      for (let i = 0; i < length; i++) {
        refs.selfThread.push(
          world.addPost({
            author,
            minutesAgo: minutesAgo ? minutesAgo[i] : 10 + 2 * (length - 1 - i),
            text: `${threadText(i, longText)} (${i + 1}/${length})`,
            ...(i > 0 && { replyTo: refs.selfThread[i - 1] }),
            ...(i === 0 && conversation && { replyTo: refs.conversation[1] }),
            ...(i === 0 && !firstInFeed && { timeline: false }),
            ...(i === linkAt && { embed: LINK_CARD }),
            ...(imagePosts.includes(i) && {
              embed: {
                type: 'images',
                images: Array.isArray(imageAt)
                  ? [PHOTOS[imagePosts.indexOf(i) % PHOTOS.length]]
                  : [{ alt: 'A photo', key: 'garden-tomatoes', width: 1200, height: 800 }],
              },
            }),
          })
        );
      }
      if (otherReplyAt !== undefined) {
        // One minute after the post, before the author's next post two minutes after it
        refs.selfThreadReplies = world.addReplies(refs.selfThread[otherReplyAt], [
          [nameOf(other), 1, `${REPLY_TEXTS[0]} (reply to the thread)`],
        ]);
      }
    }

    refs.replies = {};
    refs.topLevelReplies = {};
    for (const [index, { n, nested, embeds, quoteOf }] of plan.replies) {
      const uri = feedPost(index, 'withReplies');
      const quoted = feedPost(quoteOf ?? index, 'withReplies quoteOf');
      const replies = [];
      const topLevel = [];
      let after = 0;
      for (let i = 0; i < n; i++) {
        after += 1;
        const embed = replyEmbed(embeds[i], quoted);
        replies.push([
          nameOf(others(authorIndexOf(index) + 1 + i)),
          after,
          `${REPLY_TEXTS[i % REPLY_TEXTS.length]} (reply ${i + 1})`,
          undefined,
          embed,
        ]);
        const parentOrdinal = replies.length;
        topLevel.push(parentOrdinal - 1);
        for (let j = 0; j < nested; j++) {
          after += 1;
          replies.push([
            nameOf(others(authorIndexOf(index) + 1 + n + j)),
            after,
            `${REPLY_TEXTS[(i + j + 1) % REPLY_TEXTS.length]} (reply ${i + 1}.${j + 1})`,
            parentOrdinal,
          ]);
        }
      }
      const uris = world.addReplies(uri, replies);
      refs.replies[index] = uris;
      refs.topLevelReplies[index] = topLevel.map((k) => uris[k]);
    }

    refs.reposts = [];
    for (const [index, by] of plan.reposts) {
      const uri = feedPost(index, 'withRepost');
      world.addRepost({
        uri,
        by: by ?? others(authorIndexOf(index) + 1),
        minutesAgo: minutesAgoOf(index) - offset,
      });
      refs.reposts.push(uri);
    }

    refs.quotes = [];
    for (const { index, media, state } of plan.quotes) {
      const quoted = feedPost(index, 'withQuote');
      const mediaEmbed = media && replyEmbed(media === 'images' ? 'image' : media);
      refs.quotes.push(
        world.addPost({
          author: others(authorIndexOf(index) + 1),
          minutesAgo: minutesAgoOf(index) - offset,
          text: `Quoting this because it is worth another look (post ${index + 1}).`,
          embed: mediaEmbed
            ? { type: 'recordWithMedia', uri: quoted, media: mediaEmbed, ...(state && { state }) }
            : { type: 'quote', uri: quoted, ...(state && { state }) },
        })
      );
    }

    refs.links = [...plan.links].sort((a, b) => a - b).map((index) => feedPost(index, 'withLink'));

    refs.muted = [];
    if (plan.mutedWord) {
      refs.muted.push(
        world.addPost({
          author: handles[0],
          minutesAgo: minutesAgoOf(count) + 10,
          text: `Today's word is ${plan.mutedWord}, said three times in one meeting.`,
        })
      );
    }
    // Skylens' most-blocked lists (fake/skylens.mjs), by followed-account index.
    for (const list of ['all', 'recent']) {
      for (const index of plan.mostBlocked[list]) {
        if (!handles[index]) throw new Error(`withMostBlocked: there is no account ${index}`);
        world.skylens[list].push({ handle: handles[index], blockCount: 1000 - index });
      }
    }
    // Constellation's block counts (fake/constellation.mjs), by followed-account index.
    for (const [index, count] of plan.blockCounts) {
      if (!handles[index]) throw new Error(`withBlockCounts: there is no account ${index}`);
      world.blockCounts.set(world.resolve(handles[index]), count);
    }
    for (const [index, count] of plan.followerCounts) {
      if (!handles[index]) throw new Error(`withFollowerCounts: there is no account ${index}`);
      world.followerCounts.set(world.resolve(handles[index]), count);
    }
    // Bluesky's own follower counts (profiles' followersCount), by followed-account index.
    for (const [index, count] of plan.profileFollowerCounts) {
      if (!handles[index])
        throw new Error(`withProfileFollowerCounts: there is no account ${index}`);
      world.accounts.get(world.resolve(handles[index])).followersCount = count;
    }
    if (plan.customFeed) {
      const { name = 'Everything', order } = plan.customFeed;
      const creatorDid = world.resolve(handles[0]);
      world.customFeed = {
        uri: `at://${creatorDid}/app.bsky.feed.generator/everything`,
        displayName: name,
        creatorDid,
        order,
      };
    }
    if (plan.trends) {
      world.servesTopics = true;
      for (const { id, name, category = 'other', posts = 0 } of plan.trends) {
        const specs = Array.isArray(posts) ? posts : Array.from({ length: posts }, () => ({}));
        const uris = specs.map((spec, i) =>
          world.addPost({
            author: handles[i % handles.length],
            text: `${name}: ${TOPICS[i % TOPICS.length]} (topic post ${i + 1})`,
            ...(spec.createdAt === undefined && { minutesAgo: i + 1 }),
            ...spec,
            timeline: false,
          })
        );
        const time = (uri) => Date.parse(world.posts.get(uri).createdAt);
        world.topicFeeds.set(
          id,
          uris.sort((a, b) => time(b) - time(a))
        );
        world.trends.push({
          id,
          name,
          category,
          description: `People are talking about ${name}.`,
          status: 'trending',
          startedAt: timeAgo(180),
        });
      }
    }
    // Unfollowed last, so the posts above are on the timeline all the same (as if reposted).
    for (const index of plan.unfollowed) {
      if (!handles[index]) throw new Error(`withUnfollowed: there is no account ${index}`);
      world.follows.delete(world.resolve(handles[index]));
    }
    for (const edit of plan.edits) Object.assign(refs, edit(world, refs));
    return { world, refs };
  }

  const builder = {
    /** `n` followed accounts (1 to 10) with vendored avatars; with 1, reposts and quotes are by the post author itself. */
    withAccounts(n = 3) {
      requireInteger(n, 'withAccounts n', 1);
      if (n > MAX_ACCOUNTS) throw new Error(`withAccounts n is at most ${MAX_ACCOUNTS}`);
      plan.accounts = n;
      dirty = true;
      return builder;
    },
    /** `n` text posts from the accounts in turn, newest first, `minutesApart` apart. */
    withFeed(n = 5, { minutesApart = 30 } = {}) {
      requireInteger(n, 'withFeed n', 0);
      requireInteger(minutesApart, 'withFeed minutesApart', 1);
      plan.feed = { count: n, minutesApart };
      dirty = true;
      return builder;
    },
    /**
     * A thread of `length` posts by `author` (default the first account), each replying to the
     * one before, newer than the feed. With `firstInFeed: false` the first post is out of the
     * home timeline, as when the feed shows only the later posts of a thread. `imageAt` gives
     * thread post at that index a photo (an array: each of those posts, a different one);
     * `linkAt` gives one a link card; `otherReplyAt` gives it one reply from another account
     * (in refs as `selfThreadReplies`), out of the timeline. `longText: true` fills each post
     * close to the 300-character limit. `minutesAgo` (one per post, oldest first) places the
     * posts in time instead, e.g. between feed posts (which start 60 minutes ago,
     * `minutesApart` apart), so the timeline shows them as separate items. `conversation: true`
     * starts the thread as a reply inside a conversation: `author`'s opening post, another
     * account's answer to it (out of the timeline), then the thread (both in refs as
     * `conversation`).
     */
    withSelfThread(opts = {}) {
      if (opts.length !== undefined) requireInteger(opts.length, 'withSelfThread length', 1);
      plan.selfThread = { ...opts };
      dirty = true;
      return builder;
    },
    /**
     * `n` replies under feed post `postIndex`, out of the home timeline (n plus all nested
     * replies is under about 59: each is a minute after the post). `opts.nested` gives each of
     * the `n` replies that many child replies. `opts.embeds` gives top-level reply `i` the embed
     * `embeds[i]`: `'image'`, `'images'` (four), `'video'`, `'link'` (a link card), `'quote'`,
     * `'quoteWithImage'` (a quote with a photo, recordWithMedia), `'quoteBlocked'`,
     * `'quoteNotFound'`, `'quoteDetached'`, or `null` for none. Quotes quote feed post
     * `opts.quoteOf` (default `postIndex`).
     */
    withReplies(postIndex, n, opts = {}) {
      requireInteger(postIndex, 'withReplies postIndex', 0);
      requireInteger(n, 'withReplies n', 1);
      const nested = opts.nested ?? 0;
      requireInteger(nested, 'withReplies nested', 0);
      const embeds = opts.embeds ?? [];
      if (!Array.isArray(embeds) || embeds.length > n) {
        throw new Error('withReplies embeds must be an array of at most n kinds');
      }
      for (const kind of embeds) {
        if (kind !== null && !REPLY_EMBEDS.includes(kind)) {
          throw new Error(
            `withReplies: unknown embed "${kind}" (one of ${REPLY_EMBEDS.join(', ')})`
          );
        }
      }
      if (opts.quoteOf !== undefined) requireInteger(opts.quoteOf, 'withReplies quoteOf', 0);
      plan.replies.set(postIndex, { n, nested, embeds, quoteOf: opts.quoteOf });
      dirty = true;
      return builder;
    },
    /** A repost of feed post `postIndex` by `by` (default the next account), in the timeline. */
    withRepost(postIndex, by) {
      requireInteger(postIndex, 'withRepost postIndex', 0);
      plan.reposts.set(postIndex, by);
      dirty = true;
      return builder;
    },
    /**
     * A new post, in the timeline, quoting feed post `postIndex`. `opts.media` (`'images'`,
     * `'video'` or `'link'`) adds media beside the quote (recordWithMedia); `opts.state`
     * (`'blocked'`, `'notFound'` or `'detached'`) shows the quoted post as unavailable.
     */
    withQuote(postIndex, opts = {}) {
      requireInteger(postIndex, 'withQuote postIndex', 0);
      if (opts.media !== undefined && !['images', 'video', 'link'].includes(opts.media)) {
        throw new Error(`withQuote media must be images, video or link, got ${opts.media}`);
      }
      if (opts.state !== undefined && !['blocked', 'notFound', 'detached'].includes(opts.state)) {
        throw new Error(`withQuote state must be blocked, notFound or detached, got ${opts.state}`);
      }
      plan.quotes.push({ index: postIndex, media: opts.media, state: opts.state });
      dirty = true;
      return builder;
    },
    /** Feed post `postIndex` gets a link in its text and an external embed with a link card. */
    withLink(postIndex) {
      requireInteger(postIndex, 'withLink postIndex', 0);
      plan.links.add(postIndex);
      dirty = true;
      return builder;
    },
    /**
     * Feed post `postIndex` gets one image, the photo vendored as `key` (default
     * 'garden-tomatoes'). A key with no vendored JPEG makes the image request fail the run.
     * `width` and `height` are the size the post declares (its aspect ratio; default 1200x800,
     * landscape), whatever the vendored photo's own size.
     */
    withImage(postIndex, key = 'garden-tomatoes', { width = 1200, height = 800 } = {}) {
      requireInteger(postIndex, 'withImage postIndex', 0);
      requireInteger(width, 'withImage width', 1);
      requireInteger(height, 'withImage height', 1);
      plan.images.set(postIndex, { key, width, height });
      dirty = true;
      return builder;
    },
    /**
     * Feed post `postIndex` gets a video embed whose poster is the photo vendored as `key`
     * (default 'ridge-sunrise'). The fake has no video stream: bsky.app's player requests are
     * dropped (browser/route.mjs).
     */
    withVideo(postIndex, key = 'ridge-sunrise') {
      requireInteger(postIndex, 'withVideo postIndex', 0);
      plan.videos.set(postIndex, { key });
      dirty = true;
      return builder;
    },
    /** Feed post `postIndex` says `text` (followed by its "(post n)" marker) instead of a topic. */
    withText(postIndex, text) {
      requireInteger(postIndex, 'withText postIndex', 0);
      if (typeof text !== 'string' || text.length === 0) throw new Error('withText needs a text');
      plan.texts.set(postIndex, text);
      dirty = true;
      return builder;
    },
    /** One post, older than the feed, that says `word`: for filter tests. */
    withMutedWord(word) {
      if (typeof word !== 'string' || word.length === 0) {
        throw new Error('withMutedWord needs a word');
      }
      plan.mutedWord = word;
      dirty = true;
      return builder;
    },
    /**
     * Put followed accounts (by index, 0-based, in `withAccounts` order) on Skylens' most-blocked
     * lists: `all` (all-time) and `recent` (last 24 hours).
     * @param {{all?: number[], recent?: number[]}} [lists]
     */
    withMostBlocked({ all = [], recent = [] } = {}) {
      for (const index of [...all, ...recent]) requireInteger(index, 'withMostBlocked index', 0);
      plan.mostBlocked = { all: [...all], recent: [...recent] };
      dirty = true;
      return builder;
    },
    /**
     * How many accounts block followed accounts (by index, 0-based, in `withAccounts` order), as
     * Constellation counts them: `{[index]: count}`. Accounts not given are blocked by no one.
     * @param {Record<number, number>} counts
     */
    withBlockCounts(counts = {}) {
      const entries = Object.entries(counts).map(([index, count]) => [Number(index), count]);
      for (const [index, count] of entries) {
        requireInteger(index, 'withBlockCounts index', 0);
        requireInteger(count, 'withBlockCounts count', 0);
      }
      plan.blockCounts = new Map(entries);
      dirty = true;
      return builder;
    },
    /**
     * How many accounts follow followed accounts (by index), as Constellation counts them (Block
     * share mode): `{[index]: count}`. Accounts not given have no followers there.
     * @param {Record<number, number>} counts
     */
    withFollowerCounts(counts = {}) {
      const entries = Object.entries(counts).map(([index, count]) => [Number(index), count]);
      for (const [index, count] of entries) {
        requireInteger(index, 'withFollowerCounts index', 0);
        requireInteger(count, 'withFollowerCounts count', 0);
      }
      plan.followerCounts = new Map(entries);
      dirty = true;
      return builder;
    },
    /**
     * Followed accounts' follower counts (by index) as Bluesky reports them (profiles'
     * `followersCount`, from getProfile and getProfiles): `{[index]: count}`. Accounts not given
     * keep a made-up count.
     * @param {Record<number, number>} counts
     */
    withProfileFollowerCounts(counts = {}) {
      const entries = Object.entries(counts).map(([index, count]) => [Number(index), count]);
      for (const [index, count] of entries) {
        requireInteger(index, 'withProfileFollowerCounts index', 0);
        requireInteger(count, 'withProfileFollowerCounts count', 0);
      }
      plan.profileFollowerCounts = new Map(entries);
      dirty = true;
      return builder;
    },
    /**
     * Accounts (by index) that demo.test doesn't follow. Their feed posts stay on the home
     * timeline (the world is built as if they were followed, then they're unfollowed), so a test
     * can show a feed of authors the user doesn't follow.
     * @param {number[]} indices
     */
    withUnfollowed(indices = []) {
      for (const index of indices) requireInteger(index, 'withUnfollowed index', 0);
      plan.unfollowed = new Set(indices);
      dirty = true;
      return builder;
    },
    /**
     * A custom feed (a feed generator by the first account, named `name`, default
     * 'Everything'), pinned before Following, so it is the home page's first tab. It serves the
     * home timeline's posts, in `order(entries)` when given (entries are post URIs and
     * `{repostOf, by, at}` reposts, newest first). Unlike Following, bsky.app doesn't group a
     * custom feed's posts by thread, so a thread's replies can show as separate items.
     */
    withCustomFeed(opts = {}) {
      if (opts.order !== undefined && typeof opts.order !== 'function') {
        throw new Error('withCustomFeed order must be a function');
      }
      plan.customFeed = { ...opts };
      dirty = true;
      return builder;
    },
    /**
     * Trending topics, in list order (getTrends), each with its topic feed (getFeed). `posts` is
     * how many posts to make, a minute apart from a minute ago, by the accounts in turn, or one
     * `addPost` spec per post (each field optional). Topic posts stay out of the home timeline.
     * A test can edit `world.trends` and `world.topicFeeds` afterwards.
     * @param {{id: string, name: string, category?: string, posts?: number|object[]}[]} topics
     */
    withTrends(topics = []) {
      const ids = new Set();
      for (const { id, name, posts = 0 } of topics) {
        if (!id || !name) throw new Error('withTrends: each topic needs an id and a name');
        if (!Array.isArray(posts)) requireInteger(posts, 'withTrends posts', 0);
        if (ids.has(id)) throw new Error(`withTrends: topic id "${id}" is given twice`);
        ids.add(id);
      }
      plan.trends = [...topics];
      dirty = true;
      return builder;
    },
    /**
     * Change the finished world, for what the other methods don't cover: posts that refer to a
     * topic's, feed posts a topic lists too, saved posts. `edit(world, refs)` runs at every build,
     * after everything else and after earlier edits; what it returns is added to `refs()`.
     * @param {(world: World, refs: object) => object|void} edit
     */
    withEdit(edit) {
      if (typeof edit !== 'function') throw new Error('withEdit needs a function');
      plan.edits.push(edit);
      dirty = true;
      return builder;
    },
    /** The world, with `world.me` the demo.test account. Calls after it start a new world. */
    build() {
      built = construct();
      dirty = false;
      return built.world;
    },
    /**
     * Stable URIs for assertions, from the world `build()` made (it builds one if needed):
     * `feed` (feed order, newest first), `selfThread` (in order, only with `withSelfThread`; with
     * its `otherReplyAt`, `selfThreadReplies` too),
     * `replies` (feed index to all reply URIs, in creation order), `topLevelReplies` (the same without nested ones), `reposts` and `links` (the URIs of the feed posts
     * reposted or given a card), `quotes` (the new quoting posts) and `muted` (the word's post).
     */
    refs() {
      if (built && dirty)
        throw new Error('refs() is stale: call build() after changing the builder');
      if (!built) builder.build();
      return built.refs;
    },
  };
  return builder;
}
