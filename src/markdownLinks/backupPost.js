// backupPost.js
// Backup posting: when the page hook is not working on this page load, a post with link markup
// is sent by the script itself through the app-password login (src/api.js), instead of being
// blocked. Text posts, replies and quotes only, one editor, no media.

import { RichText } from '@atproto/api';
import { parseMarkdownLinks, utf8Length } from './parse.js';
import { LINK_FEATURE } from './rewrite.js';
import { buildCard, withCardEmbed } from './card.js';
import { dataUriToBytes, prepareThumb } from './thumb.js';
import { COMPOSER_SELECTOR, EDITOR_SELECTOR, PUBLISH_SELECTOR, editorText } from './composer.js';

export const BACKUP_MESSAGES = {
  posted: 'Posted with links (sent by Bluesky Navigator)',
  failed: "Couldn't post: ",
  unconfirmed: "Couldn't confirm the post was sent. Check your profile before trying again.",
  alreadyPosted: 'This post was already sent. Close the composer.',
  targetMissing: "Couldn't find the post this replies to or quotes.",
  posting: 'Posting with Bluesky Navigator…',
  wrongAccount:
    'The app password in Settings belongs to a different account than the one signed in to Bluesky, so this post was not sent.',
  unknownAccount:
    "Couldn't confirm which account is signed in to Bluesky, so this post was not sent.",
};

const POST_COLLECTION = 'app.bsky.feed.post';
// A reply or quote started more than this long before its composer opened does not belong to it.
const INTENT_MAX_AGE_MS = 10000;
const ITEM_SELECTOR = '[data-testid^="feedItem-by-"], [data-testid^="postThreadItem-by-"]';
const ITEM_TESTID = /^(?:feedItem|postThreadItem)-by-(.+)$/;
const REPLY_BUTTON_SELECTOR = "[data-testid=replyBtn], button[aria-label^='Reply']";
const REPOST_BUTTON_SELECTOR = "[data-testid=repostBtn], button[aria-label^='Repost']";
// The repost menu's Quote entry. The disabled entry ("Quote posts disabled") has the same testid.
const QUOTE_MENU_SELECTOR =
  "[data-testid=repostDropdownQuoteBtn], div[aria-label^='Quote'][role='menuitem']";
