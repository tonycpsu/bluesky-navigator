// The list of trending topics that opens from the topics bar, above it or, with that in the toolbar,
// below it, in place of What's new: the
// state, keys and clicks. Its rows are in topicsListModel.js, and its elements and the focus in them in
// BarPanel.js, which What's new uses too.

import { BAR_CHANGED_EVENT } from '../components/followCenterColumn.js';
import { isModalOpen, isUserTyping } from '../utils.js';
import { BarPanel } from './BarPanel.js';
import { panelHtml } from './barHtml.js';
import { pressPanelKey } from './panelKeys.js';
import { topicItemId, topicItems, updateListed } from './topicsListModel.js';

/** Dispatched on `document` to go to the list, which opens if needed, or to close it from there. */
export const TOGGLE_TOPICS_EVENT = 'bsky-nav-toggle-topics';
export const LIST_ID = 'bsky-nav-topics-list';
/** The least height to open it with below a toolbar that isn't at the top of the window yet. */
const MIN_ROOM = 200;
const ROW_KEYS = new Set(['Enter', 'w', 'M', 'x']);

/** A click that is the browser's. */
const isBrowserClick = (event) => event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;

export class TopicsList {
  /**
   * @param {object} options
   * @param {() => Element|null} options.closeOther closes What's new; gives what had the focus before
   *   the reader went there, if they were in it
   * @param {(isOpen: boolean) => void} options.onToggle
   * @param {(event: MouseEvent, topic: object) => void} options.onFollow a click that opens the page
   *   of a topic here
   * @param {(topic: object) => void} options.onWatch
   * @param {(topic: object) => boolean} options.onMute false if it can't be muted
   * @param {(topic: object) => void} options.onDismiss
   * @param {(topicIds: string[]) => void} options.onSeen called with all it listed as it closes
   * @param {(element: Element|null) => void} options.giveFocusBack
   * @param {() => {top: number, bottom: number}} options.getRoom where a list that opens downward may
   *   be, in px from the top of the window
   * @param {() => void} options.onOther `b`: go to What's new
   * @param {() => void} options.onAltW
   */
  constructor(options) {
    this.options = options;
    this.isOpen = false;
    this.returnFocus = null;
    // Those of the line now, and while it is open those listed, also the ones muted or dismissed since
    this.topics = [];
    this.listed = [];
    this.isHidden = () => false;
    this.panel = new BarPanel({
      id: LIST_ID,
      label: 'Trending topics',
      html: panelHtml({ title: 'Trending topics', empty: 'No topics' }),
      onCurrent: () => {},
      // It may keep a height it no longer needs only while the reader is in it
      onLeave: () => window.requestAnimationFrame(() => this._draw()),
    });
    const { el } = this.panel;
    // A press leaves the focus where it was: `_onClick` moves it
    el.addEventListener('mousedown', (event) => {
      if (this.panel.itemOf(event.target) && event.button === 0) event.preventDefault();
    });
    el.addEventListener('click', (event) => this._onClick(event));
    // Ahead of the handlers' document-level capture listener and bsky.app's own
    window.addEventListener('keydown', (event) => this._onKeydown(event), true);
    this.limitFrame = null;
    const limit = () => {
      if (!this.isOpen || !this.panel.isTop) return;
      this.limitFrame ??= window.requestAnimationFrame(() => {
        this.limitFrame = null;
        if (this.isOpen && this.panel.isTop) this._limitHeight();
      });
    };
    // On a profile the toolbar comes down with the page
    window.addEventListener('scroll', limit, { passive: true });
    window.addEventListener('resize', limit);
    document.addEventListener(BAR_CHANGED_EVENT, limit);
    window.addEventListener('pagehide', () => {
      if (this.isOpen) this._tellSeen();
    });
  }

  /**
   * Bring it up to date, or close it if nothing is left to list.
   * @param {object} options
   * @param {boolean} options.isOn whether there is a topics bar
   * @param {object[]} options.topics as from `tickerTopics`
   * @param {(topicId: string) => boolean} options.isHidden whether the reader has muted or
   *   dismissed it
   * @param {(topicId: string) => boolean} options.isWatched
   */
  update({ isOn, topics, isHidden, isWatched }) {
    this.topics = topics;
    this.isHidden = isHidden;
    if (!this.isOpen) return;
    this.listed = updateListed(this.listed, topics, isWatched);
    if (!isOn || this._isEmpty()) this.close();
    else this._draw();
  }

