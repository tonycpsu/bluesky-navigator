/**
 * Watch threads tests for Bluesky Navigator, against the real bsky.app.
 *
 * Only the tests that switch between bsky.app's own Notifications tabs and the script's Watched
 * tab are left here: under the fake Bluesky, bsky.app's Notifications page has no tab bar. The
 * rest moved to tests/e2e-fake/watch-threads.spec.ts.
 */

import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/index.js';
import { FeedPage } from '../shared/pages/FeedPage.js';
import { logPageStateOnFailure } from '../shared/pageState.js';

const NOTIF_SCREEN = '[data-testid="notificationsScreen"]';
const WATCHED_TAB = `${NOTIF_SCREEN} .bsky-nav-watched-tab`;
const WATCHED_PANEL = `${NOTIF_SCREEN} .bsky-nav-watched-panel`;
const BLUESKY_TABS = `${NOTIF_SCREEN} [role="tablist"] [role="tab"]:not(.bsky-nav-watched-tab)`;
// Bluesky's list of notifications (one page per tab), hidden while Watched is open
const BLUESKY_LIST = `${NOTIF_SCREEN} [data-testid="notificationsPagerView"]`;
// Bluesky's tabs have no aria-selected; the selected one's label reads "All tab, selected"
const SELECTED_LABEL = /, selected$/;
const ACTIVE_ATTR = 'data-bsky-nav-watched-active';

/** Press Alt+w from the feed and wait for the Watched tab to open. */
async function openWatchedTab(page: Page, feedPage: FeedPage): Promise<void> {
  await feedPage.pressKey('Alt+w');
  await expect(page).toHaveURL(/\/notifications#watched$/, { timeout: 10000 });
  await expect(page.locator(WATCHED_TAB)).toHaveAttribute('aria-selected', 'true');
}

test.describe('Watched tab', () => {
  test.beforeEach(async ({ authenticatedPage }) => {
    const feedPage = new FeedPage(authenticatedPage);
    await feedPage.waitForReady();
  });

  test.afterEach(({ authenticatedPage: page }, testInfo) => logPageStateOnFailure(page, testInfo));

  test("selecting another tab restores Bluesky's list", async ({ authenticatedPage: page }) => {
    const feedPage = new FeedPage(page);
    await openWatchedTab(page, feedPage);

    const firstTab = page.locator(BLUESKY_TABS).first();
    await firstTab.click();

    await expect(page.locator(WATCHED_TAB)).toHaveAttribute('aria-selected', 'false');
    await expect(page.locator(WATCHED_PANEL)).toBeHidden();
    await expect(page.locator(BLUESKY_LIST)).toBeVisible();
    await expect(page.locator(BLUESKY_TABS).first()).toHaveAttribute('aria-label', SELECTED_LABEL);
    await expect(page.locator(NOTIF_SCREEN)).not.toHaveAttribute(ACTIVE_ATTR);
    // Every mark on Bluesky's nodes is gone
    await expect(page.locator(`${NOTIF_SCREEN} [data-bsky-nav-watched]`)).toHaveCount(0);
    expect(new URL(page.url()).hash).toBe('');
  });

  test('Watched tab is re-inserted after the tab bar re-renders', async ({
    authenticatedPage: page,
  }) => {
    const feedPage = new FeedPage(page);
    await openWatchedTab(page, feedPage);

    // Switch Bluesky's tabs twice, then make React drop our nodes the way a re-render would
    await page.locator(BLUESKY_TABS).nth(1).click();
    await expect(page.locator(BLUESKY_TABS).nth(1)).toHaveAttribute('aria-label', SELECTED_LABEL);
    await page.locator(BLUESKY_TABS).first().click();
    await expect(page.locator(BLUESKY_TABS).first()).toHaveAttribute('aria-label', SELECTED_LABEL);
    await page.evaluate(() => {
      document.querySelector('.bsky-nav-watched-tab-wrap')?.remove();
      document.querySelector('.bsky-nav-watched-panel')?.remove();
    });

    await expect(page.locator(WATCHED_TAB)).toHaveCount(1);
    await expect(page.locator(WATCHED_TAB)).toBeVisible();
    await page.locator(WATCHED_TAB).click();
    await expect(page.locator(WATCHED_TAB)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(WATCHED_PANEL)).toBeVisible();
  });
});
