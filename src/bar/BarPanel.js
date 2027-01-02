// The list in a panel above the status bar, What's new or the topics: its elements, the keyboard focus
// in it and what stays in place as it changes. What is listed, and what the keys and buttons do, is in
// NotificationBar.js and TopicsList.js. Only one of the two is open at a time.

import { BAR_CHANGED_EVENT } from '../components/followCenterColumn.js';
import { PAGE_TOP_CLASS } from './TopicsBarPlace.js';

const PANEL_CLASS = 'bsky-nav-bar-panel';
const TOP_CLASS = 'bsky-nav-bar-panel-top';
/** The open panel, if it stands on the status bar. */
export const BOTTOM_PANEL_SELECTOR = `.${PANEL_CLASS}:not([hidden], .${TOP_CLASS})`;
/** The open panel, if it hangs from the toolbar or the top of the page. */
export const TOP_PANEL_SELECTOR = `.${TOP_CLASS}:not([hidden])`;
/** The height of the first, 0 while there is none: messages at the bottom of the page go above it. */
const HEIGHT_VAR = '--bsky-nav-bar-panel-height';
/** The height of the second at the top of the page, where Bluesky's right column would cover it. */
const TOP_HEIGHT_VAR = '--bsky-nav-top-panel-height';
const SLOT = 'data-bar-slot';
const FOCUSABLE = 'a, button:not([data-bar-action="fold"])';
/** On the item whose post is open below it. */
const OPEN_ATTR = 'data-bar-open';
const SLOT_ATTRS = ['href', 'title', 'aria-expanded', 'aria-pressed', 'aria-label', 'hidden'];

/** The first element of some markup. */
export function parse(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content.firstElementChild;
}

/** Give an item the texts and states of its new markup, keeping its elements. */
export function update(el, fresh) {
  el.className = fresh.className;
  for (const from of fresh.querySelectorAll(`[${SLOT}]`)) {
    const to = el.querySelector(`[${SLOT}="${from.getAttribute(SLOT)}"]`);
    if (!to) continue;
    for (const name of SLOT_ATTRS) {
      const value = from.getAttribute(name);
      if (value === null) to.removeAttribute(name);
      else if (to.getAttribute(name) !== value) to.setAttribute(name, value);
    }
    const isText = from.childElementCount === 0;
    if (isText && to.textContent !== from.textContent) to.textContent = from.textContent;
  }
}

/**
 * Make an item one of another kind, which can have other controls. Its link stays, for the focus, and
 * so does what is open in it, as the last of all.
 */
function rebuild(el, fresh) {
  update(el, fresh);
  for (const { name, value } of fresh.attributes) el.setAttribute(name, value);
  const main = (item) => item.querySelector(`:scope > [${SLOT}="main"]`);
  const [link, freshLink] = [main(el), main(fresh)];
  link.innerHTML = freshLink.innerHTML;
  const open = el.hasAttribute(OPEN_ATTR) ? el.lastElementChild : null;
  for (const child of [...el.children]) if (child !== link && child !== open) child.remove();
  const children = [...fresh.children];
  const at = children.indexOf(freshLink);
  link.before(...children.slice(0, at));
  link.after(...children.slice(at + 1));
}

export class BarPanel {
  /**
   * @param {object} options
   * @param {string} options.id the element's
   * @param {string} options.label what screen readers call it
   * @param {string} options.html as from `panelHtml`
   * @param {(item: object, how: {isWaiting: boolean}) => void} options.onCurrent called when
   *   another item gets the focus. `isWaiting`: the reader didn't go to it, but was put there, as
   *   the one before is gone; called again without it once they do
   * @param {() => void} options.onLeave called when the focus has left the panel
   */
  constructor({ id, label, html, onCurrent, onLeave }) {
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
    /**
     * The id of the item the reader was put on without having done anything, as the one before went by
     * itself, or null. They may not have noticed: the next key for a row only goes to it.
     */
    this.unaskedId = null;
    /** The id of the item the next `draw` leaves in its place, if not the current one. */
    this.anchorId = null;
    /** By how much `_holdScroll` has lowered the list since it was last fitted. */
    this.loweredPx = 0;
    /** Whether it hangs from the toolbar: its height then moves no row (see `setTop`). */
    this.isTop = false;
    /** Whether the last pointer that came was a finger: its tap leaves `:hover` behind. */
    this.isTouched = false;

    this.el = document.createElement('section');
    this.el.id = id;
    this.el.className = PANEL_CLASS;
    this.el.hidden = true;
    this.el.setAttribute('aria-label', label);
    // The focus lands here when there is no item left
    this.el.tabIndex = -1;
    this.el.innerHTML = html;
    this.top = this.el.querySelector('.bsky-nav-bar-top');
    this.list = this.el.querySelector('.bsky-nav-bar-list');
    this.empty = this.el.querySelector('.bsky-nav-bar-empty');
    new window.ResizeObserver(() => {
      // As one panel takes the place of the other, both tell of it, in any order
      const height = document.querySelector(BOTTOM_PANEL_SELECTOR)?.offsetHeight ?? 0;
      document.documentElement.style.setProperty(HEIGHT_VAR, `${height}px`);
      const atPageTop = document.querySelector(`.${PAGE_TOP_CLASS} > ${TOP_PANEL_SELECTOR}`);
      const topHeight = atPageTop?.offsetHeight ?? 0;
      document.documentElement.style.setProperty(TOP_HEIGHT_VAR, `${topHeight}px`);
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
      // To another item, or to a button of this one
      if (this.unaskedId !== item.id || !event.target.matches('[data-bar-focus]')) {
        this.unaskedId = null;
      }
      this._setTabStop();
      // Also as Tab goes through its controls, or the window gets the focus back
      if (this.waitingId !== item.id) this._tell(item);
    });
  }

