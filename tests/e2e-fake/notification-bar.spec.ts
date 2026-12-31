/**
 * The notification bar against the fake Bluesky: what is new in watched threads and topics in the
 * status bar, and the panel that lists it: its keys, removing, "Mark all" with Undo, and what
 * stays in place as things change. Reading the posts in it is in notification-bar-reading.spec.ts;
 * here it matters only in that coming to a post's row reads it, so that it isn't counted anymore.
 *
 * Most tests start from stored watches and topics that already have news. One lets the script's
 * own poller find it, as in watch-threads.spec.ts.
 */

import type { Locator, Page } from '@playwright/test';
import { FAKE_NOW, timeAgo, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const WATCHES_KEY = 'bluesky_navigator_watches';
const TOPICS_KEY = 'bluesky_navigator_topic_watches';
const ANNOUNCED_KEY = 'bluesky_navigator_topic_announced';
const ROUND_KEY = 'bluesky_navigator_topic_round';
const STATE_KEY = 'bluesky_state';
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const NOW_MS = Date.parse(FAKE_NOW);

const BAR = '#bsky-navigator-global-statusbar';
const NEWS = `${BAR} .bsky-nav-bar-news`;
const PANEL = '#bsky-nav-bar-panel';
const WATCHED_PANEL = '[data-testid="notificationsScreen"] .bsky-nav-watched-panel';
const ITEM = '[data-testid^="feedItem-by-"]';

const POSTS = 12;
type World = ReturnType<ReturnType<typeof worldBuilder>['build']>;
/** The feed posts among a builder's refs. */
const feedOf = (made: object) => (made as { feed: string[] }).feed;

/** Replies to a feed post, made after `minutes` by accounts of the world. */
const replies = (world: World, to: string, name: string, minutes: number[]) =>
  minutes.map((minutesAgo, i) =>
    world.addPost({
      author: i % 2 ? 'orla.test' : 'tobias.test',
      minutesAgo,
      text: `${name} ${i + 1}, a reply.`,
      replyTo: to,
      timeline: false,
    })
  );

const world = worldBuilder()
  .withAccounts()
  .withFeed(POSTS)
  .withTrends([{ id: 'bridge', name: 'Kerch Bridge attack', category: 'politics', posts: 0 }])
  .withEdit((w: World, made: object) => ({
    first: replies(w, feedOf(made)[0], 'First', [5, 6, 7, 8, 9]),
    second: replies(w, feedOf(made)[1], 'Second', [15, 16]),
    many: replies(
      w,
      feedOf(made)[2],
      'Many',
      Array.from({ length: 25 }, (_, i) => 25 + i)
    ),
    topic: ['tobias.test', 'orla.test'].map((author, i) =>
      w.addPost({ author, minutesAgo: 20 + i, text: `Bridge ${i + 1}.`, timeline: false })
    ),
  }));
const built = world.build() as World;
const refs = world.refs() as { feed: string[] } & Record<string, string[]>;
const rkey = (uri: string) => uri.split('/').pop()!;

/** A post as a watch or topic record lists it. */
function entry(uri: string, more = {}) {
  const post = built.posts.get(uri)!;
  const author = built.accounts.get(post.authorDid)!;
  return {
    uri,
    rkey: rkey(uri),
    authorDid: post.authorDid,
    authorHandle: author.handle,
    authorName: author.displayName,
    authorAvatar: '',
    text: post.text,
    indexedAt: post.createdAt,
    ...more,
  };
}

/** The stored watch of a feed post with some of its replies new. */
function watch(uri: string, unseen: object[]) {
  const { authorDid } = built.posts.get(uri)!;
  return {
    postId: rkey(uri),
    uri,
    url: `/profile/${authorDid}/post/${rkey(uri)}`,
    authorDid,
    authorHandle: built.accounts.get(authorDid)!.handle,
    snippet: `Thread ${rkey(uri)}`,
    watchedAt: timeAgo(600),
    updatedAt: timeAgo(5),
    lastActivityAt: timeAgo(5),
    removedAt: null,
    baselined: true,
    known: [...refs.first, ...refs.second, ...refs.many],
    knownBefore: null,
    unseen,
  };
}

const watches = (...records: ReturnType<typeof watch>[]) => ({
  [WATCHES_KEY]: JSON.stringify({
    version: 1,
    watches: Object.fromEntries(records.map((record) => [record.postId, record])),
  }),
});

const FIRST = watch(
  refs.feed[0],
  refs.first.map((uri) => entry(uri))
);
const SECOND_THREAD = watch(
  refs.feed[1],
  refs.second.map((uri) => entry(uri))
);
const MANY = watch(
  refs.feed[2],
  refs.many.map((uri) => entry(uri))
);

/** A watched topic with two reported posts, and two new trending topics announced. */
const TOPICS = {
  [TOPICS_KEY]: JSON.stringify({
    version: 1,
    topics: {
      bridge: {
        topicId: 'bridge',
        name: 'Kerch Bridge attack',
        category: 'politics',
        watchedAt: timeAgo(180),
        updatedAt: timeAgo(5),
        removedAt: null,
        clearedAt: null,
        endedAt: null,
        lastAlertAt: timeAgo(5),
        lastNewestAt: timeAgo(20),
        lastCheckedAt: timeAgo(5),
        baselined: true,
        knownBefore: null,
        known: refs.topic.map((uri) => ({ uri, at: timeAgo(20) })),
        posts: refs.topic.map((uri) =>
          entry(uri, { seenAt: null, reportedAt: timeAgo(5), unfiltered: false, hidden: false })
        ),
      },
    },
  }),
  [ANNOUNCED_KEY]: JSON.stringify({
    version: 1,
    topics: ['Bake off final', 'Comet'].map((name, i) => ({
      topicId: `new${i}`,
      name,
      link: '',
      at: timeAgo(30),
    })),
  }),
  // The next round is 9 minutes away
  [ROUND_KEY]: JSON.stringify({ startedAt: Date.parse(timeAgo(1)), tabId: 'closed' }),
};

test.use({
  world,
  settings: { hoverToFocus: false, topicAlerts: true },
  gmValues: watches(FIRST),
});

const panelOf = (page: Page) => page.locator(PANEL);
const summary = (page: Page) => page.locator(`${NEWS} .bsky-nav-bar-toggle`);
const heading = (page: Page, text: string) =>
  panelOf(page).locator('.bsky-nav-bar-group').filter({ hasText: text });
const rowsOf = (page: Page) => panelOf(page).locator('.bsky-nav-bar-item');
const row = (page: Page, text: string) => rowsOf(page).filter({ hasText: text });
const mainOf = (item: Locator) => item.locator('[data-bar-focus]');
const snippets = (page: Page) => rowsOf(page).locator('.bsky-nav-bar-snippet');
const headings = (page: Page) => panelOf(page).locator('.bsky-nav-bar-group .bsky-nav-bar-title');
const toastText = (page: Page) => page.locator('.bsky-nav-mute-toast-message');
const undoButton = (page: Page) => page.locator('.bsky-nav-mute-toast-undo');
const bellCount = (page: Page, n = 0) =>
  page.locator(ITEM).nth(n).locator('.bsky-nav-watch-count:not([hidden])');
const named = (name: string, ...numbers: number[]) => numbers.map((n) => `${name} ${n}, a reply.`);
const topOf = async (locator: Locator) => (await locator.boundingBox())!.y;
const press = (page: Page, key: string) => page.keyboard.press(key);

/** Wait until Home's first post is selected, so that shortcuts work. */
async function ready(page: Page) {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
}

/** Open the panel from Home with `b`. */
async function openPanel(page: Page) {
  await ready(page);
  await press(page, 'b');
  await expect(panelOf(page)).toBeVisible();
}

/** Two frames, in which what an event asked for is drawn. */
const drawn = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  );

/** Change the stored watch of a post as another tab would, and have this page read it. */
async function changeWatch(page: Page, uri: string, changes: Record<string, unknown>) {
  await page.evaluate(
    ([key, id, more]) => {
      const { __fakeGm: gm, GM_setValue: setValue } = window as unknown as {
        __fakeGm: { dump(): Record<string, string> };
        GM_setValue(key: string, value: string): void;
      };
      const value = JSON.parse(gm.dump()[key as string]);
      const updatedAt = new Date().toISOString();
      Object.assign(value.watches[id as string], more, { updatedAt });
      setValue(key as string, JSON.stringify(value));
      // As when the reader comes back from another tab
      document.dispatchEvent(new Event('visibilitychange'));
    },
    [WATCHES_KEY, rkey(uri), changes] as const
  );
}

