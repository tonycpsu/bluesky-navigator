// threadMedia.js - The images, videos and link previews of an unrolled thread, for the media viewer
//
// Pure: it works on the posts the unroll got from the API.

import {
  extractAllImages,
  extractExternalLink,
  extractVideo,
  urlForPost,
} from './postFormatting.js';

/**
 * A thread's own media in reading order (what its posts quote is left out). A link card counts
 * when it has a preview image.
 * @param {Array<Object>} posts - The thread's post views, first to last
 * @returns {Array<{kind: 'image'|'video'|'link', thumb: string|null, fullsize: string|null, alt: string,
 *   postIndex: number, postCount: number, imageIndex: number, postUrl: string,
 *   link?: {uri: string, title: string, description: string, domain: string}}>} `imageIndex`
 *   counts within the post
 */
export function threadMedia(posts) {
  return posts.flatMap((post, postIndex) => {
    const common = { postIndex, postCount: posts.length, postUrl: urlForPost(post) };
    const images = extractAllImages(post.embed);
    if (images.length) {
      return images.map(({ thumb, fullsize, alt }, imageIndex) => ({
        kind: 'image',
        thumb,
        fullsize,
        alt,
        imageIndex,
        ...common,
      }));
    }
    const video = extractVideo(post.embed);
    if (video) {
      const { thumbnail, alt } = video;
      return [{ kind: 'video', thumb: thumbnail, fullsize: null, alt, imageIndex: 0, ...common }];
    }
    const link = extractExternalLink(post.embed);
    if (!link?.thumb || !link.uri) return [];
    return [
      { kind: 'link', thumb: link.thumb, fullsize: null, alt: '', imageIndex: 0, link, ...common },
    ];
  });
}

/**
 * Where the media viewer starts for a post of the thread: its first media, or -1
 * without one. With `postIndex` null (the thread is read as one post) the thread's first.
 */
export function firstMediaOf(media, postIndex) {
  if (postIndex == null) return media.length ? 0 : -1;
  return media.findIndex((entry) => entry.postIndex === postIndex);
}

/**
 * Whether bsky.app's own viewer does for this media: it is in the thread's first post, bsky.app
 * renders that post, and no other post of the thread has media to go on to. A video there plays
 * in place, which the media viewer can't do; a link preview bsky.app has no viewer for.
 */
export function nativeViewerCovers(media, index) {
  const entry = media[index];
  if (entry?.postIndex !== 0 || entry.kind === 'link') return false;
  return entry.kind === 'video' || media.every((other) => other.postIndex === 0);
}

/**
 * The media viewer's entry for a link card bsky.app rendered (in a post that is not a thread the
 * script unrolled, whose API view it doesn't have). Null when it isn't a web link.
 * @param {{href: string, label: string|null, texts: string[], thumb: string}} card - The card's
 *   link, accessible name (its title), lines of text and preview image
 */
export function linkMediaFromCard({ href, label, texts, thumb }) {
  if (!/^https?:/i.test(href)) return null;
  const domain = new URL(href).hostname.replace(/^www\./, '');
  const lines = texts.map((text) => text.trim()).filter(Boolean);
  const title = label?.trim() || lines[0] || domain;
  const isDomain = (line) => line.replace(/^www\./, '') === domain;
  const description = lines.find((line) => line !== title && !isDomain(line)) ?? '';
  return {
    kind: 'link',
    thumb,
    fullsize: null,
    alt: '',
    postIndex: 0,
    postCount: 1,
    imageIndex: 0,
    postUrl: href,
    link: { uri: href, title, description, domain },
  };
}

/**
 * The image a Bluesky CDN URL is of, whatever its size: "<did>/<cid>", or null.
 * (https://cdn.bsky.app/img/feed_thumbnail/plain/<did>/<cid>@jpeg)
 */
export function imageKeyOfUrl(url) {
  const match = /\/img\/[^/]+\/plain\/([^/]+)\/([^/@?#]+)/.exec(url || '');
  return match ? `${decodeURIComponent(match[1])}/${match[2]}` : null;
}