const QUOTE_DISABLED = /disabled/i;
// The composer's "who can reply / quote" control. Its label and text name the current setting.
const GATE_BUTTON_SELECTOR = '[data-testid=openReplyGateButton]';
// The labels that mean nobody is restricted (bsky.app's own wording: "Anyone can interact" was
// seen live; the others are earlier or alternative wordings of the same state).
const GATE_DEFAULT_LABELS = new Set([
  'anyone can interact',
  'anybody can interact',
  'everybody can interact',
  'everyone can interact',
]);
// Avatars (with or without a picture). The composer shows the author's avatar beside each
// editor; another one means an embedded post (a quote) or similar card.
const AVATAR_SELECTOR = '[data-testid=userAvatarImage], [data-testid=userAvatarFallback]';
// A post embedded the way the feed shows one (role=link, labeled "Post by <handle>").
const POST_EMBED_SELECTOR = "[aria-label^='Post by']";
// The post's own timestamp link (as ItemHandler.getTimestampForItem finds it).
const TIMESTAMP_LINK_SELECTOR = 'a[href^="/profile/"][data-tooltip*=" at "]';
// Quoted posts and other embeds inside an item; their links are not the item's own.
const EMBED_SELECTOR = '[aria-label^=\'Post by\'], [data-testid="contentHider-embed"]';
const POST_PATH = /\/profile\/([^/?#]+)\/post\/([^/?#]+)/;
const MEDIA_LABEL = /^(remove|edit) (image|video|gif)/i;
const GIF_SRC =
  /(^|\/\/)([tk]\.gifs\.bsky\.app|static\.klipy\.com|media\.tenor\.com|[^/]*\.giphy\.com)\//i;
const LOCAL_SRC = /^(blob|data|file):/i;
// bsky.app's own link card in the composer: its thumbnail (a data: image) sits inside this link.
// Attached images, GIFs and videos never do.
const LINK_CARD_SELECTOR = 'a[role=link][href]';
const CANCEL_SELECTOR = '[data-testid=composerDiscardButton]';
const DISCARD_TEXT = /^(discard|discard draft|don't save|do not save|delete draft)$/i;
const DISCARD_WAIT_MS = 2000;
const POLL_MS = 50;
const TOAST_MS = 4000;
const ERROR_TOAST_MS = 8000;

function overlaps(a, b) {
  return a.index.byteStart < b.index.byteEnd && a.index.byteEnd > b.index.byteStart;
}

function byStart(a, b) {
  return a.index.byteStart - b.index.byteStart;
}

/**
 * The post record for the composer's text: markup stripped, a link facet over each link's text.
 * Pure.
 * @param {{text: string, links: {text: string, url: string, start: number, end: number}[],
 *   langs?: string[], reply?: {root: {uri: string, cid: string}, parent: {uri: string, cid: string}},
 *   quote?: {uri: string, cid: string}, now: string}} input links as parseMarkdownLinks returns
 *   them (UTF-16 offsets into `text`)
 * @returns {object} app.bsky.feed.post record
 */
export function buildBackupRecord({ text, links, langs, reply, quote, now }) {
  let out = '';
  let from = 0;
  const facets = [];
  for (const link of [...(links || [])].sort((a, b) => a.start - b.start)) {
    out += text.slice(from, link.start);
    const byteStart = utf8Length(out);
    out += link.text;
    facets.push({
      index: { byteStart, byteEnd: utf8Length(out) },
      features: [{ $type: LINK_FEATURE, uri: link.url }],
    });
    from = link.end;
  }
  out += text.slice(from);

  // Like bsky.app, trailing whitespace is not posted; a link facet must stay inside the text.
  const trimmed = out.trimEnd();
  const max = utf8Length(trimmed);
  const kept = facets
    .map((f) => ({ ...f, index: { ...f.index, byteEnd: Math.min(f.index.byteEnd, max) } }))
    .filter((f) => f.index.byteEnd > f.index.byteStart);

  const record = { $type: POST_COLLECTION, text: trimmed };
  if (kept.length > 0) record.facets = kept;
  if (Array.isArray(langs) && langs.length > 0) record.langs = [...langs];
  if (reply) record.reply = { root: { ...reply.root }, parent: { ...reply.parent } };
  if (quote) record.embed = { $type: 'app.bsky.embed.record', record: { ...quote } };
  record.createdAt = now;
  return record;
}

/**
 * Adds the facets RichText.detectFacets found (mentions, tags, bare URLs) that do not overlap
 * the record's own link facets. Pure; returns a new record.
 * @param {object} record
 * @param {object[]|undefined} detected
 * @returns {object}
 */
export function mergeDetectedFacets(record, detected) {
  if (!Array.isArray(detected) || detected.length === 0) return record;
  const own = Array.isArray(record.facets) ? record.facets : [];
  const added = detected.filter((d) => d && d.index && !own.some((f) => f.index && overlaps(d, f)));
  if (added.length === 0) return record;
  return { ...record, facets: [...own, ...added].sort(byStart) };
}

/**
 * The DID of the account bsky.app is signed in as, from its BSKY_STORAGE localStorage value.
 * Pure.
 * @param {string|null} stored
 * @returns {string|null}
 */
export function bskyAccountDid(stored) {
  try {
    const did = JSON.parse(stored)?.session?.currentAccount?.did;
    return typeof did === 'string' && did.startsWith('did:') ? did : null;
  } catch {
    return null;
  }
}

/**
 * Whether the app-password session may post for the account bsky.app is signed in as. Pure.
 * An unknown API DID (not logged in yet) passes here; post() checks again after login.
 * @param {{bskyDid: string|null, apiDid: string|null|undefined, loggedIn?: boolean}} input
 * @returns {'ok'|'unknown'|'mismatch'}
 */
export function accountCheck({ bskyDid, apiDid, loggedIn = false }) {
  if (!bskyDid) return 'unknown';
  if (!apiDid) return loggedIn ? 'unknown' : 'ok';
  return apiDid === bskyDid ? 'ok' : 'mismatch';
}

/**
 * Message for a send while this composer is claimed by backup posting (a backup post in
 * flight, or one already sent from it); null when it is not claimed. Pure.
 * @param {{busy: boolean, posted: boolean}} input
 * @returns {string|null}
 */
export function claimMessage({ busy, posted }) {
  if (posted) return BACKUP_MESSAGES.alreadyPosted;
  if (busy) return BACKUP_MESSAGES.posting;
  return null;
}

/**
 * Whether the script can post this composer itself. Pure.
 * @param {{hasApi: boolean, editorCount: number, hasMedia: boolean,
 *   kind: 'post'|'reply'|'quote', target: {kind: string, ref: object|null}|null,
 *   account: 'ok'|'unknown'|'mismatch', interactionDefault: boolean}} input
 *   interactionDefault: the composer's reply/quote settings are the unrestricted default (the
 *   backup creates no threadgate or postgate, so a restricted post would go out open)
 * @returns {boolean}
 */
export function backupAvailable({
  hasApi,
  editorCount,
  hasMedia,
  kind,
  target,
  account,
  interactionDefault,
}) {
  if (!hasApi || editorCount !== 1 || hasMedia) return false;
  if (account !== 'ok') return false;
  if (interactionDefault !== true) return false;
  if (kind === 'post') return target === null || target === undefined;
  return Boolean(target && target.kind === kind && target.ref);
}

/**
 * Whether the composer's reply/quote interaction setting is the unrestricted default. Pure.
 * A reply composer has no interaction control (seen live), so a missing control is the default
 * only there; anywhere else it is unknown, which is not the default.
 * @param {{kind: 'post'|'reply'|'quote', gateLabels: string[]|null}} input gateLabels: the
 *   control's aria-label and text, or null when the composer has no control
 * @returns {boolean}
 */
export function interactionIsDefault({ kind, gateLabels }) {
  if (gateLabels === null || gateLabels === undefined) return kind === 'reply';
  return gateLabels.some((l) =>
    GATE_DEFAULT_LABELS.has(
      String(l || '')
        .trim()
        .replace(/\s+/g, ' ')
        .toLowerCase()
    )
  );
}

/**
 * What the composer is for. Pure. A reply composer's publish button says so ("Publish reply");
 * a quote composer's says "Publish post", like a plain post, so a quote is told by the post
 * embedded in the composer.
 * @param {{publishLabel: string|null|undefined, labels: string[], embedsPost?: boolean}} input
 *   labels: aria-labels inside the composer; embedsPost: the composer shows an embedded post
 * @returns {'post'|'reply'|'quote'}
 */
export function composerKindFrom({ publishLabel, labels, embedsPost = false }) {
  if (/reply/i.test(publishLabel || '')) return 'reply';
  if (embedsPost) return 'quote';
  if ((labels || []).some((l) => /quote/i.test(l))) return 'quote';
  return 'post';
}

/**
 * Whether a (non-reply) composer shows an embedded post. Pure. The composer shows one avatar per
 * editor; an extra avatar, or a feed-style "Post by" embed, means a post is embedded (a quote).
 * Other avatar cards (a feed or list link) also count, which only makes backup unavailable.
 * @param {{avatarCount: number, editorCount: number, postEmbedCount: number}} input
 * @returns {boolean}
 */
export function embedsPostFrom({ avatarCount, editorCount, postEmbedCount }) {
  return postEmbedCount > 0 || avatarCount > editorCount;
}

/**
 * The message for a failed backup post. Pure. Once the create request may have reached the
 * server, only a definite rejection (an HTTP 4xx answer) says it was not posted; anything else
 * (a network error, a timeout, a 5xx) may have been committed, so the message does not invite a
 * retry that could post twice.
 * @param {{error: any, sent: boolean}} input sent: the create request had been started
 * @returns {string}
 */
export function failureMessage({ error, sent }) {
  const status = Number(error?.status);
  if (!sent || (status >= 400 && status < 500)) {
    return `${BACKUP_MESSAGES.failed}${error?.message || error}`;
  }
  return BACKUP_MESSAGES.unconfirmed;
}

/**
 * Whether images, a GIF or a video are attached. Pure. Link cards are not media.
 * @param {{imgSrcs: string[], videoCount: number, labels: string[]}} input
 * @returns {boolean}
 */
export function hasMediaFrom({ imgSrcs, videoCount, labels }) {
  if (videoCount > 0) return true;
  if ((imgSrcs || []).some((src) => LOCAL_SRC.test(src) || GIF_SRC.test(src))) return true;
  return (labels || []).some((l) => MEDIA_LABEL.test(l));
}

function matchPostPath(href) {
  const m = POST_PATH.exec(href || '');
  return m ? { handle: decodeURIComponent(m[1]), rkey: decodeURIComponent(m[2]) } : null;
}

function distinctRefs(refs) {
  const seen = new Map();
  for (const ref of refs) if (!seen.has(ref.rkey)) seen.set(ref.rkey, ref);
  return [...seen.values()];
}

/**
 * The post a feed or thread item shows, or null when that is not certain. Links inside a
 * quoted post or other embed are ignored. The item's own timestamp link wins; with none, a
 * thread item on that author's post page is the page's post (a thread's main post has no link
 * to itself) unless another own-post link disagrees; otherwise a single own-post link.
 * Reads only getAttribute, querySelectorAll, matches, closest and contains.
 * @param {Element} item feed or thread item element
 * @param {string} pathname the page's path
 * @returns {{handle: string, rkey: string}|null}
 */
export function postRefForItem(item, pathname) {
  const testid = item.getAttribute('data-testid') || '';
  const m = ITEM_TESTID.exec(testid);
  if (!m) return null;
  const author = m[1].toLowerCase();
  const byAuthor = (ref) => Boolean(ref) && ref.handle.toLowerCase() === author;
  const inEmbed = (a) => {
    const container = a.closest(EMBED_SELECTOR);
    return Boolean(container) && container !== item && item.contains(container);
  };

  const own = Array.from(item.querySelectorAll("a[href*='/post/']"))
    .filter((a) => !inEmbed(a))
    .map((a) => ({ a, ref: matchPostPath(a.getAttribute('href')) }))
    .filter(({ ref }) => byAuthor(ref));

  const stamped = distinctRefs(
    own.filter(({ a }) => a.matches(TIMESTAMP_LINK_SELECTOR)).map((x) => x.ref)
  );
  if (stamped.length === 1) return stamped[0];
  if (stamped.length > 1) return null;

  const plain = distinctRefs(own.map((x) => x.ref));
  const page = testid.startsWith('postThreadItem-') ? matchPostPath(pathname) : null;
  if (byAuthor(page)) {
    return plain.every((ref) => ref.rkey === page.rkey) ? page : null;
  }
  return plain.length === 1 ? plain[0] : null;
}

/**
 * Post languages: bsky.app's saved post language, else the browser's primary language. Pure.
 * @param {{stored: string|null, navigatorLanguage: string|null|undefined}} input stored is the
 *   raw BSKY_STORAGE value from localStorage
 * @returns {string[]}
 */
export function postLanguages({ stored, navigatorLanguage }) {
  try {
    const value = JSON.parse(stored)?.languagePrefs?.postLanguage;
    if (typeof value === 'string') {
      const langs = value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (langs.length > 0) return langs;
    }
  } catch {
    // Unreadable: fall back to the browser's language.
  }
  const primary = (navigatorLanguage || '').split('-')[0];
  return primary ? [primary] : [];
}

/**
 * Remembers which post a reply or quote was started from and ties it to the composer that opens
 * next. A composer that opens with no recent intent is a plain post.
 * @param {{now?: () => number, maxAgeMs?: number}} [options]
 */
export function createTargetTracker({ now = Date.now, maxAgeMs = INTENT_MAX_AGE_MS } = {}) {
  let intent = null;
  let repostMenu = null;
  const bound = new WeakMap();
  const recent = (x) => Boolean(x) && now() - x.at <= maxAgeMs;

  return {
    noteReply(ref) {
      intent = { kind: 'reply', ref: ref || null, at: now() };
    },
    noteRepostMenu(ref) {
      repostMenu = { ref: ref || null, at: now() };
    },
    noteQuote() {
      if (recent(repostMenu)) intent = { kind: 'quote', ref: repostMenu.ref, at: now() };
      repostMenu = null;
    },
    composerSeen(composer) {
      if (!composer || bound.has(composer)) return;
      bound.set(composer, recent(intent) ? { kind: intent.kind, ref: intent.ref } : null);
      intent = null;
    },
    targetFor(composer) {
      return (composer && bound.get(composer)) || null;
    },
  };
}

function ariaLabels(root) {
  return Array.from(root.querySelectorAll('[aria-label]')).map(
    (el) => el.getAttribute('aria-label') || ''
  );
}

function composerScope(composer) {
  return composer.closest('[role=dialog]') || composer;
}

function composerKind(composer) {
  const scope = composerScope(composer);
  const publish = scope.querySelector(PUBLISH_SELECTOR);
  const publishLabel = publish
    ? `${publish.getAttribute('aria-label') || ''} ${publish.textContent || ''}`
    : '';
  return composerKindFrom({
    publishLabel,
    labels: ariaLabels(scope),
    embedsPost: embedsPostFrom({
      avatarCount: scope.querySelectorAll(AVATAR_SELECTOR).length,
      editorCount: scope.querySelectorAll(EDITOR_SELECTOR).length,
      postEmbedCount: scope.querySelectorAll(POST_EMBED_SELECTOR).length,
    }),
  });
}

function composerGateLabels(composer) {
  const gate = composerScope(composer).querySelector(GATE_BUTTON_SELECTOR);
  if (!gate) return null;
  return [gate.getAttribute('aria-label') || '', gate.textContent || ''];
}

// Whether a media element (or media control) inside root belongs to the post being written,
// not to bsky.app's link card or an embedded post. In the composer a quoted post has no label or
// testid; it is the block holding the quoted author's avatar. Walking up from the element, an
// ancestor holding an avatar but no editor is that block; the first ancestor holding an editor
// is the post's own area (it also holds the author's avatar, so the editor check comes first).
function isOwnMedia(el, root) {
  if (el.closest(POST_EMBED_SELECTOR) || el.closest(LINK_CARD_SELECTOR)) return false;
  for (let node = el.parentElement; node && node !== root; node = node.parentElement) {
    if (node.querySelectorAll(EDITOR_SELECTOR).length > 0) return true;
    if (node.querySelectorAll(AVATAR_SELECTOR).length > 0) return false;
  }
  return true;
}

function mediaWithin(root) {
  const own = (selector) =>
    Array.from(root.querySelectorAll(selector)).filter((el) => isOwnMedia(el, root));
  return hasMediaFrom({
    imgSrcs: own('img').map((img) => img.getAttribute('src') || ''),
    videoCount: own('video').length,
    labels: own('[aria-label]').map((el) => el.getAttribute('aria-label') || ''),
  });
}

/**
 * Whether images, a GIF or a video are attached anywhere in the composer. bsky.app's link card
 * and media inside an embedded post (a quote) are not attached media.
 * @param {Element} composer
 * @returns {boolean}
 */
export function composerHasMedia(composer) {
  return mediaWithin(composer);
}

// The editor's own post: its highest ancestor (up to the composer) holding no other editor. In
// a thread each post's attached media sit there; the shared media toolbar does not.
function postContainer(editor) {
  let container = editor;
  for (let node = editor.parentElement; node; node = node.parentElement) {
    if (node.querySelectorAll(EDITOR_SELECTOR).length !== 1) break;
    container = node;
    if (node.matches(COMPOSER_SELECTOR)) break;
  }
  return container;
}

/**
 * Whether images, a GIF or a video are attached to this editor's post. bsky.app's link card
 * and media inside an embedded post (a quote) are not the post's own.
 * @param {Element} editor the .ProseMirror element
 * @returns {boolean}
 */
export function editorHasMedia(editor) {
  return mediaWithin(postContainer(editor));
}

function refForElement(el, pathname) {
  const item = el.closest(ITEM_SELECTOR);
  return item ? postRefForItem(item, pathname) : null;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(find, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = find();
    if (found || Date.now() >= deadline) return found || null;
    await wait(POLL_MS);
  }
}

function buttonText(el) {
  return (el.getAttribute('aria-label') || el.textContent || '').trim();
}

/**
 * A plain message toast (the settings dialog's sync toast style).
 * @param {Document} doc
 * @param {string} message
 * @param {{error?: boolean}} [options]
 */
export function showMessageToast(doc, message, { error = false } = {}) {
  const toast = doc.createElement('div');
  toast.className = 'sync-toast';
  toast.setAttribute('role', error ? 'alert' : 'status');
  toast.textContent = message;
  doc.body.appendChild(toast);
  setTimeout(
    () => {
      toast.classList.add('sync-toast-hiding');
      setTimeout(() => toast.remove(), 300);
    },
    error ? ERROR_TOAST_MS : TOAST_MS
  );
}

/**
 * Builds the card for the post's card link (if any), then the record, and creates the post.
 * When the card cannot be built, the user is told why and nothing is posted.
 * @param {{text: string, links: object[], langs?: string[], reply?: object, quote?: object,
 *   now: () => string, buildCard: (url: string) => Promise<{external: object} | {error: string}>,
 *   detectFacets: (text: string) => Promise<object[]|undefined>,
 *   createPost: (record: object) => Promise<unknown>,
 *   notify: (message: string, options?: {error?: boolean}) => void,
 *   onSending?: () => void}} input `onSending` runs just before the create request
 * @returns {Promise<boolean>} true once the post was created
 */
export async function sendBackupRecord({
  text,
  links,
  langs,
  reply,
  quote,
  now,
  buildCard: makeCard,
  detectFacets,
  createPost,
  notify,
  onSending,
}) {
  // Build and check the card before anything is posted.
  let external;
  const cardLink = links.find((link) => link.card);
  if (cardLink) {
    const card = await makeCard(cardLink.url);
    if (card.error) {
      notify(card.error, { error: true });
      return false;
    }
    external = card.external;
  }

  const record = buildBackupRecord({ text, links, langs, reply, quote, now: now() });
  if (external) record.embed = withCardEmbed(record.embed, external);
  const finalRecord = mergeDetectedFacets(record, await detectFacets(record.text));
  if (onSending) onSending();
  await createPost(finalRecord);
  return true;
}

/**
 * Starts backup posting: tracks the post each reply or quote is started from, and posts a
 * composer itself when asked. Sends nothing unless post() is called, which happens only from
 * the owner pressing Post (or Cmd/Ctrl+Enter).
 * @param {{getApi: () => import('../api.js').BlueskyAPI|null|undefined,
 *   toast?: (message: string, options?: {error?: boolean}) => void}} options
 * @returns {{available(): boolean, blockMessage(): string|null,
 *   claim(composer: Element|null): string|null, composerSeen(composer: Element|null): void,
 *   post(input: {composer: Element, editors: Element[]}): Promise<boolean>}}
 */
export function startBackupPoster({ getApi, toast } = {}) {
  const doc = document;
  const win = window;
  const tracker = createTargetTracker();
  const posted = new WeakSet();
  const notify = toast || ((message, options) => showMessageToast(doc, message, options));
  let busy = false;

  win.addEventListener(
    'click',
    (event) => {
      const target = event.target;
      if (!target || typeof target.closest !== 'function') return;
      const reply = target.closest(REPLY_BUTTON_SELECTOR);
      if (reply) {
        if (reply.closest(ITEM_SELECTOR))
          tracker.noteReply(refForElement(reply, win.location.pathname));
        return;
      }
      const repost = target.closest(REPOST_BUTTON_SELECTOR);
      if (repost) {
        if (repost.closest(ITEM_SELECTOR)) {
          tracker.noteRepostMenu(refForElement(repost, win.location.pathname));
        }
        return;
      }
      const quote = target.closest(QUOTE_MENU_SELECTOR);
      if (
        quote &&
        !QUOTE_DISABLED.test(`${quote.getAttribute('aria-label') || ''} ${quote.textContent || ''}`)
      ) {
        tracker.noteQuote();
      }
    },
    true
  );

  function currentComposer() {
    return doc.querySelector(COMPOSER_SELECTOR);
  }

  function bskyStorage() {
    try {
      return win.localStorage.getItem('BSKY_STORAGE');
    } catch {
      return null;
    }
  }

  function languages() {
    return postLanguages({ stored: bskyStorage(), navigatorLanguage: win.navigator?.language });
  }

  function account(api, loggedIn) {
    return accountCheck({
      bskyDid: bskyAccountDid(bskyStorage()),
      apiDid: api?.agent?.session?.did,
      loggedIn,
    });
  }

  // Why the last available() check said no, for the block message; null when it said yes.
  let unavailableMessage = null;

  async function resolveTarget(api, ref) {
    const did = ref.handle.startsWith('did:')
      ? ref.handle
      : await api.resolveHandleToDid(ref.handle);
    if (!did) throw new Error(BACKUP_MESSAGES.targetMissing);
    const uri = `at://${did}/${POST_COLLECTION}/${ref.rkey}`;
    const { data } = await api.agent.getPosts({ uris: [uri] });
    const post = data?.posts?.[0];
    if (!post || !post.uri || !post.cid) throw new Error(BACKUP_MESSAGES.targetMissing);
    const parent = { uri: post.uri, cid: post.cid };
    const root = post.record?.reply?.root;
    return {
      parent,
      root: root && root.uri && root.cid ? { uri: root.uri, cid: root.cid } : parent,
    };
  }

  // Cancel, then discard bsky.app's draft prompt. Stops if either control is not found.
  async function closeComposer(composer) {
    const scope = composerScope(composer);
    const cancel =
      scope.querySelector(CANCEL_SELECTOR) ||
      Array.from(scope.querySelectorAll('button, [role=button]')).find((b) =>
        /^cancel$/i.test(buttonText(b))
      );
    if (!cancel) return false;
    cancel.click();
    const discard = await waitFor(
      () =>
        Array.from(doc.querySelectorAll('button, [role=button]')).find(
          (b) => !composer.contains(b) && DISCARD_TEXT.test(buttonText(b))
        ),
      DISCARD_WAIT_MS
    );
    if (!discard) return false;
    discard.click();
    return true;
  }

  return {
    available() {
      unavailableMessage = null;
      const composer = currentComposer();
      if (!composer) return false;
      tracker.composerSeen(composer);
      const api = getApi && getApi();
      const accountState = api ? account(api, false) : 'unknown';
      const kind = composerKind(composer);
      const ok = backupAvailable({
        hasApi: Boolean(api),
        editorCount: composer.querySelectorAll(EDITOR_SELECTOR).length,
        hasMedia: composerHasMedia(composer),
        kind,
        target: tracker.targetFor(composer),
        account: accountState,
        interactionDefault: interactionIsDefault({
          kind,
          gateLabels: composerGateLabels(composer),
        }),
      });
      if (!ok && api && accountState !== 'ok') {
        unavailableMessage =
          accountState === 'mismatch'
            ? BACKUP_MESSAGES.wrongAccount
            : BACKUP_MESSAGES.unknownAccount;
      }
      return ok;
    },

    // Why backup can't be used here, when it is something other than the usual reasons.
    blockMessage() {
      return unavailableMessage;
    },

    // Non-null while this composer belongs to backup posting: every send from it is stopped.
    claim(composer) {
      return claimMessage({ busy, posted: Boolean(composer) && posted.has(composer) });
    },

    composerSeen(composer) {
      tracker.composerSeen(composer);
    },

    async post({ composer, editors }) {
      if (busy || !composer || !editors || editors.length !== 1) return false;
      if (posted.has(composer)) {
        notify(BACKUP_MESSAGES.alreadyPosted, { error: true });
        return false;
      }
      const api = getApi && getApi();
      if (!api) return false;
      busy = true;
      // Set once the create request may have reached the server.
      let sent = false;
      try {
        if (!api.agent.session) await api.login();
        const accountState = account(api, true);
        if (accountState !== 'ok') {
          notify(
            accountState === 'mismatch'
              ? BACKUP_MESSAGES.wrongAccount
              : BACKUP_MESSAGES.unknownAccount,
            { error: true }
          );
          return false;
        }
        const text = editorText(editors[0]);
        const { links, problems } = parseMarkdownLinks(text);
        if (problems.length > 0 || links.length === 0) return false;

        const target = tracker.targetFor(composer);
        let reply;
        let quote;
        if (target) {
          const refs = await resolveTarget(api, target.ref);
          if (target.kind === 'reply') reply = refs;
          else quote = refs.parent;
        }

        const created = await sendBackupRecord({
          text,
          links,
          langs: languages(),
          reply,
          quote,
          now: () => new Date().toISOString(),
          buildCard: (url) =>
            buildCard(url, {
              fetch: (...args) => window.fetch(...args),
              prepareThumb,
              // Never rejects: buildCard treats a 401/403 status as a failed card.
              uploadBlob: (dataUri, mime) =>
                api.uploadBlob(dataUriToBytes(dataUri), mime).then(
                  (blob) => ({ blob }),
                  (e) => ({ error: String(e?.message || e), status: Number(e?.status) || 0 })
                ),
            }),
          detectFacets: async (recordText) => {
            const rt = new RichText({ text: recordText });
            await rt.detectFacets(api.agent);
            return rt.facets;
          },
          createPost: (record) => api.createPost(record),
          notify,
          onSending: () => {
            sent = true;
          },
        });
        if (!created) return false;
        posted.add(composer);
        notify(BACKUP_MESSAGES.posted);
        try {
          await closeComposer(composer);
        } catch (error) {
          // Posted already; the composer just stays open (later sends from it are refused).
          console.warn('[bluesky-navigator] Could not close the composer after posting', error);
        }
        return true;
      } catch (error) {
        notify(failureMessage({ error, sent }), { error: true });
        return false;
      } finally {
        busy = false;
      }
    },
  };
}
