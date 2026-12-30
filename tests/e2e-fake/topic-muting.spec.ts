/**
 * Posts in muted topics on Home, against the fake Bluesky: which are hidden, when, the count in the
 * status bar that shows them, and that they stay hidden whatever redraws or refilters the feed.
 *
 * The mutes are seeded in the script's storage. A muted topic's feed is read soon after the page
 * loads, and again about every 30 minutes; `shows` moves the clock along until that has
 * happened, so no test depends on how long it takes. That a post on the screen was left alone
 * is proved by one below the screen that the same read hides.
 */

import type { Locator, Page } from '@playwright/test';
import { FAKE_NOW, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';
import { selectedNumber } from './helpers';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Past the time after which a muted topic is read again. */
const REREAD = 31 * MINUTE;

const MUTES_KEY = 'bluesky_navigator_topic_mutes';
const TOPICS_KEY = 'bluesky_navigator_topic_watches';
const WATCHES_KEY = 'bluesky_navigator_watches';
const STATE_KEY = 'bluesky_state';

const ITEM = '[data-testid^="feedItem-by-"]';
const THREAD_ITEM = '[data-testid^="postThreadItem-by-"]';
const TIME = 'a[data-tooltip*=" at "]';
const BADGE = '.bsky-nav-topic-badge';
const LINE = '.bsky-nav-muted-line';
const COUNT = '.bsky-nav-muted-count';
const ALL_MUTED = 'Every post here is in a muted topic.';

const BRIDGE = 'Kerch Bridge attack';
const BAKE_OFF = 'Bake off final';
const STORY = 'https://news.example.test/2026/bridge-attack-explained';
const CARD = { type: 'external', uri: STORY, title: 'The attack explained', description: 'News.' };
const OFF = { topicBadges: false, hoverToFocus: false };
const SIGNED_OUT = { ...OFF, atprotoIdentifier: '', atprotoPassword: '' };

type Edit = Parameters<ReturnType<typeof worldBuilder>['withEdit']>[0];
type World = Parameters<Edit>[0];
type Refs = Parameters<Edit>[1] & Record<string, string>;

/**
 * `count` feed posts, "(post 1)" the newest. The bridge topic lists `listed` of them, and a post
 * that isn't on Home, `refs.opening`.
 */
const base = (count: number, listed: number[] = []) =>
  worldBuilder()
    .withAccounts(4)
    .withFeed(count)
    .withTrends([
      { id: 'bridge', name: BRIDGE },
      { id: 'bakeoff', name: BAKE_OFF },
    ])
    .withEdit((world, refs) => {
      const opening = post(world, 'orla', 400, 'opening', { timeline: false });
      world.topicFeeds.set('bridge', [...listed.map((n) => refs.feed[n - 1]), opening]);
      return { opening };
    });

/** A post whose text names it, for `shown`. */
function post(world: World, author: string, minutesAgo: number, name: string, more = {}) {
  const text = `Something to say. (post ${name})`;
  return world.addPost({ author: `${author}.test`, minutesAgo, text, ...more });
}

const quoteOf = (uri: string) => ({ embed: { type: 'quote', uri } });
const list = (world: World, ...uris: string[]) => world.topicFeeds.get('bridge')!.push(...uris);
const rkeyOf = (uri: string) => uri.split('/').pop()!;

const muteOf = (topicId: string, name: string, removedAt: string | null = null) => ({
  topicId,
  name,
  description: '',
  category: '',
  mutedAt: FAKE_NOW,
  updatedAt: removedAt ?? FAKE_NOW,
  removedAt,
  clearedAt: removedAt,
  lastActiveAt: null,
});
const mutesValue = (...mutes: ReturnType<typeof muteOf>[]) =>
  JSON.stringify({
    version: 1,
    mutes: Object.fromEntries(mutes.map((mute) => [mute.topicId, mute])),
  });
const MUTED = { [MUTES_KEY]: mutesValue(muteOf('bridge', BRIDGE)) };

/** The script's saved state, with these posts read. */
const state = (read: string[], extra: Record<string, unknown> = {}) => ({
  [STATE_KEY]: JSON.stringify({
    seen: Object.fromEntries(read.map((uri) => [rkeyOf(uri), '2026-06-01T15:00:00.000Z'])),
    lastUpdated: '2026-06-01T15:00:00.000Z',
    ...extra,
  }),
});

/** The names of the posts a reader can see in the feed, in order. */
const shown = (page: Page, itemSelector = ITEM) =>
  page.locator(itemSelector).evaluateAll((els) =>
    (els as HTMLElement[])
      .filter((el) => el.offsetHeight > 0 && getComputedStyle(el).opacity !== '0')
      .filter((el) => !el.parentElement!.closest('.item'))
      .map((el) => {
        const text = el.querySelector('[data-testid="postText"]')?.textContent ?? '';
        return text.match(/\((?:post )?([^()]+)\)/)?.[1];
      })
  );

/** Move the clock along until these are the posts shown. */
const shows = (page: Page, names: string[]) =>
  expect
    .poll(
      async () => {
        await page.clock.fastForward(SECOND);
        return shown(page);
      },
      { timeout: 30_000, intervals: [100] }
    )
    .toEqual(names);

const numbers = (from: number, to: number, ...without: number[]) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i)
    .filter((n) => !without.includes(n))
    .map(String);

/** Let the script's short timers run: loads, lookups' delays and change events. */
async function runTimers(page: Page) {
  for (let i = 0; i < 3; i++) {
    await page.clock.fastForward(6 * SECOND);
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    );
  }
}

const itemOf = (page: Page, name: string | number) =>
  page.locator(ITEM).filter({ hasText: `(post ${name})` });
const countOf = (page: Page) => page.locator(COUNT);
const lineOf = (item: Locator) => item.locator(LINE);
const selectedItem = (page: Page) => page.locator('.item-selection-active');
const seenIds = async (fake: Fake) =>
  Object.keys(JSON.parse(((await fake.gm())[STATE_KEY] as string) ?? '{}').seen ?? {});
const topOf = async (item: Locator) => (await item.boundingBox())!.y;

