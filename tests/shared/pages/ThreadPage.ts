import { Locator, Page } from '@playwright/test';

/**
 * ThreadPage - the script's unrolled threads and the fixed replies sidecar panel.
 */
export class ThreadPage {
  readonly page: Page;

  /** The posts folded into an unrolled thread (all but the first). */
  readonly unrolledPosts: Locator;
  /** The feed item that holds an unrolled thread. */
  readonly unrolledItem: Locator;
  /** The rendered root of a thread unrolled from a later post (the root is not in the feed). */
  readonly proactiveRoot: Locator;
  readonly panel: Locator;
  readonly replies: Locator;
  readonly focusedReply: Locator;

  constructor(page: Page) {
    this.page = page;
    this.unrolledPosts = page.locator('.unrolled-reply');
    this.unrolledItem = page.locator('.item:has(.unrolled-replies)');
    this.proactiveRoot = page.locator('.proactive-unroll-root');
    this.panel = page.locator('#fixed-sidecar-panel');
    this.replies = this.panel.locator('.sidecar-post');
    this.focusedReply = this.panel.locator('.sidecar-post.reply-selection-active');
  }

  /** Every visible occurrence of text (the script hides the feed's duplicate of an unrolled post). */
  visibleText(text: string): Locator {
    return this.page.getByText(text).filter({ visible: true });
  }
}
