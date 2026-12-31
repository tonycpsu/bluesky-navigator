// The buttons of the status bar's taskbar, one for each group with news: their elements
// and how many there is room for. What a press does is in NotificationBar.js.

import { moreTasksHtml, taskHtml } from './barHtml.js';
import { fitCount, taskGroups } from './barModel.js';
import { parse, update } from './BarPanel.js';

/** For all the buttons, "+2" too. */
export const TASK_SELECTOR = '.bsky-nav-bar-task';

const ATTRS = ['title', 'aria-label', 'aria-current'];

/** Bring a button up to date. It stays the same element, as it can be pressed or have the focus. */
function updateButton(el, fresh) {
  update(el, fresh);
  for (const name of ATTRS) {
    const value = fresh.getAttribute(name);
    if (value === null) el.removeAttribute(name);
    else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }
}

export class TaskButtons {
  /**
   * @param {HTMLElement} el the section of the bar's row for them, hidden while there are none
   * @param {object} options
   * @param {(key: string) => void} options.onPress called with the key of the button's group
   * @param {(key: string) => void} options.onMore "+2" was pressed; called with the key of the first
   *   group without a button. That is the trending line only if there is no thread or topic
   * @param {() => void} options.onFocusLost called when the button with the focus is gone
   */
  constructor(el, { onPress, onMore, onFocusLost }) {
    this.el = el;
    this.onFocusLost = onFocusLost;
    /** The groups with news, in the order of their buttons, also those there is no room for. */
    this.groups = [];
    this.currentKey = null;
    /** The element and markup of each button by its group's key; that of "+2" is under ''. */
    this.nodes = new Map();
    el.addEventListener('click', (event) => {
      const button = event.target.closest(TASK_SELECTOR);
      if (!button) return;
      const key = button.getAttribute('data-bar-task');
      if (key !== null) onPress(key);
      else onMore(this._firstWithoutButton().key);
    });
    // Their number doesn't change the size of `el`, so this doesn't call itself
    new window.ResizeObserver(() => this._fit()).observe(el);
  }

  /**
   * Show a button for each group with unread items, as far as there is room.
   * @param {object[]} groups Group[]
   * @param {string|null} currentKey the key of the group the reader is in, whose button is pressed in
   */
  draw(groups, currentKey) {
    this.groups = taskGroups(
      groups,
      this.groups.map((group) => group.key)
    );
    this.currentKey = currentKey;
    this._fit();
  }

  /** @param {string} name one of the `barButtonStyle` setting; style.css has them by this attribute */
  setStyle(name) {
    this.el.setAttribute('data-button-style', name);
  }

  /** Order the buttons anew at the next `draw`, by what is newest, unless one has the focus. */
  forgetOrder() {
    if (!this.el.contains(document.activeElement)) this.groups = [];
  }

  /** Take all buttons away. */
  clear() {
    this.draw([], null);
  }

  // Internals

  _firstWithoutButton() {
    const rest = this.groups.filter((group) => !this.nodes.has(group.key));
    return rest.find((group) => group.kind !== 'trending') ?? rest[0];
  }

  _fit() {
    const { el, groups, currentKey } = this;
    const hadFocus = el.contains(document.activeElement);
    // It has no width while hidden
    el.hidden = groups.length === 0;
    const count = fitCount(groups.length, el.getBoundingClientRect().width);
    const buttons = groups.slice(0, count).map((group) => ({
      key: group.key,
      html: taskHtml(group, { isCurrent: group.key === currentKey }),
    }));
    const rest = groups.length - count;
    if (rest > 0) buttons.push({ key: '', html: moreTasksHtml(rest) });
    this._sync(buttons);
    if (hadFocus && !el.contains(document.activeElement)) this.onFocusLost();
  }

  /** Bring the elements in line. Those that stay aren't moved, which would take their focus. */
  _sync(buttons) {
    const keys = new Set(buttons.map((button) => button.key));
    for (const [key, node] of this.nodes) {
      if (keys.has(key)) continue;
      node.el.remove();
      this.nodes.delete(key);
    }
    let next = this.el.firstElementChild;
    for (const { key, html } of buttons) {
      let node = this.nodes.get(key);
      if (!node) {
        node = { el: parse(html), html };
        this.nodes.set(key, node);
      } else if (node.html !== html) {
        updateButton(node.el, parse(html));
        node.html = html;
      }
      if (node.el === next) next = next.nextElementSibling;
      else this.el.insertBefore(node.el, next);
    }
  }
}