/** Select a post by its number with j, from the one selected now. */
async function selectPost(page: Page, n: number) {
  const feed = new FeedPage(page);
  await expect(async () => {
    if ((await selectedNumber(feed)()) !== n) await feed.pressKey('j');
    expect(await selectedNumber(feed)()).toBe(n);
  }).toPass({ timeout: 20_000, intervals: [50] });
}

/** Filter the feed by a text. */
async function filterBy(page: Page, text: string) {
  await new FeedPage(page).pressKey('/');
  await page.locator('#bsky-navigator-search').fill(text);
  await page.keyboard.press('Enter');
}

/** Store the mutes as another tab would; this one looks once a minute. */
async function storeMutes(page: Page, value: string) {
  await page.evaluate(
    ([key, json]) => localStorage.setItem(`__fakeGm:${key}`, JSON.stringify(json)),
    [MUTES_KEY, value]
  );
  await page.clock.fastForward(MINUTE + SECOND);
}

/** How many changes to the page the script makes while nothing happens. */
async function changesWhileIdle(page: Page) {
  await page.evaluate(() => {
    const count = { changes: 0 };
    (window as unknown as { __count: typeof count }).__count = count;
    new MutationObserver((records) => (count.changes += records.length)).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class', 'href'],
    });
  });
  await runTimers(page);
  return page.evaluate(
    () => (window as unknown as { __count: { changes: number } }).__count.changes
  );
}

/** Have Bluesky redraw a post's time, and wait until the script has looked at it. */
async function redraw(page: Page, n: number) {
  await itemOf(page, n)
    .locator(TIME)
    .first()
    .evaluate((el) => el.setAttribute('href', el.getAttribute('href')!));
  await runTimers(page);
}

/**
 * Signed out, the user is whoever the navigation links to. The links to another account's profile
 * make its posts the user's own, which are never muted, without any wait.
 */
const SIGN_IN_AS = `(handle) => {
  const links = document.querySelectorAll('nav[role="navigation"] a[href^="/profile/"]');
  links.forEach((link) => link.setAttribute('href', '/profile/' + handle));
  document.dispatchEvent(new CustomEvent('bsky-nav-tags-changed'));
}`;

test.use({ settings: OFF, gmValues: MUTED });

