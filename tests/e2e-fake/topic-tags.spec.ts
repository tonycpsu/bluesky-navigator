/**
 * Topic badges on posts, against the fake Bluesky: which posts get one and why, its menu, the
 * count line in the Watched tab, and that nothing is read while badges are off.
 *
 * The first round starts with the page and reads the trends, then each topic 2 seconds apart
 * (src/topics/TopicPoller.js). `readTopics` moves the clock along until the script has stored what
 * it read, so no test depends on how long that takes. That something has not happened is proved by
 * waiting for something later: another round, or a badge that comes with the same change.
 */

import type { Locator, Page } from '@playwright/test';
import { FAKE_NOW, TRENDING_DID, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { ThreadPage } from '../shared/pages/ThreadPage';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Past the next round. */
const ROUND = 11 * MINUTE;
/** Past the time after which a topic is read for tags again. */
const REREAD = 31 * MINUTE;
/** Past the least time between a watched topic's alerts. */
const DUE = 61 * MINUTE;

const DB_NAME = 'bsky-nav-topics';
const MUTES_KEY = 'bluesky_navigator_topic_mutes';
const TOPICS_KEY = 'bluesky_navigator_topic_watches';
const ROUND_KEY = 'bluesky_navigator_topic_round';
const WATCHES_KEY = 'bluesky_navigator_watches';
const TOPIC_FEED = `at://${TRENDING_DID}/app.bsky.feed.generator/`;

const BADGE = '.bsky-nav-topic-badge';
const ITEM = '[data-testid^="feedItem-by-"]';
const THREAD_ITEM = '[data-testid^="postThreadItem-by-"]';
const TIME = 'a[data-tooltip*=" at "]';
const NO_TOPIC = 'No trending topic on this post';

const BRIDGE = 'Kerch Bridge attack';
const BAKE_OFF = 'Bake off final';
const STORY = 'https://news.example.test/2026/bridge-attack-explained';
const CARD = { type: 'external', uri: STORY, title: 'The attack explained', description: 'News.' };

const ON = { topicBadges: true, hoverToFocus: false };
const OFF = { topicBadges: false, hoverToFocus: false };

type Trends = Parameters<ReturnType<typeof worldBuilder>['withTrends']>[0];
const topics = (extra: NonNullable<Trends> = []) => [
  { id: 'bridge', name: BRIDGE },
  { id: 'bakeoff', name: BAKE_OFF },
  ...extra,
];
const base = () => worldBuilder().withAccounts(4).withFeed(6);

/**
 * Six feed posts, "(post 1)" listed in the bridge topic and "(post 2)" in both, and on Home beside
 * them a reply to, a quote of and a link shared with the bridge topic's posts.
 */
const reasons = (extra?: NonNullable<Trends>) =>
  base()
    .withTrends(topics(extra))
    .withEdit((world, refs) => {
      const add = (author: string, minutesAgo: number, text: string, more = {}) =>
        world.addPost({ author: `${author}.test`, minutesAgo, text, ...more });
      const opening = add('orla', 86, 'What happened at the strait.', { timeline: false });
      const shared = ['tobias', 'pellmill', 'sunita'].map((author) =>
        add(author, 85, `The story, from ${author}.`, { embed: CARD, timeline: false })
      );
      world.topicFeeds.set('bridge', [refs.feed[0], refs.feed[1], opening, ...shared]);
      world.topicFeeds.set('bakeoff', [refs.feed[1]]);
      return {
        opening,
        reply: add('tobias', 80, 'My answer to that.', { replyTo: opening }),
        quote: add('sunita', 75, 'Worth quoting.', { embed: { type: 'quote', uri: opening } }),
        link: add('pellmill', 70, 'Worth sharing.', { embed: CARD }),
      };
    });

test.use({ world: reasons(), settings: ON });

const rkeyOf = (uri: string) => uri.split('/').pop()!;

const stored = (page: Page, key: string) =>
  page.evaluate((name) => {
    const { __fakeGm: gm } = window as unknown as {
      __fakeGm: { dump(): Record<string, string | undefined> };
    };
    return JSON.parse(gm.dump()[name] ?? 'null');
  }, key);

type SavedTopic = { topicId: string; readAt: number | null };

/** The collected topics as saved for all tabs. Creates no database. */
const savedTopics = (page: Page): Promise<SavedTopic[]> =>
  page.evaluate(async (name) => {
    const databases = await indexedDB.databases();
    if (!databases.some((database) => database.name === name)) return [];
    return new Promise((resolve) => {
      const open = indexedDB.open(name);
      open.onerror = () => resolve([]);
      open.onsuccess = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains('topics')) {
          db.close();
          resolve([]);
          return;
        }
        const all = db.transaction('topics').objectStore('topics').getAll();
        all.onsuccess = () => {
          db.close();
          resolve(all.result.map(({ topicId, readAt }) => ({ topicId, readAt })));
        };
      };
    });
  }, DB_NAME);

/**
 * Move the clock along until these topics have been read for tags, since `after` if given, and
 * the posts on the page compared with them.
 */
async function readTopics(page: Page, ids = ['bridge', 'bakeoff'], after = 0) {
  await expect
    .poll(
      async () => {
        await page.clock.fastForward(SECOND);
        const saved = await savedTopics(page);
        const read = saved.filter(({ readAt }) => (readAt ?? 0) > after);
        return ids.filter((id) => !read.some(({ topicId }) => topicId === id));
      },
      { timeout: 30_000, intervals: [200] }
    )
    .toEqual([]);
  await runTimers(page);
}

/** Jump ahead and wait for the next read of these topics. */
async function readAgain(page: Page, ids?: string[], ms = REREAD) {
  const before = await page.evaluate(() => Date.now());
  await page.clock.fastForward(ms);
  await readTopics(page, ids, before);
}

/**
 * Let the script's short timers run: badge checks, lookups' delays, change events, and the wait of
 * 10 seconds between two comparisons with the topics.
 */
