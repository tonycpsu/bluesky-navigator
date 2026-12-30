/**
 * Reading posts in the notification bar's panel, against the fake Bluesky: a reply, quote or topic
 * post opens below its row as the reader comes to it, and is read then. Its reply, repost and like
 * buttons are those of the script's other posts (sidecar-compose.spec.ts and
 * sidecar-native-sync.spec.ts have the rest of what they do).
 *
 * The rows themselves are in notification-bar.spec.ts, and posts shown for the mouse on a row in
 * notification-bar-hover.spec.ts.
 */

import type { Locator, Page } from '@playwright/test';
import { facet, timeAgo, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';
import { selectedNumber, visiblePosts } from './helpers';

const WATCHES_KEY = 'bluesky_navigator_watches';
const TOPICS_KEY = 'bluesky_navigator_topic_watches';
const ROUND_KEY = 'bluesky_navigator_topic_round';
const STATE_KEY = 'bluesky_state';

const BAR = '#bsky-navigator-global-statusbar';
const PANEL = '#bsky-nav-bar-panel';
const COMPOSER = '[data-testid=composePostView]';
const GET_POSTS = '**/xrpc/app.bsky.feed.getPosts*';
const SIGNED_OUT = { atprotoIdentifier: '', atprotoPassword: '' };

type World = ReturnType<ReturnType<typeof worldBuilder>['build']>;

const LONG = `First: ${'a reply that goes on for longer than a watch keeps of it, '.repeat(4)}and ends.`;
const TALL = `Tall: ${'a very long line of text. '.repeat(11)}`;
const MENTION = 'Second: ask @orla.test about it.';
const SUNRISE = { key: 'ridge-sunrise', alt: 'Sunrise over a ridge', width: 1000, height: 563 };
const TEAPOT = { key: 'teapot-sketch', alt: 'A drawing of a teapot', width: 1000, height: 1000 };

/** The accounts, a feed, six replies to its first post, and two posts for a topic. */
const makeWorld = () =>
  worldBuilder()
    .withAccounts()
    .withFeed(8)
    .withTrends([{ id: 'bridge', name: 'Kerch Bridge attack', category: 'politics', posts: 0 }])
    .withEdit((w: World, made: object) => {
      const { feed } = made as { feed: string[] };
      const reply = (minutesAgo: number, text: string, more = {}) =>
        w.addPost({
          author: 'tobias.test',
          minutesAgo,
          text,
          replyTo: feed[0],
          timeline: false,
          ...more,
        });
      const images = (...list: object[]) => ({ embed: { type: 'images', images: list } });
      const orla = w.resolve('orla.test');
      return {
        replies: [
          reply(5, LONG, images(SUNRISE)),
          reply(6, MENTION, {
            facets: [
              facet(MENTION, '@orla.test', { $type: 'app.bsky.richtext.facet#mention', did: orla }),
            ],
          }),
          reply(7, 'Third: compare this one.', { embed: { type: 'quote', uri: feed[4] } }),
          reply(8, 'Fourth: see the schedule.', {
            embed: {
              type: 'external',
              uri: 'https://harborradio.example.test/field-day',
              title: 'Field Day 2026',
              description: 'Schedule and frequencies.',
              thumbKey: 'field-day-card',
            },
          }),
          reply(9, TALL, images(TEAPOT)),
          reply(10, 'Sixth: short.'),
        ],
        topic: [20, 21].map((minutesAgo, i) =>
          w.addPost({ author: 'orla.test', minutesAgo, text: `Bridge ${i + 1}.`, timeline: false })
        ),
      };
    });
const world = makeWorld();
const built = world.build() as World;
const refs = world.refs() as { feed: string[]; replies: string[]; topic: string[] };
const rkey = (uri: string) => uri.split('/').pop()!;
const pathOf = (uri: string) => {
  const { handle } = built.accounts.get(built.posts.get(uri)!.authorDid)!;
  return `/profile/${handle}/post/${rkey(uri)}`;
};

/** A post as a watch or topic record lists it, with the start of its text. */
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
    text: post.text.slice(0, 100),
    indexedAt: post.createdAt,
    ...more,
  };
}

/** The stored watch of the first feed post, with these posts new. */
function watch(unseen: object[], more = {}) {
  const { authorDid } = built.posts.get(refs.feed[0])!;
  const record = {
    postId: rkey(refs.feed[0]),
    uri: refs.feed[0],
    url: pathOf(refs.feed[0]),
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
    unseen,
    ...more,
  };
  return {
    [WATCHES_KEY]: JSON.stringify({ version: 1, watches: { [record.postId]: record } }),
  };
}
const ALL_REPLIES = watch(refs.replies.map((uri) => entry(uri)));

/** A watched topic with both topic posts reported; those of `seen` were seen an hour ago. */
const topic = (topicId: string, name: string, seen: string[] = []) => ({
  topicId,
  name,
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
    entry(uri, {
      seenAt: seen.includes(uri) ? timeAgo(60) : null,
      reportedAt: timeAgo(5),
      unfiltered: false,
      hidden: false,
    })
  ),
});
const topics = (...records: ReturnType<typeof topic>[]) => ({
  [TOPICS_KEY]: JSON.stringify({
    version: 1,
    topics: Object.fromEntries(records.map((record) => [record.topicId, record])),
  }),
  // The next round is 9 minutes away
  [ROUND_KEY]: JSON.stringify({ startedAt: Date.parse(timeAgo(1)), tabId: 'closed' }),
});
const TOPIC = topics(topic('bridge', 'Kerch Bridge attack'));
/** The second one has the second post too, but seen before. */
const TWO_TOPICS = topics(
  topic('bridge', 'Kerch Bridge attack'),
  topic('navy', 'Black Sea navy', [refs.topic[1]])
);

const SETTINGS = { hoverToFocus: false, topicAlerts: true };
test.use({ world, settings: SETTINGS, gmValues: ALL_REPLIES });

const panelOf = (page: Page) => page.locator(PANEL);
const listOf = (page: Page) => panelOf(page).locator('.bsky-nav-bar-list');
const summary = (page: Page) => page.locator(`${BAR} .bsky-nav-bar-toggle`);
const heading = (page: Page, text: string) =>
  panelOf(page).locator('.bsky-nav-bar-group').filter({ hasText: text });
