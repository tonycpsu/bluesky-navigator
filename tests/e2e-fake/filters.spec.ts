/**
 * The quick filter box (/), the filter pill, rules from the Rules setting and Alt+0, against the
 * fake Bluesky. The world has six feed posts by three authors in turn (post 1 and 4 by orla.test,
 * 2 and 5 by tobias.test, 3 and 6 by pellmill.test) and one older post by orla.test that says
 * "kestrel" (labelled "kestrel" below; it is not numbered).
 */

import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';

const WORLD = worldBuilder().withAccounts(3).withFeed(6).withMutedWord('kestrel');
const ALL = [1, 2, 3, 4, 5, 6, 'kestrel'];

/** The feed posts not hidden by the script, in DOM order: their numbers, or "kestrel". */
const visible = (feed: FeedPage) => async () =>
  feed.page.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="feedItem-by-"]')]
      .filter((el) => !el.closest('.filtered') && !el.classList.contains('filtered'))
      .map((el) => {
        const text = el.textContent ?? '';
        const n = text.match(/\(post (\d+)\)/)?.[1];
        return n ? Number(n) : text.includes('kestrel') ? 'kestrel' : text.slice(0, 40);
      })
  );

const search = (feed: FeedPage) => feed.page.locator('#bsky-navigator-search');
const pill = (feed: FeedPage) => feed.page.locator('#bsky-navigator-filter-pill');

/** Focus the box with /, type, and press Enter. */
const applyFilter = async (feed: FeedPage, text: string) => {
  await feed.pressKey('/');
  await expect(search(feed)).toBeFocused();
  await feed.page.keyboard.type(text);
  await feed.page.keyboard.press('Enter');
};

