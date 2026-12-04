/**
 * Alt+key shortcuts to bsky.app's sections (src/handlers/Handler.js: each clicks the matching
 * link in bsky.app's side nav) against the fake Bluesky.
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';

test.use({ world: worldBuilder().withAccounts().withFeed(5) });

test.describe('global navigation shortcuts', () => {
  test('Alt+N opens Notifications', async ({ page }) => {
    await new FeedPage(page).pressKey('Alt+n');
    await expect(page).toHaveURL(/\/notifications$/);
    await expect(page.locator('[data-testid="notificationsScreen"]')).toBeVisible();
  });

  test('Alt+H goes back Home from Notifications', async ({ page }) => {
    const feed = new FeedPage(page);
    await feed.pressKey('Alt+n');
    await expect(page).toHaveURL(/\/notifications$/);
    await feed.pressKey('Alt+h');
    await expect(page).toHaveURL(/^https:\/\/bsky\.app\/?$/);
    await expect(feed.feedItems.first()).toBeVisible();
  });

  // Explore and Feeds call bsky.app APIs the fake doesn't serve (suggestions, popular feeds), so
  // these check the link the script clicks and keep bsky.app from following it.
  for (const [key, label, href] of [
    ['Alt+e', 'Explore', '/search'],
    ['Alt+f', 'Feeds', '/feeds'],
    ['Alt+,', 'Settings', '/settings'],
  ]) {
    // Bug: on the feed, FeedItemHandler.handleInput treats any key "," as refresh (loadItems)
    // without checking Alt, so Alt+, never reaches Handler's Alt+Comma (Settings). On a Mac,
    // Option+, reports key "≤" and slips past; with key "," (Windows, Linux) it refreshes.
    (key === 'Alt+,' ? test.fixme : test)(
      `${key} clicks bsky.app's ${label} link`,
      async ({ page }) => {
        await page.evaluate(() => {
          const clicked: string[] = [];
          (window as unknown as { __clicked: string[] }).__clicked = clicked;
          document.addEventListener(
            'click',
            (event) => {
              const link = (event.target as Element).closest?.('nav a[aria-label]');
              if (!link) return;
              clicked.push(`${link.getAttribute('aria-label')} ${link.getAttribute('href')}`);
              event.preventDefault();
              event.stopImmediatePropagation();
            },
            true
          );
        });
        await expect(page.locator(`nav a[aria-label="${label}"]`).first()).toBeAttached();
        await new FeedPage(page).pressKey(key);
        await expect
          .poll(() => page.evaluate(() => (window as unknown as { __clicked: string[] }).__clicked))
          .toEqual([`${label} ${href}`]);
      }
    );
  }
});
