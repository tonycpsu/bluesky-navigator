/**
 * The post of the topics bar beside the feed (src/bar/TopicPostPreview.js), against the fake Bluesky.
 * Where it has room is in tests/unit/topicPreviewSpot.test.mjs. The line for posts is in
 * topic-posts.spec.ts.
 */

import path from 'path';
import { fileURLToPath } from 'url';
import type { Locator, Page } from '@playwright/test';
import { TRENDING_DID, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';
import { changeSettings, trending, type Topic } from './topics-bar-helpers';

const TOPIC = '.bsky-nav-bar-topics';
const POSTS = '.bsky-nav-bar-topic-posts';
const CURRENT = '.bsky-nav-bar-topic-item:not(.bsky-nav-bar-topic-leaving)';
const SIDECAR = '#fixed-sidecar-panel';
const OPEN = /bsky-nav-bar-topic-preview-open/;
const HOSTILE =
  '<img src=x onerror=alert(1)> Harbor Bridge is closed after cracks were found today';
const HOSTILE_NAME = '<b>Comet</b> seen';

type World = ReturnType<ReturnType<typeof worldBuilder>['build']>;

const BRIDGE: Topic = { id: 'bridge', name: 'Harbor Bridge', description: 'It is closed' };
/** Its posts say nothing, so none is shown. */
const COMET: Topic = { id: 'comet', name: HOSTILE_NAME };

/** @param embed what the first post has */
const worldWith = (embed: object) =>
  worldBuilder()
    .withAccounts(8)
    .withFeed(14)
    .withReplies(0, 3)
    .withTrends([
      { id: 'bridge', name: BRIDGE.name },
      { id: 'comet', name: COMET.name, posts: [{ text: 'So pretty' }, { text: 'Wow, look up!' }] },
    ])
    .withEdit((w: World) => {
      const source = w.addPost({
        author: 'orla.test',
        minutesAgo: 170,
        text: HOSTILE,
        timeline: false,
        embed,
      });
      const authors = [...w.accounts.values()].map(({ handle }) => handle);
      const others = authors.filter((handle) => !['orla.test', 'demo.test'].includes(handle));
      [
        'My ferry commute doubles until the spring because that harbor bridge is closed to everyone',
        'Engineers warned about harbor bridge corrosion in a report eleven months before this happened',
        'Trucks are queueing along the northern tunnel as the harbor bridge cannot carry them anymore',
        'Council budget papers show harbor bridge maintenance was postponed for four winters running',
        'Cyclists lost their only crossing, since the harbor bridge had the sole protected lane there',
      ].forEach((text, i) => {
        const uri = w.addQuote({ uri: source, author: others[i], text, minutesAgo: 20 + i });
        w.posts.get(uri)!.likeCount = 10 + i;
        w.topicFeeds.get('bridge')!.push(uri);
      });
      return { source };
    });
const world = worldWith({
  type: 'images',
  images: [{ key: 'ridge-sunrise', alt: 'The bridge', width: 1000, height: 563 }],
});
const { source } = world.refs() as unknown as { source: string };
const sourcePath = `/profile/${source.split('/')[2]}/post/${source.split('/').pop()}`;

const ON = {
  hoverToFocus: false,
  topicAlerts: false,
  topicsBar: true,
  topicsBarPosition: 'Top of page',
  topicsBarSeconds: 2,
  topicsBarPosts: 3,
  topicsBarPostsPlace: 'Right of the feed',
  feedMapPosition: 'Top toolbar',
};
const HELD = { ...ON, topicsBarSeconds: 60 };
test.use({ world, settings: HELD, gmValues: trending(BRIDGE, COMET) });

const line = (page: Page) => page.locator(POSTS);
const topic = (page: Page) => page.locator(`${TOPIC} ${CURRENT} .bsky-nav-bar-topic-name`);
const card = (page: Page) => page.locator('.bsky-nav-bar-topic-preview');
const label = (page: Page) => card(page).locator('.bsky-nav-bar-topic-preview-name');
const popUp = (page: Page) =>
  page
    .locator('.bsky-nav-bar-hover-post:not(.bsky-nav-bar-topic-preview)')
    .filter({ visible: true });
const press = (page: Page, key: string) => page.keyboard.press(key);
const box = async (locator: Locator) => {
  const { x, y, width, height } = (await locator.boundingBox())!;
  return { left: x, top: y, right: x + width, bottom: y + height, height, width };
};
/** Which of the dots is the current one, and how many there are. */
const dots = (page: Page) =>
  card(page).evaluate((el) => {
    const list = [...el.querySelectorAll('.bsky-nav-bar-topic-preview-topic i')];
    return [list.length, list.findIndex((mark) => mark.hasAttribute('data-current'))];
  });
/** What is on top at the middle of an element. */
const isOnTop = (page: Page, locator: Locator, { x = 0.5, y = 0.5 } = {}) =>
  locator.evaluate(
    (el, at) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      const hit = document.elementFromPoint(left + width * at.x, top + height * at.y);
      return el.contains(hit);
    },
    { x, y }
  );
