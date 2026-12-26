/**
 * The full-page "Loading..." cover (#feedLoadingIndicator, src/main.js) against the fake Bluesky.
 *
 * The page's handler takes the cover away once it has loaded the posts. While the focus is in a
 * bsky.app dialog that handler stays off, so a dialog already open as the page loads must not
 * be left under the cover, where nobody can click it.
 */

import type { Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

test.use({ world: worldBuilder().withAccounts().withFeed(5) });

const cover = (page: Page) => page.locator('#feedLoadingIndicator');

test("a first visit signed out can close bsky.app's welcome dialog and sign in", async ({
  page,
}) => {
  // Added after the fixture's own script, which signs in and marks the dialog as seen
  await page.addInitScript(() => {
    localStorage.removeItem('BSKY_STORAGE');
    localStorage.removeItem('welcomeModalShown');
  });
  await page.reload();

  const close = page.getByRole('button', { name: 'Close welcome modal' });
  await expect(close).toBeVisible();
  await expect(cover(page)).toHaveCount(0);
  await close.click();
  await expect(close).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign in', exact: true }).first().click();
  await expect(page.locator('input[autocomplete="username"]')).toBeVisible();
});

test.describe('a link to the composer', () => {
  // The pointer is over a post once the composer closes
  test.use({ settings: { hoverToFocus: false } });

  test('shows it, and the feed once it closes', async ({ page }) => {
    // bsky.app's one-time "who can interact" tip takes the focus from the editor; mark it seen
    await page.evaluate(() =>
      localStorage.setItem('bsky_device\\threadgateNudged', JSON.stringify({ data: true }))
    );
    await page.goto('https://bsky.app/intent/compose?text=Hello');
    const composer = page.locator('[data-testid=composePostView]');
    await expect(composer.locator('.ProseMirror').first()).toBeFocused();
    await expect(cover(page)).toHaveCount(0);

    await composer.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: /^Discard/ }).click();
    await expect(composer).toHaveCount(0);
    const feed = new FeedPage(page);
    await expect.poll(selectedNumber(feed)).toBe(1);
    await page.keyboard.press('j');
    await expect.poll(selectedNumber(feed)).toBe(2);
  });
});
