// sidecarActions.js - Reply, repost and like buttons in the script's own post footers
//
// The sidecar panel, the post-view modal's replies, unrolled thread posts and the notification bar
// render posts with the sidecar templates (src/sidecar.html). Their footers have buttons: like
// (`button.sidecar-action`) toggles the post's like; repost opens a small menu, as bsky.app's
// does, whose items repost (or undo the repost) and quote the post; reply
// (`button.sidecar-compose`) opens bsky.app's reply dialog for the post, the way `r` does for a
// focused sidecar reply. One listener on window (capture phase) handles them wherever they are
// rendered, before bsky.app's own click handlers (a feed item opens its post on click) or the
// script's keyboard handler (Enter opens the selected post) can see the event.
//
// When bsky.app shows the same post on the page too (in the feed, in the thread), like and
// repost press bsky.app's own buttons for it, so bsky.app's copy and its counts stay right;
// only without such a copy do they go through the script's API login, after asking the server
// whether the post is liked or reposted already. The other way round,
// liking or reposting with bsky.app's buttons (or `l` / `P` on a feed item) updates the
// footers showing the same post.

/* global CSS, KeyboardEvent */

import constants from './constants.js';
import { announceToScreenReader } from './utils.js';
import { actionLabel, formatCount } from './handlers/postFormatting.js';
import { composeOnPostPage } from './pendingComposer.js';
import { TIMESTAMP_LINK_SELECTOR } from './timestampAge.js';
import { postIdFromPath } from './watch/watchCopy.js';

const ACTION_SELECTOR = 'button.sidecar-action[data-action]';
const COMPOSE_SELECTOR = 'button.sidecar-compose[data-compose]';
const DRILL_SELECTOR = 'button.sidecar-drill-marker';
const REPOST_MENU_CLASS = 'bsky-nav-sidecar-repost-menu';
const MENU_ITEM_SELECTOR = `.${REPOST_MENU_CLASS} [role="menuitem"]`;
/** The script's own rendering of one post: a footer's buttons act on it. */
export const RENDERED_POST_SELECTOR = '.sidecar-post, .unrolled-reply, .proactive-unroll-root';
/** The script's own embed links: they open their target, never the post around them. */
const EMBED_LINK_SELECTOR =
  'a.sidecar-embed-image, a.sidecar-embed-video, a.sidecar-embed-quote, a.sidecar-embed-external';

// bsky.app's own post buttons and its repost menu (Repost / Undo repost, Quote post)
export const NATIVE_LIKE_SELECTOR = 'button[data-testid="likeBtn"]';
export const NATIVE_REPOST_SELECTOR = 'button[data-testid="repostBtn"]';
const NATIVE_REPOST_ITEM_SELECTOR = '[role="menuitem"][data-testid="repostDropdownRepostBtn"]';
export const NATIVE_QUOTE_ITEM_SELECTOR =
  '[role="menuitem"][data-testid="repostDropdownQuoteBtn"], [role="menuitem"][aria-label^="Quote"]';
/** How long to wait for bsky.app to open its repost menu or show a like */
const NATIVE_WAIT_MS = 2000;

export const NO_LOGIN_REASON =
  'Liking and reposting here needs the Bluesky API login (an App Password in Settings)';
export const LOGIN_FAILED_REASON =
  'The Bluesky API login failed: check the App Password in Settings to like and repost here';

const ACTIONS = {
  like: {
    svg: constants.SIDECAR_SVG_LIKE,
    nouns: ['like', 'likes'],
    create: 'createLike',
    remove: 'deleteLike',
    done: ['Like removed', 'Post liked'],
    failed: ["Couldn't remove the like", "Couldn't like the post"],
    animation: ['like-animation-unlike', 'like-animation-like'],
  },
  repost: {
    svg: constants.SIDECAR_SVG_REPOST,
    nouns: ['repost', 'reposts'],
    create: 'createRepost',
    remove: 'deleteRepost',
    done: ['Repost removed', 'Post reposted'],
    failed: ["Couldn't undo the repost", "Couldn't repost the post"],
    animation: ['', ''],
  },
};

let getApi = () => null;
let installed = false;
/** `${action} ${uri}` of the toggles in progress */
const pending = new Set();

