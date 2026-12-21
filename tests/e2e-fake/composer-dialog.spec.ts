/**
 * bsky.app's composer dialog over the home feed, against the fake Bluesky: clicks inside the
 * dialog must not reach the feed behind it.
 *
 * A click on the dialog's padding (or a toolbar button) takes the focus from the editor to the
 * dialog. That focus change used to hand the page back to the feed's handler while the dialog
 * was still open, which scrolled the feed behind it back to the selected post and let shortcut
 * keys move the selection there.
 */

import type { Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const COMPOSER = '[data-testid=composePostView]';

test.use({ world: worldBuilder().withAccounts().withFeed(15) });

const scrollY = (page: Page) => () => page.evaluate(() => Math.round(window.scrollY));

/** Open bsky.app's composer from its floating button; the editor has the focus. */
async function openComposer(page: Page) {
  // bsky.app's one-time "who can interact" tip takes the focus from the editor; mark it seen.
  await page.evaluate(() =>
    window.localStorage.setItem('bsky_device\\threadgateNudged', JSON.stringify({ data: true }))
  );
  await page.getByRole('button', { name: 'Compose new post' }).click();
  const composer = page.locator(COMPOSER);
  await expect(composer).toBeVisible();
  await expect(composer.locator('.ProseMirror').first()).toBeFocused();
  return composer;
}

test('clicks inside the composer leave the feed behind it alone', async ({ page }) => {
  const feed = new FeedPage(page);
  await expect.poll(selectedNumber(feed)).toBe(1);
  for (let i = 0; i < 5; i++) await page.keyboard.press('j');
  await expect.poll(selectedNumber(feed)).toBe(6);

  // Scroll the feed away from the selected post, with the pointer off the posts
  await page.mouse.move(1100, 400);
  await page.mouse.wheel(0, 1500);
  await expect.poll(scrollY(page)).toBeGreaterThan(1500);

  const composer = await openComposer(page);
  const editor = composer.locator('.ProseMirror').first();
  const dialog = page.locator('[role="dialog"][aria-modal="true"]').filter({ has: composer });
  const top = await scrollY(page)();
  const box = (await composer.boundingBox())!;

  for (let round = 0; round < 2; round++) {
    await editor.click();
    await expect(editor).toBeFocused();
    // The blank space between the editor and the toolbar: the dialog takes the focus
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 60);
    await expect(dialog).toBeFocused();
    // Give a handler that went active time to scroll back to its selection
    await page.waitForTimeout(700);
    expect(await scrollY(page)()).toBe(top);
  }

  // Shortcut keys don't reach the feed either
  await page.keyboard.press('j');
  await page.keyboard.press('j');
  await page.waitForTimeout(300);
  await expect(composer).toBeVisible();
  expect(await selectedNumber(feed)()).toBe(6);
  expect(await scrollY(page)()).toBe(top);

  // Once the composer closes, the feed's shortcuts work again
  await composer.getByRole('button', { name: 'Cancel' }).click();
  await expect(composer).toHaveCount(0);
  await page.keyboard.press('j');
  await expect.poll(selectedNumber(feed)).toBe(7);
});
