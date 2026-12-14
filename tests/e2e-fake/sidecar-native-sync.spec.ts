/**
 * Footers and bsky.app's own copy of the same post, against the fake Bluesky.
 *
 * On a post's page bsky.app shows its replies, and the replies sidecar shows them too. Liking or
 * reposting in the sidecar then presses bsky.app's own button for the post (its heart and count
 * stay right), and liking or reposting with bsky.app's buttons updates the sidecar. Where the
 * two disagree, the server decides.
 */

import type { Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';

const REPLIES = 2;

test.use({
  world: worldBuilder().withAccounts().withFeed(3).withReplies(0, REPLIES),
  // These tests click bsky.app's buttons and the sidecar's, and a click moves Playwright's mouse
  // over the post. With hover-to-focus on (the default), hovering bsky.app's copy of a reply
  // selects it 100 ms later, and the sidecar then shows that reply's context instead of the
  // replies, so the tests passed only when their next steps ran inside that window. They are about
  // clicks, not hover, so they turn it off.
  settings: { showReplySidecar: true, hoverToFocus: false },
});

/** Open the first feed post's page and wait for its replies, in bsky.app and the sidecar. */
async function openThread(page: Page, fake: Fake) {
  const [, , did, , id] = fake.refs.feed[0].split('/');
  const { handle } = fake.world.accounts.get(did);
  await page.goto(`https://bsky.app/profile/${handle}/post/${id}`);
  await expect(page.locator('[data-testid^="postThreadItem-by-"]')).toHaveCount(REPLIES + 1);
  await expect(new ThreadPage(page).replies).toHaveCount(REPLIES);
}

/** Reply `n` (1-based): its URI, its post in the world, bsky.app's copy and the sidecar's. */
function replyN(page: Page, fake: Fake, n: number) {
  const uri = fake.refs.topLevelReplies[0][n - 1];
  const native = page.locator('[data-testid^="postThreadItem-by-"]').filter({
    hasText: `(reply ${n})`,
  });
  const sidecar = new ThreadPage(page).replies.filter({ hasText: `(reply ${n})` });
  return {
    uri,
    post: () => fake.world.posts.get(uri),
    native,
    nativeLike: native.locator('button[data-testid="likeBtn"]'),
    nativeRepost: native.locator('button[data-testid="repostBtn"]'),
    like: sidecar.locator('button.sidecar-action[data-action="like"]'),
    repost: sidecar.locator('button.sidecar-action[data-action="repost"]'),
  };
}

/** Choose an item of a footer's repost menu (the script's own, not bsky.app's). */
async function chooseFromRepostMenu(
  page: Page,
  button: ReturnType<typeof replyN>['repost'],
  name: string
) {
  await button.click();
  const menu = page.locator('.bsky-nav-sidecar-repost-menu');
  await expect(menu.getByRole('menuitem').first()).toHaveAccessibleName(name);
  await menu.getByRole('menuitem', { name }).click();
  await expect(menu).toHaveCount(0);
}

/** bsky.app's repost menu's first item ("Repost" / "Undo repost"), read and closed again. */
async function nativeRepostMenuLabel(
  page: Page,
  button: ReturnType<typeof replyN>['nativeRepost']
) {
  await button.click();
  const item = page.locator('[role="menuitem"][data-testid="repostDropdownRepostBtn"]');
  const label = await item.getAttribute('aria-label');
  await page.keyboard.press('Escape');
  await expect(item).toHaveCount(0);
  return label;
}

/** Make the sidecar's footer show a state bsky.app's copy doesn't (a stale footer). */
async function setFooterLiked(like: ReturnType<typeof replyN>['like'], count: number) {
  await like.evaluate((el, n) => {
    el.setAttribute('aria-pressed', 'true');
    el.setAttribute('data-record-uri', '');
    el.setAttribute('data-count', String(n));
  }, count);
}

test.describe('liking and reposting in the sidecar', () => {
  test("presses bsky.app's like button when bsky.app shows the post", async ({ page, fake }) => {
    await openThread(page, fake);
    const r = replyN(page, fake, 1);
    const count = r.post().likeCount;
    const createRecord: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('com.atproto.repo.createRecord')) createRecord.push(req.url());
    });

    await r.like.click();
    await expect(r.like).toHaveAttribute('aria-pressed', 'true');
    await expect(r.like.locator('.sidecar-count-label')).toHaveText(String(count + 1));
    // bsky.app's own copy shows it at once, count included
    await expect(r.nativeLike).toHaveAccessibleName(`Unlike (${count + 1} likes)`);
    await expect.poll(() => r.post().viewer.like).toBeTruthy();
    expect(r.post().likeCount).toBe(count + 1);
    expect(createRecord).toHaveLength(1);

    // Done (not still in progress) before the next toggle
    await expect(r.like).not.toHaveClass(/sidecar-action-pending/);
    await r.like.click();
    await expect(r.like).toHaveAttribute('aria-pressed', 'false');
    await expect(r.nativeLike).toHaveAccessibleName(`Like (${count} likes)`);
    await expect.poll(() => r.post().viewer.like).toBeUndefined();
    expect(r.post().likeCount).toBe(count);
  });

  test("reposts through bsky.app's repost menu, leaving nothing open", async ({ page, fake }) => {
    await openThread(page, fake);
    const r = replyN(page, fake, 2);
    const count = r.post().repostCount;
    const scrollY = await page.evaluate(() => window.scrollY);

    await chooseFromRepostMenu(page, r.repost, 'Repost');
    await expect(r.repost).toHaveAttribute('data-on', 'true');
    await expect(r.repost.locator('.sidecar-count-label')).toHaveText(String(count + 1));
    await expect.poll(() => r.post().viewer.repost).toBeTruthy();
    await expect(page.locator('[role="menuitem"]')).toHaveCount(0);
    // The keyboard stays with the script, and the page where it was
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null))
      .not.toBe('repostBtn');
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
    await expect(r.nativeRepost).toContainText(String(count + 1));
    expect(await nativeRepostMenuLabel(page, r.nativeRepost)).toBe('Undo repost');

    // Done (not still in progress) before the next toggle
    await expect(r.repost).not.toHaveClass(/sidecar-action-pending/);
    await chooseFromRepostMenu(page, r.repost, 'Undo repost');
    await expect(r.repost).toHaveAttribute('data-on', 'false');
    await expect.poll(() => r.post().viewer.repost).toBeUndefined();
    await expect(page.locator('[role="menuitem"]')).toHaveCount(0);
    expect(await nativeRepostMenuLabel(page, r.nativeRepost)).toBe('Repost');
  });

  test("p's menu reposts through bsky.app too, keeping the keyboard", async ({ page, fake }) => {
    await openThread(page, fake);
    const r = replyN(page, fake, 1);
    const feed = new FeedPage(page);
    await feed.pressKey('ArrowRight');
    await expect(new ThreadPage(page).focusedReply).toContainText('(reply 1)');
    const count = r.post().repostCount;
    await feed.pressKey('p');
    const menu = page.locator('.bsky-nav-sidecar-repost-menu');
    await expect(menu.getByRole('menuitem', { name: 'Repost' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menu).toHaveCount(0);
    await expect(r.repost).toHaveAttribute('data-on', 'true');
    await expect.poll(() => r.post().viewer.repost).toBeTruthy();
    // bsky.app's copy did it (its count shows it), and its menu is closed again
    await expect(r.nativeRepost).toContainText(String(count + 1));
    await expect(page.locator('[role="menuitem"]')).toHaveCount(0);
    expect(await nativeRepostMenuLabel(page, r.nativeRepost)).toBe('Undo repost');
  });

  test("l on a focused sidecar reply presses bsky.app's button too", async ({ page, fake }) => {
    await openThread(page, fake);
    const r = replyN(page, fake, 1);
    const feed = new FeedPage(page);
    await feed.pressKey('ArrowRight');
    await expect(new ThreadPage(page).focusedReply).toContainText('(reply 1)');
    await feed.pressKey('l');
    await expect(r.like).toHaveAttribute('aria-pressed', 'true');
    await expect(r.nativeLike).toHaveAccessibleName(/^Unlike/);
    await expect.poll(() => r.post().viewer.like).toBeTruthy();
  });
});