/** A reply made to a feed post, and the clock moved on until a check has found it. */
async function lateReply(page: Page, fake: Fake, uri: string) {
  fake.world.addPost({
    author: 'orla.test',
    createdAt: new Date(NOW_MS + 2 * MINUTE).toISOString(),
    text: 'A late reply.',
    replyTo: uri,
    timeline: false,
  });
  // The next check is 3 minutes after the end of the one before, which can still be under way
  await expect
    .poll(
      async () => {
        await page.clock.fastForward(MINUTE);
        return row(page, 'A late reply.').count();
      },
      { intervals: [300] }
    )
    .toBe(1);
}

/** The keys that get as far as the page's own listeners from now on. */
async function keysOnPage(page: Page) {
  const keys = await page.evaluateHandle(() => {
    const seen: string[] = [];
    document.addEventListener('keydown', (event) => seen.push(event.key), true);
    return seen;
  });
  return () => keys.jsonValue();
}

/** The ids of the replies the stored watch of a post still lists as new. */
async function storedNews(source: Page, uri: string): Promise<string[]> {
  const raw = await source.evaluate(
    (key) =>
      (window as unknown as { __fakeGm: { dump(): Record<string, string> } }).__fakeGm.dump()[key],
    WATCHES_KEY
  );
  return JSON.parse(raw).watches[rkey(uri)].unseen.map((reply: { rkey: string }) => reply.rkey);
}

test.describe('replies found by the poller', () => {
  test.use({ gmValues: {} });

  /** Watch the first post, have replies made to it, and jump past the next check. */
  async function repliesFound(page: Page, fake: Fake, texts: string[]) {
    await ready(page);
    await press(page, 'w');
    await expect
      .poll(async () => {
        const raw = (await fake.gm())[WATCHES_KEY] as string | undefined;
        return raw && JSON.parse(raw).watches[rkey(refs.feed[0])]?.baselined;
      })
      .toBe(true);
    texts.forEach((text, i) =>
      fake.world.addPost({
        author: 'orla.test',
        createdAt: new Date(NOW_MS + 2 * MINUTE + i * SECOND).toISOString(),
        text,
        replyTo: refs.feed[0],
        timeline: false,
      })
    );
    const now = await page.evaluate(() => Date.now());
    expect(now - NOW_MS, 'the test reached the jump within a minute').toBeLessThan(MINUTE);
    await page.clock.fastForward(NOW_MS + 4 * MINUTE - now);
  }

  test('five are counted in the bar with the newest one, and listed in the panel', async ({
    page,
    fake,
  }) => {
    const feed = new FeedPage(page);
    await expect(summary(page)).toHaveText('');
    await repliesFound(page, fake, ['One.', 'Two.', 'Three.', 'Four.', 'Five.']);
    await expect(summary(page)).toHaveText('5 new @orla.test: “Five.”');
    await expect(bellCount(page)).toHaveText('5');

    await press(page, 'j');
    await expect.poll(selectedNumber(feed)).toBe(2);
    await press(page, 'b');
    await expect(snippets(page)).toHaveText(['Five.', 'Four.', 'Three.', 'Two.', 'One.']);
    await expect(summary(page)).toHaveText('5 new');
    await expect(headings(page)).toHaveText([/^🧵 Thread by @/]);
    await expect(heading(page, 'Thread by')).toContainText('5 new replies');
    await press(page, 'b');
    await expect(panelOf(page)).toBeHidden();
    expect(await selectedNumber(feed)()).toBe(2);
    await press(page, 'b');
    await expect(panelOf(page)).toBeVisible();
    await press(page, 'Escape');
    await expect(panelOf(page)).toBeHidden();
    expect(await selectedNumber(feed)()).toBe(2);
    await expect(summary(page)).toHaveText('5 new @orla.test: “Five.”');
    // The feed has its keys back
    await press(page, 'j');
    await expect.poll(selectedNumber(feed)).toBe(3);
  });
});

test.describe('opening and closing', () => {
  test('a press on the summary does both; the gear and the feed map do neither', async ({
    page,
  }) => {
    await ready(page);
    await summary(page).click();
    await expect(summary(page)).toHaveAttribute('aria-expanded', 'true');
    await expect(mainOf(heading(page, 'Thread by'))).toBeFocused();
    await page.locator('#feed-map-position-indicator .feed-map-segment').nth(3).click();
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(4);
    await expect(panelOf(page)).toBeVisible();
    await page.locator(`${BAR} #globalPreferencesIndicator`).click();
    await expect(page.locator('.config-modal')).toBeVisible();
    await expect(panelOf(page)).toBeVisible();
    await press(page, 'Escape');
    await expect(page.locator('.config-modal')).toBeHidden();
    await summary(page).click();
    await expect(panelOf(page)).toBeHidden();
    await expect(summary(page)).toHaveAttribute('aria-expanded', 'false');
    await page.locator(`${BAR} #globalPreferencesIndicator`).click();
    await expect(page.locator('.config-modal')).toBeVisible();
    await expect(panelOf(page)).toBeHidden();
  });

  test('by keyboard from the summary, which gets the focus back', async ({ page }) => {
    await ready(page);
    const url = page.url();
    await summary(page).focus();
    await press(page, 'Enter');
    await expect(mainOf(heading(page, 'Thread by'))).toBeFocused();
    await press(page, 'Escape');
    await expect(summary(page)).toBeFocused();
    await press(page, 'Space');
    await expect(panelOf(page)).toBeVisible();
    expect(page.url()).toBe(url);
  });

  test('b held down opens the panel once', async ({ page }) => {
    await ready(page);
    for (let i = 0; i < 4; i++) await page.keyboard.down('b');
    await page.keyboard.up('b');
    await expect(panelOf(page)).toBeVisible();
    for (let i = 0; i < 4; i++) await page.keyboard.down('b');
    await page.keyboard.up('b');
    await expect(panelOf(page)).toBeHidden();
  });

  test('b typed into the search box is text', async ({ page }) => {
    await ready(page);
    const search = page.locator('#bsky-navigator-search');
    await search.click();
    await press(page, 'b');
    await expect(search).toHaveValue('b');
    await expect(panelOf(page)).toBeHidden();
  });

  test('the page neither scrolls nor changes, and opening reads nothing', async ({
    page,
    fake,
  }) => {
    const feed = new FeedPage(page);
    await ready(page);
    for (let n = 2; n <= 4; n++) {
      await press(page, 'j');
      await expect.poll(selectedNumber(feed)).toBe(n);
    }
    const layout = () =>
      page.evaluate((item) => {
        const heights = [...document.querySelectorAll(item)].map(
          (el) => el.getBoundingClientRect().height
        );
        return { scrollY: Math.round(window.scrollY), heights };
      }, ITEM);
    // Until the scrolling to the selected post is over
    let before = await layout();
    await expect
      .poll(async () => {
        const last = before;
        await drawn(page);
        before = await layout();
        return JSON.stringify(last) === JSON.stringify(before);
      })
      .toBe(true);
    const read = await page.locator('.item-read').count();

    await press(page, 'b');
    await expect(rowsOf(page)).toHaveCount(5);
    await drawn(page);
    expect(await layout()).toEqual(before);
    await expect(summary(page)).toHaveText('5 new');
    await expect(bellCount(page)).toHaveText('5');
    await expect(page.locator('.item-read')).toHaveCount(read);
    await expect(panelOf(page).locator('.bsky-nav-bar-read')).toHaveCount(0);
    expect(await storedNews(page, refs.feed[0])).toHaveLength(5);

    for (const key of ['j', 'j', 'ArrowDown', 'k', 'End', 'Home']) await press(page, key);
    await drawn(page);
    expect(await layout()).toEqual(before);
    await expect(page.locator('.item-read')).toHaveCount(read);
    expect(fake.problems()).toEqual([]);
  });

  test.describe('across page loads', () => {
    test.use({ persistGm: true });

    test('a reload keeps the rows, and the panel as it was, without the focus', async ({
      page,
    }) => {
      const selected = selectedNumber(new FeedPage(page));
      const reload = async () => {
        await page.reload();
        await expect.poll(selected).not.toBeNull();
      };
      await openPanel(page);
      await reload();
      await expect(rowsOf(page)).toHaveCount(5);
      await expect(summary(page)).toHaveText('5 new');
      expect(await page.evaluate((id) => !!document.activeElement!.closest(id), PANEL)).toBe(false);
      await press(page, 'j');
      await expect.poll(selected).toBe(2);
      // The page has the focus: b goes to the panel first, then closes it
      await press(page, 'b');
      await expect(mainOf(heading(page, 'Thread by'))).toBeFocused();
      await press(page, 'b');
      await expect(panelOf(page)).toBeHidden();
      await reload();
      await expect(summary(page)).toContainText('5 new @');
      await expect(panelOf(page)).toBeHidden();
    });
  });

  test('it stays as it is from page to page, and opens on a page without a feed', async ({
    page,
  }) => {
    await openPanel(page);
    await press(page, 'j');
    await expect(mainOf(row(page, 'First 1'))).toBeFocused();
    await page.locator('nav a[href="/notifications"]').first().click();
    await expect(page.locator(`${BAR} .bsky-nav-bar-page-name`)).toHaveCount(0);
    await expect(page).toHaveURL(/\/notifications$/);
    await expect(rowsOf(page)).toHaveCount(5);
    await press(page, 'b');
    await expect(mainOf(row(page, 'First 1'))).toBeFocused();
    await press(page, 'b');
    await expect(panelOf(page)).toBeHidden();
    await press(page, 'b');
    await expect(mainOf(heading(page, 'Thread by'))).toBeFocused();
  });

  test.describe('with nothing new', () => {
    test.use({ gmValues: {} });

    test('it says so; the bar is blank on Home and names other pages', async ({ page }) => {
      await ready(page);
      await expect(page.locator(NEWS)).toHaveText('');
      await page.locator(NEWS).click();
      await expect(panelOf(page)).toHaveText(/^\s*Nothing new\s*$/, { useInnerText: true });
      await expect(panelOf(page)).toBeFocused();
      for (const key of ['j', 'x', 'Enter', 'End']) await press(page, key);
      expect(await selectedNumber(new FeedPage(page))()).toBe(1);
      await press(page, 'Escape');
      await expect(panelOf(page)).toBeHidden();
      await expect(page.locator(NEWS)).toHaveText('');
      await page.locator('nav a[href="/notifications"]').first().click();
      await expect(page.locator(NEWS)).toHaveText('Notifications');
      await page.locator(NEWS).click();
      await expect(panelOf(page)).toBeVisible();
      await press(page, 'b');
      await expect(page.locator(NEWS)).toHaveText('Notifications');
    });
  });
});

