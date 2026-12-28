/**
 * The reply button and the repost menu in the script's post footers (the replies sidecar, the
 * post view's replies, unrolled thread posts), and `p` / `P` on a focused sidecar reply, against
 * the fake Bluesky.
 *
 * Reply, and the repost menu's Quote post, do what `r` does on a focused sidecar reply: open the
 * post's own page, where bsky.app's reply dialog (for a quote, its repost menu's Quote post) opens
 * once the post has loaded. The dialog is bsky.app's composer; nothing is sent.
 */

import type { Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';
import { selectedNumber } from './helpers';

const COMPOSER = '[data-testid=composePostView]';
const REPLIES = 3;
/** Reply 3 is by the post's own author, so the sidecar lists the reply to it too ("to post 2"). */
const LISTED = REPLIES + 1;

test.use({
  world: worldBuilder().withAccounts().withFeed(3).withReplies(0, REPLIES, { nested: 1 }),
  settings: { showReplySidecar: true },
});

const rkey = (uri: string) => uri.split('/').pop()!;

/** The sidecar post of top-level reply `n` (1-based) to the first feed post. */
const reply = (page: Page, n: number) =>
  new ThreadPage(page).replies.filter({ hasText: `(reply ${n})` });

/** A footer's repost button. */
const repostButton = (post: ReturnType<Page['locator']>) =>
  post.locator('button.sidecar-action[data-action="repost"]');

/** The footers' open repost menu, and its items. */
const repostMenu = (page: Page) => page.locator('.bsky-nav-sidecar-repost-menu');
const menuItem = (page: Page, name: string | RegExp) =>
  repostMenu(page).getByRole('menuitem', { name });

/** Wait for the sidecar to list the first post's replies. */
async function sidecarReady(page: Page) {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  await expect(new ThreadPage(page).replies).toHaveCount(LISTED);
}

/**
 * bsky.app's composer, open on the given post's page: a reply shows the post it answers above
 * the editor, a quote shows it as an embed below; either way the composer holds its text.
 */
async function expectComposerFor(page: Page, uri: string, text: string) {
  await expect(page).toHaveURL(new RegExp(`/post/${rkey(uri)}$`));
  const composer = page.locator(COMPOSER);
  await expect(composer).toBeVisible();
  await expect(composer).toContainText(text);
  return composer;
}

/** The editor's placeholder: bsky.app says "Write your reply" for a reply only. */
const isReplyComposer = (page: Page) =>
  page
    .locator(`${COMPOSER} .ProseMirror`)
    .first()
    .evaluate((el) =>
      /reply/i.test(
        el.querySelector('[data-placeholder]')?.getAttribute('data-placeholder') ?? el.outerHTML
      )
    );

test.describe('the reply button', () => {
  test('opens the reply on its page with bsky.app reply dialog', async ({ page, fake }) => {
    await sidecarReady(page);
    const button = reply(page, 1).locator('button.sidecar-compose[data-compose="reply"]');
    const count = fake.world.posts.get(fake.refs.topLevelReplies[0][0]).replyCount;
    await expect(button).toHaveAccessibleName(`Reply (${count} repl${count === 1 ? 'y' : 'ies'})`);
    await button.click();
    await expectComposerFor(page, fake.refs.topLevelReplies[0][0], '(reply 1)');
    expect(await isReplyComposer(page)).toBe(true);
  });

  test("doesn't drill in; the › marker beside it does", async ({ page, fake }) => {
    await sidecarReady(page);
    const panel = new ThreadPage(page).panel;
    await reply(page, 2).locator('button.sidecar-drill-marker').click();
    await expect(panel.locator('.sidecar-breadcrumb')).toBeVisible();
    await expect(panel.locator('.sidecar-drill-pinned')).toContainText('(reply 2)');
    // Drilled, the pinned reply's reply button still replies
    await panel
      .locator('.sidecar-drill-pinned button.sidecar-compose[data-compose="reply"]')
      .click();
    await expectComposerFor(page, fake.refs.topLevelReplies[0][1], '(reply 2)');
  });

  test('in the post view closes it, then replies', async ({ page, fake }) => {
    await sidecarReady(page);
    await new FeedPage(page).pressKey('v');
    const modal = page.locator('.post-view-modal');
    const modalReply = page
      .locator('.post-view-modal-sidecar .sidecar-post')
      .filter({ hasText: '(reply 3)' });
    await modalReply.locator('button.sidecar-compose[data-compose="reply"]').click();
    await expect(modal).toHaveCount(0);
    await expectComposerFor(page, fake.refs.topLevelReplies[0][2], '(reply 3)');
  });
});

test.describe("the repost menu's Quote post", () => {
  test("opens the reply's page with bsky.app's quote dialog", async ({ page, fake }) => {
    await sidecarReady(page);
    await repostButton(reply(page, 2)).click();
    await menuItem(page, 'Quote post').click();
    await expect(repostMenu(page)).toHaveCount(0);
    await expectComposerFor(page, fake.refs.topLevelReplies[0][1], '(reply 2)');
    expect(await isReplyComposer(page)).toBe(false);
  });

  test('on the page of the post it quotes, quotes it there', async ({ page, fake }) => {
    // The thread page of reply 1: selecting its own reply (1.1) shows reply 1, the page's post,
    // in the sidecar as the post it replies to
    const replyUri = fake.refs.topLevelReplies[0][0];
    const [, , did, , id] = replyUri.split('/');
    // By handle, as bsky.app's own links have it: the script compares the page's path
    const { handle } = fake.world.accounts.get(did);
    await page.goto(`https://bsky.app/profile/${handle}/post/${id}`);
    const panel = new ThreadPage(page).panel;
    const feed = new FeedPage(page);
    // Selected on arrival: reply 1, the page's post; then its own reply below it
    await expect(page.locator('.item-selection-active')).toContainText('(reply 1)');
    await feed.pressKey('j');
    await expect(page.locator('.item-selection-active')).toContainText('(reply 1.1)');
    const parent = panel.locator('.sidecar-parent .sidecar-post').filter({ hasText: '(reply 1)' });
    await expect(parent).toHaveCount(1);
    const url = page.url();
    await repostButton(parent).click();
    await menuItem(page, 'Quote post').click();
    await expect(page.locator(COMPOSER)).toBeVisible();
    await expect(page.locator(COMPOSER)).toContainText('(reply 1)');
    expect(page.url()).toBe(url);
  });

  test('in the post view closes it, then quotes', async ({ page, fake }) => {
    await sidecarReady(page);
    await new FeedPage(page).pressKey('v');
    const modalReply = page
      .locator('.post-view-modal-sidecar .sidecar-post')
      .filter({ hasText: '(reply 3)' });
    await repostButton(modalReply).click();
    await menuItem(page, 'Quote post').click();
    await expect(page.locator('.post-view-modal')).toHaveCount(0);
    await expectComposerFor(page, fake.refs.topLevelReplies[0][2], '(reply 3)');
  });
});

test.describe('the repost menu', () => {
  test('opens on click with Repost, or Undo repost once reposted', async ({ page, fake }) => {
    await sidecarReady(page);
    const button = repostButton(reply(page, 1));
    const count = fake.world.posts.get(fake.refs.topLevelReplies[0][0]).repostCount;
    await expect(button).toHaveAttribute('aria-haspopup', 'menu');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toHaveAccessibleName(/^Repost or quote post/);
    await expect(repostMenu(page)).toHaveCount(0);

    await button.click();
    await expect(repostMenu(page)).toHaveAttribute('role', 'menu');
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await expect(button).toHaveAttribute(
      'aria-controls',
      (await repostMenu(page).getAttribute('id'))!
    );
    const items = repostMenu(page).getByRole('menuitem');
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toHaveAccessibleName('Repost');
    await expect(items.nth(1)).toHaveAccessibleName('Quote post');
    // The keyboard is in the menu, on its first item
    await expect(items.nth(0)).toBeFocused();
    // Anchored to the button: just below it, at its left edge
    const b = (await button.boundingBox())!;
    const m = (await repostMenu(page).boundingBox())!;
    expect(Math.abs(m.y - (b.y + b.height))).toBeLessThan(12);
    expect(Math.abs(m.x - b.x)).toBeLessThan(12);

    // Repost: the toggle, through the API (bsky.app doesn't show this post)
    await menuItem(page, 'Repost').click();
    await expect(repostMenu(page)).toHaveCount(0);
    await expect(button).toHaveAttribute('data-on', 'true');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toHaveAccessibleName(/^Undo repost or quote post/);
    await expect(button.locator('.sidecar-count-label')).toHaveText(String(count + 1));
    await expect
      .poll(() => fake.world.posts.get(fake.refs.topLevelReplies[0][0]).viewer.repost)
      .toBeTruthy();
    await expect(button).not.toHaveClass(/sidecar-action-pending/);

    // Reposted: the first item undoes it
    await button.click();
    await expect(repostMenu(page).getByRole('menuitem').first()).toHaveAccessibleName(
      'Undo repost'
    );
    await menuItem(page, 'Undo repost').click();
    await expect(button).toHaveAttribute('data-on', 'false');
    await expect
      .poll(() => fake.world.posts.get(fake.refs.topLevelReplies[0][0]).viewer.repost)
      .toBeUndefined();
    // Nothing was opened along the way
    expect(page.url()).not.toContain('/post/');
  });

  test('clicking the button again closes it', async ({ page }) => {
    await sidecarReady(page);
    const button = repostButton(reply(page, 1));
    await button.click();
    await expect(repostMenu(page)).toBeVisible();
    await button.click();
    await expect(repostMenu(page)).toHaveCount(0);
    await expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  test('Escape closes it and hands the keyboard back to the button', async ({ page }) => {
    await sidecarReady(page);
    const button = repostButton(reply(page, 1));
    await button.click();
    await expect(menuItem(page, 'Repost')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(repostMenu(page)).toHaveCount(0);
    await expect(button).toBeFocused();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    // The sidecar stays open (Escape didn't reach the script)
    await expect(new ThreadPage(page).replies).toHaveCount(LISTED);
  });

  test('a click outside closes it, doing nothing', async ({ page, fake }) => {
    await sidecarReady(page);
    const button = repostButton(reply(page, 1));
    await button.click();
    await expect(repostMenu(page)).toBeVisible();
    await reply(page, 3).locator('.sidecar-post-content').click();
    await expect(repostMenu(page)).toHaveCount(0);
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toHaveAttribute('data-on', 'false');
    await expect(menuItem(page, /./)).toHaveCount(0);
    expect(fake.world.posts.get(fake.refs.topLevelReplies[0][0]).viewer.repost).toBeUndefined();
  });

  test('works from the keyboard, keeping its keys from the shortcuts', async ({ page, fake }) => {
    await sidecarReady(page);
    const feed = new FeedPage(page);
    const button = repostButton(reply(page, 2));
    // Enter on the focused button opens it
    await button.focus();
    await page.keyboard.press('Enter');
    const repost = menuItem(page, 'Repost');
    const quote = menuItem(page, 'Quote post');
    await expect(repost).toBeFocused();
    // Arrows and j/k move, wrapping; none of them moves the script's selection
    await page.keyboard.press('ArrowDown');
    await expect(quote).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(repost).toBeFocused();
    await page.keyboard.press('k');
    await expect(quote).toBeFocused();
    await page.keyboard.press('j');
    await expect(repost).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(quote).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(repost).toBeFocused();
    expect(await selectedNumber(feed)()).toBe(1);
    // Other shortcuts don't run either (l would like the post, P repost it)
    await page.keyboard.press('l');
    await page.keyboard.press('P');
    await expect(repostMenu(page)).toBeVisible();
    // Space chooses: Repost, handing the keyboard back to the button
    await page.keyboard.press(' ');
    await expect(repostMenu(page)).toHaveCount(0);
    await expect(button).toHaveAttribute('data-on', 'true');
    await expect(button).toBeFocused();
    await expect
      .poll(() => fake.world.posts.get(fake.refs.topLevelReplies[0][1]).viewer.repost)
      .toBeTruthy();
    expect(fake.world.posts.get(fake.refs.feed[0]).viewer.like).toBeUndefined();
    expect(fake.world.posts.get(fake.refs.feed[0]).viewer.repost).toBeUndefined();
    expect(page.url()).not.toContain('/post/');
    // Enter on Quote post quotes
    await expect(button).not.toHaveClass(/sidecar-action-pending/);
    await page.keyboard.press('Enter');
    await expect(repost).toBeFocused();
    await page.keyboard.press('End');
    await expect(quote).toBeFocused();
    await page.keyboard.press('Enter');
    await expectComposerFor(page, fake.refs.topLevelReplies[0][1], '(reply 2)');
    expect(await isReplyComposer(page)).toBe(false);
  });
});

test.describe('keys on a focused sidecar reply', () => {
  test('P reposts it, without leaving the page', async ({ page, fake }) => {
    await sidecarReady(page);
    const feed = new FeedPage(page);
    await feed.pressKey('ArrowRight');
    await expect(new ThreadPage(page).focusedReply).toContainText('(reply 1)');
    const post = () => fake.world.posts.get(fake.refs.topLevelReplies[0][0]);
    await feed.pressKey('P');
    const repost = repostButton(reply(page, 1));
    await expect(repost).toHaveAttribute('data-on', 'true');
    // Straight away, no menu
    await expect(repostMenu(page)).toHaveCount(0);
    await expect.poll(() => post().viewer.repost).toBeTruthy();
    // P only reposts: again, it leaves the repost
    await feed.pressKey('P');
    await page.waitForTimeout(300);
    await expect(repost).toHaveAttribute('data-on', 'true');
    expect(post().viewer.repost).toBeTruthy();
    expect(page.url()).not.toContain('/post/');
    // The feed post's own repost is untouched
    expect(fake.world.posts.get(fake.refs.feed[0]).viewer.repost).toBeUndefined();
  });

  test('p opens its repost menu; Escape closes it, leaving the reply focused', async ({
    page,
    fake,
  }) => {
    await sidecarReady(page);
    const feed = new FeedPage(page);
    await feed.pressKey('ArrowRight');
    await feed.pressKey('ArrowDown');
    await expect(new ThreadPage(page).focusedReply).toContainText('(reply 2)');
    await feed.pressKey('p');
    // Its own footer's menu, not bsky.app's for the feed post
    await expect(repostButton(reply(page, 2))).toHaveAttribute('aria-expanded', 'true');
    await expect(menuItem(page, 'Repost')).toBeFocused();
    await expect(page.locator('[role="menuitem"][data-testid^="repostDropdown"]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(repostMenu(page)).toHaveCount(0);
    // The keyboard is back with the script's navigation
    await feed.pressKey('ArrowUp');
    await expect(new ThreadPage(page).focusedReply).toContainText('(reply 1)');
    // Again, and Quote post quotes it
    await feed.pressKey('p');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expectComposerFor(page, fake.refs.topLevelReplies[0][0], '(reply 1)');
    expect(await isReplyComposer(page)).toBe(false);
  });

  test("p opens the focused reply's repost menu in the post view too", async ({ page, fake }) => {
    await sidecarReady(page);
    const feed = new FeedPage(page);
    await feed.pressKey('v');
    await expect(page.locator('.post-view-modal-sidecar .sidecar-post')).toHaveCount(LISTED);
    // The first reply is focused on opening
    await expect(page.locator('.post-view-modal-sidecar .modal-item-selected')).toContainText(
      '(reply 1)'
    );
    await page.keyboard.press('p');
    await expect(menuItem(page, 'Repost')).toBeFocused();
    // Escape closes the menu, not the post view
    await page.keyboard.press('Escape');
    await expect(repostMenu(page)).toHaveCount(0);
    await expect(page.locator('.post-view-modal')).toBeVisible();
    // Quote post closes the post view, then quotes
    await page.keyboard.press('p');
    await page.keyboard.press('k');
    await page.keyboard.press('Enter');
    await expect(page.locator('.post-view-modal')).toHaveCount(0);
    await expectComposerFor(page, fake.refs.topLevelReplies[0][0], '(reply 1)');
  });
});

test.describe('unrolled thread posts', () => {
  test.use({
    world: worldBuilder().withAccounts().withFeed(3).withSelfThread({ length: 3 }),
    settings: { unrollThreads: true },
  });

  test("the repost menu's Quote post opens the unrolled post", async ({ page, fake }) => {
    const thread = new ThreadPage(page);
    await expect(thread.unrolledPosts).toHaveCount(2);
    const third = thread.unrolledPosts.filter({ hasText: '(3/3)' });
    await repostButton(third).click();
    await menuItem(page, 'Quote post').click();
    await expectComposerFor(page, fake.refs.selfThread[2], '(3/3)');
    expect(await isReplyComposer(page)).toBe(false);
  });
});
