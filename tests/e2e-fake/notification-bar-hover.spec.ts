/**
 * The post shown above a row of the notification bar's panel while the mouse is on it, against the
 * fake Bluesky: when it comes and goes, that it isn't read by that, and its links, media and
 * buttons. Posts opened in the panel are in notification-bar-reading.spec.ts.
 */

import path from 'path';
import { fileURLToPath } from 'url';
import type { Locator, Page } from '@playwright/test';
import { timeAgo, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const WATCHES_KEY = 'bluesky_navigator_watches';
const BAR = '#bsky-navigator-global-statusbar';
const COMPOSER = '[data-testid=composePostView]';
const GET_POSTS = '**/xrpc/app.bsky.feed.getPosts*';
/** A 3 second clip as an HLS stream (the fake has no videos). */
const CLIP = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/video');

type World = ReturnType<ReturnType<typeof worldBuilder>['build']>;

const LONG = `First: ${'a reply that goes on for longer than a watch keeps of it, '.repeat(4)}and ends.`;
const image = (key: string, alt: string) => ({ key, alt, width: 1000, height: 563 });

const world = worldBuilder()
  .withAccounts()
  .withFeed(6)
  .withEdit((w: World, made: object) => {
    const { feed } = made as { feed: string[] };
    const reply = (minutesAgo: number, text: string, embed?: object) =>
      w.addPost({
        author: 'tobias.test',
        minutesAgo,
        text,
        replyTo: feed[0],
        timeline: false,
        ...(embed && { embed }),
      });
    return {
      replies: [
        reply(5, LONG, {
          type: 'images',
          images: [image('ridge-sunrise', 'A ridge'), image('teapot-sketch', 'A teapot')],
        }),
        reply(6, 'Second: short.'),
        reply(7, 'Third: compare this one.', { type: 'quote', uri: feed[4] }),
        reply(8, 'Fourth: watch this.', {
          type: 'video',
          key: 'ridge-sunrise',
          alt: 'A clip of the ridge',
          width: 1280,
          height: 720,
        }),
        reply(9, 'Fifth: see the schedule.', {
          type: 'external',
          uri: 'https://harborradio.example.test/field-day',
          title: 'Field Day 2026',
          description: 'Schedule and frequencies.',
          thumbKey: 'field-day-card',
        }),
      ],
    };
  });
const built = world.build() as World;
const refs = world.refs() as { feed: string[]; replies: string[] };
const rkey = (uri: string) => uri.split('/').pop()!;

const { authorDid } = built.posts.get(refs.feed[0])!;
const WATCH = {
  postId: rkey(refs.feed[0]),
  uri: refs.feed[0],
  url: `/profile/${authorDid}/post/${rkey(refs.feed[0])}`,
  authorDid,
  authorHandle: built.accounts.get(authorDid)!.handle,
  snippet: 'The thread',
  watchedAt: timeAgo(600),
  updatedAt: timeAgo(5),
  lastActivityAt: timeAgo(5),
  removedAt: null,
  baselined: true,
  known: refs.replies,
  knownBefore: null,
  unseen: refs.replies.map((uri) => {
    const post = built.posts.get(uri)!;
    return {
      uri,
      rkey: rkey(uri),
      authorDid: post.authorDid,
      authorHandle: 'tobias.test',
      authorName: 'Tobias Wren',
      authorAvatar: '',
      text: post.text.slice(0, 100),
      indexedAt: post.createdAt,
    };
  }),
};

test.use({
  world,
  settings: { hoverToFocus: false },
  gmValues: {
    [WATCHES_KEY]: JSON.stringify({ version: 1, watches: { [WATCH.postId]: WATCH } }),
  },
});

const panelOf = (page: Page) => page.locator('#bsky-nav-bar-panel');
const summary = (page: Page) => page.locator(`${BAR} .bsky-nav-bar-toggle`);
const heading = (page: Page) => panelOf(page).locator('.bsky-nav-bar-group [data-bar-focus]');
const row = (page: Page, text: string) =>
  panelOf(page).locator('.bsky-nav-bar-item').filter({ hasText: text }).locator('[data-bar-focus]');
/** The post opened in the panel. */
const reading = (page: Page) => panelOf(page).locator('.bsky-nav-bar-post');
const popup = (page: Page) => page.locator('.bsky-nav-bar-hover-post');
const textOf = (page: Page) => popup(page).locator('.sidecar-post-content');
const action = (page: Page, name: string) => popup(page).locator(`button[data-action="${name}"]`);
const repostMenu = (page: Page) => page.locator('.bsky-nav-sidecar-repost-menu');
const viewer = (page: Page) => page.locator('.bsky-nav-media-viewer');
const press = (page: Page, key: string) => page.keyboard.press(key);

async function openPanel(page: Page) {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  await press(page, 'b');
  await expect(heading(page)).toBeFocused();
}

/** Put the mouse on it, and wait as long as the post does. */
async function rest(page: Page, target: Locator) {
  await target.hover();
  await page.clock.runFor(400);
}

/** The post of a row, shown. */
async function showPost(page: Page, text: string) {
  await rest(page, row(page, text));
  await expect(textOf(page)).toContainText(text);
}

const readReplies = async (fake: Fake) => {
  const { watches } = JSON.parse((await fake.gm())[WATCHES_KEY] as string);
  return watches[WATCH.postId].unseen.filter((reply: { readAt?: string }) => reply.readAt);
};

test.describe('it comes and goes', () => {
  test('right above the row, as in the sidecar, and nothing is read', async ({ page, fake }) => {
    await openPanel(page);
    await showPost(page, 'First:');
    await expect(textOf(page)).toHaveText(LONG);
    await expect(popup(page).locator('.sidecar-post-username')).toHaveText('Tobias Wren');
    // In the format of the settings
    await expect(popup(page).locator('.sidecar-post-timestamp')).toHaveText(/^5m \(\d{4}-/);
    await expect(popup(page).locator('.sidecar-embed-image img')).toHaveCount(2);
    const gap = async () => {
      const [post, below] = [
        (await popup(page).boundingBox())!,
        (await row(page, 'First:').boundingBox())!,
      ];
      expect(post.y).toBeGreaterThanOrEqual(0);
      return below.y - post.y - post.height;
    };
    await expect.poll(gap).toBeGreaterThanOrEqual(3);
    await expect.poll(gap).toBeLessThanOrEqual(8);
    await expect(heading(page)).toBeFocused();
    await expect(reading(page)).toHaveCount(0);
    await expect(summary(page)).toHaveText('5 new');
    expect(await readReplies(fake)).toEqual([]);
    await showPost(page, 'Second:');
    await rest(page, summary(page));
    await expect(popup(page)).toBeHidden();
  });

  test('not while the mouse only passes over rows', async ({ page }) => {
    let asked = 0;
    await openPanel(page);
    page.on('request', (request) => {
      if (request.url().includes('app.bsky.feed.getPosts?')) asked += 1;
    });
    for (const text of ['First:', 'Second:', 'Third:']) await row(page, text).hover();
    await summary(page).hover();
    await page.clock.runFor(1000);
    await expect(popup(page)).toBeHidden();
    expect(asked).toBe(0);
  });

  test('it goes as the post opens in the list, or a key is pressed', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await openPanel(page);
    await showPost(page, 'First:');
    // The row under the mouse opens
    await press(page, 'j');
    await expect(reading(page)).toHaveCount(1);
    await expect(popup(page)).toBeHidden();
    await showPost(page, 'Second:');
    await row(page, 'Second:').click();
    await expect(popup(page)).toBeHidden();
    // Rows that move under a mouse at rest bring none
    await press(page, 'j');
    await press(page, 'j');
    await page.clock.runFor(1000);
    await expect(popup(page)).toBeHidden();
    await showPost(page, 'Fifth:');
    await press(page, 'Shift');
    await expect(popup(page)).toBeVisible();
    await press(page, 'Escape');
    await expect(popup(page)).toBeHidden();
    await expect(panelOf(page)).toBeHidden();
  });

  test('the one before goes while the next one loads', async ({ page }) => {
    await openPanel(page);
    await showPost(page, 'First:');
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route(GET_POSTS, async (route) => {
      await held;
      await route.fallback();
    });
    await rest(page, row(page, 'Second:'));
    await expect(popup(page)).toBeHidden();
    answer();
    await expect(textOf(page)).toHaveText('Second: short.');
  });

  test('a post that is gone or fails to load says so', async ({ page, fake }) => {
    await openPanel(page);
    await page.route(GET_POSTS, (route) => route.abort());
    await rest(page, row(page, 'First:'));
    await expect(popup(page)).toHaveText("Couldn't load this post");
    await page.unroute(GET_POSTS);
    fake.world.posts.delete(refs.replies[1]);
    await rest(page, row(page, 'Second:'));
    await expect(popup(page)).toHaveText('This post is no longer available');
  });
});

test.describe('the mouse in it', () => {
  test('gets there over the row above, and likes the post', async ({ page }) => {
    await openPanel(page);
    await showPost(page, 'Fourth:');
    const { x, y } = (await row(page, 'Fourth:').boundingBox())!;
    await page.mouse.move(x + 60, y + 8);
    await page.mouse.move(x + 60, y - 2);
    await page.mouse.move(x + 60, y - 30);
    await page.clock.runFor(1000);
    await expect(textOf(page)).toHaveText('Fourth: watch this.');
    await action(page, 'like').click();
    await expect(action(page, 'like')).toHaveAttribute('data-record-uri', /^at:/);
    // The keys still act on the list
    await expect(heading(page)).toBeFocused();
    await rest(page, summary(page));
    await expect(popup(page)).toBeHidden();
  });

  for (const how of ['Repost', 'Escape', 'its button again', 'a press on the text']) {
    test(`the repost menu gives the list the focus back: ${how}`, async ({ page, fake }) => {
      await openPanel(page);
      await press(page, 'j');
      await showPost(page, 'Third:');
      await action(page, 'repost').click();
      const items = repostMenu(page).getByRole('menuitem');
      await expect(items.first()).toBeFocused();
      // It stays for the menu
      await rest(page, summary(page));
      await expect(textOf(page)).toContainText('Third:');
      if (how === 'Repost') await items.first().click();
      else if (how === 'Escape') await press(page, 'Escape');
      else if (how === 'its button again') await action(page, 'repost').click();
      else await textOf(page).click({ position: { x: 4, y: 4 } });
      await expect(repostMenu(page)).toHaveCount(0);
      await expect(row(page, 'First:')).toBeFocused();
      if (how === 'Repost') {
        const { repostCount } = built.posts.get(refs.replies[2])!;
        await expect
          .poll(() => fake.world.posts.get(refs.replies[2])!.repostCount)
          .toBe(repostCount + 1);
      }
      await press(page, 'j');
      await expect(row(page, 'Second:')).toBeFocused();
    });
  }

  test('its text can be selected, and the list keeps the focus', async ({ page }) => {
    await openPanel(page);
    await showPost(page, 'First:');
    const { x, y } = (await textOf(page).boundingBox())!;
    await page.mouse.move(x + 5, y + 8);
    await page.mouse.down();
    await page.mouse.move(x + 90, y - 100, { steps: 4 });
    await page.mouse.up();
    await expect(heading(page)).toBeFocused();
  });

  test('Reply opens the composer, and it goes', async ({ page }) => {
    await openPanel(page);
    await showPost(page, 'Second:');
    await popup(page).locator('button.sidecar-compose').first().click();
    await expect(page.locator(COMPOSER)).toContainText('Second: short.');
    await expect(popup(page)).toBeHidden();
  });

  test('a quoted post followed closes the list', async ({ page }) => {
    await openPanel(page);
    await showPost(page, 'Third:');
    await popup(page).locator('.sidecar-embed-quote').click();
    await expect(page).toHaveURL(new RegExp(`/post/${rkey(refs.feed[4])}$`));
    await expect(summary(page)).toBeVisible();
    await expect(panelOf(page)).toBeHidden();
    await expect(popup(page)).toBeHidden();
  });

  test('a link card opens its page in a new tab, and the list stays', async ({ page }) => {
    const context = page.context();
    await context.route('https://harborradio.example.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: 'Field Day' })
    );
    await openPanel(page);
    await showPost(page, 'Fifth:');
    const opened = context.waitForEvent('page');
    await popup(page).locator('.sidecar-embed-external').click();
    expect((await opened).url()).toBe('https://harborradio.example.test/field-day');
    await expect(panelOf(page)).toBeVisible();
  });

  test('an image opens in the viewer, with the others of the post', async ({ page }) => {
    await openPanel(page);
    await showPost(page, 'First:');
    await popup(page).locator('a.sidecar-embed-image').nth(1).click();
    await expect(viewer(page)).toBeVisible();
    await expect(viewer(page)).toContainText('2 of 2');
    await expect(popup(page)).toBeHidden();
    await press(page, 'ArrowLeft');
    await expect(viewer(page)).toContainText('1 of 2');
    await press(page, 'Escape');
    await expect(viewer(page)).toHaveCount(0);
    await expect(panelOf(page)).toBeVisible();
    await expect(heading(page)).toBeFocused();
  });
});

test.describe('a video', () => {
  const video = (page: Page) => popup(page).locator('video');

  const timeOf = (page: Page) => video(page).evaluate((el: HTMLVideoElement) => el.currentTime);
  const isPaused = (page: Page) => video(page).evaluate((el: HTMLVideoElement) => el.paused);

  /** Answer the fake's playlists with the clip. */
  async function serveClip(page: Page) {
    const serve = (file: string, contentType: string) =>
      page.route(`https://video.bsky.app/**/${file}*`, (route) =>
        route.fulfill({
          path: path.join(CLIP, file),
          contentType,
          headers: { 'access-control-allow-origin': '*' },
        })
      );
    await serve('playlist.m3u8', 'application/vnd.apple.mpegurl');
    await serve('clip0.ts', 'video/mp2t');
  }

  /** Start the video of the fourth reply, over and over as it is short. */
  async function play(page: Page) {
    await showPost(page, 'Fourth:');
    await popup(page).locator('a.sidecar-embed-video').click();
    await video(page).evaluate((el: HTMLVideoElement) => (el.loop = true));
    await expect.poll(() => timeOf(page)).toBeGreaterThan(0.2);
  }

  test.describe('that plays', () => {
    // Playwright's Chromium can't decode Bluesky's kind of video
    test.skip(({ browserName }) => browserName === 'chromium');
    test.beforeEach(({ page }) => serveClip(page));

    test('does so in place, until the reader goes on', async ({ page }) => {
      await openPanel(page);
      await play(page);
      await expect(video(page)).toHaveAttribute('aria-label', 'Video: A clip of the ridge');
      await expect(page).toHaveURL(/bsky\.app\/$/);
      // It plays on wherever the mouse goes
      await rest(page, row(page, 'Fifth:'));
      await expect(video(page)).toBeVisible();
      await expect(heading(page)).toBeFocused();
      // Again, ended by a press elsewhere
      await row(page, 'Fifth:').click();
      await expect(popup(page)).toBeHidden();
      await expect(reading(page)).toContainText('Fifth:');
      await play(page);
      await press(page, 'k');
      await expect(popup(page)).toBeHidden();
    });

    test('is paused by Space and ended by Escape, not by other keys', async ({ page }) => {
      await openPanel(page);
      await play(page);
      for (const key of ['CapsLock', 'AudioVolumeUp', 'Shift']) {
        await page.evaluate(
          (name) =>
            document.activeElement!.dispatchEvent(
              new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })
            ),
          key
        );
      }
      expect(await isPaused(page)).toBe(false);
      await press(page, 'Space');
      await expect.poll(() => isPaused(page)).toBe(true);
      await press(page, 'Space');
      await expect.poll(() => isPaused(page)).toBe(false);
      // Held down, it doesn't go on to close the list
      await page.keyboard.down('Escape');
      await page.keyboard.down('Escape');
      await page.keyboard.up('Escape');
      await expect(popup(page)).toBeHidden();
      await expect(panelOf(page)).toBeVisible();
      await expect(heading(page)).toBeFocused();
      await press(page, 'Escape');
      await expect(panelOf(page)).toBeHidden();
    });

    test('has the focus while its controls are used, and the list after that', async ({ page }) => {
      await openPanel(page);
      await press(page, 'j');
      await play(page);
      await video(page).focus();
      await video(page).click({ position: { x: 100, y: 60 } });
      await expect(video(page)).toBeFocused();
      const wasPaused = await isPaused(page);
      await press(page, 'Space');
      await expect.poll(() => isPaused(page)).toBe(!wasPaused);
      await page.waitForTimeout(300);
      expect(await isPaused(page)).toBe(!wasPaused);
      await press(page, 'Enter');
      await expect(video(page)).toBeVisible();
      await expect(page).toHaveURL(/bsky\.app\/$/);
      await press(page, 'j');
      await expect(popup(page)).toBeHidden();
      await expect(row(page, 'Second:')).toBeFocused();
    });

    test('has all four arrow keys while it has the focus', async ({ page }) => {
      await openPanel(page);
      await play(page);
      await video(page).focus();
      const count = await panelOf(page).locator('.bsky-nav-bar-item').count();
      for (const key of ['ArrowLeft', 'ArrowRight', 'Shift+ArrowLeft', 'Shift+ArrowRight']) {
        await press(page, key);
        await expect(video(page)).toBeFocused();
      }
      await expect(panelOf(page).locator('.bsky-nav-bar-item')).toHaveCount(count);
    });

    test('goes on as the post is reposted', async ({ page, fake }) => {
      await openPanel(page);
      await play(page);
      const { repostCount } = built.posts.get(refs.replies[3])!;
      await action(page, 'repost').click();
      await repostMenu(page).getByRole('menuitem').first().click();
      await expect
        .poll(() => fake.world.posts.get(refs.replies[3])!.repostCount)
        .toBe(repostCount + 1);
      expect(await isPaused(page)).toBe(false);
      await expect(heading(page)).toBeFocused();
    });

    test('goes on as a post that Bluesky shows on the page too is reposted', async ({
      page,
      fake,
    }) => {
      await openPanel(page);
      await heading(page).click();
      await expect(page).toHaveURL(new RegExp(`/post/${WATCH.postId}$`));
      await expect(page.getByTestId('postThreadScreen')).toContainText('Fourth: watch this.');
      await press(page, 'b');
      await expect(heading(page)).toBeFocused();
      await play(page);
      const { repostCount } = built.posts.get(refs.replies[3])!;
      await action(page, 'repost').click();
      await repostMenu(page).getByRole('menuitem').first().click();
      await expect
        .poll(() => fake.world.posts.get(refs.replies[3])!.repostCount)
        .toBe(repostCount + 1);
      await page.waitForTimeout(500);
      await expect(video(page)).toBeVisible();
      expect(await isPaused(page)).toBe(false);
    });

    test('ends with Escape also where the list has not had the focus', async ({ page }) => {
      await openPanel(page);
      await page.reload();
      await expect(panelOf(page)).toBeVisible();
      await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
      await play(page);
      await press(page, 'Escape');
      await expect(popup(page)).toBeHidden();
      await expect(panelOf(page)).toBeVisible();
    });
  });

  test('that cannot be played gives its link back, which opens the post', async ({ page }) => {
    await page.route('https://video.bsky.app/**/playlist.m3u8*', (route) =>
      route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' } })
    );
    await openPanel(page);
    await showPost(page, 'Fourth:');
    const link = popup(page).locator('a.sidecar-embed-video');
    await link.click();
    await expect(link).not.toHaveAttribute('data-playlist', /./);
    await expect(video(page)).toHaveCount(0);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/post/${rkey(refs.replies[3])}$`));
    await expect(panelOf(page)).toBeHidden();
  });
});
