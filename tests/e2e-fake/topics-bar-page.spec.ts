/**
 * The topics bar at the top of the page, on every page, against the fake Bluesky
 * (src/bar/TopicsBarPlace.js). What the line and its list do is in topics-bar.spec.ts and
 * topics-list.spec.ts; the toolbar is in topics-bar-top.spec.ts.
 */

import type { Locator, Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';
import {
  TRENDING_KEY,
  changeSettings,
  storeElsewhere,
  trending,
  trendsValue,
  type Topic,
} from './topics-bar-helpers';

const TOOLBAR = '#bsky-navigator-toolbar';
const BAR = '#bsky-navigator-global-statusbar';
const LINE = '.bsky-nav-bar-topics';
const PAGE = 'Top of page';

const COMET: Topic = { id: 'comet', name: 'Comet', description: 'Seen with the naked eye' };
const RAIL: Topic = { id: 'rail', name: 'Rail strike', category: 'politics' };
const MANY: Topic[] = Array.from({ length: 25 }, (_, i) => ({ id: `t${i}`, name: `Topic ${i}` }));

const ON = {
  hoverToFocus: false,
  topicsBar: true,
  topicsBarPosition: PAGE,
  topicsBarSeconds: 60,
  feedMapPosition: 'Top toolbar',
};
const world = worldBuilder().withAccounts().withFeed(12).withReplies(0, 12);
const [, , AUTHOR, , RKEY] = world.refs().feed[0].split('/');

test.use({ world, settings: ON, gmValues: trending(COMET, RAIL), persistGm: true });

const line = (page: Page) => page.locator(LINE);
const link = (page: Page) => line(page).getByRole('link');
const list = (page: Page) => page.locator('#bsky-nav-topics-list');
const rows = (page: Page) => list(page).locator('.bsky-nav-bar-trend');
const press = (page: Page, key: string) => page.keyboard.press(key);
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;
const ready = (page: Page) => expect.poll(selectedNumber(new FeedPage(page))).toBe(1);

/** The edges of the line and the status bar, and how far the page can scroll. */
const edges = (page: Page) =>
  page.evaluate(
    ([lineOf, barOf]) => {
      const own = document.querySelector(lineOf)!.getBoundingClientRect();
      const bar = document.querySelector(barOf)!.getBoundingClientRect();
      return {
        top: own.top,
        height: own.height,
        sides: [own.left, own.right],
        barSides: [bar.left, bar.right],
      };
    },
    [LINE, BAR] as const
  );

/** Wait until the line is at the window's top edge, between the edges of the status bar. */
async function expectAtTop(page: Page) {
  await expect(line(page)).toBeVisible();
  await expect(line(page)).toHaveCount(1);
  await expect
    .poll(async () => {
      const { top, sides, barSides } = await edges(page);
      return top === 0 && sides.every((side, i) => Math.abs(side - barSides[i]) < 0.5);
    })
    .toBe(true);
}

/**
 * What of the page is under the line: the links, buttons, fields, pictures and texts whose middle is
 * there, but for those that scrolled there.
 */
const covered = (page: Page) =>
  page.evaluate((lineOf) => {
    const own = document.querySelector(lineOf)!;
    const box = own.getBoundingClientRect();
    return [...document.querySelectorAll('#root :is(a, button, input, img, h1, h2, [role="tab"])')]
      .filter((el) => !own.parentElement!.contains(el) && !el.closest('[aria-hidden="true"]'))
      .filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
      .filter((el) => {
        const { left, right, top, bottom, width } = el.getBoundingClientRect();
        return (
          width > 1 && bottom > 1 && top < box.bottom - 1 && right > box.left && left < box.right
        );
      })
      .map((el) => `${el.tagName} ${el.getAttribute('aria-label') ?? el.textContent}`);
  }, LINE);

/** Go to a page through bsky.app's own navigation, without a page load. */
async function follow(page: Page, href: string) {
  await page.locator(`nav a[href="${href}"]`).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(`https://bsky.app${href}`);
}

/** The header of the page shown that is at the top, whether it sticks there or is fixed. */
const headerTop = (page: Page) =>
  page.evaluate(() => {
    const tops = [...document.querySelectorAll('main *')]
      .filter((el) => {
        const { position, zIndex } = getComputedStyle(el);
        const { height } = el.getBoundingClientRect();
        return (
          (position === 'sticky' || position === 'fixed') && Number(zIndex) >= 10 && height > 20
        );
      })
      .map((el) => el.getBoundingClientRect().top);
    return Math.min(...tops);
  });

test('on every page it is at the top, with the edges of the status bar, and covers nothing', async ({
  page,
}) => {
  test.slow();
  await ready(page);
  await expectAtTop(page);
  await page.evaluate(() => {
    const w = window as unknown as { __tops: Set<string> };
    w.__tops = new Set();
    const note = () => {
      const { top, height } = document
        .querySelector('.bsky-nav-bar-topics')!
        .getBoundingClientRect();
      w.__tops.add(`${top} ${height}`);
      requestAnimationFrame(note);
    };
    note();
  });
  await expect.poll(() => covered(page)).toEqual([]);
  for (const href of ['/notifications', '/lists', '/saved']) {
    await test.step(href, async () => {
      await follow(page, href);
      await expectAtTop(page);
      await expect.poll(() => covered(page)).toEqual([]);
      const { height } = await edges(page);
      await expect.poll(() => headerTop(page)).toBeGreaterThanOrEqual(height);
    });
  }
  const { sides } = await edges(page);
  await follow(page, '/settings');
  await expectAtTop(page);
  await expect.poll(() => covered(page)).toEqual([]);
  // Not as wide as the column only
  expect(sides[1]).toBeGreaterThan(1200);
  await page.locator('nav a[aria-label="Profile"]').first().click();
  await expect(page.locator(TOOLBAR)).toBeVisible();
  await expectAtTop(page);
  await expect.poll(() => covered(page)).toEqual([]);
  await follow(page, '/');
  await ready(page);
  await press(page, 'o');
  await expect(page).toHaveURL(new RegExp(`/post/${RKEY}$`));
  await expectAtTop(page);
  await expect.poll(() => covered(page)).toEqual([]);
  // It was never elsewhere, nor away, for a frame
  expect(
    await page.evaluate(() => [...(window as unknown as { __tops: Set<string> }).__tops])
  ).toEqual(['0 27']);
});

test('the headers stick below it, and posts come to rest below those', async ({ page }) => {
  await ready(page);
  const { height } = await edges(page);
  const selected = page.locator('.item-selection-active');
  for (let i = 0; i < 6; i++) await press(page, 'j');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  await expect.poll(async () => (await boxOf(page.locator(TOOLBAR))).y).toBeCloseTo(height, 0);
  await expectAtTop(page);
  const gap = async () => {
    const toolbar = await boxOf(page.locator(TOOLBAR));
    return (await boxOf(selected)).y - toolbar.y - toolbar.height;
  };
  await expect.poll(gap).toBeGreaterThanOrEqual(0);

  await page.goto(`https://bsky.app/profile/${AUTHOR}/post/${RKEY}`);
  await expect(selected).toBeVisible();
  await expectAtTop(page);
  for (let i = 0; i < 8; i++) await press(page, 'j');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(50);
  await expect.poll(() => headerTop(page)).toBeCloseTo(height, 0);
  const header = page.locator('[data-testid="postThreadScreen"] > div').first();
  await expect
    .poll(async () => {
      const { y, height: own } = await boxOf(header);
      return (await boxOf(selected)).y - y - own;
    })
    .toBeGreaterThanOrEqual(0);
});

test('the setting brings it there and away at once, and leaves no room behind', async ({
  page,
}) => {
  await ready(page);
  await expectAtTop(page);
  const state = () =>
    page.evaluate(
      ([toolbar]) => ({
        toolbar: document.querySelector(toolbar)!.getBoundingClientRect().top,
        main: document.querySelector('main')!.getBoundingClientRect().top,
        column: [...document.querySelectorAll('#root > * , #root div[style*="left: 50%"]')]
          .filter((el) => /(330|280)px/.test((el as HTMLElement).style.width))
          .map((el) => el.getBoundingClientRect().top),
      }),
      [TOOLBAR]
    );
  const on = await state();
  expect(on.main).toBe(27);
  expect(on.column).toEqual([27]);
  await changeSettings(page, { topicsBarPosition: 'Bottom status bar' });
  await expect(page.locator(`${BAR} .bsky-nav-bar-summary ${LINE}`)).toBeVisible();
  const off = { toolbar: on.toolbar - 27, main: 0, column: [0] };
  await expect.poll(state).toEqual(off);
  await changeSettings(page, { topicsBarPosition: PAGE });
  await expectAtTop(page);
  await expect.poll(state).toEqual(on);
  await changeSettings(page, { topicsBarPosition: 'Top toolbar' });
  await expect(page.locator(`${TOOLBAR} ${LINE}`)).toBeVisible();
  await expect.poll(async () => (await state()).main).toBe(0);
  await changeSettings(page, { topicsBarPosition: PAGE });
  await expectAtTop(page);

  // Without topics there is no line either
  for (let i = 0; i < 2; i++) {
    await link(page).hover();
    await line(page).locator('.bsky-nav-bar-remove').click();
    await page.mouse.move(600, 500);
    await page.waitForTimeout(600);
  }
  await expect(line(page)).toBeHidden();
  await expect.poll(state).toEqual(off);
});

test('the posts stay where they are as it goes and comes, with the page scrolled', async ({
  page,
}) => {
  await ready(page);
  for (let i = 0; i < 5; i++) await press(page, 'j');
  const selected = page.locator('.item-selection-active');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  await page.waitForTimeout(500);
  const { y } = await boxOf(selected);
  const shift = async () => Math.abs((await boxOf(selected)).y - y);
  await storeElsewhere(page, TRENDING_KEY, trendsValue([]));
  await expect(line(page)).toBeHidden();
  await page.waitForTimeout(300);
  expect(await shift()).toBeLessThanOrEqual(1);
  await storeElsewhere(page, TRENDING_KEY, trendsValue([COMET]));
  await expectAtTop(page);
  await page.waitForTimeout(300);
  expect(await shift()).toBeLessThanOrEqual(1);
});

test('a page with little on it is made to fill the window below it, not more', async ({ page }) => {
  await ready(page);
  await follow(page, '/lists');
  await expectAtTop(page);
  const least = () =>
    page
      .locator('[data-testid="listsScreen"]')
      .evaluate((el) => parseFloat(getComputedStyle(el).minHeight));
  expect(await least()).toBe(720 - 27);
  await changeSettings(page, { topicsBar: false });
  await expect.poll(least).toBe(720);
});

test.describe('on pages of which the fake Bluesky knows only the frame', () => {
  test.use({ expectHarnessFailure: 'chat.bsky.convo.listConvos' });

  test('it is at the top of Search, and as wide as the window on Messages', async ({ page }) => {
    await ready(page);
    for (const href of ['/search', '/feeds', '/messages']) {
      await follow(page, href);
      await expectAtTop(page);
      await expect.poll(() => covered(page)).toEqual([]);
      await expect.poll(() => headerTop(page)).toBeCloseTo(27, 0);
    }
    expect((await edges(page)).sides).toEqual([0, 1280]);
    const nav = page.locator('nav[role="navigation"]').filter({ visible: true }).first();
    expect((await boxOf(nav)).y).toBe(27);
    await follow(page, '/');
    await expect.poll(async () => (await boxOf(nav)).y).toBe(0);
  });
});

test('the edges follow those of the status bar in windows of every width', async ({ page }) => {
  await ready(page);
  for (const width of [1400, 1000, 790, 620, 390, 1280]) {
    await page.setViewportSize({ width, height: 720 });
    await expectAtTop(page);
    await expect.poll(() => covered(page)).toEqual([]);
    const { height } = await edges(page);
    await expect.poll(async () => (await boxOf(page.locator('main'))).y).toBeCloseTo(height, 0);
  }
});

test("Bluesky's composer covers it", async ({ page }) => {
  await ready(page);
  await page
    .getByRole('button', { name: /new post/i })
    .first()
    .click();
  await expect(
    page.locator('[data-testid="composePostView"], [role="dialog"]').first()
  ).toBeVisible();
  const isOnTop = () =>
    line(page).evaluate((el) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    });
  await expect.poll(isOnTop).toBe(false);
});

