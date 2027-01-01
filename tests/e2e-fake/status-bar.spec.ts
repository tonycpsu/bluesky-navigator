/**
 * The script's status bar against the fake Bluesky: one bar for every page, in line with the center
 * column, with the page's name, its post counts, the feed map, the load button and the gear.
 */

import path from 'path';
import { fileURLToPath } from 'url';
import type { Locator, Page } from '@playwright/test';
import { build } from 'vite';
import { FAKE_NOW, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber, visiblePosts } from './helpers';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BAR = '#bsky-navigator-global-statusbar';
const ROW = `${BAR} .bsky-nav-bar-row`;
const GEAR = `${BAR} #globalPreferencesIndicator`;
const TOOLBAR = '#bsky-navigator-toolbar';
const COUNTS = `${TOOLBAR} #itemCountStats`;
const NAME = `${BAR} .bsky-nav-bar-page-name`;
const LOAD = `${BAR} #bottomLoadIndicator`;
const MAP = '#feed-map-position-indicator';
const POST = '[data-testid^="feedItem-by-"], [data-testid^="postThreadItem-by-"]';
/** All ids the script has given a status bar, those of old versions too. */
const ANY_BAR = `${BAR}, #statusBar`;

const POSTS = 12;
const world = worldBuilder().withAccounts().withFeed(POSTS).withReplies(0, 8);
const [, , THREAD_AUTHOR, , THREAD_RKEY] = world.refs().feed[0].split('/');
const THREAD = `/profile/${THREAD_AUTHOR}/post/${THREAD_RKEY}`;
test.use({ world });

const box = async (locator: Locator) => (await locator.boundingBox())!;
const shownPosts = (page: Page) => page.locator(POST).filter({ visible: true });

/** Open a page anew, once the script shows posts there. */
async function open(page: Page, pathname: string) {
  await page.goto(`https://bsky.app${pathname}`);
  await expect(page.locator('.item-selection-active')).toBeVisible();
}

/** Go to a page through bsky.app's own navigation, without a page load. */
async function follow(page: Page, href: string) {
  await page.locator(`nav a[href="${href}"]`).first().click();
  await expect(page).toHaveURL(`https://bsky.app${href}`);
}

/** The left and right edges of the column the posts are in, and of the bar. */
const edges = (page: Page) =>
  page.evaluate(
    ([bar, post]) => {
      const shown = [...document.querySelectorAll<HTMLElement>(post)].find(
        (el) => el.offsetParent
      )!;
      // None until bsky.app has laid a widened window out anew
      const column = shown.closest('[style*="max-width: 600px"]')?.getBoundingClientRect();
      const own = document.querySelector(bar)!.getBoundingClientRect();
      return { column: [column?.left, column?.right] as number[], bar: [own.left, own.right] };
    },
    [BAR, POST]
  );

/**
 * Wait until the bar starts where the column does and ends at the window's right edge, or where the
 * column ends in a window of up to 800px, and return the column's edges.
 */
async function expectInLine(page: Page) {
  await expect
    .poll(async () => {
      const { column, bar } = await edges(page);
      const isWide = page.viewportSize()!.width > 800;
      const right = isWide
        ? await page.evaluate(() => document.documentElement.clientWidth)
        : column[1];
      return Math.max(Math.abs(column[0] - bar[0]), Math.abs(right - bar[1]));
    })
    .toBeLessThanOrEqual(2);
  return (await edges(page)).column;
}