const resize = (page: Page, width: number, height = 860) => page.setViewportSize({ width, height });
/** The feed is there, and the first post beside it, at rest. */
async function ready(page: Page) {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  await expect(card(page)).toContainText('Harbor Bridge is closed');
  await expect
    .poll(() => card(page).evaluate((el) => el.getAnimations({ subtree: true }).length))
    .toBe(0);
}
function watchReads(page: Page) {
  const read: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!url.pathname.endsWith('app.bsky.feed.getFeed')) return;
    const feed = url.searchParams.get('feed')!;
    if (feed.includes(TRENDING_DID)) read.push(feed.split('/').pop()!);
  });
  return read;
}

test.beforeEach(async ({ page, mobile }) => {
  if (!mobile) await resize(page, 1440);
});

test.describe('right of the feed only', () => {
  test('a post has its topic and its place, and the bar one line', async ({ page }) => {
    await ready(page);
    await expect(line(page)).toBeHidden();
    const pageTop = (await box(page.locator('.bsky-nav-topics-place-page'))).height;
    expect(pageTop).toBe(27);
    await expect(label(page)).toHaveText('Harbor Bridge');
    await expect(card(page).locator('img[src="x"]')).toHaveCount(0);
    await expect(card(page)).toContainText(HOSTILE);
    await expect.poll(() => dots(page)).toEqual([3, 0]);

    // The keys
    await press(page, ']');
    await expect.poll(() => dots(page)).toEqual([3, 1]);
    await expect(card(page).locator('.sidecar-post')).toHaveCount(1);
    await expect(card(page)).toContainText(/harbor bridge/);
    await press(page, '[');
    await expect(card(page)).toContainText(HOSTILE);

    // A topic without posts has none there, and nothing moves for that
    const below = page.locator(SIDECAR).or(page.getByRole('link', { name: 'Privacy' }));
    const before = await box(below.first());
    await press(page, '}');
    await expect(topic(page)).toHaveText(HOSTILE_NAME);
    await expect(card(page)).toBeHidden();
    expect(await box(below.first())).toEqual(before);
    await press(page, '{');
    await expect(card(page)).toContainText(HOSTILE);
  });

  test.describe('by itself', () => {
    test.use({ settings: ON });

    test('it goes through the posts, and then to the next topic', async ({ page }) => {
      test.slow();
      await expect(card(page)).toContainText(HOSTILE);
      await expect.poll(() => dots(page), { timeout: 15_000 }).toEqual([3, 1]);
      await expect(topic(page)).toHaveText('Harbor Bridge');
      await expect.poll(() => dots(page), { timeout: 15_000 }).toEqual([3, 2]);
      await expect(topic(page)).toHaveText(HOSTILE_NAME, { timeout: 15_000 });
      await expect(card(page)).toBeHidden();
      await expect(card(page)).toContainText(HOSTILE, { timeout: 15_000 });
    });
  });

  test('without room no posts are read, and they come once there is', async ({ page }) => {
    await resize(page, 1120);
    const read = watchReads(page);
    await resize(page, 1000);
    await page.reload();
    await expect(topic(page)).toHaveText('Harbor Bridge');
    await page.waitForTimeout(700);
    await expect(card(page)).toBeHidden();
    expect(read).toEqual([]);
    await press(page, ']');
    await expect(topic(page)).toHaveText('Harbor Bridge');

    await resize(page, 1120);
    await expect(card(page)).toContainText(HOSTILE);
    expect(read).toContain('bridge');

    await resize(page, 1000);
    await expect(card(page)).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.style.cssText))
      .not.toContain('topic-preview');
  });

  test.describe('on a phone', () => {
    test.use({ mobile: true });

    test('there are only the topics', async ({ page }) => {
      const read = watchReads(page);
      await page.reload();
      await expect(topic(page)).toHaveText('Harbor Bridge');
      await page.waitForTimeout(700);
      await expect(card(page)).toBeHidden();
      await expect(line(page)).toBeHidden();
      expect(read).toEqual([]);
    });
  });
});