const rowsOf = (page: Page) => panelOf(page).locator('.bsky-nav-bar-item');
const row = (page: Page, text: string) => rowsOf(page).filter({ hasText: text });
const mainOf = (item: Locator) => item.locator('[data-bar-focus]');
/** What shows below the row being read, and the posts in it. */
const reading = (page: Page) => panelOf(page).locator('.bsky-nav-bar-post');
const postIn = (page: Page) => reading(page).locator('.sidecar-post');
const button = (page: Page, name: RegExp) => reading(page).getByRole('button', { name });
const likeButton = (page: Page) => button(page, /^(Unl|L)ike \(/);
const openLink = (page: Page) => reading(page).getByRole('link', { name: /^Open:/ });
const repostMenu = (page: Page) => page.locator('.bsky-nav-sidecar-repost-menu');
const press = (page: Page, key: string) => page.keyboard.press(key);
const IS_READ = /bsky-nav-bar-read/;

const topOf = async (locator: Locator) => (await locator.boundingBox())!.y;

const drawn = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  );

/** Open the panel with `b`, on Home once its first post is selected. */
async function openPanel(page: Page) {
  if (new URL(page.url()).pathname === '/') {
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  }
  await press(page, 'b');
  await expect(panelOf(page)).toBeVisible();
}

async function goToNotifications(page: Page) {
  await page.locator('nav a[href="/notifications"]').first().click();
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(page.locator(`${BAR} .bsky-nav-bar-toggle`)).toBeVisible();
}

/** The bar's own requests for posts from now on, each as the numbers of the replies asked for. */
function postRequests(page: Page) {
  const asked: number[][] = [];
  page.on('request', (request) => {
    if (!request.url().includes('app.bsky.feed.getPosts?')) return;
    const uris = new URL(request.url()).searchParams.getAll('uris');
    const numbers = uris.map((uri) => refs.replies.indexOf(uri) + 1);
    if (numbers.some((n) => n > 0)) asked.push(numbers);
  });
  return asked;
}

type Marks = { rkey: string; readAt?: string };
/** The replies the stored watch lists, by whether they are read. */
async function storedReplies(fake: Fake) {
  const { watches } = JSON.parse((await fake.gm())[WATCHES_KEY] as string);
  const unseen = watches[rkey(refs.feed[0])].unseen as Marks[];
  const idsOf = (list: Marks[]) => list.map((reply) => reply.rkey);
  return {
    read: idsOf(unseen.filter((reply) => reply.readAt)),
    unread: idsOf(unseen.filter((reply) => !reply.readAt)),
  };
}

/** The ids of the posts the script has stored as read, which it does within 5 seconds. */
async function storedRead(page: Page, fake: Fake) {
  await page.clock.fastForward(6000);
  return Object.keys(JSON.parse((await fake.gm())[STATE_KEY] as string).seen).sort();
}

