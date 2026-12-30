// MediaViewer.js - Full-screen viewer for the media of an unrolled thread, or a link preview
//
// bsky.app's own viewer only knows the post it renders; an unrolled thread's other posts are the
// script's. This one shows a whole thread's images, videos and link previews, one at a time.
// Any post's link preview shows here too: bsky.app has no viewer for those.

/* global Image */

import { ignoreHeldKey } from '../buttonKeys.js';
import { announceToScreenReader } from '../utils.js';

const SWIPE_MIN_PX = 50;
const ICON = {
  close: 'M6 6l12 12M18 6L6 18',
  previous: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
};
const PLAY_PATH =
  'M8 5.14v13.72a1 1 0 0 0 1.5.86l11-6.86a1 1 0 0 0 0-1.72l-11-6.86A1 1 0 0 0 8 5.14Z';

function svg(path, attrs) {
  return `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="${path}" ${attrs}/></svg>`;
}

function button(className, label, path) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `media-viewer-btn ${className}`;
  el.setAttribute('aria-label', label);
  el.title = label;
  el.innerHTML = svg(
    path,
    'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"'
  );
  return el;
}

export class MediaViewer {
  constructor() {
    this.el = null;
    this.media = [];
    this.index = 0;
    this.onKeydown = this.onKeydown.bind(this);
    this.swallowKey = (event) => event.stopImmediatePropagation();
  }

  get visible() {
    return !!this.el;
  }

  /**
   * @param {Array<Object>} media - See threadMedia()
   * @param {number} index - Which to show first
   */
  show(media, index) {
    this.hide();
    this.media = media;
    this.previousActiveElement = document.activeElement;
    this.el = this.create();
    document.body.appendChild(this.el);
    this.previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    // On window, ahead of the page handler's and bsky.app's listeners: the viewer has the keys
    window.addEventListener('keydown', this.onKeydown, true);
    window.addEventListener('keypress', this.swallowKey, true);
    window.addEventListener('keyup', this.swallowKey, true);
    this.go(index);
  }

  hide() {
    if (!this.el) return;
    window.removeEventListener('keydown', this.onKeydown, true);
    window.removeEventListener('keypress', this.swallowKey, true);
    window.removeEventListener('keyup', this.swallowKey, true);
    this.el.remove();
    this.el = null;
    document.body.style.overflow = this.previousOverflow;
    const previous = this.previousActiveElement;
    this.previousActiveElement = null;
    if (previous?.isConnected && previous !== document.body)
      previous.focus({ preventScroll: true });
  }

  /** Show the media at `index`; past either end, stay. */
  go(index) {
    if (index < 0 || index >= this.media.length) return;
    this.index = index;
    const entry = this.media[index];
    const { kind, alt, link, postIndex, postCount } = entry;
    this.el.querySelector('.media-viewer-stage').replaceChildren(this.createSlide(entry));
    const position = [
      this.media.length > 1 && `${index + 1} of ${this.media.length}`,
      postCount > 1 && `Post ${postIndex + 1}/${postCount}`,
    ]
      .filter(Boolean)
      .join(' · ');
    this.el.querySelector('.media-viewer-position').textContent = position;
    const caption = this.el.querySelector('.media-viewer-alt');
    caption.textContent = alt;
    caption.hidden = !alt;
    const previous = this.el.querySelector('.media-viewer-previous');
    const next = this.el.querySelector('.media-viewer-next');
    previous.disabled = index === 0;
    next.disabled = index === this.media.length - 1;
    // Enter opens a video's post or a link, unless the reader is pressing the arrow buttons.
    // (Focus on the last slide's link, or a button now disabled, would drop out of the dialog.)
    const focused = document.activeElement;
    if (![previous, next].includes(focused) || focused.disabled) {
      const target = this.slideLink() ?? this.el.querySelector('.media-viewer-close');
      target.focus({ preventScroll: true });
    }
    const name = { image: 'Image', video: 'Video', link: 'Link' }[kind];
    const text = link ? `${link.title}, ${link.domain}` : alt;
    announceToScreenReader([name, position, text].filter(Boolean).join(', '));
    for (const near of [this.media[index + 1], this.media[index - 1]]) {
      if (near?.fullsize) new Image().src = near.fullsize;
    }
  }

  /** The link of a video or link slide, or null on an image. */
  slideLink() {
    return this.el.querySelector('.media-viewer-stage a[href]');
  }

