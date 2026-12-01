// Rewrites the post records bsky.app sends so [text](url) markup becomes a link facet over
// `text`. bsky.app has already run its link detector on the raw editor text, replaced each
// detected URL with a display form ("example.com/a/very/long/...", scheme dropped) and put its
// own #link facet, holding the full URI, over that display span.
//
// The detector does not know about markup. Its match starts at any domain-looking word (so it
// can start inside a label: "[see bsky.app](...)"), runs on through non-space text after the
// URL, and keeps a trailing ")" when the URI has a "(". So a facet may cover part of a label,
// the markup's own ")", glued text, or several links at once, and its display text may be cut
// short. The raw text is rebuilt from each such facet's URI, then markup is parsed from the
// rebuilt text and checked against the links the user typed.

import { CARD_MESSAGES, embedHasMedia, linkDomain, withCardEmbed } from './card.js';
import { recordCid } from './cid.js';
import { REASONS, byteToIndex, parseMarkdownLinks, utf8Length } from './parse.js';

export const LINK_FEATURE = 'app.bsky.richtext.facet#link';
export const MISMATCH_ERROR = 'Could not match links in the post; nothing was sent.';
export const REF_ERROR =
  'Could not update the links between the posts in this thread; nothing was sent.';
export const TOO_MANY_CARDS_ERROR = `${REASONS.tooManyCards[0].toUpperCase()}${REASONS.tooManyCards.slice(1)}; nothing was sent.`;
export const CARD_ERROR =
  'The link card is for a broken copy of a link. Remove the card in the composer and post again (or post it without a card).';

const POST_COLLECTION = 'app.bsky.feed.post';
// The detector adds this to a match that had no scheme.
const ADDED_SCHEME = 'https://';
// Upper bound on raw-text combinations tried (two per facet starting outside "](" that may
// have had no scheme, such as one starting inside a label).
const MAX_TRIES = 1024;
const MARKUP_CHARS = /\[|\]\(|\)/;
const EXTERNAL_EMBED = 'app.bsky.embed.external';
const RECORD_WITH_MEDIA_EMBED = 'app.bsky.embed.recordWithMedia';
// Stands in for a new CID while refs are only being checked.
const PENDING_CID = '';

function linkUri(facet) {
  if (!facet || !facet.index || !Array.isArray(facet.features)) return null;
  const feature = facet.features.find((f) => f && f.$type === LINK_FEATURE);
  return feature && typeof feature.uri === 'string' ? feature.uri : null;
}

// True if UTF-16 index `s` is inside an unclosed "[" on the same line.
function insideLabel(text, s) {
  for (let i = s - 1; i >= 0; i--) {
    if (text[i] === '[') return true;
    if (text[i] === ']' || text[i] === '\n') return false;
  }
  return false;
}

// A link facet that may overlap markup, with the raw texts it may have been detected from (in
// the order tried); null for an ordinary link facet.
function candidateSpan(text, facet) {
  const uri = linkUri(facet);
  if (uri === null) return null;
  const s = byteToIndex(text, facet.index.byteStart);
  const e = byteToIndex(text, facet.index.byteEnd);
  if (s < 0 || e < s) return null;
  const afterParen = s >= 2 && text.slice(s - 2, s) === '](';
  if (!afterParen && !insideLabel(text, s) && !MARKUP_CHARS.test(uri)) return null;
  // A markup URL right after "](" always has its scheme (the parser requires it), so only a
  // span starting elsewhere may have had "https://" added. The URI as-is is tried first, so a
  // bare URL the user typed with its scheme keeps it.
  const options = [uri];
  if (!afterParen && uri.startsWith(ADDED_SCHEME)) options.push(uri.slice(ADDED_SCHEME.length));
  return { facet, s, e, options };
}

// Replaces each span's display text with its raw text; returns the new text and each span's
// range in it (UTF-16).
function splice(text, spans) {
  let out = '';
  let from = 0;
  const ranges = [];
  for (const sp of spans) {
    out += text.slice(from, sp.s);
    ranges.push({ start: out.length, end: out.length + sp.raw.length });
    out += sp.raw;
    from = sp.e;
  }
  return { text: out + text.slice(from), ranges };
}