test.describe('a reply', () => {
  test('opens whole as j comes to it, is read, and dimmed once left', async ({ page, fake }) => {
    await openPanel(page);
    await expect(reading(page)).toHaveCount(0);
    await press(page, 'j');
    const first = row(page, 'First:');
    await expect(mainOf(first)).toBeFocused();
    await expect(first.locator('.sidecar-post-content')).toHaveText(LONG);
    const image = first.getByRole('link', { name: /^Open image/ }).locator('img');
    await expect(image).toBeVisible();
    await expect(image).toHaveAttribute('alt', SUNRISE.alt);
    for (const name of [/^Reply \(/, /^Repost or quote post \(/, /^Like \(/]) {
      await expect(button(page, name)).toBeVisible();
    }
    await expect(openLink(page)).toHaveAttribute('href', new RegExp(`${rkey(refs.replies[0])}$`));
    // The row has its own name and button still
    await expect(mainOf(first)).toHaveAccessibleName(/^Tobias Wren @tobias\.test First: .+ 5m$/);
    await expect(first.getByRole('button', { name: 'Remove: Tobias Wren' })).toBeVisible();
    await expect(summary(page)).toHaveText('5 new');
    await expect(first).not.toHaveClass(IS_READ);

    await press(page, 'j');
    await expect(mainOf(row(page, 'Second:'))).toBeFocused();
    await expect(reading(page)).toHaveCount(1);
    await expect(row(page, 'Second:').locator('.sidecar-post-content')).toHaveText(MENTION);
    await expect(first).toHaveClass(IS_READ);
    await expect(mainOf(first)).toHaveAccessibleName(/^Read Tobias Wren/);
    await expect(summary(page)).toHaveText('4 new');
    const readHere = refs.replies.slice(0, 2).map(rkey).sort();
    expect((await storedReplies(fake)).read.sort()).toEqual(readHere);
    expect(await storedRead(page, fake)).toEqual(readHere);

    // Back on it, it isn't dimmed
    await press(page, 'k');
    await expect(first.locator('.sidecar-post-content')).toHaveText(LONG);
    await expect(first).not.toHaveClass(IS_READ);
    await expect(rowsOf(page)).toHaveCount(6);
  });

  test('with an image is scrolled to whole once that has loaded', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    let load = () => {};
    const held = new Promise<void>((resolve) => (load = resolve));
    await page.route('**/img/feed_thumbnail/**', async (route) => {
      await held;
      await route.fallback();
    });
    await openPanel(page);
    await press(page, 'j');
    await expect(postIn(page)).toBeVisible();
    load();
    await expect(postIn(page).locator('.sidecar-embed-image img')).toHaveJSProperty(
      'complete',
      true
    );
    await expect(likeButton(page)).toBeInViewport({ ratio: 0.95 });
    await expect(mainOf(row(page, 'First:'))).toBeInViewport({ ratio: 0.95 });
  });

  test('comes with its quoted post or its link card', async ({ page }) => {
    await openPanel(page);
    await mainOf(row(page, 'Third:')).click();
    await expect(postIn(page).locator('.sidecar-embed-quote')).toContainText('(post 5)');
    await press(page, 'j');
    await expect(postIn(page).locator('.sidecar-embed-external')).toContainText('Field Day 2026');
  });

  test('is asked for with the next three, and shown from memory after that', async ({ page }) => {
    const asked = postRequests(page);
    await openPanel(page);
    await press(page, 'j');
    await expect(postIn(page)).toBeVisible();
    expect(asked).toEqual([[1, 2, 3, 4]]);
    await press(page, 'j');
    await expect(row(page, 'Second:').locator('.sidecar-post')).toBeVisible();
    await press(page, 'k');
    await expect(row(page, 'First:').locator('.sidecar-post')).toBeVisible();
    expect(asked).toHaveLength(1);
  });

  test('l pressed while it loads likes it, and does nothing on a heading', async ({
    page,
    fake,
  }) => {
    const likes = () => refs.replies.map((uri) => fake.world.posts.get(uri)!.likeCount as number);
    const before = likes();
    const feedLikes = fake.world.posts.get(refs.feed[0])!.likeCount;
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route(GET_POSTS, async (route) => {
      await held;
      await route.fallback();
    });
    await openPanel(page);
    await press(page, 'l');
    await press(page, 'j');
    await press(page, 'l');
    answer();
    await expect.poll(likes).toEqual(before.map((count, i) => count + (i === 0 ? 1 : 0)));
    expect(fake.world.posts.get(refs.feed[0])!.likeCount).toBe(feedLikes);
  });

  test('l likes the row that is next after x, and p waits for no one who has left', async ({
    page,
    fake,
  }) => {
    await openPanel(page);
    await press(page, 'j');
    await expect(postIn(page)).toBeVisible();
    await press(page, 'x');
    await expect(mainOf(row(page, 'Second:'))).toBeFocused();
    await expect(reading(page)).toHaveCount(0);
    const second = () => fake.world.posts.get(refs.replies[1])!.likeCount as number;
    const before = second();
    await press(page, 'l');
    await expect.poll(second).toBe(before + 1);
    await expect(row(page, 'Second:').locator('.sidecar-post')).toBeVisible();

    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route(GET_POSTS, async (route) => {
      await held;
      await route.fallback();
    });
    await mainOf(row(page, 'Sixth:')).click();
    await press(page, 'p');
    await page.locator('#bsky-navigator-search').focus();
    answer();
    await expect(row(page, 'Sixth:').locator('.sidecar-post')).toBeVisible();
    await drawn(page);
    await expect(repostMenu(page)).toHaveCount(0);
    await expect(page.locator('#bsky-navigator-search')).toBeFocused();
  });

  test('left before it has loaded, it is not drawn, but remembered', async ({ page }) => {
    const asked = postRequests(page);
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route(GET_POSTS, async (route) => {
      await held;
      await route.fallback();
    });
    await openPanel(page);
    await press(page, 'j');
    // What the watch has of it shows meanwhile
    await expect(reading(page)).toContainText('First: a reply that goes on');
    await press(page, 'Home');
    await expect(reading(page)).toHaveCount(0);
    const answered = page.waitForResponse(GET_POSTS);
    answer();
    await (await answered).finished();
    await drawn(page);
    await expect(reading(page)).toHaveCount(0);
    await press(page, 'j');
    await expect(postIn(page)).toBeVisible();
    expect(asked).toHaveLength(1);
  });

  test('a click on its row does the same; its links and × do their own', async ({ page, fake }) => {
    await openPanel(page);
    await row(page, 'Second:').locator('.bsky-nav-bar-snippet').click();
    await expect(mainOf(row(page, 'Second:'))).toBeFocused();
    await expect(postIn(page)).toHaveCount(1);
    expect(page.url()).toBe('https://bsky.app/');
    // A click below another row opens the one pressed, although the rows above it close
    await row(page, 'Sixth:').locator('.bsky-nav-bar-snippet').click();
    await expect(row(page, 'Sixth:').locator('.sidecar-post')).toBeVisible();
    await expect(reading(page)).toHaveCount(1);
    await row(page, 'Fourth:')
      .getByRole('button', { name: /^Remove/ })
      .click();
    await expect(row(page, 'Fourth:')).toHaveCount(0);
    // On to the row after it, which isn't read, nor is the one removed
    await expect(mainOf(row(page, 'Tall:'))).toBeFocused();
    await expect(reading(page)).toHaveCount(0);
    expect(await storedRead(page, fake)).toEqual([1, 5].map((n) => rkey(refs.replies[n])).sort());

    await row(page, 'Second:').locator('.bsky-nav-bar-snippet').click();
    await postIn(page).getByRole('link', { name: '@orla.test' }).click();
    await expect(page).toHaveURL(/\/profile\/did:plc:|\/profile\/orla\.test/);
    await expect(summary(page)).toBeVisible();
    await expect(panelOf(page)).toBeHidden();
  });

  test('a quoted post followed closes the panel', async ({ page }) => {
    await openPanel(page);
    await mainOf(row(page, 'Third:')).click();
    await postIn(page).locator('.sidecar-embed-quote').click();
    await expect(page).toHaveURL(new RegExp(`/post/${rkey(refs.feed[4])}$`));
    await expect(summary(page)).toBeVisible();
    await expect(panelOf(page)).toBeHidden();
  });

  test('Tab reaches its links and buttons, then ×', async ({ page }) => {
    await openPanel(page);
    await mainOf(row(page, 'Second:')).click();
    await expect(postIn(page)).toBeVisible();
    await press(page, 'Shift+Tab');
    await press(page, 'Tab');
    await expect(mainOf(row(page, 'Second:'))).toBeFocused();
    const names: (string | null)[] = [];
    for (let i = 0; i < 8; i++) {
      await press(page, 'Tab');
      names.push(
        await page.evaluate(() => {
          const el = document.activeElement!;
          return el.getAttribute('aria-label') ?? el.textContent!.trim();
        })
      );
    }
    expect(names.map((name) => name!.replace(/ \(.*/, ''))).toEqual([
      'Watching replies to this. Click to turn them off',
      'Remove: Tobias Wren',
      '@orla.test',
      'Reply',
      'Repost or quote post',
      'Like',
      'Watching replies to this. Click to turn them off',
      'Open: Tobias Wren',
    ]);
  });

  test('removed, the next one opens in its place with j', async ({ page }) => {
    await openPanel(page);
    await press(page, 'j');
    await expect(postIn(page)).toBeVisible();
    await press(page, 'x');
    await expect(row(page, 'First:')).toHaveCount(0);
    await expect(mainOf(row(page, 'Second:'))).toBeFocused();
    await expect(reading(page)).toHaveCount(0);
    await expect(summary(page)).toHaveText('5 new');
    await press(page, 'j');
    await expect(row(page, 'Second:').locator('.sidecar-post')).toBeVisible();
    await expect(summary(page)).toHaveText('4 new');
  });
});

test.describe('nothing is read', () => {
  test.use({
    persistGm: true,
    gmValues: watch([entry(refs.replies[5])], {
      reposts: {
        count: 1,
        known: [built.resolve('orla.test')],
        unseen: [
          {
            did: built.resolve('orla.test'),
            handle: 'orla.test',
            name: 'Orla Finch',
            foundAt: timeAgo(2),
          },
        ],
      },
    }),
  });

  test('by opening the panel, headings, reposts, a redraw or a reload', async ({ page, fake }) => {
    const asked = postRequests(page);
    await openPanel(page);
    await expect(rowsOf(page)).toHaveCount(2);
    await press(page, 'End');
    await expect(mainOf(row(page, 'Reposted'))).toBeFocused();
    await expect(summary(page)).toHaveText('2 new');
    await page.clock.fastForward(61 * 1000);
    await expect(row(page, 'Reposted').locator('.bsky-nav-bar-time')).toHaveText('3m');
    await expect(reading(page)).toHaveCount(0);
    expect((await storedReplies(fake)).read).toEqual([]);

    // Read one, and reload: it doesn't open by itself
    await press(page, 'k');
    await expect(postIn(page)).toBeVisible();
    asked.length = 0;
    await page.reload();
    await expect(rowsOf(page)).toHaveCount(2);
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    await expect(reading(page)).toHaveCount(0);
    expect(asked).toEqual([]);
  });
});

test.describe('a post that cannot be shown', () => {
  test('one deleted since says so and is read', async ({ page, fake }) => {
    fake.world.posts.delete(refs.replies[0]);
    await openPanel(page);
    await press(page, 'j');
    await expect(reading(page)).toHaveText(/^\s*This post is no longer available\s*$/, {
      useInnerText: true,
    });
    await expect(summary(page)).toHaveText('5 new');
    await expect(postIn(page)).toHaveCount(0);
    await press(page, 'j');
    await expect(postIn(page)).toBeVisible();
    await expect(row(page, 'First:')).toHaveClass(IS_READ);
    expect((await storedReplies(fake)).read).toContain(rkey(refs.replies[0]));
  });

  test('one that fails to load keeps its start and its link, and loads on the next visit', async ({
    page,
  }) => {
    let isDown = true;
    await page.route(GET_POSTS, (route) =>
      isDown ? route.fulfill({ status: 502, json: { error: 'UpstreamFailure' } }) : route.fallback()
    );
    await openPanel(page);
    await press(page, 'j');
    await expect(reading(page)).toContainText("Couldn't load this post");
    await expect(reading(page)).toContainText('First: a reply that goes on');
    await expect(openLink(page)).toBeVisible();
    isDown = false;
    await press(page, 'j');
    await expect(postIn(page)).toBeVisible();
    await press(page, 'k');
    await expect(row(page, 'First:').locator('.sidecar-post-content')).toHaveText(LONG);
    await openLink(page).click();
    await expect(page).toHaveURL(new RegExp(`/post/${rkey(refs.replies[0])}$`));
    await expect(panelOf(page)).toBeHidden();
  });
});

test('a tall post leaves the page and its row in place, and the list scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 500 });
  await openPanel(page);
  await expect(rowsOf(page)).toHaveCount(6);
  const scrollY = await page.evaluate(() => window.scrollY);
  const tall = row(page, 'Tall:');
  await mainOf(tall).click();
  await expect(postIn(page)).toBeVisible();
  await expect(mainOf(tall)).toBeInViewport({ ratio: 0.95 });
  const box = async (locator: Locator) => (await locator.boundingBox())!;
  const list = await box(listOf(page));
  expect((await box(mainOf(tall))).y).toBeGreaterThanOrEqual(list.y - 1);
  // The panel is as high as it may get, and the image less than all of it
  expect((await box(panelOf(page))).height).toBeLessThanOrEqual(0.4 * 500 + 1);
  expect((await box(postIn(page).locator('img').last())).height).toBeLessThan(list.height);
  const scrolled = () => listOf(page).evaluate((el) => el.scrollTop);
  const before = await scrolled();
  await press(page, 'PageDown');
  await expect.poll(scrolled).toBeGreaterThan(before);
  await press(page, 'j');
  await expect(mainOf(row(page, 'Sixth:'))).toBeFocused();
  await expect(mainOf(row(page, 'Sixth:'))).toBeInViewport({ ratio: 0.95 });
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
});

test.describe('on the page behind', () => {
  test.use({
    settings: { ...SETTINGS, showReplySidecar: true },
    gmValues: { ...watch([entry(refs.feed[2]), entry(refs.replies[5])]) },
  });

  test('a post read here is styled read there; hide-read takes it only later', async ({ page }) => {
    const feed = new FeedPage(page);
    const shown = visiblePosts(feed);
    await expect.poll(selectedNumber(feed)).toBe(1);
    await page.locator('#filterIndicator').click();
    const before = await shown();
    expect(before).toContain(3);
    const item = page.locator('[data-testid^="feedItem-by-"]').filter({ hasText: '(post 3)' });
    await expect(item).toHaveClass(/item-unread/);
    await openPanel(page);
    await mainOf(row(page, '(post 3)')).click();
    await expect(postIn(page)).toBeVisible();
    await expect(item).toHaveClass(/item-read/);
    await press(page, 'j');
    // Past the wait of the feed's own answer to changed watches
    await page.clock.runFor(1000);
    expect(await shown()).toEqual(before);
    expect(await selectedNumber(feed)()).toBe(1);
    // The next time the feed is filtered it goes, as any other
    await press(page, 'Escape');
    await page.locator('#filterIndicator').click();
    await page.locator('#filterIndicator').click();
    await expect.poll(shown).not.toContain(3);
  });

  test("the panel's copy isn't taken for the sidecar's, and shows its likes", async ({ page }) => {
    const { panel } = new ThreadPage(page);
    const inSidecar = panel.locator('.sidecar-post').filter({ hasText: 'Sixth:' });
    await expect(inSidecar).toBeVisible();
    await openPanel(page);
    await mainOf(row(page, 'Sixth:')).click();
    await likeButton(page).click();
    const like = inSidecar.locator('button[data-action="like"]');
    await expect(like).toHaveAttribute('aria-pressed', 'true');
    await expect(likeButton(page)).not.toHaveClass(/pending/);
    await like.click();
    await expect(likeButton(page)).toHaveAttribute('aria-pressed', 'false');
    // Ids stay unique
    const ids = await page.evaluate(() =>
      [...document.querySelectorAll('.sidecar-post [id], .sidecar-post[id]')].map((el) => el.id)
    );
    expect(new Set(ids).size).toBe(ids.length);
    // The sidecar's keys count only its own posts
    await press(page, 'Escape');
    await press(page, 'ArrowRight');
    await expect(panel.locator('.reply-selection-active')).toHaveCount(1);
  });
});

test.describe('on the page of its thread', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`https://bsky.app${pathOf(refs.feed[0])}`);
    await expect(page.locator('[data-testid^="postThreadItem-by-"]')).toHaveCount(7);
  });

  const native = (page: Page, text: string) =>
    page.locator('[data-testid^="postThreadItem-by-"]').filter({ hasText: text });

  test('reading a reply takes its New mark, and leaves the selection', async ({ page }) => {
    const mark = '[data-bsky-nav-new-reply]';
    await expect(page.locator(`main ${mark}`)).toHaveCount(6);
    const selected = page.locator('.item-selection-active');
    await expect(selected).toHaveCount(1);
    const text = await selected.textContent();
    await openPanel(page);
    await mainOf(row(page, 'Third:')).click();
    await expect(page.locator(`main ${mark}`)).toHaveCount(5);
    await expect(postIn(page)).toBeVisible();
    await expect(panelOf(page).locator(mark)).toHaveCount(0);
    expect(await selected.textContent()).toBe(text);
  });

  test('marked unread on the page while it is open, its New mark is only there', async ({
    page,
  }) => {
    const mark = '[data-bsky-nav-new-reply]';
    // The page selects the oldest new reply
    await expect(page.locator('.item-selection-active')).toContainText('Sixth:');
    await openPanel(page);
    await mainOf(row(page, 'Sixth:')).click();
    await expect(postIn(page)).toBeVisible();
    await expect(page.locator(`main ${mark}`)).toHaveCount(5);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await press(page, '.');
    await expect(page.locator(`main ${mark}`)).toHaveCount(6);
    await expect(summary(page)).toHaveText('6 new');
    await expect(postIn(page)).toBeVisible();
    await expect(panelOf(page).locator(mark)).toHaveCount(0);
  });

  test("a like shows on bsky.app's copy and is remembered, and the focus stays", async ({
    page,
    fake,
  }) => {
    const theirs = native(page, 'Sixth:').locator('button[data-testid="likeBtn"]');
    await expect(theirs).toBeVisible();
    const { likeCount } = fake.world.posts.get(refs.replies[5])!;
    await openPanel(page);
    await mainOf(row(page, 'Sixth:')).click();
    await likeButton(page).click();
    await expect(theirs).toHaveAccessibleName(`Unlike (${likeCount + 1} likes)`);
    await expect(likeButton(page)).not.toHaveClass(/pending/);
    const isInRow = () => row(page, 'Sixth:').evaluate((el) => el.contains(document.activeElement));
    expect(await isInRow()).toBe(true);
    await press(page, 'k');
    await expect(row(page, 'Tall:').locator('.sidecar-post')).toBeVisible();
    // Made with bsky.app's own button while another row is open
    await theirs.click();
    await expect(theirs).toHaveAccessibleName(`Like (${likeCount} likes)`);
    await mainOf(row(page, 'Sixth:')).click();
    await expect(likeButton(page)).toHaveAccessibleName(`Like (${likeCount} likes)`);
    await likeButton(page).click();
    await expect(theirs).toHaveAccessibleName(`Unlike (${likeCount + 1} likes)`);
    await press(page, 'k');
    await press(page, 'j');
    await expect(likeButton(page)).toHaveAccessibleName(`Unlike (${likeCount + 1} likes)`);
  });
});