  createSlide({ kind, thumb, fullsize, alt, postUrl, link: card }) {
    let img = null;
    if (thumb) {
      img = document.createElement('img');
      img.className = 'media-viewer-media';
      img.alt = alt;
      img.src = thumb;
    }
    if (kind === 'image') {
      // The thumbnail (already loaded by the thread) until the full size is here
      const full = new Image();
      full.onload = () => {
        img.src = fullsize;
      };
      full.src = fullsize;
      return img;
    }
    const link = document.createElement('a');
    if (kind === 'link') {
      link.className = 'media-viewer-link';
      link.href = card.uri;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.append(img);
      for (const part of ['title', 'description', 'domain']) {
        if (!card[part]) continue;
        const line = document.createElement('span');
        line.className = `media-viewer-link-${part}`;
        line.textContent = card[part];
        link.append(line);
      }
      return link;
    }
    link.className = 'media-viewer-video';
    link.href = postUrl;
    link.setAttribute(
      'aria-label',
      `${alt ? `Video: ${alt}` : 'Video'}. Opens the post to play it`
    );
    if (img) link.append(img);
    link.insertAdjacentHTML(
      'beforeend',
      `<span class="media-viewer-play">${svg(PLAY_PATH, 'fill="currentColor"')}Open post to play</span>`
    );
    return link;
  }

  create() {
    const el = document.createElement('div');
    el.className = 'bsky-nav-media-viewer';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Media viewer');
    const position = document.createElement('div');
    position.className = 'media-viewer-position';
    const stage = document.createElement('div');
    stage.className = 'media-viewer-stage';
    const alt = document.createElement('div');
    alt.className = 'media-viewer-alt';
    const previous = button('media-viewer-previous', 'Previous (left arrow)', ICON.previous);
    const next = button('media-viewer-next', 'Next (right arrow)', ICON.next);
    if (this.media.length < 2) previous.hidden = next.hidden = true;
    el.append(
      position,
      button('media-viewer-close', 'Close (Escape)', ICON.close),
      stage,
      previous,
      next,
      alt
    );
    el.addEventListener('click', (event) => this.onClick(event));
    this.addSwipe(el);
    return el;
  }

  onClick(event) {
    // Not a click on the page behind
    event.stopPropagation();
    const { target } = event;
    if (target.closest('.media-viewer-previous')) this.go(this.index - 1);
    else if (target.closest('.media-viewer-next')) this.go(this.index + 1);
    else if (!target.closest('.media-viewer-media, .media-viewer-stage a, .media-viewer-alt')) {
      this.hide();
    }
  }

  addSwipe(el) {
    let start = null;
    // The page's own touch gestures don't see touches in the viewer
    const on = (type, handle) =>
      el.addEventListener(
        type,
        (event) => {
          event.stopPropagation();
          handle(event);
        },
        { passive: true }
      );
    on('touchstart', ({ touches }) => {
      start = touches.length === 1 ? { x: touches[0].clientX, y: touches[0].clientY } : null;
    });
    on('touchmove', ({ touches }) => {
      if (touches.length > 1) start = null; // A pinch
    });
    on('touchcancel', () => {
      start = null;
    });
    on('touchend', ({ changedTouches }) => {
      if (!start) return;
      const dx = changedTouches[0].clientX - start.x;
      const dy = changedTouches[0].clientY - start.y;
      start = null;
      if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy)) return;
      this.go(this.index + (dx < 0 ? 1 : -1));
    });
  }

  onKeydown(event) {
    event.stopImmediatePropagation();
    // Browser shortcuts (Ctrl/Cmd+...) keep working
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowUp':
      case 'h':
      case 'k':
        this.go(this.index - 1);
        break;
      case 'ArrowRight':
      case 'ArrowDown':
      case 'l':
      case 'j':
        this.go(this.index + 1);
        break;
      case 'Home':
        this.go(0);
        break;
      case 'End':
        this.go(this.media.length - 1);
        break;
      case 'i':
      case 'o':
        if (!event.repeat) this.slideLink()?.click();
        break;
      case 'Escape':
      case 'm':
        if (event.repeat) break;
        // Still held, it would go on to close what is behind the viewer
        ignoreHeldKey(event.key);
        this.hide();
        break;
      case 'Tab':
        this.moveFocus(event.shiftKey ? -1 : 1);
        break;
      default:
        return; // Enter and Space press the focused button or link
    }
    event.preventDefault();
  }

  moveFocus(direction) {
    const stops = [...this.el.querySelectorAll('a[href], button:not([disabled]):not([hidden])')];
    const at = stops.indexOf(document.activeElement);
    stops[(at + direction + stops.length) % stops.length].focus();
  }
}