test.describe('which posts are hidden', () => {
  test.describe('by each reason', () => {
    test.use({
      world: base(4, [2]).withEdit((world, refs) => {
        const { opening } = refs as Refs;
        const shared = ['tobias', 'pellmill', 'sunita'].map((author) =>
          post(world, author, 390, `shared by ${author}`, { embed: CARD, timeline: false })
        );
        list(world, ...shared);
        post(world, 'sunita', 9, 'quote', quoteOf(opening));
        post(world, 'pellmill', 7, 'link', { embed: CARD });
        // Reposted, so that it is an item of its own and not in a group with the listed post
        const reply = post(world, 'tobias', 300, 'answer', { replyTo: opening, timeline: false });
        world.addRepost({ uri: reply, by: 'sunita.test', minutesAgo: 3 });
        const start = post(world, 'orla', 320, 'start', { timeline: false, ...quoteOf(opening) });
        const more = post(world, 'orla', 300, 'more', { replyTo: start, timeline: false });
        world.addRepost({ uri: more, by: 'sunita.test', minutesAgo: 4 });
      }),
    });

    test('listed, thread, quote, link and continued thread', async ({ page }) => {
      await shows(page, ['1', '3', '4']);
      await expect(countOf(page)).toHaveText('5 in muted topics');
      await countOf(page).click();
      const reasons = {
        2: 'Listed in this topic',
        answer: 'Reply in a listed thread',
        quote: 'Quotes a listed post',
        link: 'Shares a link with the topic',
        more: 'Continues a tagged thread',
      };
      for (const [name, reason] of Object.entries(reasons)) {
        const line = lineOf(itemOf(page, name));
        await expect(line).toHaveText(`Muted: ${BRIDGE}`);
        await expect(line).toHaveAttribute(
          'title',
          `${BRIDGE}\nPeople are talking about ${BRIDGE}.\n${reason}`
        );
      }
      await expect(page.locator(LINE)).toHaveCount(5);
    });
  });

  test.describe('with a repost', () => {
    test.use({ world: base(4, [3]).withRepost(2, 'sunita.test') });

    test('the reposted post counts', async ({ page }) => {
      await expect(itemOf(page, 3).filter({ hasText: /Reposted by/i })).toHaveCount(1);
      await shows(page, ['1', '2', '4']);
      await expect(countOf(page)).toHaveText('1 in muted topics');
    });
  });

  test.describe('never', () => {
    const watch = (uri: string, known: string[] = []) => ({
      postId: rkeyOf(uri),
      uri,
      url: `/profile/${uri.split('/')[2]}/post/${rkeyOf(uri)}`,
      authorDid: uri.split('/')[2],
      authorHandle: null,
      snippet: '',
      watchedAt: FAKE_NOW,
      updatedAt: FAKE_NOW,
      lastActivityAt: FAKE_NOW,
      removedAt: null,
      baselined: true,
      known,
      knownBefore: null,
      unseen: [],
    });
    const watches = (...records: ReturnType<typeof watch>[]) => ({
      [WATCHES_KEY]: JSON.stringify({
        version: 1,
        watches: Object.fromEntries(records.map((record) => [record.postId, record])),
      }),
    });

    test.describe("the user's own", () => {
      const world = base(3, [2]).withEdit((built, refs) => {
        const { opening } = refs as Refs;
        post(built, 'demo', 5, 'own', quoteOf(opening));
        post(built, 'orla', 6, 'other', quoteOf(opening));
      });
      for (const [name, settings] of [
        ['with a login', OFF],
        ['without one', SIGNED_OUT],
      ] as const) {
        test.describe(name, () => {
          test.use({ world, settings });

          test('stay', async ({ page }) => {
            await shows(page, ['own', '1', '3']);
          });
        });
      }
    });

    test.describe('a watched post, or one in a watched thread', () => {
      const world = base(4, [2, 3]).withEdit((built, refs) => {
        const { opening } = refs as Refs;
        // The thread's first post isn't on Home, and the reply says nothing about it but its URI
        const start = post(built, 'orla', 350, 'start', { timeline: false });
        const answer = post(built, 'sunita', 340, 'answer', {
          replyTo: start,
          timeline: false,
          ...quoteOf(opening),
        });
        built.addRepost({ uri: answer, by: 'pellmill.test', minutesAgo: 5 });
        // A listed one isn't looked up: only the watch knows that it is a reply
        const other = post(built, 'orla', 350, 'other', { timeline: false });
        const listed = post(built, 'tobias', 340, 'listed', { replyTo: other, timeline: false });
        built.addRepost({ uri: listed, by: 'pellmill.test', minutesAgo: 7 });
        list(built, listed);
        return { start, other, listed };
      });
      const refs = world.refs() as unknown as Refs & { feed: string[] };
      const records = [watch(refs.feed[1]), watch(refs.start), watch(refs.other, [refs.listed])];
      test.use({ world, gmValues: { ...MUTED, ...watches(...records) } });

      test('stay', async ({ page }) => {
        await shows(page, ['answer', 'listed', '1', '2', '4']);
      });
    });

    test.describe('in a watched topic too', () => {
      const topic = {
        topicId: 'bakeoff',
        name: BAKE_OFF,
        description: '',
        category: '',
        url: '/profile/trending.test/feed/bakeoff',
        watchedAt: FAKE_NOW,
        updatedAt: FAKE_NOW,
        removedAt: null,
        baselined: false,
        posts: [],
      };
      test.use({
        world: base(4, [2, 3]).withEdit((world, refs) => {
          world.topicFeeds.set('bakeoff', [refs.feed[1]]);
        }),
        gmValues: {
          ...MUTED,
          [TOPICS_KEY]: JSON.stringify({ version: 1, topics: { bakeoff: topic } }),
        },
      });

      test('stay', async ({ page }) => {
        await shows(page, ['1', '2', '4']);
      });
    });
  });

  test.describe('in a group', () => {
    /** A listed post, a reply to it and a reply to that, which Bluesky shows as one group. */
    const group = (last: string) =>
      base(3).withEdit((world) => {
        const first = post(world, 'orla', 20, 'A');
        const second = post(world, 'tobias', 15, 'B', { replyTo: first });
        post(world, last, 5, 'C', { replyTo: second });
        list(world, first);
      });

    test.describe('all by others', () => {
      test.use({ world: group('sunita') });

      test('all go', async ({ page }) => {
        await expect(itemOf(page, 'C')).toHaveCount(1);
        await shows(page, ['1', '2', '3']);
        await expect(countOf(page)).toHaveText('3 in muted topics');
      });

      test.describe('the first one read, with hide-read on', () => {
        test.use({
          world: group('sunita').withEdit((world, refs) => {
            const first = world.topicFeeds.get('bridge')!.at(-1)!;
            return { ...refs, first };
          }),
        });
        const read = group('sunita').withEdit((world) => ({
          first: world.topicFeeds.get('bridge')!.at(-1)!,
        }));
        const { first } = read.refs() as unknown as Refs;
        test.use({
          world: read,
          gmValues: { ...MUTED, ...state([first], { feedHideRead: true }) },
        });

        test('all go, and the count leaves the read one out', async ({ page }) => {
          await shows(page, ['1', '2', '3']);
          await expect(countOf(page)).toHaveText('2 in muted topics');
        });
      });
    });

    test.describe("with one of the user's own", () => {
      test.use({
        world: group('demo').withEdit((world, refs) => {
          list(world, refs.feed[1]);
        }),
      });

      test('all stay', async ({ page }) => {
        await shows(page, ['A', 'B', 'C', '1', '3']);
      });
    });

    test.describe('with one in a watched topic too', () => {
      const topic = {
        topicId: 'bakeoff',
        name: BAKE_OFF,
        description: '',
        category: '',
        url: '/profile/trending.test/feed/bakeoff',
        watchedAt: FAKE_NOW,
        updatedAt: FAKE_NOW,
        removedAt: null,
        baselined: false,
        posts: [],
      };
      test.use({
        world: group('sunita').withEdit((world, refs) => {
          list(world, refs.feed[1]);
          const last = [...world.posts.values()].find(({ text }) => text.includes('(post C)'))!;
          world.topicFeeds.set('bakeoff', [last.uri]);
        }),
        gmValues: {
          ...MUTED,
          [TOPICS_KEY]: JSON.stringify({ version: 1, topics: { bakeoff: topic } }),
        },
      });

      test('all stay', async ({ page }) => {
        await shows(page, ['A', 'B', 'C', '1', '3']);
        await expect(countOf(page)).toHaveText('1 in muted topics');
      });
    });

    test.describe('when only a later post matches', () => {
      test.use({
        world: base(3).withEdit((world, refs) => {
          const { opening } = refs as Refs;
          const first = post(world, 'orla', 20, 'A');
          const second = post(world, 'tobias', 15, 'B', { replyTo: first, ...quoteOf(opening) });
          post(world, 'sunita', 5, 'C', { replyTo: second });
          // Above the group, so that hiding it moves the group up
          post(world, 'pellmill', 3, 'top', quoteOf(opening));
        }),
        settings: { ...OFF, showReplyContext: true },
      });

      // Also covers reply context, which shows the post above an unread reply
      test('that one goes alone, j and k step over it, and it comes back in its place', async ({
        page,
      }) => {
        await shows(page, ['A', 'C', '1', '2', '3']);
        const feed = new FeedPage(page);
        await expect(selectedItem(page)).toContainText('(post A)');
        await feed.pressKey('j');
        await expect(selectedItem(page)).toContainText('(post C)');
        await feed.pressKey('k');
        await expect(selectedItem(page)).toContainText('(post A)');

        // Loads number the posts anew, with B hidden
        await feed.pressKey(',');
        await runTimers(page);
        await feed.pressKey(',');
        await runTimers(page);
        expect(await shown(page)).toEqual(['A', 'C', '1', '2', '3']);
        await countOf(page).click();
        await feed.pressKey(',');
        await shows(page, ['top', 'A', 'B', 'C', '1', '2', '3']);
      });
    });

    test.describe('when the last one matches and the first starts a thread to unroll', () => {
      test.use({
        world: base(3).withEdit((world, refs) => {
          const { opening } = refs as Refs;
          const first = post(world, 'orla', 20, 'A');
          post(world, 'orla', 18, 'A2', { replyTo: first, timeline: false });
          post(world, 'tobias', 5, 'B', { replyTo: first, ...quoteOf(opening) });
        }),
        settings: { ...OFF, unrollThreads: true },
      });

      test("the post after the group isn't taken for a part of it", async ({ page }) => {
        await shows(page, ['A', '1', '2', '3']);
        const feed = new FeedPage(page);
        await feed.pressKey(',');
        await runTimers(page);
        await expect(new ThreadPage(page).unrolledPosts).toHaveCount(1);
        expect(await shown(page)).toEqual(['A', '1', '2', '3']);
        await feed.pressKey('j');
        await expect.poll(selectedNumber(feed)).toBe(1);
      });
    });
  });

  test.describe('in an unrolled thread', () => {
    const thread = (listed: number) =>
      worldBuilder()
        .withAccounts(4)
        .withFeed(3)
        .withSelfThread({ length: 3 })
        .withTrends([{ id: 'bridge', name: BRIDGE }])
        .withEdit((world, refs) => {
          list(world, refs.selfThread[listed], refs.feed[1]);
        });
    const UNROLL = { ...OFF, unrollThreads: true };

    test.describe('whose later post matches', () => {
      test.use({ world: thread(1), settings: UNROLL });

      test('nothing of it goes', async ({ page }) => {
        const { unrolledPosts } = new ThreadPage(page);
        await expect(unrolledPosts).toHaveCount(2);
        await shows(page, ['1/3', '1', '3']);
        await new FeedPage(page).pressKey(',');
        await runTimers(page);
        await shows(page, ['1/3', '1', '3']);
        await expect(unrolledPosts.filter({ visible: true })).toHaveCount(2);
        await expect(countOf(page)).toHaveText('1 in muted topics');
      });
    });

    test.describe('whose first post matches', () => {
      test.use({ world: thread(0), settings: UNROLL });

      test('all of it goes, and counts once', async ({ page }) => {
        await shows(page, ['1', '3']);
        await expect(countOf(page)).toHaveText('2 in muted topics');
        await runTimers(page);
        expect(await shown(page)).toEqual(['1', '3']);
        await countOf(page).click();
        await shows(page, ['1/3', '1', '2', '3']);
      });
    });
  });
});