test.describe('on every page', () => {
  test('one bar stays, with a working gear, from page to page', async ({ page, fake }) => {
    const check = async (name: string) => {
      await expect(page.locator(NAME)).toHaveText(name);
      await expect(page.locator(ANY_BAR)).toHaveCount(1);
      await expect(page.locator(BAR)).toBeVisible();
      await page.locator(GEAR).click();
      await expect(page.locator('.config-modal')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('.config-modal')).toBeHidden();
    };
    await expect(page.locator(COUNTS)).toBeVisible();
    const bar = await page.locator(BAR).elementHandle();
    await check('');
    await shownPosts(page).first().locator('[data-testid="postText"]').click();
    await expect(page).toHaveURL(/\/post\//);
    await check(`Post by @${fake.world.accounts.get(THREAD_AUTHOR)!.handle}`);
    await expect(page.locator(COUNTS)).toHaveCount(0);
    await follow(page, '/profile/demo.test');
    await check('Profile: @demo.test');
    await follow(page, '/notifications');
    await check('Notifications');
    await expect(page.locator(COUNTS)).toHaveCount(0);
    await follow(page, '/settings');
    await check('Settings');
    await follow(page, '/saved');
    await check('Saved Posts');
    await follow(page, '/');
    await check('');
    await expect(page.locator(COUNTS)).toContainText(`/${POSTS}`);
    // The same element throughout, and no page load in between
    expect(await bar!.evaluate((el) => el.isConnected)).toBe(true);
    expect(fake.pageLoads()).toBe(1);
  });

  for (const pathname of [THREAD, '/notifications', '/settings', '/saved']) {
    test(`it is there when the first page is ${pathname}`, async ({ page }) => {
      await page.goto(`https://bsky.app${pathname}`);
      await expect(page.locator(ANY_BAR)).toHaveCount(1);
      await expect(page.locator(GEAR)).toBeVisible();
      await expect(page.locator(NAME)).not.toHaveText('');
    });
  }

  test('a profile shows counts, and a URL with a DID names no one', async ({ page }) => {
    await open(page, `/profile/${THREAD_AUTHOR}`);
    await expect(page.locator(NAME)).toHaveText('Profile');
    await expect(page.locator(COUNTS)).toHaveText(/^\s*1\/\d+ \(\s*\d+ new\)\s*$/);
    await open(page, THREAD);
    await expect(page.locator(NAME)).toHaveText('Post');
  });

  /** Whether the bar is what shows at a point of it, `x` pixels from its left edge. */
  const showsAt = (page: Page, x: number) =>
    page.locator(BAR).evaluate((bar, x) => {
      const { left, bottom } = bar.getBoundingClientRect();
      return bar.contains(document.elementFromPoint(left + x, bottom - 10));
    }, x);

  test("bsky.app's composer covers it", async ({ page }) => {
    // So low that the composer reaches the bar
    await page.setViewportSize({ width: 900, height: 330 });
    await expect.poll(() => showsAt(page, 300)).toBe(true);
    await new FeedPage(page).pressKey('n');
    const editor = page.locator('.tiptap');
    if (!(await editor.isVisible())) await page.getByRole('button', { name: /new post/i }).click();
    await expect(editor).toBeVisible();
    await expect.poll(() => showsAt(page, 300)).toBe(false);
  });

  test.describe('on a phone', () => {
    test.use({ mobile: true });

    const above = async (page: Page, locator: Locator) => {
      await expect(locator).toBeVisible();
      await expect
        .poll(async () => {
          const { y, height } = await box(locator);
          return y + height - (await box(page.locator(BAR))).y;
        })
        .toBeLessThanOrEqual(1);
    };

    test('the round buttons and the reply prompt are above it', async ({ page }) => {
      const jump = page.locator('#bsky-navigator-jump-button');
      const compose = page.getByTestId('composeFAB').filter({ visible: true });
      await above(page, compose);
      await above(page, jump);
      await new FeedPage(page).pressKey('End');
      await above(page, page.getByTestId('loadLatestBtn').filter({ visible: true }));
      await open(page, THREAD);
      await above(page, jump);
      await above(page, page.getByText('Write your reply').filter({ visible: true }));
    });

    test("bsky.app's drawer covers it, and its tabs are below it", async ({ page }) => {
      await expect.poll(() => showsAt(page, 20)).toBe(true);
      const bar = await box(page.locator(BAR));
      const tabs = await box(page.locator('nav[role="navigation"]').filter({ visible: true }));
      expect(bar.y + bar.height).toBeCloseTo(tabs.y, 0);
      await page.getByRole('button', { name: 'Open drawer menu' }).click();
      await expect(page.getByTestId('drawer')).toBeInViewport();
      await expect.poll(() => showsAt(page, 20)).toBe(false);
    });
  });

  test('it comes back, working, when what holds it is replaced', async ({ page }) => {
    await expect(page.locator(COUNTS)).toContainText(`1/${POSTS}`);
    const bar = await page.locator(BAR).elementHandle();
    await page.evaluate((selector) => {
      const shell = document.querySelector('main')!.parentElement!;
      const fresh = shell.cloneNode(false) as Element;
      fresh.append(...[...shell.children].filter((el) => !el.matches(selector)));
      shell.replaceWith(fresh);
    }, BAR);
    await expect(page.locator(BAR)).toHaveCount(1);
    expect(await bar!.evaluate((el) => el.isConnected)).toBe(true);
    await expectInLine(page);
    await new FeedPage(page).pressKey('j');
    await expect(page.locator(COUNTS)).toContainText(`2/${POSTS}`);
    await page.locator(`${MAP} .feed-map-segment`).nth(4).click();
    await expect(page.locator(COUNTS)).toContainText(`5/${POSTS}`);
    await page.locator(GEAR).click();
    await expect(page.locator('.config-modal')).toBeVisible();
  });

  test('it comes back after main when main is put elsewhere', async ({ page }) => {
    await expect(page.locator(COUNTS)).toBeVisible();
    await page.evaluate(() => {
      const main = document.querySelector('main')!;
      main.parentElement!.append(main);
    });
    await expect
      .poll(() => page.locator(BAR).evaluate((bar) => bar.previousElementSibling?.tagName))
      .toBe('MAIN');
    await expect(page.locator(BAR)).toHaveCount(1);
  });

  test.describe('with the panel open', () => {
    const [post] = world.refs().feed;
    const id = post.split('/').pop()!;
    // More than the panel has room for
    const unseen = [...Array(20).keys()].map((i) => ({
      uri: `at://did:plc:replier/app.bsky.feed.post/r${i}`,
      rkey: `r${i}`,
      authorDid: 'did:plc:replier',
      authorHandle: 'replier.test',
      authorName: 'Replier',
      text: `Reply ${i}.`,
      indexedAt: FAKE_NOW,
    }));
    const record = {
      postId: id,
      uri: post,
      url: THREAD,
      watchedAt: FAKE_NOW,
      updatedAt: FAKE_NOW,
      lastActivityAt: FAKE_NOW,
      removedAt: null,
      baselined: true,
      known: unseen.map((reply) => reply.uri),
      knownBefore: null,
      unseen,
    };
    const watches = JSON.stringify({ version: 1, watches: { [id]: record } });
    test.use({ gmValues: { bluesky_navigator_watches: watches } });

    test('being put after main again keeps its focus and scroll position', async ({ page }) => {
      await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
      await page.keyboard.press('b');
      await page.keyboard.press('End');
      const more = page.getByRole('button', { name: 'Show 10 more' });
      await expect(more).toBeFocused();
      const scrolled = () =>
        page.locator('#bsky-nav-bar-panel .bsky-nav-bar-list').evaluate((el) => el.scrollTop);
      const before = await scrolled();
      expect(before).toBeGreaterThan(0);
      await page.evaluate(() => {
        const main = document.querySelector('main')!;
        main.parentElement!.append(main);
      });
      await expect
        .poll(() => page.locator(BAR).evaluate((bar) => bar.previousElementSibling?.tagName))
        .toBe('MAIN');
      await expect(more).toBeFocused();
      expect(await scrolled()).toBe(before);
      await page.keyboard.press('k');
      expect(await selectedNumber(new FeedPage(page))()).toBe(1);
    });
  });
});

test.describe('in line with the center column', () => {
  test('on Home, a thread and full width on a phone-size window', async ({ page }) => {
    const [left, right] = await expectInLine(page);
    expect(right - left).toBeCloseTo(600, 0);
    await page.setViewportSize({ width: 390, height: 800 });
    await expect.poll(async () => (await box(page.locator(BAR))).width).toBe(390);
    // The last width at which it is no wider than the column
    await page.setViewportSize({ width: 800, height: 800 });
    await expectInLine(page);
    expect((await box(page.locator(BAR))).width).toBeCloseTo(600, 0);
    await page.setViewportSize({ width: 1400, height: 800 });
    await expectInLine(page);
    await open(page, THREAD);
    await expectInLine(page);
  });

  test('full width on Messages, and back in line after it', async ({ page, fake }) => {
    await expectInLine(page);
    await page.evaluate(() => history.pushState({}, '', '/messages'));
    const full = () => page.evaluate(() => document.documentElement.clientWidth);
    await page.clock.runFor(1000);
    await expect.poll(async () => (await box(page.locator(BAR))).width).toBe(await full());
    await page.evaluate(() => history.pushState({}, '', '/'));
    await page.clock.runFor(1000);
    await expectInLine(page);
    expect(fake.problems()).toEqual([]);
  });

  test.describe('with a custom post width', () => {
    for (const compactLayout of [false, true]) {
      test.describe(compactLayout ? 'compact layout' : 'normal layout', () => {
        test.use({
          settings: { hideRightSidebar: true, postWidthDesktop: 750, compactLayout },
        });

        test('on Home and a thread, also after the width buttons', async ({ page }) => {
          const [left, right] = await expectInLine(page);
          expect(right - left).toBeCloseTo(750, 0);
          await page.locator('#narrowWidth').click();
          await expect
            .poll(async () => {
              const [newLeft, newRight] = await expectInLine(page);
              return newRight - newLeft;
            })
            .toBeCloseTo(700, 0);
          await open(page, THREAD);
          await expectInLine(page);
        });
      });
    }
  });

  test.describe('with the left sidebar collapsed', () => {
    test.use({ settings: { leftSidebarMode: 'Collapsible', leftSidebarCollapsed: true } });

    test('on Home and a thread, and as it opens and closes', async ({ page }) => {
      // Such as a ResizeObserver loop, which bsky.app reports to its makers
      const errors = await page.evaluateHandle(() => {
        const messages: string[] = [];
        window.addEventListener('error', (event) => messages.push(event.message));
        return messages;
      });
      const collapsed = await expectInLine(page);
      expect(collapsed[1] - collapsed[0]).toBeGreaterThan(610);
      await page.locator('#bsky-nav-left-nav-toggle').click();
      const expanded = await expectInLine(page);
      expect(expanded[1] - expanded[0]).toBeCloseTo(600, 0);
      await page.locator('#bsky-nav-left-nav-toggle').click();
      expect(await expectInLine(page)).toEqual(collapsed);
      expect(await errors.jsonValue()).toEqual([]);
      await open(page, THREAD);
      expect(await expectInLine(page)).toEqual(collapsed);
    });
  });
});

test.describe('wide on desktop', () => {
  const PANEL = '#bsky-nav-bar-panel';
  const RIGHT_COLUMN = 'div[style*="position: fixed"][style*="left: 50%"][style*="width: "]';
  const sidecar = (page: Page) => page.locator('#fixed-sidecar-panel.visible');
  const topOf = async (locator: Locator) => (await box(locator)).y;
  const bottomOf = async (locator: Locator) => {
    const { y, height } = await box(locator);
    return y + height;
  };

  const [post] = world.refs().feed;
  const id = post.split('/').pop()!;
  const unseen = [...Array(20).keys()].map((i) => ({
    uri: `at://did:plc:replier/app.bsky.feed.post/r${i}`,
    rkey: `r${i}`,
    authorDid: 'did:plc:replier',
    authorHandle: 'replier.test',
    authorName: 'Replier',
    text: `Reply ${i}.`,
    indexedAt: FAKE_NOW,
  }));
  const record = {
    postId: id,
    uri: post,
    url: THREAD,
    watchedAt: FAKE_NOW,
    updatedAt: FAKE_NOW,
    lastActivityAt: FAKE_NOW,
    removedAt: null,
    baselined: true,
    known: unseen.map((reply) => reply.uri),
    knownBefore: null,
    unseen,
  };
  test.use({
    gmValues: {
      bluesky_navigator_watches: JSON.stringify({ version: 1, watches: { [id]: record } }),
    },
    settings: {
      showReplySidecar: true,
      fixedSidecar: 'Fixed',
      hoverToFocus: false,
      enableSmoothScrolling: true,
    },
  });

  for (const width of [1000, 1280, 1920]) {
    test(`at ${width}px from the column to the right edge, with the left nav clear`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 720 });
      for (const pathname of ['/', THREAD, `/profile/${THREAD_AUTHOR}`, '/notifications']) {
        await page.goto(`https://bsky.app${pathname}`);
        await expect(page.locator(BAR)).toBeVisible();
        const off = () =>
          page.evaluate((selector) => {
            const columns = document.querySelectorAll('main [style*="max-width: 600px"]');
            const column = [...columns].find((el) => el.getBoundingClientRect().width > 0);
            const { left, right } = document.querySelector(selector)!.getBoundingClientRect();
            return [
              Math.round(left - (column?.getBoundingClientRect().left ?? -1)),
              Math.round(right - document.documentElement.clientWidth),
            ];
          }, BAR);
        await expect.poll(off, pathname).toEqual([0, 0]);
        const nav = await box(page.locator('nav[role="navigation"]').filter({ visible: true }));
        expect(nav.x + nav.width).toBeLessThanOrEqual((await box(page.locator(BAR))).x + 1);
      }
    });
  }

  /** Focus the last reply in the sidecar, which has more of them than it has room for. */
  async function toLastReply(page: Page) {
    const feed = new FeedPage(page);
    await expect.poll(selectedNumber(feed)).toBe(1);
    const replies = sidecar(page).locator('.sidecar-post');
    await expect(replies).toHaveCount(8);
    await feed.pressKey('ArrowRight');
    await expect(replies.first()).toHaveClass(/reply-selection-active/);
    await feed.pressKey('End');
    await expect(replies.last()).toHaveClass(/reply-selection-active/);
    return replies.last();
  }

  /** How far above the bar, or its open list, the sidecar ends. */
  const gapTo = (page: Page, selector: string) => async () =>
    (await topOf(page.locator(selector))) - (await bottomOf(sidecar(page)));
  /** How far the reply is out of the part of the sidecar that shows. */
  const hiddenPart = (page: Page, reply: Locator) => async () => {
    const content = sidecar(page).locator('.fixed-sidecar-panel-content');
    return Math.max(
      (await topOf(content)) - (await topOf(reply)),
      (await bottomOf(reply)) - (await bottomOf(content))
    );
  };

  // Beside the feed, and over it where there is no room
  for (const [name, width] of [
    ['beside the feed', 1280],
    ['over the feed', 900],
  ] as const) {
    test(`the sidecar ${name} ends above the bar, its focused reply in view`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      const reply = await toLastReply(page);
      await expect(page.locator(`${BAR} ${MAP} .feed-map-segment`)).toHaveCount(POSTS);
      await expect.poll(gapTo(page, BAR)).toBeCloseTo(8, 0);
      await expect.poll(hiddenPart(page, reply)).toBeLessThanOrEqual(1);

      await page.keyboard.press('b');
      await expect(page.locator(PANEL)).toBeVisible();
      expect((await box(page.locator(PANEL))).width).toBe((await box(page.locator(BAR))).width);
      await expect.poll(gapTo(page, PANEL)).toBeCloseTo(8, 0);
      await expect.poll(hiddenPart(page, reply)).toBeLessThanOrEqual(1);
      await page.keyboard.press('Escape');
      await expect(page.locator(PANEL)).toBeHidden();
      await expect.poll(gapTo(page, BAR)).toBeCloseTo(8, 0);
      await expect.poll(hiddenPart(page, reply)).toBeLessThanOrEqual(1);

      await page.setViewportSize({ width, height: 600 });
      await expect.poll(gapTo(page, BAR)).toBeCloseTo(8, 0);
      await expect.poll(hiddenPart(page, reply)).toBeLessThanOrEqual(1);
    });
  }

  test('the sidecar follows as the feed map leaves the bar and comes back', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await toLastReply(page);
    await expect.poll(gapTo(page, BAR)).toBeCloseTo(8, 0);
    const { height } = await box(page.locator(BAR));
    await page.locator(GEAR).click();
    await page.locator('.config-modal').getByText('Feed Map', { exact: true }).first().click();
    const position = page.locator('.config-modal [name="feedMapPosition"]');
    await position.selectOption('Hidden');
    await expect.poll(async () => (await box(page.locator(BAR))).height).toBeLessThan(height);
    await expect.poll(gapTo(page, BAR)).toBeCloseTo(8, 0);
    await position.selectOption('Bottom status bar');
    await expect
      .poll(async () => (await box(page.locator(BAR))).height)
      .toBeGreaterThan(height - 2);
    await expect.poll(gapTo(page, BAR)).toBeCloseTo(8, 0);
  });

  test('a reply the reader has scrolled away from stays away', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    const reply = await toLastReply(page);
    await expect.poll(hiddenPart(page, reply)).toBeLessThanOrEqual(1);
    const content = sidecar(page).locator('.fixed-sidecar-panel-content');
    await content.evaluate((el) => el.scrollTo({ top: 0, behavior: 'instant' }));
    await page.keyboard.press('b');
    await expect.poll(gapTo(page, PANEL)).toBeCloseTo(8, 0);
    expect(await content.evaluate((el) => el.scrollTop)).toBe(0);
  });

  test("the sidecar's line and button are never over the bar", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    await expect(sidecar(page)).toBeVisible();
    const line = page.locator('#fixed-sidecar-connector.visible');
    await expect
      .poll(async () => (await bottomOf(line)) - (await topOf(page.locator(BAR))))
      .toBeLessThanOrEqual(1);
    await page.keyboard.press('b');
    await expect
      .poll(async () => (await bottomOf(line)) - (await topOf(page.locator(PANEL))))
      .toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');

    await sidecar(page).locator('.fixed-sidecar-panel-close').click();
    const button = page.locator('#fixed-sidecar-toggle.visible');
    await expect(button).toBeVisible();
    /** Scroll until the selected post begins this far above the bar. */
    const put = (above: number) =>
      page.evaluate(
        ([selector, px]) => {
          const post = document.querySelector('.item-selection-active')!;
          const bar = document.querySelector(selector as string)!;
          const top = bar.getBoundingClientRect().top - (px as number);
          // Room to scroll up, as if there were posts before it
          document.querySelector<HTMLElement>('main')!.style.paddingTop = '900px';
          window.scrollBy({
            top: post.getBoundingClientRect().top - top,
            behavior: 'instant',
          });
        },
        [BAR, above] as const
      );
    await put(20);
    await expect
      .poll(async () => (await topOf(page.locator(BAR))) - (await bottomOf(button)))
      .toBeCloseTo(8, 0);
    await expect(button).toBeInViewport({ ratio: 1 });
    // Behind the bar, its button shows no more than it does
    await put(-10);
    await expect(button).not.toBeInViewport();
  });

  test.describe("Bluesky's right column", () => {
    const FEEDS = [
      'Kettles',
      'Herons',
      'Sourdough',
      'Tide tables',
      'Night trains',
      'Moss',
      'Lighthouses',
      'Chess',
      'Pottery',
      'Comets',
    ];
    const FEED_URI = 'at://did:plc:qrz3lhbyuxbeilrc6nekdqme/app.bsky.feed.generator/';
    test.use({
      world: worldBuilder()
        .withAccounts()
        .withFeed(POSTS)
        .withReplies(0, 8)
        .withTrends(FEEDS.map((name, i) => ({ id: `t${i}`, name, posts: 0 }))),
    });

    const column = (page: Page) => page.locator(RIGHT_COLUMN).filter({ hasText: 'Privacy' });
    const feed = (page: Page, name: string) =>
      column(page).locator(`[role="link"][aria-label="${name}"]`);

    type Answer = { preferences: { $type: string; items: object[] }[] };
    /** Open Home with these feeds pinned after Following, and Bluesky's own trending topics on. */
    async function openWithFeeds(page: Page) {
      const change = async (method: string, edit: (answer: Answer) => object) => {
        const isIt = (url: string) => url.includes(`/xrpc/${method}`);
        const [response] = await Promise.all([
          page.waitForResponse((r) => isIt(r.url()) && r.request().method() === 'GET'),
          page.reload(),
        ]);
        const json = edit(await response.json());
        const headers = await response.allHeaders();
        // That of the answer before the edit
        delete headers['content-length'];
        await page.route(
          (url) => isIt(url.href),
          (route) =>
            route.request().method() === 'GET' ? route.fulfill({ json, headers }) : route.fallback()
        );
      };

      await change('app.bsky.actor.getPreferences', ({ preferences }) => {
        const saved = preferences.find(({ $type }) => $type.endsWith('#savedFeedsPrefV2'))!;
        const pins = FEEDS.map((_, i) => ({
          // bsky.app takes only an id of 13 such letters
          id: `3kkkkkkkkkkk${'abcdefghij'[i]}`,
          type: 'feed',
          value: `${FEED_URI}t${i}`,
          pinned: true,
        }));
        saved.items.push(...pins);
        return { preferences };
      });
      await change('app.bsky.unspecced.getConfig', (config) => ({
        ...config,
        topicsEnabled: true,
      }));
      // bsky.app keeps the pinned feeds it knew, and wouldn't ask for them
      await page.addInitScript(async () => {
        const stored = JSON.parse(localStorage.getItem('BSKY_STORAGE')!);
        localStorage.setItem(
          'BSKY_STORAGE',
          JSON.stringify({ ...stored, trendingDisabled: false })
        );
        for (const { name } of await indexedDB.databases()) {
          if (name!.startsWith('react-query-cache')) indexedDB.deleteDatabase(name!);
        }
      });
      await page.reload();
      await expect(feed(page, 'Comets')).toBeVisible();
      await expect(column(page).getByText('Trending', { exact: true })).toBeAttached();
      await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    }

    const over = (page: Page, selector: string) => async () =>
      (await bottomOf(column(page))) - (await topOf(page.locator(selector)));
    /** Whether a click at the middle of the column, this far below the top of `selector`, is for it. */
    const isOnTop = (page: Page, selector: string, below: number) =>
      column(page).evaluate(
        (el, [target, px]) => {
          const { left, width } = el.getBoundingClientRect();
          const bar = document.querySelector(target as string)!;
          const y = bar.getBoundingClientRect().top + (px as number);
          return bar.contains(document.elementFromPoint(left + width / 2, y));
        },
        [selector, below] as const
      );

    for (const height of [720, 420]) {
      test(`shows its feeds as Bluesky does and scrolls as a whole, ${height}px high`, async ({
        page,
      }) => {
        await page.setViewportSize({ width: 1280, height });
        await openWithFeeds(page);
        await page.locator('.fixed-sidecar-panel-close').click();
        // "More feeds" is a link that the script's styles for posts leave alone
        const own = await box(column(page).locator('[aria-label="More feeds"]'));
        for (const name of ['Following', ...FEEDS]) {
          const row = await box(feed(page, name));
          expect(row.height, name).toBeCloseTo(own.height, 0);
          expect(row.x, name).toBeCloseTo(own.x, 0);
          const icon = await box(feed(page, name).locator('> div').first());
          expect(icon.width, name).toBeCloseTo(20, 0);
        }

        for (const selector of [BAR, PANEL]) {
          if (selector === PANEL) await page.keyboard.press('b');
          await expect(page.locator(selector)).toBeVisible();
          await expect.poll(over(page, selector)).toBeLessThanOrEqual(0.5);
          for (const below of [5, 40]) expect(await isOnTop(page, selector, below)).toBe(true);
          const last = column(page).getByText('Privacy');
          await column(page).evaluate((el) => el.scrollTo(0, el.scrollHeight));
          expect(await bottomOf(last)).toBeLessThanOrEqual(await topOf(page.locator(selector)));
          await expect(last).toBeInViewport({ ratio: 1 });
          await column(page).evaluate((el) => el.scrollTo(0, 0));
          await expect(column(page).getByPlaceholder('Search')).toBeInViewport({ ratio: 1 });
        }
      });
    }

    test("the search's suggestions are not cut off by it", async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 320 });
      await openWithFeeds(page);
      await page.locator('.fixed-sidecar-panel-close').click();
      await page.keyboard.press('b');
      await expect(page.locator(PANEL)).toBeVisible();
      await column(page).getByPlaceholder('Search').fill('orla');
      const option = page.getByRole('option').filter({ hasText: '@orla.test' });
      await expect(option).toBeVisible();
      // Below the end of the column, over the list
      expect(await bottomOf(option)).toBeGreaterThan(await bottomOf(column(page)));
      const isShown = await option.evaluate((el) => {
        const { left, top, width, height } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      });
      expect(isShown).toBe(true);
    });
  });

  test('in a very low window the sidecar goes while the list is open, and comes back', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    const reply = await toLastReply(page);
    await expect.poll(hiddenPart(page, reply)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 1280, height: 300 });
    await expect.poll(gapTo(page, BAR)).toBeCloseTo(8, 0);
    const panel = page.locator('#fixed-sidecar-panel');
    const line = page.locator('#fixed-sidecar-connector');
    const content = panel.locator('.fixed-sidecar-panel-content');
    const scrolled = () => content.evaluate((el) => el.scrollTop);
    const before = await scrolled();
    expect(before).toBeGreaterThan(0);
    await page.keyboard.press('b');
    await expect(page.locator(PANEL)).toBeVisible();
    await expect(panel).toBeHidden();
    await expect(line).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(panel).toBeVisible();
    await expect(line).toBeVisible();
    await expect.poll(gapTo(page, BAR)).toBeCloseTo(8, 0);
    expect(await scrolled()).toBe(before);
    await expect(reply).toHaveClass(/reply-selection-active/);
  });

  for (const isInSidecar of [false, true]) {
    const name = isInSidecar ? 'with a reply focused in it before' : 'with the post focused';
    test(`keys pass by a sidecar that has no room, ${name}`, async ({ page }) => {
      const feed = new FeedPage(page);
      await page.setViewportSize({ width: 1280, height: 300 });
      await expect.poll(selectedNumber(feed)).toBe(1);
      const panel = page.locator('#fixed-sidecar-panel');
      const reply = panel.locator('.sidecar-post').first();
      await expect(reply).toBeVisible();
      const focused = panel.locator('.reply-selection-active');
      if (isInSidecar) {
        await feed.pressKey('ArrowRight');
        await expect(focused).toHaveCount(1);
      }
      const post = shownPosts(page).first();
      await page.keyboard.press('b');
      await expect(panel).toBeHidden();
      // Out of the list, which takes all keys while it has the focus
      await page.mouse.click(60, 100);
      await expect(page.locator(PANEL)).toBeVisible();
      await expect(post).toHaveClass(/item-selection-active/);

      await page.keyboard.press('ArrowRight');
      await expect(post).toHaveClass(/item-selection-active/);
      await page.keyboard.press('l');
      await expect(post.getByTestId('likeBtn')).toHaveAttribute('aria-label', /^Unlike/);
      await expect(panel.locator('[aria-pressed="true"][aria-label*="ike"]')).toHaveCount(0);

      await page.keyboard.press('b');
      await page.keyboard.press('Escape');
      await expect(page.locator(PANEL)).toBeHidden();
      await expect(reply).toBeVisible();
      await expect(focused).toHaveCount(isInSidecar ? 1 : 0);
      await expect(post).toHaveClass(
        isInSidecar ? /item-selection-child-focused/ : /item-selection-active/
      );
      // Now they are for the sidecar again
      await feed.pressKey('ArrowRight');
      await feed.pressKey('j');
      await expect(panel.locator('.sidecar-post').nth(1)).toHaveClass(/reply-selection-active/);
    });
  }

  test('the sidecar goes as soon as not all of its header fits', async ({ page }) => {
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    await expect(sidecar(page)).toBeVisible();
    await page.keyboard.press('b');
    await expect(page.locator(PANEL)).toBeVisible();
    const seen = new Set<boolean>();
    // A pixel of the window is about half a pixel of room
    for (let height = 350; height >= 310; height -= 1) {
      await page.setViewportSize({ width: 1280, height });
      const cutOff = await page.evaluate(async () => {
        for (let i = 0; i < 3; i++) await new Promise((done) => requestAnimationFrame(done));
        const panel = document.querySelector('#fixed-sidecar-panel')!;
        if (getComputedStyle(panel).visibility === 'hidden') return null;
        const header = panel.querySelector('.fixed-sidecar-panel-header')!;
        const inside = panel.getBoundingClientRect().top + panel.clientTop + panel.clientHeight;
        return header.getBoundingClientRect().bottom - inside;
      });
      seen.add(cutOff === null);
      if (cutOff !== null) expect(cutOff, `${height}px`).toBeLessThanOrEqual(0.6);
    }
    expect([...seen]).toEqual([false, true]);
  });

  test('the first frame with the open list has the sidecar above it', async ({ page }) => {
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    await expect.poll(gapTo(page, BAR)).toBeCloseTo(8, 0);
    const first = await page.evaluateHandle((selector) => {
      const panel = document.querySelector(selector)!;
      const gaps: number[] = [];
      // Called after the script's own observer of the list, and before the frame is drawn
      new ResizeObserver(() => {
        const { top, height } = panel.getBoundingClientRect();
        const { bottom } = document.querySelector('#fixed-sidecar-panel')!.getBoundingClientRect();
        if (height > 0) gaps.push(top - bottom);
      }).observe(panel);
      return gaps;
    }, PANEL);
    await page.keyboard.press('b');
    await expect.poll(async () => (await first.jsonValue()).length).toBeGreaterThan(0);
    expect((await first.jsonValue())[0]).toBeCloseTo(8, 0);
  });

  test('a post opened in the list, or shown for the mouse, is no wider than on Home', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 900 });
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    await page.keyboard.press('b');
    await page.keyboard.press('j');
    const opened = page.locator('.bsky-nav-bar-post');
    await expect(opened).toBeVisible();
    expect((await box(opened)).width).toBeLessThanOrEqual(600);
    await page.locator(`${PANEL} [data-bar-focus]`).nth(4).hover();
    await page.clock.runFor(400);
    const hovered = page.locator('.bsky-nav-bar-hover-post');
    await expect(hovered).toBeVisible();
    expect((await box(hovered)).width).toBeLessThanOrEqual(600);
  });

  test.describe('with the feed map magnified', () => {
    test.use({ settings: { feedMapStyle: 'Advanced', feedMapZoomEnabled: true, feedMapZoom: 5 } });

    test('the map is drawn once a frame, however often the bar moves', async ({ page }) => {
      const drawing = page.locator(`${BAR} .feed-map-connector-svg`);
      await expect(drawing).toBeVisible();
      const times = await drawing.evaluate(async (svg) => {
        const frame = () => new Promise((done) => requestAnimationFrame(done));
        // Written once each time it is drawn, which goes through every post
        const observer = new MutationObserver(() => {});
        observer.observe(svg, { attributeFilter: ['viewBox'] });
        await frame();
        observer.takeRecords();
        for (let i = 0; i < 3; i++) {
          document.dispatchEvent(
            new CustomEvent('bsky-nav-bar-changed', { detail: { isMoved: true } })
          );
        }
        const atOnce = observer.takeRecords().length;
        let later = 0;
        new MutationObserver((records) => (later += records.length)).observe(svg, {
          attributeFilter: ['viewBox'],
        });
        await frame();
        await frame();
        return [atOnce, later];
      });
      expect(times).toEqual([0, 1]);
    });

    test('the map is drawn anew as the bar gets wider', async ({ page }) => {
      const drawing = page.locator(`${BAR} .feed-map-connector-svg`);
      await expect(drawing).toBeVisible();
      /** By how much what was drawn is narrower than the place for it. */
      const missing = () =>
        drawing.evaluate((el) => {
          const [, , width] = el.getAttribute('viewBox')!.split(' ').map(Number);
          return Math.round(el.getBoundingClientRect().width - width);
        });
      await expect.poll(missing).toBe(0);
      const { width } = await box(drawing);
      await page.setViewportSize({ width: 1700, height: 720 });
      await expect.poll(async () => (await box(drawing)).width).toBeGreaterThan(width + 100);
      await expect.poll(missing).toBe(0);
    });
  });
});

