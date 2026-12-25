// The message shown after a topic was muted, with a button that undoes it. It is independent of
// the notification toasts and their setting.

import { guardButtonKeys } from '../buttonKeys.js';
import { announceToScreenReader } from '../utils.js';

const TOAST_CLASS = 'bsky-nav-mute-toast';
const UNDO_CLASS = `${TOAST_CLASS}-undo`;
const SHOW_MS = 10 * 1000;
/** How long screen readers wait for the final text of a message that may change. */
const ANNOUNCE_MS = 1000;

/** Closes the message now shown, if any. */
let closeCurrent = null;
let keysGuarded = false;

/**
 * Close the message after `SHOW_MS`, not counting the time while the pointer is on it or the
 * keyboard focus in it.
 * @returns {() => void} stops the countdown
 */
function countDown(el, close) {
  let leftMs = SHOW_MS;
  let startedAt = 0;
  let timer = null;
  let isHovered = false;
  let isFocused = false;
  const stop = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    leftMs -= Date.now() - startedAt;
  };
  const update = () => {
    stop();
    if (isHovered || isFocused) return;
    startedAt = Date.now();
    timer = setTimeout(close, Math.max(0, leftMs));
  };
  el.addEventListener('pointerenter', () => {
    isHovered = true;
    update();
  });
  el.addEventListener('pointerleave', () => {
    isHovered = false;
    update();
  });
  el.addEventListener('focusin', () => {
    isFocused = true;
    update();
  });
  el.addEventListener('focusout', () => {
    // When the reader leaves the window, Undo stays the page's focused element
    isFocused = el.contains(document.activeElement);
    update();
  });
  update();
  return stop;
}

function createUndo(onClick) {
  if (!keysGuarded) {
    keysGuarded = true;
    guardButtonKeys(`.${UNDO_CLASS}`, { once: true });
  }
  const undo = document.createElement('button');
  undo.type = 'button';
  undo.className = UNDO_CLASS;
  undo.textContent = 'Undo';
  // A press with the mouse leaves the focus where it is
  undo.addEventListener('mousedown', (event) => event.preventDefault());
  undo.addEventListener('click', onClick);
  return undo;
}

/**
 * Show a message with an Undo button for 10 seconds, waiting while it is hovered or focused. It
 * takes the place of the one before, and doesn't take the keyboard focus. As a `status`, it is
 * read out by screen readers.
 * @param {object} options
 * @param {string} options.message
 * @param {() => void} [options.onUndo] called when Undo is pressed, after the message is gone;
 *   without it there is no button
 * @param {() => void} [options.onFocusLost] called when the message has gone with the keyboard
 *   focus in it, after `onUndo`. By default the element that had it before gets it back.
 * @param {boolean} [options.mayChange] whether `setMessage` may follow. Screen readers then hear the
 *   message once: at the first `setMessage`, or after a second without one.
 * @returns {{setMessage: (message: string) => void, close: () => void}}
 */
export function showMuteToast({ message, onUndo, onFocusLost, mayChange = false }) {
  closeCurrent?.();
  const el = document.createElement('div');
  // The look and place of the plain message toasts
  el.className = `sync-toast ${TOAST_CLASS}`;
  el.setAttribute('role', 'status');
  const text = document.createElement('span');
  text.className = `${TOAST_CLASS}-message`;
  text.textContent = message;
  el.append(text);

  // Read out apart from the element then, which would be read again with each change
  let announceId = null;
  const announce = () => {
    if (announceId === null) return;
    clearTimeout(announceId);
    announceId = null;
    announceToScreenReader(onUndo ? `${text.textContent}. Undo` : text.textContent);
  };
  if (mayChange) {
    el.setAttribute('aria-live', 'off');
    announceId = setTimeout(announce, ANNOUNCE_MS);
  }

  let focusedBefore = null;
  let stopCountDown = null;
  const close = (afterwards) => {
    if (closeCurrent !== close) return;
    closeCurrent = null;
    stopCountDown();
    clearTimeout(announceId);
    const hadFocus = el.contains(document.activeElement);
    el.remove();
    afterwards?.();
    if (!hadFocus) return;
    if (onFocusLost) onFocusLost();
    else if (focusedBefore?.isConnected) focusedBefore.focus({ preventScroll: true });
  };
  if (onUndo) el.append(createUndo(() => close(onUndo)));
  el.addEventListener('focusin', (event) => {
    focusedBefore = event.relatedTarget ?? focusedBefore;
  });
  document.body.append(el);
  stopCountDown = countDown(el, () => close());
  closeCurrent = close;
  return {
    setMessage: (next) => {
      if (text.textContent !== next) text.textContent = next;
      announce();
    },
    close: () => close(),
  };
}
