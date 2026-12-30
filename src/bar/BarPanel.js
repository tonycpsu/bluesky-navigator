// The list in the notification bar's panel: its elements, the keyboard focus in it and what stays
// in place as it changes. What is listed, and what the keys and buttons do, is in
// NotificationBar.js.

import { BAR_CHANGED_EVENT } from '../components/followCenterColumn.js';
import { PANEL_HTML } from './barHtml.js';

export const PANEL_ID = 'bsky-nav-bar-panel';
/** The panel's height, 0 while it is closed: messages at the bottom of the page go above it. */
const HEIGHT_VAR = '--bsky-nav-bar-panel-height';
const SLOT = 'data-bar-slot';
/** On the item whose post is open below it. */
const OPEN_ATTR = 'data-bar-open';
const SLOT_ATTRS = ['href', 'aria-expanded', 'aria-label'];

/** The first element of some markup. */
export function parse(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content.firstElementChild;
}

/** Give an item the texts and states of its new markup, keeping its elements. */
function update(el, fresh) {
  el.className = fresh.className;
  for (const from of fresh.querySelectorAll(`[${SLOT}]`)) {
    const to = el.querySelector(`[${SLOT}="${from.getAttribute(SLOT)}"]`);
    if (!to) continue;
    for (const name of SLOT_ATTRS) {
      const value = from.getAttribute(name);
      if (value !== null && to.getAttribute(name) !== value) to.setAttribute(name, value);
    }
    const isText = from.childElementCount === 0;
    if (isText && to.textContent !== from.textContent) to.textContent = from.textContent;
  }
}

export class BarPanel {
  /**
   * @param {object} options
   * @param {(item: object, how: {isWaiting: boolean}) => void} options.onCurrent called when
   *   another item gets the focus. `isWaiting`: the reader didn't go to it, but was put there, as
   *   the one before is gone; called again without it once they do
   * @param {() => void} options.onLeave called when the focus has left the panel
   */
  constructor({ onCurrent, onLeave }) {
    this.onCurrent = onCurrent;
    /** The items shown, as `barItems` gives them, and the element and markup of each by id. */
    this.items = [];
    this.nodes = new Map();
    /** The id of the item the keys act on, which has the focus if the panel has it, or null. */
    this.currentId = null;
    /** The id `onCurrent` was last called for: an item can be current before it has the focus. */
    this.toldId = null;
    /** The id of the item that waits with the focus for the reader to go to it, or null. */
    this.waitingId = null;
    /** Whether the last pointer that came was a finger: its tap leaves `:hover` behind. */
    this.isTouched = false;

    this.el = document.createElement('section');
    this.el.id = PANEL_ID;
    this.el.className = 'bsky-nav-bar-panel';
    this.el.hidden = true;
    this.el.setAttribute('aria-label', "What's new");
    // The focus lands here when there is no item left
    this.el.tabIndex = -1;
    this.el.innerHTML = PANEL_HTML;
    this.top = this.el.querySelector('.bsky-nav-bar-top');
    this.list = this.el.querySelector('.bsky-nav-bar-list');
    this.empty = this.el.querySelector('.bsky-nav-bar-empty');
    new window.ResizeObserver(() => {
      document.documentElement.style.setProperty(HEIGHT_VAR, `${this.el.offsetHeight}px`);
      document.dispatchEvent(new window.CustomEvent(BAR_CHANGED_EVENT));
    }).observe(this.el);
    this.el.addEventListener('pointerenter', (event) => {
      this.isTouched = event.pointerType === 'touch';
    });
    this._keepTouches();
    this.el.addEventListener('focusout', (event) => {
      if (!this.el.contains(event.relatedTarget)) onLeave();
    });
    this.el.addEventListener('focusin', (event) => {
      const item = this.itemOf(event.target);
      if (!item) return;
      this.currentId = item.id;
      this._setTabStop();
      // Also as Tab goes through its controls, or the window gets the focus back
      if (this.waitingId !== item.id) this._tell(item);
    });
  }

  /** Whether the keyboard focus is in the panel. */
  hasFocus() {
    return this.el.contains(document.activeElement);
  }

  /** The item an element is in, or undefined. */
  itemOf(target) {
    const id = target.closest?.('[data-bar-key]')?.getAttribute('data-bar-key');
    return this.items.find((item) => item.id === id);
  }

  /** Hide the panel and forget what was in it. */
  hide() {
    this.el.hidden = true;
    this.items = [];
    this.nodes.clear();
    this.list.replaceChildren();
    this.currentId = null;
    this.toldId = null;
    this.waitingId = null;
  }