test.describe('on Home', () => {
  test('the counts are in the toolbar, with the date range as their title', async ({ page }) => {
    await expect(page.locator(COUNTS)).toHaveText(/^\s*1\/12 \(\s*\d+ new\)\s*$/);
    await expect(page.locator(`${TOOLBAR} #infoIndicator`)).toHaveAttribute(
      'title',
      /^2026-\d\d-\d\d \d\d:\d\d[ap]m - 2026-\d\d-\d\d \d\d:\d\d[ap]m$/
    );
  });

  test('the counts fit in the toolbar, and come with it to Saved and a profile', async ({
    page,
  }) => {
    const inPlace = async () => {
      await expect(page.locator(COUNTS)).toBeVisible();
      await expect(page.locator('#itemCountStats')).toHaveCount(1);
      const parts = page.locator(`${TOOLBAR} .toolbar-row > *`).filter({ visible: true });
      const boxes = await Promise.all((await parts.all()).map(box));
      for (const [i, { x }] of boxes.entries()) {
        if (i > 0) expect(x).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width - 0.5);
      }
      const last = boxes.at(-1)!;
      const row = await box(page.locator(`${TOOLBAR} .toolbar-row`));
      expect(last.x + last.width).toBeLessThanOrEqual(row.x + row.width + 0.5);
    };
    await inPlace();
    await follow(page, '/saved');
    await inPlace();
    await follow(page, '/profile/demo.test');
    await inPlace();
    await follow(page, '/');
    await inPlace();
    await expect(page.locator(COUNTS)).toContainText(`/${POSTS}`);
  });

  test('the feed map moves to the toolbar and back', async ({ page }) => {
    const segments = (where: string) => page.locator(`${where} ${MAP} .feed-map-segment`);
    await expect(segments(BAR)).toHaveCount(POSTS);
    // Above the row
    const map = await box(page.locator(MAP));
    expect(map.y + map.height).toBeLessThanOrEqual((await box(page.locator(ROW))).y);
    const withMap = (await box(page.locator(BAR))).height;

    await page.locator(GEAR).click();
    await page.locator('.config-modal').getByText('Feed Map', { exact: true }).first().click();
    const position = page.locator('.config-modal [name="feedMapPosition"]');
    await position.selectOption('Top toolbar');
    await expect(segments('#bsky-navigator-toolbar')).toHaveCount(POSTS);
    await expect(segments(BAR)).toHaveCount(0);
    expect((await box(page.locator(BAR))).height).toBeLessThan(withMap);
    await position.selectOption('Bottom status bar');
    await expect(segments(BAR)).toHaveCount(POSTS);
    await expect(segments('#bsky-navigator-toolbar')).toHaveCount(0);
  });

  test("the map's tooltip shows above the bar", async ({ page }) => {
    await expect(page.locator(`${MAP} .feed-map-segment`)).toHaveCount(POSTS);
    await page.locator(`${MAP} .feed-map-segment`).nth(3).hover();
    await page.clock.runFor(1000);
    const tooltip = page.locator('.feed-map-tooltip.visible');
    await expect(tooltip).toContainText('(post 4)');
    const { y, height } = await box(tooltip);
    expect(y + height).toBeLessThanOrEqual((await box(page.locator(MAP))).y);
  });
});

