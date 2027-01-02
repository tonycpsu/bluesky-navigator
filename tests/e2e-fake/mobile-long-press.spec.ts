/**
 * The sheet of actions that a long press on a post opens in mobile view, and that scrolling must not
 * open, with a real finger (Chromium only: the touches come from its DevTools protocol).
 */

import type { CDPSession, Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const SHEET = '.bottom-sheet';
const X = 200;
const Y = 600;

test.skip(({ browserName }) => browserName !== 'chromium', 'needs the DevTools protocol');
test.use({ mobile: true, world: worldBuilder().withAccounts().withFeed(12) });

let cdp: CDPSession;
const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', y = Y) =>
  cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: type === 'touchEnd' ? [] : [{ x: X, y }],
  });

/** Move the finger up from `from`, without waiting for the page to take each move. */
async function dragUp(page: Page, from = Y, px = 240) {
  const sent: Promise<unknown>[] = [];
  for (let moved = 8; moved <= px; moved += 8) {
    sent.push(send('touchMove', from - moved));
    await page.waitForTimeout(16);
  }
  await Promise.all(sent);
}

const scrollY = (page: Page) => page.evaluate(() => window.scrollY);

/** Note whether the sheet ever comes, even for a moment. */
const watchSheet = (page: Page) =>
  page.evaluate((selector) => {
    const w = window as unknown as { __sheets: number };
    w.__sheets = 0;
    new MutationObserver((records) => {
      for (const { addedNodes } of records) {
        for (const node of addedNodes) if ((node as Element).matches?.(selector)) w.__sheets += 1;
      }
    }).observe(document.body, { childList: true });
  }, SHEET);
const sheets = (page: Page) =>
  page.evaluate(() => (window as unknown as { __sheets: number }).__sheets);

test.beforeEach(async ({ page }) => {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  await page.waitForTimeout(500);
  cdp = await page.context().newCDPSession(page);
  await watchSheet(page);
});

test('a finger held still opens it, and lifting the finger leaves it open', async ({ page }) => {
  await send('touchStart');
  await expect(page.locator(SHEET)).toBeVisible();
  await send('touchEnd');
  await page.waitForTimeout(400);
  await expect(page.locator(SHEET)).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).tap();
  await expect(page.locator(SHEET)).toHaveCount(0);
});

test('scrolling does not open it', async ({ page }) => {
  const before = await scrollY(page);
  await send('touchStart');
  await dragUp(page);
  await page.waitForTimeout(700);
  await send('touchEnd');
  expect(await scrollY(page)).toBeGreaterThan(before + 100);
  expect(await sheets(page)).toBe(0);
});

test('nor does scrolling while the page is too busy to notice', async ({ page }) => {
  await page.evaluate(() => {
    const block = () => {
      const end = performance.now() + 900;
      while (performance.now() < end);
    };
    document.addEventListener('touchstart', () => setTimeout(block, 30), { once: true });
  });
  const started = send('touchStart');
  await page.waitForTimeout(60);
  await dragUp(page);
  await started;
  await page.waitForTimeout(700);
  await send('touchEnd');
  expect(await sheets(page)).toBe(0);
});

test('nor does a finger that stops the page as it moves', async ({ page }) => {
  await page.evaluate(() => {
    const end = performance.now() + 600;
    const step = () => {
      window.scrollBy(0, 6);
      if (performance.now() < end) requestAnimationFrame(step);
    };
    step();
  });
  await page.waitForTimeout(600);
  await send('touchStart');
  await page.waitForTimeout(900);
  await send('touchEnd');
  expect(await sheets(page)).toBe(0);
});

test('a finger that rests first and then scrolls closes it again', async ({ page }) => {
  await send('touchStart');
  await expect(page.locator(SHEET)).toBeVisible();
  await dragUp(page);
  await expect(page.locator(SHEET)).toHaveCount(0);
  await send('touchEnd');
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('');
});

test('"Open post" opens the post', async ({ page }) => {
  await send('touchStart');
  await expect(page.locator(SHEET)).toBeVisible();
  await send('touchEnd');
  await page.locator(SHEET).getByRole('button', { name: 'Open post' }).tap();
  await expect(page).toHaveURL(/\/profile\/[^/]+\/post\//);
});
