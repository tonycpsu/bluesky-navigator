/**
 * The script's own UI on the home feed against the fake Bluesky: the toolbar with its filter box,
 * the status bar with the preferences icon, and the selection styling on the posts of a known five-post world.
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

  test("a profile keeps its own, and Home's stays away, after leaving Home early", async ({
    page,
  }) => {
    await expect(new FeedPage(page).toolbar).toBeVisible();
    const post = page.locator('[data-testid^="feedItem-by-"]').first();
    await post.locator('a[href^="/profile/"]:not([href*="/post/"])').first().click();
    await expect(page).toHaveURL(/\/profile\/[^/]+$/);
    const toolbar = page.locator('#bsky-navigator-toolbar');
    await expect(toolbar).toHaveCount(1);
    await expect(toolbar).toBeVisible();
    const own = await toolbar.elementHandle();

    // Home tries a last time to place its toolbar 10 seconds after it opened
    await page.clock.runFor(11_000);
    expect(await own!.evaluate((el) => el.isConnected)).toBe(true);
    // Hidden ones count too: bsky.app keeps Home in the page
    await expect(toolbar).toHaveCount(1);
    await expect(new FeedPage(page).statusbar).toHaveCount(1);
  });
});

test("a profile's toolbar survives a window as narrow as a phone", async ({ page }) => {
  await expect(new FeedPage(page).toolbar).toBeVisible();
  const post = page.locator('[data-testid^="feedItem-by-"]').first();
  await post.locator('a[href^="/profile/"]:not([href*="/post/"])').first().click();
  await expect(page).toHaveURL(/\/profile\/[^/]+$/);
  const toolbar = page.locator('#bsky-navigator-toolbar');
  for (const width of [1280, 390, 1280]) {
    await page.setViewportSize({ width, height: 720 });
    await expect(toolbar).toHaveCount(1);
    await expect(toolbar).toBeVisible();
  }
  // Nor does Home's come back beside it
  await page.clock.runFor(11_000);
  await expect(toolbar).toHaveCount(1);
});

test.describe('status bar', () => {
  test('is visible, with the post counts in the toolbar', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(feed.statusbar).toBeVisible();
    await expect(page.locator('#bsky-navigator-toolbar #itemCountStats')).toContainText(
      `1/${POSTS}`
    );
  });

  test('clicking the preferences icon opens the config modal', async ({ page }) => {
    const icon = new FeedPage(page).statusbar.locator('#globalPreferencesIndicator');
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
