import test from 'node:test';
import assert from 'node:assert/strict';
import {
  actionLabel,
  extractExternalLink,
  extractImages,
  extractQuotedPost,
  extractVideo,
  formatPost,
} from '../../src/handlers/postFormatting.js';

const image = (key, extra = {}) => ({
  thumb: `https://cdn.bsky.app/img/feed_thumbnail/plain/did:plc:x/${key}@jpeg`,
  fullsize: `https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:x/${key}@jpeg`,
  alt: `Alt ${key}`,
  aspectRatio: { width: 1200, height: 800 },
  ...extra,
});
const imagesView = (n) => ({
  $type: 'app.bsky.embed.images#view',
  images: Array.from({ length: n }, (_, i) => image(`k${i}`)),
});
const videoView = {
  $type: 'app.bsky.embed.video#view',
  cid: 'bafkrei',
  playlist: 'https://video.bsky.app/watch/did/cid/playlist.m3u8',
  thumbnail: 'https://video.bsky.app/watch/did/cid/thumbnail.jpg',
  alt: 'A clip',
  aspectRatio: { width: 1280, height: 720 },
};
const externalView = {
  $type: 'app.bsky.embed.external#view',
  external: {
    uri: 'https://www.example.test/page',
    title: 'Title',
    description: 'Desc',
    thumb: 'https://cdn.bsky.app/img/feed_thumbnail/plain/did/x@jpeg',
  },
};
const viewRecord = (embeds) => ({
  $type: 'app.bsky.embed.record#viewRecord',
  uri: 'at://did:plc:q/app.bsky.feed.post/3quoted',
  cid: 'c',
  author: {
    did: 'did:plc:q',
    handle: 'q.test',
    displayName: 'Q',
    avatar: 'https://cdn.bsky.app/a',
  },
  value: { text: 'Quoted text', createdAt: '2026-01-01T00:00:00.000Z' },
  ...(embeds && { embeds }),
});
const recordView = (record) => ({ $type: 'app.bsky.embed.record#view', record });

test('extractImages: one image keeps its size, a grid crops, links go to the full size', () => {
  const one = extractImages(imagesView(1));
  assert.equal(one.layout, 1);
  assert.equal(one.more, 0);
  assert.deepEqual(one.images[0], {
    thumb: image('k0').thumb,
    fullsize: image('k0').fullsize,
    alt: 'Alt k0',
    width: 1200,
    height: 800,
  });
  const four = extractImages(imagesView(4));
  assert.equal(four.layout, 4);
  assert.ok(four.images.every((img) => img.width === null && img.height === null));
});

test('extractImages reads gallery views and caps at four with a count of the rest', () => {
  const gallery = {
    $type: 'app.bsky.embed.gallery#view',
    items: Array.from({ length: 6 }, (_, i) => ({
      $type: 'app.bsky.embed.gallery#viewImage',
      thumbnail: `https://cdn.bsky.app/t${i}`,
      fullsize: `https://cdn.bsky.app/f${i}`,
      alt: '',
    })),
  };
  const result = extractImages(gallery);
  assert.equal(result.images.length, 4);
  assert.equal(result.more, 2);
  assert.equal(result.images[0].thumb, 'https://cdn.bsky.app/t0');
});

test('extractImages drops non-http URLs and odd sizes', () => {
  const view = {
    $type: 'app.bsky.embed.images#view',
    images: [
      image('a', { thumb: 'javascript:alert(1)' }),
      image('b', { fullsize: 'data:x', aspectRatio: { width: '1;x', height: 2 } }),
    ],
  };
  const result = extractImages(view);
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].fullsize, result.images[0].thumb);
  assert.equal(result.images[0].width, null);
  assert.equal(extractImages(externalView), null);
  assert.equal(extractImages(null), null);
});

test('extractVideo gives the poster, alt text and size', () => {
  assert.deepEqual(extractVideo(videoView), {
    thumbnail: videoView.thumbnail,
    playlist: videoView.playlist ?? null,
    alt: 'A clip',
    width: 1280,
    height: 720,
  });
  assert.equal(extractVideo({ ...videoView, thumbnail: 'javascript:x' }).thumbnail, null);
  assert.equal(extractVideo({ ...videoView, playlist: 'javascript:x' }).playlist, null);
  assert.equal(extractVideo(imagesView(1)), null);
});

test('recordWithMedia: the media is the post media, the record is the quote', () => {
  const embed = {
    $type: 'app.bsky.embed.recordWithMedia#view',
    media: videoView,
    record: { record: viewRecord() },
  };
  assert.equal(extractVideo(embed).alt, 'A clip');
  assert.equal(extractImages(embed), null);
  assert.equal(extractQuotedPost(embed).text, 'Quoted text');
  const withLink = { ...embed, media: externalView };
  assert.equal(extractExternalLink(withLink).domain, 'example.test');
});

