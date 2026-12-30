/**
 * Searches for more posts in watched topics, against the fake Bluesky: posts that quote a topic's
 * posts, share its links or reply to them, their labels, the digest and both settings.
 *
 * A round reads the watched topics' feeds, shows what is due, and only then searches, with 2
 * seconds between requests (src/topics/TopicPoller.js). `nextRound` jumps to a round and
 * `searched` moves the clock along until its search is stored, so no test depends on how long
 * that takes. A jump past the next round would end the searches of the one before. That something
 * was not searched for is proved by giving a round far more time than its searches take, and by
 * finding it once the setting is on.
 */

import type { Locator, Page, Request } from '@playwright/test';
import { FAKE_PDS, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const TOPICS_KEY = 'bluesky_navigator_topic_watches';
const MEMORY_KEY = 'bluesky_navigator_topic_memory';
const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Past the next round. */
const ROUND = 11 * MINUTE;
/** Past the least time between a quiet topic's alerts (an hour). */
const DUE = 61 * MINUTE;

const PANEL = '[data-testid="notificationsScreen"] .bsky-nav-watched-panel';
const NAME = 'Kerch Bridge attack';
const STORY = 'https://news.example.test/2026/bridge-attack-explained';
const CARD = { type: 'external', uri: STORY, title: 'The attack explained', description: 'News.' };
/** Toasts stay until dismissed, so a jump of the clock can't time one out unseen. */
const KEEP_TOASTS = { toastDuration: 10 };

/** A topic whose posts nobody has quoted or answered yet; three accounts share a link in it. */
const world = () =>
  worldBuilder()
    .withAccounts(6)
    .withFeed(5)
    .withTrends([{ id: 'bridge', name: NAME, category: 'politics' }])
    .withEdit((built) => {
      const add = (author: string, minutesAgo: number, text: string, more = {}) =>
        built.addPost({ author, minutesAgo, text, quoteCount: 0, timeline: false, ...more });
      const opening = add('orla.test', 86, 'What happened at the strait.');
      const shared = ['tobias.test', 'pellmill.test', 'sunita.test'].map((author) =>
        add(author, 85, `The story, from ${author}.`, { embed: CARD })
      );
      built.topicFeeds.set('bridge', [...shared, opening]);
      return { opening };
    });

test.use({ world: world(), settings: KEEP_TOASTS, persistGm: true });

type TopicPost = { text: string; via?: string };
type TopicWatch = {
  baselined: boolean;
  lastCheckedAt: string | null;
  searchedAt: string | null;
  posts: TopicPost[];
};

const pageNow = (page: Page) => page.evaluate(() => Date.now());

/** A JSON value the script has stored. */
const stored = (page: Page, key: string) =>
  page.evaluate((name) => {
    const { __fakeGm: gm } = window as unknown as {
      __fakeGm: { dump(): Record<string, string | undefined> };
    };
    return JSON.parse(gm.dump()[name] ?? 'null');
  }, key);

const topicWatch = async (page: Page): Promise<TopicWatch | undefined> =>
  (await stored(page, TOPICS_KEY))?.topics?.bridge;
const timeIn = async (page: Page, field: 'lastCheckedAt' | 'searchedAt') =>
  Date.parse((await topicWatch(page))?.[field] ?? '') || 0;

const panelOf = (page: Page) => page.locator(PANEL);
const watchedTopic = (page: Page) =>
  panelOf(page).locator('[data-topic-section="watched"] [data-topic-id="bridge"]');
const toggleOf = (topic: Locator) => topic.locator('[data-topic-action="toggle"]');
const postsOf = (topic: Locator) => topic.locator('[data-topic-post]');
const textsOf = (topic: Locator) => topic.locator('.bsky-nav-watched-reply-text');
const topicToast = (page: Page, text: string) =>
  page.locator('.bsky-nav-toast[data-toast-kind="topic"]').filter({ hasText: text });

/** The listed posts, each as its text and its label, if it has one. */
const listed = (page: Page) => () =>
  postsOf(watchedTopic(page)).evaluateAll((els) =>
    els.map((el) =>
      ['.bsky-nav-watched-reply-text', '.bsky-nav-watched-topic-via']
        .map((selector) => el.querySelector(selector)?.textContent?.trim())
        .filter(Boolean)
        .join(' | ')
    )
  );

/** Open the Watched tab from Home. */
async function openPanel(page: Page) {
  await new FeedPage(page).pressKey('Alt+w');
  await expect(page).toHaveURL(/\/notifications#watched$/);
  await expect(panelOf(page)).toBeVisible();
}

/** Back to Home by its nav link, without a page load. */
async function goHome(page: Page) {
  await page.locator("nav a[aria-label='Home']").first().click();
  await expect(page).toHaveURL('https://bsky.app/');
  await expect.poll(selectedNumber(new FeedPage(page))).not.toBeNull();
}

/** Watch the topic by its bell and wait for its first check. Leaves the Watched tab open. */
async function watchTopic(page: Page) {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  await expect.poll(async () => Boolean((await stored(page, MEMORY_KEY))?.ids?.bridge)).toBe(true);
  await openPanel(page);
  await panelOf(page)
    .locator('[data-topic-section="trending"] [data-topic-id="bridge"] button[aria-pressed]')
    .click();
  await expect.poll(async () => (await topicWatch(page))?.baselined).toBe(true);
}

/** Jump to a round, wait until it has read the topic's feed, and return when it began. */
async function nextRound(page: Page, ms = ROUND) {
  const before = await pageNow(page);
  await page.clock.fastForward(ms);
  await expect.poll(() => timeIn(page, 'lastCheckedAt')).toBeGreaterThan(before);
  return before;
}

/** Move the clock along, over the gaps between requests, until `isDone`. */
async function advanceUntil(page: Page, isDone: () => boolean | Promise<boolean>) {
  await expect
    .poll(
      async () => {
        await page.clock.fastForward(SECOND);
        return isDone();
      },
      { timeout: 30_000, intervals: [200] }
    )
    .toBe(true);
}

/** Go through a round and its search for quotes and links. */
async function searched(page: Page) {
  const before = await nextRound(page);
  await advanceUntil(page, async () => (await timeIn(page, 'searchedAt')) > before);
}

/**
 * Give a round that has read the topic's feed a minute more, several times what its searches
 * take, letting the page's requests be answered at each step.
 */
async function letSearchesRun(page: Page) {
  for (let i = 0; i < 20; i++) {
    await page.clock.fastForward(3 * SECOND);
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    );
  }
}

/** The searches asked for from now on, in any tab. */
function recordSearches(page: Page) {
  const requests: Request[] = [];
  page.context().on('request', (request) => {
    if (request.method() === 'GET' && request.url().includes('app.bsky.feed.searchPostsV2')) {
      requests.push(request);
    }
  });
  const filterOf = (request: Request) => {
    const { searchParams } = new URL(request.url());
    return ['embeddedAtUris', 'urls', 'threadRootUri'].filter((name) => searchParams.has(name));
  };
  return { requests, filters: () => requests.flatMap(filterOf) };
}

const JUST_NOW = { quoteCount: 0, timeline: false, likeCount: 40 };
const openingOf = (fake: Fake) => (fake.refs as unknown as { opening: string }).opening;

/** Write posts that refer to the topic's, from a second on, a second apart, none in its feed. */
async function addRelated(
  page: Page,
  fake: Fake,
  { author = 'marlowe.test', kinds = ['quote', 'link', 'reply'], suffix = '' } = {}
) {
  const now = await pageNow(page);
  const opening = openingOf(fake);
  const specs = {
    quote: { text: 'Worth quoting.', embed: { type: 'quote', uri: opening } },
    link: { text: 'Worth sharing.', embed: CARD },
    reply: { text: 'My answer to that.', replyTo: opening },
  };
  kinds.forEach((kind, i) => {
    const { text, ...spec } = specs[kind as keyof typeof specs];
    const createdAt = new Date(now + (i + 1) * SECOND).toISOString();
    fake.world.addPost({ ...JUST_NOW, author, createdAt, text: text + suffix, ...spec });
  });
}

/** Write a post into the topic's feed, liked less than those of `addRelated`. */
async function addListed(page: Page, fake: Fake, text: string) {
  const createdAt = new Date(await pageNow(page)).toISOString();
  const spec = { ...JUST_NOW, likeCount: 0, author: 'tobias.test', createdAt, text };
  fake.world.topicFeeds.get('bridge')!.unshift(fake.world.addPost(spec));
}

/** Open the Topics tab of the script's settings, on Home. */
async function openSettings(page: Page) {
  await new FeedPage(page).pressKey('Alt+.');
  const modal = page.locator('.config-modal');
  await modal.getByRole('tab', { name: 'Topics' }).click();
  return {
    search: modal.getByRole('checkbox', { name: 'Find more posts in watched topics' }),
    replies: modal.getByRole('checkbox', { name: "Include replies to the topic's posts" }),
    save: async () => {
      await modal.getByRole('button', { name: /Save/i }).click();
      await expect(modal).toBeHidden();
    },
  };
}

test.describe('with the settings as they come', () => {
  test('a quote and a shared link are listed with labels and count in the digest', async ({
    page,
    fake,
  }) => {
    const { requests, filters } = recordSearches(page);
    await watchTopic(page);
    await goHome(page);
    await addListed(page, fake, 'From the topic itself.');
    await addRelated(page, fake);
    await searched(page);
    await nextRound(page, DUE);

    const toast = topicToast(page, `${NAME}: 3 new posts`);
    // Liked least, but the only one Bluesky lists
    await expect(toast).toContainText('From the topic itself.');
    await toast.locator('.bsky-nav-toast-author').click();
    await expect
      .poll(listed(page))
      .toEqual([
        'Worth sharing. | Shared link',
        'Worth quoting. | Quote',
        'From the topic itself.',
      ]);

    // The replies are left out by default, so nothing asked for them
    expect([...new Set(filters())].sort()).toEqual(['embeddedAtUris', 'urls']);
    for (const request of requests) {
      const url = new URL(request.url());
      expect(url.origin).toBe(FAKE_PDS);
      expect(url.searchParams.get('sort')).toBe('recent');
      const headers = await request.allHeaders();
      expect(headers.authorization).toMatch(/^Bearer /);
      expect(headers['atproto-proxy']).toBe('did:web:api.bsky.app#bsky_appview');
    }
  });

  test('replies are listed once their setting is on', async ({ page, fake }) => {
    const { filters } = recordSearches(page);
    await watchTopic(page);
    await goHome(page);
    await addRelated(page, fake);
    await searched(page);
    await letSearchesRun(page);
    expect(filters()).not.toContain('threadRootUri');

    const settings = await openSettings(page);
    await expect(settings.search).toBeChecked();
    await expect(settings.replies).not.toBeChecked();
    await settings.replies.check();
    await settings.save();
    await nextRound(page);
    await advanceUntil(page, async () => (await topicWatch(page))!.posts.length === 3);
    await openPanel(page);
    await expect(watchedTopic(page)).toContainText('3 new');
    await toggleOf(watchedTopic(page)).click();
    await expect
      .poll(listed(page))
      .toEqual([
        'My answer to that. | Reply',
        'Worth sharing. | Shared link',
        'Worth quoting. | Quote',
      ]);
  });

  test('all pages of quotes are read with the login', async ({ page, fake }) => {
    const { requests } = recordSearches(page);
    await watchTopic(page);
    await addQuotes(page, fake, 101);
    await searched(page);
    await expect(watchedTopic(page)).toContainText('101 new');
    const quotePages = requests.filter((request) => request.url().includes('embeddedAtUris'));
    expect(quotePages.map((r) => new URL(r.url()).searchParams.has('cursor'))).toEqual([
      false,
      true,
    ]);
  });
});

/** Write this many quotes of the topic's opening post, a second apart. */
async function addQuotes(page: Page, fake: Fake, count: number) {
  const now = await pageNow(page);
  for (let i = 1; i <= count; i++) {
    fake.world.addPost({
      ...JUST_NOW,
      author: 'marlowe.test',
      createdAt: new Date(now + i * SECOND).toISOString(),
      text: `Quote number ${i}.`,
      embed: { type: 'quote', uri: openingOf(fake) },
    });
  }
}

test.describe('muted authors', () => {
  test.use({ settings: { ...KEEP_TOASTS, topicReplies: true } });

  test("a muted author's posts are neither listed nor counted", async ({ page, fake }) => {
    fake.world.mutes.add(fake.world.resolve('harborradio.test'));
    const { filters } = recordSearches(page);
    await watchTopic(page);
    await addRelated(page, fake, { author: 'harborradio.test', suffix: ' (muted)' });
    await addRelated(page, fake);
    await searched(page);
    await advanceUntil(page, async () => (await topicWatch(page))!.posts.length >= 3);
    await letSearchesRun(page);
    expect([...new Set(filters())].sort()).toEqual(['embeddedAtUris', 'threadRootUri', 'urls']);

    // Not merely flagged later: a digest and an opened list check the authors again
    const texts = ['My answer to that.', 'Worth quoting.', 'Worth sharing.'];
    expect((await topicWatch(page))!.posts.map((p) => p.text).sort()).toEqual(texts);
    await expect(watchedTopic(page)).toContainText('3 new');
    await goHome(page);
    await nextRound(page, DUE);
    const toast = topicToast(page, `${NAME}: 3 new posts`);
    await toast.locator('.bsky-nav-toast-author').click();
    await expect(postsOf(watchedTopic(page))).toHaveCount(3);
    await expect(watchedTopic(page)).not.toContainText('(muted)');
  });
});

test.describe('a search that fails', () => {
  /** Answer the searches with this error, in the fake's place, until the returned function is called. */
  async function failSearches(page: Page, status: number, error: string) {
    const url = /\/xrpc\/app\.bsky\.feed\.searchPostsV2\?/;
    await page.route(url, (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fallback()
        : route.fulfill({
            status,
            headers: { 'access-control-allow-origin': '*' },
            json: { error, message: 'No.' },
          })
    );
    return () => page.unroute(url);
  }

  test("leaves the feed's posts listed, and later rounds search again", async ({ page, fake }) => {
    const { requests } = recordSearches(page);
    const restore = await failSearches(page, 500, 'InternalServerError');
    await watchTopic(page);
    await addListed(page, fake, 'From the topic itself.');
    await addRelated(page, fake);
    await nextRound(page);
    await advanceUntil(page, () => requests.length >= 2);
    await letSearchesRun(page);
    expect((await topicWatch(page))!.searchedAt).toBeNull();
    await expect(watchedTopic(page)).toContainText('1 new');
    await toggleOf(watchedTopic(page)).click();
    await expect.poll(listed(page)).toEqual(['From the topic itself.']);

    await restore();
    await searched(page);
    await expect(watchedTopic(page)).toContainText('2 new');
  });

  test('as invalid is not tried again until the page is loaded again', async ({ page, fake }) => {
    const { requests } = recordSearches(page);
    const restore = await failSearches(page, 400, 'InvalidRequest');
    await watchTopic(page);
    await addListed(page, fake, 'From the topic itself.');
    await addRelated(page, fake);
    await nextRound(page);
    await advanceUntil(page, () => requests.length > 0);
    await restore();
    for (let i = 0; i < 2; i++) {
      await letSearchesRun(page);
      await nextRound(page);
    }
    await letSearchesRun(page);
    expect(requests).toHaveLength(1);
    await expect(watchedTopic(page)).toContainText('1 new');

    await page.reload();
    await expect(watchedTopic(page)).toBeVisible();
    await searched(page);
    await expect(watchedTopic(page)).toContainText('3 new');
  });
});

test.describe('without a login', () => {
  test.use({ settings: { ...KEEP_TOASTS, atprotoIdentifier: '', atprotoPassword: '' } });

  test('the first page is listed, asked for without credentials', async ({ page, fake }) => {
    const { requests } = recordSearches(page);
    await watchTopic(page);
    // The fake refuses a second page, which would fail the test
    await addQuotes(page, fake, 101);
    await searched(page);
    await letSearchesRun(page);
    await expect(watchedTopic(page)).toContainText('100 new');
    await toggleOf(watchedTopic(page)).click();
    await expect(postsOf(watchedTopic(page)).first()).toContainText('Quote number 101.');
    await expect(
      postsOf(watchedTopic(page)).first().locator('.bsky-nav-watched-topic-via')
    ).toHaveText('Quote');

    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(new URL(request.url()).origin).toBe('https://api.bsky.app');
      const headers = await request.allHeaders();
      expect(headers).not.toHaveProperty('authorization');
      expect(headers).not.toHaveProperty('cookie');
    }
  });
});

test.describe('the settings', () => {
  test.describe('with both off', () => {
    test.use({ settings: { ...KEEP_TOASTS, topicSearch: false, topicReplies: false } });

    test('nothing is searched for until one is turned on', async ({ page, fake }) => {
      const { requests } = recordSearches(page);
      await watchTopic(page);
      await goHome(page);
      await addRelated(page, fake);
      for (let i = 0; i < 2; i++) {
        await nextRound(page);
        await letSearchesRun(page);
      }
      expect(requests).toEqual([]);
      expect((await topicWatch(page))!.posts).toEqual([]);

      const settings = await openSettings(page);
      await settings.search.check();
      await settings.save();
      await searched(page);
      expect((await topicWatch(page))!.posts.map((p) => p.via).sort()).toEqual(['link', 'quote']);
    });
  });

  test('are kept after a reload, and replies work without the other', async ({ page, fake }) => {
    await watchTopic(page);
    await goHome(page);
    const settings = await openSettings(page);
    await settings.search.uncheck();
    await settings.replies.check();
    await settings.save();

    await page.reload();
    await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached();
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    const kept = await openSettings(page);
    await expect(kept.search).not.toBeChecked();
    await expect(kept.replies).toBeChecked();
    await kept.save();

    const { filters } = recordSearches(page);
    await addRelated(page, fake);
    await nextRound(page);
    await advanceUntil(page, async () => (await topicWatch(page))!.posts.length > 0);
    await letSearchesRun(page);
    expect(filters()).toEqual(['threadRootUri']);
    expect((await topicWatch(page))!.posts.map((p) => p.via)).toEqual(['reply']);
  });
});
