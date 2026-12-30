// What a key pressed on the script's own buttons and menus does beyond them: Enter and Space on a
// button are kept from the shortcut handlers, which would act on the selected post, and a key still
// held after its press has done its work is ignored.

/** The key whose repeats are ignored until it is let go, or null. */
let heldKey = null;
let isListening = false;

function onHeldKeydown(event) {
  if (event.key !== heldKey) return;
  if (event.repeat) {
    event.preventDefault();
    event.stopImmediatePropagation();
  } else {
    // Pressed anew, so its keyup was lost (the window can lose the focus before it)
    heldKey = null;
  }
}

function onHeldKeyup(event) {
  if (event.key === heldKey) heldKey = null;
}

/**
 * Listen for the held key. Call it before adding a window listener that calls `ignoreHeldKey`:
 * coming later, this one would take the same keydown for a new press and stop ignoring the key.
 */
export function listenForHeldKey() {
  if (isListening) return;
  isListening = true;
  window.addEventListener('keydown', onHeldKeydown, true);
  window.addEventListener('keyup', onHeldKeyup, true);
}

/**
 * Ignore the repeats of the key now pressed until it is let go, wherever the focus goes meanwhile.
 * Without this, a key that closes something goes on to press what gets the focus.
 * @param {string} key the `key` of the keydown event
 */
export function ignoreHeldKey(key) {
  listenForHeldKey();
  heldKey = key;
}

/**
 * Keep Enter and Space on the buttons matching a selector, now and later, from the shortcut
 * handlers, but leave their default, so that the browser clicks the button. Call it once per
 * selector.
 * @param {string} selector
 * @param {{once?: boolean}} [options] once: a key held down presses the button only once, and does
 *   nothing to what gets the focus after that
 */
export function guardButtonKeys(selector, { once = false } = {}) {
  listenForHeldKey();
  // On window, so it runs before the handlers' document-level capture listener
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (!event.target?.closest?.(selector)) return;
      event.stopPropagation();
      if (!once) return;
      // Held since before the button got the focus
      if (event.repeat) event.preventDefault();
      ignoreHeldKey(event.key);
    },
    true
  );
}

/**
 * Keep the keys on the selects matching a selector from the shortcut handlers: letters, digits and
 * arrows choose an option there. Call it once per selector.
 * @param {string} selector
 */
export function keepKeysOn(selector) {
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target?.closest?.(selector)) event.stopPropagation();
    },
    true
  );
}