test.describe('both', () => {
  test.use({ settings: { ...HELD, topicsBarPostsPlace: 'Both' } });

  test('the line has the dots, and no pop-up with the mouse', async ({ page }) => {
    await ready(page);
    await expect(line(page)).toContainText('Harbor Bridge is closed');
    expect((await dots(page))[0]).toBe(0);
    await expect(line(page).locator('.bsky-nav-bar-marks i')).toHaveCount(3);
    await line(page).getByRole('link').hover();
    await page.waitForTimeout(600);
    await expect(popUp(page)).toHaveCount(0);
    await expect(card(page)).not.toHaveClass(OPEN);

    // Without room the line goes on alone, and has it again
    await page.mouse.move(600, 500);
    await resize(page, 1000);
    await expect(card(page)).toBeHidden();
    await expect(line(page)).toContainText('Harbor Bridge is closed');
    await page.waitForTimeout(1200);
    await line(page).getByRole('link').hover();
    await expect(popUp(page)).toContainText(HOSTILE);
  });

  test('the keyboard focus on the line opens it, and Escape closes it', async ({ page }) => {
    await ready(page);
    const link = line(page).getByRole('link');
    await page.locator(`${TOPIC} button`).last().focus();
    await press(page, 'Tab');
    await expect(link).toBeFocused();
    await expect(card(page)).toHaveClass(OPEN);
    await expect(popUp(page)).toHaveCount(0);
    await press(page, ']');
    await expect(line(page).locator(CURRENT)).not.toContainText('cracks');
    await expect(card(page).locator('.sidecar-post-content').last()).not.toContainText('cracks');
    await expect(card(page)).toHaveClass(OPEN);
    await page.clock.runFor(200_000);
    await expect(link).toBeFocused();
    await press(page, 'Escape');
    await expect(card(page)).not.toHaveClass(OPEN);
    await expect(card(page)).toBeVisible();
    await expect(link).toBeFocused();

    await press(page, 'Shift+Tab');
    await press(page, 'Tab');
    await expect(card(page)).toHaveClass(OPEN);
    await press(page, 'Shift+Tab');
    await expect(card(page)).not.toHaveClass(OPEN);
  });
});

test('below the topic only, there is no other element for it', async ({ page }) => {
  await ready(page);
  await changeSettings(page, { topicsBarPostsPlace: 'Below the topic' });
  await expect(card(page)).toBeHidden();
  await expect(line(page)).toContainText('Harbor Bridge is closed');
  await line(page).getByRole('link').hover();
  await expect(popUp(page)).toContainText(HOSTILE);
});

