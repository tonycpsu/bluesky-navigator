import test from 'node:test';
import assert from 'node:assert/strict';
import { bskyModalDialogFor, isMediaLightbox } from '../../src/bskyDialog.js';

/**
 * A minimal element: `matches` knows the selectors bskyDialog.js uses, `closest` walks the
 * parents, `querySelector` answers only the lightbox's full-size image.
 */
function el({ role, modal, label, classes = [], fullsizeImage = false, parent = null } = {}) {
  const node = {
    parent,
    getAttribute: (name) =>
      ({ role, 'aria-modal': modal ? 'true' : undefined, 'aria-label': label })[name] ?? null,
    querySelector: (sel) => (fullsizeImage && sel.includes('feed_fullsize') ? {} : null),
    matches(selector) {
      return selector.split(',').some((part) => {
        const s = part.trim();
        if (s === '[role="dialog"][aria-modal="true"]') return role === 'dialog' && !!modal;
        if (s.startsWith('.')) return classes.includes(s.slice(1));
        return false;
      });
    },
    closest(selector) {
      for (let n = node; n; n = n.parent) if (n.matches(selector)) return n;
      return null;
    },
  };
  return node;
}

test("bskyModalDialogFor finds bsky.app's composer dialog", () => {
  const dialog = el({ role: 'dialog', modal: true });
  const padding = el({ parent: el({ parent: dialog }) });
  assert.equal(bskyModalDialogFor(padding), dialog);
  assert.equal(bskyModalDialogFor(dialog), dialog);
});

test('bskyModalDialogFor ignores the feed, non-modal dialogs and non-elements', () => {
  assert.equal(bskyModalDialogFor(el({ parent: el() })), null);
  assert.equal(bskyModalDialogFor(el({ parent: el({ role: 'dialog' }) })), null);
  assert.equal(bskyModalDialogFor(null), null);
  assert.equal(bskyModalDialogFor(undefined), null);
  assert.equal(bskyModalDialogFor({}), null);
});

test("bskyModalDialogFor leaves out the media lightbox and the script's own modals", () => {
  const lightbox = el({ role: 'dialog', modal: true, label: 'Image viewer' });
  assert.equal(bskyModalDialogFor(el({ parent: lightbox })), null);
  const lightboxByImage = el({ role: 'dialog', modal: true, fullsizeImage: true });
  assert.equal(bskyModalDialogFor(el({ parent: lightboxByImage })), null);
  for (const cls of ['config-modal', 'shortcut-overlay', 'bottom-sheet', 'post-view-modal']) {
    const own = el({ role: 'dialog', modal: true, classes: [cls] });
    assert.equal(bskyModalDialogFor(el({ parent: own })), null, cls);
  }
});

test('isMediaLightbox tells the image viewer from other dialogs', () => {
  assert.equal(isMediaLightbox(el({ role: 'dialog', modal: true, label: 'Image viewer' })), true);
  assert.equal(isMediaLightbox(el({ role: 'dialog', modal: true, fullsizeImage: true })), true);
  assert.equal(isMediaLightbox(el({ role: 'dialog', modal: true })), false);
});