test.describe('quick filter', () => {
  test.use({ world: WORLD });

  test('the toolbar has the box, and / focuses it', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect(search(feed)).toBeVisible();
    await expect(search(feed)).not.toBeFocused();
    await feed.pressKey('/');
    await expect(search(feed)).toBeFocused();
  });

  test('a word shows only the posts that say it, highlighted; the pill clears it', async ({
    page,
    fake,
  }) => {
    const feed = new FeedPage(page);
    await expect.poll(visible(feed)).toEqual(ALL);

    await applyFilter(feed, 'kestrel');
    await expect.poll(visible(feed)).toEqual(['kestrel']);
    await expect(pill(feed)).toContainText('kestrel');
    const text = pill(feed).locator('.filter-pill-text');
    expect(await text.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await expect(page.locator('mark.filter-highlight').first()).toHaveText(/kestrel/i);

    await pill(feed).locator('.filter-pill-clear').click();
    await expect.poll(visible(feed)).toEqual(ALL);
    await expect(pill(feed)).toHaveCount(0);
    await expect(search(feed)).toHaveValue('');
    expect(fake.problems()).toEqual([]);
  });

  test("the links in Bluesky's right column are no posts, with and without a filter", async ({
    page,
  }) => {
    const feed = new FeedPage(page);
    await expect.poll(visible(feed)).toEqual(ALL);
    const column = page
      .locator('div[style*="position: fixed"][style*="left: 50%"][style*="width: "]')
      .filter({ hasText: 'Privacy' });
    await expect(column.locator('[role="link"][aria-label="Following"]')).toBeVisible();
    /** The elements in the column, and it, that the script has marked in any way. */
    const marked = () =>
      column.evaluate((el) =>
        [el, ...el.querySelectorAll('*')]
          .filter(
            ({ classList, attributes }) =>
              [...classList].some((name) => /^(item|thread|filtered|bsky-)/.test(name)) ||
              [...attributes].some(({ name }) => name.startsWith('data-bsky-'))
          )
          .map((marked) => marked.className)
      );
    const count = page.locator('#bsky-navigator-toolbar #itemCountStats');
    const segments = page.locator('#feed-map-position-indicator .feed-map-segment');
    await expect(count).toContainText(`1/${ALL.length} `);
    await expect(segments).toHaveCount(ALL.length);
    expect(await marked()).toEqual([]);

    await applyFilter(feed, '@tobias');
    await expect.poll(visible(feed)).toEqual([2, 5]);
    await expect(count).toContainText('/2 ');
    await expect(segments).toHaveCount(2);
    expect(await marked()).toEqual([]);
    await expect(column.locator('[role="link"][aria-label="Following"]')).toBeVisible();
  });

  // Bluesky's right column begins there and would take the clicks
  test.describe('with long saved searches', () => {
    const LONG = 'kestrel sourdough lighthouse kettle';
    test.use({ settings: { savedSearches: JSON.stringify([LONG]) } });

    for (const width of [1100, 1280, 1600]) {
      test(`nothing in the toolbar reaches out of the feed's column at ${width}px`, async ({
        page,
      }) => {
        const feed = new FeedPage(page);
        await page.setViewportSize({ width, height: 720 });
        await expect.poll(visible(feed)).toEqual(ALL);
        const column = page.getByRole('combobox', { name: 'Search' });
        await expect(column).toBeVisible();
        /** What shows in the toolbar, by how far it reaches out of it or can't be clicked. */
        const outside = (selector: string) =>
          page.evaluate((shown) => {
            const right = document
              .querySelector('#bsky-navigator-toolbar')!
              .getBoundingClientRect().right;
            return [...document.querySelectorAll(shown)]
              .map((el) => ({ el, box: el.getBoundingClientRect() }))
              .filter(({ box }) => box.width > 0)
              .filter(({ el, box }) => {
                const y = box.top + box.height / 2;
                const edges = [box.left + 3, box.right - 3];
                const isHit = edges.every((x) => el.contains(document.elementFromPoint(x, y)));
                return box.right > right + 0.5 || !isHit;
              })
              .map(({ el }) => el.id || el.className);
          }, selector);
        const parts =
          '.toolbar-row > *, .search-wrapper > :not(.ui-autocomplete), .filter-pill-clear';
        await expect.poll(() => outside(parts)).toEqual([]);

        await page.locator('#saved-searches-btn').click();
        const menu = page.locator('.search-wrapper .ui-autocomplete');
        await expect(menu).toContainText(LONG);
        expect(await outside('.search-wrapper .ui-autocomplete')).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();

        // As long as the pill gets
        await applyFilter(feed, 'kestrel|sourdough|lighthouse|kettle');
        await expect(pill(feed)).toBeVisible();
        await expect.poll(() => outside(parts)).toEqual([]);
        // Bluesky's column stays as it is while the filter is on
        await expect(page.locator('[role="link"][aria-label="Following"]')).toBeVisible();
        await column.click({ trial: true });
        await pill(feed).locator('.filter-pill-clear').click();
        await expect(pill(feed)).toHaveCount(0);
      });
    }
  });

  for (const text of ['kestrel', 'nothing says this']) {
    test(`typing "${text}" leaves the page as wide as the window`, async ({ page }) => {
      const feed = new FeedPage(page);
      await feed.pressKey('/');
      await page.keyboard.type(text);
      // What jQuery UI tells screen readers about the suggestions
      const told = page.locator('.ui-helper-hidden-accessible[role="status"]');
      await expect(told).toHaveText(/result/);
      const root = page.locator('html');
      expect(await root.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      const box = (await told.boundingBox())!;
      expect(Math.max(box.width, box.height)).toBeLessThanOrEqual(1);
    });
  }

  test('the toolbar and the filter survive a window as narrow as a phone', async ({ page }) => {
    const feed = new FeedPage(page);
    await applyFilter(feed, 'kestrel');
    await expect.poll(visible(feed)).toEqual(['kestrel']);
    for (const width of [390, 1280, 390, 1280]) {
      await page.setViewportSize({ width, height: 720 });
      await expect(page.locator('#bsky-navigator-toolbar')).toHaveCount(1);
      await expect(search(feed)).toBeVisible();
      await expect(search(feed)).toHaveValue('kestrel');
      await expect(pill(feed)).toHaveCount(1);
      await expect(page.locator('#itemCountStats')).toHaveCount(1);
      await expect.poll(visible(feed)).toEqual(['kestrel']);
    }
    await expect(page.locator('#bsky-navigator-toolbar #itemCountStats')).toBeVisible();
    await pill(feed).locator('.filter-pill-clear').click();
    await expect.poll(visible(feed)).toEqual(ALL);
  });

  test('Alt+0 clears the filter', async ({ page }) => {
    const feed = new FeedPage(page);
    await applyFilter(feed, 'kestrel');
    await expect.poll(visible(feed)).toEqual(['kestrel']);

    await feed.pressKey('Alt+0');
    await expect.poll(visible(feed)).toEqual(ALL);
    await expect(pill(feed)).toHaveCount(0);
  });

  test('Escape in the box with the filter applied clears it', async ({ page }) => {
    const feed = new FeedPage(page);
    await applyFilter(feed, 'kestrel');
    await expect.poll(visible(feed)).toEqual(['kestrel']);

    await feed.pressKey('/');
    await expect(search(feed)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect.poll(visible(feed)).toEqual(ALL);
    await expect(pill(feed)).toHaveCount(0);
  });

  test('@ matches the author, % matches only the post text', async ({ page }) => {
    const feed = new FeedPage(page);

    await applyFilter(feed, '@tobias');
    await expect.poll(visible(feed)).toEqual([2, 5]);

    await feed.pressKey('Alt+0');
    await expect.poll(visible(feed)).toEqual(ALL);

    // "bench" is in post 2's text only.
    await applyFilter(feed, '%bench');
    await expect.poll(visible(feed)).toEqual([2]);

    // Handles are not post text: % never matches an author.
    await feed.pressKey('Alt+0');
    await applyFilter(feed, '%tobias');
    await expect.poll(visible(feed)).toEqual([]);
  });

  test('several terms must all match', async ({ page }) => {
    const feed = new FeedPage(page);
    // orla.test wrote posts 1, 4 and the kestrel one; only the last says "meeting".
    await applyFilter(feed, '@orla meeting');
    await expect.poll(visible(feed)).toEqual(['kestrel']);
  });
});

test.describe('a filter already saved at startup', () => {
  test.use({
    world: WORLD,
    gmValues: {
      bluesky_state: JSON.stringify({
        filter: '@pellmill',
        seen: {},
        lastUpdated: '2026-06-01T15:00:00.000Z',
      }),
    },
  });

  test('applies on load, and clearing restores the feed', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect.poll(visible(feed)).toEqual([3, 6]);
    await expect(search(feed)).toHaveValue('@pellmill');

    await feed.pressKey('Alt+0');
    await expect.poll(visible(feed)).toEqual(ALL);
  });

  test('shows the filter pill on load', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect.poll(visible(feed)).toEqual([3, 6]);
    await expect(pill(feed)).toContainText('@pellmill');
  });
});