async function runTimers(page: Page) {
  for (let i = 0; i < 3; i++) {
    await page.clock.fastForward(6 * SECOND);
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    );
  }
}

/** Jump to the next round, wait until a tab has begun it, and let it go on. */
async function nextRound(page: Page) {
  const startedAt = async () => (await stored(page, ROUND_KEY))?.startedAt ?? 0;
  const before = await startedAt();
  await page.clock.fastForward(ROUND);
  await expect.poll(startedAt).toBeGreaterThan(before);
  await runTimers(page);
}

const itemOf = (page: Page, text: string) =>
  page.locator(ITEM).filter({ hasText: text }).filter({ visible: true });
const threadItemOf = (page: Page, text: string) =>
  page.locator(THREAD_ITEM).filter({ hasText: text }).filter({ visible: true });
const feedPost = (page: Page, n: number) => itemOf(page, `(post ${n})`);
const badgeOf = (item: Locator) => item.locator(BADGE);
const menuOf = (page: Page) => page.locator('.bsky-nav-topic-menu');
const menuItem = (page: Page, name: string) =>
  menuOf(page).getByRole('menuitem', { name, exact: true });
const countLine = (page: Page) => page.locator('#bsky-nav-topics-tagged');
const bellOf = (page: Page, id: string) =>
  page.locator(`[data-topic-section="trending"] [data-topic-id="${id}"] button[aria-pressed]`);

/** An item has one badge, for this topic and reason. */
async function expectBadge(item: Locator, name: string, reason: string) {
  await expect(badgeOf(item)).toHaveCount(1);
  await expect(badgeOf(item)).toHaveAttribute('data-topic-reason', reason);
  await expect(badgeOf(item).locator(`${BADGE}-name`)).toHaveText(name);
}

/** A topic's part of a badge's tooltip: its name, its summary and why the post is in it. */
const tooltipOf = (name: string, reason: string) =>
  `${name}\nPeople are talking about ${name}.\n${reason}`;

const borderOf = (badge: Locator) => badge.evaluate((el) => getComputedStyle(el).borderTopStyle);

/** Change checkboxes in the Topics tab of the script's settings dialog. */
async function changeSettings(page: Page, values: Record<string, boolean>) {
  await new FeedPage(page).pressKey('Alt+.');
  const modal = page.locator('.config-modal');
  await modal.getByRole('tab', { name: /Topics/i }).click();
  for (const [name, value] of Object.entries(values)) {
    await modal.locator(`input[name="${name}"]`).setChecked(value);
  }
  await modal.getByRole('button', { name: /Save/i }).click();
  await expect(modal).toBeHidden();
}

/** Open a post's page from its item, without a page load. */
async function openPost(page: Page, item: Locator, uri: string) {
  await item.locator(TIME).first().click();
  await expect(page).toHaveURL(new RegExp(`/post/${rkeyOf(uri)}$`));
}

/** Select a post on Home and wait until it is. */
async function selectPost(page: Page, item: Locator) {
  await item.locator('[data-testid="postText"]').first().hover();
  await expect(async () => {
    if ((await item.and(page.locator('.item-selection-active')).count()) === 0) {
      await new FeedPage(page).pressKey('j');
    }
    await expect(item.and(page.locator('.item-selection-active'))).toHaveCount(1, { timeout: 300 });
  }).toPass({ timeout: 15_000 });
}

