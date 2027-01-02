// The post of the row the mouse is on in the notification bar's panel, or the one that a heading of
// likes is about. It shows right above, whole, as in the replies sidecar, with its links, media and
// buttons. Looking at it there doesn't mark it read. The topics bar has another one for its posts.

import { MediaViewer } from '../components/MediaViewer.js';
import { VIDEO_LINK_SELECTOR, playVideo } from '../playVideo.js';
import { NATIVE_REPOST_SELECTOR, isRepostMenuOpenFrom } from '../sidecarActions.js';
import { watchMenuAnchor } from '../watch/watchMenu.js';
import { FAILED_NOTE, GONE_NOTE, showRenderedPost } from './OpenPost.js';

/** How long the mouse rests on a row before its post shows, so that passing over rows is quiet. */
const SHOW_MS = 300;
/** How long the post stays once the mouse has left the row, for it to get to the post. */
const HIDE_MS = 250;
const GAP_PX = 4;
/** The least distance from the edge of the window. */
const MARGIN_PX = 8;

/** The post to show for an item: a row's, or the one a heading is about, if it has one. */
function postOf(item) {
  if (item?.row) return item.row.uri;
  return item?.id === item?.group.key ? item?.group.postUri : undefined;
}

export class HoverPost {
  /**
   * @param {object} options
   * @param {HTMLElement} options.panel
   * @param {(target: Element) => object|undefined} options.itemOf the item an element is in
   * @param {(uri: string) => Promise<string|null|undefined>} options.load gives the post's HTML,
   *   null if it is gone, or undefined if it can't be shown
   * @param {(item: object) => boolean} options.isOpen whether the item's post is open in the panel
   * @param {() => void} options.focusPanel gives the panel's current item the keyboard focus back
   * @param {(isActive: boolean) => void} [options.onToggle] called as a post is to show, and once
   *   there is none
   */
  constructor({ panel, itemOf, load, isOpen, focusPanel, onToggle = () => {} }) {
    this.panel = panel;
    this.itemOf = itemOf;
    this.load = load;
    this.isOpen = isOpen;
    this.focusPanel = focusPanel;
    this.onToggle = onToggle;
    /** The item whose post shows, or is loading, or null. */
    this.item = null;
    /** The id of the item the mouse has just come to, whose post is due soon, or null. */
    this.nextId = null;
    this.timer = null;
    /** Stops the video playing in the post, or null. */
    this.stopVideo = null;
    /** Whether the panel had the keyboard focus as the post was pressed, and gets it back. */
    this.isPanelFocus = false;
    this.viewer = new MediaViewer();
    window.addEventListener('popstate', () => this.viewer.hide());
    /** Where the mouse was last: rows that move under it are no move of the reader's. */
    this.mouse = { x: -1, y: -1 };

    this.el = document.createElement('div');
    this.el.className = 'bsky-nav-bar-hover-post';
    this.el.hidden = true;
    // For the mouse only: with the keyboard, going to the row opens the post
    this.el.setAttribute('aria-hidden', 'true');
    // The repost menu gives the focus back to its button, and so to the panel
    this.el.setAttribute('data-bsky-nav-keep-focus', '');
    document.body.append(this.el);
    // An image that has loaded makes it higher; these events don't bubble
    this.el.addEventListener('load', () => this._place(), true);
    this.el.addEventListener('mouseenter', () => this._wait());
    this.el.addEventListener('mouseleave', () => this._hideSoon());
    this._keepFocus();

    panel.addEventListener('pointermove', (event) => {
      const { clientX: x, clientY: y } = event;
      if (event.pointerType !== 'mouse' || (x === this.mouse.x && y === this.mouse.y)) return;
      this.mouse = { x, y };
      this._onMove(event.target);
    });
    panel.addEventListener('pointerleave', ({ clientX: x, clientY: y }) => {
      this.mouse = { x, y };
      this._hideSoon();
    });
    // The reader goes on. Keys do so too, which NotificationBar.js takes before they get here.
    panel.addEventListener('click', () => this.hide(), true);
    panel.addEventListener('scroll', () => this._onScroll(), true);
    window.addEventListener('resize', () => {
      // As a video goes to the full screen and back
      if (this.isPlaying()) this._place();
      else this.hide();
    });
  }

  hide() {
    this._wait();
    const wasActive = this.item !== null;
    this.item = null;
    this._empty();
    if (wasActive) this.onToggle(false);
  }

