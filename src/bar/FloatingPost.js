// What the whole posts that the notification bar shows over the page have in common (HoverPost.js and
// TopicPostPreview.js): their media and menus, and that the keyboard focus stays in the panel, or the
// line, they belong to.

import { MediaViewer } from '../components/MediaViewer.js';
import { VIDEO_LINK_SELECTOR, playVideo } from '../playVideo.js';
import { NATIVE_REPOST_SELECTOR, isRepostMenuOpenFrom } from '../sidecarActions.js';
import { watchMenuAnchor } from '../watch/watchMenu.js';
import { FAILED_NOTE, GONE_NOTE, showRenderedPost } from './OpenPost.js';

/**
 * The nodes of a post.
 * @param {string|null|undefined} html as from `NotificationBar._postHtml`
 * @returns {Node[]} those of a note if there is no post to show
 */
export function postContent(html) {
  const el = document.createElement('div');
  if (html) {
    showRenderedPost(el, html);
    el.querySelectorAll('a, button').forEach((control) => (control.tabIndex = -1));
  } else {
    const note = document.createElement('p');
    note.className = 'bsky-nav-bar-hover-note';
    note.textContent = html === null ? GONE_NOTE : FAILED_NOTE;
    el.append(note);
  }
  return [...el.childNodes];
}

/** Those that extend it have `isActive`, whether the post is open now, `hide()` and `_place()`. */
export class FloatingPost {
  /**
   * @param {object} options
   * @param {HTMLElement} options.panel what it belongs to
   * @param {() => void} options.focusPanel gives that the keyboard focus back
   */
  constructor({ panel, focusPanel }) {
    this.panel = panel;
    this.focusPanel = focusPanel;
    /** Stops the video playing in the post, or null. */
    this.stopVideo = null;
    /** Whether the panel had the keyboard focus as the post was pressed, and gets it back. */
    this.isPanelFocus = false;
    this.viewer = new MediaViewer();
    window.addEventListener('popstate', () => this.viewer.hide());

    this.el = document.createElement('div');
    this.el.className = 'bsky-nav-bar-hover-post';
    this.el.hidden = true;
    // For the mouse only: with the keyboard, going to the row opens the post
    this.el.setAttribute('aria-hidden', 'true');
    // The repost menu gives the focus back to its button, and so to the panel
    this.el.setAttribute('data-bsky-nav-keep-focus', '');
    document.body.append(this.el);
    this._keepFocus();
  }

  /** The element with the post shown. */
  get content() {
    return this.el;
  }

  /** Whether the post stays wherever the mouse goes: its video plays or a menu is open from it. */
  isHeld() {
    return this.isPlaying() || this.hasMenu();
  }

  /** Whether a menu is open from the post. */
  hasMenu() {
    return isRepostMenuOpenFrom(this.el) || this.el.contains(watchMenuAnchor());
  }

  /** Whether there is a video in the post that was started, also if it is paused now. */
  isPlaying() {
    return Boolean(this.stopVideo);
  }

  isFullscreen() {
    return this.el.contains(document.fullscreenElement);
  }

  /** Pause the video or go on. */
  togglePlay() {
    const video = this.el.querySelector('video');
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  }

  /** Whether the post has the keyboard focus, as when the controls of its video were pressed. */
  hasFocus() {
    return this.el.contains(document.activeElement);
  }

  /**
   * Show an image or play a video of the post here.
   * @param {Element} target what was clicked
   * @returns {boolean} whether it was one of those
   */
  openMedia(target) {
    const videoLink = target.closest(VIDEO_LINK_SELECTOR);
    if (videoLink) {
      this.stopVideo = playVideo(videoLink, {
        onChange: () => {
          // It couldn't be played, and may have had the focus
          if (!this.el.querySelector('video')) {
            this.stopVideo = null;
            if (document.activeElement === document.body) this._giveBackFocus();
          }
          this._place();
        },
      });
      if (!this.el.querySelector('video')) this.stopVideo = null;
      return true;
    }
    const image = target.closest('a.sidecar-embed-image');
    if (!image) return false;
    const images = [...this.content.querySelectorAll('a.sidecar-embed-image')];
    const media = images.map((link) => {
      const { src, alt } = link.querySelector('img');
      return { kind: 'image', thumb: src, fullsize: link.href, alt, postIndex: 0, postCount: 1 };
    });
    this.hide();
    this.viewer.show(media, images.indexOf(image));
    return true;
  }

  // Internals

  /** Leave the keyboard focus in the panel, if it is there as the post is pressed. */
  _keepFocus() {
    let isPressed = false;
    // On window, as the repost menu closes there on a press beside it, and later than this
    window.addEventListener(
      'pointerdown',
      ({ target }) => {
        isPressed = this.el.contains(target);
        // The menu has had the focus since the press that opened it
        if (this.hasMenu()) return;
        if (isPressed && !this.hasFocus()) {
          this.isPanelFocus = this.panel.contains(document.activeElement);
        }
        // The mouse leaving the post doesn't end a video, but a press elsewhere does
        if (!isPressed && this.isPlaying()) this.hide();
      },
      true
    );
    // Also released outside the post, after text was selected. Once the click has done its work.
    window.addEventListener(
      'mouseup',
      () => {
        if (!isPressed) return;
        isPressed = false;
        window.setTimeout(() => {
          if (document.activeElement === document.body && !this.hasMenu()) this._giveBackFocus();
        }, 0);
      },
      true
    );
    // Text can be selected
    this.el.addEventListener('mousedown', (event) => {
      if (event.target.closest('a, button')) event.preventDefault();
    });
    // The controls of a video keep it while they are used: their menu would close
    this.el.addEventListener('focusin', ({ target }) => {
      if (!target.matches('video')) this._giveBackFocus();
    });
    // Something else on the page has it now, such as Bluesky's composer: the post would cover that.
    // Not Bluesky's repost button and its menu, which a repost of a post on the page goes through.
    document.addEventListener('focusin', ({ target }) => {
      const isHere = this.panel.contains(target) || this.el.contains(target) || this.hasMenu();
      const isRepost = target.closest(`[role="menu"], ${NATIVE_REPOST_SELECTOR}`);
      if (this.isActive && !isHere && !isRepost) this.hide();
    });
  }

  _giveBackFocus() {
    if (this.isPanelFocus) this.focusPanel();
  }
}