test.describe('on Home', () => {
  test('each reason brings a badge, solid only when Bluesky lists the post', async ({ page }) => {
    await readTopics(page);
    await expectBadge(feedPost(page, 1), BRIDGE, 'listed');
    await expectBadge(itemOf(page, 'My answer to that.'), BRIDGE, 'thread');
    await expectBadge(itemOf(page, 'Worth quoting.'), BRIDGE, 'quote');
    await expectBadge(itemOf(page, 'Worth sharing.'), BRIDGE, 'link');

    const tooltips = {
      '(post 1)': 'Listed in this topic',
      'My answer to that.': 'Reply in a listed thread',
      'Worth quoting.': 'Quotes a listed post',
      'Worth sharing.': 'Shares a link with the topic',
    };
    for (const [text, reason] of Object.entries(tooltips)) {
      const badge = badgeOf(itemOf(page, text));
      await expect(badge).toHaveAttribute('title', tooltipOf(BRIDGE, reason));
      expect(await borderOf(badge)).toBe(text === '(post 1)' ? 'solid' : 'dashed');
    }
    // Looked up with the others, and in no topic
    for (const n of [3, 4, 5, 6]) await expect(badgeOf(feedPost(page, n))).toHaveCount(0);
  });

  test.describe('with a thread that goes on from a tagged post', () => {
    test.use({
      world: reasons().withEdit((world, refs) => {
        world.addPost({
          author: 'sunita.test',
          minutesAgo: 73,
          text: 'More on my own quote.',
          replyTo: (refs as unknown as { quote: string }).quote,
        });
      }),
    });

    test("the author's own reply has the badge too", async ({ page }) => {
      await readTopics(page);
      await expectBadge(itemOf(page, 'Worth quoting.'), BRIDGE, 'quote');
      const reply = itemOf(page, 'More on my own quote.');
      await expectBadge(reply, BRIDGE, 'continues');
      await expect(badgeOf(reply)).toHaveAttribute(
        'title',
        tooltipOf(BRIDGE, 'Continues a tagged thread')
      );
      expect(await borderOf(badgeOf(reply))).toBe('dashed');
    });
  });

  test('a post in two topics shows the first and +1, and both in its menu', async ({ page }) => {
    await readTopics(page);
    const badge = badgeOf(feedPost(page, 2));
    await expect(badge).toHaveText(`${BRIDGE}+1`);
    await expect(badge).toHaveAttribute(
      'title',
      [BRIDGE, BAKE_OFF].map((name) => tooltipOf(name, 'Listed in this topic')).join('\n\n')
    );
    await badge.click();
    await expect(menuOf(page).locator('[data-topic-id]')).toHaveCount(2);
    await expect(menuOf(page)).toContainText(`People are talking about ${BAKE_OFF}.`);
  });

  test.describe('with a repost', () => {
    test.use({ world: reasons().withRepost(0, 'sunita.test') });

    test('the badge is for the reposted post, above who reposted it', async ({ page }) => {
      await readTopics(page);
      const repost = feedPost(page, 1).filter({ hasText: /Reposted by/i });
      await expect(repost).toHaveCount(1);
      await expectBadge(repost, BRIDGE, 'listed');
      const by = (await repost
        .getByText(/Reposted by/i)
        .first()
        .boundingBox())!;
      const badge = (await badgeOf(repost).boundingBox())!;
      expect(badge.y + badge.height).toBeLessThanOrEqual(by.y);
    });
  });

  test('there is one badge, above the header, when bsky.app redraws the post', async ({ page }) => {
    await readTopics(page);
    const item = feedPost(page, 1);
    await expectBadge(item, BRIDGE, 'listed');
    const isAboveHeader = async () => {
      if ((await badgeOf(item).count()) !== 1) return false;
      const badge = await badgeOf(item).boundingBox();
      const time = await item.locator(TIME).boundingBox();
      return Boolean(badge && time && badge.y + badge.height <= time.y);
    };
    expect(await isAboveHeader()).toBe(true);

    // The strip that holds the badge drawn anew without it
    await item.locator(BADGE).evaluate((el) => {
      const column = el.parentElement!.parentElement!;
      const copy = column.cloneNode(true) as Element;
      copy.replaceChildren();
      column.replaceWith(copy);
    });
    await expect.poll(isAboveHeader).toBe(true);

    // "Reposted by" put above the badge
    await item.locator(BADGE).evaluate((el) => {
      const by = document.createElement('div');
      by.textContent = 'Reposted by someone';
      el.parentElement!.before(by);
    });
    const isFirst = () =>
      item.locator(BADGE).evaluate((el) => !el.parentElement!.previousElementSibling);
    await expect.poll(isFirst).toBe(true);

    // The row used for another post
    await item.locator(TIME).evaluate((el) => {
      el.setAttribute('href', el.getAttribute('href')!.replace(/[^/]+$/, 'another'));
    });
    await expect(badgeOf(item)).toHaveCount(0);
  });

  test("the text filter doesn't look at a badge's words", async ({ page }) => {
    await readTopics(page);
    await expectBadge(feedPost(page, 1), BRIDGE, 'listed');
    const shown = () =>
      page.locator(ITEM).evaluateAll((els) => els.filter((el) => !el.closest('.filtered')).length);
    const feed = new FeedPage(page);
    const filter = async (text: string) => {
      await feed.pressKey('/');
      await page.locator('#bsky-navigator-search').fill(text);
      await page.keyboard.press('Enter');
      await expect(page.locator('#bsky-navigator-filter-pill')).toContainText(text);
    };
    await filter('sharing');
    await expect.poll(shown).toBe(1);
    await filter('Kerch');
    await expect.poll(shown).toBe(0);
  });

  test('copying a post from its name through its text leaves the topic out', async ({ page }) => {
    await readTopics(page);
    const item = feedPost(page, 1);
    await expectBadge(item, BRIDGE, 'listed');
    await item.evaluate((el) => {
      const name = el.querySelector('a[aria-label="View profile"]')!;
      const text = el.querySelector('[data-testid="postText"]')!;
      getSelection()!.setBaseAndExtent(name, 0, text, text.childNodes.length);
    });
    await page.keyboard.press('ControlOrMeta+c');
    const box = page.locator('#bsky-navigator-search');
    await box.focus();
    await page.keyboard.press('ControlOrMeta+v');
    await expect(box).toHaveValue(/Orla Finch.*\(post 1\)/);
    await expect(box).not.toHaveValue(/Kerch|#/);
  });
});

test.describe('the menu', () => {
  test('watches and stops watching the topic, and links to its page', async ({ page }) => {
    await readTopics(page);
    const badge = badgeOf(feedPost(page, 1));
    await badge.click();
    await expect(badge).toHaveAttribute('aria-expanded', 'true');
    await expect(menuOf(page)).toContainText(BRIDGE);
    await expect(menuOf(page)).toContainText(`People are talking about ${BRIDGE}.`);
    await expect(menuItem(page, 'Open topic page')).toHaveAttribute(
      'href',
      `/profile/${TRENDING_DID}/feed/bridge`
    );
    const removedAt = async () =>
      (await stored(page, TOPICS_KEY))?.topics?.bridge?.removedAt as string | null | undefined;
    await menuItem(page, 'Watch').click();
    await expect(menuItem(page, 'Stop watching')).toBeVisible();
    expect(await removedAt()).toBeNull();
    await menuItem(page, 'Stop watching').click();
    await expect(menuItem(page, 'Watch')).toBeVisible();
    expect(await removedAt()).toBeTruthy();

    await badge.click();
    await expect(menuOf(page)).toHaveCount(0);
    await expect(badge).toHaveAttribute('aria-expanded', 'false');
  });

  test("a click on the badge doesn't open, select or read the post", async ({ page, fake }) => {
    await readTopics(page);
    const selected = page.locator('.item-selection-active');
    await selectPost(page, feedPost(page, 1));
    const other = itemOf(page, 'Worth sharing.');
    const seen = async () =>
      Object.keys(JSON.parse(((await fake.gm()).bluesky_state as string) ?? '{}').seen ?? {});
    const before = await seen();
    await badgeOf(other).click();
    await expect(menuOf(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menuOf(page)).toHaveCount(0);
    await runTimers(page);
    await expect(page).toHaveURL('https://bsky.app/');
    await expect(selected).toHaveCount(1);
    await expect(selected).toContainText('(post 1)');
    await expect(other).not.toHaveClass(/item-read/);
    expect(await seen()).toEqual(before);
  });

  test('# opens it for the selected post, and it keeps every key until closed', async ({
    page,
  }) => {
    await readTopics(page);
    const selected = page.locator('.item-selection-active');
    await selectPost(page, feedPost(page, 1));
    await expect(badgeOf(selected)).toHaveCount(1);
    await page.keyboard.press('#');
    await expect(badgeOf(selected)).toHaveAttribute('aria-expanded', 'true');
    await expect(menuItem(page, 'Watch')).toBeFocused();
    await page.keyboard.press('j');
    await expect(menuItem(page, 'Open topic page')).toBeFocused();
    await page.keyboard.press('w');
    await page.keyboard.press('Escape');
    await expect(menuOf(page)).toHaveCount(0);
    await runTimers(page);
    await expect(selected).toContainText('(post 1)');
    expect(await stored(page, WATCHES_KEY)).toBeNull();

    await selectPost(page, feedPost(page, 3));
    await page.keyboard.press('#');
    await expect(page.getByText(NO_TOPIC)).toBeVisible();
    await expect(menuOf(page)).toHaveCount(0);
  });

  test('# is in the list of shortcuts', async ({ page }) => {
    await new FeedPage(page).pressKey('?');
    await expect(page.getByText('Topic menu: topics this post belongs to')).toBeVisible();
  });
});

test.describe('threads', () => {
  const thread = () => base().withSelfThread({ length: 3 });
  /** The thread's first post is in the bridge topic, and the last in the other one too. */
  const listed = (builder: ReturnType<typeof base>) =>
    builder.withTrends(topics()).withEdit((world, refs) => {
      world.topicFeeds.get('bridge')!.push(refs.selfThread[0]);
      world.topicFeeds.get('bakeoff')!.push(refs.selfThread[2]);
    });
  const unrolledPost = (page: Page, n: number) =>
    page.locator('.unrolled-reply').filter({ hasText: `(${n}/3)` });

  test.describe('unrolled', () => {
    test.use({
      world: listed(thread()),
      settings: { ...ON, unrollThreads: true, unrolledPostSelection: true },
    });

    test('the first post has the badge, and later ones only for other topics', async ({ page }) => {
      await readTopics(page);
      const item = new ThreadPage(page).unrolledItem;
      await expect(badgeOf(unrolledPost(page, 3))).toHaveText(`${BAKE_OFF}+1`);
      // Of the whole thread: the first post's and the last one's
      await expect(badgeOf(item)).toHaveCount(2);
      await expect(badgeOf(item).first()).toHaveText(BRIDGE);
      await expect(badgeOf(unrolledPost(page, 2))).toHaveCount(0);

      // The second post is in the first one's topic all the same
      await expect(item).not.toHaveClass(/item-selection-inactive/);
      await new FeedPage(page).pressKey('j');
      await expect(unrolledPost(page, 2)).toHaveClass(/reply-selection-active/);
      await page.keyboard.press('#');
      await expect(menuOf(page)).toContainText(BRIDGE);
    });
  });

  test.describe('unrolled from a later post', () => {
    test.use({
      world: listed(thread()),
      settings: { ...ON, unrollThreads: true },
      gmValues: {
        // Matches the thread's second post but not its first
        bluesky_state: JSON.stringify({ filter: 'radiator', seen: {}, lastUpdated: FAKE_NOW }),
      },
    });

    test("the header has the first post's badge, not the later post's", async ({ page }) => {
      await readTopics(page);
      const { proactiveRoot, unrolledItem } = new ThreadPage(page);
      await expect(proactiveRoot).toHaveCount(1);
      const headerBadge = badgeOf(unrolledItem).first();
      await expect(headerBadge).toHaveText(BRIDGE);
      const { y, height } = (await headerBadge.boundingBox())!;
      expect(y + height).toBeLessThanOrEqual((await proactiveRoot.boundingBox())!.y);
      await expect(badgeOf(unrolledPost(page, 3))).toHaveText(`${BAKE_OFF}+1`);
      await expect(badgeOf(unrolledItem)).toHaveCount(2);
    });
  });
});

/** Post 1 with two replies: the post is in the bridge topic, reply 1 in the other as well. */
const conversation = () =>
  base()
    .withReplies(0, 2)
    .withTrends(topics())
    .withEdit((world, refs) => {
      world.topicFeeds.get('bridge')!.push(refs.feed[0]);
      world.topicFeeds.get('bakeoff')!.push(refs.replies[0][0]);
    });

test.describe('the replies sidecar', () => {
  test.use({ world: conversation(), settings: { ...ON, showReplySidecar: true } });

  test('its replies have badges, and # opens the menu there', async ({ page }) => {
    await readTopics(page);
    await selectPost(page, feedPost(page, 1));
    const reply = (n: number) => page.locator('.sidecar-post').filter({ hasText: `(reply ${n})` });
    await expect(badgeOf(reply(1))).toHaveText(`${BAKE_OFF}+1`);
    await expect(badgeOf(reply(2))).toHaveText(BRIDGE);
    await expect(badgeOf(reply(2))).toHaveAttribute('data-topic-reason', 'thread');
    await new FeedPage(page).pressKey('ArrowRight');
    await expect(reply(1)).toHaveClass(/reply-selection-active/);
    await page.keyboard.press('#');
    await expect(badgeOf(reply(1))).toHaveAttribute('aria-expanded', 'true');
  });
});

test.describe('post pages', () => {
  test.use({ world: conversation() });

  test('the main post and its replies have badges', async ({ page, fake }) => {
    await readTopics(page);
    await openPost(page, feedPost(page, 1), fake.refs.feed[0]);
    const main = threadItemOf(page, '(post 1)');
    await expectBadge(main, BRIDGE, 'listed');
    await expectBadge(threadItemOf(page, '(reply 1)'), BAKE_OFF, 'listed');
    await expectBadge(threadItemOf(page, '(reply 2)'), BRIDGE, 'thread');
    const badge = (await badgeOf(main).boundingBox())!;
    const name = (await main.getByText('Orla Finch').first().boundingBox())!;
    expect(badge.y + badge.height).toBeLessThanOrEqual(name.y);
    // The post's counter stays by its avatar
    await expect(main.locator('.item-banner')).toHaveCount(1);
    await expect(main.locator('.bsky-nav-topic-slot .item-banner')).toHaveCount(0);
  });

  test.describe('with new replies', () => {
    const uris = conversation().refs();
    const thread: string = uris.feed[0];
    const replies: string[] = uris.replies[0];
    const reply = replies[1];
    const at = FAKE_NOW;
    test.use({
      gmValues: {
        [WATCHES_KEY]: JSON.stringify({
          version: 1,
          watches: {
            [rkeyOf(thread)]: {
              postId: rkeyOf(thread),
              uri: thread,
              url: `/profile/${thread.split('/')[2]}/post/${rkeyOf(thread)}`,
              authorDid: thread.split('/')[2],
              authorHandle: 'orla.test',
              snippet: 'Post 1',
              watchedAt: at,
              updatedAt: at,
              lastActivityAt: at,
              removedAt: null,
              baselined: true,
              known: replies,
              knownBefore: null,
              unseen: [],
              seenBatch: { at, replies: [{ rkey: rkeyOf(reply), uri: reply, indexedAt: at }] },
            },
          },
        }),
      },
    });

    test('the badge goes above the line with the "New" pill', async ({ page, fake }) => {
      await readTopics(page);
      await openPost(page, feedPost(page, 1), fake.refs.feed[0]);
      const item = threadItemOf(page, '(reply 2)');
      await expect(item.locator('.bsky-nav-new-reply-pill')).toHaveText('New');
      await expect(badgeOf(item)).toHaveCount(1);
      const pill = (await item.locator('.bsky-nav-new-reply-pill').boundingBox())!;
      const badge = (await badgeOf(item).boundingBox())!;
      expect(badge.y + badge.height).toBeLessThanOrEqual(pill.y);
    });
  });

  test.describe('with badges off at first', () => {
    test.use({ settings: OFF });

    test("a thread behind the open one doesn't get its topics", async ({ page, fake }) => {
      await openPost(page, feedPost(page, 1), fake.refs.feed[0]);
      await openPost(page, threadItemOf(page, '(reply 1)'), fake.refs.replies[0][0]);
      await changeSettings(page, { topicBadges: true });
      await readTopics(page);
      await expectBadge(threadItemOf(page, '(reply 1)'), BAKE_OFF, 'listed');
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`/post/${rkeyOf(fake.refs.feed[0])}$`));
      await expectBadge(threadItemOf(page, '(reply 1)'), BAKE_OFF, 'listed');
      await runTimers(page);
      const main = badgeOf(threadItemOf(page, '(post 1)'));
      await expect(main).toHaveText(BRIDGE);
    });
  });
});

