// The post of the topics bar beside the feed, in windows with room there: small and no higher than the
// page's header, and whole at its normal size under the mouse or for the keyboard focus. It changes as
// the line for posts goes on, which can be hidden then. It says which topic it is about, and below the
// topics bar at the top of the page it is a part of that.
//
// Its lower edge depends on neither the page's scroll position nor the post, so nothing around it
// moves. What is beside the feed begins below it: Bluesky's right column (style.css) and the fixed
// sidecar (ItemHandler.js).

import { BAR_CHANGED_EVENT, FULL_WIDTH_CLASS } from '../components/followCenterColumn.js';
import { LAYOUT_CHANGED_EVENT, visibleCenterColumn } from '../components/LeftSidebar.js';
import { measureToolbarHeight } from '../fitPosts.js';
import { TRENDING_SVG } from './barHtml.js';
import { FloatingPost, postContent } from './FloatingPost.js';
import { PositionMarks } from './PositionMarks.js';
import { addNode } from './RollingLine.js';
import { pageTopHeight } from './TopicsBarPlace.js';
import { previewSpot } from './topicPreviewSpot.js';

const BAR_ID = 'bsky-navigator-global-statusbar';
const TOOLBAR_ID = 'bsky-navigator-toolbar';
/** Where it ends, from the top of the window, and how much of the line's right end it is over. */
const END_VAR = '--bsky-nav-topic-preview-end';
const WIDTH_VAR = '--bsky-nav-topic-preview-width';
const CLASS = 'bsky-nav-bar-topic-preview';

/** The mouse rests on it for so long before it opens, over what is below. */
const OPEN_MS = 250;
/** How long it stays open once the mouse has left. */
const CLOSE_MS = 200;
/** How long there has to be no room for its posts to go: a page that changes has no column a while. */
const NO_ROOM_MS = 1000;
/** How often changes of the page make it look for its place. */
const LOOK_MS = 100;
const FADE = { duration: 220, easing: 'ease-out' };
/** The longest wait for a post's images, so that they fade in with it. */
const IMAGES_MS = 600;

/** How much of the window's top it covers beside the feed, in px, with the topics bar there. */
export function topicPreviewEnd() {
  return parseFloat(document.documentElement.style.getPropertyValue(END_VAR)) || 0;
}

function setVar(name, px) {
  const { style } = document.documentElement;
  const value = px > 0 ? `${px}px` : '';
  if (style.getPropertyValue(name) === value) return false;
  if (value) style.setProperty(name, value);
  else style.removeProperty(name);
  return true;
}

function imagesLoaded(post) {
  const loads = [...post.querySelectorAll('img')].map(({ src }) => {
    const image = new window.Image();
    image.src = src;
    return image.decode().catch(() => {});
  });
  const limit = new Promise((resolve) => window.setTimeout(resolve, IMAGES_MS));
  return Promise.race([Promise.all(loads), limit]);
}

export class TopicPostPreview extends FloatingPost {
  /**
   * @param {object} options
   * @param {HTMLElement} options.panel the line for posts
   * @param {() => void} options.focusPanel gives that the keyboard focus back
   * @param {(uri: string) => Promise<string|null|undefined>} options.load gives the post's HTML,
   *   null if it is gone, or undefined if it can't be shown
   * @param {(isHeld: boolean) => void} options.onHold called as the reader comes to it, and leaves
   * @param {() => void} options.onRoom called after `hasRoom` has changed
   */
  constructor({ panel, focusPanel, load, onHold, onRoom }) {
    super({ panel, focusPanel });
    this.load = load;
    this.onHold = onHold;
    this.onRoom = onRoom;
    this.isOn = false;
    this.isReduced = false;
    /** Whether the window has room for it, so that posts for it are of use. */
    this.hasRoom = false;
    /** What it shows, or loads: an item as `PostLine.item`, or null. */
    this.item = null;
    /** The topic's name, and which of its posts it is, if it says so itself. */
    this.topic = { name: '', position: null };
    /** What shows: `id` of its item, `el`, and `html`, or null. */
    this.shown = null;
    /** Whether there was one since it is on, and so the room for it is kept. */
    this.hasShown = false;
    this.isActive = false;
    this.isOver = false;
    this.isHolding = false;
    this.fade = null;
    this.timer = null;
    this.noRoomTimer = null;
    this.lookTimer = null;
    this.frame = null;
    this.column = null;
    this.toolbar = null;

    this.el.classList.add(CLASS);
    this.el.addEventListener('load', () => this._place(), true);
    this.el.addEventListener('mouseenter', () => {
      this.isOver = true;
      this._noteHold();
      this._wait(() => this._setOpen(true), OPEN_MS);
    });
    this.el.addEventListener('mouseleave', () => {
      this.isOver = false;
      this._closeSoon();
    });
    // In the next frame: what changes here resizes what is observed
    this.schedule = () => {
      this.frame ??= window.requestAnimationFrame(() => {
        this.frame = null;
        this._place();
      });
    };
    this.sizes = new window.ResizeObserver(this.schedule);
    this.mutations = new window.MutationObserver(() => {
      this.lookTimer ??= window.setTimeout(() => {
        this.lookTimer = null;
        this._place();
      }, LOOK_MS);
    });
  }

