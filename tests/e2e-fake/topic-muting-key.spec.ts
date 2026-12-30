/**
 * `M` on Home, which mutes the selected post's topic, against the fake Bluesky; what the feed does
 * after the reader has muted or unmuted a topic, wherever that was; and the counts in the message
 * and in the Watched tab. Which posts are muted is in topic-muting.spec.ts, the collapsed lines in
 * topic-muting-collapse.spec.ts, and the menu, the Watched tab and the message themselves in
 * topic-muting-controls.spec.ts.
 *
 * With badges on, the tags are known when a post has its badge, so a mute shows at once: `freeze`
 * stops the page's clock before it, and no timer of the script can then have had a part in it.
 */

import type { Locator, Page } from '@playwright/test';
import { FAKE_NOW, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ShortcutsPage } from '../shared/pages/ShortcutsPage';
import { selectedNumber } from './helpers';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Past the time after which a muted topic is read again. */
const REREAD = 31 * MINUTE;

const MUTES_KEY = 'bluesky_navigator_topic_mutes';
const ITEM = '[data-testid^="feedItem-by-"]';
/** The line of a collapsed post. */
const STUB = '.bsky-nav-muted-stub';
/** The line above a post in a muted topic that is shown. */
const LINE = '.bsky-nav-muted-line';
const COUNT = '.bsky-nav-muted-count';

const BRIDGE = 'Kerch Bridge attack';
const BAKE_OFF = 'Bake off final';
const NO_TOPIC = 'No trending topic on this post';
const BADGES_OFF = 'Turn on Show topic badges on posts to mute with M';

const ON = { topicBadges: true, hoverToFocus: false };
const OFF = { topicBadges: false, hoverToFocus: false };
const MODES = [
  { mode: 'Hide', done: 'hidden' },
  { mode: 'Collapse', done: 'collapsed' },
] as const;

type Edit = Parameters<ReturnType<typeof worldBuilder>['withEdit']>[0];
type World = Parameters<Edit>[0];

/** `count` feed posts, "(post 1)" the newest, some of them listed in one topic or the other. */
const base = (count: number, bridge: number[], bakeoff: number[] = []) =>
  worldBuilder()
    .withAccounts(4)
    .withFeed(count)
    .withTrends([
      { id: 'bridge', name: BRIDGE },
      { id: 'bakeoff', name: BAKE_OFF },
    ])
    .withEdit((world, refs) => {
      world.topicFeeds.set(
        'bridge',
        bridge.map((n) => refs.feed[n - 1])
      );
      world.topicFeeds.set(
        'bakeoff',
        bakeoff.map((n) => refs.feed[n - 1])
      );
    });

const list = (world: World, ...uris: string[]) => world.topicFeeds.get('bridge')!.push(...uris);

const muteOf = (topicId: string, name: string) => ({
  topicId,
  name,
  description: '',
  category: '',
  mutedAt: FAKE_NOW,
  updatedAt: FAKE_NOW,
  removedAt: null,
  clearedAt: null,
  lastActiveAt: null,
});
const mutesValue = (...mutes: ReturnType<typeof muteOf>[]) =>
  JSON.stringify({
    version: 1,
    mutes: Object.fromEntries(mutes.map((mute) => [mute.topicId, mute])),
  });

/** The ids of the topics muted now, as stored. */
const mutedIds = (page: Page) =>
  page.evaluate((key) => {
    const { __fakeGm: gm } = window as unknown as {
      __fakeGm: { dump(): Record<string, string | undefined> };
    };
    const { mutes } = JSON.parse(gm.dump()[key] ?? '{"mutes":{}}') as {
      mutes: Record<string, { topicId: string; removedAt: string | null }>;
    };
    return Object.values(mutes)
      .filter(({ removedAt }) => !removedAt)
      .map(({ topicId }) => topicId)
      .sort();
  }, MUTES_KEY);

/** The numbers of the posts a reader can see in the feed, in order. */
const shown = (page: Page) =>
  page
    .locator(ITEM)
    .evaluateAll((els) =>
      (els as HTMLElement[])
        .filter((el) => el.offsetHeight > 0 && getComputedStyle(el).opacity !== '0')
        .map((el) => Number(el.textContent!.match(/\(post (\d+)\)/)?.[1]))
    );
const numbers = (from: number, to: number, ...without: number[]) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i).filter((n) => !without.includes(n));

/** Move the clock along until these are the posts shown. */
const shows = (page: Page, expected: number[]) =>
  expect
    .poll(
      async () => {
        await page.clock.fastForward(SECOND);
        return shown(page);
      },
      { timeout: 30_000, intervals: [100] }
    )
    .toEqual(expected);

const itemOf = (page: Page, n: number) =>
  page.locator(ITEM).filter({ hasText: new RegExp(`\\(post ${n}\\)`) });
