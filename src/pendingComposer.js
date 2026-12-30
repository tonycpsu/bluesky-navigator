// A reply or quote asked for on a post the script rendered: the post's own page opens bsky.app's
// dialog for it once the post has loaded (PostItemHandler.consumePendingComposer).

// Reply the user asked for on another post's page (`r` on a sidecar reply), until it opens
export const PENDING_REPLY_KEY = 'bsky-nav-pending-reply';
// The same for a quote (Quote post in a footer's repost menu, which `p` on a sidecar reply opens)
export const PENDING_QUOTE_KEY = 'bsky-nav-pending-quote';
export const PENDING_REPLY_TTL_MS = 10000;

/**
 * Have a post's page open the reply or quote dialog, if it is opened soon.
 * @param {'reply'|'quote'} kind
 * @param {string} postId
 */
export function rememberPendingComposer(kind, postId) {
  try {
    window.sessionStorage.setItem(
      kind === 'quote' ? PENDING_QUOTE_KEY : PENDING_REPLY_KEY,
      JSON.stringify({ postId, expiresAt: Date.now() + PENDING_REPLY_TTL_MS })
    );
  } catch {
    // Storage unavailable: still navigate, the dialog just won't open itself
  }
}

/**
 * The link to its own page of a post the script rendered, and the post's id.
 * @param {HTMLElement} post
 * @returns {{link: HTMLAnchorElement, path: string, postId: string|undefined}|null}
 */
export function renderedPostLink(post) {
  const link = post.querySelector('.sidecar-post-timestamp a');
  if (!link) return null;
  const path = new URL(link.href, window.location.href).pathname;
  return { link, path, postId: path.split('/')[4] };
}

/**
 * Open a rendered post's page with the reply or quote dialog, from a page without a handler.
 * @param {'reply'|'quote'} kind
 * @param {HTMLElement} post
 * @returns {boolean} False, doing nothing, when the post has no link
 */
export function composeOnPostPage(kind, post) {
  const found = renderedPostLink(post);
  if (!found?.postId) return false;
  rememberPendingComposer(kind, found.postId);
  found.link.click();
  return true;
}