/**
 * What the script's page handler offers the buttons (see ItemHandler.sidecarActionsHost):
 *   nativePostFor(uri)       bsky.app's own element for the post, if the page shows it
 *   postIdForNative(element) the post id (rkey) of the bsky.app post an element is in, or null
 *   compose(kind, post)      open bsky.app's 'reply' or 'quote' dialog for a rendered post;
 *                            false if it couldn't
 *   openMediaAt(target)      show the unrolled thread's media from the image clicked;
 *                            false if it isn't one of a thread's
 */
let host = null;
/** What is told of likes and reposts (see onPostAction) */
const actionListeners = new Set();
/**
 * On an element around rendered posts: a mouse click on a button there leaves the keyboard focus
 * on the button, as the keys act on what has the focus.
 */
const KEEP_FOCUS_SELECTOR = '[data-bsky-nav-keep-focus]';
/** True while the script itself clicks bsky.app's buttons (not the user: nothing to mirror) */
let nativeClicking = false;
/** The post id of the bsky.app repost button last clicked: its menu's Repost item acts on it */
let lastNativeRepostPostId = null;

/**
 * Hand the buttons the active page handler (null: none).
 * @param {Object|null} next
 */
export function setSidecarActionsHost(next) {
  host = next;
}

/**
 * Be told of each like and repost made on the page, with the script's buttons or bsky.app's, and
 * of one taken back as it failed; also of posts not rendered now, whose data may be kept.
 * @param {(change: {action: 'like'|'repost', postId: string, on: boolean, recordUri: string}) =>
 *   void} listener `recordUri` is '' when the record isn't known (yet)
 */
export function onPostAction(listener) {
  actionListeners.add(listener);
}

function tellListeners(action, postId, { on, recordUri }) {
  actionListeners.forEach((listener) => listener({ action, postId, on, recordUri }));
}

/**
 * Open bsky.app's reply or quote dialog for a rendered post. On a page without a handler, that is
 * on the post's own page.
 */
function compose(kind, post) {
  if (!post) return false;
  return host ? host.compose(kind, post) : composeOnPostPage(kind, post);
}

const NATIVE_POST_URI_REGEX = /\/app\.bsky\.feed\.post\/([^/\s]+)/;

/**
 * The id of the post one of bsky.app's own like or repost buttons is for, on a page without a
 * handler: from the address in its item's test id (an item on the Notifications page has no link
 * to its post), else from the post's time, which links to it.
 * @param {Element} button
 * @returns {string|null}
 */
export function nativePostIdOfButton(button) {
  const item = button.closest('[data-testid*="/app.bsky.feed.post/"]');
  if (item) return NATIVE_POST_URI_REGEX.exec(item.getAttribute('data-testid'))?.[1] ?? null;
  for (let el = button.parentElement; el; el = el.parentElement) {
    // Beyond the button's own post
    if (el.querySelectorAll(NATIVE_LIKE_SELECTOR).length > 1) return null;
    // The first is the post's own; a quoted post's comes after it
    const time = el.querySelector(TIMESTAMP_LINK_SELECTOR);
    if (time) return postIdFromPath(time.getAttribute('href'));
  }
  return null;
}

/**
 * bsky.app's own copy of a post, on a page without a handler: what holds its buttons. bsky.app
 * keeps earlier pages hidden, and updates every copy when one is pressed. A repost needs one that
 * shows, as its menu opens at the button.
 */
function nativeCopyOf(uri, action) {
  const postId = postIdOfUri(uri);
  const buttons = [...document.querySelectorAll(NATIVE_LIKE_SELECTOR)].filter(
    (button) => nativePostIdOfButton(button) === postId
  );
  const shown = buttons.find((button) => button.getClientRects().length > 0);
  const button = shown ?? (action === 'like' ? buttons[0] : null);
  return button?.closest(`:has(${NATIVE_REPOST_SELECTOR})`) ?? null;
}

/** Whether the repost menu is open, from a button in this element. */
export function isRepostMenuOpenFrom(el) {
  return Boolean(repostMenu) && el.contains(repostMenu.button);
}

/** Forget the page handler, if it is still this one. */
export function clearSidecarActionsHost(previous) {
  if (host === previous) host = null;
}

/**
 * Why like and repost can't be used, or null when they can: they need the API login.
 * @param {Object|null|undefined} api - The script's BlueskyAPI
 * @returns {string|null}
 */
export function actionsDisabledReason(api) {
  if (!api) return NO_LOGIN_REASON;
  if (api.loginFailedAt && !api.agent?.session) return LOGIN_FAILED_REASON;
  return null;
}