test.describe('what the bar covers', () => {
  /** How far the last post reaches below the top of the bar, with the page scrolled to its end. */
  const overlap = (page: Page) =>
    page.evaluate(
      ([bar, post]) => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        const bottoms = [...document.querySelectorAll<HTMLElement>(post)]
          .filter((el) => el.offsetParent)
          .map((el) => el.getBoundingClientRect().bottom);
        return Math.max(...bottoms) - document.querySelector(bar)!.getBoundingClientRect().top;
      },
      [BAR, POST]
    );

  for (const mobile of [false, true]) {
    for (const reversed of [false, true]) {
      test.describe(`${mobile ? 'phone' : 'desktop'}, ${reversed ? 'oldest' : 'newest'} first`, () => {
        test.use({
          mobile,
          gmValues: {
            bluesky_state: JSON.stringify({ feedSortReverse: reversed, lastUpdated: FAKE_NOW }),
          },
        });

        test('the last post on Home and in a thread can be above it', async ({ page }) => {
          await expect(shownPosts(page)).toHaveCount(POSTS);
          await expect.poll(() => overlap(page)).toBeLessThanOrEqual(0);
          await open(page, THREAD);
          await expect(shownPosts(page)).toHaveCount(9);
          await expect.poll(() => overlap(page)).toBeLessThanOrEqual(0);
        });
      });
    }
  }

  test('its height is kept free at the end of the page', async ({ page }) => {
    await expect(page.locator(MAP)).toBeVisible();
    const free = () =>
      page.evaluate(() => {
        const screens = [...document.querySelectorAll<HTMLElement>('main [style*="100dvh"]')];
        const shown = screens.find((el) => el.offsetParent)!;
        return parseFloat(getComputedStyle(shown).paddingBottom);
      });
    // Both can still change, as the feed map comes in or goes
    const missing = async () => (await box(page.locator(BAR))).height - (await free());
    await expect.poll(missing).toBeCloseTo(0, 0);
    await follow(page, '/notifications');
    await expect.poll(missing).toBeCloseTo(0, 0);
  });

  test.describe('at the end of the page', () => {
    /** The free room at the end of the page shown. */
    const free = (page: Page) =>
      page.evaluate(() => {
        const screens = [...document.querySelectorAll<HTMLElement>('main [style*="100dvh"]')];
        return parseFloat(getComputedStyle(screens.find((el) => el.offsetParent)!).paddingBottom);
      });
    const barHeight = async (page: Page) => (await box(page.locator(BAR))).height;
    const lastPost = (page: Page) => shownPosts(page).filter({ hasText: `(post ${POSTS})` });

    /** Scroll Home to its end, with the feed map in the bar. */
    async function toEnd(page: Page) {
      await expect(page.locator(`${BAR} ${MAP} .feed-map-segment`)).toHaveCount(POSTS);
      await expect.poll(async () => (await free(page)) - (await barHeight(page))).toBeCloseTo(0, 0);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await expect(lastPost(page)).toBeInViewport();
    }

    test('the posts stay in place as the bar gets lower', async ({ page }) => {
      // The dialog with the feed map's setting is over the page
      await page.locator(GEAR).click();
      await page.locator('.config-modal').getByText('Feed Map', { exact: true }).first().click();
      const position = page.locator('.config-modal [name="feedMapPosition"]');
      await expect(position).toBeVisible();
      await toEnd(page);
      const { y } = await box(lastPost(page));
      const high = await barHeight(page);
      await position.selectOption('Hidden');
      await expect(page.locator(MAP)).toHaveCount(0);
      const low = await barHeight(page);
      expect(low).toBeLessThan(high);
      // Two frames: the room could follow the height in the first
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      );
      expect(Math.abs((await box(lastPost(page))).y - y)).toBeLessThanOrEqual(1);
      expect(await free(page)).toBeCloseTo(high, 0);

      // The room goes once that moves nothing
      await page.evaluate(() => window.scrollBy({ top: -200, behavior: 'instant' }));
      await expect.poll(() => free(page)).toBeCloseTo(low, 0);
      expect(Math.abs((await box(lastPost(page))).y - y - 200)).toBeLessThanOrEqual(1);
    });

    test('the next page has no more room than its bar needs', async ({ page }) => {
      await toEnd(page);
      const high = await barHeight(page);
      await follow(page, '/notifications');
      await expect(page.locator(MAP)).toHaveCount(0);
      expect(await barHeight(page)).toBeLessThan(high);
      await expect.poll(async () => (await free(page)) - (await barHeight(page))).toBeCloseTo(0, 0);
    });
  });

  test.describe('with "fit posts to screen" on', () => {
    const tall = worldBuilder()
      .withAccounts()
      .withFeed(3)
      .withImage(0, 'ridge-sunrise', { width: 1053, height: 1340 });
    test.use({ world: tall, settings: { fitPostsToScreen: true } });
    const [, , did, , rkey] = tall.refs().feed[0].split('/');

    for (const [where, pathname] of [
      ['Home', '/'],
      ['a thread', `/profile/${did}/post/${rkey}`],
    ]) {
      test(`a fitted post on ${where} ends above it, whatever opens from it`, async ({ page }) => {
        await open(page, pathname);
        const item = shownPosts(page).first();
        const image = item.locator('[data-bsky-nav-fit-media]');
        await expect(image).toBeVisible();
        const cap = () =>
          page.evaluate(() =>
            document.documentElement.style.getPropertyValue('--bsky-nav-fit-height')
          );
        // At the top of what the bars leave free
        const bottom = () =>
          item.evaluate((el) => {
            el.scrollIntoView({ block: 'start' });
            return el.getBoundingClientRect().bottom;
          });
        await expect
          .poll(async () => (await bottom()) - (await box(page.locator(BAR))).y)
          .toBeLessThanOrEqual(1);

        const before = await cap();
        await page.locator(BAR).evaluate((bar) => {
          const panel = document.createElement('div');
          panel.style.height = '200px';
          bar.prepend(panel);
        });
        // Two frames: the fit is measured again in the first
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
        );
        expect(await cap()).toBe(before);
      });
    }
  });
});

