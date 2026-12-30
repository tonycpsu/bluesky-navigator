// The behavior shared by the script's popup menus that open against a post or a button in it (the
// watch menu and the topic menu): where the menu goes, its keys, its focus and what closes it.
// Arrows or j/k move, Enter or Space use the focused item, left, right, h and l move a slider, Escape
// or Tab close it, and while it is open it takes every key before the script's shortcuts and bsky.app see them. A key that closes it
// is kept from them until it is let go.

import { ignoreHeldKey, listenForHeldKey } from './buttonKeys.js';

const SELECTED_CLASS = 'bsky-nav-menu-item-selected';

/** What takes the focus for an item: the slider in it, or the item itself. */
const focusOf = (item) => item.querySelector('input') ?? item;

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
 * Show a popup menu. An item that is a link is followed when used, and closes the menu. One that holds
 * a slider (`input type="range"`) can't be used; its `input` events tell of changes. The keys pass it
 * while the slider is disabled.
 * @param {object} options
 * @param {HTMLElement} options.el the menu, not in the page yet
 * @param {string} options.menuId the id of its `role="menu"` element
 * @param {HTMLElement[]} options.items its items, in order
 * @param {number} [options.index] the item to start on
 * @param {Element} options.anchor what the menu is placed against
 * @param {Element|null} [options.returnFocus] where Escape hands the keyboard back to
 * @param {() => void} [options.onFocusLost] called instead if that is gone by then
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
  onFocusLost = () => {},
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
    if (!focus || !returnFocus || returnFocus === document.body) return;
    if (returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
    else onFocusLost();
  };

  /** Move the keyboard focus to item `next` (wrapping), or on by `step` from one that is disabled. */
  const focusItem = (next, step = 1) => {
    const wrap = (i) => ((i % items.length) + items.length) % items.length;
    current = wrap(next);
    while (focusOf(items[current]).disabled) current = wrap(current + step);
    items.forEach((item, i) => item.classList.toggle(SELECTED_CLASS, i === current));
    focusOf(items[current]).focus({ preventScroll: true });
    if (el.scrollHeight > el.clientHeight) items[current].scrollIntoView({ block: 'nearest' });
  };

  /** Move the current item's slider, if it has one. */
  const slide = (step) => {
    const slider = focusOf(items[current]);
    if (slider.type !== 'range' || slider.disabled) return;
    const before = slider.value;
    if (step > 0) slider.stepUp();
    else slider.stepDown();
    if (slider.value !== before) slider.dispatchEvent(new window.Event('input', { bubbles: true }));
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
        focusItem(current - 1, -1);
        break;
      case 'ArrowRight':
      case 'l':
        handled();
        slide(1);
        break;
      case 'ArrowLeft':
      case 'h':
        handled();
        slide(-1);
        break;
      case 'Home':
        handled();
        focusItem(0);
        break;
      case 'End':
        handled();
        focusItem(items.length - 1, -1);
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
    if (!item || !isOpen || focusOf(item).disabled) return;
    focusItem(items.indexOf(item));
    if (focusOf(item) === item) onUse(item);
  });
  // Keep presses inside the menu from reaching the post under it
  for (const type of ['pointerdown', 'mousedown', 'input', 'change']) {
    el.addEventListener(type, (event) => event.stopPropagation());
  }
  // A press on what isn't in use, such as a disabled slider, would take the focus from the menu
  el.addEventListener('mousedown', (event) => {
    const item = itemOf(event.target);
    if (!item || focusOf(item).disabled) event.preventDefault();
  });

  /** Make the item an event is on the current one. */
  const goTo = ({ target }) => {
    const item = itemOf(target);
    if (!item || !isOpen || item === items[current] || focusOf(item).disabled) return;
    focusItem(items.indexOf(item));
  };
  // The pointer moves the selection as the keys do, but not while it drags the slider
  el.addEventListener('pointermove', (event) => {
    if (event.buttons === 0) goTo(event);
  });
  // A tap on the slider
  el.addEventListener('focusin', goTo);

  positionMenu(el, anchor);
  focusItem(index);
  return { close, reposition: () => positionMenu(el, anchor) };
}
