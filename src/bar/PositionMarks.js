// Where the reader is in a line of the topics bar: a mark for each of what it goes through, the current
// one standing out. It sits still beside what rolls. In narrow windows the topics have none, as the
// text needs the room (style.css). Only to be seen: nothing to press, and hidden from screen readers.

import { addNode } from './RollingLine.js';

export class PositionMarks {
  /**
   * @param {HTMLElement} parent
   * @param {'bars'|'dots'} look
   */
  constructor(parent, look) {
    this.el = addNode('span', `bsky-nav-bar-marks bsky-nav-bar-marks-${look}`, parent);
    this.el.setAttribute('aria-hidden', 'true');
    this.list = addNode('span', 'bsky-nav-bar-marks-list', this.el);
    this.el.hidden = true;
  }

  /**
   * @param {object} options
   * @param {number} options.count how many there are. None or one has no marks
   * @param {number} options.at the current one, from 0
   * @param {number} [options.room] for how many to keep the room, if there can be more at other times
   */
  show({ count, at, room = count }) {
    this.el.hidden = room < 2;
    const { list } = this;
    const shown = count < 2 ? 0 : count;
    while (list.children.length > shown) list.lastElementChild.remove();
    while (list.children.length < shown) addNode('i', 'bsky-nav-bar-mark', list);
    [...list.children].forEach((mark, i) => mark.toggleAttribute('data-current', i === at));
    this.el.style.setProperty('--bsky-nav-marks-room', String(room));
  }
}