test.describe('its list', () => {
  test.use({ gmValues: trending(COMET, RAIL, ...MANY) });

  /** Whether a row is on top everywhere, from its left end to its right one. */
  const isOnTop = (row: Locator) =>
    row.evaluate((el) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      return [0.02, 0.3, 0.6, 0.8, 0.97].every((part) =>
        el.contains(document.elementFromPoint(left + width * part, top + height / 2))
      );
    });

  test('opens downward over all of the page, above the status bar, with its keys', async ({
    page,
  }) => {
    await ready(page);
    for (const href of ['/', '/notifications']) {
      if (href !== '/') await follow(page, href);
      await expectAtTop(page);
      await link(page).click();
      await expect(rows(page)).toHaveCount(27);
      const own = await boxOf(line(page));
      const box = await boxOf(list(page));
      expect(box.y).toBeCloseTo(own.y + own.height, 0);
      expect(box.width).toBeCloseTo(own.width, 0);
      expect(box.y + box.height).toBeLessThanOrEqual((await boxOf(page.locator(BAR))).y + 1);
      for (const i of [0, 3, 8]) expect(await isOnTop(rows(page).nth(i))).toBe(true);
      await expect(rows(page).first().locator('[data-bar-focus]')).toBeFocused();
      await press(page, 'End');
      await expect(rows(page).last()).toBeInViewport({ ratio: 1 });
      await press(page, 'Escape');
      await expect(list(page)).toBeHidden();
    }
    await press(page, 't');
    await expect(list(page)).toBeVisible();
    await press(page, 'b');
    await expect(list(page)).toBeHidden();
    await expect(page.locator('#bsky-nav-bar-panel')).toBeVisible();
  });
});