test.describe("bsky.app's buttons update the sidecar", () => {
  test('a like', async ({ page, fake }) => {
    await openThread(page, fake);
    const r = replyN(page, fake, 1);
    const count = r.post().likeCount;
    await r.nativeLike.click();
    await expect(r.like).toHaveAttribute('aria-pressed', 'true');
    await expect(r.like.locator('.sidecar-count-label')).toHaveText(String(count + 1));
    await expect.poll(() => r.post().viewer.like).toBeTruthy();

    // The sidecar can take it back: bsky.app's button again
    await r.like.click();
    await expect(r.like).toHaveAttribute('aria-pressed', 'false');
    await expect(r.nativeLike).toHaveAccessibleName(/^Like/);
    await expect.poll(() => r.post().viewer.like).toBeUndefined();
  });

  test('a repost from its menu', async ({ page, fake }) => {
    await openThread(page, fake);
    const r = replyN(page, fake, 2);
    const count = r.post().repostCount;
    await r.nativeRepost.click();
    await page.locator('[role="menuitem"][data-testid="repostDropdownRepostBtn"]').click();
    await expect(r.repost).toHaveAttribute('data-on', 'true');
    await expect(r.repost.locator('.sidecar-count-label')).toHaveText(String(count + 1));
    await expect.poll(() => r.post().viewer.repost).toBeTruthy();
    // The footer's menu offers to undo it, through bsky.app again
    await expect(r.repost).toHaveAccessibleName(/^Undo repost or quote post/);
    await chooseFromRepostMenu(page, r.repost, 'Undo repost');
    await expect(r.repost).toHaveAttribute('data-on', 'false');
    await expect.poll(() => r.post().viewer.repost).toBeUndefined();
    await expect(page.locator('[role="menuitem"]')).toHaveCount(0);
    expect(await nativeRepostMenuLabel(page, r.nativeRepost)).toBe('Repost');
  });
});