/**
 * Whether bsky.app's like button shows the post liked, from its accessible name
 * ("Like (3 likes)" / "Unlike (4 likes)"); null when the name is neither.
 * @param {string|null|undefined} label
 * @returns {boolean|null}
 */
export function nativeLikeOn(label) {
  if (/^unlike\b/i.test(label || '')) return true;
  if (/^like\b/i.test(label || '')) return false;
  return null;
}

/**
 * Whether bsky.app's repost menu shows the post reposted, from its first item's name
 * ("Repost" / "Undo repost"); null when the name is neither. (bsky.app's repost button itself is
 * "Repost or quote post" either way.)
 * @param {string|null|undefined} label
 * @returns {boolean|null}
 */
export function nativeRepostOn(label) {
  if (/^undo repost\b/i.test(label || '')) return true;
  if (/^repost\b/i.test(label || '')) return false;
  return null;
}

/**
 * How to toggle a like or repost the footer shows as `wasOn`:
 *   'native'  press bsky.app's own button (its copy agrees with the footer)
 *   'api'     send it through the script's API login (no bsky.app copy, or bsky.app's copy is
 *             stale and already shows the new state while the server doesn't have it)
 *   'check'   bsky.app's copy disagrees with the footer: ask the server (`serverOn`) first
 *   'none'    the server already has the new state: only the footer was stale
 * @param {boolean} wasOn - The footer's state before the click
 * @param {boolean|null} nativeOn - bsky.app's copy's state, null without a copy
 * @param {boolean} [serverOn] - The server's state, once asked
 * @returns {'native'|'api'|'check'|'none'}
 */
export function planToggle(wasOn, nativeOn, serverOn) {
  if (nativeOn == null) return 'api';
  if (nativeOn === wasOn) return 'native';
  if (serverOn === undefined) return 'check';
  // bsky.app shows the new state already; the server has it, or gets it through the API
  return serverOn === wasOn ? 'api' : 'none';
}

/** The record key of an AT URI: the post id the script uses in URLs and read marks. */
export function postIdOfUri(uri) {
  return String(uri || '')
    .split('/')
    .pop();
}

/**
 * Whether a footer's like or repost button shows the post liked or reposted: a like button is a
 * toggle (`aria-pressed`); the repost button opens a menu, so it keeps its state in `data-on`.
 * @param {HTMLElement} button - A `button.sidecar-action`
 * @returns {boolean}
 */
export function actionOn(button) {
  return button.dataset.action === 'repost'
    ? button.dataset.on === 'true'
    : button.getAttribute('aria-pressed') === 'true';
}

/** Every rendered button for this action on this post (a post can show in several places). */
function buttonsFor(action, uri) {
  return document.querySelectorAll(
    `${ACTION_SELECTOR}[data-action="${action}"][data-uri="${CSS.escape(uri)}"]`
  );
}

/**
 * Show a like or repost state on every button for the post.
 * @param {string} action - 'like' or 'repost'
 * @param {string} uri - The post's AT URI
 * @param {{on: boolean, recordUri: string, count: number}} state
 * @param {{pending?: boolean, animate?: boolean}} [options]
 */
function showState(action, uri, state, { pending: busy = false, animate = false } = {}) {
  const spec = ACTIONS[action];
  tellListeners(action, postIdOfUri(uri), state);
  for (const button of buttonsFor(action, uri)) {
    if (action === 'repost') {
      button.dataset.on = String(state.on);
    } else {
      button.setAttribute('aria-pressed', String(state.on));
    }
    button.setAttribute('aria-label', actionLabel(action, state.on, state.count));
    button.dataset.recordUri = state.recordUri;
    button.dataset.count = String(state.count);
    button.classList.toggle('sidecar-action-pending', busy);
    const icon = button.querySelector('.sidecar-count-icon');
    if (icon) {
      icon.innerHTML = spec.svg[state.on ? 1 : 0];
      const animation = spec.animation[state.on ? 1 : 0];
      if (animate && animation) {
        icon.classList.add(animation);
        setTimeout(() => icon.classList.remove(animation), 300);
      }
    }
    const label = button.querySelector('.sidecar-count-label');
    if (label) label.textContent = formatCount(state.count);
  }
}

/** A short notice in the script's status toast style. */
function notify(message, variant = 'error') {
  const toast = document.createElement('div');
  toast.className = `bsky-nav-status-toast bsky-nav-status-toast-${variant}`;
  toast.setAttribute('role', variant === 'error' ? 'alert' : 'status');
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
}