const badgeOf = (page: Page, n: number) => itemOf(page, n).locator('.bsky-nav-topic-badge');
const selected = (page: Page) => selectedNumber(new FeedPage(page))();
const topOf = async (item: Locator) => (await item.boundingBox())!.y;
const menuOf = (page: Page) => page.locator('.bsky-nav-topic-menu');
const menuItem = (page: Page, name: string) =>
  menuOf(page).getByRole('menuitem', { name, exact: true });
/** The message after a mute, without its button. */
const message = (page: Page) => page.locator('.bsky-nav-mute-toast-message');
const undoButton = (page: Page) => page.locator('.bsky-nav-mute-toast-undo');
/** Any other message. */
const notice = (page: Page) => page.locator('.sync-toast:not(.bsky-nav-mute-toast)');
const press = (page: Page, key = 'Shift+M') => page.keyboard.press(key);

/** Move the clock along until these posts have their badges. */
async function badged(page: Page, ...posts: number[]) {
  await expect
    .poll(
      async () => {
        await page.clock.fastForward(SECOND);
        const counts = await Promise.all(posts.map((n) => badgeOf(page, n).count()));
        return counts.every((count) => count > 0);
      },
      { timeout: 30_000, intervals: [200] }
    )
    .toBe(true);
}

/** Select a post by its number with j, from one above it. */
async function selectPost(page: Page, n: number) {
  await expect(async () => {
    if ((await selected(page)) !== n) await new FeedPage(page).pressKey('j');
    expect(await selected(page)).toBe(n);
  }).toPass({ timeout: 20_000, intervals: [50] });
}

/** Let the script's short timers run: loads, lookups' delays and change events. */
async function runTimers(page: Page) {
  for (let i = 0; i < 3; i++) {
    await page.clock.fastForward(6 * SECOND);
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    );
  }
}

/** Stop the page's clock, once what is under way is done. */
async function freeze(page: Page) {
  await runTimers(page);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + SECOND);
}

/** Show a post halfway down the screen. */
async function scrollTo(page: Page, n: number) {
  await itemOf(page, n).evaluate((el) =>
    el.scrollIntoView({ block: 'center', behavior: 'instant' })
  );
  await runTimers(page);
}

/** The same without letting the message with Undo run out. */
async function scrollShort(page: Page, n: number) {
  await itemOf(page, n).evaluate((el) =>
    el.scrollIntoView({ block: 'center', behavior: 'instant' })
  );
  await page.clock.runFor(SECOND);
}

const near = (value: number, expected: number) =>
  expect(Math.abs(value - expected)).toBeLessThanOrEqual(1);

const panelOf = (page: Page) => page.locator('.bsky-nav-watched-panel');
const rowOf = (page: Page, section: 'muted' | 'trending', id: string) =>
  panelOf(page).locator(`[data-topic-section="${section}"] [data-topic-id="${id}"]`);

/** Open the Watched tab from Home, once the trends are read. */
async function openPanel(page: Page) {
  await expect.poll(() => selected(page)).not.toBeNull();
  await new FeedPage(page).pressKey('Alt+w');
  await expect(rowOf(page, 'trending', 'bakeoff')).toBeVisible();
}
const muteInPanel = (page: Page, id: string) =>
  rowOf(page, 'trending', id)
    .getByRole('button', { name: /^Mute / })
    .click();
const goHome = async (page: Page) => {
  await page.locator("nav a[aria-label='Home']").first().click();
  await expect(page).toHaveURL('https://bsky.app/');
};

/**
 * Collect what a screen reader would read out from now on: text that appears in a live region, or a
 * live region that appears with text in it.
 */
