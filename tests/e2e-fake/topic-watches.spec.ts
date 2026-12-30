/**
 * Watched topics against the fake Bluesky: the topic sections of the Watched tab on the
 * Notifications page, new posts found by the script's own rounds, and the toasts for them and for
 * new trending topics.
 *
 * As in watch-threads.spec.ts, posts and trends are written into the fake's world, then the
 * page's clock jumps past the next round (every 10 minutes, src/topics/TopicPoller.js; the first
 * runs at start). A round reads the trends, then each watched topic, 2 seconds apart. Tests wait
 * for what a round stores, and prove that something did not happen by waiting for a later round.
 *
 * Bluesky's own topic pages aren't in the fake, so tests check links to them and never open one.
 */

import type { Locator, Page } from '@playwright/test';
import {
  NO_LOGIN_IDENTIFIER,
  TRENDING_DID,
  timeAgo,
  worldBuilder,
} from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const TOPICS_KEY = 'bluesky_navigator_topic_watches';
const ROUND_KEY = 'bluesky_navigator_topic_round';
const MEMORY_KEY = 'bluesky_navigator_topic_memory';
const WATCHES_KEY = 'bluesky_navigator_watches';
const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Past the next round. */
const ROUND = 11 * MINUTE;
/** Past the least time between a quiet topic's alerts (an hour). */
const DUE = 61 * MINUTE;

const PANEL = '[data-testid="notificationsScreen"] .bsky-nav-watched-panel';
const SEEN_CLASS = 'bsky-nav-watched-topic-post-seen';
/** The script's request for the trends; bsky.app asks for fewer. */
const SCRIPT_TRENDS = /app\.bsky\.unspecced\.getTrends\?limit=25$/;
const TRENDS = [
  { id: 'bridge', name: 'Kerch Bridge attack', category: 'politics', posts: 2 },
  { id: 'bakeoff', name: 'Bake off final', category: 'entertainment', posts: 2 },
];
/** Toasts stay until dismissed, so a jump of the clock can't time one out unseen. */
const KEEP_TOASTS = { toastDuration: 10 };

const world = (trends: Parameters<ReturnType<typeof worldBuilder>['withTrends']>[0] = TRENDS) =>
  worldBuilder().withAccounts().withFeed(5).withTrends(trends);

test.use({ world: world(), settings: KEEP_TOASTS, persistGm: true });

type TopicPost = { uri: string; text: string; seenAt: string | null; reportedAt: string | null };
type TopicWatch = {
  baselined: boolean;
  lastCheckedAt: string | null;
  endedAt: string | null;
  posts: TopicPost[];
};

const pageNow = (page: Page) => page.evaluate(() => Date.now());

/** A JSON value the script has stored, as this page reads it now. */
const stored = (page: Page, key: string) =>
  page.evaluate((name) => {
    const { __fakeGm: gm } = window as unknown as {
      __fakeGm: { dump(): Record<string, string | undefined> };
    };
    return JSON.parse(gm.dump()[name] ?? 'null');
  }, key);

const topicWatch = async (page: Page, id: string): Promise<TopicWatch | undefined> =>
  (await stored(page, TOPICS_KEY))?.topics?.[id];

/** When a round last read a topic (ms), or 0. */
const checkedAt = async (page: Page, id: string) =>
  Date.parse((await topicWatch(page, id))?.lastCheckedAt ?? '') || 0;

/** When a round last saw a topic on the trending list (ms), or 0. */
const trendSeenAt = async (page: Page, id: string) =>
  Date.parse((await stored(page, MEMORY_KEY))?.ids?.[id]?.lastSeenAt ?? '') || 0;

const panelOf = (page: Page) => page.locator(PANEL);
const section = (page: Page, name: 'watched' | 'trending') =>
  panelOf(page).locator(`[data-topic-section="${name}"]`);
const watchedTopic = (page: Page, id: string) =>
  section(page, 'watched').locator(`[data-topic-id="${id}"]`);
const trendRow = (page: Page, id: string) =>
  section(page, 'trending').locator(`[data-topic-id="${id}"]`);
const bellOf = (row: Locator) => row.locator('button[aria-pressed]');
const toggleOf = (row: Locator) => row.locator('[data-topic-action="toggle"]');
const postsOf = (row: Locator) => row.locator('[data-topic-post]');
const textsOf = (row: Locator) => row.locator('.bsky-nav-watched-reply-text');
const topicToasts = (page: Page) => page.locator('.bsky-nav-toast[data-toast-kind="topic"]');
const topicToast = (page: Page, text: string) => topicToasts(page).filter({ hasText: text });
/** Whether each listed post is dimmed as seen. */
const dimmed = (row: Locator) => () =>
  postsOf(row).evaluateAll((els, name) => els.map((el) => el.classList.contains(name)), SEEN_CLASS);