/**
 * Make every like button display-only (the API login failed or is missing), with the reason as
 * its tooltip. (The repost button still opens its menu: Quote post doesn't need the login, and
 * the menu's Repost item says why it can't be used.)
 * @param {string} reason
 */
export function disableSidecarActions(reason) {
  for (const button of document.querySelectorAll(`${ACTION_SELECTOR}[data-action="like"]`)) {
    button.setAttribute('aria-disabled', 'true');
    button.title = reason;
  }
}

/** Poll until `find` returns something (returned), or give up after `timeout` ms (null). */
async function waitFor(find, timeout = NATIVE_WAIT_MS) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const found = find();
    if (found) return found;
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Click one of bsky.app's controls for the user, without mirroring it back (see onClick). */
function nativeClick(element) {
  nativeClicking = true;
  try {
    element.click();
  } finally {
    nativeClicking = false;
  }
}

/** Close bsky.app's open menu (Escape, as the script closes its hover cards). */
function closeNativeMenu(menuItem) {
  if (!menuItem?.isConnected) return;
  menuItem.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
  );
}

/**
 * Open bsky.app's repost menu from its repost button.
 * @param {HTMLElement} button - bsky.app's repost button
 * @returns {Promise<{repost: HTMLElement|null, quote: HTMLElement|null}|null>} The menu's
 *   items, or null if it didn't open
 */
export async function openNativeRepostMenu(button) {
  nativeClick(button);
  const opened = await waitFor(
    () =>
      document.querySelector(NATIVE_REPOST_ITEM_SELECTOR) ||
      document.querySelector(NATIVE_QUOTE_ITEM_SELECTOR)
  );
  if (!opened) return null;
  return {
    repost: document.querySelector(NATIVE_REPOST_ITEM_SELECTOR),
    quote: document.querySelector(NATIVE_QUOTE_ITEM_SELECTOR),
  };
}

/**
 * Open bsky.app's quote dialog for one of its posts: its repost menu's Quote post item.
 * @param {HTMLElement} post - bsky.app's element for the post
 * @returns {Promise<boolean>} Whether the dialog was asked for
 */
export async function quoteNativePost(post) {
  const button = post?.querySelector(NATIVE_REPOST_SELECTOR);
  if (!button) return false;
  const menu = await openNativeRepostMenu(button);
  if (!menu?.quote) {
    closeNativeMenu(menu?.repost);
    return false;
  }
  nativeClick(menu.quote);
  return true;
}

/**
 * bsky.app's control for a like or repost on its copy of a post: its state, a way to toggle it,
 * and a way to back out (the repost menu has to be opened to read the state).
 * @returns {Promise<{on: boolean, toggle: () => Promise<boolean>, cancel: () => void}|null>}
 *   null when bsky.app's copy has no such button or its state can't be read
 */
async function nativeControl(action, post) {
  if (action === 'like') {
    const button = post.querySelector(NATIVE_LIKE_SELECTOR);
    const on = nativeLikeOn(button?.getAttribute('aria-label'));
    if (on == null) return null;
    return {
      on,
      // Done when bsky.app shows the new state
      toggle: async () => {
        nativeClick(button);
        return !!(await waitFor(
          () =>
            nativeLikeOn(post.querySelector(NATIVE_LIKE_SELECTOR)?.getAttribute('aria-label')) ===
            !on
        ));
      },
      cancel: () => {},
    };
  }
  const button = post.querySelector(NATIVE_REPOST_SELECTOR);
  if (!button) return null;
  const menu = await openNativeRepostMenu(button);
  const on = nativeRepostOn(menu?.repost?.getAttribute('aria-label'));
  if (on == null) {
    closeNativeMenu(menu?.repost || menu?.quote);
    return null;
  }
  let open = true;
  return {
    on,
    toggle: async () => {
      open = false;
      nativeClick(menu.repost);
      return true;
    },
    cancel: () => {
      if (open) closeNativeMenu(menu.repost);
      open = false;
    },
  };
}

/** The post as the server has it, with its like and repost records in `viewer`. */
async function fetchPost(api, uri) {
  const [post] = await api.getPosts([uri]);
  return { ...post, viewer: post?.viewer || {} };
}

/**
 * Put the keyboard focus back where it was: bsky.app's menu hands it to its repost button when
 * it closes, which would pull the page to the feed's copy of the post.
 */