test.describe('for screen readers', () => {
  test('the toggle says what is new and what it controls; the panel and its buttons have names', async ({
    page,
  }) => {
    await ready(page);
    const name = "What's new, 5 new, @tobias.test: “First 1, a reply.”";
    await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    const toggle = page.getByRole('button', { name: /^What's new, 5 new/ });
    await expect(toggle).toHaveAttribute('aria-controls', PANEL.slice(1));
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const region = page.getByRole('region', { name: "What's new" });
    await expect(region).toBeVisible();
    await expect(region).toHaveId(PANEL.slice(1));
    await press(page, 'j');
    await expect(region.locator('.sidecar-post')).toBeVisible();
    const buttons = page.locator(BAR).getByRole('button');
    const named = page.locator(BAR).getByRole('button', { name: /\S/ });
    expect(await buttons.count()).toBeGreaterThan(8);
    await expect(named).toHaveCount(await buttons.count());
  });

  test.describe('with nothing new', () => {
    test.use({ gmValues: {} });

    test('the toggle is a button all the same, reached with Tab', async ({ page }) => {
      await ready(page);
      const toggle = page.getByRole('button', { name: "What's new, nothing new", exact: true });
      await expect(toggle).toBeInViewport({ ratio: 1 });
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      // It is the first control of the bar, so Shift+Tab from the next one reaches it
      await page.locator(BAR).evaluate((bar) => {
        const next = document.createElement('button');
        next.id = 'after-the-bar';
        bar.querySelector('.bsky-nav-bar-row')!.append(next);
        next.focus();
      });
      await press(page, 'Shift+Tab');
      await expect(toggle).toBeFocused();
      for (const key of ['Enter', 'Space']) {
        await press(page, key);
        await expect(panelOf(page)).toBeVisible();
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        await press(page, 'Escape');
        await expect(panelOf(page)).toBeHidden();
        await expect(toggle).toBeFocused();
      }
      expect(await selectedNumber(new FeedPage(page))()).toBe(1);
    });
  });

  test.describe('new items', () => {
    /** The first `n` replies found, all of them new. */
    const found = (n: number) => ({
      known: refs.first.slice(0, n),
      unseen: FIRST.unseen.slice(0, n),
    });
    test.use({
      gmValues: watches({ ...FIRST, ...found(0) }),
      // Without the login the script doesn't look for replies itself
      settings: { hoverToFocus: false, atprotoIdentifier: '', atprotoPassword: '' },
    });

    /** All that the page has announced politely from now on. */
    async function announcements(page: Page) {
      const texts = await page.evaluateHandle(() => {
        const said: string[] = [];
        new MutationObserver((records) => {
          for (const { addedNodes } of records) {
            for (const node of addedNodes) {
              const el = node as Element;
              if (el.matches?.('.sr-only[aria-live="polite"]')) said.push(el.textContent!);
            }
          }
        }).observe(document.body, { childList: true });
        return said;
      });
      return async () => (await texts.jsonValue()).filter((text) => / new$/.test(text));
    }

    test('are announced once as their number rises, and not as it falls or is drawn again', async ({
      page,
    }) => {
      await ready(page);
      const said = await announcements(page);
      await changeWatch(page, refs.feed[0], found(3));
      await expect.poll(said).toEqual(['3 new']);
      await page.clock.fastForward(MINUTE);
      await changeWatch(page, refs.feed[0], found(5));
      await expect.poll(said).toEqual(['3 new', '5 new']);
      // Drawn again, opened, read, and another page
      await page.clock.fastForward(MINUTE);
      await press(page, 'b');
      await expect(rowsOf(page)).toHaveCount(5);
      await press(page, 'j');
      await expect(summary(page)).toHaveText('4 new');
      await page.locator('nav a[href="/notifications"]').first().click();
      await expect(page).toHaveURL(/\/notifications$/);
      await page.clock.fastForward(MINUTE);
      await drawn(page);
      expect(await said()).toEqual(['3 new', '5 new']);
    });
  });
});

test.describe('beside the fixed replies sidecar', () => {
  const settings = {
    hoverToFocus: false,
    showReplySidecar: true,
    fixedSidecar: 'Fixed',
    hideRightSidebar: false,
  };

  const sidecar = (page: Page) => page.locator('#fixed-sidecar-panel.visible');
  const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

  // Where there is no room for it beside the column, it is over the column's right side
  for (const { name, width, more } of [
    { name: 'in a small window', width: 900, more: {} },
    {
      name: 'with wide posts',
      width: 1400,
      more: { hideRightSidebar: true, postWidthDesktop: 900 },
    },
  ]) {
    test.describe(name, () => {
      test.use({ settings: { ...settings, ...more } });

      test('the open panel is all in reach where the two overlap, and nothing else moves', async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 800 });
        await ready(page);
        await expect(sidecar(page).locator('.sidecar-post').first()).toBeVisible();
        // Long enough to reach the bottom of the window
        await sidecar(page)
          .locator('.fixed-sidecar-panel-content')
          .evaluate((el) => {
            const filler = document.createElement('div');
            filler.style.height = '2000px';
            el.append(filler);
          });
        const feedTops = () =>
          page.evaluate(
            (item) => [
              window.scrollY,
              ...[...document.querySelectorAll(item)].map((el) => el.getBoundingClientRect().top),
            ],
            ITEM
          );
        let before = await boxOf(sidecar(page));
        await expect
          .poll(async () => {
            const last = before;
            await drawn(page);
            before = await boxOf(sidecar(page));
            return last.x === before.x && last.height === before.height;
          })
          .toBe(true);
        const tops = await feedTops();
        await press(page, 'b');
        await expect(panelOf(page)).toBeVisible();
        const panel = await boxOf(panelOf(page));
        // The test is about nothing otherwise
        expect(before.x).toBeLessThan(panel.x + panel.width);
        expect(before.y + before.height).toBeGreaterThan(panel.y + 50);
        const gap = async () => {
          const { y, height } = await boxOf(sidecar(page));
          return (await boxOf(panelOf(page))).y - (y + height);
        };
        await expect.poll(gap).toBeGreaterThanOrEqual(0);
        expect((await boxOf(sidecar(page))).height).toBeGreaterThan(120);
        expect(await feedTops()).toEqual(tops);

        // It follows as the panel grows with a post
        await press(page, 'j');
        await expect(panelOf(page).locator('.sidecar-post')).toBeVisible();
        await expect.poll(gap).toBeGreaterThanOrEqual(0);
        // Playwright's clicks fail if something else is on top
        await row(page, 'First 5')
          .getByRole('button', { name: /^Remove/ })
          .click();
        await expect(rowsOf(page)).toHaveCount(4);
        await heading(page, 'Thread by')
          .getByRole('button', { name: /^Mark all/ })
          .click();
        await expect(rowsOf(page)).toHaveCount(0);
        await undoButton(page).click();
        await expect(rowsOf(page)).toHaveCount(4);
        await mainOf(row(page, 'First 2')).click();
        await expect.poll(gap).toBeGreaterThanOrEqual(0);
        const open = panelOf(page).getByRole('link', { name: /^Open:/ });
        await open.click({ trial: true });

        await press(page, 'Escape');
        await expect(panelOf(page)).toBeHidden();
        await expect.poll(async () => (await boxOf(sidecar(page))).height).toBe(before.height);
      });
    });
  }

  test.describe('that is clear of the column', () => {
    test.use({ settings });

    test('it ends above the panel too, and gets its height back', async ({ page }) => {
      // At first the column is where it was in the smaller window
      await page.setViewportSize({ width: 1400, height: 800 });
      await ready(page);
      await expect(sidecar(page)).toBeVisible();
      const bar = page.locator('#bsky-navigator-global-statusbar');
      const beside = async () => (await boxOf(sidecar(page))).x - (await boxOf(bar)).x;
      await expect.poll(beside).toBeGreaterThanOrEqual(600);
      const room = () => sidecar(page).evaluate((el) => parseFloat(el.style.maxHeight));
      /** How far above the bar or the panel its lowest place is. */
      const gap = async (above: Locator) =>
        (await boxOf(above)).y - (await boxOf(sidecar(page))).y - (await room());
      await expect.poll(() => gap(bar)).toBeCloseTo(8, 0);
      const closed = await room();
      await press(page, 'b');
      await expect.poll(() => gap(panelOf(page))).toBeCloseTo(8, 0);
      expect(await beside()).toBeGreaterThanOrEqual(600);
      await press(page, 'b');
      await expect(panelOf(page)).toBeHidden();
      await expect.poll(room).toBe(closed);
    });
  });
});

