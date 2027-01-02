// Where the topics bar is, by the settings: in the status bar, last in the page's toolbar, or at the
// top of the page.
//
// - The toolbar is removed and made again by page changes, by window widths and by bsky.app's own
//   redraws, and the line with it: this puts it back at once, before the browser draws the page.
//   Pages without a toolbar have the line in the status bar.
// - At the top of the page it is fixed to the window's top edge, but still an element of the status
//   bar, whose edges and place among bsky.app's elements it has (style.css). So no page change moves
//   it. Its height is published for all that then begins below it.

import { BAR_CHANGED_EVENT } from '../components/followCenterColumn.js';
import constants from '../constants.js';

const TOOLBAR_ID = 'bsky-navigator-toolbar';
export const PAGE_TOP_CLASS = 'bsky-nav-topics-place-page';
/** The height of the line at the top of the page, or 0 without one there. */
const PAGE_TOP_VAR = '--bsky-nav-page-top';

/** How much of the window's top the line covers, in px, while it is at the top of the page. */
export function pageTopHeight() {
  return parseFloat(document.documentElement.style.getPropertyValue(PAGE_TOP_VAR)) || 0;
}

/**
 * Make a change that moves the page's content, and scroll by as much, so that it stays under the
 * reader's eyes. A page at its top moves. The browser's own way of doing this works only at times, and
 * must not do it as well.
 * @param {() => void} change
 */
function keepPostsInPlace(change) {
  const main = document.querySelector(constants.MAIN_SELECTOR);
  if (!main || window.scrollY === 0) {
    change();
    return;
  }
  const { style } = document.documentElement;
  const before = main.getBoundingClientRect().top;
  style.overflowAnchor = 'none';
  change();
  const top = main.getBoundingClientRect().top - before;
  window.scrollBy({ top, behavior: 'instant' });
  window.requestAnimationFrame(() => style.removeProperty('overflow-anchor'));
}

/**
 * The place a setting stands for.
 * @param {string} position the value of `topicsBarPosition`
 * @returns {'toolbar'|'page'|'bar'}
 */
export function topicsPlaceOf(position) {
  if (position === 'Top toolbar') return 'toolbar';
  return position === 'Top of page' ? 'page' : 'bar';
}

export class TopicsBarPlace {
  /**
   * @param {HTMLElement} el what moves: the line, and its list, which opens from it. It is in the
   *   status bar's summary
   * @param {object} options
   * @param {(how: {isTop: boolean, isOther: boolean}) => void} options.onMoved called after each
   *   move. `isTop`: the list has to open downward. `isOther`: it has changed between the three places
   */
  constructor(el, { onMoved }) {
    this.el = el;
    this.home = el.parentElement;
    this.onMoved = onMoved;
    this.wanted = 'bar';
    /** Where it is. */
    this.place = 'bar';
    // The toolbar that is watched, and whether it is drawn: bsky.app hides the page it leaves
    this.toolbar = null;
    this.isDrawn = false;
    this.mutations = new window.MutationObserver(() => this._place());
    this.sizes = new window.ResizeObserver((entries) => {
      const isDrawn = entries.at(-1).contentRect.width > 0;
      if (isDrawn === this.isDrawn) return;
      this.isDrawn = isDrawn;
      // Not in an observer's callback: a resize caused there is an error in the page
      window.requestAnimationFrame(() => this._place());
    });
    // The line comes and goes with its topics, and is higher in narrow windows
    new window.ResizeObserver(() => this._publishHeight()).observe(el);
  }

  /** @param {'toolbar'|'page'|'bar'} wanted where it goes, if the page has that */
  setWanted(wanted) {
    if (wanted !== this.wanted) {
      this.wanted = wanted;
      if (wanted === 'toolbar') {
        this.mutations.observe(document.body, { childList: true, subtree: true });
      } else this.mutations.disconnect();
    }
    this._place();
  }

  // Internals

  /** The toolbar of the page shown, or null. This is asked for with every change of the page. */
  _findToolbar() {
    const toolbar = this.wanted === 'toolbar' ? document.getElementById(TOOLBAR_ID) : null;
    if (toolbar !== this.toolbar) {
      this.sizes.disconnect();
      this.toolbar = toolbar;
      this.isDrawn = Boolean(toolbar);
      if (toolbar) this.sizes.observe(toolbar);
    }
    return this.isDrawn ? toolbar : null;
  }

  _place() {
    const { el } = this;
    const toolbar = this._findToolbar();
    const isPage = this.wanted === 'page';
    const parent = toolbar ?? (isPage ? this.home.parentElement : this.home);
    // The feed map can have been added after it
    if (el.parentElement === parent && (!toolbar || toolbar.lastElementChild === el)) return;
    const place = toolbar ? 'toolbar' : isPage ? 'page' : 'bar';
    const isOther = place !== this.place;
    const focused = el.contains(document.activeElement) ? document.activeElement : null;
    this.place = place;
    parent.append(el);
    el.classList.toggle(PAGE_TOP_CLASS, isPage);
    this._publishHeight();
    focused?.focus({ preventScroll: true });
    this.onMoved({ isTop: place !== 'bar', isOther });
  }

  _publishHeight() {
    const height = this.place === 'page' ? this.el.getBoundingClientRect().height : 0;
    if (height === pageTopHeight()) return;
    keepPostsInPlace(() => document.documentElement.style.setProperty(PAGE_TOP_VAR, `${height}px`));
    document.dispatchEvent(
      new window.CustomEvent(BAR_CHANGED_EVENT, { detail: { isMoved: true } })
    );
  }
}