function restoreFocus(before) {
  setTimeout(() => {
    const now = document.activeElement;
    if (now === before) return;
    if (before && before !== document.body && before.isConnected) {
      before.focus({ preventScroll: true });
    } else if (now && now !== document.body && typeof now.blur === 'function') {
      now.blur();
    }
  }, 0);
}

/**
 * Toggle the like or repost of a footer button's post: show the new state at once, then send
 * it, through bsky.app's own button when bsky.app shows the post too (so its copy updates),
 * else through the API; on failure put the old state back and say so.
 * @param {HTMLButtonElement} button - A `button.sidecar-action`
 * @returns {Promise<boolean>} Whether the toggle was sent and succeeded
 */
export async function toggleSidecarAction(button) {
  const { action, uri, cid } = button.dataset;
  const spec = ACTIONS[action];
  if (!spec || !uri) return false;
  const api = getApi();
  const reason = actionsDisabledReason(api);
  if (reason) {
    notify(reason, 'warning');
    return false;
  }
  const key = `${action} ${uri}`;
  if (pending.has(key)) return false;

  const wasOn = actionOn(button);
  const count = Number(button.dataset.count) || 0;
  const before = { on: wasOn, recordUri: button.dataset.recordUri || '', count };
  const after = { on: !wasOn, recordUri: '', count: Math.max(0, count + (wasOn ? -1 : 1)) };

  pending.add(key);
  showState(action, uri, after, { pending: true, animate: true });
  const focusBefore = document.activeElement;
  let control = null;
  try {
    const nativePost = host ? host.nativePostFor(uri) : nativeCopyOf(uri, action);
    control = nativePost ? await nativeControl(action, nativePost) : null;
    let plan = planToggle(wasOn, control ? control.on : null);
    let server = null;
    if (plan === 'check') {
      control.cancel();
      await api.login();
      server = await fetchPost(api, uri);
      plan = planToggle(wasOn, control.on, Boolean(server.viewer[action]));
    }
    if (plan === 'native') {
      if (!(await control.toggle())) throw new Error(`bsky.app's ${action} button didn't change`);
    } else if (plan === 'none') {
      after.recordUri = server.viewer[action] || '';
    } else {
      control?.cancel();
      await api.login();
      if (wasOn) {
        // A footer updated from bsky.app's buttons doesn't know the record: ask for it
        const recordUri =
          before.recordUri || (server || (await fetchPost(api, uri))).viewer[action];
        // No record: the server doesn't have it either, which is what was asked
        if (recordUri) await api[spec.remove](recordUri);
      } else {
        // Made on another page or device since the footer was drawn: a second record would stay
        // when the first is taken back
        server ??= await fetchPost(api, uri);
        const existing = server.viewer[action];
        if (existing) after.count = server[`${action}Count`] ?? count;
        after.recordUri = existing || (await api[spec.create](uri, cid))?.uri || '';
      }
    }
    showState(action, uri, after);
    announceToScreenReader(
      `${spec.done[after.on ? 1 : 0]}. ${after.count} ${spec.nouns[after.count === 1 ? 0 : 1]}.`
    );
    return true;
  } catch (error) {
    console.error(`Failed to ${wasOn ? 'undo' : 'send'} ${action}:`, error);
    control?.cancel();
    showState(action, uri, before);
    notify(spec.failed[wasOn ? 0 : 1]);
    const nowReason = actionsDisabledReason(api);
    if (nowReason) disableSidecarActions(nowReason);
    return false;
  } finally {
    pending.delete(key);
    if (control && action === 'repost') restoreFocus(focusBefore);
  }
}

/**
 * Show a like or repost made with bsky.app's own buttons on the footers of the same post, and
 * tell the listeners.
 * @param {string} action - 'like' or 'repost'
 * @param {string} postId - The post's record key
 * @param {boolean} on - The state bsky.app is changing to
 */
export function mirrorNativeAction(action, postId, on) {
  // The footer's own toggle is in flight: it knows better
  const isPending = [...pending].some(
    (key) => key.startsWith(`${action} `) && postIdOfUri(key) === postId
  );
  if (isPending) return;
  tellListeners(action, postId, { on, recordUri: '' });
  const uris = new Set(
    [...document.querySelectorAll(`${ACTION_SELECTOR}[data-action="${action}"]`)]
      .map((button) => button.dataset.uri)
      .filter((uri) => uri && postIdOfUri(uri) === postId)
  );
  for (const uri of uris) {
    const button = buttonsFor(action, uri)[0];
    if (!button || actionOn(button) === on) continue;
    const count = Number(button.dataset.count) || 0;
    showState(action, uri, {
      on,
      // bsky.app knows the record; the footer asks the server for it if it needs it
      recordUri: '',
      count: Math.max(0, count + (on ? 1 : -1)),
    });
  }
}

