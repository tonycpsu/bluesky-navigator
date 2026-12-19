/**
 * The replies sidecar steps aside while bsky.app's media lightbox is open, however the lightbox
 * was opened (`m`, or a click on a post's image), and comes back when it closes (Escape, its
 * close button, or a click on its backdrop).
 */

import type { Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const REPLIES = 3;

// The first feed post has an image and the replies the sidecar shows
const world = worldBuilder()
  .withAccounts()
  .withFeed(4)
  .withReplies(0, REPLIES)
  .withImage(0, 'garden-tomatoes');

// Clicks move Playwright's mouse over posts; hover-to-focus would move the selection
test.use({ world, settings: { showReplySidecar: true, hoverToFocus: false } });

const lightbox = (page: Page) => page.locator('[role="dialog"][aria-modal="true"]');
const panel = (page: Page) => page.locator('#fixed-sidecar-panel');

/** Is the fixed sidecar panel on screen? `t` hides it by dropping its `visible` class (it fades
 * out to opacity 0, which Playwright still counts as visible); media hides it with display: none. */
const panelShown = (page: Page) => () =>
  panel(page).evaluate(
    (el) => el.classList.contains('visible') && getComputedStyle(el).display !== 'none'
  );

/** Wait for the first post to be selected with its replies in the fixed sidecar. */
async function sidecarReady(page: Page) {
  const feed = new FeedPage(page);
  await expect.poll(selectedNumber(feed)).toBe(1);
  await expect.poll(panelShown(page)).toBe(true);
  await expect(panel(page).locator('.sidecar-post')).toHaveCount(REPLIES);
  return feed;
}

const thumbnail = (feed: FeedPage) => feed.selectedPost.locator("img[src*='feed_thumbnail']");

const closers: Record<string, (page: Page) => Promise<void>> = {
  Escape: (page) => page.keyboard.press('Escape'),
  'the close button': (page) =>
    lightbox(page).getByRole('button', { name: 'Close image viewer' }).click(),
  'a click on the backdrop': (page) => page.mouse.click(10, 10),
};

test.describe('the fixed sidecar while the media lightbox is open', () => {
  for (const [how, close] of Object.entries(closers)) {
    test(`clicking a post's image hides it, ${how} brings it back`, async ({ page }) => {
      const feed = await sidecarReady(page);
      await thumbnail(feed).click();
      await expect(lightbox(page)).toBeVisible();
      await expect.poll(panelShown(page)).toBe(false);

      await close(page);
      await expect(lightbox(page)).toHaveCount(0);
      await expect.poll(panelShown(page)).toBe(true);
      await expect(panel(page).locator('.sidecar-post')).toHaveCount(REPLIES);
      await expect.poll(selectedNumber(feed)).toBe(1);
    });

    test(`m hides it, ${how} brings it back`, async ({ page }) => {
      const feed = await sidecarReady(page);
      await feed.pressKey('m');
      await expect(lightbox(page)).toBeVisible();
      await expect.poll(panelShown(page)).toBe(false);

      await close(page);
      await expect(lightbox(page)).toHaveCount(0);
      await expect.poll(panelShown(page)).toBe(true);
      await expect.poll(selectedNumber(feed)).toBe(1);
    });
  }

  test('a click inside the open lightbox that leaves it open keeps the sidecar hidden', async ({
    page,
  }) => {
    const feed = await sidecarReady(page);
    await feed.pressKey('m');
    await expect(lightbox(page)).toBeVisible();
    await expect.poll(panelShown(page)).toBe(false);

    // Its options button opens a menu and leaves the lightbox open (the menu hides the rest
    // of the page from the accessibility tree, so find the lightbox by CSS, not by role)
    const viewer = page.locator('[role="dialog"][aria-label="Image viewer"]');
    await viewer.locator('button[aria-label="Image options"]').click();
    await expect(page.getByRole('menuitem').first()).toBeVisible();
    await expect(viewer).toBeVisible();
    await expect.poll(panelShown(page)).toBe(false);

    // Escape closes the menu and the lightbox with it
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect.poll(panelShown(page)).toBe(true);
  });

  for (const open of ['m', 'a click'] as const) {
    test(`a sidecar hidden with t stays hidden after ${open} opens the lightbox and it closes`, async ({
      page,
    }) => {
      const feed = await sidecarReady(page);
      await feed.pressKey('t');
      await expect.poll(panelShown(page)).toBe(false);

      if (open === 'm') await feed.pressKey('m');
      else await thumbnail(feed).click();
      await expect(lightbox(page)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(lightbox(page)).toHaveCount(0);
      await page.waitForTimeout(300);
      await expect.poll(panelShown(page)).toBe(false);

      // ...and t still brings it back
      await feed.pressKey('t');
      await expect.poll(panelShown(page)).toBe(true);
    });
  }
});

test.describe('the inline sidecar while the media lightbox is open', () => {
  test.use({ settings: { showReplySidecar: true, hoverToFocus: false, fixedSidecar: 'Inline' } });

  test("clicking a post's image hides it, Escape brings it back", async ({ page }) => {
    const feed = new FeedPage(page);
    await expect.poll(selectedNumber(feed)).toBe(1);
    const sidecar = page.locator('.sidecar-replies').filter({ visible: true });
    await expect(sidecar).toHaveCount(1);
    await expect(sidecar.locator('.sidecar-post')).toHaveCount(REPLIES);

    await thumbnail(feed).click();
    await expect(lightbox(page)).toBeVisible();
    await expect(sidecar).toHaveCount(0);

    await page.keyboard.press('Escape');
    await expect(lightbox(page)).toHaveCount(0);
    await expect(sidecar).toHaveCount(1);
    await expect.poll(selectedNumber(feed)).toBe(1);
  });
});