test.describe('when the sidecar and bsky.app disagree', () => {
  test('and the server has the like, the sidecar removes it', async ({ page, fake }) => {
    await openThread(page, fake);
    const r = replyN(page, fake, 1);
    // Liked elsewhere since bsky.app loaded the post: the server and the footer know
    const count = r.post().likeCount;
    r.post().viewer.like = `at://${fake.world.me}/app.bsky.feed.like/stalelike1`;
    r.post().likeCount = count + 1;
    await setFooterLiked(r.like, count + 1);
    await expect(r.nativeLike).toHaveAccessibleName(/^Like/);

    await r.like.click();
    await expect(r.like).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => r.post().viewer.like).toBeUndefined();
    expect(r.post().likeCount).toBe(count);
    // bsky.app's copy wasn't toggled into a like
    await expect(r.nativeLike).toHaveAccessibleName(/^Like/);
  });

  test("and the server doesn't, only the footer changes", async ({ page, fake }) => {
    await openThread(page, fake);
    const r = replyN(page, fake, 1);
    const count = r.post().likeCount;
    await setFooterLiked(r.like, count + 1);
    const writes: string[] = [];
    page.on('request', (req) => {
      if (/com\.atproto\.repo\.(create|delete)Record/.test(req.url())) writes.push(req.url());
    });

    await r.like.click();
    await expect(r.like).toHaveAttribute('aria-pressed', 'false');
    await expect(r.like.locator('.sidecar-count-label')).toHaveText(String(count));
    await page.waitForTimeout(300);
    expect(writes).toEqual([]);
    expect(r.post().viewer.like).toBeUndefined();
    await expect(r.nativeLike).toHaveAccessibleName(/^Like/);
  });
});