for (const place of ['Home', 'Notifications'] as const) {
  test.describe(`the buttons on ${place}`, () => {
    test.beforeEach(async ({ page }) => {
      if (place === 'Notifications') await goToNotifications(page);
      await openPanel(page);
      await mainOf(row(page, 'Sixth:')).click();
      await expect(postIn(page)).toBeVisible();
    });

    test('Like and Unlike are sent, and shown on coming back', async ({ page, fake }) => {
      const post = () => fake.world.posts.get(refs.replies[5])!;
      const { likeCount } = post();
      // By key: the focus is on the button, then stays there
      await likeButton(page).focus();
      await press(page, 'Enter');
      await expect.poll(() => post().likeCount).toBe(likeCount + 1);
      await expect(likeButton(page)).not.toHaveClass(/pending/);
      await expect(likeButton(page)).toBeFocused();
      await press(page, 'k');
      await press(page, 'j');
      await expect(likeButton(page)).toHaveAccessibleName(`Unlike (${likeCount + 1} likes)`);
      await likeButton(page).click();
      await expect.poll(() => post().likeCount).toBe(likeCount);
      await expect(likeButton(page)).toHaveAccessibleName(`Like (${likeCount} likes)`);
    });

    test('l likes and unlikes, p opens the repost menu, and P reposts once', async ({
      page,
      fake,
    }) => {
      const post = () => fake.world.posts.get(refs.replies[5])!;
      const { likeCount, repostCount } = post();
      const main = mainOf(row(page, 'Sixth:'));
      await press(page, 'l');
      await expect.poll(() => post().likeCount).toBe(likeCount + 1);
      await expect(likeButton(page)).not.toHaveClass(/pending/);
      await press(page, 'l');
      await expect.poll(() => post().likeCount).toBe(likeCount);
      await expect(main).toBeFocused();

      await press(page, 'p');
      await expect(repostMenu(page).getByRole('menuitem').first()).toBeFocused();
      await press(page, 'Escape');
      await expect(main).toBeFocused();
      await press(page, 'Shift+P');
      await expect.poll(() => post().repostCount).toBe(repostCount + 1);
      const repost = reading(page).locator('button[data-action="repost"]');
      await expect(repost).not.toHaveClass(/pending/);
      await press(page, 'Shift+P');
      await page.clock.runFor(1000);
      expect(post().repostCount).toBe(repostCount + 1);
      await expect(main).toBeFocused();
      await press(page, 'k');
      await expect(mainOf(row(page, 'Tall:'))).toBeFocused();
    });

    test('Repost opens its menu, whose keys stay in it', async ({ page, fake }) => {
      const post = () => fake.world.posts.get(refs.replies[5])!;
      const { repostCount } = post();
      const repost = button(page, /epost or quote post \(/);
      const items = repostMenu(page).getByRole('menuitem');
      await repost.focus();
      await press(page, 'Enter');
      await expect(items.nth(0)).toBeFocused();
      await press(page, 'j');
      await expect(items.nth(1)).toBeFocused();
      await expect(postIn(page)).toHaveCount(1);
      await press(page, 'Escape');
      await expect(items).toHaveCount(0);
      await expect(panelOf(page)).toBeVisible();
      await expect(repost).toBeFocused();
      // By mouse the focus comes back too
      await repost.click();
      await expect(items.nth(0)).toBeVisible();
      await items.nth(0).click();
      await expect.poll(() => post().repostCount).toBe(repostCount + 1);
      await expect(repost).toHaveAttribute('data-on', 'true');
      await expect(repost).toBeFocused();
      await press(page, 'k');
      await expect(mainOf(row(page, 'Tall:'))).toBeFocused();
    });

    test('Reply opens the composer for it', async ({ page }) => {
      await button(page, /^Reply \(/).click();
      await expect(page).toHaveURL(new RegExp(`/post/${rkey(refs.replies[5])}$`));
      await expect(page.locator(COMPOSER)).toBeVisible();
      await expect(page.locator(COMPOSER)).toContainText('Sixth: short.');
      await expect(panelOf(page)).toBeHidden();
    });

    test("the repost menu's Quote post does, for a quote", async ({ page }) => {
      await button(page, /epost or quote post \(/).click();
      await repostMenu(page).getByRole('menuitem', { name: 'Quote post' }).click();
      await expect(page).toHaveURL(new RegExp(`/post/${rkey(refs.replies[5])}$`));
      await expect(page.locator(COMPOSER)).toContainText('Sixth: short.');
    });
  });
}

test.describe('a topic post', () => {
  test.use({ gmValues: TOPIC, persistGm: true });

  /** Open the panel and the topic, and come to its first post. */
  async function readFirst(page: Page) {
    await openPanel(page);
    await press(page, 'Enter');
    await expect(rowsOf(page)).toHaveCount(2);
    await press(page, 'j');
    await expect(postIn(page).locator('.sidecar-post-content')).toHaveText('Bridge 1.');
  }
  const seenInTopic = async (fake: Fake) => {
    const { posts } = JSON.parse((await fake.gm())[TOPICS_KEY] as string).topics.bridge;
    return posts.map((post: { seenAt: string | null }) => Boolean(post.seenAt));
  };

  test('is seen in the Watched tab too, and stays, dimmed, until the panel closes', async ({
    page,
    fake,
  }) => {
    await readFirst(page);
    await expect.poll(() => seenInTopic(fake)).toEqual([true, false]);
    await expect(heading(page, 'Topic:')).toContainText('1 new post');
    await press(page, 'k');
    await expect(row(page, 'Bridge 1.')).toHaveClass(IS_READ);
    await expect(summary(page)).toHaveText('1 new');
    await press(page, 'Escape');
    await press(page, 'b');
    await press(page, 'Enter');
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(row(page, 'Bridge 2.')).toBeVisible();
    await press(page, 'Escape');
    await press(page, 'Alt+w');
    await expect(
      page.locator('[data-testid="notificationsScreen"] .bsky-nav-watched-panel')
    ).toContainText('1 new');
  });

  test('is not brought back by Undo once the panel has closed', async ({ page }) => {
    await readFirst(page);
    await press(page, 'Home');
    await press(page, 'x');
    await expect(rowsOf(page)).toHaveCount(0);
    await press(page, 'Escape');
    await page.locator('.bsky-nav-mute-toast-undo').click();
    await expect(summary(page)).toContainText('1 new');
    await press(page, 'b');
    await press(page, 'Enter');
    await expect(rowsOf(page)).toHaveCount(1);
    await expect(row(page, 'Bridge 2.')).toBeVisible();
  });

  test.describe('without an app password', () => {
    test.use({ settings: { ...SETTINGS, ...SIGNED_OUT } });

    test('opens, with Like and Repost off and the reason', async ({ page, fake }) => {
      await readFirst(page);
      const { likeCount } = fake.world.posts.get(refs.topic[0])!;
      await expect(likeButton(page)).toHaveAttribute('aria-disabled', 'true');
      await expect(likeButton(page)).toHaveAttribute('title', /App Password in Settings/);
      await likeButton(page).focus();
      await press(page, 'Enter');
      await expect(page.locator('.bsky-nav-status-toast')).toContainText('App Password');
      await button(page, /^Repost or quote/).click();
      await expect(repostMenu(page).getByRole('menuitem').first()).toHaveAttribute(
        'aria-disabled',
        'true'
      );
      expect(fake.world.posts.get(refs.topic[0])!.likeCount).toBe(likeCount);
    });

    test('one only for people signed in is not shown', async ({ page }) => {
      await page.route(GET_POSTS, (route) => {
        const author = { did: 'did:plc:x', handle: 'orla.test', displayName: 'Orla' };
        const posts = new URL(route.request().url()).searchParams.getAll('uris').map((uri) => ({
          uri,
          cid: 'c',
          author: { ...author, labels: [{ val: '!no-unauthenticated' }] },
          record: { text: 'Only for some.', createdAt: timeAgo(20) },
          indexedAt: timeAgo(20),
        }));
        return route.fulfill({
          json: { posts },
          headers: { 'access-control-allow-origin': '*' },
        });
      });
      await openPanel(page);
      await press(page, 'Enter');
      await press(page, 'j');
      await expect(reading(page)).toContainText("Couldn't load this post");
      await expect(reading(page)).not.toContainText('Only for some.');
      await expect(openLink(page)).toBeVisible();
    });
  });

  test.describe('with badges on', () => {
    test.use({
      settings: { ...SETTINGS, topicBadges: true, showReplySidecar: true },
      // The topic lists a feed post as well, which shows that the badges have come. From the start,
      // as the topic is read soon after the page loads, and then not for 10 minutes
      world: makeWorld().withEdit((w: World, made: object) => {
        const { feed, topic: listed } = made as typeof refs;
        w.topicFeeds.get('bridge')!.push(feed[0], ...listed);
        return {};
      }),
    });

    test("a badge goes to the page's posts, not to the panel's", async ({ page }) => {
      await expect
        .poll(
          async () => {
            await page.clock.fastForward(1000);
            return page.locator('main .bsky-nav-topic-badge').count();
          },
          { timeout: 30_000, intervals: [100] }
        )
        .toBeGreaterThan(0);
      await readFirst(page);
      // Coming back to the tab has every badge looked at anew
      await page.evaluate(() => document.dispatchEvent(new Event('bsky-nav-tags-changed')));
      await drawn(page);
      await expect(page.locator('main .bsky-nav-topic-badge').first()).toBeVisible();
      await expect(panelOf(page).locator('.bsky-nav-topic-badge')).toHaveCount(0);
    });
  });
});

test.describe('a post in two watched topics', () => {
  test.use({ gmValues: TWO_TOPICS });

  const bridge = (page: Page) => heading(page, 'Kerch Bridge attack');
  const navy = (page: Page) => heading(page, 'Black Sea navy');
  const seenIn = async (fake: Fake, id: string) => {
    const { posts } = JSON.parse((await fake.gm())[TOPICS_KEY] as string).topics[id];
    return posts.map((post: { seenAt: string | null }) => Boolean(post.seenAt));
  };

  /** Open the panel and both topics; the focus is on the first one's heading. */
  async function openBoth(page: Page) {
    await openPanel(page);
    await expect(summary(page)).toHaveText('2 new');
    await mainOf(navy(page)).click();
    await mainOf(bridge(page)).click();
    await expect(row(page, 'Bridge 1.')).toHaveCount(2);
    await expect(row(page, 'Bridge 2.')).toHaveCount(1);
  }

  test('read in one, it is read in the other, until the panel closes', async ({ page, fake }) => {
    await openBoth(page);
    await mainOf(row(page, 'Bridge 1.').first()).click();
    await expect(postIn(page)).toBeVisible();
    await expect(navy(page)).not.toContainText('new post');
    await expect(summary(page)).toHaveText('1 new');
    await expect(row(page, 'Bridge 1.')).toHaveCount(2);
    expect(await seenIn(fake, 'bridge')).toEqual([true, false]);
    expect(await seenIn(fake, 'navy')).toEqual([true, true]);
    // The one seen in the second topic an hour ago doesn't come back there
    await mainOf(row(page, 'Bridge 2.')).click();
    await expect(summary(page)).toHaveAttribute('aria-label', "What's new, nothing new");
    await expect(summary(page)).toHaveText('');
    await expect(row(page, 'Bridge 2.')).toHaveCount(1);
    await expect(rowsOf(page)).toHaveCount(3);
    await press(page, 'Escape');
    await expect(summary(page)).toHaveAttribute('aria-expanded', 'false');
    await press(page, 'b');
    await expect(panelOf(page)).toHaveText(/^\s*Nothing new\s*$/, { useInnerText: true });
  });

  test('removed from one, it goes from the other, also once it is read', async ({ page, fake }) => {
    await openBoth(page);
    // Read, and so listed only until the panel closes
    await mainOf(row(page, 'Bridge 1.').first()).click();
    await expect(summary(page)).toHaveText('1 new');
    await press(page, 'x');
    await expect(row(page, 'Bridge 1.')).toHaveCount(0);
    await expect(navy(page)).toHaveCount(0);
    expect(await seenIn(fake, 'navy')).toEqual([true, true]);
  });

  test('"Mark all" on one covers it in the other, and Undo brings both back', async ({
    page,
    fake,
  }) => {
    await openBoth(page);
    await bridge(page)
      .getByRole('button', { name: /^Mark all/ })
      .click();
    await expect(rowsOf(page)).toHaveCount(0);
    await expect(navy(page)).toHaveCount(0);
    expect(await seenIn(fake, 'navy')).toEqual([false, true]);
    await page.locator('.bsky-nav-mute-toast-undo').click();
    await expect(row(page, 'Bridge 1.')).toHaveCount(2);
    await expect(summary(page)).toHaveText('2 new');

    await navy(page)
      .getByRole('button', { name: /^Mark all/ })
      .click();
    await expect(navy(page)).toHaveCount(0);
    await expect(bridge(page)).toContainText('1 new post');
    await page.clock.fastForward(11 * 1000);
    await expect.poll(() => seenIn(fake, 'bridge')).toEqual([true, false]);
    expect(await seenIn(fake, 'navy')).toEqual([true, true]);
  });
});

test.describe("with bsky.app's own copy on Notifications", () => {
  test.use({
    world: makeWorld().withEdit((w: World, made: object) => {
      const { replies } = made as typeof refs;
      // The page lists the last reply as made to one of the reader's posts
      const mine = w.addPost({ author: w.me, minutesAgo: 90, text: 'Mine.', timeline: false });
      w.notifications.push({
        uri: replies[5],
        author: 'tobias.test',
        reason: 'reply',
        reasonSubject: mine,
        indexedAt: timeAgo(10),
        isRead: true,
      });
      return {};
    }),
  });

  /** bsky.app's item, which has no link to the post. */
  const theirs = (page: Page) => page.locator('[data-testid^="notification-reply-"]');
  const postOf = (fake: Fake) => fake.world.posts.get(refs.replies[5])!;

  /** The records of one kind made from now on. */
  function created(page: Page, kind: 'like' | 'repost') {
    const made: string[] = [];
    page.on('request', (request) => {
      if (!request.url().includes('com.atproto.repo.createRecord')) return;
      if (request.postData()?.includes(`"app.bsky.feed.${kind}"`)) made.push(request.url());
    });
    return made;
  }

  test.beforeEach(async ({ page }) => {
    await goToNotifications(page);
    await expect(theirs(page).getByTestId('likeBtn')).toBeVisible();
    await openPanel(page);
    await mainOf(row(page, 'Sixth:')).click();
    await expect(postIn(page)).toBeVisible();
  });

  test('a like shows on both, whichever was pressed', async ({ page, fake }) => {
    const { likeCount } = postOf(fake);
    const likes = created(page, 'like');
    const native = theirs(page).getByTestId('likeBtn');
    await likeButton(page).click();
    await expect(native).toHaveAccessibleName(`Unlike (${likeCount + 1} likes)`);
    await expect(likeButton(page)).not.toHaveClass(/pending/);
    await expect.poll(() => postOf(fake).likeCount).toBe(likeCount + 1);
    await native.click();
    await expect(likeButton(page)).toHaveAccessibleName(`Like (${likeCount} likes)`);
    await expect.poll(() => postOf(fake).likeCount).toBe(likeCount);
    await native.click();
    await expect(likeButton(page)).toHaveAccessibleName(`Unlike (${likeCount + 1} likes)`);
    await expect.poll(() => postOf(fake).likeCount).toBe(likeCount + 1);
    await likeButton(page).click();
    await expect(native).toHaveAccessibleName(`Like (${likeCount} likes)`);
    await expect.poll(() => postOf(fake).likeCount).toBe(likeCount);
    expect(likes).toHaveLength(2);
  });

  test('a repost too', async ({ page, fake }) => {
    const { repostCount, quoteCount } = postOf(fake);
    const reposts = created(page, 'repost');
    const ours = button(page, /epost or quote post \(/);
    const native = theirs(page).getByTestId('repostBtn');
    await ours.click();
    await repostMenu(page).getByRole('menuitem', { name: 'Repost' }).click();
    await expect(native).toHaveText(String(repostCount + quoteCount + 1));
    await expect(ours).toHaveAttribute('data-on', 'true');
    await expect(ours).not.toHaveClass(/pending/);
    await expect(ours).toBeFocused();
    await native.click();
    await page.getByTestId('repostDropdownRepostBtn').click();
    await expect(ours).toHaveAttribute('data-on', 'false');
    await expect.poll(() => postOf(fake).repostCount).toBe(repostCount);
    expect(reposts).toHaveLength(1);
  });
});

test("a like shows on bsky.app's copy in a search too, whose items link to their posts", async ({
  page,
  fake,
}) => {
  // The fake finds posts by filters only, not by words
  await page.route('**/xrpc/app.bsky.feed.searchPostsV2?query=*', (route) => {
    const url = new URL(route.request().url());
    url.searchParams.delete('query');
    url.searchParams.set('threadRootUri', refs.feed[0]);
    return route.fallback({ url: url.href });
  });
  await page.goto('https://bsky.app/search?q=reply&tab=latest');
  // It quotes another post, whose time is in the item too
  const native = page
    .getByRole('link')
    .filter({ hasText: 'Third:', has: page.getByTestId('likeBtn') })
    .getByTestId('likeBtn');
  await expect(native).toBeVisible();
  await openPanel(page);
  await mainOf(row(page, 'Third:')).click();
  await likeButton(page).click();
  await expect(native).toHaveAccessibleName(/^Unlike/);
  await expect(likeButton(page)).not.toHaveClass(/pending/);
  await expect.poll(() => fake.world.posts.get(refs.replies[2])!.viewer.like).toBeTruthy();
  await native.click();
  await expect(likeButton(page)).toHaveAccessibleName(/^Like/);
  await expect.poll(() => fake.world.posts.get(refs.replies[2])!.viewer.like).toBeUndefined();
});

test.describe('with the post in the feed left behind', () => {
  test.use({ gmValues: watch([entry(refs.feed[2])]) });

  test('a like made on Notifications is there on going back', async ({ page, fake }) => {
    await goToNotifications(page);
    await openPanel(page);
    await press(page, 'j');
    await likeButton(page).click();
    await expect.poll(() => fake.world.posts.get(refs.feed[2])!.viewer.like).toBeTruthy();
    await expect(likeButton(page)).not.toHaveClass(/pending/);
    await page.locator('nav a[href="/"]').first().click();
    await expect(
      page
        .locator('[data-testid^="feedItem-by-"]')
        .filter({ hasText: '(post 3)' })
        .getByTestId('likeBtn')
    ).toHaveAccessibleName(/^Unlike/);
  });
});

for (const kind of ['like', 'repost'] as const) {
  test(`a ${kind} the server has already is not made again`, async ({ page, fake }) => {
    await goToNotifications(page);
    await openPanel(page);
    await mainOf(row(page, 'Sixth:')).click();
    await expect(postIn(page)).toBeVisible();
    // Made on another device since, with one by somebody else
    const post = fake.world.posts.get(refs.replies[5])!;
    const count = post[`${kind}Count`] + 2;
    post.viewer[kind] = `at://${fake.world.me}/app.bsky.feed.${kind}/elsewhere`;
    post[`${kind}Count`] = count;
    const writes: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('com.atproto.repo.createRecord')) writes.push(request.url());
    });
    const ours = reading(page).locator(`button[data-action="${kind}"]`);
    await ours.click();
    if (kind === 'repost') {
      await repostMenu(page).getByRole('menuitem', { name: 'Repost' }).click();
    }
    await expect(ours).toHaveAttribute('data-record-uri', post.viewer[kind]);
    await expect(ours).not.toHaveClass(/pending/);
    await expect(ours).toHaveAttribute('data-count', String(count));
    expect(writes).toEqual([]);
  });
}

test.describe('the list, at a small height,', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 500 });
    await openPanel(page);
  });
  const scrolled = (page: Page) => listOf(page).evaluate((el) => el.scrollTop);

  test('stays where it is as text in the open post is pressed or selected', async ({ page }) => {
    await mainOf(row(page, 'Tall:')).click();
    await expect(postIn(page).locator('img').last()).toHaveJSProperty('complete', true);
    // Past the row, with some text still in view
    await listOf(page).evaluate((el) => (el.scrollTop += 50));
    const before = await scrolled(page);
    const text = postIn(page).locator('.sidecar-post-content');
    const box = (await text.boundingBox())!;
    const y = box.y + box.height - 10;
    await page.mouse.click(box.x + 60, y);
    await drawn(page);
    expect(await scrolled(page)).toBe(before);
    await page.mouse.move(box.x + 5, y);
    await page.mouse.down();
    await page.mouse.move(box.x + 100, y, { steps: 4 });
    await page.mouse.up();
    await drawn(page);
    expect(await scrolled(page)).toBe(before);
    expect(await page.evaluate(() => getSelection()!.toString().length)).toBeGreaterThan(5);
    // The keys still go on from the row
    await press(page, 'j');
    await expect(mainOf(row(page, 'Sixth:'))).toBeFocused();
  });

  test('is not moved by the image of a post left before it loaded', async ({ page }) => {
    let load = () => {};
    const held = new Promise<void>((resolve) => (load = resolve));
    await page.route('**/img/feed_thumbnail/**', async (route) => {
      await held;
      await route.fallback();
    });
    await mainOf(row(page, 'Tall:')).click();
    const image = await postIn(page).locator('.sidecar-embed-image img').elementHandle();
    await mainOf(row(page, 'Second:')).click();
    await expect(postIn(page).locator('.sidecar-post-content')).toHaveText(MENTION);
    // Only the top of the row left is in view: showing all of it would scroll the list
    const top = await topOf(row(page, 'Tall:'));
    const list = (await listOf(page).boundingBox())!;
    await listOf(page).evaluate((el, by) => (el.scrollTop += by), top - list.y - list.height + 10);
    await expect(row(page, 'Tall:')).not.toBeInViewport({ ratio: 0.8 });
    await expect(row(page, 'Tall:')).toBeInViewport();
    const before = await scrolled(page);
    load();
    await expect.poll(() => image!.evaluate((el: HTMLImageElement) => el.complete)).toBe(true);
    await drawn(page);
    expect(await scrolled(page)).toBe(before);
  });
});

test('the list keeps its height while the repost menu is open', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await openPanel(page);
  await press(page, 'j');
  await expect(postIn(page).locator('.sidecar-embed-image img')).toHaveJSProperty('complete', true);
  await press(page, 'End');
  await expect(postIn(page).locator('.sidecar-post-content')).toHaveText('Sixth: short.');
  const height = async () => (await panelOf(page).boundingBox())!.height;
  // The first post needed more room than what is listed now
  const before = await height();
  const listed = await listOf(page).evaluate((el) =>
    [...el.children].reduce((sum, item) => sum + item.getBoundingClientRect().height, 0)
  );
  expect((await listOf(page).boundingBox())!.height).toBeGreaterThan(listed + 20);
  await button(page, /^Repost or quote/).focus();
  await press(page, 'Enter');
  const item = repostMenu(page).getByRole('menuitem').first();
  await expect(item).toBeFocused();
  await page.mouse.move(5, 5);
  await page.clock.fastForward(61 * 1000);
  await expect(row(page, 'First:').locator('.bsky-nav-bar-time')).toHaveText('6m');
  await expect(item).toBeFocused();
  expect(await height()).toBeCloseTo(before, 0);
});
