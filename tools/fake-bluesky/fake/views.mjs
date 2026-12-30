import { blobCidFor, cidFor, rkeyFor } from '../world/ids.mjs';

const CDN = 'https://cdn.bsky.app/img';
const VIDEO = 'https://video.bsky.app/watch';

function imageUrl(kind, did, key) {
  return `${CDN}/${kind}/plain/${did}/${key}@jpeg`;
}

function account(world, did) {
  const found = world.accounts.get(did);
  if (!found) throw new Error(`Unknown account: ${did}`);
  return found;
}

function followUri(world, did) {
  return `at://${world.me}/app.bsky.graph.follow/${rkeyFor(`follow:${did}`)}`;
}

function blockUri(world, did) {
  return `at://${world.me}/app.bsky.graph.block/${rkeyFor(`block:${did}`)}`;
}

function viewerState(world, did) {
  const viewer = {
    muted: world.mutes.has(did),
    mutedOnlyReposts: false,
    mutedOnlyQuoteposts: false,
    blockedBy: false,
  };
  if (world.follows.has(did)) viewer.following = followUri(world, did);
  if (world.blocks.has(did)) viewer.blocking = blockUri(world, did);
  return viewer;
}

function associated(world, did, extra = {}) {
  return {
    ...extra,
    activitySubscription: { allowSubscriptions: 'followers' },
    chat: { allowIncoming: did === world.me ? 'none' : 'following' },
  };
}

export function profileViewBasic(world, did) {
  const a = account(world, did);
  return {
    $type: 'app.bsky.actor.defs#profileViewBasic',
    did,
    handle: a.handle,
    displayName: a.displayName,
    avatar: imageUrl('avatar', did, a.avatarKey),
    associated: associated(world, did),
    viewer: viewerState(world, did),
    labels: [],
    createdAt: a.createdAt,
  };
}

/** An account as a notification has it: bsky.app refuses the basic kind there. */
export function profileView(world, did) {
  const { description, createdAt } = account(world, did);
  return {
    ...profileViewBasic(world, did),
    $type: 'app.bsky.actor.defs#profileView',
    description,
    indexedAt: createdAt,
  };
}

export function profileViewDetailed(world, did) {
  const a = account(world, did);
  return {
    $type: 'app.bsky.actor.defs#profileViewDetailed',
    did,
    handle: a.handle,
    displayName: a.displayName,
    description: a.description,
    // No banner: it is optional, bsky.app draws a plain color block without one, and no scene
    // opens a profile page, where it would show.
    avatar: imageUrl('avatar', did, a.avatarKey),
    followersCount: a.followersCount,
    followsCount: a.followsCount,
    postsCount: a.postsCount,
    associated: associated(world, did, { lists: 0, feedgens: 0, starterPacks: 0, labeler: false }),
    viewer: viewerState(world, did),
    labels: [],
    createdAt: a.createdAt,
    indexedAt: a.createdAt,
  };
}

/** A record keeps its reference to a post deleted since. */
function strongRef(world, uri) {
  return { uri, cid: world.posts.get(uri)?.cid ?? cidFor(uri) };
}

function blobRef(key) {
  return {
    $type: 'blob',
    ref: { $link: blobCidFor(key) },
    mimeType: 'image/jpeg',
    size: 90_000,
  };
}

function recordEmbed(world, embed) {
  if (embed.type === 'images') {
    return {
      $type: 'app.bsky.embed.images',
      images: embed.images.map((image) => ({
        alt: image.alt ?? '',
        aspectRatio: { width: image.width, height: image.height },
        image: blobRef(image.key),
      })),
    };
  }
  if (embed.type === 'external') {
    const external = { uri: embed.uri, title: embed.title, description: embed.description };
    if (embed.thumbKey) external.thumb = blobRef(embed.thumbKey);
    return { $type: 'app.bsky.embed.external', external };
  }
  if (embed.type === 'video') {
    return {
      $type: 'app.bsky.embed.video',
      ...(embed.alt && { alt: embed.alt }),
      aspectRatio: { width: embed.width, height: embed.height },
      video: { ...blobRef(`video:${embed.key}`), mimeType: 'video/mp4' },
    };
  }
  const record = { $type: 'app.bsky.embed.record', record: strongRef(world, embed.uri) };
  if (embed.type === 'recordWithMedia') {
    return {
      $type: 'app.bsky.embed.recordWithMedia',
      record,
      media: recordEmbed(world, embed.media),
    };
  }
  return record;
}

function recordFor(world, post) {
  const record = {
    $type: 'app.bsky.feed.post',
    text: post.text,
    createdAt: post.createdAt,
    langs: ['en'],
  };
  if (post.facets) record.facets = post.facets;
  if (post.reply) {
    record.reply = {
      root: strongRef(world, post.reply.root),
      parent: strongRef(world, post.reply.parent),
    };
  }
  if (post.embed) record.embed = recordEmbed(world, post.embed);
  return record;
}

function indexedAt(post) {
  return new Date(Date.parse(post.createdAt) + 1000).toISOString();
}