  /** Whether all of the post shows over the page, or will once it has loaded. */
  get isWanted() {
    return this.isActive;
  }

  get content() {
    return this.shown?.el ?? this.el;
  }

  /**
   * @param {object} options
   * @param {boolean} options.isOn whether the settings want it and there are topics
   * @param {boolean} options.isReduced whether nothing may move
   */
  set({ isOn, isReduced }) {
    this.isReduced = isReduced;
    if (isOn === this.isOn) return;
    this.isOn = isOn;
    if (isOn) {
      window.addEventListener('resize', this.schedule);
      document.addEventListener(BAR_CHANGED_EVENT, this.schedule);
      document.addEventListener(LAYOUT_CHANGED_EVENT, this.schedule);
      this.mutations.observe(document.body, { childList: true, subtree: true });
    } else {
      window.removeEventListener('resize', this.schedule);
      document.removeEventListener(BAR_CHANGED_EVENT, this.schedule);
      document.removeEventListener(LAYOUT_CHANGED_EVENT, this.schedule);
      this.mutations.disconnect();
      this.sizes.disconnect();
      this.column = null;
      this.toolbar = null;
    }
    this._place();
  }

  /**
   * Show a post, or none.
   * @param {object|undefined} item as `PostLine.item`
   * @param {{name: string, position: object|null}} topic its name, and the post's place among the
   *   others, as `PostLine.position`, if the line for posts doesn't show that
   */
  async show(item, topic) {
    this.topic = topic;
    if ((item?.id ?? null) === (this.item?.id ?? null)) {
      if (item && this.shown?.id === item.id) this._fillLabel();
      return;
    }
    this.item = item ?? null;
    if (!item) {
      this._change(null);
      return;
    }
    const html = await this.load(item.row.uri);
    if (this.item !== item) return;
    const el = document.createElement('div');
    el.className = 'bsky-nav-bar-topic-preview-post';
    el.append(...postContent(html));
    if (html) await imagesLoaded(el);
    // The post before stays until this one is there
    if (this.item === item) this._change({ id: item.id, el, html });
  }

  /** A video plays in the open post, also if the mouse had only just come. */
  openMedia(target) {
    const isMedia = super.openMedia(target);
    if (this.isPlaying()) this.showFor();
    return isMedia;
  }

  /** Open the post, for the keyboard focus. */
  showFor() {
    this._wait();
    this._setOpen(true);
  }

  /** Close it again; the small one stays. */
  hide() {
    this._wait();
    const isStopped = this.isPlaying();
    this._stopVideo();
    this._setOpen(false);
    // The link that the player took the place of
    if (isStopped && this.shown) {
      this.shown.el.replaceChildren(...postContent(this.shown.html));
      this._addLabel(this.shown.el);
    }
  }

  // Internals

  _wait(callback = null, ms = 0) {
    window.clearTimeout(this.timer);
    this.timer = callback && window.setTimeout(callback, ms);
  }

  _closeSoon() {
    this._wait(() => {
      if (this.isOver) return;
      if (this.isHeld() || (this.isActive && this._isPanelFocused())) this._closeSoon();
      else this.hide();
    }, CLOSE_MS);
  }

  _isPanelFocused() {
    const { activeElement } = document;
    return this.panel.contains(activeElement) && activeElement.matches(':focus-visible');
  }

  _setOpen(isOpen) {
    this.isActive = isOpen;
    this.el.classList.toggle(`${CLASS}-open`, isOpen);
    if (!isOpen) this.el.scrollTop = 0;
    this._noteHold();
    this._place();
  }

  _noteHold() {
    const isHolding = this.isActive || (this.isOver && !this.el.hidden);
    if (isHolding === this.isHolding) return;
    this.isHolding = isHolding;
    this.onHold(isHolding);
  }

  _stopVideo() {
    const hadFocus = this.hasFocus();
    this.stopVideo?.();
    this.stopVideo = null;
    if (hadFocus) this._giveBackFocus();
  }

  /** One post fades into the next, the first one in, and the last one out with its frame. */
  _change(next) {
    const before = this.shown;
    const wasVisible = !this.el.hidden;
    this._stopVideo();
    this.fade?.cancel();
    this.fade = null;
    if (next) this._addLabel(next.el);
    this.shown = next;
    const isMoving = wasVisible && before && !this.isReduced;
    if (!next && isMoving) {
      this.fade = this.el.animate({ opacity: [1, 0] }, FADE);
      this.fade.onfinish = () => this._draw([]);
    } else if (!next) this._draw([]);
    else if (!isMoving) {
      this._draw([next.el]);
      if (!this.el.hidden && !this.isReduced) this.el.animate({ opacity: [0, 1] }, FADE);
    } else {
      before.el.classList.add(`${CLASS}-leaving`);
      this._draw([before.el, next.el]);
      const leaving = before.el.animate({ opacity: [1, 0] }, { ...FADE, fill: 'forwards' });
      leaving.onfinish = () => before.el.remove();
      next.el.animate({ opacity: [0, 1], transform: ['translateY(4px)', 'none'] }, FADE);
    }
  }

