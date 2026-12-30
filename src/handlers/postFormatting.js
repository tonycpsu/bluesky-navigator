// postFormatting.js - Post text formatting and facet processing utilities
/* global TextDecoder */

import { format } from 'date-fns';
import constants from '../constants.js';
import { escapeHtml } from '../utils.js';
import { bellHtml, bellInfoOf } from '../watch/replyBell.js';

/**
 * Returns the URL string if it parses as an http(s) URL, otherwise null.
 * Used to block javascript:, data:, and other non-web schemes from hrefs.
 * @param {string} url - Candidate URL
 * @returns {string|null} The original URL string, or null if not http(s)
 */
export function safeHttpUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/**
 * Converts a URL to an embeddable HTML format for supported platforms.
 * Non-http(s) URLs are rendered as escaped plain text.
 * @param {string} url - The URL to convert
 * @returns {string} HTML embed code or a simple link
 */
export function convertToEmbed(url) {
  const label = escapeHtml(url);
  const safeUrl = safeHttpUrl(url);
  if (!safeUrl) return label;
  const href = escapeHtml(safeUrl);

  // Match providers on the parsed hostname (exact or subdomain), not a substring of
  // the whole URL — otherwise e.g. netflix.com would match "x.com".
  const host = new URL(safeUrl).hostname.toLowerCase();
  const isHost = (...domains) => domains.some((d) => host === d || host.endsWith(`.${d}`));

  try {
    let embedHtml = '';

    // YouTube Embed
    if (isHost('youtube.com', 'youtu.be')) {
      const videoId = safeUrl.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w-]+)/)?.[1];
      if (videoId) {
        embedHtml = `<iframe width="320" height="200" src="https://www.youtube.com/embed/${videoId}" frameborder="0" allowfullscreen></iframe>`;
      }
    }

    // Twitter/X Embed
    else if (isHost('twitter.com', 'x.com')) {
      embedHtml = `<blockquote class="twitter-tweet"><a href="${href}"></a></blockquote>
                         <script async src="https://platform.twitter.com/widgets.js" charset="utf-8"></script>`;
    }

    // TikTok Embed
    else if (isHost('tiktok.com')) {
      embedHtml = `<blockquote class="tiktok-embed" cite="${href}" data-video-id="${escapeHtml(safeUrl.split('/').pop())}" style="max-width: 605px; min-width: 325px;">
                            <a href="${href}">Watch on TikTok</a>
                         </blockquote>
                         <script async src="https://www.tiktok.com/embed.js"></script>`;
    }

    // Instagram Embed
    else if (isHost('instagram.com') && new URL(safeUrl).pathname.startsWith('/p/')) {
      embedHtml = `<blockquote class="instagram-media" data-instgrm-permalink="${href}" data-instgrm-version="13">
                            <a href="${href}">View on Instagram</a>
                         </blockquote>
                         <script async src="https://www.instagram.com/embed.js"></script>`;
    }

    // Default: Just return a linked URL if not recognized
    return embedHtml || `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  } catch (error) {
    console.error('Error generating embed:', error);
    return `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  }
}

/**
 * Formats post text by converting facets (mentions, links, hashtags) to HTML.
 *
 * All post-derived content is HTML-escaped: plain-text segments, facet display
 * text, and attribute values. Link facets are only rendered as links when they
 * use http(s); anything else is rendered as escaped text.
 *
 * AT Protocol facet indices are UTF-8 byte offsets, so the text is encoded to
 * bytes, sliced by facet ranges, and each slice decoded back to a string.
 * Facets are processed in byteStart order; overlapping or out-of-range facets
 * are skipped.
 *
 * @param {Object} post - The post record object
 * @param {string} post.text - The raw post text
 * @param {Array} [post.facets] - Array of facet objects with byte-based indices
 * @returns {string} Safe HTML with clickable mentions, links, and hashtags
 *
 * @example
 * const post = {
 *   text: "Hi @alice check this",
 *   facets: [
 *     { index: { byteStart: 3, byteEnd: 9 }, features: [{ $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:...' }] }
 *   ]
 * };
 * formatPostText(post);
 * // => 'Hi <a href="https://bsky.app/profile/did:plc:..." class="mention">@alice</a> check this'
 */