/** How many of the last round's toasts mention `text`, over several tabs. */
const toastCount = async (pages: Page[], text: string) =>
  (await Promise.all(pages.map((p) => topicToast(p, text).count()))).reduce((a, b) => a + b, 0);
const scrollTop = (page: Page) => page.evaluate(() => Math.round(window.scrollY));

/** Wait for Home's first post to be selected, so that shortcuts work, and for the first round. */
async function ready(page: Page, trendId: string | null = TRENDS[0].id) {
  const feed = new FeedPage(page);
  await expect.poll(selectedNumber(feed)).toBe(1);
  if (trendId) await expect.poll(() => trendSeenAt(page, trendId)).toBeGreaterThan(0);
  return feed;
}

/** Open the Watched tab from Home. */
async function openPanel(page: Page) {
  await new FeedPage(page).pressKey('Alt+w');
  await expect(page).toHaveURL(/\/notifications#watched$/);
  await expect(panelOf(page)).toBeVisible();
}

/** Watch a topic by its bell on the open list, and wait for its first check. */
async function watchTopic(page: Page, id: string) {
  await bellOf(trendRow(page, id)).click();
  await expect(bellOf(trendRow(page, id))).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await topicWatch(page, id))?.baselined).toBe(true);
}

/** Back to Home by its nav link, without a page load. */
async function goHome(page: Page) {
  await page.locator("nav a[aria-label='Home']").first().click();
  await expect(page).toHaveURL('https://bsky.app/');
  await expect.poll(selectedNumber(new FeedPage(page))).not.toBeNull();
}

/** Watch a topic from the list, then go back to Home. */
async function watchFromHome(page: Page, id: string) {
  await ready(page);
  await openPanel(page);
  await watchTopic(page, id);
  await goHome(page);
}

/** Write a post into a topic's feed, on top, made at the page's present time unless told. */
async function addTopicPost(
  page: Page,
  fake: Fake,
  id: string,
  text: string,
  { author = 'tobias.test', at }: { author?: string; at?: number } = {}
) {
  const createdAt = new Date(at ?? (await pageNow(page))).toISOString();
  const uri = fake.world.addPost({ author, createdAt, text, timeline: false });
  fake.world.topicFeeds.get(id)!.unshift(uri);
  return uri;
}

/** Put a new topic at the end of the trending list, with an empty feed. */
function addTrend(fake: Fake, id: string, name: string, category = 'other') {
  fake.world.topicFeeds.set(id, []);
  fake.world.trends.push({
    id,
    name,
    category,
    description: `People are talking about ${name}.`,
    status: 'trending',
    startedAt: timeAgo(1),
  });
}

/** Jump the clock and wait until a round has read `topic`, or has seen `trend` on the list. */
async function jump(page: Page, ms: number, { topic, trend }: { topic?: string; trend?: string }) {
  const before = await pageNow(page);
  await page.clock.fastForward(ms);
  if (topic) await expect.poll(() => checkedAt(page, topic)).toBeGreaterThan(before);
  if (trend) await expect.poll(() => trendSeenAt(page, trend)).toBeGreaterThan(before);
}

/** Change settings in the script's own dialog, on Home. */
async function changeSettings(page: Page, values: Record<string, boolean | string>) {
  await new FeedPage(page).pressKey('Alt+.');
  const modal = page.locator('.config-modal');
  for (const [name, value] of Object.entries(values)) {
    const section = name === 'toastNotifications' ? 'Notifications' : 'Topics';
    await modal.getByRole('tab', { name: section }).click();
    const input = modal.locator(`input[name="${name}"]`);
    if (typeof value === 'boolean') await input.setChecked(value);
    else await input.fill(value);
  }
  await modal.getByRole('button', { name: /Save/i }).click();
  await expect(modal).toBeHidden();
}

/**
 * A stored topic, `bridge`, watched since 3 hours ago and last checked 5 minutes ago, with
 * unreported posts that an earlier visit found: `texts` by author.
 */
