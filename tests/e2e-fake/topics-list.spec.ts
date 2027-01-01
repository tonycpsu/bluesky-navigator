/**
 * The list of topics that opens from the topics bar, against the fake Bluesky
 * (src/bar/TopicsList.js). The line itself is in topics-bar.spec.ts.
 *
 * The line shows Comet first, as Bake off, the new one, is muted where a test needs another start.
 */

import type { Locator, Page } from '@playwright/test';
import { TRENDING_DID, timeAgo, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';
import { selectedNumber } from './helpers';
import {
  ANNOUNCED_KEY,
  DISMISSED_KEY,
  MUTES_KEY,
  TOPICS_KEY,
  TRENDING_KEY,
  changeSettings,
  mutesValue,
  storeElsewhere,
  trending,
  trendsValue,
  type Topic,
} from './topics-bar-helpers';

const BAR = '#bsky-navigator-global-statusbar';
const LINE = `${BAR} .bsky-nav-bar-topics`;
const HOSTILE = '<img src=x onerror=alert(1)> "quoted" &amp;';

const COMET: Topic = { id: 'comet', name: 'Comet', description: 'Seen with the naked eye' };
const RAIL: Topic = { id: 'rail', name: 'Rail strike', category: 'politics' };
const BAKE: Topic = { id: 'bake', name: 'Bake off', description: 'The final', isNew: true };
const MANY: Topic[] = Array.from({ length: 25 }, (_, i) => ({
  id: `t${i}`,
  name: `Topic ${i}`,
  description: `About topic ${i}`,
}));

const ON = { hoverToFocus: false, topicAlerts: false, topicsBar: true, topicsBarSeconds: 60 };
const withPages = (topics: Topic[]) =>
  worldBuilder()
    .withAccounts()
    .withFeed(6)
    .withTrends(topics.map(({ id, name }) => ({ id, name, category: 'other', posts: 1 })));

test.use({
  world: withPages([COMET, RAIL, BAKE]),
  settings: ON,
  gmValues: trending(COMET, RAIL, BAKE),
  persistGm: true,
});

const list = (page: Page) => page.locator('#bsky-nav-topics-list');
const news = (page: Page) => page.locator('#bsky-nav-bar-panel');
const line = (page: Page) => page.locator(LINE);
const link = (page: Page) => line(page).getByRole('link');
const lineName = (page: Page) =>
  page.locator(
    `${LINE} .bsky-nav-bar-topic-item:not(.bsky-nav-bar-topic-leaving) .bsky-nav-bar-topic-name`
  );
const rows = (page: Page) => list(page).locator('.bsky-nav-bar-trend');
const names = (page: Page) => rows(page).locator('.bsky-nav-bar-name');
const row = (page: Page, name: string) => rows(page).filter({ hasText: name });
const mainOf = (item: Locator) => item.locator('[data-bar-focus]');
const bellOf = (item: Locator) => item.getByRole('button', { name: /^Watch / });
const muteOf = (item: Locator) => item.getByRole('button', { name: /^Mute topic: / });
const dismissOf = (item: Locator) => item.getByRole('button', { name: /^Dismiss: / });
const marks = (page: Page) => rows(page).locator('.bsky-nav-bar-topic-new:not(:empty)');
const undo = (page: Page) => page.locator('.bsky-nav-mute-toast-undo');
const toggle = (page: Page) => page.locator('.bsky-nav-bar-toggle');
const press = (page: Page, key: string) => page.keyboard.press(key);
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;
const ready = (page: Page) => expect.poll(selectedNumber(new FeedPage(page))).toBe(1);

const liveIds = async (fake: Fake, key: string, part: 'topics' | 'mutes') => {
  const records = JSON.parse(((await fake.gm())[key] as string | undefined) ?? '{}')[part] ?? {};
  return Object.values(records as Record<string, { topicId: string; removedAt: string | null }>)
    .filter(({ removedAt }) => !removedAt)
    .map(({ topicId }) => topicId)
    .sort();
};

test('a click on the line opens it on the topic shown, and another closes it', async ({ page }) => {
  await ready(page);
  await storeElsewhere(page, MUTES_KEY, mutesValue(['bake'], [], 9));
  await expect(lineName(page)).toHaveText('Comet');
  await storeElsewhere(page, MUTES_KEY, mutesValue([], ['bake'], 8));
  await expect(link(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(link(page)).toHaveAccessibleDescription('Opens the list of trending topics');
  const url = page.url();
  await link(page).click();
  await expect(list(page)).toBeVisible();
  await expect(list(page).getByRole('heading')).toHaveText('Trending topics');
  await expect(link(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(names(page)).toHaveText(['Bake off', 'Comet', 'Rail strike']);
  await expect(rows(page).locator('.bsky-nav-bar-snippet')).toHaveText([
    'The final',
    'Seen with the naked eye',
    'politics',
  ]);
  await expect(marks(page)).toHaveCount(1);
  await expect(mainOf(row(page, 'Comet'))).toBeFocused();
  // It stands on the bar
  const box = await boxOf(list(page));
  expect(box.y + box.height).toBeCloseTo((await boxOf(page.locator(BAR))).y, 0);

  await link(page).click();
  await expect(list(page)).toBeHidden();
  await expect(link(page)).toHaveAttribute('aria-expanded', 'false');
  expect(page.url()).toBe(url);
});

test('t opens it, goes back to it and closes it; Esc and Enter on the line do too', async ({
  page,
}) => {
  await ready(page);
  await press(page, 't');
  await expect(mainOf(row(page, 'Bake off'))).toBeFocused();
  await press(page, 'j');
  await expect(mainOf(row(page, 'Comet'))).toBeFocused();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await press(page, 't');
  await expect(mainOf(row(page, 'Comet'))).toBeFocused();
  await press(page, 't');
  await expect(list(page)).toBeHidden();

  // Held down, it does so once
  await page.keyboard.down('t');
  for (let i = 0; i < 3; i++) await page.keyboard.down('t');
  await page.keyboard.up('t');
  await expect(list(page)).toBeVisible();
  await press(page, 'Escape');
  await expect(list(page)).toBeHidden();

  await link(page).focus();
  await press(page, 'Enter');
  await expect(list(page)).toBeVisible();
  await expect(link(page)).not.toBeFocused();
  await press(page, 'Escape');
  await expect(list(page)).toBeHidden();
  await expect(link(page)).toBeFocused();
});

test("only one of it and What's new is open, and the focus goes back to before both", async ({
  page,
}) => {
  await ready(page);
  const height = () =>
    page.evaluate(() =>
      parseFloat(
        document.documentElement.style.getPropertyValue('--bsky-nav-bar-panel-height') || '0'
      )
    );
  await link(page).focus();
  await press(page, 'b');
  await expect(news(page)).toBeVisible();
  for (const [key, shown, hidden] of [
    ['t', list(page), news(page)],
    ['b', news(page), list(page)],
    ['t', list(page), news(page)],
  ] as const) {
    await press(page, key);
    await expect(shown).toBeVisible();
    await expect(hidden).toBeHidden();
    // What makes room for it on the page
    await expect.poll(height).toBeCloseTo((await boxOf(shown)).height, 0);
  }
  await press(page, 'Escape');
  await expect(list(page)).toBeHidden();
  await expect(link(page)).toBeFocused();
  await expect.poll(height).toBe(0);

  await link(page).click();
  await expect(list(page)).toBeVisible();
  await toggle(page).click();
  await expect(news(page)).toBeVisible();
  await expect(list(page)).toBeHidden();
  await link(page).click();
  await expect(list(page)).toBeVisible();
  await expect(news(page)).toBeHidden();
});

test('its keys move and are kept from the page; Enter opens the page of a topic', async ({
  page,
}) => {
  await ready(page);
  await press(page, 't');
  const url = page.url();
  for (const key of ['l', 'p', 'T', 'v', 'ArrowRight']) await press(page, key);
  await expect(list(page)).toBeVisible();
  expect(page.url()).toBe(url);
  await press(page, 'ArrowDown');
  await press(page, 'j');
  await press(page, 'j');
  await expect(mainOf(row(page, 'Rail strike'))).toBeFocused();
  await press(page, 'Home');
  await expect(mainOf(row(page, 'Bake off'))).toBeFocused();
  await press(page, 'End');
  await press(page, 'k');
  await expect(mainOf(row(page, 'Comet'))).toBeFocused();
  expect(await selectedNumber(new FeedPage(page))()).toBe(1);
  await press(page, 'Enter');
  await expect(page).toHaveURL(new RegExp(`${TRENDING_DID}/feed/comet$`));
  await expect(list(page)).toBeHidden();
});

test('a click opens the page of a topic, one with Ctrl is left to the browser', async ({
  page,
}) => {
  await ready(page);
  await press(page, 't');
  const isPrevented = await mainOf(row(page, 'Comet')).evaluate((el) => {
    let prevented = true;
    window.addEventListener(
      'click',
      (event) => {
        prevented = event.defaultPrevented;
        event.preventDefault();
      },
      { once: true }
    );
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
    return prevented;
  });
  expect(isPrevented).toBe(false);
  await page.waitForTimeout(100);
  await expect(list(page)).toBeVisible();
  await mainOf(row(page, 'Comet')).click();
  await expect(page).toHaveURL(new RegExp(`${TRENDING_DID}/feed/comet$`));
  await expect(list(page)).toBeHidden();
});

test('the bell and w watch a topic and stop that, without moving anything', async ({
  page,
  fake,
}) => {
  await ready(page);
  await press(page, 't');
  const { y } = await boxOf(row(page, 'Comet'));
  await bellOf(row(page, 'Comet')).click();
  await expect(bellOf(row(page, 'Comet'))).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => liveIds(fake, TOPICS_KEY, 'topics')).toEqual(['comet']);
  expect((await boxOf(row(page, 'Comet'))).y).toBeCloseTo(y, 0);
  await expect(mainOf(row(page, 'Bake off'))).toBeFocused();
  await press(page, 'j');
  await press(page, 'w');
  await expect(bellOf(row(page, 'Comet'))).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => liveIds(fake, TOPICS_KEY, 'topics')).toEqual([]);
  await expect(mainOf(row(page, 'Comet'))).toBeFocused();
});

test('M and the button mute, with the next row after that; Undo brings it back in place', async ({
  page,
  fake,
}) => {
  await ready(page);
  await press(page, 't');
  await press(page, 'j');
  await press(page, 'M');
  await expect(names(page)).toHaveText(['Bake off', 'Rail strike']);
  await expect(mainOf(row(page, 'Rail strike'))).toBeFocused();
  await expect.poll(() => liveIds(fake, MUTES_KEY, 'mutes')).toEqual(['comet']);
  await undo(page).click();
  await expect(names(page)).toHaveText(['Bake off', 'Comet', 'Rail strike']);

  // A double click mutes only one
  await muteOf(row(page, 'Bake off')).dblclick();
  await expect(names(page)).toHaveText(['Comet', 'Rail strike']);
  await expect(mainOf(row(page, 'Comet'))).toBeFocused();
  await expect.poll(() => liveIds(fake, MUTES_KEY, 'mutes')).toEqual(['bake']);
  await expect(lineName(page)).toHaveText('Comet');
});

const dismissedIds = async (fake: Fake) =>
  (
    JSON.parse(((await fake.gm())[DISMISSED_KEY] as string | undefined) ?? '{"topics":[]}')
      .topics as { topicId: string }[]
  ).map(({ topicId }) => topicId);

test('× and x dismiss a topic, with the next row after that; it is neither muted nor unwatched', async ({
  page,
  fake,
}) => {
  await ready(page);
  await press(page, 't');
  await press(page, 'j');
  await expect(mainOf(row(page, 'Comet'))).toBeFocused();
  await press(page, 'w');
  await expect(bellOf(row(page, 'Comet'))).toHaveAttribute('aria-pressed', 'true');
  // Held down, the key dismisses one
  await page.keyboard.down('x');
  for (let i = 0; i < 3; i++) await page.keyboard.down('x');
  await page.keyboard.up('x');
  await expect(names(page)).toHaveText(['Bake off', 'Rail strike']);
  await expect(mainOf(row(page, 'Rail strike'))).toBeFocused();
  await expect(page.locator('.bsky-nav-mute-toast')).toHaveCount(0);
  expect(await liveIds(fake, TOPICS_KEY, 'topics')).toEqual(['comet']);
  expect(await liveIds(fake, MUTES_KEY, 'mutes')).toEqual([]);

  // A double click too; the line goes on to the next topic
  await expect(lineName(page)).toHaveText('Bake off');
  await expect(dismissOf(row(page, 'Bake off'))).toHaveAttribute('title', 'Dismiss');
  await dismissOf(row(page, 'Bake off')).dblclick();
  await expect(names(page)).toHaveText(['Rail strike']);
  await expect(mainOf(row(page, 'Rail strike'))).toBeFocused();
  await expect(lineName(page)).toHaveText('Rail strike');
  expect(await dismissedIds(fake)).toEqual(['comet', 'bake']);

  // The last one closes it
  await press(page, 'x');
  await expect(list(page)).toBeHidden();
  await expect(line(page)).toBeHidden();

  // They stay away after a reload, but are on the trending list
  await page.reload();
  await ready(page);
  await expect(line(page)).toBeHidden();
  await press(page, 'Alt+w');
  const trends = page.locator('.bsky-nav-watched-panel [data-topic-section="trending"]');
  for (const name of ['Bake off', 'Comet', 'Rail strike']) await expect(trends).toContainText(name);
});

test('muting the last one closes it, and the focus goes to the bar', async ({ page }) => {
  await ready(page);
  await link(page).focus();
  await press(page, 't');
  for (let i = 0; i < 3; i++) await press(page, 'M');
  await expect(list(page)).toBeHidden();
  await expect(line(page)).toBeHidden();
  await expect(toggle(page)).toBeFocused();
  // Nothing to list
  await press(page, 't');
  await expect(list(page)).toBeHidden();
  await undo(page).click();
  await expect(line(page)).toBeVisible();
  await press(page, 't');
  await expect(names(page)).toHaveText(['Rail strike']);
});

test('the line stays on its topic while the list is open, and goes on after it', async ({
  page,
}) => {
  await ready(page);
  await expect(lineName(page)).toHaveText('Bake off');
  await press(page, 't');
  await page.clock.runFor(130_000);
  await expect(lineName(page)).toHaveText('Bake off');
  await press(page, 't');
  await page.clock.fastForward(61_000);
  await expect(lineName(page)).toHaveText('Comet');
});

test('a new round moves nothing: what comes is last, and what goes stays until it closes', async ({
  page,
}) => {
  await ready(page);
  await press(page, 't');
  await press(page, 'j');
  const { y } = await boxOf(row(page, 'Comet'));
  const EEL: Topic = { id: 'eel', name: 'Eel season', description: 'It has begun' };
  await storeElsewhere(page, TRENDING_KEY, trendsValue([EEL, COMET, BAKE]));
  await expect(names(page)).toHaveText(['Bake off', 'Comet', 'Rail strike', 'Eel season']);
  await expect(mainOf(row(page, 'Comet'))).toBeFocused();
  expect((await boxOf(row(page, 'Comet'))).y).toBeCloseTo(y, 0);
  await press(page, 't');
  await press(page, 't');
  await expect(names(page)).toHaveText(['Eel season', 'Comet', 'Bake off']);
});

test.describe("and What's new", () => {
  const announced = [
    { topicId: 'rail', name: 'Rail strike', link: '', at: timeAgo(40) },
    { topicId: 'bake', name: 'Bake off', link: '', at: timeAgo(30), isMatch: true },
  ];
  test.use({
    settings: { ...ON, topicAlerts: true },
    gmValues: {
      ...trending(COMET, { ...RAIL, isNew: true }, BAKE),
      [ANNOUNCED_KEY]: JSON.stringify({ version: 1, topics: announced }),
    },
  });

  test('closing it ends "new", and leaves only the matches for What\'s new', async ({ page }) => {
    await ready(page);
    await press(page, 't');
    await expect(marks(page)).toHaveCount(2);
    await press(page, 'j');
    await expect(marks(page)).toHaveCount(2);
    await press(page, 't');
    await expect(line(page).locator('.bsky-nav-bar-topic-new:not(:empty)')).toHaveCount(0);
    await press(page, 't');
    await expect(names(page)).toHaveText(['Comet', 'Rail strike', 'Bake off']);
    await expect(marks(page)).toHaveCount(0);
    await press(page, 't');
    await expect(toggle(page)).toContainText('Bake off');

    await changeSettings(page, { topicsBar: false });
    await expect(line(page)).toBeHidden();
    await expect(toggle(page)).toContainText('1 new trending topic');
    await expect(toggle(page)).toContainText('Bake off');
    await expect(toggle(page)).not.toContainText('Rail strike');
    await page.keyboard.press('Alt+w');
    const trends = page.locator('.bsky-nav-watched-panel [data-topic-section="trending"]');
    await expect(trends).toContainText('Rail strike');
    await expect(trends.getByText('New', { exact: true })).toHaveCount(0);
  });
});

test.describe("dismissing and What's new", () => {
  const match = (id: string, name: string) => ({
    topicId: id,
    name,
    link: '',
    at: timeAgo(30),
    isMatch: true,
  });
  test.use({
    settings: { ...ON, topicAlerts: true },
    gmValues: {
      ...trending(COMET, RAIL, BAKE),
      [ANNOUNCED_KEY]: JSON.stringify({
        version: 1,
        topics: [match('rail', 'Rail strike'), match('comet', 'Comet'), match('bake', 'Bake off')],
      }),
    },
  });
  const newsRow = (page: Page, name: string) =>
    news(page).locator('.bsky-nav-bar-trend').filter({ hasText: name });

  test("one dismissed in the list is gone from What's new, and the other way round", async ({
    page,
    fake,
  }) => {
    await ready(page);
    await press(page, 't');
    await dismissOf(row(page, 'Comet')).click();
    await press(page, 'b');
    await expect(newsRow(page, 'Bake off')).toBeVisible();
    await expect(newsRow(page, 'Comet')).toHaveCount(0);

    // A double click is for one here too
    await dismissOf(newsRow(page, 'Bake off')).dblclick();
    await expect(newsRow(page, 'Bake off')).toHaveCount(0);
    await expect(newsRow(page, 'Rail strike')).toBeVisible();
    await expect(lineName(page)).toHaveText('Rail strike');
    await press(page, 't');
    await expect(names(page)).toHaveText(['Rail strike']);
    expect(await dismissedIds(fake)).toEqual(['comet', 'bake']);
  });

  test('"Mark all" and opening a page dismiss none', async ({ page, fake }) => {
    await ready(page);
    await press(page, 'b');
    await news(page).locator('[data-bar-action="clear-all"]').click();
    await expect(newsRow(page, 'Comet')).toHaveCount(0);
    await press(page, 't');
    await expect(names(page)).toHaveText(['Bake off', 'Comet', 'Rail strike']);
    await mainOf(row(page, 'Comet')).click();
    await expect(page).toHaveURL(new RegExp(`${TRENDING_DID}/feed/comet$`));
    await expect(list(page)).toBeHidden();
    expect(await dismissedIds(fake)).toEqual([]);
    // The page can have loaded anew
    await expect(lineName(page)).toBeVisible();
    await link(page).click();
    await expect(row(page, 'Comet')).toBeVisible();
  });
});

test.describe('the keys for the sidecar', () => {
  const overlay = (page: Page) => page.locator('.shortcut-overlay');
  const keysFor = (page: Page, text: string) =>
    overlay(page).locator('.shortcut-item').filter({ hasText: text }).locator('kbd');
  test.use({ settings: { ...ON, showReplySidecar: true } });

  /** Whether the sidecar shows, once it does: it comes with the first post's replies. */
  const sidecarShows = async (page: Page) => {
    await ready(page);
    const { panel } = new ThreadPage(page);
    await expect(panel).toHaveClass(/visible/);
    return (isShown: boolean) =>
      isShown ? expect(panel).toHaveClass(/visible/) : expect(panel).not.toHaveClass(/visible/);
  };

  test('with the topics bar T toggles it, and t the list', async ({ page }) => {
    const sidecar = await sidecarShows(page);
    await press(page, 'T');
    await sidecar(false);
    await press(page, 't');
    await expect(list(page)).toBeVisible();
    await press(page, 't');
    await expect(list(page)).toBeHidden();
    await sidecar(false);
    await press(page, 'T');
    await sidecar(true);

    await press(page, '?');
    await expect(keysFor(page, 'Show or hide sidecar')).toHaveText(['T']);
    await expect(keysFor(page, 'Go to the list of trending topics')).toHaveText(['t']);
  });

  test.describe('without it', () => {
    test.use({ settings: { ...ON, topicsBar: false, showReplySidecar: true } });

    test('both toggle it', async ({ page }) => {
      const sidecar = await sidecarShows(page);
      await press(page, 't');
      await sidecar(false);
      await press(page, 'T');
      await sidecar(true);
      await expect(list(page)).toBeHidden();
      await press(page, '?');
      await expect(keysFor(page, 'Show or hide sidecar')).toHaveText(['t', 'T']);
      await expect(keysFor(page, 'Go to the list of trending topics')).toHaveCount(0);
    });
  });

  test.describe('with no topics', () => {
    test.use({ gmValues: trending(), world: withPages([]) });

    test('t does nothing', async ({ page }) => {
      const sidecar = await sidecarShows(page);
      await press(page, 't');
      await page.waitForTimeout(300);
      await expect(list(page)).toBeHidden();
      await sidecar(true);
    });
  });
});

test('hostile names and descriptions stay text', async ({ page }) => {
  await ready(page);
  const evil = { id: 'evil', name: HOSTILE, description: HOSTILE };
  await storeElsewhere(page, TRENDING_KEY, trendsValue([evil]));
  await expect(lineName(page)).toHaveText(HOSTILE);
  await press(page, 't');
  await expect(names(page)).toHaveText([HOSTILE]);
  await expect(rows(page).locator('.bsky-nav-bar-snippet')).toHaveText(HOSTILE);
  await expect(list(page).locator('img')).toHaveCount(0);
});

test.describe('on a phone', () => {
  test.use({ mobile: true, gmValues: trending(...MANY), world: withPages(MANY) });

  test('a tap opens it; its rows are high enough to tap, and it scrolls', async ({ page }) => {
    await expect(lineName(page)).toHaveText('Topic 0');
    await link(page).tap();
    await expect(list(page)).toBeVisible();
    await expect(rows(page)).toHaveCount(25);
    const first = rows(page).first();
    for (const el of [first, bellOf(first), muteOf(first), dismissOf(first)]) {
      expect((await boxOf(el)).height).toBeGreaterThanOrEqual(40);
    }
    const ul = list(page).locator('.bsky-nav-bar-list');
    expect(await ul.evaluate((el) => el.scrollHeight > el.clientHeight + 100)).toBe(true);
    await rows(page).last().scrollIntoViewIfNeeded();
    await expect(rows(page).last()).toBeInViewport();
    await expect(page.locator('.bsky-nav-jump-button:visible')).toHaveCount(0);
    await dismissOf(row(page, 'Topic 24')).tap();
    await expect(rows(page)).toHaveCount(24);
    await expect(line(page).locator('.bsky-nav-bar-remove')).toBeHidden();
    await link(page).tap();
    await expect(list(page)).toBeHidden();
  });
});