export function formatPostText(post) {
  const text = typeof post?.text === 'string' ? post.text : '';
  if (!Array.isArray(post?.facets) || post.facets.length === 0) return escapeHtml(text);

  const bytes = new TextEncoder().encode(text);
  const decoder = new TextDecoder();
  const decode = (from, to) => decoder.decode(bytes.subarray(from, to));

  const facets = post.facets
    .filter((facet) => {
      const start = facet?.index?.byteStart;
      const end = facet?.index?.byteEnd;
      return (
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        start >= 0 &&
        end > start &&
        end <= bytes.length
      );
    })
    .sort((a, b) => a.index.byteStart - b.index.byteStart);

  let html = '';
  let cursor = 0;
  for (const facet of facets) {
    const { byteStart, byteEnd } = facet.index;
    if (byteStart < cursor) continue; // overlaps previous facet

    html += escapeHtml(decode(cursor, byteStart));
    const facetText = decode(byteStart, byteEnd);
    html += formatFacet(facet.features, facetText) ?? escapeHtml(facetText);
    cursor = byteEnd;
  }
  html += escapeHtml(decode(cursor, bytes.length));

  return html;
}

/**
 * Converts a facet's features to HTML, using the first recognized feature.
 * Returns null if no feature is recognized.
 * @private
 */
function formatFacet(features, facetText) {
  if (!Array.isArray(features)) return null;
  for (const feature of features) {
    const replacement = formatFacetFeature(feature, facetText);
    if (replacement !== null) return replacement;
  }
  return null;
}

/**
 * Converts a facet feature to its HTML representation.
 * @private
 */
function formatFacetFeature(feature, facetText) {
  switch (feature?.$type) {
    case 'app.bsky.richtext.facet#mention':
      return `<a href="https://bsky.app/profile/${escapeHtml(feature.did)}" class="mention">${escapeHtml(facetText)}</a>`;

    case 'app.bsky.richtext.facet#link':
      // Non-http(s) links (e.g. javascript:) are rendered as plain text
      return safeHttpUrl(feature.uri) ? convertToEmbed(feature.uri) : escapeHtml(facetText);

    case 'app.bsky.richtext.facet#tag':
      return `<a href="https://bsky.app/search?q=%23${escapeHtml(encodeURIComponent(feature.tag ?? ''))}" class="hashtag">${escapeHtml(facetText)}</a>`;

    default:
      return null;
  }
}

/**
 * Generates a Bluesky URL for a post.
 * @param {Object} post - The post object
 * @returns {string} The post URL
 */
export function urlForPost(post) {
  return `https://bsky.app/profile/${post.author.handle}/post/${post.uri.split('/').slice(-1)[0]}`;
}

const EMBED = {
  images: 'app.bsky.embed.images#view',
  gallery: 'app.bsky.embed.gallery#view',
  video: 'app.bsky.embed.video#view',
  external: 'app.bsky.embed.external#view',
  record: 'app.bsky.embed.record#view',
  recordWithMedia: 'app.bsky.embed.recordWithMedia#view',
};

/** Most images a post shows (images#view allows four; a gallery may hold more). */
const MAX_IMAGES = 4;

/**
 * The media part of an embed view: the embed itself, or a recordWithMedia's `media`.
 * @private
 */
function mediaOf(embed) {
  if (!embed) return null;
  if (embed.$type === EMBED.recordWithMedia || (embed.media && embed.record?.record)) {
    return embed.media || null;
  }
  return embed;
}

/**
 * `{width, height}` (positive integers) from a view's aspectRatio, for an img's width and height
 * attributes, or `{width: null, height: null}`. @private
 */