test.describe('with the fixed sidecar', () => {
  test.use({ settings: { ...ON, showReplySidecar: true, fixedSidecar: 'Fixed' } });

  test('it starts below the line, and gets its place back', async ({ page }) => {
    await ready(page);
    const sidecar = page.locator('#fixed-sidecar-panel');
    await expect(sidecar).toHaveClass(/visible/);
    const top = async () => (await boxOf(sidecar)).y;
    const { height } = await edges(page);
    const before = await top();
    expect(before).toBeGreaterThan(height);
    await press(page, 'j');
    await press(page, 'j');
    expect(await top()).toBeCloseTo(before, 0);
    await press(page, 't');
    await expect(list(page)).toBeVisible();
    await expect(sidecar).toHaveClass(/no-room/);
    await press(page, 't');
    await expect(sidecar).not.toHaveClass(/no-room/);
    await changeSettings(page, { topicsBar: false });
    await expect.poll(async () => before - (await top())).toBeCloseTo(height, 0);
  });

  test('its button stays below the line while its post shows, and then goes', async ({ page }) => {
    await ready(page);
    await page.locator('.fixed-sidecar-panel-close').click();
    const button = page.locator('#fixed-sidecar-toggle');
    await expect(button).toHaveClass(/visible/);
    const post = page.locator('.item-selection-active');
    const scrollPostTo = async (bottom: number) => {
      const { y, height } = await boxOf(post);
      await page.evaluate((by) => window.scrollBy(0, by), y + height - bottom);
    };
    await scrollPostTo(90);
    await expect.poll(async () => (await boxOf(post)).y).toBeLessThan(0);
    await expect.poll(async () => (await boxOf(button)).y).toBeCloseTo(35, 0);
    await scrollPostTo(40);
    await expect(button).not.toBeInViewport();
  });
});