test.describe('other pages', () => {
  test.use({
    world: reasons().withEdit((world, refs) => {
      // So that orla.test's profile links to tobias.test's
      world.addRepost({ uri: refs.feed[5], by: 'orla.test', minutesAgo: 55 });
      world.bookmarks.push(refs.feed[0], refs.feed[2]);
    }),
  });

  test('a profile has badges, also after Back from another', async ({ page, fake }) => {
    await readTopics(page);
    await page.locator('a[href="/profile/orla.test"]').filter({ visible: true }).first().click();
    await expect(page).toHaveURL(/\/profile\/orla\.test$/);
    await expectBadge(feedPost(page, 1), BRIDGE, 'listed');
    await expect(badgeOf(feedPost(page, 5))).toHaveCount(0);

    await feedPost(page, 6).locator('a[href="/profile/tobias.test"]').first().click();
    await expect(page).toHaveURL(/\/profile\/tobias\.test$/);
    await expect(badgeOf(feedPost(page, 2))).toHaveText(`${BRIDGE}+1`);
    await expect(badgeOf(feedPost(page, 6))).toHaveCount(0);

    // A post of each profile joins a topic while the first is hidden
    fake.world.topicFeeds.get('bakeoff')!.push(fake.refs.feed[4], fake.refs.feed[5]);
    await readAgain(page);
    await expectBadge(feedPost(page, 6), BAKE_OFF, 'listed');

    await page.goBack();
    await expect(page).toHaveURL(/\/profile\/orla\.test$/);
    await expectBadge(feedPost(page, 1), BRIDGE, 'listed');
    await expectBadge(feedPost(page, 5), BAKE_OFF, 'listed');
    await expectBadge(feedPost(page, 6), BAKE_OFF, 'listed');
    await expectBadge(feedPost(page, 1), BRIDGE, 'listed');
  });

  test('saved posts have badges', async ({ page }) => {
    await readTopics(page);
    await page.locator('nav a[aria-label="Saved"]').first().click();
    await expect(page).toHaveURL(/\/saved$/);
    const saved = (n: number) =>
      page
        .locator('.item')
        .filter({ hasText: `(post ${n})` })
        .filter({ visible: true });
    await expectBadge(saved(1), BRIDGE, 'listed');
    await expect(saved(3)).toHaveCount(1);
    await expect(badgeOf(saved(3))).toHaveCount(0);
  });

  test("a topic's own page has them, also after Back from a post", async ({ page, fake }) => {
    await readTopics(page);
    const topicPage = await fake.openTab(`/profile/${TRENDING_DID}/feed/bridge`);
    const first = feedPost(topicPage, 1);
    await expectBadge(first, BRIDGE, 'listed');
    await openPost(topicPage, first, fake.refs.feed[0]);
    await expectBadge(threadItemOf(topicPage, '(post 1)'), BRIDGE, 'listed');
    // The badges are brought up to date while the topic's page is hidden behind the post
    fake.world.topicFeeds.get('bakeoff')!.push(fake.refs.feed[0]);
    await readAgain(topicPage);
    await expect(badgeOf(threadItemOf(topicPage, '(post 1)'))).toHaveText(`${BRIDGE}+1`);
    await topicPage.goBack();
    await runTimers(topicPage);
    await expect(badgeOf(first)).toHaveText(`${BRIDGE}+1`);
  });
});