function sizeOf(aspectRatio) {
  const width = Math.round(Number(aspectRatio?.width));
  const height = Math.round(Number(aspectRatio?.height));
  const ok = (n) => Number.isFinite(n) && n > 0;
  return ok(width) && ok(height) ? { width, height } : { width: null, height: null };
}

/**
 * Every image of an images#view or gallery#view (or a recordWithMedia's media):
 * `{thumb, fullsize, alt, width, height}` each. Non-http(s) URLs are dropped.
 * @param {Object} embed - The post embed view
 * @returns {Array<Object>}
 */
export function extractAllImages(embed) {
  const media = mediaOf(embed);
  let items = [];
  if (Array.isArray(media?.images)) {
    items = media.images;
  } else if (media?.$type === EMBED.gallery && Array.isArray(media.items)) {
    items = media.items.map((img) => ({ ...img, thumb: img.thumbnail, fullsize: img.fullsize }));
  }
  return items
    .map((img) => {
      const thumb = safeHttpUrl(img.thumb);
      if (!thumb) return null;
      return {
        thumb,
        fullsize: safeHttpUrl(img.fullsize) || thumb,
        alt: typeof img.alt === 'string' ? img.alt : '',
        ...sizeOf(img.aspectRatio),
      };
    })
    .filter(Boolean);
}

/**
 * Image data for the templates from an images#view or gallery#view (or a recordWithMedia's
 * media): `{images: [{thumb, fullsize, alt, width, height}], layout, more}` for one to four
 * images, `more` counting any beyond four. A single image keeps its aspect ratio (width and
 * height); a grid crops. Non-http(s) URLs are dropped. Returns null without images.
 * @param {Object} embed - The post embed view
 * @returns {Object|null}
 */
export function extractImages(embed) {
  const images = extractAllImages(embed);
  if (images.length === 0) return null;
  const shown = images.slice(0, MAX_IMAGES);
  if (shown.length > 1) for (const image of shown) Object.assign(image, sizeOf(null));
  return { images: shown, layout: shown.length, more: images.length - shown.length };
}

/**
 * Video data for the templates from a video#view (or a recordWithMedia's media): the poster
 * and playlist (null if not an http(s) URL), its alt text and size. Returns null without a video.
 * @param {Object} embed - The post embed view
 * @returns {{thumbnail: string|null, playlist: string|null, alt: string, width: number|null, height: number|null}|null}
 */
export function extractVideo(embed) {
  const media = mediaOf(embed);
  if (!media || (media.$type !== EMBED.video && !media.playlist)) return null;
  const thumbnail = safeHttpUrl(media.thumbnail);
  return {
    thumbnail,
    playlist: safeHttpUrl(media.playlist),
    alt: typeof media.alt === 'string' ? media.alt : '',
    ...sizeOf(media.aspectRatio),
  };
}

/** The post URL for an at:// post URI and its author's handle (or DID). @private */
function postUrlFor(uri, actor) {
  const rkey = typeof uri === 'string' ? uri.split('/').pop() : '';
  if (!rkey || !actor) return null;
  return `https://bsky.app/profile/${encodeURIComponent(actor)}/post/${encodeURIComponent(rkey)}`;
}

/**
 * The quoted record of an embed view: a record#view's `record`, or a recordWithMedia's
 * `record.record`. @private
 */
function quotedRecordOf(embed) {
  if (!embed) return null;
  if (embed.$type === EMBED.recordWithMedia || (embed.media && embed.record?.record)) {
    return embed.record?.record || null;
  }
  if (embed.$type === EMBED.record || embed.record) return embed.record || null;
  return null;
}

/**
 * Extracts quoted post data from an embed (record#view or recordWithMedia#view).
 *
 * A quoted post gives `{avatar, displayName, handle, text, postUrl, images, video, external}`,
 * its own media one level deep (images, a video poster, a link card's title and domain; a quote
 * inside it is not shown). A quote that can't be shown gives `{unavailable: label}`: blocked,
 * not found, or detached (removed by its author). Quoted feeds, lists and other records give a
 * short label too.
 * @param {Object} embed - The post embed object
 * @returns {Object|null} Quoted post data or null
 */