/**
 * The user (or a key like `l`) clicked one of bsky.app's own buttons: mirror a like or repost on
 * the script's footers. Seen in the capture phase, before bsky.app updates, so the button still
 * shows the state it is leaving.
 */
function watchNativeClick(target) {
  const postIdOf = (button) => (host ? host.postIdForNative(button) : nativePostIdOfButton(button));
  const like = target.closest(NATIVE_LIKE_SELECTOR);
  if (like) {
    const postId = postIdOf(like);
    const on = nativeLikeOn(like.getAttribute('aria-label'));
    if (postId && on != null) mirrorNativeAction('like', postId, !on);
    return;
  }
  const repost = target.closest(NATIVE_REPOST_SELECTOR);
  if (repost) {
    lastNativeRepostPostId = postIdOf(repost);
    return;
  }
  const item = target.closest(NATIVE_REPOST_ITEM_SELECTOR);
  if (item && lastNativeRepostPostId) {
    const on = nativeRepostOn(item.getAttribute('aria-label'));
    if (on != null) mirrorNativeAction('repost', lastNativeRepostPostId, !on);
    lastNativeRepostPostId = null;
  }
}

/**
 * The open repost menu, if any: {el, button, items, index, returnFocus, onOutside, onScroll}.
 * Only one is open at a time.
 */
let repostMenu = null;
let repostMenuSeq = 0;

/**
 * Close the open repost menu, if any.
 * @param {{focus?: boolean}} [options] - focus: hand the keyboard back to where it was when the
 *   menu opened (the repost button, or what `p` left focused)
 */
export function closeSidecarRepostMenu({ focus = false } = {}) {
  const menu = repostMenu;
  if (!menu) return;
  repostMenu = null;
  window.removeEventListener('pointerdown', menu.onOutside, true);
  window.removeEventListener('scroll', menu.onScroll, true);
  window.removeEventListener('resize', menu.onScroll);
  menu.button.setAttribute('aria-expanded', 'false');
  menu.button.removeAttribute('aria-controls');
  // Removing the menu leaves the keyboard on the page's body, unless it goes back
  menu.el.remove();
  const target = menu.returnFocus;
  if (focus && target && target !== document.body && target.isConnected) {
    target.focus({ preventScroll: true });
  }
}

/** Move the menu's keyboard focus to item `index` (wrapping). */
function focusMenuItem(index) {
  const menu = repostMenu;
  if (!menu) return;
  const count = menu.items.length;
  menu.index = ((index % count) + count) % count;
  menu.items.forEach((item, i) =>
    item.classList.toggle('bsky-nav-menu-item-selected', i === menu.index)
  );
  menu.items[menu.index].focus({ preventScroll: true });
}

/** Place the menu below its button (above it when there is no room), inside the viewport. */
function positionMenu(el, button) {
  const rect = button.getBoundingClientRect();
  const width = el.offsetWidth;
  const height = el.offsetHeight;
  const margin = 8;
  let top = rect.bottom + 4;
  if (top + height > window.innerHeight - margin && rect.top - height - 4 >= margin) {
    top = rect.top - height - 4;
  }
  const left = Math.min(Math.max(margin, rect.left), window.innerWidth - width - margin);
  el.style.top = `${Math.max(margin, top)}px`;
  el.style.left = `${Math.max(margin, left)}px`;
}

function menuItem(kind, label, svg) {
  const item = document.createElement('div');
  item.setAttribute('role', 'menuitem');
  item.tabIndex = -1;
  item.dataset.item = kind;
  item.className = 'bsky-nav-sidecar-repost-menu-item';
  const text = document.createElement('span');
  text.className = 'bsky-nav-sidecar-repost-menu-label';
  text.textContent = label;
  const icon = document.createElement('span');
  icon.className = 'bsky-nav-sidecar-repost-menu-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = svg;
  item.append(text, icon);
  return item;
}