  _draw(els) {
    this.el.replaceChildren(...els);
    this.el.scrollTop = 0;
    if (els.length > 0) this.hasShown = true;
    else this._setOpen(false);
    this._place();
  }

  /** What ties it to the topics bar: the topic's name, at the end of the line with the author. */
  _addLabel(post) {
    const label = document.createElement('span');
    label.className = `${CLASS}-topic`;
    const icon = addNode('span', `${CLASS}-icon`, label);
    icon.innerHTML = TRENDING_SVG;
    this.label = { name: addNode('span', `${CLASS}-name`, label), el: label };
    this.label.marks = new PositionMarks(label, 'dots');
    (post.querySelector('.sidecar-post-header') ?? post).append(label);
    this._fillLabel();
  }

  _fillLabel() {
    const { label, topic } = this;
    if (label.name.textContent !== topic.name) label.name.textContent = topic.name;
    label.name.title = topic.name;
    label.marks.show(topic.position ?? { count: 0, at: 0 });
  }

  _spot() {
    if (!this.isOn) return null;
    const root = document.documentElement;
    const column = visibleCenterColumn();
    const toolbar = document.getElementById(TOOLBAR_ID);
    if (column !== this.column || toolbar !== this.toolbar) {
      this.sizes.disconnect();
      if (column) this.sizes.observe(column);
      if (toolbar) this.sizes.observe(toolbar);
      this.column = column;
      this.toolbar = toolbar;
    }
    // Messages: the bar is over all of the page, and nothing is beside it
    if (!column || root.classList.contains(FULL_WIDTH_CLASS)) return null;
    return previewSpot({
      columnRight: column.getBoundingClientRect().right,
      windowRight: root.clientWidth,
      pageTop: pageTopHeight(),
      headerEnd: measureToolbarHeight(),
      hadRoom: this.hasRoom,
    });
  }

  _noteRoom(hasRoom) {
    if (hasRoom === this.hasRoom) {
      window.clearTimeout(this.noRoomTimer);
      this.noRoomTimer = null;
      return;
    }
    if (!hasRoom && this.isOn) {
      this.noRoomTimer ??= window.setTimeout(() => {
        this.noRoomTimer = null;
        this._setRoom(false);
        this._place();
      }, NO_ROOM_MS);
      return;
    }
    this._setRoom(hasRoom);
  }

  _setRoom(hasRoom) {
    window.clearTimeout(this.noRoomTimer);
    this.noRoomTimer = null;
    this.hasRoom = hasRoom;
    if (!hasRoom) this.hasShown = false;
    this.onRoom();
  }

  /** Put it in its place and say which that is. Nothing happens if all is as before. */
  _place() {
    const spot = this._spot();
    this._noteRoom(Boolean(spot));
    const { el } = this;
    const wasHidden = el.hidden;
    el.hidden = !spot || el.childElementCount === 0;
    if (el.hidden && !wasHidden) {
      // The mouse goes without a word
      this.isOver = false;
      if (this.isActive) this.hide();
      this._noteHold();
    }
    // Kept while a page changes, and while a topic has no posts
    if (!this.hasRoom) this._publish(0, 0);
    else if (spot) this._publish(this.hasShown ? spot.end : 0, this.hasShown ? spot.taken : 0);
    if (el.hidden) return;
    this._putInPage();
    el.classList.toggle(`${CLASS}-joined`, spot.isJoined);
    el.classList.toggle(`${CLASS}-to-edge`, spot.isToEdge);
    const { style } = el;
    const set = (name, px) => {
      if (style[name] !== `${px}px`) style[name] = `${px}px`;
    };
    set('left', spot.left);
    set('width', spot.width);
    set('top', spot.top);
    const height = `${spot.end - spot.top}px`;
    if (style.getPropertyValue('--height') !== height) style.setProperty('--height', height);
  }

  /**
   * After the bar Bluesky's dialogs cover it, as all that comes later there. The sidecar, in the body,
   * is above all of that, so an open post goes there too; what opens over the page closes it, as the
   * focus goes there.
   */
  _putInPage() {
    const { el } = this;
    if (this.isActive) {
      if (el.parentElement !== document.body) document.body.append(el);
      return;
    }
    const bar = document.getElementById(BAR_ID);
    if (bar && bar.nextElementSibling !== el) bar.after(el);
  }

  _publish(end, taken) {
    setVar(WIDTH_VAR, taken);
    // The sidecar follows
    if (setVar(END_VAR, end)) document.dispatchEvent(new window.CustomEvent(BAR_CHANGED_EVENT));
  }
}
