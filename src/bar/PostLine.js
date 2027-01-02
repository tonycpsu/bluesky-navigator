// The second line of the topics bar: the posts of the topic shown above it, one after the other. It
// stays empty while there are none, and keeps its height then.

import { RollingLine, addNode } from './RollingLine.js';

export const POST_LINK_CLASS = 'bsky-nav-bar-topic-post';

export class PostLine {
  /**
   * @param {HTMLElement} el
   * @param {object} options
   * @param {() => void} options.onOver called once `isOver` may have become true
   * @param {() => void} options.onChange called after another post, or none, has come
   * @param {() => void} options.onFocusLost called before the link goes with the focus in it
   * @param {object} options.timers
   */
  constructor(el, { onOver, onChange, onFocusLost, timers }) {
    this.el = el;
    this.onOver = onOver;
    this.onChange = onChange;
    this.onFocusLost = onFocusLost;
    this.posts = [];
    /** The post shown, or null. */
    this.post = null;
    // HoverPost.js finds the post by these attributes, as in What's new
    this.row = addNode('div', 'bsky-nav-bar-topic-post-row', el);
    this.link = addNode('a', POST_LINK_CLASS, this.row);
    this.link.setAttribute('data-bar-focus', '');
    this.link.hidden = true;
    // A click leaves the focus where it was: in the line it would hold the post
    this.row.addEventListener('mousedown', (event) => {
      if (event.button === 0) event.preventDefault();
    });
    this.line = new RollingLine(this.link, {
      onOver: () => this._goOn(),
      isMarkFirst: true,
      timers,
    });
  }

  /** What HoverPost.js shows for the post, or undefined. */
  get item() {
    const { post } = this;
    if (!post) return undefined;
    return { id: post.uri, row: { uri: post.uri }, group: { kind: 'topic-post' } };
  }

  /** Whether the last post was shown for its time, or there is none. */
  get isOver() {
    return !this.post || (this.post === this.posts.at(-1) && this.line.isOver);
  }

  setHidden(isHidden) {
    this.el.hidden = isHidden;
  }

  /**
   * Begin with the posts of a topic.
   * @param {object[]} posts as from `TopicPosts`
   * @param {object} [options] as of `RollingLine.show`
   */
  start(posts, options) {
    this.posts = posts;
    this._show(posts[0], options);
  }

  /** Take in what has changed in the posts of the same topic. The one shown stays if it can. */
  update(posts) {
    const at = this.posts.indexOf(this.post);
    const isSame = (post) => post.uri === this.post?.uri;
    this.posts = posts;
    const post = posts.find(isSame);
    if (post) {
      this.post = post;
      this.line.refresh(this._content());
    } else this._show(posts[Math.max(0, at)] ?? posts.at(-1));
  }

  /**
   * Go to the next post, or the one before, around the ends.
   * @param {number} by 1 or -1
   * @returns {boolean} false if there is no other
   */
  step(by) {
    const { posts } = this;
    if (!this.post || posts.length < 2) return false;
    const at = posts.indexOf(this.post) + by;
    this._show(posts.at(at % posts.length), { isAsked: true, by });
    return true;
  }

  clear() {
    this.posts = [];
    this._show(undefined);
  }

  // Internals

  _content() {
    const { label, author, text } = this.post;
    return { name: text ? `${author}:` : author, mark: label && `${label} ·`, text };
  }

  _show(post, options) {
    if (!post && !this.post) return;
    this.post = post ?? null;
    if (post) {
      this.link.hidden = false;
      this.link.href = post.href;
      this.row.setAttribute('data-bar-key', post.uri);
      this.line.show(this._content(), options);
    } else {
      if (this.link.contains(document.activeElement)) this.onFocusLost();
      this.line.clear();
      this.link.hidden = true;
      this.row.removeAttribute('data-bar-key');
    }
    this.onChange();
  }

  _goOn() {
    const next = this.posts[this.posts.indexOf(this.post) + 1];
    if (next) this._show(next);
    else this.onOver();
  }
}