test.describe('the room for posts', () => {
  test.use({ settings: { ...ON, fitPostsToScreen: true } });

  test('is lower by the line', async ({ page }) => {
    await ready(page);
    const fitHeight = () =>
      page.evaluate(() =>
        parseFloat(document.documentElement.style.getPropertyValue('--bsky-nav-fit-height'))
      );
    await expectAtTop(page);
    const withLine = await fitHeight();
    await changeSettings(page, { topicsBar: false });
    await expect.poll(async () => (await fitHeight()) - withLine).toBeCloseTo(27, 0);
  });
});

test.describe('on a phone', () => {
  test.use({ mobile: true, gmValues: trending(COMET, RAIL, ...MANY) });

  test('it is above the header, as wide as the window, and its list opens downward', async ({
    page,
  }) => {
    await expectAtTop(page);
    const own = await boxOf(line(page));
    expect(own).toEqual({ x: 0, y: 0, width: 390, height: 41 });
    await expect.poll(() => covered(page)).toEqual([]);
    await expect.poll(() => headerTop(page)).toBeCloseTo(41, 0);
    await link(page).tap();
    await expect(rows(page)).toHaveCount(27);
    expect((await boxOf(list(page))).y).toBeCloseTo(41, 0);
    expect(await isRowOnTop(rows(page).nth(2))).toBe(true);
    await link(page).tap();
    await expect(list(page)).toBeHidden();
    for (const path of ['/notifications', `/profile/${AUTHOR}/post/${RKEY}`]) {
      await page.goto(`https://bsky.app${path}`);
      await expectAtTop(page);
      await expect.poll(() => covered(page)).toEqual([]);
      await expect.poll(() => headerTop(page)).toBeCloseTo(41, 0);
    }
  });
});

const isRowOnTop = (row: Locator) =>
  row.evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  });