function dueTopic(texts: Record<string, string>) {
  const authors = worldBuilder().withAccounts().build();
  const at = timeAgo(5);
  const posts = Object.entries(texts).map(([author, text], i) => ({
    uri: `at://${authors.resolve(author)}/app.bsky.feed.post/due${i}`,
    authorDid: authors.resolve(author),
    authorHandle: author,
    authorName: author,
    authorAvatar: null,
    text,
    indexedAt: at,
    likeCount: 0,
    seenAt: null,
    reportedAt: null,
    unfiltered: false,
    hidden: false,
  }));
  const bridge = {
    topicId: 'bridge',
    name: 'Kerch Bridge attack',
    category: 'politics',
    watchedAt: timeAgo(180),
    updatedAt: at,
    removedAt: null,
    clearedAt: null,
    endedAt: null,
    lastAlertAt: null,
    lastNewestAt: at,
    lastCheckedAt: at,
    baselined: true,
    knownBefore: null,
    known: posts.map((p) => ({ uri: p.uri, at })),
    posts,
  };
  return JSON.stringify({ version: 1, topics: { bridge } });
}
/** The last round, run by a tab since closed `minutesAgo`, so that the next is 10 minutes later. */
const roundRun = (minutesAgo: number) =>
  JSON.stringify({ startedAt: Date.parse(timeAgo(minutesAgo)), tabId: 'closed' });

/** Stored watches of `uris`, each with three unseen replies that only the record knows. */
function watchedThreads(uris: string[]) {
  const records = uris.map((uri, i) => {
    const id = uri.split('/').pop()!;
    const at = timeAgo(10 + i);
    const unseen = [1, 2, 3].map((n) => ({
      uri: `at://did:plc:replier/app.bsky.feed.post/${id}r${n}`,
      rkey: `${id}r${n}`,
      authorDid: 'did:plc:replier',
      authorHandle: 'replier.test',
      authorName: 'Replier',
      authorAvatar: '',
      text: `Reply ${n} to thread ${i + 1}.`,
      indexedAt: at,
    }));
    return {
      postId: id,
      uri,
      url: `/profile/${uri.split('/')[2]}/post/${id}`,
      authorDid: uri.split('/')[2],
      authorHandle: null,
      snippet: `Thread ${i + 1}`,
      watchedAt: timeAgo(600),
      updatedAt: at,
      lastActivityAt: at,
      removedAt: null,
      baselined: true,
      known: unseen.map((r) => r.uri),
      knownBefore: null,
      unseen,
    };
  });
  return JSON.stringify({
    version: 1,
    watches: Object.fromEntries(records.map((r) => [r.postId, r])),
  });
}

test.describe('watching from the list', () => {
  test('the bell adds the topic to the watched ones, and stops it', async ({ page }) => {
    await ready(page);
    await openPanel(page);
    await expect(trendRow(page, 'bridge')).toContainText('Kerch Bridge attack');
    await expect(trendRow(page, 'bridge')).toContainText('politics');
    await expect(section(page, 'watched')).toContainText('No watched topics.');

    await watchTopic(page, 'bridge');
    await expect(watchedTopic(page, 'bridge')).toContainText('Kerch Bridge attack');
    await expect(bellOf(watchedTopic(page, 'bridge'))).toHaveAttribute('aria-pressed', 'true');
    // Posts from before the watch aren't new
    await expect(watchedTopic(page, 'bridge')).not.toContainText(/\d new/);
    await expect(bellOf(trendRow(page, 'bakeoff'))).toHaveAttribute('aria-pressed', 'false');

    await bellOf(watchedTopic(page, 'bridge')).click();
    await expect(watchedTopic(page, 'bridge')).toHaveCount(0);
    await expect(bellOf(trendRow(page, 'bridge'))).toHaveAttribute('aria-pressed', 'false');
  });

  test.describe('with 20 topics watched', () => {
    test.use({
      world: world(
        Array.from({ length: 21 }, (_, i) => ({ id: `t${i}`, name: `Topic ${i}`, posts: 1 }))
      ),
    });

    test('a 21st topic is refused, with the reason by its bell', async ({ page }) => {
      await ready(page, 't0');
      await openPanel(page);
      for (let i = 0; i < 20; i++) {
        await bellOf(trendRow(page, `t${i}`)).click();
        await expect(bellOf(trendRow(page, `t${i}`))).toHaveAttribute('aria-pressed', 'true');
      }
      const last = trendRow(page, 't20');
      await bellOf(last).click();
      await expect(last.getByRole('status')).toHaveText(
        'You can watch up to 20 active topics (50 with ended ones). Stop watching one first.'
      );
      await expect(bellOf(last)).toHaveAttribute('aria-pressed', 'false');
      await expect(section(page, 'watched').locator('[data-topic-id]')).toHaveCount(20);
    });
  });
});

