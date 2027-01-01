// Where the topics bar is: last in the page's toolbar, if the settings say so and the page has one,
// or else in the status bar. The toolbar is removed and made again by page changes, by window widths
// and by bsky.app's own redraws, and the line with it: this puts it back at once, before the browser
// draws the page.

const TOOLBAR_ID = 'bsky-navigator-toolbar';

export class TopicsBarPlace {
  /**
   * @param {HTMLElement} el what moves: the line, and its list, which opens from it
   * @param {object} options
   * @param {(how: {isTop: boolean, isOther: boolean}) => void} options.onMoved called after each
   *   move. `isOther`: it has changed between the toolbar and the status bar
   */
  constructor(el, { onMoved }) {
    this.el = el;
    this.home = el.parentElement;
    this.onMoved = onMoved;
    this.isWanted = false;
    /** Whether it is in the toolbar. */
    this.isTop = false;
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
  }

  /** Say whether it goes to the top. */
  setWanted(isWanted) {
    if (isWanted !== this.isWanted) {
      this.isWanted = isWanted;
      if (isWanted) this.mutations.observe(document.body, { childList: true, subtree: true });
      else this.mutations.disconnect();
    }
    this._place();
  }

  // Internals

  /** The toolbar of the page shown, or null. This is asked for with every change of the page. */
  _findToolbar() {
    const toolbar = this.isWanted ? document.getElementById(TOOLBAR_ID) : null;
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
    const parent = toolbar ?? this.home;
    // The feed map can have been added after it
    if (el.parentElement === parent && (!toolbar || toolbar.lastElementChild === el)) return;
    const isTop = Boolean(toolbar);
    const isOther = isTop !== this.isTop;
    const focused = el.contains(document.activeElement) ? document.activeElement : null;
    this.isTop = isTop;
    parent.append(el);
    focused?.focus({ preventScroll: true });
    this.onMoved({ isTop, isOther });
  }
}
