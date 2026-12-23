import test from 'node:test';
import assert from 'node:assert/strict';
import {
  firstMediaOf,
  imageKeyOfUrl,
  linkMediaFromCard,
  nativeViewerCovers,
  threadMedia,
} from '../../src/handlers/threadMedia.js';

const cdn = (size, cid) => `https://cdn.bsky.app/img/${size}/plain/did:plc:a/${cid}@jpeg`;
const image = (cid) => ({
  thumb: cdn('feed_thumbnail', cid),
  fullsize: cdn('feed_fullsize', cid),
  alt: `alt ${cid}`,
});
const images = (...cids) => ({ $type: 'app.bsky.embed.images#view', images: cids.map(image) });
const video = {
  $type: 'app.bsky.embed.video#view',
  playlist: 'https://video.bsky.app/p.m3u8',
  thumbnail: 'https://video.bsky.app/t.jpg',
};
const quote = { $type: 'app.bsky.embed.record#view', record: { embeds: [images('quoted')] } };
const post = (rkey, embed) => ({
  uri: `at://did:plc:a/app.bsky.feed.post/${rkey}`,
  author: { handle: 'a.test' },
  embed,
});

test("threadMedia lists every post's own media in order", () => {
  const media = threadMedia([
    post('1', images('a', 'b')),
    post('2'),
    post('3', video),
    post('4', quote),
    post('5', { $type: 'app.bsky.embed.recordWithMedia#view', record: {}, media: images('c') }),
  ]);
  assert.deepEqual(
    media.map((m) => [m.kind, m.postIndex, m.imageIndex]),
    [
      ['image', 0, 0],
      ['image', 0, 1],
      ['video', 2, 0],
      ['image', 4, 0],
    ]
  );
  assert.equal(media[1].fullsize, cdn('feed_fullsize', 'b'));
  assert.equal(media[1].alt, 'alt b');
  assert.equal(media[2].postUrl, 'https://bsky.app/profile/a.test/post/3');
  assert.equal(media[3].postCount, 5);
});

test('threadMedia includes link cards that have a preview image', () => {
  const card = (external) => ({ $type: 'app.bsky.embed.external#view', external });
  const link = { uri: 'https://www.example.com/a', title: 'A page', description: 'About' };
  const media = threadMedia([
    post('1', card(link)),
    post('2', card({ ...link, thumb: cdn('feed_thumbnail', 'card') })),
    post('3', card({ ...link, uri: 'javascript:alert(1)', thumb: cdn('feed_thumbnail', 'x') })),
  ]);
  assert.equal(media.length, 1);
  assert.equal(media[0].kind, 'link');
  assert.equal(media[0].postIndex, 1);
  assert.equal(media[0].link.uri, 'https://www.example.com/a');
  assert.equal(media[0].link.domain, 'example.com');
});

test('threadMedia keeps the images of a gallery beyond the four a post shows', () => {
  const items = ['a', 'b', 'c', 'd', 'e', 'f'].map((cid) => ({
    thumbnail: cdn('feed_thumbnail', cid),
    fullsize: cdn('feed_fullsize', cid),
  }));
  const media = threadMedia([post('1', { $type: 'app.bsky.embed.gallery#view', items })]);
  assert.equal(media.length, 6);
});

test("firstMediaOf finds a post's first media, or the thread's", () => {
  const media = threadMedia([post('1'), post('2', images('a', 'b')), post('3', images('c'))]);
  assert.equal(firstMediaOf(media, 0), -1);
  assert.equal(firstMediaOf(media, 1), 0);
  assert.equal(firstMediaOf(media, 2), 2);
  assert.equal(firstMediaOf(media, null), 0);
  assert.equal(firstMediaOf([], null), -1);
});

test("nativeViewerCovers media only the first post has, and that post's video", () => {
  const only = threadMedia([post('1', images('a', 'b')), post('2')]);
  assert.equal(nativeViewerCovers(only, 1), true);
  const both = threadMedia([post('1', images('a')), post('2', images('b'))]);
  assert.equal(nativeViewerCovers(both, 0), false);
  assert.equal(nativeViewerCovers(both, 1), false);
  const withVideo = threadMedia([post('1', video), post('2', images('b'))]);
  assert.equal(nativeViewerCovers(withVideo, 0), true);
  assert.equal(nativeViewerCovers(both, -1), false);
});

test('nativeViewerCovers never a link preview: bsky.app would open its page', () => {
  const external = { uri: 'https://example.com/', title: 'T', thumb: cdn('feed_thumbnail', 'x') };
  const media = threadMedia([
    post('1', { $type: 'app.bsky.embed.external#view', external }),
    post('2'),
  ]);
  assert.equal(nativeViewerCovers(media, 0), false);
});

test('linkMediaFromCard reads a card bsky.app rendered', () => {
  const card = {
    href: 'https://www.example.com/a',
    label: 'A page',
    texts: ['A page', 'About it', 'example.com'],
    thumb: cdn('feed_thumbnail', 'x'),
  };
  const { kind, link } = linkMediaFromCard(card);
  assert.equal(kind, 'link');
  assert.deepEqual(link, {
    uri: card.href,
    title: 'A page',
    description: 'About it',
    domain: 'example.com',
  });
  const bare = linkMediaFromCard({ ...card, label: null, texts: ['A page', 'www.example.com'] });
  assert.equal(bare.link.title, 'A page');
  assert.equal(bare.link.description, '');
  assert.equal(linkMediaFromCard({ ...card, href: 'mailto:a@example.com' }), null);
});

test('imageKeyOfUrl names an image whatever its size', () => {
  assert.equal(imageKeyOfUrl(cdn('feed_thumbnail', 'x')), 'did:plc:a/x');
  assert.equal(imageKeyOfUrl(cdn('feed_fullsize', 'x')), 'did:plc:a/x');
  assert.equal(
    imageKeyOfUrl('https://cdn.bsky.app/img/feed_thumbnail/plain/did%3Aplc%3Aa/x'),
    'did:plc:a/x'
  );
  assert.equal(imageKeyOfUrl('https://example.com/a.jpg'), null);
  assert.equal(imageKeyOfUrl(null), null);
});
