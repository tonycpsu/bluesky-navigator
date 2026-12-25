// The behavior shared by the script's popup menus that open against a post or a button in it (the
// watch menu and the topic menu): where the menu goes, its keys, its focus and what closes it.
// Arrows or j/k move, Enter or Space use the focused item, Escape or Tab close it, and while it is
// open it takes every key before the script's shortcuts and bsky.app see them. A key that closes it
// is kept from them until it is let go.

import { ignoreHeldKey, listenForHeldKey } from './buttonKeys.js';

const SELECTED_CLASS = 'bsky-nav-menu-item-selected';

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

/**
 * Show a popup menu. An item that is a link is followed when used, and closes the menu.
 * @param {object} options
 * @param {HTMLElement} options.el the menu, not in the page yet
 * @param {string} options.menuId the id of its `role="menu"` element
 * @param {HTMLElement[]} options.items its items, in order
 * @param {number} [options.index] the item to start on
 * @param {Element} options.anchor what the menu is placed against
 * @param {Element|null} [options.returnFocus] where Escape hands the keyboard back to
 * @param {boolean} [options.closeOnAnchorPress] whether a press on the anchor closes the menu
 *   at once, instead of being left to the anchor
 * @param {(item: HTMLElement) => void} options.onUse called when an item that isn't a link is used
 * @param {() => void} options.onClose called as the menu closes, however that happens
 * @returns {{close: (options?: {focus?: boolean}) => void, reposition: () => void}} close's
 *   `focus` hands the keyboard back
 */
export function openPopupMenu({
  el,
  menuId,
  items,
  index = 0,
  anchor,
  returnFocus = null,
  closeOnAnchorPress = false,
  onUse,
  onClose,
}) {
  const listeners = [];
  const listen = (target, type, fn, capture = false) => {
    target.addEventListener(type, fn, capture);
    listeners.push([target, type, fn, capture]);
  };
  let current = index;
  let isOpen = true;

  const close = ({ focus = false } = {}) => {
    if (!isOpen) return;
    isOpen = false;
    onClose();
    for (const [target, type, fn, capture] of listeners) {
      target.removeEventListener(type, fn, capture);
    }
    anchor.removeAttribute('aria-controls');
    if (anchor.getAttribute('aria-haspopup')) anchor.setAttribute('aria-expanded', 'false');
    el.remove();
    if (focus && returnFocus && returnFocus !== document.body && returnFocus.isConnected) {
      returnFocus.focus({ preventScroll: true });
    }
  };

  /** Move the keyboard focus to item `next` (wrapping). */
  const focusItem = (next) => {
    current = ((next % items.length) + items.length) % items.length;
    items.forEach((item, i) => item.classList.toggle(SELECTED_CLASS, i === current));
    items[current].focus({ preventScroll: true });
    if (el.scrollHeight > el.clientHeight) items[current].scrollIntoView({ block: 'nearest' });
  };

  const onKeydown = (event) => {
    event.stopPropagation();
    event.stopImmediatePropagation();
    // Browser shortcuts (Ctrl/Cmd/Alt+...) keep working
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const handled = () => event.preventDefault();
    switch (event.key) {
      case 'ArrowDown':
      case 'j':
        handled();
        focusItem(current + 1);
        break;
      case 'ArrowUp':
      case 'k':
        handled();
        focusItem(current - 1);
        break;
      case 'Home':
        handled();
        focusItem(0);
        break;
      case 'End':
        handled();
        focusItem(items.length - 1);
        break;
      case 'Enter':
      case ' ':
        handled();
        // Using an item can close the menu
        ignoreHeldKey(event.key);
        if (!event.repeat) items[current].click();
        break;
      case 'Escape':
      case 'Tab':
        handled();
        ignoreHeldKey(event.key);
        close({ focus: true });
        break;
      default:
        break;
    }
  };

  const itemOf = (target) => items.find((item) => item.contains(target));

  // The menu follows its anchor as the page scrolls, and closes once the anchor is gone
  const onMove = (event) => {
    if (event.target === el) return;
    const rect = anchor.getBoundingClientRect();
    const gone =
      !anchor.isConnected ||
      rect.bottom <= 0 ||
      rect.top >= window.innerHeight ||
      (rect.width === 0 && rect.height === 0);
    if (gone) close();
    else positionMenu(el, anchor);
  };

  listenForHeldKey();
  document.body.append(el);
  anchor.setAttribute('aria-controls', menuId);
  if (anchor.getAttribute('aria-haspopup')) anchor.setAttribute('aria-expanded', 'true');

  listen(
    window,
    'pointerdown',
    (event) => {
      if (el.contains(event.target)) return;
      if (closeOnAnchorPress || !anchor.contains(event.target)) close();
    },
    true
  );
  listen(window, 'scroll', onMove, true);
  listen(window, 'resize', onMove);
  // Ahead of the handlers' document-level capture listener and bsky.app's own
  listen(window, 'keydown', onKeydown, true);
  for (const type of ['keypress', 'keyup']) {
    listen(window, type, (event) => event.stopImmediatePropagation(), true);
  }

  el.addEventListener('click', (event) => {
    event.stopPropagation();
    const item = itemOf(event.target);
    if (item?.matches('a[href]')) {
      // The link's own default opens the page, after this
      setTimeout(close, 0);
      return;
    }
    event.preventDefault();
    if (!item || !isOpen) return;
    focusItem(items.indexOf(item));
    onUse(item);
  });
  // Keep presses inside the menu from reaching the post under it
  for (const type of ['pointerdown', 'mousedown']) {
    el.addEventListener(type, (event) => event.stopPropagation());
  }
  // The pointer moves the selection as the keys do
  el.addEventListener('pointermove', (event) => {
    const hovered = items.indexOf(itemOf(event.target));
    if (hovered >= 0 && isOpen && hovered !== current) focusItem(hovered);
  });

  positionMenu(el, anchor);
  focusItem(index);
  return { close, reposition: () => positionMenu(el, anchor) };
}