test.describe('the panel over the page', () => {
  test.use({ gmValues: watches(MANY, FIRST) });

  test('is at most 40% of the window high, then scrolls, and 70% on a small one', async ({
    page,
  }) => {
    await openPanel(page);
    const share = () =>
      panelOf(page).evaluate((el) => el.getBoundingClientRect().height / window.innerHeight);
    expect(await share()).toBeCloseTo(0.4, 2);
    await press(page, 'End');
    const more = panelOf(page).getByRole('button', { name: 'Show 10 more' });
    await expect(more).toBeFocused();
    await expect(more).toBeInViewport({ ratio: 0.95 });
    expect(await topOf(more)).toBeGreaterThan(await topOf(panelOf(page)));
    await press(page, 'Escape');
    await page.setViewportSize({ width: 390, height: 844 });
    await press(page, 'b');
    await expect(panelOf(page)).toBeVisible();
    expect(await share()).toBeGreaterThan(0.4);
    expect(await share()).toBeLessThanOrEqual(0.7);
  });

  test("bsky.app's composer covers it", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 420 });
    await openPanel(page);
    const showsPanel = () =>
      panelOf(page).evaluate((el) => {
        const { left, width, bottom } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(left + width / 2, bottom - 20));
      });
    expect(await showsPanel()).toBe(true);
    await page
      .getByRole('button', { name: /new post/i })
      .first()
      .click();
    await expect(page.locator('.tiptap')).toBeVisible();
    await expect.poll(showsPanel).toBe(false);
  });

  test('more rows come 10 at a time, and the focus goes to the first of them', async ({ page }) => {
    await openPanel(page);
    // 5 of the first thread, 10 of the second
    await expect(rowsOf(page)).toHaveCount(15);
    await press(page, 'End');
    await press(page, 'Enter');
    await expect(rowsOf(page)).toHaveCount(25);
    await expect(mainOf(row(page, 'Many 11,'))).toBeFocused();
    await drawn(page);
    await expect(summary(page)).toHaveText('30 new');
    await expect(panelOf(page).locator('.bsky-nav-bar-post')).toHaveCount(0);
    await press(page, 'j');
    await expect(row(page, 'Many 11,').locator('.bsky-nav-bar-post')).toBeVisible();
    await panelOf(page).getByRole('button', { name: 'Show 5 more' }).click();
    await expect(rowsOf(page)).toHaveCount(30);
    await expect(mainOf(row(page, 'Many 21,'))).toBeFocused();
    await expect(panelOf(page).locator('.bsky-nav-bar-more')).toHaveCount(0);
  });
});

test.describe('keys', () => {
  test('in the panel leave the feed alone, and Ctrl and Cmd shortcuts alone too', async ({
    page,
    fake,
  }) => {
    const feed = new FeedPage(page);
    await openPanel(page);
    const likes = fake.world.posts.get(refs.feed[0])!.likeCount;
    // Whether the panel left a key to the browser
    await page.evaluate(() => {
      const seen: string[] = [];
      Object.assign(window, { __left: seen });
      window.addEventListener('keydown', (event) => {
        if (!event.defaultPrevented) seen.push(event.key);
        // Not to have the browser act on them
        event.preventDefault();
      });
    });
    const before = await page.evaluate(() => ({ y: window.scrollY, url: location.href }));
    const read = await page.locator('.item-read').count();
    const keys = ['j', 'k', 'j', 'l', 'r', '.', 'A', 'u', '/', 'J', 'G', 'h', 'o', '"', 'n', ' '];
    for (const key of [...keys, 'PageDown', 'PageUp', 'Alt+1', 'Alt+c']) await press(page, key);
    for (const key of ['Control+g', 'Meta+j', 'Control+x']) await press(page, key);
    await drawn(page);
    expect(await selectedNumber(feed)()).toBe(1);
    await expect(page.locator('.item-read')).toHaveCount(read);
    expect(await page.evaluate(() => ({ y: window.scrollY, url: location.href }))).toEqual(before);
    await expect(rowsOf(page)).toHaveCount(5);
    await expect(mainOf(row(page, 'First 1'))).toBeFocused();
    expect(fake.world.posts.get(refs.feed[0])!.likeCount).toBe(likes);
    const left = await page.evaluate(() => (window as unknown as { __left: string[] }).__left);
    expect(left.filter((key) => !['Control', 'Meta', 'Alt', 'Shift'].includes(key))).toEqual([
      'g',
      'j',
      'x',
    ]);
  });

  test('j, k, the arrows, Home and End move and stop at the ends', async ({ page }) => {
    await openPanel(page);
    const top = mainOf(heading(page, 'Thread by'));
    await press(page, 'k');
    await expect(top).toBeFocused();
    await press(page, 'j');
    await press(page, 'ArrowDown');
    await expect(mainOf(row(page, 'First 2'))).toBeFocused();
    await press(page, 'ArrowUp');
    await expect(mainOf(row(page, 'First 1'))).toBeFocused();
    await press(page, 'End');
    await expect(mainOf(row(page, 'First 5'))).toBeFocused();
    await press(page, 'j');
    await expect(mainOf(row(page, 'First 5'))).toBeFocused();
    await press(page, 'Home');
    await expect(top).toBeFocused();
  });

  test('Tab goes through the controls of the current row only', async ({ page, browserName }) => {
    await openPanel(page);
    await press(page, 'j');
    await press(page, 'Tab');
    await expect(row(page, 'First 1').locator(':scope > .bsky-nav-watch-btn')).toBeFocused();
    await press(page, 'Tab');
    const remove = row(page, 'First 1').getByRole('button', { name: /^Remove/ });
    await expect(remove).toBeFocused();
    // j goes on from the row the button is in
    await press(page, 'j');
    await expect(mainOf(row(page, 'First 2'))).toBeFocused();
    await press(page, 'Shift+Tab');
    // Firefox makes a scrolled list a stop of its own
    if (browserName === 'firefox') {
      const isList = await page.evaluate(() => document.activeElement!.tagName === 'UL');
      if (isList) await press(page, 'Shift+Tab');
    }
    await expect(panelOf(page).getByRole('button', { name: 'Mark all: everything' })).toBeFocused();
  });

  test('x does nothing on the top button or the panel itself', async ({ page }) => {
    await openPanel(page);
    await press(page, 'j');
    const top = panelOf(page).getByRole('button', { name: 'Mark all: everything' });
    await top.focus();
    await press(page, 'x');
    await panelOf(page).evaluate((el) => el.focus());
    await press(page, 'x');
    await drawn(page);
    await expect(rowsOf(page)).toHaveCount(5);
    await expect(toastText(page)).toHaveCount(0);
    expect(await storedNews(page, refs.feed[0])).toHaveLength(5);
    // From there, to the row left before
    await press(page, 'j');
    await expect(mainOf(row(page, 'First 1'))).toBeFocused();
  });

  test('Escape held down closes the panel, and its repeats stay off the page', async ({ page }) => {
    await openPanel(page);
    const onPage = await keysOnPage(page);
    for (let i = 0; i < 4; i++) await page.keyboard.down('Escape');
    await expect(panelOf(page)).toBeHidden();
    await page.keyboard.up('Escape');
    expect(await onPage()).toEqual([]);
    await press(page, 'j');
    expect(await onPage()).toEqual(['j']);
  });

  test('the watch menu, opened by mouse meanwhile, has its own keys', async ({ page }) => {
    await openPanel(page);
    await press(page, 'j');
    await page.locator(ITEM).first().locator('.bsky-nav-watch-btn').click({ button: 'right' });
    const items = page.locator('.bsky-nav-watch-menu [role="menuitemcheckbox"]');
    await expect(items.nth(0)).toBeFocused();
    // Over the depth
    await press(page, 'j');
    await press(page, 'j');
    await expect(items.nth(1)).toBeFocused();
    const checked = await items.nth(1).getAttribute('aria-checked');
    await press(page, 'Enter');
    await expect(items.nth(1)).not.toHaveAttribute('aria-checked', checked!);
    await press(page, 'Escape');
    await expect(items).toHaveCount(0);
    await expect(rowsOf(page)).toHaveCount(5);
    expect(page.url()).toBe('https://bsky.app/');
    expect(await selectedNumber(new FeedPage(page))()).toBe(1);
  });

  test('Enter on a heading opens the thread; a modified click opens a tab', async ({ page }) => {
    await openPanel(page);
    for (const options of [{ button: 'middle' }, { modifiers: ['ControlOrMeta'] }] as const) {
      const opened = page.context().waitForEvent('page');
      await mainOf(row(page, 'First 2')).click(options as object);
      const tab = await opened;
      await expect.poll(() => tab.url()).toContain(rkey(refs.first[1]));
      await tab.close();
      await expect(rowsOf(page)).toHaveCount(5);
      expect(page.url()).toBe('https://bsky.app/');
    }
    await press(page, 'Home');
    await press(page, 'Enter');
    await expect(page).toHaveURL(new RegExp(`/post/${rkey(refs.feed[0])}$`));
    await expect(page.locator(BAR)).toBeVisible();
    await expect(summary(page)).toBeVisible();
    await expect(panelOf(page)).toBeHidden();
  });

  test("Enter on a row opens that reply's page and closes the panel", async ({ page }) => {
    await openPanel(page);
    await press(page, 'j');
    await press(page, 'j');
    await press(page, 'Enter');
    await expect(page).toHaveURL(new RegExp(`/post/${rkey(refs.first[1])}$`));
    await expect(summary(page)).toBeVisible();
    await expect(panelOf(page)).toBeHidden();
  });

  test('the shortcuts overlay lists them, and b does nothing below it', async ({ page }) => {
    await ready(page);
    await press(page, 'Shift+?');
    const overlay = page.locator('.shortcut-overlay');
    await expect(overlay).toContainText("Go to what's new in the status bar, or close it");
    await expect(overlay).toContainText('Remove row, or mark all of a group');
    await press(page, 'b');
    await expect(panelOf(page)).toBeHidden();
  });
});

