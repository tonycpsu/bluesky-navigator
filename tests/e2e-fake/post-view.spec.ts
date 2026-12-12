/**
 * Opening a post, the post-view modal, media and Back against the fake Bluesky. Ported from the
 * real-server specs post-view.spec.ts and vim-navigation.spec.ts, with assertions about the known
 * world: the post that opens is the selected one ("(post N)"), the modal shows its text and its
 * replies (read through the script's API login to the fake PDS).
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const POSTS = 4;
const REPLIES = 3;
const IMAGE_POST = 1; // feed index, "(post 2)"

test.use({
  world: worldBuilder()
    .withAccounts()
    .withFeed(POSTS)
    .withReplies(0, REPLIES)
    .withImage(IMAGE_POST, 'garden-tomatoes'),
});

const rkey = (uri: string) => uri.split('/').pop()!;

test.describe('opening the selected post', () => {
  for (const key of ['o', 'Enter']) {
    test(`${key} opens the selected post's own page`, async ({ page, fake }) => {
      const feed = new FeedPage(page);
      const selected = selectedNumber(feed);
      await expect.poll(selected).toBe(1);
      await feed.pressKey('j');
      await expect.poll(selected).toBe(2);

      await feed.pressKey(key);
      await expect(page).toHaveURL(new RegExp(`/post/${rkey(fake.refs.feed[1])}$`));
      await expect(page.getByText('(post 2)').filter({ visible: true }).first()).toBeVisible();
    });
  }
});

test.describe('post-view modal', () => {
  test('v shows the post and its replies, and Escape closes it', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect.poll(selectedNumber(feed)).toBe(1);

    await feed.pressKey('v');
    const modal = page.locator('.post-view-modal-content');
    await expect(modal).toBeVisible();
    await expect(modal.locator('.post-view-modal-post')).toContainText('(post 1)');
    const replies = modal.locator('.post-view-modal-sidecar');
    for (let n = 1; n <= REPLIES; n++) {
      await expect(replies).toContainText(`(reply ${n})`);
    }

    await feed.pressKey('Escape');
    await expect(modal).toBeHidden();
    await expect(page.locator('.post-view-modal-backdrop')).toBeHidden();
  });
});

test.describe('reader view', () => {
  test('the size control resizes the post text', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect.poll(selectedNumber(feed)).toBe(1);
    await feed.pressKey('V');
    const reader = page.locator('.post-view-modal-reader-content');
    await expect(reader.locator('.reader-mode-post')).not.toHaveCount(0);
    const text = reader.locator('.reader-mode-post-content .sidecar-post-content').first();
    const size = () => text.evaluate((el) => getComputedStyle(el).fontSize);
    await expect.poll(size).toBe('16px');

    const larger = page.locator('.reader-mode-font-btn[data-action="increase"]');
    await larger.click();
    await larger.click();
    await expect(page.locator('.reader-mode-font-input')).toHaveValue('18');
    await expect.poll(size).toBe('18px');
  });
});

test.describe('media', () => {
  test('m opens the image of the selected post, Escape closes it', async ({ page }) => {
    const feed = new FeedPage(page);
    const selected = selectedNumber(feed);
    await expect.poll(selected).toBe(1);
    await feed.pressKey('j');
    await expect.poll(selected).toBe(IMAGE_POST + 1);
    const thumb = feed.selectedPost.locator("img[src*='feed_thumbnail']");
    await expect(thumb).toHaveCount(1);
    const dialogs = page.locator('[role="dialog"]');
    await expect(dialogs).toHaveCount(0);

    await feed.pressKey('m');
    await expect(dialogs.first()).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialogs).toHaveCount(0);
  });

  test('m does nothing on a post without media', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect.poll(selectedNumber(feed)).toBe(1);
    await feed.pressKey('m');
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expect.poll(selectedNumber(feed)).toBe(1);
  });
});

test.describe('Back', () => {
  test('h goes back from a post to the feed', async ({ page, fake }) => {
    const feed = new FeedPage(page);
    await expect.poll(selectedNumber(feed)).toBe(1);
    await feed.pressKey('o');
    await expect(page).toHaveURL(new RegExp(`/post/${rkey(fake.refs.feed[0])}$`));

    await feed.pressKey('h');
    await expect(page).not.toHaveURL(/\/post\//);
    await expect(feed.feedItems.first()).toBeVisible();
  });
});