/**
 * The view of a media embed (images, external or video) of a post by `authorDid`. A video's
 * thumbnail is `video.bsky.app/watch/<did>/<key>/thumbnail.jpg`: the real one has the video's
 * CID where the fake puts the photo key, so the route can answer it with the vendored photo.
 */
function mediaView(authorDid, embed) {
  if (embed.type === 'images') {
    return {
      $type: 'app.bsky.embed.images#view',
      images: embed.images.map((image) => ({
        thumb: imageUrl('feed_thumbnail', authorDid, image.key),
        fullsize: imageUrl('feed_fullsize', authorDid, image.key),
        alt: image.alt ?? '',
        aspectRatio: { width: image.width, height: image.height },
      })),
    };
  }
  if (embed.type === 'external') {
    const external = { uri: embed.uri, title: embed.title, description: embed.description };
    if (embed.thumbKey) external.thumb = imageUrl('feed_thumbnail', authorDid, embed.thumbKey);
    return { $type: 'app.bsky.embed.external#view', external };
  }
  if (embed.type === 'video') {
    const cid = blobCidFor(`video:${embed.key}`);
    return {
      $type: 'app.bsky.embed.video#view',
      cid,
      playlist: `${VIDEO}/${authorDid}/${cid}/playlist.m3u8`,
      thumbnail: `${VIDEO}/${authorDid}/${embed.key}/thumbnail.jpg`,
      ...(embed.alt && { alt: embed.alt }),
      aspectRatio: { width: embed.width, height: embed.height },
    };
  }
  return undefined;
}

/**
 * The `app.bsky.embed.record#view` of a quote of `uri`. `state` makes it one of the views a
 * quote can't show: `'blocked'` (viewBlocked), `'notFound'` (viewNotFound) or `'detached'`
 * (viewDetached: the quoted author removed the quote).
 */
function quoteView(world, uri, state) {
  const quoted = world.posts.get(uri);
  let record;
  if (!quoted || state === 'notFound') {
    record = { $type: 'app.bsky.embed.record#viewNotFound', uri, notFound: true };
  } else if (state === 'blocked') {
    record = {
      $type: 'app.bsky.embed.record#viewBlocked',
      uri,
      blocked: true,
      author: {
        did: quoted.authorDid,
        viewer: {
          blockedBy: false,
          blocking: blockUri(world, quoted.authorDid),
        },
      },
    };
  } else if (state === 'detached') {
    record = { $type: 'app.bsky.embed.record#viewDetached', uri, detached: true };
  } else {
    const nested = embedView(world, quoted);
    record = {
      $type: 'app.bsky.embed.record#viewRecord',
      uri: quoted.uri,
      cid: quoted.cid,
      author: profileViewBasic(world, quoted.authorDid),
      value: recordFor(world, quoted),
      labels: [],
      likeCount: quoted.likeCount,
      replyCount: quoted.replyCount,
      repostCount: quoted.repostCount,
      quoteCount: quoted.quoteCount,
      indexedAt: indexedAt(quoted),
      ...(nested && { embeds: [nested] }),
    };
  }
  return { $type: 'app.bsky.embed.record#view', record };
}

function embedView(world, post) {
  const embed = post.embed;
  if (!embed) return undefined;
  if (embed.type === 'quote') return quoteView(world, embed.uri, embed.state);
  if (embed.type === 'recordWithMedia') {
    const { record } = quoteView(world, embed.uri, embed.state);
    return {
      $type: 'app.bsky.embed.recordWithMedia#view',
      record: { record },
      media: mediaView(post.authorDid, embed.media),
    };
  }
  return mediaView(post.authorDid, embed);
}

function interactionUri(world, flag, collection, uri) {
  return typeof flag === 'string'
    ? flag
    : `at://${world.me}/${collection}/${rkeyFor(`${collection}:${uri}`)}`;
}

export function postView(world, uri) {
  const post = world.posts.get(uri);
  if (!post) throw new Error(`Unknown post: ${uri}`);
  const bookmarked = world.bookmarks.includes(uri);
  const viewer = { bookmarked, threadMuted: false, embeddingDisabled: false };
  if (post.viewer.like)
    viewer.like = interactionUri(world, post.viewer.like, 'app.bsky.feed.like', uri);
  if (post.viewer.repost)
    viewer.repost = interactionUri(world, post.viewer.repost, 'app.bsky.feed.repost', uri);
  const view = {
    $type: 'app.bsky.feed.defs#postView',
    uri: post.uri,
    cid: post.cid,
    author: profileViewBasic(world, post.authorDid),
    record: recordFor(world, post),
    bookmarkCount: 0,
    replyCount: post.replyCount,
    repostCount: post.repostCount,
    likeCount: post.likeCount,
    quoteCount: post.quoteCount,
    indexedAt: indexedAt(post),
    labels: [],
    viewer,
  };
  if (post.viewCount !== undefined) view.viewCount = post.viewCount;
  if (post.editedAt) view.editedAt = post.editedAt;
  const embed = embedView(world, post);
  if (embed) view.embed = embed;
  return view;
}

function notFound(uri) {
  return { $type: 'app.bsky.feed.defs#notFoundPost', uri, notFound: true };
}