async function listen(page: Page) {
  await page.evaluate(() => {
    const heard: string[] = [];
    (window as unknown as { __heard: string[] }).__heard = heard;
    const LIVE = '[role="status"], [role="alert"], [aria-live]';
    const regionOf = (node: Node) => {
      const el = node instanceof Element ? node : node.parentElement;
      const region = el?.closest(LIVE);
      return region && region.getAttribute('aria-live') !== 'off' ? region : null;
    };
    new MutationObserver((records) => {
      const regions = new Set<Element>();
      for (const { target, addedNodes } of records) {
        const nodes = [target, ...addedNodes];
        for (const node of nodes) {
          // A change around a region isn't one in it
          const region = regionOf(node);
          if (region && (region !== node || node !== target || addedNodes.length > 0)) {
            regions.add(region);
          }
        }
        for (const node of addedNodes) {
          if (!(node instanceof Element)) continue;
          for (const el of node.querySelectorAll(LIVE)) if (regionOf(el)) regions.add(el);
        }
      }
      regions.forEach((region) => {
        if (region.isConnected) heard.push(region.textContent!.trim());
      });
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
}
const heard = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __heard: string[] }).__heard.filter((text) => /mute/i.test(text))
  );

test.use({ settings: ON, world: base(8, [2, 5]) });

for (const { mode, done } of MODES) {
  test.describe(`${mode}: M`, () => {
    test.use({ settings: { ...ON, mutedTopicPosts: mode } });

    test('mutes the topic, and its posts go at once, the selected one too', async ({ page }) => {
      await badged(page, 2, 5);
      await selectPost(page, 2);
      await freeze(page);
      await press(page);
      expect(await mutedIds(page)).toEqual(['bridge']);
      expect(await shown(page)).toEqual(numbers(1, 8, 2, 5));
      expect(await selected(page)).toBe(3);
      await expect(page.locator(STUB)).toHaveCount(mode === 'Collapse' ? 2 : 0);
      await expect(message(page)).toHaveText(`Muted ${BRIDGE}: 2 posts ${done}`);
      // Nothing changes that later
      await runTimers(page);
      expect(await shown(page)).toEqual(numbers(1, 8, 2, 5));
      expect(await selected(page)).toBe(3);
    });

    test.describe('in the middle of a feed', () => {
      test.use({ world: base(14, [3, 4, 8, 13]) });

      test("the reader's place is kept, and Undo restores it with the selection", async ({
        page,
      }) => {
        await badged(page, 3, 4, 8);
        await selectPost(page, 8);
        await scrollTo(page, 8);
        await freeze(page);
        const next = itemOf(page, 9);
        const [muted, before] = [await topOf(itemOf(page, 8)), await topOf(next)];
        await press(page);
        expect(await shown(page)).toEqual(numbers(1, 14, 3, 4, 8, 13));
        expect(await selected(page)).toBe(9);
        near(await topOf(next), before);

        // Also after the reader has moved on
        await press(page, 'j');
        await expect.poll(() => selected(page)).toBe(10);
        await undoButton(page).click();
        expect(await mutedIds(page)).toEqual([]);
        expect(await shown(page)).toEqual(numbers(1, 14));
        expect(await selected(page)).toBe(8);
        near(await topOf(itemOf(page, 8)), muted);
        await expect(page.locator(`${STUB}, ${LINE}, ${COUNT}`)).toHaveCount(0);
        await runTimers(page);
        expect(await selected(page)).toBe(8);

        // Muted once more, it all goes again
        await press(page);
        expect(await shown(page)).toEqual(numbers(1, 14, 3, 4, 8, 13));
        await expect(message(page)).toHaveText(`Muted ${BRIDGE}: 4 posts ${done}`);
      });
    });

    test.describe('Undo', () => {
      test.use({ world: base(14, [3, 5, 6]) });

      for (const isRead of [true, false]) {
        test(`with hide-read on, brings back what was there, the selected post ${isRead ? 'read' : 'unread'}`, async ({
          page,
        }) => {
          await badged(page, 3, 5);
          await page.locator('#filterIndicator').click();
          await expect(page.locator('#filterIndicator')).toHaveAttribute('title', /unread/);
          await selectPost(page, isRead ? 6 : 5);
          if (isRead) await press(page, 'k');
          await expect.poll(() => selected(page)).toBe(5);
          await expect(itemOf(page, 3)).toHaveClass(/item-read/);
          await expect(itemOf(page, 5)).toHaveClass(isRead ? /item-read/ : /item-unread/);
          await freeze(page);
          const before = await shown(page);
          expect(before).toEqual(expect.arrayContaining([3, 5, 6]));
          await press(page);
          expect(await shown(page)).toEqual(before.filter((n) => ![3, 5, 6].includes(n)));
          expect(await selected(page)).toBe(7);
          await undoButton(page).click();
          expect(await shown(page)).toEqual(before);
          expect(await selected(page)).toBe(5);
          await page.clock.runFor(5 * SECOND);
          expect(await shown(page)).toEqual(before);
        });
      }

      test('pressed on another page, selects the post once Home shows again', async ({ page }) => {
        await badged(page, 3, 5);
        await selectPost(page, 5);
        await press(page);
        await expect.poll(() => selected(page)).toBe(7);
        await itemOf(page, 7).locator('a[href^="/profile/"]').first().click();
        await expect(page).toHaveURL(/\/profile\//);
        await undoButton(page).click();
        await expect.poll(() => mutedIds(page)).toEqual([]);
        await page.goBack();
        await expect(page).toHaveURL('https://bsky.app/');
        await shows(page, numbers(1, 14));
        await expect.poll(() => selected(page)).toBe(5);
        await expect(itemOf(page, 5)).toBeInViewport();
      });

      test('pressed while the filter is being typed in, selects the post for good', async ({
        page,
      }) => {
        await badged(page, 3, 5);
        await selectPost(page, 5);
        await press(page);
        const search = page.locator('#bsky-navigator-search');
        await search.focus();
        await undoButton(page).click();
        await expect.poll(() => selected(page)).toBe(5);
        await search.blur();
        await runTimers(page);
        expect(await selected(page)).toBe(5);
      });

      test('after a mute that left the selected post, stays where the reader is', async ({
        page,
      }) => {
        await badged(page, 3, 5);
        await runTimers(page);
        await badgeOf(page, 3).click();
        await menuItem(page, 'Mute topic').click();
        expect(await selected(page)).toBe(1);
        await page.clock.runFor(SECOND);
        await scrollShort(page, 9);
        const top = await topOf(itemOf(page, 9));
        const reading = await selected(page);
        await undoButton(page).click();
        expect(await shown(page)).toEqual(numbers(1, 14));
        near(await topOf(itemOf(page, 9)), top);
        expect(await selected(page)).toBe(reading);
      });
    });

    test.describe('on the last post', () => {
      test.use({ world: base(5, [5]) });

      test('the one before is selected', async ({ page }) => {
        await badged(page, 5);
        await selectPost(page, 5);
        await freeze(page);
        await press(page);
        expect(await shown(page)).toEqual(numbers(1, 4));
        expect(await selected(page)).toBe(4);
        await expect(message(page)).toHaveText(`Muted ${BRIDGE}: 1 post ${done}`);
      });
    });

    test('on a post shown although its topic is muted, says that it is', async ({ page }) => {
      await badged(page, 2, 5);
      await selectPost(page, 2);
      await press(page);
      await shows(page, numbers(1, 8, 2, 5));
      if (mode === 'Hide') await page.locator(COUNT).click();
      else await page.locator(STUB).first().getByRole('button').click();
      await expect(itemOf(page, 2).locator(LINE)).toBeVisible();
      await expect(async () => {
        if ((await selected(page)) !== 2) await press(page, 'k');
        expect(await selected(page)).toBe(2);
      }).toPass({ intervals: [100] });
      await press(page);
      await expect(notice(page)).toHaveText(`${BRIDGE} is muted already`);
      await expect(itemOf(page, 2)).toBeVisible();
      expect(await mutedIds(page)).toEqual(['bridge']);
    });

    test('the Watched tab counts the posts', async ({ page }) => {
      await badged(page, 2, 5);
      await selectPost(page, 2);
      await press(page);
      await shows(page, numbers(1, 8, 2, 5));
      await openPanel(page);
      await expect(rowOf(page, 'muted', 'bridge')).toContainText('2 posts muted');
    });
  });
}

test.describe('M', () => {
  test.describe('with posts in one, both and none of two topics', () => {
    test.use({ world: base(8, [2, 3], [3, 4]) });

    test('in two topics opens the menu, in none says so', async ({ page }) => {
      await badged(page, 2, 3, 4);
      await selectPost(page, 1);
      await press(page);
      await expect(notice(page)).toHaveText(NO_TOPIC);
      await selectPost(page, 3);
      await press(page);
      await expect(menuOf(page).locator('[data-topic-id]')).toHaveCount(2);
      expect(await mutedIds(page)).toEqual([]);
      // Nothing while a menu is open
      await press(page);
      expect(await mutedIds(page)).toEqual([]);
      await menuItem(page, 'Mute topic').last().click();
      expect(await mutedIds(page)).toHaveLength(1);
      await expect(itemOf(page, 3)).toBeHidden();
    });

    test('held down, it mutes one topic', async ({ page }) => {
      await badged(page, 2, 3, 4);
      await selectPost(page, 2);
      await page.keyboard.down('Shift');
      // Post 4, in another topic, is selected next
      for (let i = 0; i < 4; i++) await page.keyboard.down('M');
      await page.keyboard.up('M');
      await page.keyboard.up('Shift');
      expect(await selected(page)).toBe(4);
      expect(await mutedIds(page)).toEqual(['bridge']);
      await expect(notice(page)).toHaveCount(0);
      await expect(itemOf(page, 4)).toBeVisible();
    });

    test.describe('one of them muted already', () => {
      test.use({ gmValues: { [MUTES_KEY]: mutesValue(muteOf('bakeoff', BAKE_OFF)) } });

      test('the message counts only what this mute hides', async ({ page }) => {
        await shows(page, numbers(1, 8, 3, 4));
        await badged(page, 2);
        await selectPost(page, 2);
        await freeze(page);
        await press(page);
        expect(await shown(page)).toEqual(numbers(1, 8, 2, 3, 4));
        await expect(message(page)).toHaveText(`Muted ${BRIDGE}: 1 post hidden`);
        await expect(page.locator(COUNT)).toHaveText('3 in muted topics');
      });

      test('with the muted posts shown, the new ones get their line', async ({ page }) => {
        await shows(page, numbers(1, 8, 3, 4));
        await badged(page, 2);
        await page.locator(COUNT).click();
        await selectPost(page, 2);
        await press(page);
        await expect(itemOf(page, 2).locator(LINE)).toHaveText(`Muted: ${BRIDGE}`);
        await expect(message(page)).toHaveText(`Muted ${BRIDGE}`);
        await expect(page.locator(COUNT)).toHaveText('3 in muted topics');
      });
    });
  });

  test('with another modifier, while typing or in a dialog, does nothing', async ({ page }) => {
    await badged(page, 2, 5);
    await selectPost(page, 2);
    // Alt+Shift+M opens Messages, as Alt+M does
    for (const modifier of ['Control', 'Meta']) await press(page, `${modifier}+Shift+M`);
    // Bluesky's own dialogs and menus, which the other shortcuts don't look for
    for (const html of [
      '<div role="dialog" aria-modal="true">A dialog</div>',
      '<div role="menu">A menu</div>',
    ]) {
      const layer = await page.evaluateHandle((markup) => {
        document.body.insertAdjacentHTML('beforeend', markup);
        return document.body.lastElementChild!;
      }, html);
      await press(page);
      await layer.evaluate((el) => el.remove());
    }
    await press(page, '/');
    const search = page.locator('#bsky-navigator-search');
    await expect(search).toBeFocused();
    await press(page);
    await expect(search).toHaveValue('M');
    await search.fill('');
    await search.blur();
    const shortcuts = new ShortcutsPage(page);
    await shortcuts.open();
    await shortcuts.waitForVisible();
    await press(page);
    await shortcuts.close();
    await shortcuts.waitForHidden();

    expect(await mutedIds(page)).toEqual([]);
    await expect(message(page)).toHaveCount(0);
    await expect(notice(page)).toHaveCount(0);
    expect(await shown(page)).toEqual(numbers(1, 8));
    // Alone it works
    await press(page);
    expect(await mutedIds(page)).toEqual(['bridge']);
  });

  test.describe('without badges', () => {
    test.use({ settings: OFF });

    test('says that it needs them', async ({ page }) => {
      await selectPost(page, 2);
      await press(page);
      await expect(notice(page)).toHaveText(BADGES_OFF);
      expect(await mutedIds(page)).toEqual([]);
    });
  });

  test.describe('without trending topics', () => {
    test.use({ settings: { ...ON, trendingTopics: false } });

    test('says that those are off', async ({ page }) => {
      await selectPost(page, 2);
      await press(page);
      await expect(notice(page)).toHaveText('Trending topics are off in settings.');
    });
  });

  test.describe('with 20 topics muted', () => {
    const old = Array.from({ length: 20 }, (_, i) => muteOf(`old${i}`, `Old topic ${i}`));
    test.use({ gmValues: { [MUTES_KEY]: mutesValue(...old) } });

    test('says why it is refused', async ({ page }) => {
      await badged(page, 2);
      await selectPost(page, 2);
      await press(page);
      await expect(notice(page)).toHaveText('You can mute up to 20 topics. Unmute one first.');
      await expect(itemOf(page, 2)).toBeVisible();
    });
  });

  test.describe("on the user's own post", () => {
    test.use({
      world: base(4, []).withEdit((world, refs) => {
        const text = 'My own. (post 9)';
        const own = world.addPost({ author: 'demo.test', minutesAgo: 1, text });
        list(world, own);
        return { ...refs, own };
      }),
    });

    test('mutes the topic, and with no post hidden the message has no count', async ({ page }) => {
      await badged(page, 9);
      await expect.poll(() => selected(page)).toBe(9);
      await freeze(page);
      await listen(page);
      await press(page);
      expect(await mutedIds(page)).toEqual(['bridge']);
      await page.clock.runFor(3 * SECOND);
      await expect(message(page)).toHaveText(`Muted ${BRIDGE}`);
      expect(await shown(page)).toEqual([9, 1, 2, 3, 4]);
      expect(await heard(page)).toHaveLength(1);
    });
  });

  test.describe('when every post on the screen goes', () => {
    test.use({ world: base(6, [1, 2, 4]) });

    test('the next one is where the selected one was', async ({ page }) => {
      await badged(page, 1, 2, 4);
      await selectPost(page, 4);
      await itemOf(page, 4).evaluate((el) => (el.style.minHeight = '1600px'));
      // Reaches past both ends of the screen
      await itemOf(page, 4).evaluate((el) => {
        const { top, height } = el.getBoundingClientRect();
        window.scrollBy({ top: top + (height - window.innerHeight) / 2, behavior: 'instant' });
      });
      await freeze(page);
      expect(await topOf(itemOf(page, 4))).toBeLessThan(0);
      expect(await topOf(itemOf(page, 5))).toBeGreaterThan(720);
      await press(page);
      expect(await selected(page)).toBe(5);
      const top = await topOf(itemOf(page, 5));
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top).toBeLessThan(360);
    });
  });

  test.describe('on an unrolled thread', () => {
    test.use({
      world: worldBuilder()
        .withAccounts(4)
        .withFeed(3)
        .withSelfThread({ length: 3 })
        .withTrends([
          { id: 'bridge', name: BRIDGE },
          { id: 'bakeoff', name: BAKE_OFF },
        ])
        .withEdit((world, refs) => {
          world.topicFeeds.set('bridge', [refs.selfThread[0], refs.feed[1]]);
        }),
      settings: { ...ON, unrollThreads: true, unrolledPostSelection: true },
    });

    test('mutes its topic, also from a later post of it', async ({ page }) => {
      const thread = page.locator(ITEM).filter({ hasText: '(1/3)' });
      await expect(thread.locator('.unrolled-reply')).toHaveCount(2);
      await badged(page, 2);
      await press(page, 'ArrowDown');
      await expect(thread.locator('.unrolled-reply.reply-selection-active')).toHaveCount(1);
      await press(page);
      expect(await mutedIds(page)).toEqual(['bridge']);
      await expect(thread).toBeHidden();
      await expect(message(page)).toHaveText(`Muted ${BRIDGE}: 2 posts hidden`);
      expect(await selected(page)).toBe(1);
    });

    test('Undo goes back into the thread, so that j goes on with its later posts', async ({
      page,
    }) => {
      const thread = page.locator(ITEM).filter({ hasText: '(1/3)' });
      const later = thread.locator('.unrolled-reply');
      await expect(later).toHaveCount(2);
      await badged(page, 2);
      await press(page, 'j');
      await expect(later.first()).toHaveClass(/reply-selection-active/);
      await press(page);
      await expect(thread).toBeHidden();
      await undoButton(page).click();
      await expect(thread).toBeVisible();
      await press(page, 'j');
      await expect(later.first()).toHaveClass(/reply-selection-active/);
      await expect(thread).toHaveClass(/item-selection-child-focused/);
    });
  });

  test.describe('with a sidecar reply focused', () => {
    test.use({
      settings: { ...ON, showReplySidecar: true },
      world: worldBuilder()
        .withAccounts(4)
        .withFeed(4)
        .withReplies(0, 2)
        .withTrends([
          { id: 'bridge', name: BRIDGE },
          { id: 'bakeoff', name: BAKE_OFF },
        ])
        .withEdit((world) => {
          const reply = [...world.posts.values()].find(({ text }) => text.includes('(reply 1)'))!;
          world.topicFeeds.set('bridge', [reply.uri]);
        }),
    });

    test("mutes the reply's topic, as # opens its menu", async ({ page }) => {
      const reply = page.locator('.sidecar-post').filter({ hasText: '(reply 1)' });
      await expect
        .poll(async () => {
          await page.clock.fastForward(SECOND);
          return reply.locator('.bsky-nav-topic-badge').count();
        })
        .toBe(1);
      await press(page, 'ArrowRight');
      await expect(reply).toHaveClass(/reply-selection-active/);
      await press(page, '#');
      await expect(menuOf(page).locator('[data-topic-id]')).toHaveAttribute(
        'data-topic-id',
        'bridge'
      );
      await press(page, 'Escape');
      await press(page);
      expect(await mutedIds(page)).toEqual(['bridge']);
      await expect(itemOf(page, 1)).toBeVisible();
    });
  });

  test.describe('Undo with another topic muted too', () => {
    test.use({
      settings: { ...ON, mutedTopicPosts: 'Collapse' },
      world: base(14, [3, 5], [9]),
      gmValues: { [MUTES_KEY]: mutesValue(muteOf('bakeoff', BAKE_OFF)) },
    });

    test('selects the post although that one was unmuted meanwhile', async ({ page }) => {
      await shows(page, numbers(1, 14, 9));
      await badged(page, 3, 5);
      await page.locator(STUB).getByRole('button').click();
      await expect(itemOf(page, 9)).toBeVisible();
      await page.keyboard.press('Home');
      await selectPost(page, 5);
      await press(page);
      await badgeOf(page, 9).focus();
      await press(page, 'Enter');
      await menuItem(page, 'Unmute topic').click();
      expect(await mutedIds(page)).toEqual(['bridge']);
      await undoButton(page).click();
      expect(await selected(page)).toBe(5);
    });
  });

  test.describe('on a post opened under an earlier mute', () => {
    test.use({ settings: { ...ON, mutedTopicPosts: 'Collapse' } });

    test('collapses it again', async ({ page }) => {
      await badged(page, 2, 5);
      await selectPost(page, 2);
      await press(page);
      await page.locator(STUB).first().getByRole('button').click();
      await expect(itemOf(page, 2)).toBeVisible();
      await undoButton(page).click();
      expect(await selected(page)).toBe(2);
      await press(page);
      expect(await shown(page)).toEqual(numbers(1, 8, 2, 5));
      await expect(message(page)).toHaveText(`Muted ${BRIDGE}: 2 posts collapsed`);
    });
  });

  test('is listed for Home, apart from the Mute of a profile', async ({ page }) => {
    const shortcuts = new ShortcutsPage(page);
    await shortcuts.open();
    await shortcuts.waitForVisible();
    const row = page.locator('.shortcut-overlay').getByText('Mute topic of post', { exact: true });
    await expect(row).toBeVisible();
  });

  test.describe('on a profile', () => {
    test.use({ startPath: '/profile/tobias.test' });

    test('mutes the account, and no topic', async ({ page }) => {
      await expect(page.locator('.item-selection-active')).toHaveCount(1);
      let asked = 0;
      await page.route('**/xrpc/app.bsky.graph.muteActor*', async (route) => {
        asked++;
        await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' } });
      });
      const shortcuts = new ShortcutsPage(page);
      await shortcuts.open();
      await shortcuts.waitForVisible();
      const overlay = page.locator('.shortcut-overlay');
      await expect(overlay.getByText('Mute', { exact: true })).toBeVisible();
      await expect(overlay.getByText('Mute topic of post')).toHaveCount(0);
      await shortcuts.close();
      await shortcuts.waitForHidden();
      await press(page);
      await expect.poll(() => asked).toBeGreaterThan(0);
      expect(await mutedIds(page)).toEqual([]);
      await expect(message(page)).toHaveCount(0);
    });
  });

  test('on a post page does nothing', async ({ page }) => {
    await badged(page, 2);
    await selectPost(page, 2);
    await press(page, 'Enter');
    await expect(page).toHaveURL(/\/post\//);
    await expect(page.locator('.item-selection-active:visible')).toHaveCount(1);
    await press(page);
    await runTimers(page);
    expect(await mutedIds(page)).toEqual([]);
    await expect(message(page)).toHaveCount(0);
    await expect(notice(page)).toHaveCount(0);
  });
});

test.describe('a mute from the topic menu', () => {
  test.use({ settings: { topicBadges: true, hoverToFocus: true }, world: base(14, [2, 4]) });

  test('settles the feed, and the post now under the pointer is not selected', async ({ page }) => {
    await badged(page, 2, 4);
    // With no key pressed: that alone has the hover ignored
    await itemOf(page, 2).hover({ position: { x: 5, y: 5 } });
    await page.clock.runFor(SECOND);
    await expect.poll(() => selected(page)).toBe(2);
    // From the badge of another post, without hovering it, for the pointer to be away from post 3
    await badgeOf(page, 4).focus();
    await press(page, 'Enter');
    const item = (await menuItem(page, 'Mute topic').boundingBox())!;
    const pointer = [item.x + 5, item.y + item.height / 2] as const;
    await page.evaluate(() =>
      document.addEventListener(
        'mouseover',
        ({ target }) => {
          if ((target as Element).closest('.item')) document.body.dataset.testHovered = '';
        },
        true
      )
    );
    await page.mouse.click(...pointer);
    expect(await shown(page)).toEqual(numbers(1, 14, 2, 4));
    await expect(message(page)).toHaveText(`Muted ${BRIDGE}: 2 posts hidden`);
    const under = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x, y)!.closest('.item')?.textContent,
      pointer
    );
    expect(under).toMatch(/\(post [5-9]\)/);
    // The browser says so by itself, as the feed moves
    await expect(page.locator('body[data-test-hovered]')).toBeAttached();
    // Longer than the hover waits, and shorter than the message stays
    await page.clock.runFor(2 * SECOND);
    expect(await selected(page)).toBe(3);
    await undoButton(page).click();
    expect(await shown(page)).toEqual(numbers(1, 14));
    expect(await selected(page)).toBe(2);
  });

  test('Undo soon after it has the hover ignored for as long', async ({ page }) => {
    await badged(page, 2, 4);
    await freeze(page);
    await badgeOf(page, 4).focus();
    await press(page, 'Enter');
    await press(page, 'End');
    await press(page, 'Enter');
    expect(await shown(page)).toEqual(numbers(1, 14, 2, 4));
    const reading = await selected(page);
    await page.clock.runFor(400);
    await undoButton(page).focus();
    await press(page, 'Enter');
    expect(await shown(page)).toEqual(numbers(1, 14));
    await page.clock.runFor(200);
    await itemOf(page, 6).dispatchEvent('mouseover');
    await page.clock.runFor(SECOND);
    expect(await selected(page)).toBe(reading);
    await itemOf(page, 6).dispatchEvent('mouseover');
    await page.clock.runFor(SECOND);
    expect(await selected(page)).toBe(6);
  });
});

