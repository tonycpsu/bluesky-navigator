/**
 * Keyboard and screen reader accessibility against the fake Bluesky: keyboard-only navigation
 * selects known posts, the script's dialogs open and close from the keyboard, and they carry
 * their dialog roles and labels. (Dismissing a toast with x is in watch-threads.spec.ts, where a
 * watch toast is put up on purpose.)
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ShortcutsPage } from '../shared/pages/ShortcutsPage';
import { selectedNumber } from './helpers';

test.use({ world: worldBuilder().withAccounts().withFeed(5) });

test.describe('keyboard accessibility', () => {
  test('j and k move the visible selection between posts', async ({ page }) => {
    const feed = new FeedPage(page);
    const selected = selectedNumber(feed);
    await expect.poll(selected).toBe(1);
    await feed.pressKey('j');
    await expect.poll(selected).toBe(2);
    await expect(feed.selectedPost).toHaveCount(1);
    await expect(feed.selectedPost).toBeVisible();
    await expect(feed.selectedPost).toBeInViewport();
    await feed.pressKey('k');
    await expect.poll(selected).toBe(1);
    await expect(feed.selectedPost).toBeVisible();
  });

  test('the config modal and the shortcuts overlay open and close from the keyboard', async ({
    page,
  }) => {
    const feed = new FeedPage(page);
    const modal = page.locator('.config-modal');
    const overlay = page.locator('.shortcut-overlay');

    await feed.pressKey('Alt+.');
    await expect(modal).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();

    const shortcuts = new ShortcutsPage(page);
    await shortcuts.open();
    await expect(overlay).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(overlay).toBeHidden();
  });
});

test.describe('ARIA attributes', () => {
  test('the shortcuts overlay is a modal dialog labelled by its title', async ({ page }) => {
    const shortcuts = new ShortcutsPage(page);
    await shortcuts.open();
    await shortcuts.waitForVisible();
    const overlay = page.locator('.shortcut-overlay');
    await expect(overlay).toHaveAttribute('role', 'dialog');
    await expect(overlay).toHaveAttribute('aria-modal', 'true');
    const labelledBy = await overlay.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    const title = page.locator(`[id="${labelledBy}"]`);
    await expect(title).toBeVisible();
    await expect(title).not.toHaveText('');
  });

  test('the config modal is labelled by its title and has a tab list', async ({ page }) => {
    const feed = new FeedPage(page);
    await feed.pressKey('Alt+.');
    const modal = page.locator('.config-modal');
    await expect(modal).toBeVisible();
    const labelledBy = await modal.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    await expect(page.locator(`[id="${labelledBy}"]`)).not.toHaveText('');
    await expect(modal.locator('[role="tablist"]')).toBeVisible();
    await expect(modal.locator('[role="tablist"] [role="tab"][aria-selected="true"]')).toHaveCount(
      1
    );
  });
});