// Shifts a facet index through byte edits ({start, end, len}: [start, end) replaced by `len`
// bytes, sorted); null if the facet overlaps an edit.
function shiftIndex(index, edits) {
  let delta = 0;
  for (const e of edits) {
    if (index.byteStart < e.end && index.byteEnd > e.start) return null;
    if (e.end <= index.byteStart) delta += e.len - (e.end - e.start);
  }
  return { ...index, byteStart: index.byteStart + delta, byteEnd: index.byteEnd + delta };
}

function linksMatch(links, wanted) {
  return (
    links.length === wanted.length &&
    links.every(
      (l, n) =>
        wanted[n] &&
        l.text === wanted[n].text &&
        l.url === wanted[n].url &&
        Boolean(l.card) === Boolean(wanted[n].card)
    )
  );
}

// One attempt with a fixed raw text per candidate span. Returns null when the result does not
// match the typed links, {unchanged: true} when there is no markup, else the new text and facets.
function attempt(text, facets, picked, wanted) {
  // Rebuild every candidate, then keep only the spans that touch markup, so ordinary links keep
  // bsky.app's display form.
  const first = splice(text, picked);
  const parsedFirst = parseMarkdownLinks(first.text);
  const regions = [...parsedFirst.links, ...parsedFirst.problems];
  const kept = picked.filter((_, i) =>
    regions.some((r) => r.start < first.ranges[i].end && r.end > first.ranges[i].start)
  );

  const rebuilt = splice(text, kept);
  const { links, problems } = parseMarkdownLinks(rebuilt.text);
  if (problems.length > 0 || !linksMatch(links, wanted)) return null;
  if (links.length === 0) return kept.length === 0 ? { unchanged: true } : null;

  const rebuildEdits = kept.map((sp) => ({
    start: sp.facet.index.byteStart,
    end: sp.facet.index.byteEnd,
    len: utf8Length(sp.raw),
  }));

  let out = '';
  let from = 0;
  const stripEdits = [];
  const newFacets = [];
  for (const link of links) {
    out += rebuilt.text.slice(from, link.start);
    const at = utf8Length(out);
    newFacets.push({
      index: { byteStart: at, byteEnd: at + utf8Length(link.text) },
      features: [{ $type: LINK_FEATURE, uri: link.url }],
    });
    stripEdits.push({
      start: utf8Length(rebuilt.text.slice(0, link.start)),
      end: utf8Length(rebuilt.text.slice(0, link.end)),
      len: utf8Length(link.text),
    });
    out += link.text;
    from = link.end;
  }
  out += rebuilt.text.slice(from);

  // Other facets shift with the text. A facet inside a rebuilt span (a mention, tag or bare URL
  // the detector folded into the link) or inside markup (a mention typed in the link text) is
  // dropped: facets must not overlap the new link facets.
  const keptFacets = new Set(kept.map((sp) => sp.facet));
  for (const facet of facets) {
    if (keptFacets.has(facet)) continue;
    if (!facet || !facet.index) {
      newFacets.push(facet);
      continue;
    }
    const mid = shiftIndex(facet.index, rebuildEdits);
    const index = mid && shiftIndex(mid, stripEdits);
    if (index) newFacets.push({ ...facet, index });
  }
  newFacets.sort(
    (a, b) => (a && a.index ? a.index.byteStart : 0) - (b && b.index ? b.index.byteStart : 0)
  );
  return { text: out, facets: newFacets };
}

// URI of the link card in an embed (on its own or as the media of a quote); null if none.
function cardUri(embed) {
  const media = embed && embed.$type === RECORD_WITH_MEDIA_EMBED ? embed.media : embed;
  if (!media || media.$type !== EXTERNAL_EMBED || !media.external) return null;
  return typeof media.external.uri === 'string' ? media.external.uri : null;
}

// True if the card is for a typed URL with text glued on (the detector keeps the markup's ")"
// after a URI with a "("). Its title, description and thumbnail were fetched for that broken URL,
// so fixing the URI alone would leave a card that does not match it.
function brokenCard(embed, wanted) {
  const uri = cardUri(embed);
  if (uri === null || wanted.some((l) => l.url === uri)) return false;
  return wanted.some((l) => typeof l.url === 'string' && l.url !== '' && uri.startsWith(l.url));
}