test.describe('the load button', () => {
  /** At the left end of the row, right below the toolbar's, with the gear at the right end. */
  const inPlace = async (page: Page) => {
    const image = '.indicator-image:not(.load-time-icon)';
    const x = async (button: string) => (await box(page.locator(`${button} ${image}`))).x;
    await expect
      .poll(async () => (await x(LOAD)) - (await x('#topLoadIndicator')))
      .toBeCloseTo(0, 0);
    // The clock is on the arrow
    const y = async (picture: string) => (await box(page.locator(`${LOAD} ${picture}`))).y;
    expect(Math.abs((await y('.load-time-icon')) - (await y(image)))).toBeLessThanOrEqual(2);
    const [load, news, gear, row] = [
      await box(page.locator(LOAD)),
      await box(page.locator(`${BAR} .bsky-nav-bar-news`)),
      await box(page.locator(GEAR)),
      await box(page.locator(ROW)),
    ];
    // The picture ends before the news too
    const picture = await box(page.locator(`${LOAD} ${image}`));
    expect(Math.max(load.x + load.width, picture.x + picture.width)).toBeLessThanOrEqual(news.x);
    expect(news.x + news.width).toBeLessThanOrEqual(gear.x);
    expect(gear.x + gear.width).toBeLessThanOrEqual(row.x + row.width);
    for (const { y, height } of [load, gear]) {
      expect(y).toBeGreaterThanOrEqual(row.y);
      expect(y + height).toBeLessThanOrEqual(row.y + row.height);
    }
  };

  test.describe('newest first', () => {
    test.use({ world: worldBuilder().withAccounts().withFeed(36) });

    test('loads older posts, and is on Home only', async ({ page }) => {
      const feed = new FeedPage(page);
      await expect.poll(async () => (await visiblePosts(feed)()).length).toBe(30);
      const button = page.locator(`${LOAD} [title="Load older items"]`);
      await expect(button).toBeVisible();
      await inPlace(page);
      await page.setViewportSize({ width: 320, height: 700 });
      await inPlace(page);
      await page.setViewportSize({ width: 1280, height: 720 });
      await button.locator('a').click();
      await expect.poll(async () => (await visiblePosts(feed)()).length).toBe(36);

      await follow(page, '/saved');
      await expect(page.locator(NAME)).toHaveText('Saved Posts');
      await expect(page.locator(LOAD)).toHaveCount(0);
      await follow(page, '/profile/demo.test');
      await expect(page.locator(NAME)).toHaveText('Profile: @demo.test');
      await expect(page.locator(LOAD)).toHaveCount(0);
      await follow(page, '/');
      await expect(button).toBeVisible();
    });
  });

  test.describe('oldest first', () => {
    test.use({
      gmValues: {
        bluesky_state: JSON.stringify({ feedSortReverse: true, lastUpdated: FAKE_NOW }),
      },
    });

    test('loads newer posts', async ({ page, fake }) => {
      const feed = new FeedPage(page);
      const order = [...Array(POSTS).keys()].map((i) => POSTS - i);
      await expect.poll(visiblePosts(feed)).toEqual(order);
      const button = page.locator(`${LOAD} [title="Load newer items"]`);
      await expect(button).toBeVisible();
      await inPlace(page);

      fake.world.addPost({
        author: fake.world.posts.get(fake.refs.feed[0])!.authorDid,
        createdAt: new Date(Date.parse(FAKE_NOW) + 60_000).toISOString(),
        text: 'Fresh off the press. (post 0)',
      });
      // As in feed-tabs.spec.ts: bsky.app offers newer posts once the feed is scrolled down
      await page.clock.fastForward(120_000);
      await feed.pressKey('End');
      await expect.poll(selectedNumber(feed)).toBe(1);
      await expect(page.locator("button[aria-label^='Load new']").first()).toBeAttached();
      await button.locator('a').click();
      await expect.poll(visiblePosts(feed)).toEqual([...order, 0]);
    });
  });
});

