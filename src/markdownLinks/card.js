/* global AbortController */
// card.js
// Builds the link card (an app.bsky.embed.external) for a `![text](url)` link: fetches the
// page's metadata from bsky.app's preview service, prepares and uploads the thumbnail, and
// helps splice the card into a post's embed. Pure apart from the injected fetch, thumbnail
// and upload dependencies, so it can be imported from the page hook and the backup path alike.

export const CARDYB_EXTRACT = 'https://cardyb.bsky.app/v1/extract?url=';
export const META_TIMEOUT_MS = 5000;
export const IMAGE_TIMEOUT_MS = 15000;
export const UPLOAD_TIMEOUT_MS = 15000;
export const CARD_WAIT_MS = 40000;

export const CARD_MESSAGES = {
  unreadable: (domain) =>
    `Couldn't load a preview for ${domain}. Remove the ! before the link to post without choosing its card.`,
  failed: (domain) =>
    `Couldn't build the link card for ${domain}. Try again, or remove the ! before the link to post without choosing its card.`,
  media:
    "A post with images, video or a GIF can't have a link card. Remove the ! before the link, or the attachment.",
};

const EMBED_IMAGES = 'app.bsky.embed.images';
const EMBED_VIDEO = 'app.bsky.embed.video';
const EMBED_EXTERNAL = 'app.bsky.embed.external';
const EMBED_RECORD = 'app.bsky.embed.record';
const EMBED_RECORD_WITH_MEDIA = 'app.bsky.embed.recordWithMedia';
// Hosts of GIF-picker embeds, which count as attached media.
const GIF_HOSTS = ['media.tenor.com', 'static.klipy.com'];

export function linkDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

// Fetches with an abort timer that stays armed until `read` has consumed the body.
async function fetchWithTimeout(fetchFn, url, timeoutMs, read) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, { signal: controller.signal });
    return await read(response);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchLinkMeta(url, { fetch: fetchFn, timeoutMs = META_TIMEOUT_MS }) {
  let status;
  let text;
  try {
    ({ status, text } = await fetchWithTimeout(
      fetchFn,
      CARDYB_EXTRACT + encodeURIComponent(url),
      timeoutMs,
      async (response) => ({ status: response.status, text: await response.text() })
    ));
  } catch {
    return { status: 'unreachable' };
  }
  if (status === 408 || status === 429 || status >= 500) return { status: 'unreachable' };
  if (status >= 400) return { status: 'unreadable' };
  if (status !== 200) return { status: 'unreachable' };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { status: 'unreachable' };
  }
  if (!data || typeof data !== 'object') return { status: 'unreachable' };
  const str = (value) => (typeof value === 'string' ? value : '');
  if (str(data.error)) return { status: 'unreadable' };
  const title = str(data.title);
  const description = str(data.description);
  const image = str(data.image);
  if (!title && !description && !image) return { status: 'unreadable' };
  return { status: 'ok', title, description, image };
}

export function cardExternal(url, meta, thumb) {
  const external = { uri: url, title: meta.title || url, description: meta.description || '' };
  if (thumb) external.thumb = thumb;
  return external;
}

export function embedHasMedia(embed) {
  if (!embed) return false;
  const media = embed.$type === EMBED_RECORD_WITH_MEDIA ? embed.media : embed;
  if (!media) return false;
  if (media.$type === EMBED_IMAGES || media.$type === EMBED_VIDEO) return true;
  if (media.$type === EMBED_EXTERNAL) {
    try {
      return GIF_HOSTS.includes(new URL(media.external?.uri).hostname);
    } catch {
      return false;
    }
  }
  return false;
}

export function withCardEmbed(embed, external) {
  const media = { $type: EMBED_EXTERNAL, external };
  if (embed?.$type === EMBED_RECORD) {
    return { $type: EMBED_RECORD_WITH_MEDIA, record: embed, media };
  }
  if (embed?.$type === EMBED_RECORD_WITH_MEDIA) {
    return { $type: EMBED_RECORD_WITH_MEDIA, record: embed.record, media };
  }
  return media;
}

async function fetchThumbBlob(fetchFn, imageUrl) {
  try {
    return await fetchWithTimeout(fetchFn, imageUrl, IMAGE_TIMEOUT_MS, async (response) =>
      response.ok ? response.blob() : null
    );
  } catch {
    return null;
  }
}

export async function buildCard(url, { fetch: fetchFn, prepareThumb, uploadBlob }) {
  const domain = linkDomain(url);
  const meta = await fetchLinkMeta(url, { fetch: fetchFn });
  if (meta.status === 'unreadable') return { error: CARD_MESSAGES.unreadable(domain) };
  if (meta.status !== 'ok') return { error: CARD_MESSAGES.failed(domain) };
  if (!meta.image) return { external: cardExternal(url, meta) };

  const imageBlob = await fetchThumbBlob(fetchFn, meta.image);
  if (!imageBlob) return { external: cardExternal(url, meta) };
  let prepared = null;
  try {
    prepared = await prepareThumb(imageBlob);
  } catch {
    prepared = null;
  }
  if (!prepared) return { external: cardExternal(url, meta) };
  const uploaded = await uploadBlob(prepared.dataUri, prepared.mime);
  if (uploaded.error !== undefined) {
    if (uploaded.status === 401 || uploaded.status === 403) {
      return { error: CARD_MESSAGES.failed(domain) };
    }
    return { external: cardExternal(url, meta) };
  }
  return { external: cardExternal(url, meta, uploaded.blob) };
}