test('the settings take effect at once', async ({ page }) => {
  await ready(page);
  const style = () => page.evaluate(() => document.documentElement.style.cssText);
  expect(await style()).toContain('topic-preview-end');
  await changeSettings(page, { topicsBarPostsPlace: 'None' });
  await expect(card(page)).toBeHidden();
  await expect(line(page)).toBeHidden();
  expect(await style()).not.toContain('topic-preview');
  await press(page, 'Alt+.');
  const modal = page.locator('.config-modal');
  await modal.getByRole('tab', { name: 'Topics' }).click();
  await expect(modal.locator('[name="topicsBarPosts"]')).toBeHidden();
  await modal.locator('[name="topicsBarPostsPlace"]').selectOption('Both');
  await expect(modal.locator('[name="topicsBarPosts"]')).toBeVisible();
  await press(page, 'Escape');
  await expect(modal).toBeHidden();

  await changeSettings(page, { topicsBarPostsPlace: 'Both' });
  await expect(card(page)).toContainText(HOSTILE);
  await expect(line(page)).toBeVisible();
  await changeSettings(page, { topicsBarPosition: 'Bottom status bar' });
  await expect.poll(async () => (await box(card(page))).top).toBe(8);
  await changeSettings(page, { topicsBar: false });
  await expect(card(page)).toBeHidden();
});

for (const position of ['Top of page', 'Top toolbar', 'Bottom status bar']) {
  for (const feedMapStyle of ['Basic', 'Advanced']) {
    test.describe(`${position}, ${feedMapStyle} map`, () => {
      test.use({
        settings: {
          ...HELD,
          topicsBarPosition: position,
          feedMapStyle,
          showReplySidecar: true,
          topicsBarPostsPlace: 'Both',
        },
      });

      test('the sidecar is below it, also after scrolling', async ({ page }) => {
        await ready(page);
        await expect(page.locator(`${SIDECAR} .sidecar-post`)).toHaveCount(3);
        await expect
          .poll(async () => (await box(page.locator(SIDECAR))).top - (await box(card(page))).bottom)
          .toBe(8);
        const before = await box(card(page));
        expect(before.height).toBeGreaterThan(80);
        expect(before.height).toBeLessThan(260);
        for (let i = 2; i < 7; i++) {
          await press(page, 'j');
          await expect.poll(selectedNumber(new FeedPage(page))).toBe(i);
        }
        expect(await box(card(page))).toEqual(before);
        expect((await box(page.locator(SIDECAR))).top).toBeCloseTo(before.bottom + 8, 0);

        // At the top of the page it is a part of the bar
        if (position !== 'Top of page') return;
        const bar = await box(page.locator('.bsky-nav-topics-place-page'));
        const row = await box(page.locator(`${TOPIC} .bsky-nav-bar-marks`));
        expect(before.top).toBe(bar.top);
        expect(before.right).toBe(bar.right);
        expect(row.right).toBeLessThanOrEqual(before.left);
      });
    });
  }
}