test('news in the button replaces the page name, and gives it back; the button stays', async ({
  browser,
}) => {
  // UIManager alone, in an empty page
  const [{ output }] = (await build({
    configFile: false,
    logLevel: 'error',
    build: {
      write: false,
      lib: {
        entry: path.join(ROOT, 'src/components/UIManager.js'),
        formats: ['iife'],
        name: 'UIManagerUnderTest',
      },
    },
  })) as unknown as [{ output: { code: string }[] }];
  const page = await browser.newPage();
  await page.addScriptTag({ path: path.join(ROOT, 'node_modules/jquery/dist/jquery.min.js') });
  await page.addScriptTag({ content: output[0].code });
  const texts = await page.evaluate(() => {
    const { UIManagerUnderTest: UIManager } = window as unknown as {
      UIManagerUnderTest: new (config: object) => {
        createStatusBar(): void;
        setPageName(text: string): void;
        setToggle(button: Element): void;
        showPageName(isShown: boolean): void;
        getBarSections(): Record<'row' | 'news' | 'info' | 'controls', Element>;
      };
    };
    const manager = new UIManager({ open() {} });
    manager.createStatusBar();
    const { news } = manager.getBarSections();
    const toggle = document.createElement('button');
    manager.setToggle(toggle);
    const seen: string[] = [];
    const step = (run: () => void) => {
      run();
      seen.push(news.textContent!);
    };
    step(() => manager.setPageName('<b>Notifications</b>'));
    step(() => {
      toggle.textContent = '8 new';
      manager.showPageName(false);
    });
    step(() => manager.setPageName('Settings'));
    step(() => {
      toggle.textContent = '';
      manager.showPageName(true);
    });
    seen.push(String(news.firstElementChild === toggle));
    return seen;
  });
  expect(texts).toEqual(['<b>Notifications</b>', '8 new', '8 new', 'Settings', 'true']);
  await page.close();
});