test.describe('new posts in a watched topic', () => {
  test('a topic off the list stays, and its digest opens it with its posts seen', async ({
    page,
    fake,
  }) => {
    await watchFromHome(page, 'bridge');
    fake.world.trends.shift();
    await addTopicPost(page, fake, 'bridge', 'The first new post.');
    await addTopicPost(page, fake, 'bridge', 'The second new post.');
    await jump(page, DUE, { topic: 'bridge' });

    const toast = topicToast(page, 'Kerch Bridge attack: 2 new posts');
    await expect(toast).toBeVisible();
    await toast.locator('.bsky-nav-toast-author').click();

    const topic = watchedTopic(page, 'bridge');
    await expect(toggleOf(topic)).toHaveAttribute('aria-expanded', 'true');
    await expect(topic).toContainText('off the list');
    await expect(trendRow(page, 'bridge')).toHaveCount(0);
    await expect(textsOf(topic)).toHaveText(['The second new post.', 'The first new post.']);
    await expect.poll(dimmed(topic)).toEqual([true, true]);
    await expect(topic).not.toContainText(/\d new/);
    // Its page isn't on the list to link to, so the link is made from the topic's id
    await expect(topic.getByRole('link', { name: /Open topic page/ })).toHaveAttribute(
      'href',
      `/profile/${TRENDING_DID}/feed/bridge`
    );
  });

  test('expanding by keyboard dims 50 posts in place, and "more" lists the rest', async ({
    page,
    fake,
  }) => {
    await ready(page);
    await openPanel(page);
    await watchTopic(page, 'bridge');
    const now = await pageNow(page);
    const texts = Array.from({ length: 60 }, (_, i) => `New post number ${i + 1}.`);
    for (const [i, text] of texts.entries()) {
      await addTopicPost(page, fake, 'bridge', text, { at: now + i * SECOND });
    }
    const newestFirst = [...texts].reverse();
    await jump(page, ROUND, { topic: 'bridge' });

    const topic = watchedTopic(page, 'bridge');
    await expect(topic).toContainText('60 new');
    await toggleOf(topic).focus();
    await page.keyboard.press('Enter');
    await expect(toggleOf(topic)).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(dimmed(topic)).toEqual(Array(50).fill(true));
    // Listed afresh, the ten still unseen would come first
    await expect(topic).toContainText('10 new');
    await expect(textsOf(topic)).toHaveText(newestFirst.slice(0, 50));
    await expect(toggleOf(topic)).toBeFocused();

    const more = topic.getByRole('button', { name: 'and 10 more' });
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(textsOf(topic)).toHaveText(newestFirst);
    await expect.poll(dimmed(topic)).toEqual(Array(60).fill(true));
    await expect(topic).not.toContainText(/\d new/);
    await expect(more).toHaveCount(0);
    await expect(postsOf(topic).nth(50).locator('a')).toBeFocused();

    // One that comes while the topic is open goes on top, not dimmed
    await addTopicPost(page, fake, 'bridge', 'A late post.');
    await jump(page, ROUND, { topic: 'bridge' });
    await expect(textsOf(topic)).toHaveText(['A late post.', ...newestFirst]);
    expect((await dimmed(topic)()).slice(0, 2)).toEqual([false, true]);
  });

  test("a feed that isn't in date order still lists new posts newest first", async ({
    page,
    fake,
  }) => {
    await ready(page);
    await openPanel(page);
    await watchTopic(page, 'bridge');
    const now = await pageNow(page);
    // Each goes on top of the feed
    for (const [text, seconds] of [
      ['The middle one.', 2],
      ['The newest one.', 3],
      ['The oldest one.', 1],
    ] as const) {
      await addTopicPost(page, fake, 'bridge', text, { at: now + seconds * SECOND });
    }
    await jump(page, ROUND, { topic: 'bridge' });
    const topic = watchedTopic(page, 'bridge');
    await expect(topic).toContainText('3 new');
    await toggleOf(topic).click();
    await expect(textsOf(topic)).toHaveText([
      'The newest one.',
      'The middle one.',
      'The oldest one.',
    ]);
  });

  test('a post by an author muted before it was made is neither listed nor counted', async ({
    page,
    fake,
  }) => {
    fake.world.mutes.add(fake.world.resolve('orla.test'));
    await watchFromHome(page, 'bridge');
    await addTopicPost(page, fake, 'bridge', 'From a muted account.', { author: 'orla.test' });
    await addTopicPost(page, fake, 'bridge', 'From someone else.');
    await jump(page, DUE, { topic: 'bridge' });
    const toast = topicToast(page, 'Kerch Bridge attack: 1 new post');
    await expect(toast).toContainText('From someone else.');
    await toast.locator('.bsky-nav-toast-author').click();
    await expect(textsOf(watchedTopic(page, 'bridge'))).toHaveText(['From someone else.']);
  });

  test('muting an author later leaves their posts out of the digest', async ({ page, fake }) => {
    await watchFromHome(page, 'bridge');
    await addTopicPost(page, fake, 'bridge', 'From someone soon muted.', { author: 'orla.test' });
    await addTopicPost(page, fake, 'bridge', 'From someone else.');
    await jump(page, ROUND, { topic: 'bridge' });
    expect((await topicWatch(page, 'bridge'))?.posts).toHaveLength(2);

    fake.world.mutes.add(fake.world.resolve('orla.test'));
    await jump(page, DUE, { topic: 'bridge' });
    const toast = topicToast(page, 'Kerch Bridge attack: 1 new post');
    await expect(toast).toContainText('From someone else.');
    await toast.locator('.bsky-nav-toast-author').click();
    await expect(textsOf(watchedTopic(page, 'bridge'))).toHaveText(['From someone else.']);
  });

  test('muting an author later takes their posts out of an open list', async ({ page, fake }) => {
    await ready(page);
    await openPanel(page);
    await watchTopic(page, 'bridge');
    await addTopicPost(page, fake, 'bridge', 'From someone soon muted.', { author: 'orla.test' });
    await addTopicPost(page, fake, 'bridge', 'From someone else.');
    await jump(page, ROUND, { topic: 'bridge' });
    const topic = watchedTopic(page, 'bridge');
    await toggleOf(topic).click();
    await expect(textsOf(topic)).toHaveCount(2);
    await toggleOf(topic).click();

    fake.world.mutes.add(fake.world.resolve('orla.test'));
    // Past the 10 minutes for which the script remembers who is muted
    await jump(page, ROUND, { topic: 'bridge' });
    await toggleOf(topic).click();
    await expect(textsOf(topic)).toHaveText(['From someone else.']);
    await expect(toggleOf(topic)).toHaveAttribute('aria-expanded', 'true');
  });

  test('Back from an opened post finds the topic and the page as they were', async ({
    page,
    fake,
  }) => {
    await ready(page);
    await openPanel(page);
    await watchTopic(page, 'bridge');
    const now = await pageNow(page);
    for (let i = 1; i <= 30; i++) {
      await addTopicPost(page, fake, 'bridge', `New post number ${i}.`, { at: now + i * SECOND });
    }
    addTrend(fake, 'comet', 'Comet watch');
    await jump(page, ROUND, { topic: 'bridge', trend: 'comet' });
    const newLabel = trendRow(page, 'comet').getByText('New', { exact: true });
    await expect(newLabel).toBeVisible();
    await expect(trendRow(page, 'bakeoff').getByText('New', { exact: true })).toHaveCount(0);

    const topic = watchedTopic(page, 'bridge');
    await toggleOf(topic).click();
    await expect.poll(dimmed(topic)).toEqual(Array(30).fill(true));
    const texts = await textsOf(topic).allTextContents();
    const link = postsOf(topic).nth(20).locator('a');
    await link.scrollIntoViewIfNeeded();
    const top = async () => Math.round((await link.boundingBox())!.y);
    const before = await top();
    expect(await scrollTop(page)).toBeGreaterThan(0);

    await link.click();
    await expect(page).toHaveURL(/\/profile\/did:plc:[^/]+\/post\//);
    await expect(page.locator('[data-testid^="postThreadItem-by-"]').first()).toBeVisible();
    await page.goBack();
    await expect(toggleOf(topic)).toHaveAttribute('aria-expanded', 'true');
    await expect(textsOf(topic)).toHaveText(texts);
    await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
    await expect(newLabel).toBeVisible();
  });
});

test.describe('a short visit', () => {
  const texts = { 'orla.test': 'Found earlier.', 'tobias.test': 'Found earlier too.' };
  const round = roundRun(2);
  test.use({ gmValues: { [TOPICS_KEY]: dueTopic(texts), [ROUND_KEY]: round } });

  test('of a few seconds, with no round due, still brings the digest, once', async ({ page }) => {
    // The clock is left alone: the page has only just loaded
    await expect(topicToast(page, 'Kerch Bridge attack: 2 new posts')).toBeVisible();
    expect(await stored(page, ROUND_KEY)).toEqual(JSON.parse(round));
    const { posts } = (await topicWatch(page, 'bridge'))!;
    expect(posts.map((p) => Boolean(p.reportedAt))).toEqual([true, true]);

    // Not again at the next visit, or a minute into it
    await page.reload();
    await expect(page.locator('body.bsky-nav-feed-ready')).toBeAttached();
    await page.clock.fastForward(2 * MINUTE);
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
    await expect(topicToasts(page)).toHaveCount(0);
  });
});

test.describe('a visit after a night away', () => {
  test.use({
    gmValues: {
      [TOPICS_KEY]: dueTopic({ 'orla.test': 'Found earlier.' }),
      [ROUND_KEY]: roundRun(15 * 60),
    },
  });

  test('brings one digest of the stored posts and those found now', async ({ page }) => {
    // The two posts in the topic's feed are new to the script
    await expect(topicToast(page, 'Kerch Bridge attack: 3 new posts')).toBeVisible();
    await jump(page, ROUND, { topic: 'bridge' });
    await expect(topicToasts(page)).toHaveCount(1);
  });
});

test.describe('a topic that ends', () => {
  test('says so, survives a reload, resumes on a new post, and goes only when stopped', async ({
    page,
    fake,
  }) => {
    await ready(page);
    await openPanel(page);
    await watchTopic(page, 'bridge');
    const topic = watchedTopic(page, 'bridge');
    await jump(page, 25 * 60 * MINUTE, { topic: 'bridge' });
    await expect(topic).toContainText('Ended');

    await page.reload();
    await expect(topic).toContainText('Ended');

    await addTopicPost(page, fake, 'bridge', 'It is back in the news.');
    await jump(page, DUE, { topic: 'bridge' });
    await expect(topic).toContainText('1 new');
    await expect(topic).not.toContainText('Ended');

    await bellOf(topic).click();
    await expect(topic).toHaveCount(0);
    // Still gone after a later round
    await jump(page, ROUND, { trend: 'bridge' });
    await expect(section(page, 'trending')).toBeVisible();
    await expect(topic).toHaveCount(0);
  });

  test('ends when Bluesky has deleted its feed', async ({ page, fake }) => {
    await ready(page);
    await openPanel(page);
    await watchTopic(page, 'bridge');
    fake.world.topicFeeds.delete('bridge');
    await page.clock.fastForward(ROUND);
    await expect(watchedTopic(page, 'bridge')).toContainText('Ended');
  });
});

test.describe('new trending topics', () => {
  test.use({ settings: { ...KEEP_TOASTS, topicAlerts: true, topicKeywords: 'comet' } });

  test('one that matches is alerted at the next round, the others in one hourly toast', async ({
    page,
    fake,
  }) => {
    await ready(page);
    addTrend(fake, 'comet', 'Comet watch');
    addTrend(fake, 'chess', 'Chess final');
    addTrend(fake, 'ferry', 'Ferry strike');
    await jump(page, ROUND, { trend: 'ferry' });
    await expect(topicToast(page, 'Comet watch')).toContainText('matching your filters');
    await expect(topicToasts(page)).toHaveCount(1);

    await jump(page, DUE, { trend: 'ferry' });
    const hourly = topicToast(page, '2 new trending topics');
    await expect(hourly).toContainText('Chess final · Ferry strike');
    await expect(topicToasts(page)).toHaveCount(2);
  });

  test.describe('with a page of watched threads', () => {
    const uris: string[] = world().refs().feed;
    test.use({ gmValues: { [WATCHES_KEY]: watchedThreads(uris) } });

    test('clicking the toast brings Trending now into view', async ({ page, fake }) => {
      await ready(page);
      addTrend(fake, 'comet', 'Comet watch');
      await jump(page, ROUND, { trend: 'comet' });
      await topicToast(page, 'Comet watch').locator('.bsky-nav-toast-author').click();
      await expect(panelOf(page).locator('[data-post-id]')).toHaveCount(uris.length);
      const heading = page.getByRole('heading', { name: 'Trending now' });
      await expect(heading).toBeInViewport();
      // The threads above it fill more than a screen
      expect(await scrollTop(page)).toBeGreaterThan(0);
    });
  });
});

test.describe('several tabs', () => {
  test.use({ sharedGm: true });

  test('one digest between two tabs', async ({ page, fake }) => {
    await watchFromHome(page, 'bridge');
    const tabs = [page, await fake.openTab('/')];
    await expect.poll(selectedNumber(new FeedPage(tabs[1]))).toBe(1);
    // Each round starts by reading the script's 25 trends, so this counts rounds in both tabs
    let rounds = 0;
    page.context().on('request', (request) => {
      if (SCRIPT_TRENDS.test(request.url())) rounds += 1;
    });
    await addTopicPost(page, fake, 'bridge', 'A new post.');
    await jump(page, DUE, { topic: 'bridge' });
    await expect.poll(() => toastCount(tabs, 'Kerch Bridge attack')).toBe(1);
    expect(rounds).toBe(1);
    await jump(page, ROUND, { topic: 'bridge' });
    expect(rounds).toBe(2);
    expect(await toastCount(tabs, 'Kerch Bridge attack')).toBe(1);
  });

  test('alerts turned on in one tab work in the other, once', async ({ page, fake }) => {
    await ready(page);
    const other = await fake.openTab('/');
    await expect.poll(selectedNumber(new FeedPage(other))).toBe(1);
    await changeSettings(other, { topicAlerts: true, topicKeywords: 'comet, eclipse' });

    addTrend(fake, 'comet', 'Comet watch');
    await jump(page, ROUND, { trend: 'comet' });
    await expect.poll(() => toastCount([page, other], 'Comet watch')).toBe(1);
    await jump(page, ROUND, { trend: 'comet' });
    expect(await toastCount([page, other], 'Comet watch')).toBe(1);

    // With only the first tab left, the alert has to come from it
    await other.close();
    addTrend(fake, 'eclipse', 'Eclipse day');
    await jump(page, ROUND, { trend: 'eclipse' });
    await expect(topicToast(page, 'Eclipse day')).toHaveCount(1);
  });

  test('topics turned off in one tab go from the other', async ({ page, fake }) => {
    await ready(page);
    await openPanel(page);
    await expect(trendRow(page, 'bridge')).toBeVisible();
    const other = await fake.openTab('/');
    await expect.poll(selectedNumber(new FeedPage(other))).toBe(1);
    await changeSettings(other, { trendingTopics: false });
    // A tab looks at what others stored once a minute
    await page.clock.fastForward(2 * MINUTE);
    await expect(panelOf(page).locator('[data-topic-section]')).toHaveCount(0);
    await expect(panelOf(page)).toContainText('No watched threads.');
  });

  test.describe('with threads off', () => {
    test.use({ settings: { ...KEEP_TOASTS, watchThreads: false } });

    test('topics turned off in one tab leave the other saying so', async ({ page, fake }) => {
      await ready(page);
      await openPanel(page);
      await expect(trendRow(page, 'bridge')).toBeVisible();
      const other = await fake.openTab('/');
      await expect.poll(selectedNumber(new FeedPage(other))).toBe(1);
      await changeSettings(other, { trendingTopics: false });
      await page.clock.fastForward(2 * MINUTE);
      await expect(panelOf(page)).toHaveText('Trending topics are off in settings.');
    });
  });

  test.describe('loaded with toasts off', () => {
    test.use({ settings: { ...KEEP_TOASTS, toastNotifications: false } });

    test('turning them on elsewhere brings topic toasts, not thread ones', async ({
      page,
      fake,
    }) => {
      const feed = await ready(page);
      const thread = fake.refs.feed[0];
      const threadId = thread.split('/').pop()!;
      const watchOf = async () => (await stored(page, WATCHES_KEY))?.watches?.[threadId];
      const reply = async (text: string) =>
        fake.world.addPost({
          author: 'tobias.test',
          createdAt: new Date(await pageNow(page)).toISOString(),
          text,
          replyTo: thread,
          timeline: false,
        });
      await feed.pressKey('w');
      await expect.poll(async () => (await watchOf())?.baselined).toBe(true);
      await openPanel(page);
      await watchTopic(page, 'bridge');

      const other = await fake.openTab('/');
      await expect.poll(selectedNumber(new FeedPage(other))).toBe(1);
      await changeSettings(other, { toastNotifications: true });
      await other.close();

      await addTopicPost(page, fake, 'bridge', 'A new post.');
      await jump(page, DUE, { topic: 'bridge' });
      await expect(topicToast(page, 'Kerch Bridge attack')).toBeVisible();
      // Found once there is somewhere to show a toast
      for (const [i, text] of ['A new reply.', 'Another one.'].entries()) {
        // By the time the second is found, the round that found the first is long over
        await reply(text);
        await page.clock.fastForward(4 * MINUTE);
        await expect.poll(async () => (await watchOf())?.unseen?.length).toBe(i + 1);
      }
      await expect(page.locator('.bsky-nav-toast[data-toast-kind="watch"]')).toHaveCount(0);
    });
  });
});

test.describe('settings and logins', () => {
  test.describe('with Watch threads off', () => {
    test.use({ settings: { watchThreads: false } });

    test('Alt+w opens the tab, with topics only', async ({ page }) => {
      await ready(page);
      await openPanel(page);
      await expect(trendRow(page, 'bridge')).toBeVisible();
      await expect(section(page, 'watched')).toBeVisible();
      await expect(panelOf(page)).not.toContainText('No watched threads');
    });
  });

  test.describe('with Trending topics off', () => {
    // A topic is watched, so that a round would read its feed
    test.use({
      settings: { trendingTopics: false },
      gmValues: { [TOPICS_KEY]: dueTopic({ 'tobias.test': 'Found earlier.' }) },
    });

    test('there are no topic requests or sections', async ({ page, fake }) => {
      const requests: string[] = [];
      page.on('request', (request) => requests.push(decodeURIComponent(request.url())));
      const feed = await ready(page, null);
      const watchOf = async () =>
        (await stored(page, WATCHES_KEY))?.watches?.[fake.refs.feed[0].split('/').pop()!];
      await feed.pressKey('w');
      await expect.poll(async () => (await watchOf())?.baselined).toBe(true);
      await openPanel(page);
      await expect(panelOf(page).locator('[data-post-id]')).toHaveCount(1);
      await expect(panelOf(page).locator('[data-topic-section]')).toHaveCount(0);

      // A round would read the trends now, and the watched topic by the second thread check
      const threadChecks = () =>
        requests.filter((url) => url.includes('app.bsky.feed.getPostThread?')).length;
      for (let i = 0; i < 2; i++) {
        const before = threadChecks();
        await page.clock.fastForward(ROUND);
        await expect.poll(threadChecks).toBeGreaterThan(before);
      }
      expect(
        requests.filter((url) => SCRIPT_TRENDS.test(url) || url.includes(TRENDING_DID))
      ).toEqual([]);
      expect(await stored(page, ROUND_KEY)).toBeNull();
      await expect(topicToasts(page)).toHaveCount(0);
    });
  });

  test.describe('with a login that fails', () => {
    test.use({ settings: { atprotoIdentifier: NO_LOGIN_IDENTIFIER } });

    test('the panel says so, and lists no trends', async ({ page }) => {
      await ready(page, null);
      await openPanel(page);
      await expect(panelOf(page)).toContainText(
        "The app-password login in settings isn't working, so topics aren't being checked"
      );
      await expect(section(page, 'trending')).toContainText(
        "Trending topics aren't available right now."
      );
    });
  });

  test.describe('without a login', () => {
    test.use({ settings: { atprotoIdentifier: '', atprotoPassword: '' } });

    test('trends and new posts still come, with a word on muted accounts', async ({
      page,
      fake,
    }) => {
      await ready(page);
      await openPanel(page);
      await expect(panelOf(page)).toContainText(
        "Without the app-password login in settings, posts by accounts you've muted or blocked"
      );
      await watchTopic(page, 'bridge');
      await addTopicPost(page, fake, 'bridge', 'A new post.');
      await jump(page, ROUND, { topic: 'bridge' });
      await expect(watchedTopic(page, 'bridge')).toContainText('1 new');
    });
  });
});

test.describe('the page with several watched threads', () => {
  const uris: string[] = world().refs().feed;
  test.use({ gmValues: { [WATCHES_KEY]: watchedThreads(uris) }, sharedGm: true });

  test('opening one moves nothing; one seen in another tab moves, but not the page', async ({
    page,
  }) => {
    await ready(page);
    await openPanel(page);
    const entries = panelOf(page).locator('[data-post-id]');
    const order = () => entries.evaluateAll((els) => els.map((el) => el.dataset.postId));
    await expect(entries).toHaveCount(uris.length);
    const ids = (await order()) as string[];
    await page.evaluate(() => window.scrollTo(0, 100));
    await expect.poll(() => scrollTop(page)).toBe(100);
    await expect(
      page.getByRole('heading', { name: "Topics you're watching" })
    ).not.toBeInViewport();

    // A middle click, which opens the reply in another tab; dispatched, so that none opens
    const watches = await stored(page, WATCHES_KEY);
    await entries
      .nth(1)
      .locator('.bsky-nav-watched-reply-link')
      .first()
      .dispatchEvent('auxclick', { button: 1 });
    expect(await stored(page, WATCHES_KEY)).toEqual(watches);
    expect(await order()).toEqual(ids);

    // Another tab marks it seen, and the reader comes back to this one
    const record = watches.watches[ids[1]];
    watches.watches[ids[1]] = { ...record, unseen: [], updatedAt: timeAgo(0) };
    await page.evaluate(
      ([key, json]) => {
        localStorage.setItem(`__fakeGm:${key}`, JSON.stringify(json));
        document.dispatchEvent(new Event('visibilitychange'));
      },
      [WATCHES_KEY, JSON.stringify(watches)]
    );
    await expect.poll(order).toEqual([ids[0], ...ids.slice(2), ids[1]]);
    expect(await scrollTop(page)).toBe(100);
  });
});
