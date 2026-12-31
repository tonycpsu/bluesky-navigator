// The post open below a row of the notification bar's panel: the start of it that the row has,
// then the whole post as the replies sidecar shows it, or why it can't be shown.

import { refreshWatchButtons } from '../watch/watchButton.js';
import { openPostHtml } from './barHtml.js';
import { parse } from './BarPanel.js';

export const GONE_NOTE = 'This post is no longer available';
export const FAILED_NOTE = "Couldn't load this post";

/** Fill an element with a post as `renderPostHtml` gives it. */
export function showRenderedPost(el, html) {
  el.innerHTML = html;
  // The page can have a copy of the same post, with the same ids
  el.querySelectorAll('[id]').forEach((withId) => withId.removeAttribute('id'));
  refreshWatchButtons(el);
}

export class OpenPost {
  /**
   * @param {object} item as `barItems` gives it, of a row
   * @param {() => void} onResized called when an image has loaded, which can make it higher
   */
  constructor({ id, row }, onResized) {
    /** Changes as its row moves to another group. */
    this.id = id;
    /** Settled once the post shows, or why it can't be. */
    this.loaded = null;
    this.el = parse(openPostHtml(row));
    this.body = this.el.querySelector('.bsky-nav-bar-post-body');
    this.link = this.el.querySelector('.bsky-nav-bar-post-open');
    // These events don't bubble
    this.body.addEventListener('load', onResized, true);
  }

  /** @param {string} html the whole post */
  showPost(html) {
    showRenderedPost(this.body, html);
  }

  showGone() {
    this.body.querySelector('.bsky-nav-bar-post-start').remove();
    this.link.hidden = true;
    this._note(GONE_NOTE);
  }

  /** The start of the post and the link stay. */
  showFailed() {
    this._note(FAILED_NOTE);
  }

  _note(text) {
    this.body.querySelector('.bsky-nav-bar-post-note').textContent = text;
  }
}