/**
 * Open the repost menu of a footer's repost button: "Repost" (or "Undo repost") and
 * "Quote post", as bsky.app's repost button does. The first item gets the keyboard focus.
 * @param {HTMLButtonElement} button - A footer's `button.sidecar-action[data-action="repost"]`
 * @param {{returnFocus?: Element|null}} [options] - Where Escape hands the keyboard back to
 *   (default: the button)
 * @returns {boolean} Whether the menu opened
 */
export function openSidecarRepostMenu(button, { returnFocus = button } = {}) {
  if (!button?.isConnected || button.dataset.action !== 'repost') return false;
  closeSidecarRepostMenu();
  const on = actionOn(button);
  const reason = actionsDisabledReason(getApi());
  const id = `bsky-nav-sidecar-repost-menu-${++repostMenuSeq}`;

  const el = document.createElement('div');
  el.id = id;
  // The look of the script's repost menu for feed items (ItemHandler.showRepostMenuFeedback)
  el.className = `bsky-nav-menu-feedback-menu ${REPOST_MENU_CLASS}`;
  el.setAttribute('role', 'menu');
  el.setAttribute('aria-label', 'Repost or quote post');

  const repostItem = menuItem(
    'repost',
    on ? 'Undo repost' : 'Repost',
    constants.SIDECAR_SVG_REPOST[on ? 1 : 0]
  );
  if (reason) {
    repostItem.setAttribute('aria-disabled', 'true');
    repostItem.title = reason;
    const note = document.createElement('span');
    note.className = 'bsky-nav-sidecar-repost-menu-reason';
    note.id = `${id}-reason`;
    note.textContent = reason;
    repostItem.append(note);
    repostItem.setAttribute('aria-label', on ? 'Undo repost' : 'Repost');
    repostItem.setAttribute('aria-describedby', note.id);
  }
  const quoteItem = menuItem('quote', 'Quote post', constants.SIDECAR_SVG_QUOTE);
  el.append(repostItem, quoteItem);
  document.body.appendChild(el);
  positionMenu(el, button);

  button.setAttribute('aria-controls', id);
  button.setAttribute('aria-expanded', 'true');
  const onOutside = (event) => {
    const target = event.target;
    // The button's own click closes the menu (see onClick)
    if (el.contains(target) || button.contains(target)) return;
    closeSidecarRepostMenu();
  };
  // The menu follows its button as the page or the panel under it scrolls, and closes once the
  // button is gone or out of sight
  const onScroll = () => {
    const rect = button.getBoundingClientRect();
    const gone =
      !button.isConnected ||
      rect.bottom <= 0 ||
      rect.top >= window.innerHeight ||
      (rect.width === 0 && rect.height === 0);
    if (gone) {
      closeSidecarRepostMenu();
    } else {
      positionMenu(el, button);
    }
  };
  // The pointer moves the selection as the keys do
  el.addEventListener('pointermove', (event) => {
    const index = repostMenu?.items.indexOf(event.target.closest?.('[role="menuitem"]'));
    if (index >= 0 && index !== repostMenu.index) focusMenuItem(index);
  });
  window.addEventListener('pointerdown', onOutside, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onScroll);
  repostMenu = {
    el,
    button,
    items: [repostItem, quoteItem],
    index: 0,
    returnFocus,
    onOutside,
    onScroll,
  };
  focusMenuItem(0);
  return true;
}

/**
 * Do what a repost menu item says: toggle the repost (through bsky.app's copy of the post when
 * the page shows it) or open bsky.app's quote dialog. A disabled Repost item does nothing.
 * @param {HTMLElement} item - A menu item
 * @param {{keyboard: boolean}} how - keyboard: hand the keyboard back to where it was when the
 *   menu opened; a mouse click leaves it with the script's navigation
 */
function activateMenuItem(item, { keyboard }) {
  const menu = repostMenu;
  if (!menu || item.getAttribute('aria-disabled') === 'true') return;
  let { button } = menu;
  // Re-rendered while the menu was open: the same post's new button
  if (!button.isConnected) button = buttonsFor('repost', button.dataset.uri)[0] || button;
  closeSidecarRepostMenu({ focus: keyboard || Boolean(button.closest(KEEP_FOCUS_SELECTOR)) });
  if (item.dataset.item === 'repost') {
    toggleSidecarAction(button);
    return;
  }
  const post = button.closest(RENDERED_POST_SELECTOR);
  if (!compose('quote', post)) notify("Couldn't open the quote dialog");
}