  /** Say whether it opens downward. An open one closes, as the line has gone elsewhere. */
  setTop(isTop) {
    this.close();
    this.panel.setTop(isTop);
  }

  /** Open it, on a topic. Without any topics it stays closed. */
  open(topicId) {
    if (this.isOpen || this.topics.length === 0) return;
    const { activeElement } = document;
    this.returnFocus = this.options.closeOther() ?? activeElement;
    this.isOpen = true;
    this.listed = this.topics;
    if (this.panel.isTop) this._makeRoom();
    this._draw();
    const id = topicItemId(topicId);
    this.panel.focus(this.panel.nodes.has(id) ? id : this.panel.items[0]?.id);
    this.options.onToggle(true);
  }

  /**
   * @param {object} [options]
   * @param {boolean} [options.restoreFocus] give the keyboard focus back to what had it before
   * @returns {Element|null} what had it before, if it was in here
   */
  close({ restoreFocus = true } = {}) {
    if (!this.isOpen) return null;
    this.isOpen = false;
    const before = this.panel.hasFocus() ? this.returnFocus : null;
    this.returnFocus = null;
    if (this.panel.hasFocus()) document.activeElement.blur();
    this.panel.hide();
    this.options.onToggle(false);
    this._tellSeen();
    this.listed = [];
    if (restoreFocus) this.options.giveFocusBack(before);
    return before;
  }

  /** `t`: as `b` for What's new. */
  toggleByKey(topicId) {
    if (!this.isOpen) this.open(topicId);
    else if (this.panel.hasFocus()) this.close();
    else {
      this.returnFocus = document.activeElement;
      this.panel.focus(this.panel.currentId ?? this.panel.items[0]?.id);
    }
  }

  // Internals

  /** End a list that opens downward above the status bar. */
  _limitHeight() {
    const { top, bottom } = this.options.getRoom();
    this.panel.el.style.maxHeight = `${Math.max(0, bottom - top)}px`;
  }

  /** On a profile the toolbar can be far down, below the header: scroll the page on then. */
  _makeRoom() {
    const { top, bottom } = this.options.getRoom();
    const missing = MIN_ROOM - (bottom - top);
    if (missing > 0) window.scrollBy({ top: missing, behavior: 'instant' });
    this._limitHeight();
  }

  _isEmpty() {
    return this.listed.every(({ topicId }) => this.isHidden(topicId));
  }

  _tellSeen() {
    this.options.onSeen(this.listed.map(({ topicId }) => topicId));
  }

  /** `options` are those of `BarPanel.draw`. */
  _draw(options) {
    if (this.isOpen) this.panel.draw(topicItems(this.listed, this.isHidden), options);
  }

  _onKeydown(event) {
    if (!this.isOpen || isUserTyping() || isModalOpen() || !this.panel.hasFocus()) return;
    const { panel, options } = this;
    const item = panel.itemOf(document.activeElement);
    const onPress = (action) => () => !event.repeat && action();
    pressPanelKey(event, {
      panel,
      rowKeys: ROW_KEYS,
      onAltW: options.onAltW,
      actions: {
        w: onPress(() => this._watch(item)),
        M: onPress(() => this._mute(item)),
        x: onPress(() => this._dismiss(item)),
        b: onPress(options.onOther),
        t: onPress(() => this.close()),
        Escape: () => this.close(),
      },
    });
  }

  _onClick(event) {
    const item = this.panel.itemOf(event.target);
    if (!item) return;
    const action = event.target.closest('[data-bar-action]')?.getAttribute('data-bar-action');
    if (action === 'watch') this._watch(item);
    else if (action) {
      // The second click of a double one would be on the next topic
      if (event.detail > 1) return;
      if (action === 'mute') this._mute(item);
      else this._dismiss(item);
    } else if (!event.target.closest('a')) this.panel.focus(item.id);
    else if (!isBrowserClick(event)) this.options.onFollow(event, item.topic);
  }

  /** The row stays where it is. */
  _watch(item) {
    if (!item) return;
    this.panel.anchorId = item.id;
    this.options.onWatch(item.topic);
  }

  _mute(item) {
    if (item && this.options.onMute(item.topic)) this._goOnFrom(item);
  }

  _dismiss(item) {
    if (!item) return;
    this.options.onDismiss(item.topic);
    this._goOnFrom(item);
  }

  /** The reader goes on to the row after one that is gone; without any it closes. */
  _goOnFrom(item) {
    this.panel.currentId = item.id;
    if (this._isEmpty()) this.close();
    else this._draw({ byReader: true });
  }
}