/**
 * Converts the markup in one post record.
 * @param {object} record app.bsky.feed.post record as bsky.app sent it
 * @param {{text: string, url: string, card?: boolean}[]} typed links the user typed, in order
 * @returns {{record: object} | {error: string}}
 */
export function rewritePostRecord(record, typed) {
  const text = record && record.text;
  const facets = record && Array.isArray(record.facets) ? record.facets : [];
  const wanted = Array.isArray(typed) ? typed : [];
  const mismatch = { error: MISMATCH_ERROR };
  if (typeof text !== 'string') return wanted.length === 0 ? { record } : mismatch;

  const spans = facets
    .map((facet) => candidateSpan(text, facet))
    .filter(Boolean)
    .sort((a, b) => a.s - b.s);
  if (spans.length === 0 && wanted.length === 0) return { record };
  if (spans.some((sp, i) => i > 0 && sp.s < spans[i - 1].e)) return mismatch;

  const total = spans.reduce((acc, sp) => acc * sp.options.length, 1);
  if (total > MAX_TRIES) return mismatch;
  for (let combo = 0; combo < total; combo++) {
    let digits = combo;
    const picked = spans.map((sp) => {
      const raw = sp.options[digits % sp.options.length];
      digits = Math.floor(digits / sp.options.length);
      return { ...sp, raw };
    });
    const result = attempt(text, facets, picked, wanted);
    if (result && result.unchanged) return { record };
    if (result && !wanted.some((l) => l.card) && brokenCard(record.embed, wanted))
      return { error: CARD_ERROR };
    if (result) return { record: { ...record, text: result.text, facets: result.facets } };
  }
  return mismatch;
}

