/**
 * Moving through the replies sidecar keeps the focused reply on screen, against the fake Bluesky.
 *
 * Drilling into a reply (ArrowRight on a focused reply with replies, or its › marker) fills the
 * fixed panel with that reply's replies, more than fit. j/k then move through them, and the
 * panel's content scrolls to show each one. The panel sits below the toolbar, so a taller
 * toolbar (here the Advanced feed map in it) must shorten the panel rather than push its bottom,
 * and the replies scrolled to it, below the window.
 */

import type { Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';
import { selectedNumber } from './helpers';

const NESTED = 12;

test.use({
  world: worldBuilder().withAccounts().withFeed(3).withReplies(0, 2, { nested: NESTED }),
  settings: {
    showReplySidecar: true,
    hoverToFocus: false,
    enableSmoothScrolling: false,
    feedMapPosition: 'Top toolbar',
    feedMapStyle: 'Advanced',
  },
});

/**
 * Where the focused reply is, against the panel's scrolling content and the window: its edges
 * and the visible area's, in viewport pixels.
 */
const focusedPlacement = (page: Page) =>
  page.evaluate(() => {
    const reply = document.querySelector(
      '#fixed-sidecar-panel .sidecar-post.reply-selection-active'
    );
    const content = document.querySelector('#fixed-sidecar-panel .fixed-sidecar-panel-content');
    if (!reply || !content) return null;
    const r = reply.getBoundingClientRect();
    const c = content.getBoundingClientRect();
    return {
      text: reply.textContent?.match(/\(reply [\d.]+\)/)?.[0] ?? '',
      top: r.top,
      bottom: r.bottom,
      visibleTop: Math.max(c.top, 0),
      visibleBottom: Math.min(c.bottom, window.innerHeight),
    };
  });

/** The focused reply is the given one and lies wholly within the panel and the window. */
async function expectFocusedOnScreen(page: Page, text: string) {
  await expect(new ThreadPage(page).focusedReply).toContainText(text);
  await expect
    .poll(async () => {
      const p = await focusedPlacement(page);
      return p && p.top >= p.visibleTop - 1 && p.bottom <= p.visibleBottom + 1;
    })
    .toBe(true);
}

/** Drill into reply 1's replies and wait for the first of them to be focused. */
async function drillIntoFirstReply(page: Page) {
  const feed = new FeedPage(page);
  const thread = new ThreadPage(page);
  await expect.poll(selectedNumber(feed)).toBe(1);
  await expect(thread.replies).toHaveCount(2);
  await feed.pressKey('ArrowRight');
  await expect(thread.focusedReply).toContainText('(reply 1)');
  await feed.pressKey('ArrowRight');
  // The drilled reply pinned on top, then its replies
  await expect(thread.replies).toHaveCount(NESTED + 1);
  await expect(thread.focusedReply).toContainText('(reply 1.1)');
}

test('the panel ends inside the window', async ({ page }) => {
  await drillIntoFirstReply(page);
  const box = await new ThreadPage(page).panel.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
});

test('j and k scroll each drilled-into reply into view', async ({ page }) => {
  const feed = new FeedPage(page);
  await drillIntoFirstReply(page);
  await expectFocusedOnScreen(page, '(reply 1.1)');
  for (let n = 2; n <= NESTED; n++) {
    await feed.pressKey('j');
    await expectFocusedOnScreen(page, `(reply 1.${n})`);
  }
  for (let n = NESTED - 1; n >= 1; n--) {
    await feed.pressKey('k');
    await expectFocusedOnScreen(page, `(reply 1.${n})`);
  }
});

test('a reply taller than the panel shows its top', async ({ page }) => {
  const feed = new FeedPage(page);
  await drillIntoFirstReply(page);
  // Make reply 1.6 taller than the window
  await page
    .locator('#fixed-sidecar-panel .sidecar-post', { hasText: '(reply 1.6)' })
    .evaluate((el) => el.style.setProperty('min-height', `${window.innerHeight * 1.5}px`));

  const expectTopShown = async (text: string) => {
    await expect(new ThreadPage(page).focusedReply).toContainText(text);
    await expect
      .poll(async () => {
        const p = await focusedPlacement(page);
        return p && Math.abs(p.top - p.visibleTop) <= 1;
      })
      .toBe(true);
  };

  for (let n = 2; n <= 6; n++) await feed.pressKey('j');
  await expectTopShown('(reply 1.6)');
  await feed.pressKey('j');
  await expectFocusedOnScreen(page, '(reply 1.7)');
  // Coming back up from below shows its top too, not its bottom
  await feed.pressKey('k');
  await expectTopShown('(reply 1.6)');
});