test.describe('a mute from the Watched tab', () => {
  test('settles Home when the reader comes back, however late', async ({ page }) => {
    await badged(page, 2, 5);
    await openPanel(page);
    await muteInPanel(page, 'bridge');
    await expect(message(page)).toHaveText(`Muted ${BRIDGE}`);
    await page.clock.fastForward(5 * MINUTE);
    await goHome(page);
    await shows(page, numbers(1, 8, 2, 5));
    expect(await selected(page)).toBe(1);
  });

  test('an unmute there brings the posts back', async ({ page }) => {
    await badged(page, 2, 5);
    await selectPost(page, 2);
    await press(page);
    await shows(page, numbers(1, 8, 2, 5));
    await openPanel(page);
    await rowOf(page, 'muted', 'bridge')
      .getByRole('button', { name: /^Unmute / })
      .click();
    await goHome(page);
    await shows(page, numbers(1, 8));
  });

  test.describe('without badges, the topic not read yet', () => {
    test.use({ settings: OFF, world: base(12, [2, 10]) });

    test('the posts go, and the message gets its count, when it is', async ({ page }) => {
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      let isAsked = false;
      await page.route('**/xrpc/app.bsky.feed.getFeed?*bridge*', async (route) => {
        isAsked = true;
        await held;
        await route.fallback();
      });
      await openPanel(page);
      await muteInPanel(page, 'bridge');
      await expect.poll(() => isAsked).toBe(true);
      await goHome(page);
      await expect(itemOf(page, 2)).toBeInViewport();
      // Not a fresh feed, which would settle by itself
      await press(page, 'Shift');
      await page.clock.runFor(1500);
      expect(await shown(page)).toEqual(numbers(1, 12));
      await message(page).dispatchEvent('pointerenter');
      await expect(message(page)).toHaveText(`Muted ${BRIDGE}`);
      release();
      await shows(page, numbers(1, 12, 2, 10));
      await expect(message(page)).toHaveText(`Muted ${BRIDGE}: 2 posts hidden`);
    });
  });

  test.describe('of a topic with no post on Home', () => {
    test.use({ settings: OFF, world: base(12, []) });

    test('is over about 30 seconds after Home shows', async ({ page, fake }) => {
      await openPanel(page);
      await muteInPanel(page, 'bridge');
      await goHome(page);
      await expect(itemOf(page, 2)).toBeInViewport();
      await press(page, 'Shift');
      await runTimers(page);
      await page.clock.fastForward(35 * SECOND);
      list(fake.world, fake.refs.feed[1], fake.refs.feed[9]);
      await page.clock.fastForward(REREAD);
      await shows(page, numbers(1, 12, 10));
      await expect(itemOf(page, 2)).toBeInViewport();
    });
  });
});