test.describe('removing a row', () => {
  test.use({ gmValues: watches(FIRST, SECOND_THREAD) });

  /** The row the keys act on: it has the focus, and its post is neither open nor read. */
  async function expectWaiting(page: Page, text: string) {
    await expect(mainOf(row(page, text))).toBeFocused();
    await drawn(page);
    await expect(panelOf(page).locator('.bsky-nav-bar-post')).toHaveCount(0);
    await expect(row(page, text)).not.toHaveClass(/bsky-nav-bar-read/);
  }
  const isOpen = (page: Page, text: string) =>
    expect(row(page, text).locator('.bsky-nav-bar-post')).toBeVisible();
  /** The posts the script's read state has. */
  async function readPosts(page: Page, fake: Fake) {
    await page.clock.fastForward(6 * SECOND);
    const text = (await fake.gm())[STATE_KEY] as string | undefined;
    return Object.keys((text && JSON.parse(text).seen) || {});
  }
  const remove = (page: Page, text: string) =>
    row(page, text)
      .getByRole('button', { name: /^Remove/ })
      .click();

  test('x and × take one away, everywhere, and go on to the row nearest', async ({ page }) => {
    await openPanel(page);
    await expect(rowsOf(page)).toHaveCount(7);
    await press(page, 'j');
    const at = await topOf(row(page, 'First 1'));
    await press(page, 'x');
    await expect(snippets(page)).toHaveText([
      ...named('First', 2, 3, 4, 5),
      ...named('Second', 1, 2),
    ]);
    await expectWaiting(page, 'First 2');
    // It came to where the other one was, for the next x or press
    expect(await topOf(row(page, 'First 2'))).toBeCloseTo(at, 0);
    await expect(bellCount(page)).toHaveText('4');
    await expect(summary(page)).toHaveText('6 new');
    expect(await storedNews(page, refs.feed[0])).toHaveLength(4);

    // The last row of a group: back to the one before
    await remove(page, 'First 5');
    await expectWaiting(page, 'First 4');
    await expect(bellCount(page)).toHaveText('3');
    // No Undo
    await expect(toastText(page)).toHaveCount(0);

    // With its last row the group goes: to the top
    for (const text of ['Second 1', 'Second 2']) {
      await mainOf(row(page, text)).focus();
      await press(page, 'x');
      await expect(row(page, text)).toHaveCount(0);
    }
    await expect(headings(page)).toHaveCount(1);
    await expect(mainOf(heading(page, 'Thread by'))).toBeFocused();
    await expect(bellCount(page, 1)).toHaveCount(0);
    await expect(summary(page)).toHaveText('3 new');
  });

  test('a removed reply is not marked read, nor is the next one', async ({ page, fake }) => {
    await openPanel(page);
    await remove(page, 'First 1');
    await expect.poll(async () => (await storedNews(page, refs.feed[0])).length).toBe(4);
    await expectWaiting(page, 'First 2');
    await expect(summary(page)).toHaveText('6 new');
    expect(await readPosts(page, fake)).toEqual([]);
  });

  test('x pressed again and again removes rows without reading any', async ({ page, fake }) => {
    await openPanel(page);
    await remove(page, 'First 1');
    for (const next of ['First 3', 'First 4', 'First 5']) {
      await press(page, 'x');
      await expectWaiting(page, next);
    }
    await expect(snippets(page)).toHaveText([...named('First', 5), ...named('Second', 1, 2)]);
    await expect(bellCount(page)).toHaveText('1');
    expect(await readPosts(page, fake)).toEqual([]);
  });

  test('then j or a click opens the row it went on to, and k passes it', async ({ page, fake }) => {
    await openPanel(page);
    await remove(page, 'First 1');
    await expectWaiting(page, 'First 2');
    // Tab goes through its controls without opening it
    await press(page, 'Tab');
    await press(page, 'Shift+Tab');
    await expectWaiting(page, 'First 2');
    await press(page, 'j');
    await expect(mainOf(row(page, 'First 2'))).toBeFocused();
    await isOpen(page, 'First 2');
    await expect(summary(page)).toHaveText('5 new');
    await press(page, 'ArrowDown');
    await isOpen(page, 'First 3');

    await press(page, 'x');
    await expectWaiting(page, 'First 4');
    await mainOf(row(page, 'First 4')).click();
    await isOpen(page, 'First 4');
    await press(page, 'x');
    await expectWaiting(page, 'First 5');
    await press(page, 'k');
    await expect(mainOf(row(page, 'First 2'))).toBeFocused();
    await isOpen(page, 'First 2');
    expect((await readPosts(page, fake)).sort()).toEqual(
      [1, 2, 3].map((n) => rkey(refs.first[n])).sort()
    );
  });

  test('then Enter goes to its page', async ({ page }) => {
    await openPanel(page);
    await remove(page, 'First 1');
    await expectWaiting(page, 'First 2');
    await press(page, 'Enter');
    await expect(page).toHaveURL(new RegExp(`/post/${rkey(refs.first[1])}$`));
  });

  test('taken away from outside, the one after it is not read either', async ({ page, fake }) => {
    await openPanel(page);
    await press(page, 'j');
    await isOpen(page, 'First 1');
    await changeWatch(page, refs.feed[0], { unseen: FIRST.unseen.slice(1) });
    await expect(row(page, 'First 1')).toHaveCount(0);
    await expectWaiting(page, 'First 2');
    await expect(summary(page)).toHaveText('6 new');
    expect(await readPosts(page, fake)).toEqual([rkey(refs.first[0])]);
    await press(page, 'j');
    await isOpen(page, 'First 2');
  });

  test.describe('that is under two threads', () => {
    test.use({
      gmValues: watches(FIRST, {
        ...SECOND_THREAD,
        unseen: [entry(refs.first[1]), ...SECOND_THREAD.unseen],
      }),
    });

    test('takes both away', async ({ page }) => {
      await openPanel(page);
      await expect(row(page, 'First 2')).toHaveCount(2);
      await mainOf(row(page, 'First 2')).last().focus();
      await press(page, 'x');
      await expect(row(page, 'First 2')).toHaveCount(0);
      await expect(mainOf(row(page, 'Second 1'))).toBeFocused();
      await expect(summary(page)).toHaveText('6 new');
      await expect(bellCount(page)).toHaveText('4');
      await expect(bellCount(page, 1)).toHaveText('2');
    });
  });
});

