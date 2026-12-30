// The watch bells: the ones put into Bluesky's post action rows and those in the markup of
// replyBell.js, their state and their presses. On a reply that a watch above covers, the bell turns
// the news from its own branch off and on; on any other post it starts and stops a watch.
// ItemHandler decides which of Bluesky's posts get a bell.

import { FILLED_BELL_SVG, OFF_BELL_SVG, OUTLINE_BELL_SVG } from '../icons.js';
import { guardButtonKeys } from '../buttonKeys.js';
import { showMuteToast } from '../topics/muteToast.js';
import { announceToScreenReader } from '../utils.js';
import {
  COUNT_CLASS,
  ICON_CLASS,
  INFO_ATTRS,
  OWN_ATTR,
  WATCH_BUTTON_CLASS,
  bellHtml,
} from './replyBell.js';
import { onLearned } from './replyPaths.js';
import { WATCH_CHANGED_EVENT, watchService } from './WatchService.js';
import {
  WATCH_LIMIT_MESSAGE,
  branchOffMessage,
  newsOfKinds,
  replyBellLabel,
  watchButtonLabel,
} from './watchCopy.js';
import { closeWatchMenu, openWatchMenu, watchMenuAnchor } from './watchMenu.js';

export { WATCH_BUTTON_CLASS };
const WRAP_CLASS = 'bsky-nav-watch-wrap';
const WATCHED_CLASS = 'bsky-nav-watch-btn-watched';
const ICONS = {
  watched: FILLED_BELL_SVG,
  on: FILLED_BELL_SVG,
  off: OFF_BELL_SVG,
  none: OUTLINE_BELL_SVG,
};
const NOTICE_MS = 4000;
/** How long a press on a bell has to last to open its watch menu instead of toggling. */
export const LONG_PRESS_MS = 500;
const MENU_HINT = 'Right-click, long-press or W to choose replies, their depth, reposts, quotes';
/** For a reply without a watch of its own, which opening the menu starts. */
const OWN_WATCH_HINT = 'Right-click, long-press or W to watch it for replies, reposts, quotes';

const notices = new WeakMap();
let clicksInstalled = false;
let isRefreshDue = false;
// The pending long press ({button, timer}), and the bell whose long press opened its menu (its
// click that follows is not a toggle)
let longPress = null;
let longPressed = null;

/**
 * The WatchInfo a bell carries in its data attributes.
 * @param {HTMLElement} button
 * @returns {object} WatchInfo
 */
export function watchInfoFromButton(button) {
  const read = ([field, attr]) => [field, button.getAttribute(attr) || null];
  const info = Object.fromEntries(Object.entries(INFO_ATTRS).map(read));
  return { ...info, snippet: info.snippet ?? '' };
}

function setInfo(button, info) {
  for (const [field, attr] of Object.entries(INFO_ATTRS)) {
    button.setAttribute(attr, info[field] || '');
  }
}

/**
 * What the bell of a post shows and does. `watched`: the post has a watch, and no other covers it;
 * `on` / `off`: a watch above it reports the replies to it, or doesn't; `none`: a press watches it.
 * @param {{postId: string, uri?: string|null}} info WatchInfo
 * @returns {'watched'|'on'|'off'|'none'}
 */
export function bellState({ postId, uri }) {
  const branch = watchService.branchFor(uri || postId);
  if (branch) return branch.on ? 'on' : 'off';
  return watchService.isWatched(postId) ? 'watched' : 'none';
}

/**
 * Put a bell in an item's Bluesky action row, after the last built-in button, or reuse
 * the one already there. Items without an action row get none.
 * @param {HTMLElement} itemEl
 * @param {object} info WatchInfo
 * @returns {HTMLElement | null} the bell button
 */
export function ensureWatchButton(itemEl, info) {
  if (!itemEl || !info) return null;
  const group = actionGroup(itemEl);
  if (!group) return null;
  let button = bellInGroup(group);
  if (!button) {
    const wrap = document.createElement('div');
    wrap.className = WRAP_CLASS;
    wrap.innerHTML = bellHtml(info);
    group.append(wrap);
    button = wrap.firstElementChild;
  }
  setInfo(button, info);
  return button;
}

/** The right-hand group of an item's action row (holds the "..." button), if any. */
function actionGroup(itemEl) {
  const dropdown = itemEl.querySelector('button[data-testid="postDropdownBtn"]');
  return dropdown?.parentElement?.parentElement ?? null;
}

function bellInGroup(group) {
  return group.querySelector(`:scope > .${WRAP_CLASS} > .${WATCH_BUTTON_CLASS}`);
}

