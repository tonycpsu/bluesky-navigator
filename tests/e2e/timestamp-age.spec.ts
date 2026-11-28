/**
 * Timestamp age highlight tests for Bluesky Navigator
 *
 * Tests that the setting tags feed timestamps and turns the styling on and off.
 */

import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/index.js';
import { FeedPage } from '../shared/pages/FeedPage.js';

const SETTING = 'input[name="timestampAgeHighlight"]';

/** Open the config modal on the Display tab, set the checkbox and save. */
async function setHighlight(page: Page, feedPage: FeedPage, on: boolean): Promise<void> {
  await feedPage.pressKey('Alt+.');
  const modal = page.locator('.config-modal');
  await expect(modal).toBeVisible();
  await modal.getByRole('tab', { name: /Display/i }).click();
  await modal.locator(SETTING).setChecked(on);
  await modal.getByRole('button', { name: /Save/i }).click();
  await expect(modal).not.toBeVisible();
}

const THEME_COLORS = 'input[name="timestampAgeThemeColors"]';
const FRESH_COLOR = 'input[name="timestampAgeFreshColor"]';

/** Open the config modal on the Display tab, set theme colors and the fresh color, and save. */
async function setColors(
  page: Page,
  feedPage: FeedPage,
  themeColors: boolean,
  freshColor?: string
): Promise<void> {
  await feedPage.pressKey('Alt+.');
  const modal = page.locator('.config-modal');
  await expect(modal).toBeVisible();
  await modal.getByRole('tab', { name: /Display/i }).click();
  await modal.locator(THEME_COLORS).setChecked(themeColors);
  if (freshColor) await modal.locator(FRESH_COLOR).fill(freshColor);
  await modal.getByRole('button', { name: /Save/i }).click();
  await expect(modal).not.toBeVisible();
}

test.describe('Timestamp age', () => {
  test.beforeEach(async ({ authenticatedPage }) => {
    const feedPage = new FeedPage(authenticatedPage);
    await feedPage.waitForReady();
  });

  test('setting tags feed timestamps and turns styling on and off', async ({
    authenticatedPage: page,
  }) => {
    test.slow(); // waits up to 70 s for the 60 s refresh
    const feedPage = new FeedPage(page);
    try {
      await setHighlight(page, feedPage, true);
      await expect(page.locator('html')).toHaveAttribute('data-bsky-nav-ts-age', '');

      const link = page.locator('.item').first().locator('a.bsky-nav-ts-age').first();
      await expect(link).toHaveAttribute('data-bsky-nav-age-level', /^[0-5]$/);

      // Make the post 400 days old; the 60 s refresh (or a re-tag) must move it to level 5
      await link.evaluate((el) => {
        const then = new Date(Date.now() - 400 * 24 * 3600e3);
        const label = `${then.toLocaleDateString('en-US', {
          month: 'long',
          day: 'numeric',
          year: 'numeric',
        })} at ${then.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
        el.setAttribute('aria-label', label);
        el.setAttribute('data-bsky-nav-posted', String(then.getTime()));
      });
      await expect(link).toHaveAttribute('data-bsky-nav-age-level', '5', { timeout: 70_000 });

      await setHighlight(page, feedPage, false);
      await expect(page.locator('html')).not.toHaveAttribute('data-bsky-nav-ts-age');
    } finally {
      const checked = await page.evaluate(() =>
        document.documentElement.hasAttribute('data-bsky-nav-ts-age')
      );
      if (checked) await setHighlight(page, feedPage, false);
    }
  });

  test('custom fresh color sets the variable and colors a level-0 timestamp', async ({
    authenticatedPage: page,
  }) => {
    test.slow();
    const feedPage = new FeedPage(page);
    const readVar = () =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--bsky-nav-ts-fresh').trim()
      );
    try {
      await setHighlight(page, feedPage, true);
      const link = page.locator('.item').first().locator('a.bsky-nav-ts-age').first();
      await expect(link).toHaveAttribute('data-bsky-nav-age-level', /^[0-5]$/);

      // Make the post brand new so it levels to 0 when the save re-levels timestamps
      await link.evaluate((el) => {
        const now = new Date();
        const label = `${now.toLocaleDateString('en-US', {
          month: 'long',
          day: 'numeric',
          year: 'numeric',
        })} at ${now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
        el.setAttribute('aria-label', label);
        el.setAttribute('data-bsky-nav-posted', String(now.getTime()));
      });

      await setColors(page, feedPage, false, '#ff0000');
      expect(await readVar()).toBe('#ff0000');
      await expect(link).toHaveAttribute('data-bsky-nav-age-level', '0');
      await expect(link).toHaveCSS('color', /^(rgb\(255, 0, 0\)|color\(srgb 1 0 0\))$/);

      // Reset the fresh color to its default so the account config is left clean
      await setColors(page, feedPage, false, '#1085fe');
      await setColors(page, feedPage, true);
      await expect.poll(readVar).toBe('');
    } finally {
      // An earlier failure may have left the modal open
      if (await page.locator('.config-modal').isVisible()) {
        await page.keyboard.press('Escape');
        await expect(page.locator('.config-modal')).not.toBeVisible();
      }
      const custom = await page.evaluate(() =>
        document.documentElement.style.getPropertyValue('--bsky-nav-ts-fresh')
      );
      if (custom) {
        await setColors(page, feedPage, false, '#1085fe');
        await setColors(page, feedPage, true);
      }
      const on = await page.evaluate(() =>
        document.documentElement.hasAttribute('data-bsky-nav-ts-age')
      );
      if (on) await setHighlight(page, feedPage, false);
    }
  });
});