test.describe('space', () => {
  test.use({ settings: OFF });

  /** Where the parts of each item are, and what room it takes. */
  const layout = (page: Page) =>
    page.locator(ITEM).evaluateAll(
      (els, time) =>
        els.map((el) => {
          const box = (selector: string) => {
            const rect = el.querySelector(selector)!.getBoundingClientRect();
            return [rect.left, rect.width, rect.height].map(Math.round);
          };
          return {
            height: Math.round(el.getBoundingClientRect().height),
            name: box('a[aria-label="View profile"]'),
            time: box(time),
          };
        }),
      TIME
    );

  // The script's default format for times on wide screens, which fills a phone's row
  const LONG_TIMES = "'$age' '('yyyy-MM-dd hh:mmaaa')'";
  for (const { width, times } of [
    { width: 1280, times: 'default' },
    { width: 375, times: 'default' },
    { width: 375, times: 'long' },
  ]) {
    test.describe(`at ${width} px with ${times} times`, () => {
      if (times === 'long') {
        test.use({ settings: { ...OFF, postTimestampFormatMobile: LONG_TIMES } });
      }

      test('a badge has a line above the name, and changes nothing else in the header', async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 800 });
        await expect(feedPost(page, 6)).toHaveCount(1);
        // Saving settings at this width can change how times are written
        await changeSettings(page, { topicBadges: false });
        await runTimers(page);
        const before = await layout(page);
        await changeSettings(page, { topicBadges: true });
        await readTopics(page);
        await expectBadge(feedPost(page, 1), BRIDGE, 'listed');
        await expectBadge(itemOf(page, 'Worth sharing.'), BRIDGE, 'link');
        const tagged = await page
          .locator(ITEM)
          .evaluateAll((els, badge) => els.map((el) => Boolean(el.querySelector(badge))), BADGE);
        // The badge's 17 px and the 4 px below it
        const expected = before.map((item, i) => ({
          ...item,
          height: item.height + (tagged[i] ? 21 : 0),
        }));
        expect(await layout(page)).toEqual(expected);

        const badge = badgeOf(feedPost(page, 1));
        await expect(badge.getByText(BRIDGE)).toBeVisible();
        const box = (await badge.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        const name = (await feedPost(page, 1)
          .locator('a[aria-label="View profile"]')
          .first()
          .boundingBox())!;
        expect(box.y + box.height).toBeLessThanOrEqual(name.y);
        expect(Math.abs(box.x - name.x)).toBeLessThanOrEqual(1);
      });
    });
  }
});