test.describe('rules from the settings', () => {
  // Order matters: Alt+1 is the first category. Handles are the fake accounts'.
  const RULES = `[birds]
allow content kestrel

[workshop]
allow from @tobias.test
allow from @pellmill.test
`;
  test.use({ world: WORLD, settings: { rulesConfig: RULES } });

  test('Alt+1 shows the rule matches, Alt+Shift+1 the rest, Alt+0 everything', async ({ page }) => {
    const feed = new FeedPage(page);
    await expect.poll(visible(feed)).toEqual(ALL);

    await feed.pressKey('Alt+1');
    await expect(search(feed)).toHaveValue('$birds');
    await expect.poll(visible(feed)).toEqual(['kestrel']);

    await feed.pressKey('Alt+Shift+1');
    await expect(search(feed)).toHaveValue('!$birds');
    await expect.poll(visible(feed)).toEqual([1, 2, 3, 4, 5, 6]);

    await feed.pressKey('Alt+0');
    await expect.poll(visible(feed)).toEqual(ALL);
  });

  test('a rule can be typed in the box and matches by author', async ({ page }) => {
    const feed = new FeedPage(page);
    await applyFilter(feed, '$workshop');
    await expect.poll(visible(feed)).toEqual([2, 3, 5, 6]);

    await feed.pressKey('Alt+2');
    await expect.poll(visible(feed)).toEqual([2, 3, 5, 6]);
    await feed.pressKey('Alt+Shift+2');
    await expect.poll(visible(feed)).toEqual([1, 4, 'kestrel']);
  });
});