test.describe('the feed without them', () => {
  const world = base(8, [2, 5]);
  test.use({ world });
  const LEFT = numbers(1, 8, 2, 5);

  test('j, k, the counts and the feed map skip them', async ({ page }) => {
    await shows(page, LEFT);
    const feed = new FeedPage(page);
    for (const n of [3, 4, 6]) {
      await feed.pressKey('j');
      await expect.poll(selectedNumber(feed)).toBe(n);
    }
    await feed.pressKey('k');
    await expect.poll(selectedNumber(feed)).toBe(4);
    await expect(page.locator('#itemCountStats')).toHaveText(/^\s*3\/6 \(\s*\d+ new\)\s*$/);
    await expect(
      page
        .locator('#bsky-navigator-toolbar, #bsky-navigator-global-statusbar')
        .locator('.feed-map-segment')
    ).toHaveCount(6);
  });

  test('muting marks nothing read, and revealed posts are ordinary ones', async ({
    page,
    fake,
  }) => {
    await shows(page, LEFT);
    expect(await seenIds(fake)).toEqual([]);
    await countOf(page).click();
    await shows(page, numbers(1, 8));
    await expect(itemOf(page, 2)).toHaveClass(/item-unread/);
    const feed = new FeedPage(page);
    await feed.pressKey('j');
    await expect.poll(selectedNumber(feed)).toBe(2);
    await expect(page.locator('#itemCountStats')).toContainText('2/8');
    expect(await seenIds(fake)).not.toContain(rkeyOf(fake.refs.feed[4]));
  });

  test('the count is in the status bar on Home only', async ({ page }) => {
    await shows(page, LEFT);
    const bar = page.locator('#bsky-navigator-global-statusbar');
    await expect(bar.locator(COUNT)).toBeVisible();
    await page.locator('nav a[href="/notifications"]').first().click();
    await expect(bar).toContainText('Notifications');
    await expect(countOf(page)).toHaveCount(0);
    await page.locator('nav a[href="/"]').first().click();
    await expect(bar.locator(COUNT)).toHaveText('2 in muted topics');
  });

  test('the count shows them under their line, and hides them again', async ({ page }) => {
    await shows(page, LEFT);
    const count = countOf(page);
    await expect(count).toHaveText('2 in muted topics');
    await expect(count).toHaveAttribute('aria-pressed', 'false');
    await count.click();
    await shows(page, numbers(1, 8));
    await expect(count).toHaveAttribute('aria-pressed', 'true');
    await expect(count).toHaveText('2 in muted topics');
    await expect(page.locator(LINE)).toHaveCount(2);
    const line = (await lineOf(itemOf(page, 2)).boundingBox())!;
    const name = (await itemOf(page, 2).locator(TIME).boundingBox())!;
    expect(line.y + line.height).toBeLessThanOrEqual(name.y);
    // The press reached no post and no shortcut
    await expect(page).toHaveURL('https://bsky.app/');
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);

    await count.click();
    await shows(page, LEFT);
    await expect(page.locator(LINE)).toHaveCount(0);
  });

  test('the count works with the keyboard, and Enter still opens posts after a click', async ({
    page,
  }) => {
    await shows(page, LEFT);
    await countOf(page).focus();
    await page.keyboard.press('Enter');
    await shows(page, numbers(1, 8));
    await expect(countOf(page)).toBeFocused();
    await page.keyboard.press('Space');
    await shows(page, LEFT);
    await expect(page).toHaveURL('https://bsky.app/');

    await countOf(page).blur();
    await countOf(page).click();
    await shows(page, numbers(1, 8));
    await expect(countOf(page)).not.toBeFocused();
  });

  test.describe('with one also read and hidden for it', () => {
    test.use({ gmValues: { ...MUTED, ...state([world.refs().feed[1]], { feedHideRead: true }) } });

    test("the count leaves it out, and it isn't revealed", async ({ page }) => {
      await shows(page, LEFT);
      await expect(countOf(page)).toHaveText('1 in muted topics');
      await countOf(page).click();
      await shows(page, numbers(1, 8, 2));
    });
  });

  test('the count leaves out what a text filter hides', async ({ page }) => {
    await shows(page, LEFT);
    // Of the muted ones, only post 2 has it
    await filterBy(page, 'quiet');
    await shows(page, []);
    await expect(countOf(page)).toHaveText('1 in muted topics');
    // The filter is applied again and again; that must not bring it back
    await runTimers(page);
    expect(await shown(page)).toEqual([]);
    await countOf(page).click();
    await shows(page, ['2']);
  });

  test('marking a post unread or read again does not bring it back', async ({ page }) => {
    await shows(page, LEFT);
    await countOf(page).click();
    await shows(page, numbers(1, 8));
    await selectPost(page, 2);
    const feed = new FeedPage(page);
    await feed.pressKey('m');
    await runTimers(page);
    await countOf(page).click();
    await shows(page, LEFT);
    await expect.poll(selectedNumber(feed)).toBe(3);
    await feed.pressKey(',');
    await runTimers(page);
    expect(await shown(page)).toEqual(LEFT);
  });

  test('Bluesky redrawing it, or using its elements for another post', async ({ page }) => {
    await shows(page, LEFT);
    // Drawn anew, without the script's classes
    await itemOf(page, 5).evaluate((el) => {
      const copy = el.cloneNode(true) as Element;
      copy.classList.remove('filtered', 'topic-muted', 'item');
      copy.removeAttribute('data-bsky-nav-processed');
      el.replaceWith(copy);
    });
    await runTimers(page);
    expect(await shown(page)).toEqual(LEFT);

    // Its row used for a post in no topic, and that one's row for it
    const swap = (from: number, to: number) =>
      page.evaluate(
        ([itemSelector, time, a, b]) => {
          const find = (n: number) =>
            [...document.querySelectorAll(itemSelector)].find((el) =>
              el.textContent!.includes(`(post ${n})`)
            )!;
          const [one, two] = [find(a), find(b)];
          const parts = (el: Element) => ({
            time: el.querySelector(time)!,
            text: el.querySelector('[data-testid="postText"]')!,
          });
          const [p, q] = [parts(one), parts(two)];
          const [href, text] = [p.time.getAttribute('href')!, p.text.textContent];
          p.time.setAttribute('href', q.time.getAttribute('href')!);
          p.text.textContent = q.text.textContent;
          q.time.setAttribute('href', href);
          q.text.textContent = text;
        },
        [ITEM, TIME, from, to] as const
      );
    await swap(5, 6);
    await shows(page, LEFT);
    await swap(6, 5);
    await shows(page, LEFT);
  });

  for (const topicBadges of [false, true]) {
    test.describe(`with badges ${topicBadges ? 'on' : 'off'}`, () => {
      test.use({ settings: { ...OFF, topicBadges } });

      test('nothing is refiltered or moved over and over', async ({ page }) => {
        await shows(page, LEFT);
        await countOf(page).click();
        await shows(page, numbers(1, 8));
        await expect(page.locator(BADGE)).toHaveCount(topicBadges ? 2 : 0);
        await expect(page.locator(LINE)).toHaveCount(2);
        await runTimers(page);
        expect(await changesWhileIdle(page)).toBe(0);
      });
    });
  }
});

