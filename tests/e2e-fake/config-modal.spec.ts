/**
 * The config modal against the fake Bluesky: opening it (Alt+. and Escape), its tabs, and that a
 * saved setting reaches the script's stored config (the GM values) and the page.
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';

test.use({ world: worldBuilder().withAccounts().withFeed(5) });

const CONFIG_KEY = 'bluesky_navigator_config';

const openModal = async (feed: FeedPage) => {
  await feed.pressKey('Alt+.');
  const modal = feed.page.locator('.config-modal');
  await expect(modal).toBeVisible();
  return modal;
};

test.describe('opening and closing', () => {
  test('Alt+. opens the modal and Escape closes it', async ({ page }) => {
    const modal = await openModal(new FeedPage(page));
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
  });

  test('the modal has a Save button and labelled settings', async ({ page }) => {
    const modal = await openModal(new FeedPage(page));
    await expect(modal.getByRole('button', { name: /Save/i })).toBeVisible();
    await expect(modal.locator('label').first()).toBeVisible();
  });
});

test.describe('tabs', () => {
  test('the main tabs are present', async ({ page }) => {
    const modal = await openModal(new FeedPage(page));
    for (const name of [/Display/i, /Feed Map/i, /Appearance/i, /Rules/i]) {
      await expect(modal.getByRole('tab', { name })).toBeVisible();
    }
  });

  for (const name of ['Feed Map', 'Rules']) {
    test(`clicking ${name} selects it and shows its panel`, async ({ page }) => {
      const modal = await openModal(new FeedPage(page));
      const tab = modal.getByRole('tab', { name: new RegExp(name, 'i') });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expect(modal.locator('[role="tab"][aria-selected="true"]')).toHaveCount(1);
      const panelId = await tab.getAttribute('aria-controls');
      if (panelId) await expect(page.locator(`[id="${panelId}"]`)).toBeVisible();
    });
  }
});

test.describe('saving', () => {
  test('a saved setting is stored and applied', async ({ page, fake }) => {
    const feed = new FeedPage(page);
    await expect(page.locator('html')).not.toHaveAttribute('data-bsky-nav-ts-age');
    const modal = await openModal(feed);
    await modal.getByRole('tab', { name: /Display/i }).click();
    await modal.locator('input[name="timestampAgeHighlight"]').setChecked(true);
    await modal.getByRole('button', { name: /Save/i }).click();
    await expect(modal).toBeHidden();
    await expect(page.locator('html')).toHaveAttribute('data-bsky-nav-ts-age', '');
    // The script keeps its config as JSON in one GM value (tools/fake-bluesky/browser/settings.mjs).
    await expect
      .poll(async () => JSON.parse(String((await fake.gm())[CONFIG_KEY])).timestampAgeHighlight)
      .toBe(true);
  });
});
