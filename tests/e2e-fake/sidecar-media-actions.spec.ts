/**
 * The replies sidecar's embedded media and its like / repost buttons, against the fake Bluesky.
 *
 * The first feed post has one reply for each kind of embed (images, a video, a link card, quotes
 * with and without media, and quotes that can't be shown). The second feed post, which the quotes
 * quote, has a photo of its own. Like and repost go through the script's API login to the fake
 * PDS, so the world shows whether the right record was written.
 */

import type { Locator, Page } from '@playwright/test';
import { NO_LOGIN_IDENTIFIER, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';
import { selectedNumber } from './helpers';

const EMBEDS = [
  'image',
  'images',
  'video',
  'link',
  'quote',
  'quoteWithImage',
  'quoteBlocked',
  'quoteNotFound',
  'quoteDetached',
];
const QUOTED = 1; // feed index of the post the quotes quote, "(post 2)"

const world = () =>
  worldBuilder()
    .withAccounts()
    .withFeed(3)
    .withImage(QUOTED, 'teapot-sketch')
    .withReplies(0, EMBEDS.length, { embeds: EMBEDS, quoteOf: QUOTED });

/**
 * These tests click, and a click moves Playwright's mouse over the post. With hover-to-focus on
 * (the default), that hover focuses the reply (or the feed post) 100 ms later, which moves the
 * selection and can swap the sidecar's content, so the tests passed only when their next steps
 * ran inside that window (100 ms, or 500 ms after the page's first scroll). They are about clicks,
 * not hover, so they turn it off.
 */
const NO_HOVER = { hoverToFocus: false };

test.use({ world: world(), settings: { showReplySidecar: true, ...NO_HOVER } });

const rkey = (uri: string) => uri.split('/').pop()!;

/** The sidecar post of reply `n` (1-based) to the first feed post. */
const reply = (page: Page, n: number) =>
  new ThreadPage(page).replies.filter({ hasText: `(reply ${n})` });

/** Wait for the sidecar to list every reply. */
async function sidecarReady(page: Page) {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  await expect(new ThreadPage(page).replies).toHaveCount(EMBEDS.length);
}

/** The URI of reply `n`, and its post in the world. */
const replyPost = (fake: Fake, n: number) => {
  const uri = fake.refs.replies[0][n - 1];
  return { uri, post: () => fake.world.posts.get(uri) };
};

/** Has the image finished loading with real pixels? */
const loaded = (img: Locator) =>
  img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0);

test.describe('sidecar embeds', () => {
  test('shows images, video, link cards and quotes', async ({ page, fake }) => {
    await sidecarReady(page);
    const quotedRkey = rkey(fake.refs.feed[QUOTED]);

    // One image: a link to the full size, the thumbnail with its alt text
    const single = reply(page, 1).locator('.sidecar-embed-images[data-count="1"] a');
    await expect(single).toHaveCount(1);
    await expect(single).toHaveAttribute('href', /feed_fullsize\/.+\/garden-tomatoes@jpeg$/);
    await expect(single).toHaveAttribute('target', '_blank');
    const singleImg = single.locator('img');
    await expect(singleImg).toHaveAttribute('src', /feed_thumbnail\/.+\/garden-tomatoes@jpeg$/);
    await expect(singleImg).toHaveAttribute('alt', 'Tomatoes on the vine');
    await expect.poll(() => loaded(singleImg)).toBe(true);

    // Four images in a grid
    const grid = reply(page, 2).locator('.sidecar-embed-images[data-count="4"]');
    await expect(grid.locator('a.sidecar-embed-image')).toHaveCount(4);
    await expect(grid.locator('img[alt="A pencil sketch of a teapot"]')).toHaveCount(1);

    // Video: the poster with a play mark, linking to the post
    const video = reply(page, 3).locator('a.sidecar-embed-video');
    await expect(video).toHaveAttribute(
      'href',
      new RegExp(`/post/${rkey(fake.refs.replies[0][2])}$`)
    );
    await expect(video.locator('img')).toHaveAttribute(
      'src',
      /video\.bsky\.app\/.+thumbnail\.jpg$/
    );
    await expect(video.locator('img')).toHaveAttribute('alt', 'A clip of the ridge');
    await expect.poll(() => loaded(video.locator('img'))).toBe(true);
    await expect(video.locator('.sidecar-embed-video-play')).toBeVisible();

    // Link card: thumbnail, title, description and domain, opening in a new tab
    const card = reply(page, 4).locator('a.sidecar-embed-external');
    await expect(card).toHaveAttribute('href', 'https://notes.example.test/field-day');
    await expect(card).toHaveAttribute('target', '_blank');
    await expect(card.locator('.sidecar-external-title')).toHaveText('Field day notes');
    await expect(card.locator('.sidecar-external-description')).toHaveText(
      'Schedule and what to bring.'
    );
    await expect(card.locator('.sidecar-external-domain')).toHaveText('notes.example.test');
    await expect.poll(() => loaded(card.locator('.sidecar-external-thumb img'))).toBe(true);

    // Quote: the quoted post's author, text and its own photo, linking to the quoted post
    const quote = reply(page, 5).locator('a.sidecar-embed-quote');
    await expect(quote).toHaveAttribute('href', new RegExp(`/post/${quotedRkey}$`));
    await expect(quote).toContainText('(post 2)');
    await expect(quote.locator('.sidecar-quote-images img')).toHaveCount(1);
    await expect(quote.locator('.sidecar-quote-images img')).toHaveAttribute('alt', 'A photo');

    // Quote with media: the photo beside the quote, then the quote
    const withMedia = reply(page, 6);
    await expect(withMedia.locator('.sidecar-embed-images img')).toHaveAttribute(
      'alt',
      'A sliced sourdough loaf'
    );
    await expect(withMedia.locator('a.sidecar-embed-quote')).toHaveAttribute(
      'href',
      new RegExp(`/post/${quotedRkey}$`)
    );

    // Quotes that can't be shown get a short label, and no link
    for (const [n, label] of [
      [7, 'Blocked post'],
      [8, 'Deleted post'],
      [9, 'Removed by author'],
    ] as const) {
      const unavailable = reply(page, n).locator('.sidecar-embed-quote-unavailable');
      await expect(unavailable).toHaveText(label);
      await expect(reply(page, n).locator('a.sidecar-embed-quote')).toHaveCount(0);
    }
  });

  test('the post-view modal shows the same embeds', async ({ page }) => {
    await sidecarReady(page);
    await new FeedPage(page).pressKey('v');
    const replies = page.locator('.post-view-modal-sidecar');
    await expect(replies.locator('.sidecar-post')).toHaveCount(EMBEDS.length);
    await expect(replies.locator('a.sidecar-embed-video')).toHaveCount(1);
    await expect(replies.locator('.sidecar-embed-images[data-count="4"] img')).toHaveCount(4);
    await expect(replies.locator('.sidecar-embed-quote-unavailable')).toHaveCount(3);
  });
});