test.describe('"Mark all"', () => {
  test.use({ gmValues: watches(FIRST, SECOND_THREAD), persistGm: true });

  const markAll = (item: Locator) => item.getByRole('button', { name: /^Mark all/ });

  test('empties a group at once, everywhere, and Undo brings it back in its place', async ({
    page,
  }) => {
    await openPanel(page);
    await markAll(heading(page, '5 new')).click();
    await expect(snippets(page)).toHaveText(named('Second', 1, 2));
    await expect(mainOf(heading(page, '2 new'))).toBeFocused();
    await expect(toastText(page)).toHaveText('Cleared 5 items');
    await expect(summary(page)).toHaveText('2 new');
    await expect(bellCount(page)).toHaveCount(0);
    await expect(page.locator('.bsky-nav-watch-nav-badge:not([hidden])').first()).toHaveText('2');
    // Nothing is stored yet
    expect(await storedNews(page, refs.feed[0])).toHaveLength(5);

    await undoButton(page).click();
    await expect(snippets(page)).toHaveText([
      ...named('First', 1, 2, 3, 4, 5),
      ...named('Second', 1, 2),
    ]);
    await expect(mainOf(heading(page, '2 new'))).toBeFocused();
    await expect(summary(page)).toHaveText('7 new');
    await expect(bellCount(page)).toHaveText('5');
    await page.clock.fastForward(11 * SECOND);
    expect(await storedNews(page, refs.feed[0])).toHaveLength(5);
    // The list has its height back
    await expect(row(page, 'First 1')).toBeInViewport({ ratio: 0.95 });
    await expect(row(page, 'Second 2')).toBeInViewport({ ratio: 0.95 });
  });

  test('x on a heading does the same, and it is stored after 10 seconds', async ({ page }) => {
    await openPanel(page);
    await press(page, 'x');
    await expect(rowsOf(page)).toHaveCount(2);
    await page.clock.fastForward(9 * SECOND);
    await expect(toastText(page)).toHaveText('Cleared 5 items');
    expect(await storedNews(page, refs.feed[0])).toHaveLength(5);
    await page.clock.fastForward(2 * SECOND);
    await expect(toastText(page)).toHaveCount(0);
    await expect.poll(() => storedNews(page, refs.feed[0])).toEqual([]);
    expect(await storedNews(page, refs.feed[1])).toHaveLength(2);
  });

  test('another one stores the one before, and has an Undo of its own', async ({ page }) => {
    await openPanel(page);
    await press(page, 'x');
    await press(page, 'x');
    await expect(toastText(page)).toHaveText('Cleared 2 items');
    await expect(panelOf(page)).toBeFocused();
    expect(await storedNews(page, refs.feed[0])).toEqual([]);
    expect(await storedNews(page, refs.feed[1])).toHaveLength(2);
    await undoButton(page).click();
    await expect(snippets(page)).toHaveText(named('Second', 1, 2));
  });

  test('it is stored when a link leaves the page', async ({ page }) => {
    await openPanel(page);
    await press(page, 'x');
    await expect(rowsOf(page)).toHaveCount(2);
    await press(page, 'Enter');
    await expect(page).toHaveURL(new RegExp(`/post/${rkey(refs.feed[1])}$`));
    await expect(summary(page)).toContainText('2 new');
    expect(await storedNews(page, refs.feed[0])).toEqual([]);
  });

  test('its message is above the panel, and comes down as the panel closes', async ({ page }) => {
    await openPanel(page);
    await press(page, 'x');
    const message = page.locator('.bsky-nav-mute-toast');
    const gapTo = async (locator: Locator) => {
      const { y, height } = (await message.boundingBox())!;
      return (await topOf(locator)) - y - height;
    };
    await expect.poll(() => gapTo(panelOf(page))).toBeCloseTo(20, 0);
    await press(page, 'Escape');
    await expect.poll(() => gapTo(page.locator(BAR))).toBeCloseTo(20, 0);
  });

  test('a plain message already showing stays readable, and comes down after it', async ({
    page,
  }) => {
    await ready(page);
    // Says that muting needs topic badges
    await press(page, 'Shift+M');
    const plain = page.locator('.sync-toast:not(.bsky-nav-mute-toast)');
    await expect(plain).toBeVisible();
    // It slides in
    await plain.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const alone = await topOf(plain);
    const undo = page.locator('.bsky-nav-mute-toast');
    const isAbove = async () => {
      const { y, height } = (await plain.boundingBox())!;
      return y + height <= (await topOf(undo));
    };
    await press(page, 'b');
    await press(page, 'x');
    await expect(undo).toBeVisible();
    await expect.poll(isAbove).toBe(true);
    await press(page, 'Escape');
    await expect.poll(isAbove).toBe(true);
    await undoButton(page).click();
    await expect.poll(() => topOf(plain)).toBeCloseTo(alone, 0);
  });

  test('b goes back to the open panel from the page, to the same row, and closes it from there', async ({
    page,
  }) => {
    await openPanel(page);
    await press(page, 'j');
    await press(page, 'j');
    const second = mainOf(row(page, 'Second 2,').or(row(page, 'First 2,')).first());
    await expect(second).toBeFocused();
    const before = await storedNews(page, refs.feed[0]);
    const post = page.locator(ITEM).nth(1);
    await post.click({ position: { x: 5, y: 60 } });
    await expect(second).not.toBeFocused();
    await expect(panelOf(page)).toBeVisible();
    await press(page, 'b');
    await expect(second).toBeFocused();
    expect(await storedNews(page, refs.feed[0])).toEqual(before);
    await press(page, 'b');
    await expect(panelOf(page)).toBeHidden();
  });

  test('Undo works after the panel has closed, and all is in order when it opens', async ({
    page,
  }) => {
    await openPanel(page);
    await press(page, 'x');
    await press(page, 'Escape');
    await expect(summary(page)).toContainText('2 new');
    await undoButton(page).click();
    await expect(summary(page)).toContainText('7 new');
    await press(page, 'b');
    await expect(snippets(page)).toHaveText([
      ...named('First', 1, 2, 3, 4, 5),
      ...named('Second', 1, 2),
    ]);
  });

  for (const undone of [true, false]) {
    test(`a reply found meanwhile stays, ${undone ? 'with Undo' : 'also once it is stored'}`, async ({
      page,
      fake,
    }) => {
      await openPanel(page);
      await press(page, 'x');
      // The 10 seconds wait while the pointer is on the message
      await page.locator('.bsky-nav-mute-toast').hover();
      await lateReply(page, fake, refs.feed[0]);
      await expect(row(page, 'A late reply.')).toHaveCount(1);
      await expect(rowsOf(page)).toHaveCount(3);
      expect(await storedNews(page, refs.feed[0])).toHaveLength(6);
      if (undone) {
        await undoButton(page).click();
        await expect(snippets(page)).toHaveText([
          ...named('First', 1, 2, 3, 4, 5),
          'A late reply.',
          ...named('Second', 1, 2),
        ]);
      } else {
        await page.mouse.move(5, 5);
        await page.clock.fastForward(11 * SECOND);
        await expect(toastText(page)).toHaveCount(0);
        expect(await storedNews(page, refs.feed[0])).toHaveLength(1);
      }
      await expect(row(page, 'A late reply.')).toHaveCount(1);
      await expect(bellCount(page)).toHaveText(undone ? '6' : '1');
    });
  }

  test('it still waits after a change of page without a load', async ({ page }) => {
    await openPanel(page);
    await press(page, 'x');
    await expect(rowsOf(page)).toHaveCount(2);
    await page.locator('nav a[href="/notifications"]').first().click();
    await expect(page).toHaveURL(/\/notifications$/);
    await expect(rowsOf(page)).toHaveCount(2);
    expect(await storedNews(page, refs.feed[0])).toHaveLength(5);
    await undoButton(page).click();
    await expect(rowsOf(page)).toHaveCount(7);
  });

  test.describe('in one of two tabs', () => {
    test.use({ persistGm: false, sharedGm: true });

    /** The entries of "Mark all" that a tab finds waiting in storage. */
    const waiting = (source: Page) =>
      source.evaluate((key) => {
        const { __fakeGm: gm } = window as unknown as {
          __fakeGm: { dump(): Record<string, string> };
        };
        return JSON.parse(gm.dump()[key] ?? '{"entries":[]}').entries.length;
      }, 'bluesky_navigator_pending_clears');

    for (const saves of [true, false]) {
      const how = saves ? '' : ', also if nothing it saves then arrives';
      test(`it is stored when the tab closes${how}`, async ({ page, fake, browserName }) => {
        const other = await fake.openTab('/notifications');
        await page.bringToFront();
        await openPanel(page);
        await press(page, 'x');
        await expect(rowsOf(page)).toHaveCount(2);
        await expect.poll(() => waiting(other)).toBe(1);
        expect(await storedNews(other, refs.feed[0])).toHaveLength(5);
        if (!saves) {
          await page.evaluate(() =>
            window.addEventListener('pagehide', (event) => event.stopImmediatePropagation(), true)
          );
        }
        await page.close({ runBeforeUnload: true });
        await expect.poll(() => page.isClosed()).toBe(true);
        // Firefox can lose what a page saves as it closes; its own test is the next one
        if (saves && browserName === 'chromium') {
          await expect.poll(() => storedNews(other, refs.feed[0])).toEqual([]);
        }
        // The other tab looks once a minute, and when the reader comes to it
        await other.clock.fastForward(2 * MINUTE);
        await expect.poll(() => storedNews(other, refs.feed[0])).toEqual([]);
        await expect.poll(() => waiting(other)).toBe(0);
        expect(await storedNews(other, refs.feed[1])).toHaveLength(2);
        await other.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await expect(summary(other)).toContainText('2 new');
      });
    }

    test('it is stored as the page is left, before it is due', async ({ page, fake }) => {
      const other = await fake.openTab('/notifications');
      await page.bringToFront();
      await openPanel(page);
      await press(page, 'x');
      await expect(rowsOf(page)).toHaveCount(2);
      expect(await storedNews(other, refs.feed[0])).toHaveLength(5);
      const before = await other.evaluate(() => Date.now());
      await page.goto('https://bsky.app/settings');
      await expect.poll(() => storedNews(other, refs.feed[0])).toEqual([]);
      expect((await other.evaluate(() => Date.now())) - before).toBeLessThan(15 * SECOND);
      expect(await waiting(other)).toBe(1);
    });

    test('Undo pressed after another tab has stored it says so', async ({ page, fake }) => {
      const other = await fake.openTab('/notifications');
      await page.bringToFront();
      await openPanel(page);
      await press(page, 'x');
      await toastText(page).hover();
      // As if this tab had been frozen for longer than it can hold the others back
      await expect.poll(() => waiting(other)).toBe(1);
      await other.evaluate((key) => {
        const { __fakeGm: gm, GM_setValue: setValue } = window as unknown as {
          __fakeGm: { dump(): Record<string, string> };
          GM_setValue(name: string, value: string): void;
        };
        const stored = JSON.parse(gm.dump()[key]);
        stored.entries[0].dueAt = 0;
        setValue(key, JSON.stringify(stored));
        document.dispatchEvent(new Event('visibilitychange'));
      }, 'bluesky_navigator_pending_clears');
      await expect.poll(() => storedNews(page, refs.feed[0])).toEqual([]);
      await undoButton(page).click();
      await expect(toastText(page)).toHaveText('Already cleared');
      await expect(undoButton(page)).toHaveCount(0);
      await expect(rowsOf(page)).toHaveCount(2);
      await expect(summary(page)).toHaveText('2 new');
    });

    test('Undo works while its message waits, whatever the other tab does', async ({
      page,
      fake,
    }) => {
      const other = await fake.openTab('/notifications');
      await page.bringToFront();
      await openPanel(page);
      await press(page, 'x');
      await toastText(page).hover();
      for (let i = 0; i < 5; i++) await other.clock.fastForward(MINUTE);
      await expect.poll(() => waiting(other)).toBe(1);
      expect(await storedNews(other, refs.feed[0])).toHaveLength(5);
      await undoButton(page).click();
      await expect(rowsOf(page)).toHaveCount(7);
      await expect.poll(() => waiting(other)).toBe(0);
      await other.clock.fastForward(5 * MINUTE);
      expect(await storedNews(other, refs.feed[0])).toHaveLength(5);
    });
  });

  test.describe('with topics too', () => {
    test.use({ gmValues: { ...watches(FIRST, SECOND_THREAD), ...TOPICS } });

    test('at the top it clears every group, and Undo brings all back in order', async ({
      page,
      fake,
    }) => {
      await openPanel(page);
      const order = [
        /^🧵 Thread by/,
        /^🧵 Thread by/,
        'Topic: Kerch Bridge attack',
        /^2 new trending/,
      ];
      await expect(headings(page)).toHaveText(order);
      await expect(summary(page)).toHaveText('9 new');
      await markAll(panelOf(page).locator('.bsky-nav-bar-top')).click();
      await expect(panelOf(page)).toHaveText(/^\s*Nothing new\s*$/, { useInnerText: true });
      await expect(panelOf(page)).toBeFocused();
      await expect(toastText(page)).toHaveText('Cleared 9 items');
      await undoButton(page).click();
      await expect(headings(page)).toHaveText(order);
      await expect(summary(page)).toHaveText('9 new');

      await markAll(panelOf(page).locator('.bsky-nav-bar-top')).click();
      await expect(headings(page)).toHaveCount(0);
      await page.clock.fastForward(11 * SECOND);
      await expect(toastText(page)).toHaveCount(0);
      const gm = await fake.gm();
      const { posts } = JSON.parse(gm[TOPICS_KEY] as string).topics.bridge;
      expect(posts.map((post: { seenAt: string | null }) => Boolean(post.seenAt))).toEqual([
        true,
        true,
      ]);
      expect(JSON.parse(gm[ANNOUNCED_KEY] as string).topics).toEqual([]);
      expect(await storedNews(page, refs.feed[0])).toEqual([]);
      expect(await storedNews(page, refs.feed[1])).toEqual([]);
      await page.reload();
      await ready(page);
      await expect(panelOf(page)).toHaveText(/^\s*Nothing new\s*$/, { useInnerText: true });
    });
  });
});