test.describe('on a phone', () => {
  test.use({ world: base(8, [2, 5]), mobile: true });

  test('the count fits beside the position, in one row of the panel', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await shows(page, numbers(1, 8, 2, 5));
    await page.locator('.bsky-nav-bar-toggle').tap();
    await expect(countOf(page)).toBeVisible();
    const box = async (locator: Locator) => (await locator.boundingBox())!;
    const count = await box(countOf(page));
    const position = await box(page.locator('#itemCountStats'));
    expect(count.x).toBeGreaterThan(position.x + position.width - 1);
    expect(count.x + count.width).toBeLessThanOrEqual(375);
    expect(position.y).toBeLessThan(count.y + count.height);
    expect(position.y + position.height).toBeGreaterThan(count.y);
  });
});

test.describe('when posts load or the feed changes', () => {
  const world = base(36, [2, 34]).withCustomFeed({});
  test.use({ world });

  test('they stay revealed when more load, and not after a feed change', async ({ page }) => {
    // The custom feed is the first tab, and the one shown
    await expect(itemOf(page, 1)).toHaveCount(1);
    await shows(page, numbers(1, 30, 2));
    await countOf(page).click();
    await shows(page, numbers(1, 30));
    await new FeedPage(page).pressKey('U');
    await expect(page.locator(ITEM)).toHaveCount(36);
    await shows(page, numbers(1, 36));
    await expect(lineOf(itemOf(page, 34))).toHaveCount(1);
    await expect(countOf(page)).toHaveText('2 in muted topics');

    await page
      .locator('[data-testid="homeScreenFeedTabs"] [role="tab"]')
      .filter({ hasText: 'Following' })
      .click();
    await expect
      .poll(async () => {
        await page.clock.fastForward(SECOND);
        const names = await shown(page);
        return names.length > 0 && !names.includes('2');
      })
      .toBe(true);
    await expect(countOf(page)).toHaveAttribute('aria-pressed', 'false');
  });

  test('one that loads later is never shown', async ({ page }) => {
    await shows(page, numbers(1, 30, 2));
    await page.evaluate((itemSelector) => {
      const seen = new Set<string>();
      (window as unknown as { __seen: Set<string> }).__seen = seen;
      const record = () => {
        for (const el of document.querySelectorAll<HTMLElement>(itemSelector)) {
          if (el.offsetHeight === 0 || getComputedStyle(el).opacity === '0') continue;
          seen.add(el.textContent!.match(/\(post (\d+)\)/)?.[1] ?? '');
        }
        requestAnimationFrame(record);
      };
      requestAnimationFrame(record);
    }, ITEM);
    await new FeedPage(page).pressKey('U');
    await shows(page, numbers(1, 36, 2, 34));
    const seen = await page.evaluate(() => [
      ...(window as unknown as { __seen: Set<string> }).__seen,
    ]);
    expect(seen).toContain('36');
    expect(seen).not.toContain('34');
  });
});

