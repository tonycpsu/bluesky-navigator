/**
 * "Fit posts to screen" (src/fitPosts.js, the Fit Posts rules in src/assets/css/style.css)
 * against the fake Bluesky, at the default 1280x720 desktop viewport: a post taller than the
 * visible screen gets its media scaled down until the whole post, action buttons included,
 * fits; if shrinking the media to its floor isn't enough, the post scrolls inside.
 */

import type { Locator, Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';

// The post the bug was reported on: one portrait image, declared 1053x1340.
const IMAGE = { width: 1053, height: 1340 };
const RATIO = IMAGE.width / IMAGE.height;
// fitPosts.js: media isn't shrunk below this height, and overflow up to FIT_SCROLL_SLACK is none
const MIN_MEDIA_HEIGHT = 150;
const SLACK = 4;
// Short lines, under bsky.app's 300 characters; twenty-four are far taller than the screen
const lines = (n: number) => Array.from({ length: n }, (_, i) => `Line ${i + 1}`).join('\n');
const LONG_TEXT = lines(24);
// Enough text that the image can't keep a fixed 70% share of the screen and still fit
const MEDIUM_TEXT = lines(8);

const portraitWorld = (text?: string) => {
  const builder = worldBuilder()
    .withAccounts()
    .withFeed(3)
    .withImage(0, 'ridge-sunrise', IMAGE)
    .withReplies(0, 3);
  return text ? builder.withText(0, text) : builder;
};

/** Open a post's thread page (the fixture starts on the home feed). */
const openThread = async (page: Page, uri: string) => {
  const [, , did, , postRkey] = uri.split('/');
  await page.goto(`https://bsky.app/profile/${did}/post/${postRkey}`);
  await expect(page.locator('.item-selection-active')).toContainText('(post 1)');
};

/** The fit height fitPosts.js publishes, in px. */
const fitHeight = (page: Page) =>
  page.evaluate(() =>
    parseFloat(document.documentElement.style.getPropertyValue('--bsky-nav-fit-height'))
  );

/** The post's media box: the outermost inline aspect-ratio element holding its image. */
const mediaBox = (post: Locator) =>
  post.locator('[style*="aspect-ratio"]:has(img)').filter({ visible: true }).first();

/** The box's size, the post's height and scroll state, and the like button's place in the post. */
const measure = (post: Locator) =>
  post.evaluate((item) => {
    const box = [...item.querySelectorAll('[style*="aspect-ratio"]')].find((el) =>
      el.querySelector('img')
    )!;
    const media = box.getBoundingClientRect();
    const rect = item.getBoundingClientRect();
    const like = item.querySelector('[data-testid="likeBtn"]')!.getBoundingClientRect();
    return {
      mediaWidth: media.width,
      mediaHeight: media.height,
      itemHeight: rect.height,
      overflow: item.scrollHeight - item.clientHeight,
      scrollTop: item.scrollTop,
      likeInside: like.top >= rect.top && like.bottom <= rect.bottom,
      columnWidth: box.parentElement!.getBoundingClientRect().width,
    };
  });

/** Scroll the page (not the post) so the post's top is at the top of the visible area. */
const scrollPageTo = (post: Locator) =>
  post.evaluate((item) => item.scrollIntoView({ block: 'start' }));

test.describe('a thread page anchor post with a tall image', () => {
  const world = portraitWorld();
  const refs = world.refs();
  test.use({ world, settings: { fitPostsToScreen: true } });

  test('fits whole within the cap, its image scaled down in proportion', async ({ page }) => {
    await openThread(page, refs.feed[0]);
    const anchor = page.locator('.item-selection-active');
    await expect(mediaBox(anchor)).toBeVisible();
    const cap = await fitHeight(page);
    await expect.poll(async () => (await measure(anchor)).overflow).toBeLessThanOrEqual(SLACK);
    const m = await measure(anchor);
    expect(m.itemHeight).toBeLessThanOrEqual(cap);
    expect(m.scrollTop).toBe(0);
    expect(m.likeInside).toBe(true);
    // Scaled down from the full column width, keeping its aspect ratio.
    expect(m.mediaWidth).toBeLessThan(m.columnWidth - 1);
    expect(m.mediaHeight).toBeGreaterThanOrEqual(MIN_MEDIA_HEIGHT);
    expect(Math.abs(m.mediaWidth / m.mediaHeight - RATIO) / RATIO).toBeLessThanOrEqual(0.02);
    // With the post at the top of the visible area, its buttons show without scrolling inside it.
    await scrollPageTo(anchor);
    await expect(anchor.getByTestId('likeBtn')).toBeInViewport({ ratio: 1 });
    expect((await measure(anchor)).scrollTop).toBe(0);
  });
});

test.describe('a feed post with a tall image and a few lines of text', () => {
  test.use({ world: portraitWorld(MEDIUM_TEXT), settings: { fitPostsToScreen: true } });

  test('fits whole within the cap, its image in proportion', async ({ page }) => {
    const post = page.locator('[data-testid^="feedItem-by-"]', { hasText: '(post 1)' });
    await expect(mediaBox(post)).toBeVisible();
    const cap = await fitHeight(page);
    await expect.poll(async () => (await measure(post)).overflow).toBeLessThanOrEqual(SLACK);
    const m = await measure(post);
    expect(m.itemHeight).toBeLessThanOrEqual(cap);
    expect(m.likeInside).toBe(true);
    expect(Math.abs(m.mediaWidth / m.mediaHeight - RATIO) / RATIO).toBeLessThanOrEqual(0.02);
    await scrollPageTo(post);
    await expect(post.getByTestId('likeBtn')).toBeInViewport({ ratio: 1 });
  });
});

// Shrinking the image to its floor isn't enough here, so the post scrolls inside. bsky.app
// gives the anchor's wrapper an inline overflow: hidden, which used to beat the cap's
// overflow-y: auto and left the buttons cut off with no way to scroll to them.
test.describe('a thread page anchor post with a tall image and long text', () => {
  const world = portraitWorld(LONG_TEXT);
  const refs = world.refs();
  test.use({ world, settings: { fitPostsToScreen: true } });

  test('shrinks the image to its floor, then scrolls inside to its buttons', async ({ page }) => {
    await openThread(page, refs.feed[0]);
    const anchor = page.locator('.item-selection-active');
    const like = anchor.getByTestId('likeBtn');
    await expect(mediaBox(anchor)).toBeVisible();
    await expect
      .poll(async () => Math.round((await measure(anchor)).mediaHeight))
      .toBeLessThanOrEqual(MIN_MEDIA_HEIGHT + 1);
    const m = await measure(anchor);
    expect(m.mediaHeight).toBeGreaterThanOrEqual(MIN_MEDIA_HEIGHT - 1);
    expect(Math.abs(m.mediaWidth / m.mediaHeight - RATIO) / RATIO).toBeLessThanOrEqual(0.02);
    await expect(anchor).toHaveClass(/bsky-nav-fit-more/);
    await scrollPageTo(anchor);
    const box = (await anchor.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 2000);
    await expect.poll(async () => (await measure(anchor)).scrollTop).toBeGreaterThan(0);
    await expect.poll(async () => (await measure(anchor)).likeInside).toBe(true);
    await expect(like).toBeInViewport({ ratio: 1 });
  });
});

test.describe('with the setting off', () => {
  const world = portraitWorld();
  const refs = world.refs();
  test.use({ world });

  test("the anchor post's image keeps bsky.app's size", async ({ page }) => {
    await openThread(page, refs.feed[0]);
    const anchor = page.locator('.item-selection-active');
    await expect(mediaBox(anchor)).toBeVisible();
    const m = await measure(anchor);
    expect(Math.abs(m.mediaWidth - m.columnWidth)).toBeLessThanOrEqual(1);
    await expect(anchor.locator('[data-bsky-nav-fit-media]')).toHaveCount(0);
  });
});
