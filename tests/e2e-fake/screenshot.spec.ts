/**
 * Post screenshots (c, and C for a clean one without the script's styling) against the fake
 * Bluesky. html-to-image fetches the post's images itself; under injection the stand-in
 * GM_xmlhttpRequest goes through the page's routed fetch, so the fake answers those too.
 *
 * The capture must succeed and reach the clipboard ("copied to clipboard"; not "clipboard
 * unavailable" or "Screenshot failed"). In Chromium the context is given clipboard access, and
 * the test reads the image back; Firefox lets the page write the clipboard but offers no read
 * permission, so there only the notice is checked.
 */

import type { Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

// The first post has a photo, so the capture has an image to inline.
test.use({ world: worldBuilder().withAccounts().withFeed(3).withImage(0) });

const canReadClipboard = (browserName: string) => browserName === 'chromium';

test.beforeEach(async ({ page, browserName }) => {
  if (canReadClipboard(browserName)) {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: 'https://bsky.app',
    });
  }
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
});

/** Wait for the notice the capture ends with, and check it is the expected success. */
async function expectCaptured(page: Page, browserName: string, clean: boolean) {
  // The notice fades after two seconds, so read its text as soon as it appears.
  const toast = page.locator('.bsky-nav-status-toast');
  await expect(toast).toHaveCount(1);
  const text = await toast.textContent();
  const prefix = clean ? 'Clean screenshot' : 'Screenshot';
  expect(text).toBe(`${prefix} copied to clipboard!`);
  if (canReadClipboard(browserName)) {
    const size = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const blob = await item.getType('image/png');
      const bitmap = await createImageBitmap(blob);
      return { width: bitmap.width, height: bitmap.height };
    });
    expect(size.width).toBeGreaterThan(0);
    expect(size.height).toBeGreaterThan(0);
  }
}

test('c captures the selected post', async ({ page, browserName }) => {
  await new FeedPage(page).pressKey('c');
  await expectCaptured(page, browserName, false);
});

test('C captures a clean copy and puts the selection styling back', async ({
  page,
  browserName,
}) => {
  const feed = new FeedPage(page);
  const selected = feed.feedItems.first();
  await expect(selected).toHaveClass(/item-selection-active/);
  const classes = async () => ((await selected.getAttribute('class')) ?? '').split(/\s+/).sort();
  const classesBefore = await classes();
  // The post count banner ("1/3") is hidden for the clean capture and shown again after.
  const banner = selected.locator('.item-banner');
  await expect(banner).toBeVisible();

  await feed.pressKey('C');
  await expectCaptured(page, browserName, true);

  await expect(selected).toHaveClass(/item-selection-active/);
  // The same classes as before (restored in another order).
  expect(await classes()).toEqual(classesBefore);
  await expect(feed.selectedPost).toHaveCount(1);
  await expect(banner).toBeVisible();
});

test.describe('with a content rule highlighting the post text', () => {
  test.use({
    settings: { rulesConfig: '[marker]\nallow content "post 1"\n', ruleColorCoding: true },
  });

  test('C twice leaves the highlighted phrase in the text once', async ({ page, browserName }) => {
    const feed = new FeedPage(page);
    const postText = feed.feedItems.first().locator('div[data-testid="postText"]');
    const highlight = postText.locator('.rule-content-highlight');
    await expect(highlight).toHaveText('post 1');
    const count = async () => ((await postText.textContent()) ?? '').split('post 1').length - 1;
    expect(await count()).toBe(1);

    for (let i = 0; i < 2; i++) {
      await feed.pressKey('C');
      await expectCaptured(page, browserName, true);
      await expect(page.locator('.bsky-nav-status-toast')).toHaveCount(0, { timeout: 5000 });
    }

    await expect(highlight).toHaveCount(1);
    expect(await count()).toBe(1);
  });
});