/** One timeline or author-feed item. `entry` is a post URI or `{repostOf, by, at}`. */
export function feedViewPost(world, entry) {
  const repost = typeof entry === 'string' ? undefined : entry;
  const uri = repost ? repost.repostOf : entry;
  const post = world.posts.get(uri);
  const item = { post: postView(world, uri) };
  if (post.reply) {
    const parent = world.posts.get(post.reply.parent);
    const viewOf = (uri) => (world.posts.has(uri) ? postView(world, uri) : notFound(uri));
    item.reply = { root: viewOf(post.reply.root), parent: viewOf(post.reply.parent) };
    const grandparent = world.posts.get(parent?.reply?.parent);
    if (grandparent) {
      item.reply.grandparentAuthor = profileViewBasic(world, grandparent.authorDid);
    }
  }
  if (repost) {
    item.reason = {
      $type: 'app.bsky.feed.defs#reasonRepost',
      by: profileViewBasic(world, repost.by),
      uri: `at://${repost.by}/app.bsky.feed.repost/${rkeyFor(`repost:${repost.by}:${uri}`)}`,
      cid: cidFor(`repost:${repost.by}:${uri}`),
      indexedAt: repost.at,
    };
  }
  return item;
}

function repliesOf(world, uri) {
  return [...world.posts.values()]
    .filter((p) => p.reply?.parent === uri)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

function ancestors(world, uri, height) {
  const post = world.posts.get(uri);
  if (!post?.reply) return undefined;
  const parentUri = post.reply.parent;
  if (!world.posts.has(parentUri)) return notFound(parentUri);
  if (height <= 0) return undefined;
  const node = { $type: 'app.bsky.feed.defs#threadViewPost', post: postView(world, parentUri) };
  const above = ancestors(world, parentUri, height - 1);
  if (above) node.parent = above;
  return node;
}

function descendants(world, uri, depth) {
  const node = {
    $type: 'app.bsky.feed.defs#threadViewPost',
    post: postView(world, uri),
    replies: [],
    threadContext: {},
  };
  const replies = repliesOf(world, uri);
  if (depth > 0) node.replies = replies.map((p) => descendants(world, p.uri, depth - 1));
  // Like the real AppView, a post cut off by the depth limit has no replies key at all
  else if (replies.length > 0) delete node.replies;
  return node;
}

/** The `thread` of `app.bsky.feed.getPostThread`. */
export function threadView(world, uri, { depth = 6, parentHeight = 80 } = {}) {
  if (!world.posts.has(uri)) return notFound(uri);
  const node = descendants(world, uri, depth);
  const parent = ancestors(world, uri, parentHeight);
  if (parent) node.parent = parent;
  return node;
}

function sortReplies(replies, sort) {
  const byTime = (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (sort === 'oldest') return replies;
  if (sort === 'newest') return [...replies].sort((a, b) => byTime(b, a));
  return [...replies].sort((a, b) => b.likeCount - a.likeCount || byTime(a, b));
}

/**
 * The body of `app.bsky.unspecced.getPostThreadV2`: a flat list of `{depth, uri, value}` with
 * ancestors first (negative depths), the anchor at depth 0, then replies in pre-order.
 * Returns `undefined` when the anchor is unknown.
 */
export function threadViewV2(
  world,
  uri,
  { above = true, below = 6, branchingFactor = 10, sort = 'top' } = {}
) {
  const anchor = world.posts.get(uri);
  if (!anchor) return undefined;
  const rootUri = anchor.reply?.root ?? uri;
  const opAuthor = (world.posts.get(rootUri) ?? anchor).authorDid;
  const item = (post, depth, { moreParents = false, moreReplies = 0 } = {}) => ({
    depth,
    uri: post.uri,
    value: {
      $type: 'app.bsky.unspecced.defs#threadItemPost',
      post: postView(world, post.uri),
      moreParents,
      moreReplies,
      opThread: post.authorDid === opAuthor,
      hiddenByThreadgate: false,
      mutedByViewer: false,
    },
  });

  const thread = [];
  const parents = [];
  if (above) {
    for (let cur = anchor; cur.reply; ) {
      const parent = world.posts.get(cur.reply.parent);
      if (!parent) break;
      parents.unshift(parent);
      cur = parent;
    }
  }
  const topmost = parents[0] ?? anchor;
  parents.forEach((post, index) =>
    thread.push(
      item(post, index - parents.length, {
        moreParents: post === topmost && Boolean(post.reply) && !world.posts.has(post.reply.parent),
      })
    )
  );

  const visit = (post, depth) => {
    const children = sortReplies(repliesOf(world, post.uri), sort);
    // As in the lexicon: branchingFactor limits each level except the anchor's direct
    // replies, which are all returned
    let shown = children;
    if (depth >= below) shown = [];
    else if (depth > 0) shown = children.slice(0, branchingFactor);
    thread.push(
      item(post, depth, {
        moreParents: post === anchor && !above && Boolean(post.reply),
        moreReplies: children.length - shown.length,
      })
    );
    for (const child of shown) visit(child, depth + 1);
  };
  visit(anchor, 0);
  return { hasOtherReplies: false, thread };
}