  /** Say whether it hangs from the toolbar at the top, not stands on the status bar. */
  setTop(isTop) {
    this.isTop = isTop;
    this.el.classList.toggle(TOP_CLASS, isTop);
    if (!isTop) this.el.style.maxHeight = '';
  }

  /** Whether the keyboard focus is in the panel. */
  hasFocus() {
    return this.el.contains(document.activeElement);
  }

  /** The item the keys act on, or undefined. */
  current() {
    return this.items.find((item) => item.id === this.currentId);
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
    this.unaskedId = null;
  }

  /** Whether the reader was put on the current item without having done anything. */
  isUnasked() {
    return this.unaskedId !== null && this.unaskedId === this.currentId;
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
   * @param {{id: string, isExpanded: boolean}} [options.fold] the item the reader has expanded or
   *   collapsed. It stays where it is, also if it isn't the current one, and is current if that is
   *   hidden now. For what was expanded the list gets higher, as far as it can
   */
  draw(items, { refit = false, byReader = false, isReaderHere = false, fold = null } = {}) {
    if (fold) this.anchorId = fold.id;
    const wasHidden = this.el.hidden;
    this.el.hidden = false;
    const focused = this.hasFocus() ? document.activeElement : null;
    const isHeld =
      isReaderHere ||
      Boolean(focused) ||
      this.anchorId !== null ||
      (this.el.matches(':hover') && !this.isTouched);
    const before = this.items;
    const beforeId = this.currentId;
    const isRemoval = byReader && !refit && this.nodes.has(this.currentId);
    const goneTop = isRemoval ? this._rowTop(this.currentId) : null;
    const anchors = byReader ? [] : this._anchors();
    this.anchorId = null;
    this.items = items;
    this._sync();
    this.top.hidden = items.length === 0;
    this.list.hidden = items.length === 0;
    this.empty.hidden = items.length > 0;
    const isFitted = refit || wasHidden || before.length === 0 || !isHeld;
    const isGrowing = Boolean(fold?.isExpanded) && !isFitted;
    if (isFitted) this._fit();
    else if (isGrowing) {
      // What opens takes the room left below first
      this.list.style.paddingBottom = '';
      this._fit({ grow: true });
    }
    this._holdScroll(anchors, { isExact: !isFitted, isFixed: isGrowing });
    if (!this.nodes.has(this.currentId)) {
      const placeIn = (id) => before.findIndex((item) => item.id === id);
      const goneAt = placeIn(this.currentId);
      this.currentId = this.nodes.has(fold?.id) ? fold.id : (this._nearest(before)?.id ?? null);
      // The next one takes its place, also if only one of the two has a line above it, for the next
      // press of × to meet the ×. One that was hidden below it wasn't listed before.
      const nextAt = placeIn(this.currentId);
      if (goneTop !== null && (nextAt < 0 || nextAt > goneAt)) {
        this._holdScroll([{ id: this.currentId, top: goneTop }], { isExact: true, grows: true });
      }
    }
    if (!this.nodes.has(this.toldId)) this.toldId = null;
    if (!this.nodes.has(this.waitingId)) this.waitingId = null;
    this._setTabStop();
    // A hidden element is still the active one until the browser has drawn the page
    const isLost = focused && (!this.el.contains(focused) || focused.closest('[hidden]'));
    if (byReader || isLost) this.focus(undefined, { isWaiting: true });
    // Collapsing what the item was below is the reader's doing too
    if (isLost && !byReader && !fold && this.currentId !== beforeId)
      this.unaskedId = this.currentId;
  }

  /**
   * Give an item the id it has in the next `draw`: it is the same post, now in another group. It
   * keeps its element, with the focus and what is open in it, and its place on the screen.
   * @param {string} id
   * @param {string} nextId
   */
  rename(id, nextId) {
    this.nodes.get(nextId)?.el.remove();
    const { el } = this.nodes.get(id);
    this.nodes.delete(id);
    this.nodes.set(nextId, { el, html: null });
    this.items = this.items
      .filter((item) => item.id !== nextId)
      .map((item) => (item.id === id ? { ...item, id: nextId } : item));
    for (const name of ['currentId', 'toldId', 'waitingId', 'unaskedId', 'anchorId']) {
      if (this[name] === id) this[name] = nextId;
    }
  }

  /**
   * Give an item the focus and bring it into view; the panel itself if there is none.
   * @param {string|null} [id] the current item if left out
   * @param {object} [options]
   * @param {boolean} [options.reveal] false: leave the list where it is scrolled to
   * @param {boolean} [options.atTop] scroll it to the top of the list, to show what follows it
   * @param {boolean} [options.isWaiting] the reader didn't go there (see `onCurrent`)
   */
  focus(id = this.currentId, { reveal = true, atTop = false, isWaiting = false } = {}) {
    const el = this.nodes.get(id)?.el;
    const item = this.items.find((other) => other.id === id);
    // An open one stays open
    this.waitingId = isWaiting && item && this.toldId !== id ? id : null;
    if (!isWaiting) this.unaskedId = null;
    // Bluesky's page must not scroll along
    (el?.querySelector('[data-bar-focus]') ?? this.el).focus({ preventScroll: true });
    // Having the focus already, it wouldn't be told of
    if (item) this._tell(item);
    if (el && atTop) this.list.scrollTop += this._topOf(el);
    else if (el && reveal) this._reveal(el);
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

  /** How far below the top of the list's view an item is. */
  _topOf(el) {
    return el.getBoundingClientRect().top - this.list.getBoundingClientRect().top;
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

  /** Tab reaches the controls of one item: the current one, or the first. Its arrow has keys. */
  _setTabStop() {
    const stop = this.currentId ?? this.items[0]?.id;
    for (const [id, { el }] of this.nodes) {
      const tabIndex = id === stop ? 0 : -1;
      for (const control of el.querySelectorAll(FOCUSABLE)) {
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
    // Moving an element would take its focus, so the others are moved around it
    const focused = document.activeElement.closest?.('[data-bar-key]');
    let next = this.list.firstElementChild;
    for (const { id, html } of this.items) {
      let node = this.nodes.get(id);
      if (!node) {
        node = { el: parse(html), html };
        this.nodes.set(id, node);
      } else if (node.html === null) {
        rebuild(node.el, parse(html));
        node.html = html;
      } else if (node.html !== html) {
        update(node.el, parse(html));
        node.html = html;
      }
      while (node.el === focused && node.el !== next) {
        const other = next;
        next = next.nextElementSibling;
        this.list.append(other);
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
    if (!grow) {
      list.style.paddingBottom = '';
      this.loweredPx = 0;
    }
    if (this.items.length === 0) return;
    const height = Math.max(before, list.getBoundingClientRect().height);
    list.style.height = `${height}px`;
    if (grow) this.loweredPx = Math.max(0, this.loweredPx - (height - before));
  }

  /** Where an item's row, heading or button is on the screen: a line above a row can come and go. */
  _rowTop(id) {
    return this.nodes.get(id).el.querySelector('[data-bar-focus]').getBoundingClientRect().top;
  }

  /** The items in view and where they are, best to hold on to first: `anchorId`, the current one. */
  _anchors() {
    const view = this.list.getBoundingClientRect();
    const rank = ({ id }) => (id === this.anchorId ? 2 : Number(id === this.currentId));
    return [...this.nodes]
      .map(([id, { el }]) => ({ id, rect: el.getBoundingClientRect() }))
      .filter(({ rect }) => rect.bottom > view.top && rect.top < view.bottom)
      .map(({ id }) => ({ id, top: this._rowTop(id) }))
      .sort((a, b) => rank(b) - rank(a));
  }

  /**
   * Leave the first of these that is left where it was on the screen, by scrolling. With `isExact`
   * also where the list can't be scrolled so far. The panel stands on the bar: as rows above go, the
   * list gets lower, so that its top comes down, and higher again as they come back; with `grows` it
   * also gets higher for a line that has come above the row. With `isFixed`, and where the panel hangs
   * from the toolbar, it does neither. If too little follows, there is room below.
   */
  _holdScroll(anchors, { isExact, grows = false, isFixed = false }) {
    const { list } = this;
    const anchor = anchors.find(({ id }) => this.nodes.has(id));
    if (!anchor) return;
    list.style.paddingBottom = '';
    const moved = this._rowTop(anchor.id) - anchor.top;
    if (Math.abs(moved) < 1) return;
    let target = list.scrollTop + moved;
    if (isExact) {
      const room = grows ? Math.max(moved, 0) : this.loweredPx;
      const byPx = isFixed || this.isTop ? 0 : target < 0 ? target : Math.min(target, room);
      if (byPx !== 0) target -= this._changeHeight(byPx);
      // Not `scrollHeight`, which is no less than the list's own height
      const end = list.lastElementChild.getBoundingClientRect().bottom + list.scrollTop;
      const below = target + list.getBoundingClientRect().bottom - end;
      if (target >= 1 && below >= 1) list.style.paddingBottom = `${below}px`;
    }
    list.scrollTop = target;
  }

  /** Make the list higher, or lower if negative; gives by how much it could. */
  _changeHeight(byPx) {
    const { list } = this;
    const before = list.getBoundingClientRect().height;
    list.style.height = `${before + byPx}px`;
    const { height } = list.getBoundingClientRect();
    list.style.height = `${height}px`;
    this.loweredPx = Math.max(0, this.loweredPx + before - height);
    return height - before;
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
