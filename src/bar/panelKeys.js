// The keys of an open panel of the status bar (BarPanel.js), for What's new and the list of topics

import { ignoreHeldKey } from '../buttonKeys.js';

/** What moves the reader through a panel, or presses what has the focus. */
const movingActions = (panel, event) => {
  const isPress = !event.repeat;
  return {
    j: () => panel.move(1),
    ArrowDown: () => panel.move(1),
    k: () => panel.move(-1),
    ArrowUp: () => panel.move(-1),
    Home: () => panel.focus(panel.items[0]?.id),
    End: () => panel.focus(panel.items.at(-1)?.id),
    PageDown: () => panel.page(1),
    PageUp: () => panel.page(-1),
    Enter: () => isPress && document.activeElement.click(),
    ' ': () => {
      if (!document.activeElement.matches('button')) panel.page(event.shiftKey ? -1 : 1);
      else if (isPress) document.activeElement.click();
    },
    // Firefox searches in the page with these
    '/': () => {},
    "'": () => {},
  };
};

/**
 * Do what a key does in a panel that has the focus, and keep it from the page. Those with Ctrl or Cmd
 * are left to the browser.
 * @param {KeyboardEvent} event
 * @param {object} options
 * @param {import('./BarPanel.js').BarPanel} options.panel
 * @param {Object<string, () => void>} options.actions by key, beside those for moving
 * @param {Set<string>} options.rowKeys the keys that do something to the row the reader is on
 * @param {() => void} options.onAltW
 * @param {() => void} [options.onAction] called before any of these
 */
export function pressPanelKey(event, { panel, actions, rowKeys, onAltW, onAction }) {
  // Not a shortcut of the feed's: left to the browser
  if (event.ctrlKey || event.metaKey) return;
  event.stopImmediatePropagation();
  if (event.altKey) {
    // The code, not the key, since macOS Option+w types "∑"
    if (event.code !== 'KeyW' || event.shiftKey || event.repeat) return;
    event.preventDefault();
    onAltW();
    return;
  }
  const all = { ...movingActions(panel, event), ...actions };
  if (!Object.hasOwn(all, event.key)) return;
  event.preventDefault();
  onAction?.();
  // Still held, a key that closes the panel would go on to act on the page
  if (['Enter', 'Escape'].includes(event.key)) ignoreHeldKey(event.key);
  if (panel.isUnasked() && rowKeys.has(event.key)) {
    if (!event.repeat) panel.focus();
    return;
  }
  all[event.key]();
}