test.describe('a reload during the first read', () => {
  // Enough topics, read 2 seconds apart, for the reload to come before the last one
  const more = Array.from({ length: 10 }, (_, i) => ({ id: `more${i}`, name: `Topic ${i}` }));
  const ids = topics(more).map(({ id }) => id);
  test.use({ world: reasons(more), persistGm: true });

  test('reads the topics that were left without waiting for the next round', async ({ page }) => {
    const read = async () => (await savedTopics(page)).filter(({ readAt }) => readAt);
    await expect
      .poll(
        async () => {
          await page.clock.fastForward(SECOND);
          return (await read()).length;
        },
        { timeout: 30_000, intervals: [100] }
      )
      .toBeGreaterThan(0);
    const reloadedAt = await page.evaluate(() => Date.now());
    await page.reload();
    await expect(feedPost(page, 1)).toHaveCount(1);
    await readTopics(page, ids);
    const late = (await read()).map(({ readAt }) => readAt!).filter((at) => at >= reloadedAt);
    expect(late.length).toBeGreaterThan(0);
    // Those read before the reload aren't read again, and rounds are 10 minutes apart
    expect(late.length).toBeLessThan(ids.length);
    expect(Math.max(...late) - reloadedAt).toBeLessThan(5 * 60 * SECOND);
    await expectBadge(feedPost(page, 1), BRIDGE, 'listed');
  });
});

test.describe('in dark mode', () => {
  test.use({ persistGm: true });

  test('the badge can be read against the page', async ({ page }) => {
    await page.evaluate(() => {
      const data = JSON.parse(localStorage.getItem('BSKY_STORAGE')!);
      localStorage.setItem('BSKY_STORAGE', JSON.stringify({ ...data, colorMode: 'dark' }));
    });
    await page.reload();
    await expect(feedPost(page, 1)).toHaveCount(1);
    // The first round may have been cut short by the reload
    await readAgain(page);
    const badge = badgeOf(feedPost(page, 1));
    await expect(badge).toBeVisible();
    const contrast = await badge.evaluate((el) => {
      const rgb = (color: string) => {
        const context = document.createElement('canvas').getContext('2d')!;
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
      };
      const luminance = (color: string) =>
        rgb(color)
          .slice(0, 3)
          .map((value) => value / 255)
          .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
          .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
      let behind: Element | null = el;
      while (behind && rgb(getComputedStyle(behind).backgroundColor)[3] < 255) {
        behind = behind.parentElement;
      }
      const background = luminance(getComputedStyle(behind ?? document.body).backgroundColor);
      const text = luminance(getComputedStyle(el).color);
      return {
        background,
        ratio: (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05),
      };
    });
    expect(contrast.background).toBeLessThan(0.1);
    expect(contrast.ratio).toBeGreaterThanOrEqual(4.5);
  });
});