test.describe('sidecar like and repost', () => {
  test('like toggles the state and count, and writes and deletes the like', async ({
    page,
    fake,
  }) => {
    await sidecarReady(page);
    const { post } = replyPost(fake, 1);
    const count = post().likeCount;
    const like = reply(page, 1).locator('button.sidecar-action[data-action="like"]');
    await expect(like).toHaveAttribute('aria-pressed', 'false');
    await expect(like).toHaveAccessibleName(`Like (${count} like${count === 1 ? '' : 's'})`);
    await expect(like.locator('.sidecar-count-label')).toHaveText(String(count));

    await like.click();
    await expect(like).toHaveAttribute('aria-pressed', 'true');
    await expect(like.locator('.sidecar-count-label')).toHaveText(String(count + 1));
    await expect(like.locator('svg.bsky-nav-icon-liked')).toHaveCount(1);
    await expect.poll(() => post().viewer.like).toMatch(/\/app\.bsky\.feed\.like\//);
    expect(post().likeCount).toBe(count + 1);
    // The click neither selected nor opened anything
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    expect(page.url()).not.toContain('/post/');

    await expect(like).not.toHaveClass(/sidecar-action-pending/);
    await like.click();
    await expect(like).toHaveAttribute('aria-pressed', 'false');
    await expect(like.locator('.sidecar-count-label')).toHaveText(String(count));
    await expect.poll(() => post().viewer.like).toBeUndefined();
    expect(post().likeCount).toBe(count);
  });

  test('repost toggles the state and count, and writes and deletes the repost', async ({
    page,
    fake,
  }) => {
    await sidecarReady(page);
    const { uri, post } = replyPost(fake, 2);
    const count = post().repostCount;
    const repost = reply(page, 2).locator('button.sidecar-action[data-action="repost"]');
    const menuItem = (name: string) =>
      page.locator('.bsky-nav-sidecar-repost-menu').getByRole('menuitem', { name });
    await expect(repost).toHaveAttribute('data-on', 'false');

    await repost.click();
    await menuItem('Repost').click();
    await expect(repost).toHaveAttribute('data-on', 'true');
    await expect(repost).toHaveAccessibleName(/^Undo repost/);
    await expect(repost.locator('.sidecar-count-label')).toHaveText(String(count + 1));
    await expect.poll(() => post().viewer.repost).toMatch(/\/app\.bsky\.feed\.repost\//);
    const mine = () =>
      fake.world.timeline.filter(
        (e) => typeof e === 'object' && e.repostOf === uri && e.by === fake.world.me
      ).length;
    expect(mine()).toBe(1);

    await expect(repost).not.toHaveClass(/sidecar-action-pending/);
    await repost.click();
    await menuItem('Undo repost').click();
    await expect(repost).toHaveAttribute('data-on', 'false');
    await expect(repost.locator('.sidecar-count-label')).toHaveText(String(count));
    await expect.poll(() => post().viewer.repost).toBeUndefined();
    expect(mine()).toBe(0);
  });

  test('Enter on a focused like button likes without opening the post', async ({ page, fake }) => {
    await sidecarReady(page);
    const { post } = replyPost(fake, 3);
    const like = reply(page, 3).locator('button.sidecar-action[data-action="like"]');
    await like.focus();
    await page.keyboard.press('Enter');
    await expect(like).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => post().viewer.like).toBeTruthy();
    expect(page.url()).not.toContain('/post/');
  });

  test('l likes the focused sidecar reply through the same button', async ({ page, fake }) => {
    await sidecarReady(page);
    const feed = new FeedPage(page);
    const { post } = replyPost(fake, 1);
    await feed.pressKey('ArrowRight');
    await expect(new ThreadPage(page).focusedReply).toContainText('(reply 1)');
    await feed.pressKey('l');
    const like = reply(page, 1).locator('button.sidecar-action[data-action="like"]');
    await expect(like).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => post().viewer.like).toBeTruthy();
  });

  test('a failed like puts the old state back and says so', async ({ page, fake }) => {
    await sidecarReady(page);
    const { post } = replyPost(fake, 1);
    const count = post().likeCount;
    await page.route('**/xrpc/com.atproto.repo.createRecord', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ error: 'InternalServerError', message: 'down' }),
      })
    );
    const like = reply(page, 1).locator('button.sidecar-action[data-action="like"]');
    await like.click();
    await expect(page.locator('.bsky-nav-status-toast-error')).toHaveText("Couldn't like the post");
    await expect(like).toHaveAttribute('aria-pressed', 'false');
    await expect(like.locator('.sidecar-count-label')).toHaveText(String(count));
    expect(post().viewer.like).toBeUndefined();
    expect(post().likeCount).toBe(count);
  });
});