test.describe('while the panel is open', () => {
  test.use({ gmValues: watches(MANY, FIRST) });

  test('a new reply is added at the end of its group, and no row moves', async ({ page, fake }) => {
    await openPanel(page);
    const current = row(page, 'Many 4,');
    await mainOf(current).focus();
    await press(page, 'j');
    await press(page, 'k');
    await expect(mainOf(current)).toBeFocused();
    const before = await topOf(current);
    const scrolled = () =>
      panelOf(page)
        .locator('.bsky-nav-bar-list')
        .evaluate((el) => el.scrollTop);
    expect(await scrolled()).toBeGreaterThan(0);

    fake.world.addPost({
      author: 'orla.test',
      createdAt: new Date(NOW_MS + 2 * MINUTE).toISOString(),
      text: 'A late reply.',
      replyTo: refs.feed[0],
      timeline: false,
    });
    await page.clock.fastForward(4 * MINUTE);
    // Two of the 31 were read on the way
    await expect(summary(page)).toHaveText('29 new');
    // Above the current row, so the list scrolls along with it
    await expect(snippets(page).nth(5)).toHaveText('A late reply.');
    await expect(mainOf(current)).toBeFocused();
    expect(await topOf(current)).toBeCloseTo(before, 0);
  });

  test.describe('and short', () => {
    test.use({ gmValues: watches(FIRST) });

    test('its rows stay where they are, as elements too, and the times go on', async ({
      page,
      fake,
    }) => {
      await openPanel(page);
      await press(page, 'j');
      const current = row(page, 'First 1');
      const before = await topOf(current);
      const element = await current.elementHandle();
      await expect(current.locator('.bsky-nav-bar-time')).toHaveText('5m');
      await page.clock.fastForward(MINUTE);
      await expect(current.locator('.bsky-nav-bar-time')).toHaveText('6m');
      fake.world.addPost({
        author: 'orla.test',
        createdAt: new Date(NOW_MS + 2 * MINUTE).toISOString(),
        text: 'A late reply.',
        replyTo: refs.feed[0],
        timeline: false,
      });
      await page.clock.fastForward(4 * MINUTE);
      await expect(snippets(page)).toHaveText([...named('First', 1, 2, 3, 4, 5), 'A late reply.']);
      expect(await topOf(current)).toBeCloseTo(before, 0);
      await expect(mainOf(current)).toBeFocused();
      expect(await element!.evaluate((el) => el.isConnected)).toBe(true);
      await press(page, 'End');
      await expect(row(page, 'A late reply.')).toBeInViewport({ ratio: 0.95 });
    });

    for (const where of ['neither', 'focus', 'pointer'] as const) {
      const grows = where === 'neither';
      const title = grows
        ? 'without the reader in it, it grows'
        : `with the ${where} in it, it doesn't`;
      test(`${title} as a reply arrives`, async ({ page, fake }) => {
        await openPanel(page);
        if (where !== 'focus') {
          await page.evaluate(() => (document.activeElement as HTMLElement).blur());
        }
        if (where === 'pointer') await panelOf(page).hover();
        else await page.mouse.move(5, 5);
        const height = async () => (await panelOf(page).boundingBox())!.height;
        const before = await height();
        await lateReply(page, fake, refs.feed[0]);
        await expect(row(page, 'A late reply.')).toHaveCount(1);
        if (grows) {
          expect(await height()).toBeGreaterThan(before + 20);
          await expect(row(page, 'A late reply.')).toBeInViewport({ ratio: 0.95 });
        } else {
          expect(await height()).toBeCloseTo(before, 0);
        }
      });
    }

    test('emptied from outside with the focus on its top button, it keeps the keys', async ({
      page,
    }) => {
      await openPanel(page);
      await panelOf(page).getByRole('button', { name: 'Mark all: everything' }).focus();
      const removedAt = new Date(NOW_MS + MINUTE).toISOString();
      await changeWatch(page, refs.feed[0], { removedAt });
      await expect(panelOf(page)).toHaveText(/^\s*Nothing new\s*$/, { useInnerText: true });
      await expect(panelOf(page)).toBeFocused();
      await press(page, 'j');
      await drawn(page);
      expect(await selectedNumber(new FeedPage(page))()).toBe(1);
    });

    test('a reply read on the page is dimmed where it is, and not counted', async ({ page }) => {
      await openPanel(page);
      const [first, ...others] = FIRST.unseen;
      const unseen = [{ ...first, readAt: new Date(NOW_MS + SECOND).toISOString() }, ...others];
      await changeWatch(page, refs.feed[0], { unseen });
      await expect(row(page, 'First 1')).toHaveClass(/bsky-nav-bar-read/);
      await expect(row(page, 'First 1').locator('.sr-only')).toHaveText('Read');
      await expect(mainOf(heading(page, 'Thread by'))).toBeFocused();
      await expect(snippets(page)).toHaveText(named('First', 1, 2, 3, 4, 5));
      await expect(summary(page)).toHaveText('4 new');
      await expect(heading(page, 'Thread by')).toContainText('4 new replies');
    });
  });
});

