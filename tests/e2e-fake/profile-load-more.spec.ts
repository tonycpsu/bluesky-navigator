/**
 * Loading more posts on profile pages (U, and moving to the last post). bsky.app's lists each
 * have a load-more sentinel and stay mounted when hidden: a profile's other tabs (Replies,
 * Media...) and the screen the profile was opened from. The script must trigger the sentinel
 * of the feed on screen, not the one bsky.app observed last (src/loadMoreSentinels.js).
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

// One followed account (orla.test) wrote every post: more than two of bsky.app's 30-post pages
const WORLD = worldBuilder().withAccounts(1).withFeed(75);
const PROFILE = '/profile/orla.test';

/** The number of feed posts on screen (the active tab's; hidden tabs' don't count). */
const shownCount = (page: Page) => () =>
  page.locator('[data-testid^="feedItem-by-"]').filter({ visible: true }).count();

/** Whether the sentinel U would trigger now is rendered (not in a hidden tab or screen). */
const sentinelRendered = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as Record<string, ((after?: Element) => unknown) | undefined>;
    const last = [...document.querySelectorAll('[data-testid^="feedItem-by-"]')]
      .filter((el) => (el as HTMLElement).offsetParent !== null)
      .pop();
    const target = w.__bskyNavGetLoadMoreTarget?.(last) as { sentinel: Element } | null;
    return !!target && target.sentinel.checkVisibility();
  });

/** Open the Replies tab and come back to Posts, as a reader looking around a profile would. */
async function visitRepliesTab(page: Page) {
  await page.getByRole('tab', { name: 'Replies' }).click();
  // The Replies tab's list has loaded its page (the same posts as the Posts tab's here)
  await expect(page.locator('[data-testid^="feedItem-by-"]')).toHaveCount(60);
  await page.getByRole('tab', { name: 'Posts' }).click();
  await expect.poll(shownCount(page)).toBe(30);
  // The script reloaded the Posts tab's items: the selection is there, not in the hidden tab
  await expect(page.locator('.item-selection-active')).toHaveCount(1);
  await expect(page.locator('.item-selection-active')).toBeVisible();
  await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached();
}

test.describe('U on a profile', () => {
  test.use({
    world: WORLD,
    startPath: PROFILE,
    // Only the script loads more: bsky.app's own infinite scroll would fetch pages by itself
    settings: { disableLoadMoreOnScroll: true },
  });

  test('loads the next page, and the one after', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached();
    await expect.poll(shownCount(page)).toBe(30);
    await feed.pressKey('Shift+U');
    await expect.poll(shownCount(page)).toBe(60);
    await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached({ timeout: 10_000 });
    await feed.pressKey('Shift+U');
    await expect.poll(shownCount(page)).toBe(75);
  });

  // The Replies tab stays mounted (hidden) and observes a new sentinel as it is hidden, so the
  // sentinel observed last was the hidden tab's: U loaded more replies nobody could see.
  test('loads the Posts tab after visiting the Replies tab', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached();
    await expect.poll(shownCount(page)).toBe(30);
    await visitRepliesTab(page);
    expect(await sentinelRendered(page)).toBe(true);
    await feed.pressKey('Shift+U');
    await expect.poll(shownCount(page)).toBe(60);
  });
});

test.describe('U on a profile opened from the home feed', () => {
  test.use({ world: WORLD, settings: { disableLoadMoreOnScroll: true } });

  // The home feed stays mounted behind the profile, with its own sentinel
  test("loads the profile's next page", async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached();
    await expect.poll(shownCount(page)).toBe(30);
    await page.locator(`a[href="${PROFILE}"]`).first().click();
    await expect(page).toHaveURL(new RegExp(`${PROFILE}$`));
    await expect.poll(shownCount(page)).toBe(30);
    await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached();
    await feed.pressKey('Shift+U');
    await expect.poll(shownCount(page)).toBe(60);
  });
});

test.describe('moving to the last post of a profile', () => {
  test.use({ world: WORLD, startPath: PROFILE });

  // With load-on-scroll on, bsky.app's own infinite scroll also loads as the end comes into
  // view; this checks that moving to the end of a profile reaches more posts either way
  test('loads the next page after visiting the Replies tab', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached();
    await expect.poll(shownCount(page)).toBe(30);
    await visitRepliesTab(page);
    await expect.poll(selectedNumber(feed)).not.toBeNull();
    // G: to the last post, which the footer observer sees scroll into view
    // (again if the tab switch's reload moved the selection back to the top meanwhile)
    await expect(async () => {
      await feed.pressKey('Shift+G');
      expect(await selectedNumber(feed)()).toBe(30);
    }).toPass();
    await expect.poll(shownCount(page), { timeout: 10_000 }).toBeGreaterThan(30);
  });
});
