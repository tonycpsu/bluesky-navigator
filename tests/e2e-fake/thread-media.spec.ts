/**
 * The media of an unrolled thread (src/components/MediaViewer.js): `m` or a click on an image
 * shows the images of all its posts, starting at the selected post's first or the one clicked.
 * bsky.app's own viewer only knows the post it renders, the thread's first.
 */

import type { Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';

const settings = {
  unrollThreads: true,
  unrolledPostSelection: true,
  showReplySidecar: false,
  hoverToFocus: false,
};
const viewer = (page: Page) => page.locator('.bsky-nav-media-viewer');
const position = (page: Page) => viewer(page).locator('.media-viewer-position');
const nativeViewer = (page: Page) => page.locator('[role="dialog"][aria-label="Image viewer"]');
const world = (imageAt: number | number[], length = 4) =>
  worldBuilder().withAccounts().withFeed(3).withSelfThread({ length, imageAt });

/** Wait for the thread, its first post selected. */
async function open(page: Page, length = 4) {
  const feed = new FeedPage(page);
  const thread = new ThreadPage(page);
  await expect(thread.unrolledPosts).toHaveCount(length - 1);
  await expect(thread.unrolledItem).toHaveClass(/item-selection-child-focused/);
  return { feed, thread };
}

/** Move the selection to the thread's post `n`. */
async function select(feed: FeedPage, thread: ThreadPage, n: number) {
  const post = thread.unrolledPosts.nth(n - 2);
  for (let i = 0; i < 8; i++) {
    if (/reply-selection-active/.test((await post.getAttribute('class')) ?? '')) break;
    await feed.pressKey('j');
  }
  await expect(post).toHaveClass(/reply-selection-active/);
}

type Recorder = { followed: string[] };

/** Record the links followed instead of following them: the harness blocks other sites. */
const recordLinks = (page: Page) =>
  page.evaluate(() => {
    const followed: string[] = [];
    (window as unknown as Recorder).followed = followed;
    window.addEventListener(
      'click',
      (event) => {
        const link = (event.target as Element).closest('a');
        if (!link || event.defaultPrevented) return;
        followed.push(`${link.target} ${link.href}`);
        event.preventDefault();
      },
      true
    );
  });
const followed = (page: Page) => page.evaluate(() => (window as unknown as Recorder).followed);

test.describe('a thread with images in several posts', () => {
  test.use({ world: world([0, 1, 3]), settings });

  test("m starts at the selected post's image, and the arrows visit the rest", async ({ page }) => {
    const { feed, thread } = await open(page);
    await select(feed, thread, 2);
    await feed.pressKey('m');
    await expect(position(page)).toHaveText('2 of 3 · Post 2/4');
    await expect(viewer(page).locator('img')).toHaveAttribute('src', /feed_fullsize/);
    await expect(viewer(page).locator('img')).toHaveAttribute('alt', 'A sliced sourdough loaf');

    await page.keyboard.press('ArrowRight');
    await expect(position(page)).toHaveText('3 of 3 · Post 4/4');
    await expect(viewer(page).getByRole('button', { name: 'Next' })).toBeDisabled();
    await page.keyboard.press('ArrowRight');
    await expect(position(page)).toHaveText('3 of 3 · Post 4/4');
    await page.keyboard.press('Home');
    await expect(position(page)).toHaveText('1 of 3 · Post 1/4');

    // The keys were the viewer's: the thread is where it was
    await page.keyboard.press('Escape');
    await expect(viewer(page)).toHaveCount(0);
    await expect(thread.unrolledPosts.first()).toHaveClass(/reply-selection-active/);
    await feed.pressKey('m');
    await expect(position(page)).toHaveText('2 of 3 · Post 2/4');
    await feed.pressKey('m');
    await expect(viewer(page)).toHaveCount(0);
  });

  test('m on the first post starts at its image', async ({ page }) => {
    const { feed } = await open(page);
    await feed.pressKey('m');
    await expect(position(page)).toHaveText('1 of 3 · Post 1/4');
    await expect(nativeViewer(page)).toHaveCount(0);
  });

  test('m on a post without media shows nothing', async ({ page }) => {
    const { feed, thread } = await open(page);
    await select(feed, thread, 3);
    await feed.pressKey('m');
    await page.waitForTimeout(500);
    await expect(viewer(page)).toHaveCount(0);
    await expect(nativeViewer(page)).toHaveCount(0);
  });

  test('a click on an image opens it here, not in a new tab', async ({ page, context }) => {
    const { thread } = await open(page);
    const pages = context.pages().length;
    const url = page.url();
    await thread.unrolledPosts.first().locator('a.sidecar-embed-image').click();
    await expect(position(page)).toHaveText('2 of 3 · Post 2/4');
    // The buttons, then a click beside the image
    await viewer(page).getByRole('button', { name: 'Previous' }).click();
    await expect(position(page)).toHaveText('1 of 3 · Post 1/4');
    await page.mouse.click(8, 300);
    await expect(viewer(page)).toHaveCount(0);

    await thread.unrolledItem
      .locator('[data-testid="contentHider-post"] img[src*="feed_thumbnail"]')
      .first()
      .click();
    await expect(position(page)).toHaveText('1 of 3 · Post 1/4');
    await expect(nativeViewer(page)).toHaveCount(0);
    expect(context.pages()).toHaveLength(pages);
    expect(page.url()).toBe(url);
  });
});

test.describe('a thread with images in its first post only', () => {
  test.use({ world: world(0), settings });

  test("m keeps bsky.app's own viewer", async ({ page }) => {
    const { feed } = await open(page);
    await feed.pressKey('m');
    await expect(nativeViewer(page)).toBeVisible();
    await expect(viewer(page)).toHaveCount(0);
  });
});

for (const { linkAt, imageAt, at, start } of [
  { linkAt: 1, imageAt: 0, at: 2, start: '2 of 2 · Post 2/4' },
  { linkAt: 0, imageAt: 1, at: 1, start: '1 of 2 · Post 1/4' },
]) {
  test.describe(`a thread with a link card in post ${linkAt + 1}`, () => {
    test.use({
      world: worldBuilder()
        .withAccounts()
        .withFeed(3)
        .withSelfThread({ length: 4, linkAt, imageAt }),
      settings,
    });

    test('m shows its preview; Enter and a click open the link', async ({ page }) => {
      await recordLinks(page);
      const { feed, thread } = await open(page);
      if (at > 1) await select(feed, thread, at);
      await feed.pressKey('m');
      await expect(position(page)).toHaveText(start);
      const card = viewer(page).getByRole('link', { name: 'Field day notes' });
      await expect(card).toContainText('notes.example.test');
      await expect(card.locator('img')).toBeVisible();

      const target = '_blank https://notes.example.test/field-day';
      await page.keyboard.press('Enter');
      expect(await followed(page)).toEqual([target]);
      await card.click();
      expect(await followed(page)).toEqual([target, target]);
      await expect(position(page)).toHaveText(start);
    });
  });
}

test.describe('i in a thread with a link in its second post and an image in its third', () => {
  test.use({
    world: worldBuilder()
      .withAccounts()
      .withFeed(3)
      .withSelfThread({ length: 4, linkAt: 1, imageAt: 2 }),
    settings,
  });

  test("opens the selected post's own link, never an image", async ({ page }) => {
    const { feed, thread } = await open(page);
    await recordLinks(page);
    await feed.pressKey('i');
    await page.waitForTimeout(300);
    expect(await followed(page)).toEqual([]);

    await select(feed, thread, 2);
    await feed.pressKey('i');
    await expect
      .poll(() => followed(page))
      .toEqual(['_blank https://notes.example.test/field-day']);

    await select(feed, thread, 3);
    await feed.pressKey('i');
    await page.waitForTimeout(300);
    expect(await followed(page)).toHaveLength(1);
    expect(page.url()).not.toContain('/post/');
  });
});

// m shows a link's preview as it shows an image, never its page: `i` opens that
for (const [what, linkWorld, label] of [
  ['an ordinary post', worldBuilder().withAccounts().withFeed(3).withLink(0), ''],
  [
    "a thread's first post only",
    worldBuilder().withAccounts().withFeed(3).withSelfThread({ length: 4, linkAt: 0 }),
    'Post 1/4',
  ],
] as const) {
  test.describe(`a link card in ${what}`, () => {
    test.use({ world: linkWorld, settings });

    test('m shows its preview and opens no tab', async ({ page, context }) => {
      const feed = new FeedPage(page);
      if (label) await open(page);
      else await expect(page.locator('.item-selection-active')).toHaveCount(1);
      const pages = context.pages().length;
      await feed.pressKey('m');
      const card = viewer(page).getByRole('link', { name: 'Field day notes' });
      await expect(card).toContainText('Schedule and what to bring.');
      await expect(card).toContainText('notes.example.test');
      await expect(position(page)).toHaveText(label);
      await page.waitForTimeout(500);
      expect(context.pages()).toHaveLength(pages);
      await feed.pressKey('m');
      await expect(viewer(page)).toHaveCount(0);
    });
  });
}

test.describe('a thread shown from a later post', () => {
  test.use({
    // The filter leaves only the later posts, which all have the word
    world: world([0, 1], 3),
    settings,
    gmValues: {
      bluesky_state: JSON.stringify({
        filter: 'radiator',
        seen: {},
        lastUpdated: '2026-06-01T15:00:00.000Z',
      }),
    },
  });

  test("m and a click show the first post's image, which the script renders", async ({ page }) => {
    const { feed, thread } = await open(page, 3);
    await expect(thread.proactiveRoot).toHaveCount(1);
    await feed.pressKey('m');
    await expect(position(page)).toHaveText('1 of 2 · Post 1/3');
    await page.keyboard.press('Escape');
    await thread.unrolledPosts.first().locator('a.sidecar-embed-image').click();
    await expect(position(page)).toHaveText('2 of 2 · Post 2/3');
  });
});
