/**
 * Toasts leave the notification bar and its open list uncovered: the script's own, in each corner
 * they can be set to, and Bluesky's ("Copied to clipboard"), which float in the bottom left corner.
 */

import type { Locator, Page } from '@playwright/test';
import { timeAgo, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const TOASTS = '.bsky-nav-toast-container';
const BLUESKY_TOAST = '[data-sonner-toast]';
const ITEM = '[data-testid^="feedItem-by-"]';
const PHONE = { width: 390, height: 780 };
/** Narrow enough for the corners to reach over the center column. */
const WINDOW = { width: 1000, height: 700 };

const world = worldBuilder().withAccounts().withFeed(6);
const { feed } = (world.build(), world.refs()) as { feed: string[] };
const rkey = feed[0].split('/').pop()!;

/** A watch of Home's first post with enough new replies to fill the list. */
const WATCHES = {
  bluesky_navigator_watches: JSON.stringify({
    version: 1,
    watches: {
      [rkey]: {
        postId: rkey,
        uri: feed[0],
        url: `/profile/${feed[0].split('/')[2]}/post/${rkey}`,
        authorDid: feed[0].split('/')[2],
        authorHandle: 'tobias.test',
        snippet: 'A watched thread',
        watchedAt: timeAgo(600),
        updatedAt: timeAgo(5),
        lastActivityAt: timeAgo(5),
        removedAt: null,
        baselined: true,
        known: [],
        knownBefore: null,
        unseen: Array.from({ length: 20 }, (_, i) => ({
          uri: `at://did:plc:someone/app.bsky.feed.post/reply${i}`,
          rkey: `reply${i}`,
          authorDid: 'did:plc:someone',
          authorHandle: 'someone.test',
          authorName: 'Someone',
          authorAvatar: '',
          text: `Reply ${i + 1}`,
          indexedAt: timeAgo(10 + i),
        })),
      },
    },
  }),
};

test.use({ world, gmValues: WATCHES });

const bar = (page: Page) => page.locator('#bsky-navigator-global-statusbar');
const panel = (page: Page) => page.locator('#bsky-nav-bar-panel');

async function openHome(page: Page, size: typeof WINDOW) {
  await page.setViewportSize(size);
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  await expect(bar(page)).toContainText('20 new');
}

async function openList(page: Page) {
  await page.keyboard.press('b');
  await expect(panel(page)).toBeVisible();
}

/** Put toasts in the script's own container, with the markup of `showToast` in main.js. */
const addToasts = (page: Page, count: number) =>
  page.locator(TOASTS).evaluate((container, n) => {
    for (let i = 1; i <= n; i++) {
      container.insertAdjacentHTML(
        'beforeend',
        `<div class="bsky-nav-toast visible">
          <div class="bsky-nav-toast-icon like"></div>
          <div class="bsky-nav-toast-content">
            <div class="bsky-nav-toast-header"><span class="bsky-nav-toast-author">Toast ${i}</span></div>
            <span class="bsky-nav-toast-action">liked your post</span>
            <div class="bsky-nav-toast-preview">The text of the post that was liked</div>
            <span class="bsky-nav-toast-time">5m</span>
          </div>
          <button class="bsky-nav-toast-close" aria-label="Dismiss">×</button>
        </div>`
      );
    }
  }, count);

/** How far the lower edge of `above` is over the upper edge of `below`. */
const gap = async (above: Locator, below: Locator) => {
  const { y, height } = (await above.boundingBox())!;
  return (await below.boundingBox())!.y - y - height;
};

for (const [device, size] of [
  ['a small window', WINDOW],
  ['a phone', PHONE],
] as const) {
  for (const toastPosition of ['Top Right', 'Top Left', 'Bottom Right', 'Bottom Left']) {
    test.describe(`toasts at the ${toastPosition.toLowerCase()} in ${device}`, () => {
      test.use({ settings: { hoverToFocus: false, topicAlerts: true, toastPosition } });

      test('a stack of them ends above the bar and its open list', async ({ page }) => {
        await openHome(page, size);
        await addToasts(page, 10);
        const toasts = page.locator(TOASTS);
        const first = page.locator('.bsky-nav-toast').first();
        await expect.poll(() => gap(toasts, bar(page))).toBeGreaterThanOrEqual(0);

        await openList(page);
        await expect.poll(() => gap(toasts, panel(page))).toBeGreaterThanOrEqual(0);
        // The oldest, which `x` dismisses, shows in full where it slid to
        await expect(first).toBeInViewport({ ratio: 1 });
        await expect.poll(() => gap(first, panel(page))).toBeGreaterThanOrEqual(0);
        expect(await first.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
      });

      test('the rest of a stack can be scrolled to', async ({ page }) => {
        await openHome(page, size);
        await addToasts(page, 10);
        await page.locator('.bsky-nav-toast').first().hover();
        const last = page.locator('.bsky-nav-toast').last();
        await page.mouse.wheel(0, 3000);
        // Not 1: it can end at a fraction of a pixel
        await expect(last).toBeInViewport({ ratio: 0.99 });
        await expect.poll(() => gap(last, bar(page))).toBeGreaterThanOrEqual(0);
      });
    });
  }

  test.describe(`Bluesky's own toast in ${device}`, () => {
    test.use({ settings: { hoverToFocus: false } });

    test('is above the bar, and above its open list', async ({ page }) => {
      await openHome(page, size);
      await page.locator(ITEM).first().getByTestId('postDropdownBtn').click();
      await page.getByRole('menuitem', { name: /copy post text/i }).click();
      const toast = page.locator(BLUESKY_TOAST);
      await expect(toast).toBeVisible();
      // It stays while the pointer is on it
      await toast.hover();
      await expect.poll(() => gap(toast, bar(page))).toBeCloseTo(20, 0);
      await openList(page);
      await expect.poll(() => gap(toast, panel(page))).toBeCloseTo(20, 0);
      await expect(toast).toBeInViewport({ ratio: 1 });
    });
  });
}