/**
 * The bell already in an item's action row, if any.
 * @param {HTMLElement} itemEl
 * @returns {HTMLElement | null}
 */
export function findWatchButton(itemEl) {
  const group = itemEl ? actionGroup(itemEl) : null;
  return group ? bellInGroup(group) : null;
}

function refreshOne(button) {
  button.hidden = !watchService.isEnabled();
  if (button.hidden) return;
  const info = watchInfoFromButton(button);
  const { postId } = info;
  const watched = watchService.isWatched(postId);
  const state = watched && button.hasAttribute(OWN_ATTR) ? 'watched' : bellState(info);
  const unseen = watched ? watchService.unseenCountFor(postId) : 0;
  const breakdown = watched ? watchService.unseenBreakdownFor(postId) : undefined;
  const kinds = watchService.defaultKinds();
  const isCovered = state === 'on' || state === 'off';
  const labelFor = (hasApi) =>
    isCovered
      ? replyBellLabel({ on: state === 'on', unseen, breakdown })
      : watchButtonLabel({ watched, unseen, hasApi, breakdown, kinds }).title;

  if (button.dataset.state !== state) {
    button.dataset.state = state;
    button.classList.toggle(WATCHED_CLASS, state === 'watched' || state === 'on');
    const icon = button.querySelector(`.${ICON_CLASS}`);
    if (icon) icon.innerHTML = ICONS[state];
  }
  button.setAttribute('aria-pressed', String(state === 'watched' || state === 'on'));
  // The screen reader label leaves out the login hint, which the tooltip carries
  button.setAttribute('aria-label', labelFor(true));
  // The tooltip also says how to reach the watch menu (the bell has aria-haspopup for that)
  const hint = isCovered && !watched ? OWN_WATCH_HINT : MENU_HINT;
  button.title = notices.get(button)?.message ?? `${labelFor(watchService.hasApi())}\n${hint}`;

  const count = button.querySelector(`.${COUNT_CLASS}`);
  if (count) {
    count.textContent = unseen > 99 ? '99+' : unseen > 0 ? String(unseen) : '';
    count.hidden = unseen === 0;
  }
}

function bellsIn(root) {
  const bells = [...root.querySelectorAll(`.${WATCH_BUTTON_CLASS}`)];
  if (root.classList?.contains(WATCH_BUTTON_CLASS)) bells.push(root);
  return bells;
}

/**
 * Bring every bell under `root` up to date with the watch service: icon, pressed state,
 * label, tooltip and unseen count. Copies of a bell (e.g. in the post view modal) are
 * matched by their post id, so they update too.
 * @param {ParentNode} [root=document]
 */
export function refreshWatchButtons(root = document) {
  for (const button of bellsIn(root)) refreshOne(button);
}

/** Refresh every bell on the page, once for all that was learned in one go. */
function refreshSoon() {
  if (isRefreshDue) return;
  isRefreshDue = true;
  window.queueMicrotask(() => {
    isRefreshDue = false;
    refreshWatchButtons();
  });
}

/**
 * Remove the bells in Bluesky's action rows under `root` (used when watching is turned off; those
 * of the script's own posts are hidden then).
 * @param {ParentNode} [root=document]
 */
export function removeWatchButtons(root = document) {
  for (const wrap of root.querySelectorAll(`.${WRAP_CLASS}`)) wrap.remove();
}

/**
 * Show a message in a bell's tooltip for a few seconds (e.g. the watch limit).
 * @param {HTMLElement} button
 * @param {string} message
 */
export function showWatchButtonNotice(button, message) {
  const previous = notices.get(button);
  if (previous) clearTimeout(previous.timer);
  const timer = setTimeout(() => {
    notices.delete(button);
    refreshOne(button);
  }, NOTICE_MS);
  notices.set(button, { message, timer });
  refreshOne(button);
}

function cancelLongPress() {
  if (!longPress) return;
  clearTimeout(longPress.timer);
  longPress = null;
}

/**
 * Say that no more posts can be watched.
 * @param {HTMLElement|null} [button] the bell to say it on, too
 */
export function noteLimit(button) {
  announceToScreenReader(WATCH_LIMIT_MESSAGE);
  if (button) showWatchButtonNotice(button, WATCH_LIMIT_MESSAGE);
}

/** Start or stop a post's own watch. */
function toggleWatch(info, button) {
  const { ok, watched, reason } = watchService.toggle(info);
  if (ok) {
    const news = newsOfKinds(watchService.getKinds(info.postId));
    announceToScreenReader(watched ? `Watching thread for ${news}` : 'Stopped watching thread');
  } else if (reason === 'limit') {
    noteLimit(button);
  }
  return ok;
}