  /** Show the post of an item without the mouse, once the keyboard focus has come to it. */
  showFor(item) {
    if (item.id !== this.item?.id) this._show(item);
  }

  /** After the panel has changed: hide the post if its row is gone, or shows the post itself. */
  update() {
    // The mouse has just come to one that is gone
    if (this.nextId !== null && !this._rowOf(this.nextId)) this._wait();
    if (!this.item) return;
    if (!this._row() || this.isOpen(this.item)) this.hide();
    else this._place();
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
    const images = [...this.el.querySelectorAll('a.sidecar-embed-image')];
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
      if (this.item && !isHere && !isRepost) this.hide();
    });
  }

  _giveBackFocus() {
    if (this.isPanelFocus) this.focusPanel();
  }

  _empty() {
    const hadFocus = this.hasFocus();
    this.stopVideo?.();
    this.stopVideo = null;
    this.el.hidden = true;
    this.el.replaceChildren();
    if (hadFocus) this._giveBackFocus();
  }

  _row() {
    return this._rowOf(this.item.id);
  }

  _rowOf(id) {
    return this.panel.querySelector(`[data-bar-key="${window.CSS.escape(id)}"]`);
  }

  /** Call back later, in place of what was to happen before; without arguments nothing will. */
  _wait(callback = null, ms = 0, nextId = null) {
    window.clearTimeout(this.timer);
    this.timer = callback && window.setTimeout(callback, ms);
    this.nextId = nextId;
  }

  _hideSoon() {
    this._wait(() => {
      if (this.isHeld()) this._hideSoon();
      else this.hide();
    }, HIDE_MS);
  }

  _onMove(target) {
    if (this.isHeld()) return;
    const item = this.itemOf(target);
    if (!postOf(item) || this.isOpen(item)) {
      if (this.item || this.nextId !== null) this._hideSoon();
    } else if (item.id === this.item?.id) {
      this._wait();
    } else if (item.id !== this.nextId) {
      // The post of the row before stays until this one's is due: on the way to it the mouse comes
      // over the row above
      this._wait(() => this._show(item), SHOW_MS, item.id);
    }
  }

  /** The post goes with its row, if that is no longer under the mouse. */
  _onScroll() {
    const id = this.nextId ?? this.item?.id;
    if (id === undefined || this.isHeld()) return;
    const under = document.elementFromPoint(this.mouse.x, this.mouse.y);
    if (under && !this.el.contains(under) && this.itemOf(under)?.id !== id) this.hide();
    else this._place();
  }

  /** The post before goes at once: a press on it would be for another one. */
  async _show(item) {
    this._wait();
    this._empty();
    this.item = item;
    this.onToggle(true);
    const html = await this.load(postOf(item));
    // The mouse has moved on, or the post was opened meanwhile
    if (this.item !== item || this.isOpen(item) || !this._row()) return;
    if (html) {
      showRenderedPost(this.el, html);
      this.el.querySelectorAll('a, button').forEach((control) => (control.tabIndex = -1));
    } else {
      const note = document.createElement('p');
      note.className = 'bsky-nav-bar-hover-note';
      note.textContent = html === null ? GONE_NOTE : FAILED_NOTE;
      this.el.replaceChildren(note);
    }
    this.el.hidden = false;
    this._place();
  }

  /** Above the row, or below it where there is more room. */
  _place() {
    const row = !this.el.hidden && this._row();
    if (!row) return;
    const { style } = this.el;
    const { right, top, bottom } = row.getBoundingClientRect();
    // As far in as the row's text
    const { left } = row.querySelector('[data-bar-focus]').getBoundingClientRect();
    // Scrolled out of the list while a video plays: the post stays where it was
    const list = row.parentElement.getBoundingClientRect();
    if (bottom <= list.top || top >= list.bottom) return;
    const below = window.innerHeight - bottom;
    style.left = `${left + MARGIN_PX}px`;
    style.maxWidth = `${right - left - 2 * MARGIN_PX}px`;
    style.maxHeight = `${Math.max(top, below) - GAP_PX - MARGIN_PX}px`;
    const isAbove = top >= below;
    style.top = isAbove ? '' : `${bottom + GAP_PX}px`;
    style.bottom = isAbove ? `${window.innerHeight - top + GAP_PX}px` : '';
  }
}
