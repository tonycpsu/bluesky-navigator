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

/** Wait until the bar is as wide as the column and right above or below it, and return its edges. */
async function expectInLine(page: Page) {
  await expect
    .poll(async () => {
      const { column, bar } = await edges(page);
      return Math.max(Math.abs(column[0] - bar[0]), Math.abs(column[1] - bar[1]));
    })
    .toBeLessThanOrEqual(2);
  return (await edges(page)).bar;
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
      const scrolled = () => page.locator('.bsky-nav-bar-list').evaluate((el) => el.scrollTop);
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
          await expect.poll(async () => (await box(page.locator(BAR))).width).toBeCloseTo(700, 0);
          await expectInLine(page);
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