/**
 * Keys while the repost menu is open: arrows and j/k move, Enter and Space choose, Escape and
 * Tab close it. No key reaches the script's shortcuts or bsky.app meanwhile.
 * @returns {boolean} Whether the menu took the key (it was open)
 */
function onMenuKeydown(event) {
  const menu = repostMenu;
  if (!menu) return false;
  event.stopPropagation();
  event.stopImmediatePropagation();
  // Browser shortcuts (Ctrl/Cmd+...) keep working
  if (event.ctrlKey || event.metaKey || event.altKey) return true;
  const handled = () => event.preventDefault();
  switch (event.key) {
    case 'ArrowDown':
    case 'j':
      handled();
      focusMenuItem(menu.index + 1);
      break;
    case 'ArrowUp':
    case 'k':
      handled();
      focusMenuItem(menu.index - 1);
      break;
    case 'Home':
      handled();
      focusMenuItem(0);
      break;
    case 'End':
      handled();
      focusMenuItem(menu.items.length - 1);
      break;
    case 'Enter':
    case ' ':
      handled();
      if (!event.repeat) activateMenuItem(menu.items[menu.index], { keyboard: true });
      break;
    case 'Escape':
    case 'Tab':
      handled();
      closeSidecarRepostMenu({ focus: true });
      break;
    default:
      break;
  }
  return true;
}

function onClick(event) {
  const target = event.target;
  if (typeof target?.closest !== 'function') return;
  const menuItemEl = target.closest(MENU_ITEM_SELECTOR);
  if (menuItemEl) {
    event.preventDefault();
    event.stopPropagation();
    activateMenuItem(menuItemEl, { keyboard: event.detail === 0 });
    return;
  }
  if (target.closest(`.${REPOST_MENU_CLASS}`)) {
    event.stopPropagation();
    return;
  }
  const button = target.closest(ACTION_SELECTOR);
  const composeButton = button ? null : target.closest(COMPOSE_SELECTOR);
  if (button || composeButton) {
    // Not the post's own click (bsky.app opens a feed item's post) nor the script's
    event.preventDefault();
    event.stopPropagation();
    // A mouse click leaves the keyboard with the script's navigation, not on the button
    const pressed = button || composeButton;
    if (event.detail > 0 && !pressed.closest(KEEP_FOCUS_SELECTOR)) pressed.blur();
    if (button?.dataset.action === 'repost') {
      // The button opens and closes its menu
      const open = repostMenu?.button === button;
      closeSidecarRepostMenu();
      if (!open) openSidecarRepostMenu(button);
    } else if (button) {
      toggleSidecarAction(button);
    } else {
      const kind = composeButton.dataset.compose;
      if (!compose(kind, composeButton.closest(RENDERED_POST_SELECTOR))) {
        notify(`Couldn't open the ${kind} dialog`);
      }
    }
    return;
  }
  // An unrolled thread's images open in the media viewer. Not a click meant for a new tab
  const plainClick = !(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey);
  if (plainClick && !nativeClicking && host?.openMediaAt?.(target)) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  // Embed links navigate as links do, without the post around them reacting too
  if (target.closest(EMBED_LINK_SELECTOR)) {
    event.stopPropagation();
    return;
  }
  if (!nativeClicking) watchNativeClick(target);
}

function onKeydown(event) {
  if (onMenuKeydown(event)) return;
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const target = event.target;
  if (typeof target?.closest !== 'function') return;
  // Enter and Space press a focused button or link instead of the script's shortcuts
  if (
    target.closest(ACTION_SELECTOR) ||
    target.closest(COMPOSE_SELECTOR) ||
    target.closest(DRILL_SELECTOR) ||
    target.closest(EMBED_LINK_SELECTOR)
  ) {
    event.stopPropagation();
  }
}

/**
 * Handle the buttons in the script's footers from now on.
 * @param {{api: Object|null}} options - The script's BlueskyAPI (null without a login)
 */
export function installSidecarActions({ api }) {
  getApi = () => api;
  if (installed) return;
  installed = true;
  window.addEventListener('click', onClick, true);
  window.addEventListener('keydown', onKeydown, true);
  // Nor do the other key events while the repost menu is open
  for (const type of ['keypress', 'keyup']) {
    window.addEventListener(
      type,
      (event) => {
        if (repostMenu) event.stopImmediatePropagation();
      },
      true
    );
  }
}
