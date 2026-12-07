/**
 * Keyboard shortcuts against the fake Bluesky: the shortcuts overlay (?), and post and feed
 * actions on a known five-post world, each asserted by its effect. (Alt+. and the config modal
 * are in config-modal.spec.ts.)
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ShortcutsPage } from '../shared/pages/ShortcutsPage';
import { selectedNumber, visiblePosts } from './helpers';

const POSTS = 5;

test.use({ world: worldBuilder().withAccounts().withFeed(POSTS) });

test.describe('shortcuts overlay', () => {
  test('? opens it and Escape closes it', async ({ page }) => {
    const shortcuts = new ShortcutsPage(page);
    await shortcuts.open();
    await shortcuts.waitForVisible();
    await shortcuts.close();
    await shortcuts.waitForHidden();
  });

  test('? toggles it', async ({ page }) => {
    const shortcuts = new ShortcutsPage(page);
    await shortcuts.open();
    await shortcuts.waitForVisible();
    await shortcuts.open();
    await shortcuts.waitForHidden();
  });

  test('lists the expected sections', async ({ page }) => {
    const shortcuts = new ShortcutsPage(page);
    await shortcuts.open();
    await shortcuts.waitForVisible();
    const overlay = page.locator('.shortcut-overlay');
    await expect(overlay.getByRole('heading', { name: 'Navigation', exact: true })).toBeVisible();
    await expect(overlay.getByRole('heading', { name: 'Post Actions' })).toBeVisible();
    await expect(overlay.getByRole('heading', { name: 'Feed Controls' })).toBeVisible();
  });

  test('lists the screenshot shortcuts', async ({ page }) => {
    const shortcuts = new ShortcutsPage(page);
    await shortcuts.open();
    await shortcuts.waitForVisible();
    const overlay = page.locator('.shortcut-overlay');
    for (const description of [
      'Screenshot to clipboard',
      'Clean screenshot (no styling)',
      'Screenshot the whole thread',
      'Clean screenshot of the whole thread',
    ]) {
      await expect(overlay.getByText(description, { exact: true })).toBeVisible();
    }
  });
});

test.describe('post actions', () => {
  test('. toggles the selected post read and unread', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect.poll(selectedNumber(feed)).toBe(1);
    const first = feed.feedItems.nth(0);
    await expect(first).toHaveClass(/item-unread/);
    await feed.pressKey('.');
    await expect(first).toHaveClass(/item-read/);
    await feed.pressKey('.');
    await expect(first).toHaveClass(/item-unread/);
  });

  test("+ opens the add-to-rules menu for the post's author", async ({ page, fake }) => {
    const feed = new FeedPage(page);
    await expect.poll(selectedNumber(feed)).toBe(1);
    const author = fake.world.posts.get(fake.refs.feed[0])!.authorDid;
    const { handle } = fake.world.accounts.get(author)!;
    await feed.pressKey('Shift+=');
    const dropdown = page.locator('.bsky-nav-rules-dropdown');
    await expect(dropdown).toBeVisible();
    await expect(dropdown.locator('.bsky-nav-rules-dropdown-header')).toHaveText(
      `Add @${handle} to:`
    );
  });

  // `a` dispatches pointer and mouse events on the author link so that bsky.app opens its own
  // hover card (ItemHandler.triggerNativeHoverCard). Under the fake, bsky.app fetches the profile
  // (getProfile) but never renders a hover card, not even for a real mouse hover, so the card
  // can't be asserted here; the old test only checked that the key didn't throw.
  test.fixme("a shows bsky.app's hover card for the post's author", async ({ page, fake }) => {
    const feed = new FeedPage(page);
    await expect.poll(selectedNumber(feed)).toBe(1);
    const author = fake.world.posts.get(fake.refs.feed[0])!.authorDid;
    const { handle } = fake.world.accounts.get(author)!;
    await feed.pressKey('a');
    const card = page.locator('[data-testid="profileHoverCard"]');
    await expect(card).toBeVisible();
    await expect(card).toContainText(`@${handle}`);
  });
});

test.describe('feed controls', () => {
  test(': reverses the order of the feed, and again restores it', async ({ page }) => {
    const feed = new FeedPage(page);
    const visible = visiblePosts(feed);
    const order = [...Array(POSTS).keys()].map((i) => i + 1);
    await expect.poll(visible).toEqual(order);
    await feed.pressKey(':');
    await expect.poll(visible).toEqual([...order].reverse());
    await feed.pressKey(':');
    await expect.poll(visible).toEqual(order);
  });
});