test.describe('after the mute was applied', () => {
  test.use({
    world: base(12, [2, 3, 10]),
    settings: { ...ON, atprotoIdentifier: '', atprotoPassword: '' },
  });

  /**
   * Signed out, the user is whoever the navigation links to: the posts of that account are never
   * muted.
   */
  const signInAs = (page: Page, handle: string) =>
    page.evaluate((name) => {
      const links = document.querySelectorAll('nav[role="navigation"] a[href^="/profile/"]');
      links.forEach((link) => link.setAttribute('href', `/profile/${name}`));
      document.dispatchEvent(new CustomEvent('bsky-nav-tags-changed'));
    }, handle);

  test('a post that matches a little later waits while it is on the screen', async ({ page }) => {
    await badged(page, 2, 3);
    await selectPost(page, 3);
    await freeze(page);
    // The author of posts 2 and 10
    await signInAs(page, 'tobias.test');
    await press(page);
    expect(await shown(page)).toEqual(numbers(1, 12, 3));
    await signInAs(page, 'demo.test');
    expect(await shown(page)).toEqual(numbers(1, 12, 3, 10));
    await expect(itemOf(page, 2)).toBeInViewport();
  });
});

test.describe('a mute in another tab', () => {
  test.use({ world: base(12, [2, 10]), sharedGm: true });

  test('leaves the posts on the screen', async ({ page, fake }) => {
    await badged(page, 2);
    await press(page, 'Shift');
    const other = await fake.openTab('/');
    await badged(other, 2);
    await selectPost(other, 2);
    await press(other);
    await expect(itemOf(other, 2)).toBeHidden();
    await page.clock.fastForward(MINUTE + SECOND);
    await shows(page, numbers(1, 12, 10));
    await expect(itemOf(page, 2)).toBeInViewport();
  });
});

