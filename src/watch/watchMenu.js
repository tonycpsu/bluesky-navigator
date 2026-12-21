// The per-post watch menu: Replies / Reposts / Quotes checkboxes for one post's watch, opened by
// a right-click or long press on its bell, or Alt+w on the focused post. It has the look and
// keys of the sidecar's repost menu (src/sidecarActions.js): arrows or j/k move, Enter or Space
// toggle the focused kind (the menu stays open), Escape or Tab close it, and while it is open it
// takes every key before the script's shortcuts and bsky.app see them.

import { watchService, WATCH_CHANGED_EVENT } from './WatchService.js';
import { KIND_LABELS, WATCH_KINDS } from './watchKinds.js';

export const WATCH_MENU_CLASS = 'bsky-nav-watch-menu';
const ITEM_CLASS = 'bsky-nav-watch-menu-item';
const CHECK_CLASS = 'bsky-nav-watch-menu-check';

const CHECK_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" ' +
  'stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ' +
  'focusable="false"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>';

/**
 * The open menu, if any: {el, anchor, info, items, index, returnFocus, onError, listeners}.
 * Only one is open at a time.
 */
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
export function closeWatchMenu({ focus = false } = {}) {
  const current = menu;
  if (!current) return;
  menu = null;
  for (const [target, type, fn, capture] of current.listeners) {
    target.removeEventListener(type, fn, capture);
  }
  current.anchor.removeAttribute?.('aria-controls');
  if (current.anchor.getAttribute?.('aria-haspopup')) {
    current.anchor.setAttribute('aria-expanded', 'false');
  }
  current.el.remove();
  const target = current.returnFocus;
  if (focus && target && target !== document.body && target.isConnected) {
    target.focus({ preventScroll: true });
  }
}

/** Place the menu below its anchor (above it when there is no room), inside the viewport. */
function positionMenu(el, anchor) {
  const rect = anchor.getBoundingClientRect();
  const width = el.offsetWidth;
  const height = el.offsetHeight;
  const margin = 8;
  let top = rect.bottom + 4;
  if (top + height > window.innerHeight - margin && rect.top - height - 4 >= margin) {
    top = rect.top - height - 4;
  }
  // A tall anchor (a whole post) can reach past the viewport; keep the menu on screen
  top = Math.min(Math.max(margin, top), Math.max(margin, window.innerHeight - height - margin));
  const left = Math.min(Math.max(margin, rect.left), window.innerWidth - width - margin);
  el.style.top = `${top}px`;
  el.style.left = `${Math.max(margin, left)}px`;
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

/** Show each item's state from the watch service (checked only while the post is watched). */
function syncItems() {
  if (!menu) return;
  const watched = watchService.isWatched(menu.info.postId);
  const kinds = watchService.getKinds(menu.info.postId);
  for (const item of menu.items) {
    item.setAttribute('aria-checked', String(watched && Boolean(kinds[item.dataset.kind])));
  }
}

/** Move the keyboard focus to item `index` (wrapping). */
function focusItem(index) {
  if (!menu) return;
  const count = menu.items.length;
  menu.index = ((index % count) + count) % count;
  menu.items.forEach((item, i) =>
    item.classList.toggle('bsky-nav-menu-item-selected', i === menu.index)
  );
  menu.items[menu.index].focus({ preventScroll: true });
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

function onKeydown(event) {
  if (!menu) return;
  event.stopPropagation();
  event.stopImmediatePropagation();
  // Browser shortcuts (Ctrl/Cmd/Alt+...) keep working
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const handled = () => event.preventDefault();
  switch (event.key) {
    case 'ArrowDown':
    case 'j':
      handled();
      focusItem(menu.index + 1);
      break;
    case 'ArrowUp':
    case 'k':
      handled();
      focusItem(menu.index - 1);
      break;
    case 'Home':
      handled();
      focusItem(0);
      break;
    case 'End':
      handled();
      focusItem(menu.items.length - 1);
      break;
    case 'Enter':
    case ' ':
      handled();
      if (!event.repeat) toggleItem(menu.items[menu.index]);
      break;
    case 'Escape':
    case 'Tab':
      handled();
      closeWatchMenu({ focus: true });
      break;
    default:
      break;
  }
}

/**
 * Open the watch menu for a post. A post that isn't watched yet starts being watched with the
 * default kinds (replies, plus reposts / quotes when their settings are on).
 * @param {object} options
 * @param {object} options.info WatchInfo
 * @param {Element} options.anchor what the menu is placed against (the bell, or the post)
 * @param {Element|null} [options.returnFocus] where Escape hands the keyboard back to
 * @param {(result: object, change: object|null) => void} [options.onResult] called with the
 *   service's result after each change (`change` is null for the watch the opening started)
 * @returns {{ok: boolean, reason?: string}} `ok: false` (and no menu) when the post couldn't
 *   be watched, e.g. at the watch limit
 */
export function openWatchMenu({ info, anchor, returnFocus = null, onResult }) {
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
  const items = WATCH_KINDS.map(createItem);
  el.append(heading, ...items);
  document.body.appendChild(el);
  positionMenu(el, anchor);

  anchor.setAttribute?.('aria-controls', id);
  if (anchor.getAttribute?.('aria-haspopup')) anchor.setAttribute('aria-expanded', 'true');

  const listeners = [];
  const listen = (target, type, fn, capture = false) => {
    target.addEventListener(type, fn, capture);
    listeners.push([target, type, fn, capture]);
  };
  listen(
    window,
    'pointerdown',
    (event) => {
      // A press on the anchor (the bell) is the bell's own: it closes the menu on click
      if (el.contains(event.target) || anchor.contains(event.target)) return;
      closeWatchMenu();
    },
    true
  );
  // The menu follows its anchor as the page scrolls, and closes once the anchor is gone
  const onScroll = () => {
    const rect = anchor.getBoundingClientRect();
    const gone =
      !anchor.isConnected ||
      rect.bottom <= 0 ||
      rect.top >= window.innerHeight ||
      (rect.width === 0 && rect.height === 0);
    if (gone) closeWatchMenu();
    else positionMenu(el, anchor);
  };
  listen(window, 'scroll', onScroll, true);
  listen(window, 'resize', onScroll);
  // Ahead of the handlers' document-level capture listener and bsky.app's own
  listen(window, 'keydown', onKeydown, true);
  for (const type of ['keypress', 'keyup']) {
    listen(window, type, (event) => event.stopImmediatePropagation(), true);
  }
  // Another tab, the Watched tab or the bell may change the watch while the menu is open
  listen(document, WATCH_CHANGED_EVENT, () => syncItems());

  el.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const item = event.target.closest?.(`.${ITEM_CLASS}`);
    if (!item) return;
    focusItem(items.indexOf(item));
    toggleItem(item);
  });
  // Keep presses inside the menu from reaching the post under it
  for (const type of ['pointerdown', 'mousedown']) {
    el.addEventListener(type, (event) => event.stopPropagation());
  }
  el.addEventListener('contextmenu', (event) => event.preventDefault());
  // The pointer moves the selection as the keys do
  el.addEventListener('pointermove', (event) => {
    const index = items.indexOf(event.target.closest?.(`.${ITEM_CLASS}`));
    if (index >= 0 && menu && index !== menu.index) focusItem(index);
  });

  menu = { el, anchor, info, items, index: 0, returnFocus, onResult, listeners };
  syncItems();
  focusItem(0);
  return { ok: true };
}