export function extractQuotedPost(embed) {
  const record = quotedRecordOf(embed);
  if (!record) return null;

  if (record.blocked || record.$type === 'app.bsky.embed.record#viewBlocked') {
    return { unavailable: 'Blocked post' };
  }
  if (record.notFound || record.$type === 'app.bsky.embed.record#viewNotFound') {
    return { unavailable: 'Deleted post' };
  }
  if (record.detached || record.$type === 'app.bsky.embed.record#viewDetached') {
    return { unavailable: 'Removed by author' };
  }

  if (record.author && record.value) {
    const postUrl = postUrlFor(record.uri, record.author.handle || record.author.did);
    if (!postUrl) return { unavailable: 'Quoted post' };
    const quotedEmbed = record.embeds?.[0] || null;
    const external = extractExternalLink(quotedEmbed);
    return {
      avatar: safeHttpUrl(record.author.avatar),
      displayName: record.author.displayName || record.author.handle,
      handle: record.author.handle,
      text: typeof record.value.text === 'string' ? record.value.text : '',
      postUrl,
      images: extractImages(quotedEmbed),
      video: extractVideo(quotedEmbed),
      external:
        external && external.uri ? { title: external.title, domain: external.domain } : null,
    };
  }

  // A quoted feed, list, starter pack or labeler: name it, no more
  const type = record.$type || '';
  const name = record.displayName || record.name || record.record?.name;
  let kind = 'Quoted record';
  if (type.includes('feed.defs#generatorView')) kind = 'Feed';
  else if (type.includes('graph.defs#listView')) kind = 'List';
  else if (type.includes('graph.defs#starterPackView')) kind = 'Starter pack';
  else if (type.includes('labeler.defs#labelerView')) kind = 'Labeler';
  return { unavailable: name ? `${kind}: ${name}` : kind };
}

/**
 * Extracts external link data from an embed.
 * @param {Object} embed - The post embed object
 * @returns {Object|null} External link data or null
 */
export function extractExternalLink(embed) {
  const media = mediaOf(embed);
  if (media?.external) return externalLinkData(media.external);
  return null;
}

/**
 * Normalizes an external embed for the sidecar template. Non-http(s) URIs are
 * dropped so they can't end up in an href.
 * @private
 */
function externalLinkData(ext) {
  const uri = safeHttpUrl(ext.uri);
  return {
    uri: uri || '',
    title: ext.title || '',
    description: ext.description || '',
    thumb: safeHttpUrl(ext.thumb),
    domain: uri ? new URL(uri).hostname.replace(/^www\./, '') : '',
  };
}

/**
 * Short relative age in the style of Bluesky's own timestamps ("40m", "3h", "2d").
 * @param {Date} date - The post time
 * @param {Date} [now] - Reference time (defaults to now)
 * @returns {string} Relative age string
 */