test.describe('a screen reader', () => {
  test('hears the message once, with the count', async ({ page }) => {
    await badged(page, 2, 5);
    await selectPost(page, 2);
    await freeze(page);
    await listen(page);
    await press(page);
    await page.clock.runFor(5 * SECOND);
    const texts = await heard(page);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain(`Muted ${BRIDGE}: 2 posts hidden`);
  });

  test('hears it without the count when that takes longer, and no more after', async ({ page }) => {
    await badged(page, 2, 5);
    await openPanel(page);
    await listen(page);
    await muteInPanel(page, 'bridge');
    await message(page).dispatchEvent('pointerenter');
    await page.clock.runFor(2 * SECOND);
    const texts = await heard(page);
    expect(texts).toHaveLength(1);
    expect(texts[0]).not.toContain('post');
    await goHome(page);
    await expect(message(page)).toHaveText(`Muted ${BRIDGE}: 2 posts hidden`);
    expect(await heard(page)).toHaveLength(1);
  });

  test('hears only the Undo when that comes first', async ({ page }) => {
    await badged(page, 2, 5);
    await openPanel(page);
    await freeze(page);
    await listen(page);
    await muteInPanel(page, 'bridge');
    await undoButton(page).click();
    await page.clock.runFor(3 * SECOND);
    expect(await heard(page)).toEqual([`Unmuted ${BRIDGE}`]);
  });
});