// rkey of an at:// URI that names a post record; null otherwise.
function postRkey(uri) {
  const m = /^at:\/\/[^/]+\/app\.bsky\.feed\.post\/([^/?#]+)$/.exec(uri);
  return m ? m[1] : null;
}

// Points every strong ref ({uri, cid}) in a value at the new CID of an earlier record in the same
// request that was rewritten. bsky.app computed each ref's CID from the record it built, so a
// ref must hold the CID of that ORIGINAL record; if it does not, the CID encoding here disagrees
// with bsky.app's (or the ref names some other record), and a new CID could not be trusted.
// Records are matched by rkey, so a request whose repo is a handle still matches DID refs.
// Returns {value} (a copy if any ref changed) or {error}.
function updateRefs(value, rewritten) {
  if (Array.isArray(value)) {
    let out = value;
    for (let i = 0; i < value.length; i++) {
      const r = updateRefs(value[i], rewritten);
      if (r.error) return r;
      if (r.value !== value[i]) {
        if (out === value) out = value.slice();
        out[i] = r.value;
      }
    }
    return { value: out };
  }
  if (!value || typeof value !== 'object') return { value };
  if (typeof value.uri === 'string' && typeof value.cid === 'string') {
    const rkey = postRkey(value.uri);
    const entry = rkey !== null ? rewritten.get(rkey) : undefined;
    if (!entry) return { value };
    if (value.cid !== entry.oldCid) return { error: REF_ERROR };
    return { value: value.cid === entry.newCid ? value : { ...value, cid: entry.newCid } };
  }
  let out = value;
  for (const key of Object.keys(value)) {
    const r = updateRefs(value[key], rewritten);
    if (r.error) return r;
    if (r.value !== value[key]) {
      if (out === value) out = { ...value };
      out[key] = r.value;
    }
  }
  return { value: out };
}

/**
 * Rewrites every app.bsky.feed.post create in an applyWrites request body. The k-th post create
 * pairs with typedPerPost[k]. In a thread, each later post's reply refs hold the CID bsky.app
 * computed for an earlier record, so when a record changes, the refs to it get its new CID
 * (in order, so a post whose refs changed passes its own new CID on). Before a ref is changed,
 * the CID of the original record is checked against it, and on a mismatch the request is
 * refused rather than sent with refs that may be wrong.
 *
 * A post whose typed links include a card link (`![text](url)`) gets the card built for that
 * URL in place of bsky.app's embed (a quote keeps its record, with the card as its media), set
 * before the post's CID is computed. A post with more than one card link, or with images, video
 * or a GIF, is refused, and every post is matched and its refs checked, before anything is
 * fetched; the cards are then built in parallel, one per distinct URL.
 * @param {string} body request body (JSON)
 * @param {{text: string, url: string, card?: boolean}[][]} typedPerPost
 * @param {{buildCard?: (url: string) => Promise<{external: object} | {error: string}>}} [options]
 * @returns {Promise<{body: string} | {error: string}>} the identical string when nothing changed
 */
export async function rewriteApplyWrites(body, typedPerPost, { buildCard } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { body };
  }
  if (!parsed || !Array.isArray(parsed.writes)) return { body };

  const posts = parsed.writes.filter(
    (write) =>
      write &&
      write.collection === POST_COLLECTION &&
      write.value &&
      (!write.$type || write.$type === 'com.atproto.repo.applyWrites#create')
  );
  const typedFor = (k) => (Array.isArray(typedPerPost) && typedPerPost[k]) || [];

  // The card link of each post that has one; a post can have one card, and a post with attached
  // media cannot take a card.
  if (posts.some((write, k) => typedFor(k).filter((l) => l && l.card).length > 1)) {
    return { error: TOO_MANY_CARDS_ERROR };
  }
  const cardUrls = posts.map((write, k) => {
    const link = typedFor(k).find((l) => l && l.card);
    return link ? link.url : null;
  });
  if (cardUrls.some((url, k) => url !== null && embedHasMedia(posts[k].value.embed))) {
    return { error: CARD_MESSAGES.media };
  }

  // Every post is matched, and every ref to a post that will change is checked against the CID
  // of that post's original record, before any card is fetched or uploaded.
  const oldCids = new Map();
  const pending = new Map();
  for (const [k, write] of posts.entries()) {
    const refs = updateRefs(write.value, pending);
    if (refs.error) return { error: refs.error };
    const result = rewritePostRecord(write.value, typedFor(k));
    if (result.error) return { error: result.error };
    const changes =
      refs.value !== write.value || result.record !== write.value || cardUrls[k] !== null;
    if (changes && typeof write.rkey === 'string') {
      const oldCid = await recordCid(write.value);
      oldCids.set(write.rkey, oldCid);
      pending.set(write.rkey, { oldCid, newCid: PENDING_CID });
    }
  }

  // Every card starts building now, in parallel.
  const cards = new Map();
  for (const url of cardUrls) {
    if (url === null || cards.has(url)) continue;
    const failed = { error: CARD_MESSAGES.failed(linkDomain(url)) };
    cards.set(
      url,
      buildCard
        ? Promise.resolve()
            .then(() => buildCard(url))
            .then((card) => card || failed)
            .catch(() => failed)
        : Promise.resolve(failed)
    );
  }

  let changed = false;
  // rkey of a changed post record -> {oldCid, newCid}.
  const rewritten = new Map();
  for (const [k, write] of posts.entries()) {
    const refs = updateRefs(write.value, rewritten);
    if (refs.error) return { error: refs.error };
    const result = rewritePostRecord(refs.value, typedFor(k));
    if (result.error) return { error: result.error };
    let record = result.record;
    if (cardUrls[k] !== null) {
      const card = await cards.get(cardUrls[k]);
      if (card.error !== undefined) return { error: card.error };
      record = { ...record, embed: withCardEmbed(record.embed, card.external) };
    }
    if (record !== write.value) {
      const original = write.value;
      write.value = record;
      changed = true;
      if (typeof write.rkey === 'string') {
        rewritten.set(write.rkey, {
          oldCid: oldCids.has(write.rkey) ? oldCids.get(write.rkey) : await recordCid(original),
          newCid: await recordCid(write.value),
        });
      }
    }
  }
  return changed ? { body: JSON.stringify(parsed) } : { body };
}
