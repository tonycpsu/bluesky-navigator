// bsky.app's modal dialogs (the composer, its "who can interact" and other sub-dialogs, the
// media lightbox): `role="dialog"` with `aria-modal="true"`, the same attributes the script's
// own modals carry.

export const MODAL_DIALOG_SELECTOR = '[role="dialog"][aria-modal="true"]';

// The script's own modals, which the active handler keeps handling
const OWN_MODAL_SELECTOR = [
  '.config-modal',
  '.shortcut-overlay',
  '.bottom-sheet',
  '.post-view-modal',
  '.bsky-nav-media-viewer',
  '.sync-dialog-overlay',
].join(', ');

/**
 * bsky.app's media lightbox (Lightbox.web.tsx): a modal dialog labeled "Image viewer" (in
 * English) showing the full-size image. Other modal dialogs (the composer, menus) aren't it.
 * The script's viewer for an unrolled thread's media (MediaViewer.js) counts as one too.
 * @param {Element} dialog
 * @returns {boolean}
 */
export const isMediaLightbox = (dialog) =>
  dialog.matches('.bsky-nav-media-viewer') ||
  dialog.getAttribute('aria-label') === 'Image viewer' ||
  !!dialog.querySelector('img[src*="/img/feed_fullsize/"]');

/**
 * The bsky.app modal dialog `target` is in, other than the media lightbox (which the active
 * handler watches, so focus inside it must not switch handlers), or null. Focus moving inside
 * such a dialog (a click on its padding or a toolbar button takes the focus from the editor to
 * the dialog or the button) must not hand the page back to the feed behind it.
 * @param {EventTarget|null|undefined} target
 * @returns {Element|null}
 */
export function bskyModalDialogFor(target) {
  if (typeof target?.closest !== 'function') return null;
  const dialog = target.closest(MODAL_DIALOG_SELECTOR);
  if (!dialog) return null;
  if (dialog.closest(OWN_MODAL_SELECTOR) || isMediaLightbox(dialog)) return null;
  return dialog;
}