export function shortAge(date, now = new Date()) {
  const seconds = Math.max(0, Math.floor((now - date) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo`;
  return `${Math.floor(days / 365)}y`;
}

/**
 * Formats a post timestamp with the user's date-fns format string, where
 * '$age' expands to the short relative age. Falls back to the locale format
 * when no format is given or the format string is invalid.
 * @param {string} createdAt - ISO timestamp
 * @param {string} [userFormat] - date-fns format string
 * @returns {string} Formatted timestamp
 */
export function formatPostTimestamp(createdAt, userFormat) {
  const date = new Date(createdAt);
  if (userFormat) {
    try {
      return format(date, userFormat).replace('$age', shortAge(date));
    } catch {
      // Invalid user format string - fall through to the locale format
    }
  }
  return date.toLocaleString();
}

const countFormatter = Intl.NumberFormat('en', { notation: 'compact' });

/**
 * Formats a post object for display in sidecars/templates.
 * @param {Object} post - The raw post object from AT Protocol
 * @param {Object} [options]
 * @param {string} [options.timestampFormat] - date-fns format for the timestamp
 * @param {string|null} [options.actionsDisabledReason] - Why like can't be clicked (no API
 *   login); it is a button when this is not given. (Repost opens a menu either way; its Repost
 *   item says why, see src/sidecarActions.js)
 * @returns {Object} Formatted post data for templates (postedMs is epoch ms, or null)
 */
export function formatPost(post, options = {}) {
  const postedMs = Date.parse(post.record.createdAt);
  const viewer = post.viewer || {};
  const likeUri = typeof viewer.like === 'string' ? viewer.like : '';
  const repostUri = typeof viewer.repost === 'string' ? viewer.repost : '';
  // `true` stands for a like or repost made on the page whose record isn't known
  const liked = Boolean(viewer.like);
  const reposted = Boolean(viewer.repost);
  const likeCount = post.likeCount || 0;
  const repostCount = post.repostCount || 0;
  // Like is a button when the script's API login can make it work
  const { actionsDisabledReason = null } = options;

  return {
    postId: post.cid,
    uri: post.uri,
    cid: post.cid,
    postUrl: urlForPost(post),
    avatar: post.author.avatar,
    displayName: post.author.displayName || post.author.handle,
    handle: post.author.handle,
    content: formatPostText(post.record),
    images: extractImages(post.embed),
    video: extractVideo(post.embed),
    quotedPost: extractQuotedPost(post.embed),
    externalLink: extractExternalLink(post.embed),
    timestamp: formatPostTimestamp(post.record.createdAt, options.timestampFormat),
    postedMs: Number.isNaN(postedMs) ? null : postedMs,
    replySvg: constants.SIDECAR_SVG_REPLY,
    replyCount: formatCount(post.replyCount || 0),
    replyLabel: replyLabel(post.replyCount || 0),
    repostSvg: constants.SIDECAR_SVG_REPOST[reposted ? 1 : 0],
    repostCount: formatCount(repostCount),
    repostCountRaw: repostCount,
    reposted,
    repostUri,
    repostLabel: actionLabel('repost', reposted, repostCount),
    likeSvg: constants.SIDECAR_SVG_LIKE[liked ? 1 : 0],
    likeCount: formatCount(likeCount),
    likeCountRaw: likeCount,
    liked,
    likeUri,
    likeLabel: actionLabel('like', liked, likeCount),
    bell: bellHtml(bellInfoOf(post), 'sidecar-count sidecar-count-watch'),
    actionsDisabled: Boolean(actionsDisabledReason),
    actionsDisabledReason,
  };
}

/**
 * The accessible name of a footer's like or repost button: what pressing it does, and the count
 * ("Like (3 likes)"). The repost button opens a menu: "Repost or quote post (3 reposts)", or
 * "Undo repost or quote post (1 repost)" when the post is reposted.
 * @param {'like'|'repost'} action
 * @param {boolean} on - Whether the post is liked (reposted) now
 * @param {number} count
 * @returns {string}
 */
export function actionLabel(action, on, count) {
  const noun = action === 'like' ? 'like' : 'repost';
  const verb =
    action === 'like' ? (on ? 'Unlike' : 'Like') : `${on ? 'Undo repost' : 'Repost'} or quote post`;
  return `${verb} (${count} ${noun}${count === 1 ? '' : 's'})`;
}

/**
 * The accessible name of a footer's reply button ("Reply (3 replies)").
 * @param {number} count
 * @returns {string}
 */
export function replyLabel(count) {
  return `Reply (${count} ${count === 1 ? 'reply' : 'replies'})`;
}

/**
 * A like, repost or reply count as the footers show it ("12", "1.2K").
 * @param {number} count
 * @returns {string}
 */
export function formatCount(count) {
  return countFormatter.format(Math.max(0, count || 0));
}