test('extractQuotedPost gives the quoted post with its own media one level deep', () => {
  const quote = extractQuotedPost(recordView(viewRecord([imagesView(2)])));
  assert.equal(quote.handle, 'q.test');
  assert.equal(quote.displayName, 'Q');
  assert.equal(quote.postUrl, 'https://bsky.app/profile/q.test/post/3quoted');
  assert.equal(quote.images.images.length, 2);
  assert.equal(quote.video, null);
  assert.equal(quote.external, null);

  const withVideo = extractQuotedPost(recordView(viewRecord([videoView])));
  assert.equal(withVideo.video.thumbnail, videoView.thumbnail);
  const withLink = extractQuotedPost(recordView(viewRecord([externalView])));
  assert.deepEqual(withLink.external, { title: 'Title', domain: 'example.test' });
  // A quote inside the quoted post is not shown
  const nested = extractQuotedPost(recordView(viewRecord([recordView(viewRecord())])));
  assert.equal(nested.images, null);
  assert.equal(nested.external, null);
});

test('extractQuotedPost labels quotes it cannot show', () => {
  const uri = 'at://did:plc:q/app.bsky.feed.post/3x';
  const label = (record) => extractQuotedPost(recordView(record));
  assert.deepEqual(
    label({
      $type: 'app.bsky.embed.record#viewBlocked',
      uri,
      blocked: true,
      author: { did: 'did:plc:q' },
    }),
    { unavailable: 'Blocked post' }
  );
  assert.deepEqual(label({ $type: 'app.bsky.embed.record#viewNotFound', uri, notFound: true }), {
    unavailable: 'Deleted post',
  });
  assert.deepEqual(label({ $type: 'app.bsky.embed.record#viewDetached', uri, detached: true }), {
    unavailable: 'Removed by author',
  });
  assert.deepEqual(
    label({ $type: 'app.bsky.feed.defs#generatorView', uri, displayName: 'Cats', creator: {} }),
    { unavailable: 'Feed: Cats' }
  );
  assert.equal(extractQuotedPost(imagesView(1)), null);
});

test('formatPost carries the like and repost state and labels', () => {
  const post = {
    cid: 'c1',
    uri: 'at://did:plc:x/app.bsky.feed.post/abc',
    author: { handle: 'a.test', displayName: 'A', avatar: '' },
    record: { text: 'hi', createdAt: '2026-01-01T00:00:00.000Z' },
    embed: imagesView(1),
    viewer: { like: 'at://did:plc:me/app.bsky.feed.like/l1' },
    replyCount: 0,
    repostCount: 1,
    likeCount: 1500,
  };
  const data = formatPost(post);
  assert.equal(data.uri, post.uri);
  assert.equal(data.cid, 'c1');
  assert.equal(data.liked, true);
  assert.equal(data.likeUri, post.viewer.like);
  assert.equal(data.likeCount, '1.5K');
  assert.equal(data.likeCountRaw, 1500);
  assert.equal(data.likeLabel, 'Unlike (1500 likes)');
  assert.equal(data.reposted, false);
  assert.equal(data.repostLabel, 'Repost or quote post (1 repost)');
  assert.equal(data.images.layout, 1);
  assert.equal(data.actionsDisabled, false);
  const off = formatPost(post, { actionsDisabledReason: 'No login' });
  assert.equal(off.actionsDisabled, true);
  assert.equal(off.actionsDisabledReason, 'No login');
});

test('actionLabel names what pressing the button does', () => {
  assert.equal(actionLabel('like', false, 0), 'Like (0 likes)');
  assert.equal(actionLabel('like', true, 2), 'Unlike (2 likes)');
  // The repost button opens a menu of both
  assert.equal(actionLabel('repost', false, 3), 'Repost or quote post (3 reposts)');
  assert.equal(actionLabel('repost', true, 1), 'Undo repost or quote post (1 repost)');
});

test('a like or repost whose record is unknown shows as made', () => {
  const post = {
    uri: 'at://did:plc:bob/app.bsky.feed.post/p1',
    cid: 'c',
    author: { handle: 'bob.test' },
    record: { text: '', createdAt: '2026-01-01T00:00:00.000Z' },
    viewer: { like: true, repost: true },
  };
  const { liked, likeUri, reposted, repostUri } = formatPost(post);
  assert.deepEqual(
    { liked, likeUri, reposted, repostUri },
    {
      liked: true,
      likeUri: '',
      reposted: true,
      repostUri: '',
    }
  );
});