test.describe('the setting', () => {
  /** What only tags ask for: a trending topic's feed, and details of the posts on Home. */
  function tagRequests(page: Page, fake: Fake) {
    const kinds = { feeds: 0, posts: 0, handles: 0 };
    const { reply } = fake.refs as unknown as { reply: string };
    page.context().on('request', (request) => {
      const url = new URL(request.url());
      const has = (name: string, value: string) => url.searchParams.getAll(name).includes(value);
      if (url.searchParams.get('feed')?.startsWith(TOPIC_FEED)) kinds.feeds++;
      if (url.pathname.endsWith('.getPosts') && has('uris', reply)) kinds.posts++;
      if (url.pathname.endsWith('.getProfiles') && has('actors', 'tobias.test')) kinds.handles++;
    });
    return kinds;
  }

  for (const topicBadges of [true, false]) {
    test.describe(topicBadges ? 'on' : 'off', () => {
      test.use({ settings: { ...ON, topicBadges }, persistGm: true });

      test(
        topicBadges ? 'reads topics and posts' : 'reads and stores nothing',
        async ({ page, fake }) => {
          const requests = tagRequests(page, fake);
          // From the start, with the requests counted
          await page.reload();
          await expect(feedPost(page, 6)).toHaveCount(1);
          // A tag read follows the start of a round, so the second and third rounds prove the first
          for (let i = 0; i < 3; i++) await nextRound(page);
          if (topicBadges) {
            await readTopics(page);
            await expectBadge(itemOf(page, 'My answer to that.'), BRIDGE, 'thread');
            expect(requests.feeds).toBeGreaterThan(0);
            expect(requests.posts).toBeGreaterThan(0);
            expect(requests.handles).toBeGreaterThan(0);
            return;
          }
          expect(requests).toEqual({ feeds: 0, posts: 0, handles: 0 });
          const databases = await page.evaluate(async () => indexedDB.databases());
          expect(databases.map(({ name }) => name)).not.toContain(DB_NAME);
          await expect(page.locator(BADGE)).toHaveCount(0);
          await selectPost(page, feedPost(page, 1));
          await page.keyboard.press('#');
          await runTimers(page);
          await expect(menuOf(page)).toHaveCount(0);
          await expect(page.getByText(NO_TOPIC)).toHaveCount(0);
        }
      );
    });
  }

  test.describe('off, with a topic muted', () => {
    const mutedAt = new Date(FAKE_NOW).toISOString();
    const mute = {
      topicId: 'bridge',
      name: BRIDGE,
      description: '',
      category: '',
      mutedAt,
      updatedAt: mutedAt,
      removedAt: null,
      clearedAt: null,
      lastActiveAt: null,
    };
    test.use({
      settings: OFF,
      persistGm: true,
      gmValues: { [MUTES_KEY]: JSON.stringify({ version: 1, mutes: { bridge: mute } }) },
    });

    test('reads and saves that topic alone, and shows no badge', async ({ page }) => {
      const read = new Set<string>();
      page.context().on('request', (request) => {
        const feed = new URL(request.url()).searchParams.get('feed');
        if (feed?.startsWith(TOPIC_FEED)) read.add(feed.slice(TOPIC_FEED.length));
      });
      await page.reload();
      await expect(feedPost(page, 6)).toHaveCount(1);
      // The first load may have read it before the listener was there: wait for another read
      await readAgain(page, ['bridge']);
      await nextRound(page);
      expect([...read]).toEqual(['bridge']);
      expect((await savedTopics(page)).map(({ topicId }) => topicId)).toEqual(['bridge']);
      await expect(page.locator(BADGE)).toHaveCount(0);
    });
  });

  test.describe('turned on in the dialog', () => {
    test.use({ settings: OFF });

    test('tags the posts without waiting for the next round', async ({ page }) => {
      await expect.poll(async () => Boolean(await stored(page, ROUND_KEY))).toBe(true);
      const round = await stored(page, ROUND_KEY);
      await runTimers(page);
      await changeSettings(page, { topicBadges: true });
      await expectBadge(feedPost(page, 1), BRIDGE, 'listed');
      await readTopics(page);
      await expectBadge(itemOf(page, 'Worth quoting.'), BRIDGE, 'quote');
      expect(await stored(page, ROUND_KEY)).toEqual(round);
    });
  });

  test.describe('turned off in the dialog', () => {
    test.use({ sharedGm: true });

    test('badges go, in the other tab too', async ({ page, fake }) => {
      await readTopics(page);
      const other = await fake.openTab('/');
      for (const tab of [page, other]) await expectBadge(feedPost(tab, 1), BRIDGE, 'listed');
      await badgeOf(feedPost(other, 1)).click();
      await expect(menuOf(other)).toBeVisible();

      await page.bringToFront();
      await changeSettings(page, { topicBadges: false });
      await expect(page.locator(BADGE)).toHaveCount(0);
      // A tab looks at what others stored once a minute
      await other.clock.fastForward(MINUTE + SECOND);
      await expect(other.locator(BADGE)).toHaveCount(0);
      await expect(menuOf(other)).toHaveCount(0);
    });

    test('the saved topics are deleted, and stay so with another tab open', async ({
      page,
      fake,
    }) => {
      await readTopics(page);
      const other = await fake.openTab('/');
      await expectBadge(feedPost(other, 1), BRIDGE, 'listed');
      await page.bringToFront();
      await changeSettings(page, { topicBadges: false });
      await expect.poll(() => savedTopics(page)).toEqual([]);
      // The other tab hears of the setting within a minute, and must not save its copy again
      await other.clock.fastForward(MINUTE + SECOND);
      await expect(other.locator(BADGE)).toHaveCount(0);
      // As the only tab left it runs the rounds; the second comes after all the first would read
      await page.close();
      for (let i = 0; i < 2; i++) await nextRound(other);
      expect(await savedTopics(other)).toEqual([]);
    });
  });

  test.describe('without a login', () => {
    test.use({ settings: { ...ON, atprotoIdentifier: '', atprotoPassword: '' } });

    test('posts are looked up signed out, for the same badges', async ({ page, fake }) => {
      const hosts = new Set<string>();
      page.context().on('request', (request) => {
        const { hostname, pathname } = new URL(request.url());
        const isLookup = /getPosts$|getProfiles$/.test(pathname);
        if (isLookup && request.headers().authorization === undefined) hosts.add(hostname);
      });
      const requests = tagRequests(page, fake);
      await page.reload();
      await expect(feedPost(page, 6)).toHaveCount(1);
      await readTopics(page);
      await expectBadge(feedPost(page, 1), BRIDGE, 'listed');
      await expectBadge(itemOf(page, 'My answer to that.'), BRIDGE, 'thread');
      await expectBadge(itemOf(page, 'Worth quoting.'), BRIDGE, 'quote');
      await expectBadge(itemOf(page, 'Worth sharing.'), BRIDGE, 'link');
      await expect(badgeOf(feedPost(page, 4))).toHaveCount(0);
      expect(requests.posts).toBeGreaterThan(0);
      expect(hosts).toContain('public.api.bsky.app');
    });
  });
});