test.describe('with the mouse', () => {
  test.use({ settings: { ...HELD, showReplySidecar: true } });

  test('it opens over the sidecar and holds the bar; its buttons work', async ({ page }) => {
    await ready(page);
    await expect(page.locator(`${SIDECAR} .sidecar-post`)).toHaveCount(3);
    const small = await box(card(page));
    await expect(card(page).locator('.sidecar-like-button')).toBeHidden();
    await card(page).hover();
    await expect(card(page)).toHaveClass(OPEN);
    const like = card(page).locator('.sidecar-like-button');
    expect((await box(like)).top).toBeGreaterThan(small.bottom);
    expect(await isOnTop(page, like)).toBe(true);
    await page.clock.runFor(200_000);
    await expect(card(page)).toContainText(HOSTILE);

    const liked = page.waitForRequest(/createRecord/);
    await like.click();
    expect((await liked).postDataJSON().collection).toBe('app.bsky.feed.like');
    await expect(card(page)).toHaveClass(OPEN);

    // The repost menu keeps it open
    await card(page).locator('.sidecar-repost-button').click();
    await expect(page.getByRole('menuitem').first()).toBeVisible();
    await page.mouse.move(600, 500);
    await page.clock.runFor(1000);
    await expect(card(page)).toHaveClass(OPEN);
    await press(page, 'Escape');
    await page.clock.runFor(1000);
    await expect(card(page)).not.toHaveClass(OPEN);
    expect(await box(card(page))).toEqual(small);
    await page.clock.runFor(70_000);
    await expect.poll(() => dots(page)).toEqual([3, 1]);
  });

  test('each of the two lights up with the other', async ({ page }) => {
    await ready(page);
    const color = (locator: Locator) =>
      locator.evaluate((el) => getComputedStyle(el).backgroundColor);
    const plain = await color(card(page));
    await page.locator(`${TOPIC} a`).hover();
    const lit = await color(card(page));
    expect(lit).not.toBe(plain);
    await card(page).hover();
    expect(await color(page.locator(TOPIC))).toBe(lit);
    await page.mouse.move(600, 500);
    await expect.poll(() => color(card(page))).toBe(plain);
  });

  test('an image opens in the viewer, over it; a link opens its page', async ({ page }) => {
    await ready(page);
    await card(page).locator('a.sidecar-embed-image').click();
    const viewer = page.locator('.bsky-nav-media-viewer');
    await expect(viewer).toBeVisible();
    expect(await isOnTop(page, viewer, { x: 0.9, y: 0.1 })).toBe(true);
    await press(page, 'Escape');
    await expect(viewer).toHaveCount(0);
    await expect(card(page)).toContainText(HOSTILE);

    await page.mouse.move(600, 500);
    await card(page).locator('.sidecar-post-timestamp a').click();
    await expect(page).toHaveURL(/\/profile\/orla\.test\/post\//);
  });
});

/** An element's width by its height. */
const shape = async (locator: Locator) => {
  const { width, height } = await box(locator);
  return width / height;
};

for (const [what, width, height] of [
  ['video', 1280, 720],
  ['video', 720, 1280],
  ['video', 1000, 1000],
  ['images', 1280, 720],
  ['images', 600, 1400],
  ['images without a size', 1280, 720],
] as const) {
  test.describe(`${what}, ${width}x${height}`, () => {
    const media = { key: 'ridge-sunrise', alt: 'The bridge', width, height };
    test.use({
      world: worldWith(
        what === 'video' ? { type: 'video', ...media } : { type: 'images', images: [media] }
      ),
    });

    test('has its own shape in the small post and in the open one', async ({ page }) => {
      await page.route(/ridge-sunrise|thumbnail/, (route) =>
        route.fulfill({
          contentType: 'image/svg+xml',
          body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="teal"/></svg>`,
        })
      );
      await page.reload();
      await ready(page);
      const image = card(page).locator('.sidecar-embed-video img, .sidecar-embed-image img');
      // As of a post that doesn't tell it
      if (what === 'images without a size') {
        await image.evaluate((el) =>
          ['width', 'height'].forEach((name) => el.removeAttribute(name))
        );
      }
      const natural = () =>
        image.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.naturalHeight]);
      await expect.poll(natural).toEqual([width, height]);
      const post = await box(card(page));
      const small = await box(image);
      expect(Math.abs(small.width / small.height / (width / height) - 1)).toBeLessThan(0.02);
      expect(small.bottom).toBeLessThan(post.bottom);
      expect(small.width).toBeLessThan(post.width * 0.45);
      // As large as that leaves it
      expect(Math.max(small.width / 120, small.height / 80)).toBeGreaterThan(1);
      // What is around it is no larger
      const frame = card(page).locator('.sidecar-embed-video, .sidecar-embed-images');
      expect(Math.abs((await shape(frame)) / (width / height) - 1)).toBeLessThan(0.02);

      await card(page).hover({ position: { x: 60, y: 60 } });
      await expect(card(page)).toHaveClass(OPEN);
      expect(Math.abs((await shape(image)) / (width / height) - 1)).toBeLessThan(0.02);
    });
  });
}

test.describe('several photos', () => {
  const photo = { key: 'ridge-sunrise', alt: 'The bridge', width: 1000, height: 563 };
  test.use({ world: worldWith({ type: 'images', images: [photo, photo, photo] }) });

  test('are a grid, cut but not stretched', async ({ page }) => {
    await ready(page);
    const grid = card(page).locator('.sidecar-embed-images');
    expect(await shape(grid)).toBeCloseTo(1.5, 1);
    const fits = await grid
      .locator('img')
      .evaluateAll((images) => images.map((image) => getComputedStyle(image).objectFit));
    expect(fits).toEqual(['cover', 'cover', 'cover']);
    expect((await box(grid)).bottom).toBeLessThan((await box(card(page))).bottom);
  });
});

test.describe('a video', () => {
  // Playwright's Chromium can't decode Bluesky's kind of video
  test.skip(({ browserName }) => browserName === 'chromium');
  test.use({
    world: worldWith({ type: 'video', key: 'ridge-sunrise', width: 1000, height: 563 }),
  });

  test('plays in the open post, which stays until a press elsewhere', async ({ page }) => {
    const clip = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/video');
    for (const [file, contentType] of [
      ['playlist.m3u8', 'application/vnd.apple.mpegurl'],
      ['clip0.ts', 'video/mp2t'],
    ]) {
      await page.route(`https://video.bsky.app/**/${file}*`, (route) =>
        route.fulfill({
          path: path.join(clip, file),
          contentType,
          headers: { 'access-control-allow-origin': '*' },
        })
      );
    }
    await ready(page);
    await card(page).hover();
    await expect(card(page)).toHaveClass(OPEN);
    const link = card(page).locator('a.sidecar-embed-video');
    await link.click();
    const video = card(page).locator('video');
    await video.evaluate((el: HTMLVideoElement) => (el.loop = true));
    await expect
      .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
      .toBeGreaterThan(0.2);
    expect(await shape(video)).toBeCloseTo(1000 / 563, 1);
    await page.mouse.move(600, 500);
    await page.clock.runFor(130_000);
    await expect(card(page)).toHaveClass(OPEN);
    await expect(video).toBeVisible();
    await press(page, 'Space');
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);
    await page.mouse.click(10, 850);
    await expect(video).toHaveCount(0);
    await expect(card(page)).not.toHaveClass(OPEN);
    await expect(link).toBeVisible();
    await expect(label(page)).toHaveText('Harbor Bridge');

    // Pressed in the small one it opens, in its own shape
    await link.click();
    await expect(card(page)).toHaveClass(OPEN);
    expect(await shape(video)).toBeCloseTo(1000 / 563, 1);
    expect((await box(video)).width).toBeGreaterThan(300);
    await press(page, 'Escape');
    await expect(video).toHaveCount(0);
  });
});

test('the list of topics and What’s new go over it', async ({ page }) => {
  await ready(page);
  await press(page, 't');
  const list = page.locator('#bsky-nav-topics-list');
  await expect(list).toBeVisible();
  expect(await isOnTop(page, list, { x: 0.95, y: 0.8 })).toBe(true);
  // What is above the list still shows
  await expect(label(page)).toBeVisible();
  await press(page, 'Escape');
  await expect(list).toBeHidden();

  await resize(page, 1440, 360);
  await press(page, 'b');
  const panel = page.locator('#bsky-nav-bar-panel');
  await expect(panel).toBeVisible();
  expect((await box(card(page))).bottom).toBeLessThanOrEqual((await box(panel)).top);
});

test('Bluesky’s dialogs cover it', async ({ page }) => {
  await ready(page);
  await press(page, 'n');
  await expect(page.locator('[role="dialog"]').first()).toBeVisible();
  expect(await isOnTop(page, card(page))).toBe(false);
});

test('Bluesky’s right column begins below it, and has its place again', async ({ page }) => {
  await ready(page);
  const search = page.getByPlaceholder('Search').last();
  const below = (await box(card(page))).bottom;
  expect((await box(search)).top).toBeGreaterThan(below);
  expect((await box(search)).top).toBeLessThan(below + 40);
  await changeSettings(page, { topicsBarPostsPlace: 'None' });
  expect((await box(search)).top).toBeLessThan(below);
});

test.describe('without Bluesky’s right column', () => {
  test.use({ settings: { ...HELD, hideRightSidebar: true } });

  test('it is in the same place', async ({ page }) => {
    await ready(page);
    const { left, right } = await box(card(page));
    expect([left, right]).toEqual([1020, 1440]);
  });
});

for (const path of ['/notifications', '/profile/orla.test', sourcePath]) {
  test(`on ${path.replace(/did:.*/, 'a thread')} it is there`, async ({ page }) => {
    await page.goto(`https://bsky.app${path}`);
    await expect(card(page)).toContainText('Harbor Bridge is closed');
    const { top, height } = await box(card(page));
    expect(top).toBe(0);
    expect(height).toBeGreaterThan(100);
    expect(height).toBeLessThan(260);
  });
}

test.describe('Messages', () => {
  test.use({ expectHarnessFailure: 'chat.bsky.convo.listConvos' });

  test('has none, and back on Home it is there again', async ({ page }) => {
    await ready(page);
    const end = () =>
      page.evaluate(() => document.documentElement.style.cssText.includes('topic-preview'));
    await press(page, 'Alt+m');
    await expect(page).toHaveURL(/messages/);
    await expect(card(page)).toBeHidden();
    await expect.poll(end).toBe(false);
    await press(page, 'Alt+h');
    await expect(card(page)).toContainText('Harbor Bridge is closed');
  });
});

test.describe('posts that can’t be shown', () => {
  test('say so', async ({ page }) => {
    await page.route(/app\.bsky\.feed\.getPosts/, async (route) => {
      await route.fulfill({ json: { posts: [] } });
    });
    await page.reload();
    await expect(card(page)).toContainText('This post is no longer available');
    await expect(label(page)).toHaveText('Harbor Bridge');
  });
});

test.describe('the change to another post', () => {
  /** The most posts seen in it at a time while a key goes to the next. */
  const mostAtOnce = (page: Page) =>
    card(page).evaluate(async (el) => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
      let most = 0;
      const until = performance.now() + 900;
      while (performance.now() < until) {
        most = Math.max(most, el.querySelectorAll('.sidecar-post').length);
        await new Promise(requestAnimationFrame);
      }
      return [most, el.querySelectorAll('.sidecar-post').length];
    });

  test('is a fade', async ({ page }) => {
    await ready(page);
    expect(await mostAtOnce(page)).toEqual([2, 1]);
  });

  test.describe('with reduced motion', () => {
    test.use({ settings: { ...HELD, reducedMotion: 'Always' } });

    test('is at once', async ({ page }) => {
      await ready(page);
      expect(await mostAtOnce(page)).toEqual([1, 1]);
    });
  });
});

test.describe('settings from before there was a choice', () => {
  test.use({
    settings: { ...HELD, topicsBarPostsPlace: undefined, topicsBarPosts: '2' },
  });

  test('keep their posts below the topic', async ({ page }) => {
    await expect(line(page)).toContainText('Harbor Bridge is closed');
    await expect(line(page).locator('.bsky-nav-bar-marks i')).toHaveCount(2);
    await expect(card(page)).toHaveCount(0);
  });
});
