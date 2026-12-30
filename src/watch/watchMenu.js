// The per-post watch menu: Replies / Reposts / Quotes checkboxes for one post's watch and a slider for
// how deep the replies go, opened by a right-click or long press on its bell, or W on the focused
// post. It has the look and keys of the sidecar's repost menu (src/sidecarActions.js);
// src/popupMenu.js has the keys, focus and closing. Enter or Space toggle the focused kind, left and
// right move the slider, and the menu stays open.

import { openPopupMenu } from '../popupMenu.js';
import { MAX_DEPTH } from './reach.js';
import { depthLabel } from './watchCopy.js';
import { watchService, WATCH_CHANGED_EVENT } from './WatchService.js';
import { KIND_LABELS, WATCH_KINDS } from './watchKinds.js';

export const WATCH_MENU_CLASS = 'bsky-nav-watch-menu';
const ITEM_CLASS = 'bsky-nav-watch-menu-item';
const CHECK_CLASS = 'bsky-nav-watch-menu-check';
const DEPTH_CLASS = 'bsky-nav-watch-menu-depth';

const CHECK_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" ' +
  'stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
  'focusable="false"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>';

/** The open menu, if any: {popup, anchor, info, items, depth, onResult}. Only one is open at a time. */
let menu = null;
let menuSeq = 0;

/** Whether the watch menu is open (for the post `postId`, when given). */
export function isWatchMenuOpen(postId) {
  return Boolean(menu) && (postId === undefined || menu.info.postId === postId);
}

/** The anchor of the open menu, if any. */
export function watchMenuAnchor() {
  return menu?.anchor ?? null;
}

/**
 * Close the watch menu, if open.
 * @param {{focus?: boolean}} [options] focus: hand the keyboard back to where it was when the
 *   menu opened
 */
export function closeWatchMenu(options) {
  menu?.popup?.close(options);
}

function createItem(kind) {
  const item = document.createElement('div');
  item.setAttribute('role', 'menuitemcheckbox');
  item.tabIndex = -1;
  item.dataset.kind = kind;
  item.className = ITEM_CLASS;
  const check = document.createElement('span');
  check.className = CHECK_CLASS;
  check.setAttribute('aria-hidden', 'true');
  check.innerHTML = CHECK_SVG;
  const label = document.createElement('span');
  label.className = `${ITEM_CLASS}-label`;
  label.textContent = KIND_LABELS[kind];
  item.append(check, label);
  return item;
}

/** The slider for how deep the replies go. */
function createDepthItem(id) {
  const item = document.createElement('div');
  item.setAttribute('role', 'none');
  item.className = `${ITEM_CLASS} ${DEPTH_CLASS}`;
  item.innerHTML =
    `<label class="${DEPTH_CLASS}-label" for="${id}">Depth</label>` +
    `<span class="${DEPTH_CLASS}-value" aria-hidden="true"></span>` +
    `<input type="range" id="${id}" min="1" max="${MAX_DEPTH}" step="1" tabindex="-1">`;
  return item;
}

/** Show each item's state from the watch service (checked only while the post is watched). */
function syncItems() {
  if (!menu) return;
  const watched = watchService.isWatched(menu.info.postId);
  const kinds = watchService.getKinds(menu.info.postId);
  for (const item of menu.items) {
    if (item === menu.depth) continue;
    item.setAttribute('aria-checked', String(watched && Boolean(kinds[item.dataset.kind])));
  }
  const depth = watchService.getDepth(menu.info.postId);
  const slider = menu.depth.querySelector('input');
  slider.disabled = !watched || !kinds.replies;
  slider.value = String(depth ?? MAX_DEPTH);
  slider.setAttribute('aria-valuetext', depthLabel(depth));
  menu.depth.classList.toggle(`${DEPTH_CLASS}-off`, slider.disabled);
  menu.depth.querySelector(`.${DEPTH_CLASS}-value`).textContent = depthLabel(depth);
}

/** Toggle an item's kind. Turning the last kind off stops watching the post. */
function toggleItem(item) {
  if (!menu) return;
  const { info, onResult } = menu;
  const kind = item.dataset.kind;
  const on = item.getAttribute('aria-checked') !== 'true';
  const result = watchService.setKind(info, kind, on);
  syncItems();
  onResult?.(result, { kind, on });
}

/**
 * Open the watch menu for a post. A post that isn't watched yet starts being watched with the
 * default kinds (replies, plus reposts / quotes when their settings are on) and depth.
 * @param {object} options
 * @param {object} options.info WatchInfo
 * @param {Element} options.anchor what the menu is placed against (the bell, or the post)
 * @param {Element|null} [options.returnFocus] where Escape hands the keyboard back to
 * @param {() => void} [options.onFocusLost] called instead if that is gone by then
 * @param {(result: object, change: object|null) => void} [options.onResult] called with the
 *   service's result after each change (`change` is null for the watch the opening started)
 * @returns {{ok: boolean, reason?: string}} `ok: false` (and no menu) when the post couldn't
 *   be watched, e.g. at the watch limit
 */
export function openWatchMenu({ info, anchor, returnFocus = null, onFocusLost, onResult }) {
  if (!info?.postId || !anchor?.isConnected) return { ok: false, reason: 'invalid' };
  closeWatchMenu();
  if (!watchService.isWatched(info.postId)) {
    const result = watchService.watch(info);
    if (!result.ok) return result;
    onResult?.({ ok: true, watched: true }, null);
  }

  const id = `${WATCH_MENU_CLASS}-${++menuSeq}`;
  const el = document.createElement('div');
  el.id = id;
  // The look of the script's other popup menus (.bsky-nav-menu-feedback-menu)
  el.className = `bsky-nav-menu-feedback-menu ${WATCH_MENU_CLASS}`;
  el.setAttribute('role', 'menu');
  el.setAttribute('aria-label', 'Watch this post for');
  el.dataset.postId = info.postId;
  const heading = document.createElement('div');
  heading.className = `${WATCH_MENU_CLASS}-heading`;
  heading.setAttribute('aria-hidden', 'true');
  heading.textContent = 'Watch for new';
  const depth = createDepthItem(`${id}-depth`);
  depth.addEventListener('input', ({ target }) => {
    watchService.setDepth(info.postId, Number(target.value));
    syncItems();
  });
  const items = WATCH_KINDS.flatMap((kind) =>
    kind === 'replies' ? [createItem(kind), depth] : [createItem(kind)]
  );
  el.append(heading, ...items);
  el.addEventListener('contextmenu', (event) => event.preventDefault());

  menu = { popup: null, anchor, info, items, depth, onResult };
  syncItems();
  // Another tab, the Watched tab or the bell may change the watch while the menu is open
  document.addEventListener(WATCH_CHANGED_EVENT, syncItems);
  menu.popup = openPopupMenu({
    el,
    menuId: id,
    items,
    anchor,
    returnFocus,
    onFocusLost,
    onUse: toggleItem,
    onClose: () => {
      menu = null;
      document.removeEventListener(WATCH_CHANGED_EVENT, syncItems);
    },
  });
  return { ok: true };
}
