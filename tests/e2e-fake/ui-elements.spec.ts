/**
 * The script's own UI on the home feed against the fake Bluesky: the toolbar with its filter box,
 * the feed's status bar (`#statusBar`; the global status bar is hidden on the feed by design) with
 * the preferences icon, and the selection styling on the posts of a known five-post world.
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';

const POSTS = 5;

test.use({ world: worldBuilder().withAccounts().withFeed(POSTS) });

test.describe('toolbar', () => {
  test('is visible with the filter box in it', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(feed.toolbar).toBeVisible();
    await expect(feed.toolbar.locator('#bsky-navigator-search')).toBeVisible();
  });

  test("a profile keeps its own, and Home's bars stay away, after leaving Home early", async ({
    page,
  }) => {
    await expect(page.locator('#statusBar')).toBeVisible();
    const post = page.locator('[data-testid^="feedItem-by-"]').first();
    await post.locator('a[href^="/profile/"]:not([href*="/post/"])').first().click();
    await expect(page).toHaveURL(/\/profile\/[^/]+$/);
    const toolbar = page.locator('#bsky-navigator-toolbar');
    await expect(toolbar).toHaveCount(1);
    await expect(toolbar).toBeVisible();
    const own = await toolbar.elementHandle();

    // Home tries a last time to place its bars 10 seconds after it opened
    await page.clock.runFor(11_000);
    expect(await own!.evaluate((el) => el.isConnected)).toBe(true);
    // Hidden ones count too: bsky.app keeps Home in the page
    await expect(toolbar).toHaveCount(1);
    await expect(page.locator('#statusBar')).toHaveCount(0);
  });
});

test.describe('status bar', () => {
  test("the feed's status bar is shown and the global one is hidden", async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(page.locator('#statusBar')).toBeVisible();
    await expect(feed.statusbar).toBeAttached();
    await expect(feed.statusbar).toBeHidden();
  });

  test('clicking the preferences icon opens the config modal', async ({ page }) => {
    const icon = page.locator('#statusBar #preferencesIndicator');
    await expect(icon).toBeVisible();
    await icon.click();
    await expect(page.locator('.config-modal')).toBeVisible();
  });
});

test.describe('post selection styling', () => {
  test('exactly one post, the first, is selected', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(feed.selectedPost).toHaveCount(1);
    await expect(feed.selectedPost).toBeVisible();
    await expect(feed.selectedPost).toContainText('(post 1)');
  });

  test('every post gets an item index, in feed order', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(feed.feedItems).toHaveCount(POSTS);
    await expect
      .poll(() =>
        feed.feedItems.evaluateAll((els) =>
          els.map((el) => el.getAttribute('data-bsky-navigator-item-index'))
        )
      )
      .toEqual([...Array(POSTS).keys()].map(String));
    await expect(feed.selectedPost).toHaveAttribute('data-bsky-navigator-item-index', '0');
  });
});