/** Turn the replies to a covered reply on or off; off can be undone. */
function toggleBranch({ postId, uri, authorHandle }, on) {
  const id = uri || postId;
  const { ok, undo } = watchService.setBranch(id, on);
  if (ok && on) {
    const name = authorHandle ? `@${authorHandle}` : 'this post';
    announceToScreenReader(`Turned on replies to ${name}`);
  } else if (ok) {
    showMuteToast({
      message: branchOffMessage(authorHandle),
      onUndo: () => {
        if (!undo()) noteLimit(null);
      },
    });
  }
  return ok;
}

/** Does what a press on some bells means elsewhere, and tells whether it did. */
let takePress = () => false;

/**
 * Have the presses on some bells done by the part of the script they are in.
 * @param {(button: HTMLElement) => boolean} listener whether it was one of those
 */
export function onBellPress(listener) {
  takePress = listener;
}

/**
 * Do what a post's bell does, also for one whose bell isn't on the page, then say what happened.
 * @param {object|null} info WatchInfo
 * @param {HTMLElement|null} [button] the bell, if there is one
 * @returns {boolean} whether something changed
 */
export function pressBell(info, button = null) {
  if (!info?.postId || !watchService.isEnabled()) return false;
  if (button && takePress(button)) return true;
  const state = bellState(info);
  if (state === 'on' || state === 'off') return toggleBranch(info, state === 'off');
  return toggleWatch(info, button);
}

/**
 * Open the watch menu of a post (watching it first, with the default kinds, if it isn't watched),
 * then say what happened.
 * @param {object|null} info WatchInfo
 * @param {HTMLElement|null} button the post's bell, if it has one
 * @param {Element|null} anchor what the menu is placed against
 * @param {{onFocusLost?: () => void}} [options] called as the menu closes if what had the focus
 *   before is gone
 */
export function openBellMenu(info, button, anchor, { onFocusLost } = {}) {
  if (!info?.postId || !anchor) return;
  const onResult = ({ ok, watched, reason }) => {
    if (ok && !watched) announceToScreenReader('Stopped watching thread');
    else if (reason === 'limit') noteLimit(button);
  };
  const returnFocus = document.activeElement;
  const result = openWatchMenu({ info, anchor, returnFocus, onFocusLost, onResult });
  if (!result.ok) onResult(result);
}

function openMenu(button) {
  if (watchMenuAnchor() === button) return;
  openBellMenu(watchInfoFromButton(button), button, button);
}

function onBellEvent(event) {
  const button = bellFromTarget(event.target);
  if (!button) return;
  // Consume the whole press so Bluesky's row handlers never open the post, and ours never
  // mark it read or move the selection
  event.preventDefault();
  event.stopPropagation();
  if (event.type === 'pointerdown') {
    cancelLongPress();
    longPressed = null;
    if (event.button !== 0) return;
    const timer = setTimeout(() => {
      longPress = null;
      longPressed = button;
      openMenu(button);
    }, LONG_PRESS_MS);
    longPress = { button, timer };
  } else if (event.type === 'contextmenu') {
    cancelLongPress();
    openMenu(button);
  } else if (event.type === 'click') {
    cancelLongPress();
    if (longPressed === button) {
      longPressed = null;
      return;
    }
    // A click on the bell of the open menu just closes the menu
    if (watchMenuAnchor() === button) {
      closeWatchMenu();
      return;
    }
    pressBell(watchInfoFromButton(button), button);
  }
}

function bellFromTarget(target) {
  return typeof target?.closest === 'function' ? target.closest(`.${WATCH_BUTTON_CLASS}`) : null;
}

/**
 * Handle presses on every bell, and keep the bells up to date, from now on. A click does what the
 * bell says; a right-click or a long press (LONG_PRESS_MS) opens the watch menu.
 */
export function installWatchButtonClicks() {
  if (clicksInstalled) return;
  clicksInstalled = true;
  document.addEventListener(WATCH_CHANGED_EVENT, () => refreshWatchButtons());
  // Loading a thread tells which of its replies a watch covers
  onLearned(refreshSoon);
  for (const type of ['pointerdown', 'mousedown', 'click', 'contextmenu']) {
    document.addEventListener(type, onBellEvent, true);
  }
  // A press that ends (or moves off as a scroll) before the long-press delay is a click
  for (const type of ['pointerup', 'pointercancel']) {
    window.addEventListener(type, cancelLongPress, true);
  }
  guardButtonKeys(`.${WATCH_BUTTON_CLASS}`);
}