test.describe('sidecar like and repost without an API login', () => {
  test.use({
    world: world(),
    settings: { showReplySidecar: true, atprotoIdentifier: NO_LOGIN_IDENTIFIER, ...NO_HOVER },
  });

  test('like is display-only and says why', async ({ page, fake }) => {
    await sidecarReady(page);
    const { post } = replyPost(fake, 1);
    const like = reply(page, 1).locator('button.sidecar-action[data-action="like"]');
    await expect(like).toBeDisabled();
    await expect(like).toHaveAttribute('title', /App Password/);
    await like.click({ force: true });
    await expect(page.locator('.bsky-nav-status-toast-warning')).toContainText('App Password');
    await expect(like).toHaveAttribute('aria-pressed', 'false');
    expect(post().viewer.like).toBeUndefined();
  });

  test("the repost menu's Repost is disabled with the reason; Quote post isn't", async ({
    page,
    fake,
  }) => {
    await sidecarReady(page);
    const { uri, post } = replyPost(fake, 1);
    const repost = reply(page, 1).locator('button.sidecar-action[data-action="repost"]');
    // The button itself opens the menu: Quote post needs no login
    await expect(repost).toBeEnabled();
    await repost.click();
    const menu = page.locator('.bsky-nav-sidecar-repost-menu');
    const repostItem = menu.getByRole('menuitem', { name: 'Repost' });
    await expect(repostItem).toHaveAttribute('aria-disabled', 'true');
    await expect(repostItem).toHaveAccessibleDescription(/App Password/);
    await expect(repostItem).toContainText('App Password');
    // Choosing it does nothing
    await repostItem.click({ force: true });
    await expect(menu).toBeVisible();
    await expect(repost).toHaveAttribute('data-on', 'false');
    expect(post().viewer.repost).toBeUndefined();
    const quoteItem = menu.getByRole('menuitem', { name: 'Quote post' });
    await expect(quoteItem).not.toHaveAttribute('aria-disabled', 'true');
    await quoteItem.click();
    await expect(page).toHaveURL(new RegExp(`/post/${uri.split('/').pop()}$`));
    await expect(page.locator('[data-testid=composePostView]')).toBeVisible();
  });
});

test.describe('unrolled thread posts', () => {
  const threadWorld = worldBuilder()
    .withAccounts()
    .withFeed(3)
    .withSelfThread({ length: 3, imageAt: 1 });
  test.use({ world: threadWorld, settings: { unrollThreads: true, ...NO_HOVER } });

  test('show the image and like without opening the post', async ({ page, fake }) => {
    const thread = new ThreadPage(page);
    await expect(thread.unrolledPosts).toHaveCount(2);
    const second = thread.unrolledPosts.filter({ hasText: '(2/3)' });
    await expect(second.locator('.sidecar-embed-images img')).toHaveAttribute('alt', 'A photo');

    const uri = fake.refs.selfThread[1];
    const like = second.locator('button.sidecar-action[data-action="like"]');
    await like.click();
    await expect(like).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => fake.world.posts.get(uri).viewer.like).toBeTruthy();
    await page.waitForTimeout(500);
    expect(page.url()).not.toContain('/post/');
  });
});