  /**
   * Show these items, changing only what differs. The current item stays where it is on the
   * screen; if it is gone, the one after it is current, or else the one before it.
   * @param {object[]} items as `barItems` gives them
   * @param {object} [options]
   * @param {boolean} [options.refit] let the list take the height its items need. Otherwise it
   *   keeps the height it has while the reader is in the panel, with the focus or the pointer: the
   *   panel stands on the bar, so another height would move every row
   * @param {boolean} [options.byReader] whether the reader's own action changed the list. It then
   *   closes up around what was removed, and the current item gets the focus, waiting
   * @param {boolean} [options.isReaderHere] counts the reader as in the panel, although the focus is
   *   in a menu opened from it
   */
  draw(items, { refit = false, byReader = false, isReaderHere = false } = {}) {
    const wasHidden = this.el.hidden;
    this.el.hidden = false;
    const focused = this.hasFocus() ? document.activeElement : null;
    const isHeld =
      isReaderHere || Boolean(focused) || (this.el.matches(':hover') && !this.isTouched);
    const before = this.items;
    const anchors = byReader ? [] : this._anchors();
    this.items = items;
    this._sync();
    this.top.hidden = items.length === 0;
    this.list.hidden = items.length === 0;
    this.empty.hidden = items.length > 0;
    if (refit || wasHidden || before.length === 0 || !isHeld) this._fit();
    this._holdScroll(anchors);
    if (!this.nodes.has(this.currentId)) this.currentId = this._nearest(before)?.id ?? null;
    if (!this.nodes.has(this.toldId)) this.toldId = null;
    if (!this.nodes.has(this.waitingId)) this.waitingId = null;
    this._setTabStop();
    // A hidden element is still the active one until the browser has drawn the page
    const isLost = focused && (!this.el.contains(focused) || focused.closest('[hidden]'));
    if (byReader || isLost) this.focus(undefined, { isWaiting: true });
  }

  /**
   * Give an item the focus and bring it into view; the panel itself if there is none.
   * @param {string|null} [id] the current item if left out
   * @param {object} [options]
   * @param {boolean} [options.reveal] false: leave the list where it is scrolled to
   * @param {boolean} [options.isWaiting] the reader didn't go there (see `onCurrent`)
   */
  focus(id = this.currentId, { reveal = true, isWaiting = false } = {}) {
    const el = this.nodes.get(id)?.el;
    const item = this.items.find((other) => other.id === id);
    // An open one stays open
    this.waitingId = isWaiting && item && this.toldId !== id ? id : null;
    // Bluesky's page must not scroll along
    (el?.querySelector('[data-bar-focus]') ?? this.el).focus({ preventScroll: true });
    // Having the focus already, it wouldn't be told of
    if (item) this._tell(item);
    if (el && reveal) this._reveal(el);
  }

  /**
   * Show an element below an item's own content, until the item goes or `close`. Redraws leave it
   * alone.
   * @param {string} id
   * @param {HTMLElement} content
   */
  open(id, content) {
    const { el } = this.nodes.get(id);
    el.append(content);
    el.setAttribute(OPEN_ATTR, '');
    this.contentChanged(id);
  }

  /** Take that element away. */
  close(content) {
    content.closest(`[${OPEN_ATTR}]`)?.removeAttribute(OPEN_ATTR);
    content.remove();
  }

  /** What `open` showed has changed: make room for it, up to the panel's full height. */
  contentChanged(id) {
    const el = this.nodes.get(id)?.el;
    if (!el) return;
    this._setTabStop();
    const view = this.list.getBoundingClientRect();
    const { top } = el.getBoundingClientRect();
    // Not if the reader has scrolled on meanwhile
    const isInView = top >= view.top - 1 && top < view.bottom;
    this._fit({ grow: true });
    if (isInView) this._reveal(el);
  }

  /** Scroll the list to show an item, or as much of it as fits from its top. */
  _reveal(el) {
    const view = this.list.getBoundingClientRect();
    const { top, bottom } = el.getBoundingClientRect();
    if (top < view.top) this.list.scrollTop -= view.top - top;
    else if (bottom > view.bottom) {
      this.list.scrollTop += Math.min(bottom - view.bottom, top - view.top);
    }
  }

  /**
   * Move the focus by a number of items, stopping at the first and last. On from a row whose post
   * waits to be opened is to that row.
   */
  move(by) {
    const at = this.items.findIndex((item) => item.id === this.currentId);
    // From the panel itself, to the current item first
    const isOnItem = Boolean(this.itemOf(document.activeElement));
    const isWaiting = this.waitingId === this.currentId && Boolean(this.items[at]?.row?.uri);
    const next = isOnItem && !(isWaiting && by > 0) ? at + by : Math.max(0, at);
    this.focus(this.items[Math.min(Math.max(next, 0), this.items.length - 1)]?.id);
  }