test.describe('topics', () => {
  test.use({ gmValues: { ...watches(FIRST), ...TOPICS } });

  test('Enter opens and closes a topic, x removes one of its posts', async ({ page, fake }) => {
    await openPanel(page);
    // A topic and the trending line count as one each
    await expect(summary(page)).toHaveText('7 new');
    const topic = heading(page, 'Topic: Kerch Bridge attack');
    await expect(topic).toContainText('2 new posts');
    await expect(row(page, 'Bridge')).toHaveCount(0);
    await mainOf(topic).focus();
    await press(page, 'Enter');
    await expect(mainOf(topic)).toHaveAttribute('aria-expanded', 'true');
    await expect(row(page, 'Bridge')).toHaveCount(2);
    await expect(mainOf(topic)).toBeFocused();
    await press(page, 'Enter');
    await expect(row(page, 'Bridge')).toHaveCount(0);
    await mainOf(topic).click();
    await press(page, 'j');
    await expect(mainOf(row(page, 'Bridge 1'))).toBeFocused();
    const seen = async () => {
      const { posts } = JSON.parse((await fake.gm())[TOPICS_KEY] as string).topics.bridge;
      return posts.map((post: { seenAt: string | null }) => Boolean(post.seenAt));
    };
    await expect(topic).toContainText('1 new post');
    expect(await seen()).toEqual([true, false]);
    await press(page, 'x');
    await expect(row(page, 'Bridge')).toHaveCount(1);
    // On to the other one, which isn't read before j
    await expect(mainOf(row(page, 'Bridge 2'))).toBeFocused();
    await drawn(page);
    await expect(topic).toContainText('1 new post');
    expect(await seen()).toEqual([true, false]);
    await press(page, 'j');
    await expect(topic).not.toContainText('new post');
    await expect.poll(seen).toEqual([true, true]);
    await expect(summary(page)).toHaveText('6 new');
  });

  test('Enter held down on the trending line does nothing on the page it opens', async ({
    page,
  }) => {
    await openPanel(page);
    await mainOf(heading(page, '2 new trending topics')).focus();
    const onPage = await keysOnPage(page);
    for (let i = 0; i < 4; i++) await page.keyboard.down('Enter');
    await expect(page).toHaveURL(/\/notifications#watched$/);
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    expect(await onPage()).toEqual([]);
    await expect(page).toHaveURL(/\/notifications#watched$/);
  });

  test('the trending line opens the trending list and closes the panel', async ({ page }) => {
    await openPanel(page);
    await mainOf(heading(page, '2 new trending topics')).focus();
    await expect(row(page, 'Comet')).toBeVisible();
    await press(page, 'Enter');
    await expect(page).toHaveURL(/\/notifications#watched$/);
    await expect(page.locator(`${WATCHED_PANEL} [data-topic-section="trending"]`)).toBeInViewport();
    await expect(panelOf(page)).toBeHidden();
    // It has been seen now
    await expect(summary(page)).toContainText('6 new');
  });

  for (const [name, off, left] of [
    ['topics', { trendingTopics: false }, [/^🧵 Thread by/]],
    ['watched threads', { watchThreads: false }, ['Topic: Kerch Bridge attack', /^2 new trending/]],
  ] as const) {
    test.describe(`with ${name} turned off`, () => {
      test.use({ settings: { hoverToFocus: false, topicAlerts: true, ...off } });

      test('the panel leaves them out', async ({ page }) => {
        await openPanel(page);
        await expect(headings(page)).toHaveText([...left]);
      });
    });
  }
});

test.describe('the muted-topics button in the bar', () => {
  test.use({
    world: worldBuilder()
      .withAccounts()
      .withFeed(5)
      .withTrends([{ id: 'bridge', name: 'Kerch Bridge attack', category: 'politics', posts: 0 }])
      .withEdit((w: World, made: object) => {
        w.topicFeeds.get('bridge')!.push(feedOf(made)[2]);
      }),
    gmValues: {
      bluesky_navigator_topic_mutes: JSON.stringify({
        version: 1,
        mutes: {
          bridge: {
            topicId: 'bridge',
            name: 'Kerch Bridge attack',
            description: '',
            category: '',
            mutedAt: FAKE_NOW,
            updatedAt: FAKE_NOW,
            removedAt: null,
            clearedAt: null,
            lastActiveAt: null,
          },
        },
      }),
    },
  });

  test("doesn't open the panel", async ({ page }) => {
    const button = page.locator(`${BAR} .bsky-nav-muted-count`);
    await expect
      .poll(
        async () => {
          await page.clock.fastForward(SECOND);
          return button.isVisible();
        },
        { timeout: 30_000, intervals: [100] }
      )
      .toBe(true);
    const pressed = await button.getAttribute('aria-pressed');
    await button.click();
    await expect(button).not.toHaveAttribute('aria-pressed', pressed!);
    await expect(panelOf(page)).toBeHidden();
  });
});