test.describe('a match found while reading', () => {
  const COUNT_ALL = 12;
  test.use({ world: base(COUNT_ALL, [3]) });

  /** Have the topic list posts 1 (on the screen, selected), 2 and 10 (below), and be read again. */
  async function matchWhileReading(page: Page, fake: Fake) {
    await shows(page, numbers(1, COUNT_ALL, 3));
    await page.keyboard.press('Shift');
    await expect(itemOf(page, 2)).toBeInViewport();
    await expect(itemOf(page, 10)).not.toBeInViewport();
    list(fake.world, ...[1, 2, 10].map((n) => fake.refs.feed[n - 1]));
    await page.clock.fastForward(REREAD);
    await shows(page, numbers(1, COUNT_ALL, 3, 10));
    await runTimers(page);
    expect(await shown(page)).toEqual(numbers(1, COUNT_ALL, 3, 10));
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    await expect(countOf(page)).toHaveText('2 in muted topics');
  }

  const SETTLED = numbers(1, COUNT_ALL, 1, 2, 3, 10);

  test('waits on the screen until ","', async ({ page, fake }) => {
    await matchWhileReading(page, fake);
    await new FeedPage(page).pressKey(',');
    await shows(page, SETTLED);
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(4);
  });

  test('waits until the feed is sorted anew', async ({ page, fake }) => {
    await matchWhileReading(page, fake);
    await new FeedPage(page).pressKey(':');
    await shows(page, [...SETTLED].reverse());
  });

  test('waits until hide-read is changed', async ({ page, fake }) => {
    await matchWhileReading(page, fake);
    await new FeedPage(page).pressKey('"');
    await expect.poll(() => shown(page)).not.toContain('2');
    await new FeedPage(page).pressKey('"');
    await shows(page, SETTLED);
  });

  test('waits until a filter is set', async ({ page, fake }) => {
    await matchWhileReading(page, fake);
    // In posts 2 and 10
    await filterBy(page, 'quiet');
    await shows(page, []);
    await expect(countOf(page)).toHaveText('2 in muted topics');
  });

  test('waits until newer posts are loaded, which keeps the place', async ({ page, fake }) => {
    await matchWhileReading(page, fake);
    const feed = new FeedPage(page);
    await feed.pressKey('End');
    await expect.poll(selectedNumber(feed)).toBe(COUNT_ALL);
    await expect(page.locator("button[aria-label^='Load new']").first()).toBeAttached();
    expect(await shown(page)).toEqual(numbers(1, COUNT_ALL, 3, 10));
    await feed.pressKey('u');
    await shows(page, SETTLED);
    await expect.poll(selectedNumber(feed)).toBe(COUNT_ALL);
  });

  test('stays through a redraw and a load', async ({ page, fake }) => {
    await matchWhileReading(page, fake);
    await itemOf(page, 2).evaluate((el) => {
      const copy = el.cloneNode(true) as Element;
      copy.classList.remove('item');
      copy.removeAttribute('data-bsky-nav-processed');
      el.replaceWith(copy);
    });
    await runTimers(page);
    expect(await shown(page)).toEqual(numbers(1, COUNT_ALL, 3, 10));
  });

  test('stays after a visit to a post', async ({ page, fake }) => {
    await matchWhileReading(page, fake);
    await itemOf(page, 2).locator(TIME).first().click();
    await expect(page).toHaveURL(/\/post\//);
    await runTimers(page);
    await page.goBack();
    await expect(page).toHaveURL('https://bsky.app/');
    await runTimers(page);
    expect(await shown(page)).toEqual(numbers(1, COUNT_ALL, 3, 10));
  });

  test("before the first input it doesn't wait, whatever the script scrolls", async ({
    page,
    fake,
  }) => {
    await shows(page, numbers(1, COUNT_ALL, 3));
    await page.evaluate(() => window.scrollBy(0, 40));
    list(fake.world, fake.refs.feed[0], fake.refs.feed[1]);
    await page.clock.fastForward(REREAD);
    await shows(page, numbers(1, COUNT_ALL, 1, 2, 3));
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(4);
  });

  for (const [name, input] of [
    ['a scroll', (page: Page) => page.mouse.wheel(0, 40)],
    ['a click', (page: Page) => page.mouse.click(5, 300)],
    ['a key', (page: Page) => page.keyboard.press('Shift')],
  ] as const) {
    test(`after ${name} it waits`, async ({ page, fake }) => {
      await shows(page, numbers(1, COUNT_ALL, 3));
      await page.mouse.move(700, 300);
      await input(page);
      list(fake.world, fake.refs.feed[1], fake.refs.feed[9]);
      await page.clock.fastForward(REREAD);
      await shows(page, numbers(1, COUNT_ALL, 3, 10));
    });
  }

  test.describe('with hide-read on', () => {
    test.use({ gmValues: { ...MUTED, ...state([], { feedHideRead: true }) } });

    test('a post read since stays on the screen too', async ({ page, fake }) => {
      await shows(page, numbers(1, COUNT_ALL, 3));
      const feed = new FeedPage(page);
      await feed.pressKey('j');
      await expect.poll(selectedNumber(feed)).toBe(2);
      await expect(itemOf(page, 1)).toHaveClass(/item-read/);
      list(fake.world, fake.refs.feed[9]);
      await page.clock.fastForward(REREAD);
      await shows(page, numbers(1, COUNT_ALL, 3, 10));
    });
  });
});

test.describe("the reader's place", () => {
  test.use({ world: base(12, [2, 3]), sharedGm: true });

  test('stays when posts above it come back', async ({ page }) => {
    await shows(page, numbers(1, 12, 2, 3));
    await selectPost(page, 7);
    await runTimers(page);
    const reading = itemOf(page, 7);
    const before = await topOf(reading);
    await countOf(page).click();
    await shows(page, numbers(1, 12));
    await expect.poll(async () => Math.abs((await topOf(reading)) - before)).toBeLessThanOrEqual(1);
    await countOf(page).click();
    await shows(page, numbers(1, 12, 2, 3));
    await expect.poll(async () => Math.abs((await topOf(reading)) - before)).toBeLessThanOrEqual(1);

    // Unmuted in another tab
    await storeMutes(page, mutesValue(muteOf('bridge', BRIDGE, '2026-06-01T17:00:00.000Z')));
    await shows(page, numbers(1, 12));
    await expect(countOf(page)).toHaveCount(0);
    await expect(page.locator('.topic-muted')).toHaveCount(0);
    await expect.poll(async () => Math.abs((await topOf(reading)) - before)).toBeLessThanOrEqual(1);
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(7);
  });
});

test.describe('a smooth scroll in progress', () => {
  test.use({ world: base(12, [10]), settings: SIGNED_OUT });

  test('goes on when a post far below is hidden', async ({ page }) => {
    await shows(page, numbers(1, 12, 10));
    await page.keyboard.press('Shift');
    await page.evaluate(`(${SIGN_IN_AS})('tobias.test')`);
    await shows(page, numbers(1, 12));
    await page.evaluate(() => window.scrollTo({ top: 300, behavior: 'instant' }));
    await runTimers(page);
    const during = await page.evaluate(`new Promise((done) => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      const step = () => {
        if (window.scrollY > 250) return requestAnimationFrame(step);
        (${SIGN_IN_AS})('demo.test');
        done(window.scrollY);
      };
      requestAnimationFrame(step);
    })`);
    expect(during).toBeGreaterThan(0);
    await expect(itemOf(page, 10)).toBeHidden();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  });
});

test.describe('posts just added, not shown by any load yet', () => {
  test.use({
    world: base(36, [3, 34]),
    settings: { ...SIGNED_OUT, disableLoadMoreOnScroll: true },
  });

  test('are new to a match found by the load', async ({ page }) => {
    await shows(page, numbers(1, 30, 3));
    await page.keyboard.press('Shift');
    // Post 34 is by tobias.test. Between its arrival and the load that shows it, the script decides
    // once while the user is taken for that account, so that it doesn't match yet
    const arrival = page.evaluate(`new Promise((done) => {
      const look = () => {
        const item = [...document.querySelectorAll('.item')].find((el) =>
          el.textContent.includes('(post 34)')
        );
        if (!item) return requestAnimationFrame(look);
        const isNew = !item.hasAttribute('data-bsky-nav-processed');
        item.scrollIntoView({ block: 'center' });
        (${SIGN_IN_AS})('tobias.test');
        document
          .querySelectorAll('nav[role="navigation"] a[href^="/profile/"]')
          .forEach((link) => link.setAttribute('href', '/profile/demo.test'));
        done(isNew);
      };
      look();
    })`);
    await new FeedPage(page).pressKey('U');
    expect(await arrival).toBe(true);
    await shows(page, numbers(1, 36, 3, 34));
  });
});

test.describe('when the last muted post of the feed is muted no more', () => {
  const BOTH = [muteOf('bridge', BRIDGE), muteOf('bakeoff', BAKE_OFF)];
  test.use({
    world: base(8, [2, 5]),
    sharedGm: true,
    gmValues: { [MUTES_KEY]: mutesValue(...BOTH) },
  });

  for (const revealed of [false, true]) {
    test(`no mark is left with another topic muted, ${revealed ? 'revealed' : 'hidden'}`, async ({
      page,
    }) => {
      await shows(page, numbers(1, 8, 2, 5));
      if (revealed) await countOf(page).click();
      const ended = muteOf('bridge', BRIDGE, '2026-06-01T17:00:00.000Z');
      await storeMutes(page, mutesValue(ended, BOTH[1]));
      await shows(page, numbers(1, 8));
      await expect(page.locator(`${COUNT}, ${LINE}, .topic-muted`)).toHaveCount(0);
      await redraw(page, 2);
      expect(await changesWhileIdle(page)).toBe(0);
    });
  }
});

test.describe('watching a revealed post', () => {
  test.use({ world: base(8, [2, 5]) });

  const watch = async (page: Page, n: number) => {
    await selectPost(page, n);
    await new FeedPage(page).pressKey('w');
  };

  test('keeps it when the others are hidden again', async ({ page }) => {
    await shows(page, numbers(1, 8, 2, 5));
    await countOf(page).click();
    await shows(page, numbers(1, 8));
    await watch(page, 2);
    await expect(countOf(page)).toHaveText('1 in muted topics');
    await expect(lineOf(itemOf(page, 2))).toHaveCount(0);
    await countOf(page).click();
    await shows(page, numbers(1, 8, 5));
  });

  test.describe('the only muted one', () => {
    test.use({ world: base(8, [2]) });

    test('leaves no mark', async ({ page }) => {
      await shows(page, numbers(1, 8, 2));
      await countOf(page).click();
      await shows(page, numbers(1, 8));
      await watch(page, 2);
      await expect(page.locator(`${COUNT}, ${LINE}, .topic-muted`)).toHaveCount(0);
      await redraw(page, 2);
      expect(await changesWhileIdle(page)).toBe(0);
    });
  });
});

// Reading a post that a watch lists tells the script, in the middle of moving off it, that the
// watches changed. That can bring back a muted post above, which moves every later one down.
test.describe('reading a new reply of a watched thread', () => {
  const COUNT_ALL = 8;
  const refs = base(COUNT_ALL, [2]).refs();
  const watch = (uri: string, unseen: string[] = []) => ({
    postId: rkeyOf(uri),
    uri,
    url: `/profile/${uri.split('/')[2]}/post/${rkeyOf(uri)}`,
    watchedAt: FAKE_NOW,
    updatedAt: FAKE_NOW,
    lastActivityAt: FAKE_NOW,
    removedAt: null,
    baselined: true,
    known: unseen,
    knownBefore: null,
    unseen: unseen.map((reply) => ({ uri: reply, rkey: rkeyOf(reply), indexedAt: FAKE_NOW })),
  });
  const watchesValue = (...records: ReturnType<typeof watch>[]) =>
    JSON.stringify({
      version: 1,
      watches: Object.fromEntries(records.map((record) => [record.postId, record])),
    });
  const withNewReply = watch(refs.feed[7], [refs.feed[2]]);
  test.use({
    world: base(COUNT_ALL, [2]),
    gmValues: { ...MUTED, [WATCHES_KEY]: watchesValue(withNewReply) },
    sharedGm: true,
  });

  test('moves on to the next post, though a muted one above comes back', async ({ page }) => {
    await shows(page, numbers(1, COUNT_ALL, 2));
    await selectPost(page, 3);
    // Another tab watched the muted post meanwhile
    await page.evaluate(
      ([key, json]) => localStorage.setItem(`__fakeGm:${key}`, JSON.stringify(json)),
      [WATCHES_KEY, watchesValue(withNewReply, watch(refs.feed[1]))]
    );
    const feed = new FeedPage(page);
    await expect(async () => {
      if ((await selectedNumber(feed)()) === 3) await feed.pressKey('j');
      expect(await selectedNumber(feed)()).toBe(4);
    }).toPass({ timeout: 20_000, intervals: [50] });
    await expect.poll(() => shown(page)).toEqual(numbers(1, COUNT_ALL));
    await expect(selectedItem(page)).toHaveCount(1);
    // The script's own place in the list is the same: the counter says so, and j goes on from it
    await expect(selectedItem(page).locator('.item-banner > strong').first()).toHaveText('4');
    await selectPost(page, 5);
    await expect(selectedItem(page).locator('.item-banner > strong').first()).toHaveText('5');
  });
});

test.describe("when it becomes known which posts are the user's", () => {
  test.describe('from the navigation', () => {
    test.use({ world: base(4, [2]), settings: SIGNED_OUT });

    test('those come back', async ({ page }) => {
      await shows(page, ['1', '3', '4']);
      // Until nothing else would have the script decide anew
      await runTimers(page);
      // Drawn late, and by then the first one is of the author of post 2
      await page.evaluate(() => {
        const links = document.querySelectorAll('nav[role="navigation"] a[href^="/profile/"]');
        const places = [...links].map((link) => ({ link, parent: link.parentElement! }));
        links.forEach((link) => link.remove());
        document.dispatchEvent(new CustomEvent('bsky-nav-tags-changed'));
        const late = window as unknown as { __drawLinks: () => void };
        late.__drawLinks = () =>
          places.forEach(({ link, parent }) => {
            link.setAttribute('href', '/profile/tobias.test');
            parent.append(link);
          });
      });
      await page.evaluate(() => (window as unknown as { __drawLinks: () => void }).__drawLinks());
      await expect.poll(() => shown(page)).toEqual(numbers(1, 4));
    });
  });

  test.describe('from the login', () => {
    test.use({
      world: base(3, [1, 2, 3]).withEdit((world) => {
        list(world, post(world, 'demo', 5, 'own'));
      }),
    });

    test('those come back', async ({ page }) => {
      await shows(page, ['own']);
      await runTimers(page);
      // With no link to the user's profile, only the login tells, and it takes its time
      await page.addInitScript(() => {
        const isLink = 'nav[role="navigation"] a[href^="/profile/"]';
        new MutationObserver(() => {
          document.querySelectorAll(isLink).forEach((link) => link.setAttribute('href', '/none'));
        }).observe(document, { subtree: true, childList: true, attributes: true });
      });
      let logIn = () => {};
      const isAllowed = new Promise<void>((resolve) => (logIn = resolve));
      await page.route('**/xrpc/com.atproto.server.createSession', async (route) => {
        await isAllowed;
        await route.fallback();
      });
      await page.reload();
      await shows(page, []);
      await expect(countOf(page)).toHaveText('4 in muted topics');
      logIn();
      await expect.poll(() => shown(page)).toEqual(['own']);
    });
  });
});

test.describe('when every post is in a muted topic', () => {
  test.use({ world: base(4, [1, 2, 3, 4]) });

  test('the feed says so and offers to load more', async ({ page }) => {
    await shows(page, []);
    const message = page.locator('#messageContainer');
    await expect(message).toContainText(ALL_MUTED);
    await expect(message).not.toContainText('caught up');
    await expect(message.getByText('Load older posts')).toBeVisible();
    await expect(countOf(page)).toHaveText('4 in muted topics');

    await countOf(page).click();
    await shows(page, numbers(1, 4));
    await expect(message).toHaveCount(0);
    await countOf(page).click();
    await expect(message).toContainText(ALL_MUTED);
  });

  test.describe('with more to load', () => {
    test.use({ world: base(45, numbers(1, 40).map(Number)) });

    test('the link loads older posts, and those in no muted topic show', async ({ page }) => {
      // An empty feed is so short that Bluesky would load more by itself
      await page.addInitScript(() => {
        const style = document.createElement('style');
        style.textContent =
          'div:has(> .thread)::before { content: ""; display: block; height: 9000px }';
        document.addEventListener('DOMContentLoaded', () => document.head.append(style));
      });
      await page.reload();
      await shows(page, []);
      await runTimers(page);
      await expect(page.locator(ITEM)).toHaveCount(30);
      await page.locator('#messageContainer').getByText('Load older posts').click();
      await shows(page, numbers(41, 45));
      await expect(page.locator('#messageContainer')).toHaveCount(0);
    });
  });
});

test.describe('other pages', () => {
  test.use({ world: base(8, [1, 2]) });

  test('a profile and a post page show them, and Home still hides them after', async ({ page }) => {
    const left = numbers(1, 8, 1, 2);
    await shows(page, left);
    // The author of posts 1 and 5
    await itemOf(page, 5).locator('a[href="/profile/orla.test"]').first().click();
    await expect(page).toHaveURL(/\/profile\/orla\.test$/);
    const profile = page.locator('[data-testid="profileScreen"], [data-testid="profileView"]');
    const own = profile.locator(ITEM).filter({ hasText: '(post 1)' }).filter({ visible: true });
    await expect(own).toHaveCount(1);
    await runTimers(page);
    await expect(own).toHaveCount(1);
    await expect(countOf(page)).toHaveCount(0);

    await own.locator(TIME).first().click();
    await expect(page).toHaveURL(/\/post\//);
    await expect(
      page.locator(THREAD_ITEM).filter({ hasText: '(post 1)' }).filter({ visible: true })
    ).toHaveCount(1);
    await page.goBack();
    await page.goBack();
    await expect(page).toHaveURL('https://bsky.app/');
    await shows(page, left);
    await expect(countOf(page)).toHaveText('2 in muted topics');
  });
});

test.describe('with nothing muted', () => {
  test.use({ world: base(4, [2]), gmValues: {} });

  test('nothing is hidden, marked or counted', async ({ page }) => {
    await shows(page, numbers(1, 4));
    await runTimers(page);
    await expect(page.locator(`${COUNT}, ${LINE}, .topic-muted`)).toHaveCount(0);
    expect(await shown(page)).toEqual(numbers(1, 4));
  });
});