  /** Scroll the list by most of its height. */
  page(direction) {
    this.list.scrollTop += direction * this.list.clientHeight * 0.9;
  }

  // Internals

  /**
   * Keep touches from the page: the feed takes a scroll during one for the finger's, and selects
   * the post it comes to. A drag that can't scroll the list would scroll the page behind.
   */
  _keepTouches() {
    for (const type of ['touchstart', 'touchend', 'touchcancel']) {
      this.el.addEventListener(type, (event) => event.stopPropagation(), { passive: true });
    }
    this.el.addEventListener(
      'touchmove',
      (event) => {
        event.stopPropagation();
        const { list } = this;
        const scrolls = list.contains(event.target) && list.scrollHeight > list.clientHeight;
        // Two fingers zoom
        if (!scrolls && event.cancelable && event.touches.length < 2) event.preventDefault();
      },
      { passive: false }
    );
  }

  /** Call `onCurrent`, unless it was for this item last. */
  _tell(item) {
    const isWaiting = this.waitingId === item.id;
    if (this.toldId === item.id || (isWaiting && this.toldId === null)) return;
    this.toldId = isWaiting ? null : item.id;
    if (!isWaiting) this.waitingId = null;
    this.onCurrent(item, { isWaiting });
  }

  /** Tab reaches the controls of one item: the current one, or the first. */
  _setTabStop() {
    const stop = this.currentId ?? this.items[0]?.id;
    for (const [id, { el }] of this.nodes) {
      const tabIndex = id === stop ? 0 : -1;
      for (const control of el.querySelectorAll('a, button')) {
        if (control.tabIndex !== tabIndex) control.tabIndex = tabIndex;
      }
    }
  }

  /** Bring the elements in line with the items. */
  _sync() {
    const ids = new Set(this.items.map((item) => item.id));
    for (const [id, { el }] of this.nodes) {
      if (ids.has(id)) continue;
      el.remove();
      this.nodes.delete(id);
    }
    let next = this.list.firstElementChild;
    for (const { id, html } of this.items) {
      let node = this.nodes.get(id);
      if (!node) {
        node = { el: parse(html), html };
        this.nodes.set(id, node);
      } else if (node.html !== html) {
        update(node.el, parse(html));
        node.html = html;
      }
      if (node.el === next) next = next.nextElementSibling;
      else this.list.insertBefore(node.el, next);
    }
  }

  /** Give the list the height its items need, or with `grow` only if it is higher than now. */
  _fit({ grow = false } = {}) {
    const { list } = this;
    const before = grow ? list.getBoundingClientRect().height : 0;
    list.style.height = '';
    if (this.items.length === 0) return;
    list.style.height = `${Math.max(before, list.getBoundingClientRect().height)}px`;
  }

  /** The items in view and where they are, best to hold on to first: the current one. */
  _anchors() {
    const view = this.list.getBoundingClientRect();
    return [...this.nodes]
      .map(([id, { el }]) => ({ id, rect: el.getBoundingClientRect() }))
      .filter(({ rect }) => rect.bottom > view.top && rect.top < view.bottom)
      .map(({ id, rect }) => ({ id, top: rect.top }))
      .sort((a, b) => (b.id === this.currentId) - (a.id === this.currentId));
  }

  _holdScroll(anchors) {
    const anchor = anchors.find(({ id }) => this.nodes.has(id));
    if (!anchor) return;
    const moved = this.nodes.get(anchor.id).el.getBoundingClientRect().top - anchor.top;
    if (Math.abs(moved) >= 1) this.list.scrollTop += moved;
  }

  /**
   * The item to go on from once the current one is gone: for a row the next one in its group, else
   * the one before it, else the group's heading; for a heading the next one, else the one before.
   * Without any of those, the first item.
   */
  _nearest(before) {
    const at = before.findIndex((item) => item.id === this.currentId);
    if (at < 0) return undefined;
    const gone = before[at];
    const isHeading = gone.id === gone.group.key;
    const isLike = (item) =>
      isHeading
        ? item.id === item.group.key
        : Boolean(item.row) && item.group.key === gone.group.key;
    const passed = before.slice(0, at).filter((item) => isLike(item) && this.nodes.has(item.id));
    const left = this.items.filter(isLike);
    return (
      left[passed.length] ??
      left[passed.length - 1] ??
      this.items.find((item) => item.id === gone.group.key) ??
      this.items[0]
    );
  }
}
