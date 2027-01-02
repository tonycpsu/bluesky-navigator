// The second line of the topics bar: the posts of the topic shown above it, one after the other. It
// stays empty while there are none, and keeps its height then. It is hidden, and goes on, where the
// settings have the posts beside the feed only.

import { iconSvg } from './barHtml.js';
import { PositionMarks } from './PositionMarks.js';
import { RollingLine, addNode } from './RollingLine.js';

/** For what a post is to the others, by its label (topicPicks.js): a flag, a quote and a page. */
const LABEL_ICONS = {
  Source: iconSvg('M5 22V4M5 4h13l-3 4.5 3 4.5H5'),
  'Most quoted': iconSvg('M10 7H4v6h6zM10 13c0 3-2 4-4 4.5M20 7h-6v6h6zM20 13c0 3-2 4-4 4.5'),
  'Shared article': iconSvg('M4 3h16v18H4zM8 8h8M8 12h8M8 16h5'),
};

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
    this.marks = new PositionMarks(el, 'dots');
    /** How many posts a topic can have here, for the room of the marks. */
    this.most = 0;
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

  /** Which post it is, as for `PositionMarks.show`. */
  get position() {
    const { posts, post, most } = this;
    return { count: posts.length, at: posts.indexOf(post), room: most };
  }

  /** Whether the last post was shown for its time, or there is none. */
  get isOver() {
    return !this.post || (this.post === this.posts.at(-1) && this.line.isOver);
  }

  /**
   * @param {number} most how many posts of a topic are shown at most; 0 hides the line
   * @param {boolean} [isDrawn] false hides it too, but goes through them (TopicPostPreview.js)
   */
  setMost(most, isDrawn = true) {
    this.el.hidden = most === 0 || !isDrawn;
    this.most = most;
    this._mark();
  }

  /**
   * Begin with the posts of a topic.
   * @param {object[]} posts as from `TopicPosts`
   * @param {object} [options] as of `RollingLine.show`, and `isFromEnd`: begin with the last one
   */
  start(posts, options) {
    this.posts = posts;
    this._show(options?.isFromEnd ? posts.at(-1) : posts[0], options);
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
      this._mark();
    } else this._show(posts[Math.max(0, at)] ?? posts.at(-1));
  }

  /**
   * Go to the next post, or the one before.
   * @param {number} by 1 or -1
   * @returns {boolean} false if there is none
   */
  step(by) {
    const post = this.post && this.posts[this.posts.indexOf(this.post) + by];
    if (!post) return false;
    this._show(post, { isAsked: true, by });
    return true;
  }

  clear() {
    this.posts = [];
    this._show(undefined);
  }

  // Internals

  _content() {
    const { label, author, text } = this.post;
    return {
      name: text ? `${author}:` : author,
      mark: label && `${label} ·`,
      markIcon: LABEL_ICONS[label],
      text,
    };
  }

  _mark() {
    this.marks.show(this.position);
  }

  _show(post, options) {
    if (!post && !this.post) return;
    this.post = post ?? null;
    this._mark();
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