test.describe('the Watched tab', () => {
  const openPanel = async (page: Page) => {
    await new FeedPage(page).pressKey('Alt+w');
    await expect(page).toHaveURL(/\/notifications#watched$/);
    await expect(bellOf(page, 'bridge')).toBeVisible();
  };

  test('says how many posts are tagged', async ({ page }) => {
    await readTopics(page);
    for (const text of ['My answer to that.', 'Worth quoting.', 'Worth sharing.']) {
      await expect(badgeOf(itemOf(page, text))).toHaveCount(1);
    }
    const posts = await page.locator(ITEM).count();
    await openPanel(page);
    await expect(countLine(page)).toHaveText(
      `6 of ${posts} posts tagged: 3 listed, 1 by thread, 1 by quote, 1 by link`
    );
  });

  test.describe('with a topic that lists more later', () => {
    test.use({
      world: reasons().withEdit((world, refs) => {
        // The reply and the quote are in the topic only once it lists this post
        const { opening } = refs as unknown as { opening: string };
        const feed = world.topicFeeds.get('bridge')!;
        world.topicFeeds.set(
          'bridge',
          feed.filter((uri: string) => uri !== opening)
        );
      }),
    });

    test('a longer count moves neither the focus nor the page', async ({ page, fake }) => {
      await readTopics(page);
      // Looked up together with the reply and the quote
      await expectBadge(itemOf(page, 'Worth sharing.'), BRIDGE, 'link');
      const posts = await page.locator(ITEM).count();
      await openPanel(page);
      // Low, so that the page scrolls. The browser's own anchoring would hide a move.
      await page.setViewportSize({ width: 375, height: 320 });
      await page.addStyleTag({ content: '* { overflow-anchor: none !important; }' });
      const line = countLine(page);
      await expect(line).toHaveText(`3 of ${posts} posts tagged: 2 listed, 1 by link`);
      const bell = bellOf(page, 'bakeoff');
      await bell.focus();
      await bell.evaluate((el) => {
        (el as HTMLElement & { marked?: boolean }).marked = true;
        el.scrollIntoView({ block: 'center' });
      });
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
      const top = async () => (await bell.boundingBox())!.y;
      const height = async () => (await line.boundingBox())!.height;
      const before = { top: await top(), height: await height() };

      const { opening } = fake.refs as unknown as { opening: string };
      fake.world.topicFeeds.get('bridge')!.push(opening);
      await readAgain(page);
      await expect(line).toHaveText(
        `6 of ${posts} posts tagged: 3 listed, 1 by thread, 1 by quote, 1 by link`
      );
      expect(await height()).toBeGreaterThan(before.height);
      expect(Math.abs((await top()) - before.top)).toBeLessThanOrEqual(1);
      // The same button, not one drawn anew
      expect(
        await page.evaluate(
          () => (document.activeElement as HTMLElement & { marked?: boolean }).marked
        )
      ).toBe(true);
    });
  });

  test('has no count line once badges are turned off', async ({ page }) => {
    await openPanel(page);
    await expect(countLine(page)).toHaveText(/posts tagged/);
    await changeSettings(page, { topicBadges: false });
    await expect(countLine(page)).toBeHidden();
    await expect(countLine(page)).toBeEmpty();
  });

  test('brings a digest before the topics are read for tags', async ({ page, fake }) => {
    await readTopics(page);
    await badgeOf(feedPost(page, 1)).click();
    await menuItem(page, 'Watch').click();
    await expect
      .poll(async () => (await stored(page, TOPICS_KEY))?.topics?.bridge?.baselined)
      .toBe(true);
    await page.keyboard.press('Escape');

    // Hold the read of the other topic, which is only for tags
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    let held = 0;
    await page.route(
      (url) => url.searchParams.get('feed') === `${TOPIC_FEED}bakeoff`,
      async (route) => {
        held++;
        await released;
        await route.fallback();
      }
    );
    const now = await page.evaluate(() => Date.now());
    const uri = fake.world.addPost({
      author: 'tobias.test',
      createdAt: new Date(now).toISOString(),
      text: 'News from the bridge.',
      timeline: false,
    });
    fake.world.topicFeeds.get('bridge')!.unshift(uri);
    fake.world.topicFeeds.get('bakeoff')!.push(fake.refs.feed[3]);
    await page.clock.fastForward(DUE);
    await expect(
      page.locator('.bsky-nav-toast[data-toast-kind="topic"]').filter({ hasText: BRIDGE })
    ).toBeVisible();
    await expect.poll(() => held).toBe(1);
    await expect(badgeOf(feedPost(page, 4))).toHaveCount(0);
    release();
    await expectBadge(feedPost(page, 4), BAKE_OFF, 'listed');
  });
});
