/**
 * Bluesky's own notifications in What's new, against the fake Bluesky: likes and reposts by post,
 * new followers, and the replies, mentions and quotes to read. Fetching and toasts are in
 * news-toasts.spec.ts, the list itself in notification-bar.spec.ts.
 */

import type { Locator, Page } from '@playwright/test';
import { timeAgo, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

const SECOND = 1000;
const PANEL = '#bsky-nav-bar-panel';
const BELL = '.bsky-nav-watch-btn';
const WATCHES_KEY = 'bluesky_navigator_watches';
const NEWS_KEY = /^bluesky_navigator_news_did:/;
const HOSTILE = '<img src=x onerror=alert(1)> "quoted"';
const POPULAR = 'What I wrote about sourdough.';

type World = ReturnType<ReturnType<typeof worldBuilder>['build']>;
type Refs = Record<'mine' | 'theirs' | 'parent' | 'gita' | 'hugo' | 'below' | 'quote', string>;

const rkey = (uri: string) => uri.split('/').pop()!;

/** Add a notification of what somebody did to a post of the reader's, or for a follow to them. */
function did(w: World, who: string, reason: string, minutesAgo: number, subject = '', more = {}) {
  const author = `${who}.test`;
  const kind = reason.split('-')[0];
  const collection = { like: 'feed.like', repost: 'feed.repost' }[kind] ?? 'graph.follow';
  const uri = `at://${w.resolve(author)}/app.bsky.${collection}/n${w.notifications.length}`;
  const notification = {
    ...{ uri, author, reason, indexedAt: timeAgo(minutesAgo) },
    ...(subject && { reasonSubject: subject }),
    ...more,
  };
  w.notifications.push(notification);
  return notification;
}

/** Add a post that answers the reader, and its notification. */
function answer(
  w: World,
  reason: 'reply' | 'mention' | 'quote',
  who: string,
  minutesAgo: number,
  text: string,
  more: object
) {
  const author = `${who}.test`;
  const uri = w.addPost({ author, minutesAgo, text, timeline: false, ...more });
  w.notifications.push({ uri, author, reason, indexedAt: timeAgo(minutesAgo) });
  return uri;
}

const PEOPLE = ['dan', 'erin', 'finn', 'gita', 'hugo', 'ines', 'jo'];

function makeWorld(edit: (w: World, refs: Refs) => void = () => {}) {
  return worldBuilder()
    .withAccounts()
    .withFeed(6)
    .withEdit((w: World) => {
      for (const name of PEOPLE) {
        const displayName = name[0].toUpperCase() + name.slice(1);
        // One of the fake's pictures
        w.addAccount({ handle: `${name}.test`, displayName, avatarKey: 'orla-finch' });
      }
      const post = (author: string, minutesAgo: number, text: string) =>
        w.addPost({ author, minutesAgo, text, timeline: false });
      const mine = post(w.me, 90, POPULAR);
      const parent = post(w.me, 80, 'Which oven do you use?');
      const theirs = post('gita.test', 85, 'A post by Gita.');
      const gita = answer(w, 'reply', 'gita', 8, 'Have you tried the other one?', {
        replyTo: parent,
      });
      const refs: Refs = {
        ...{ mine, theirs, parent, gita },
        hugo: answer(w, 'mention', 'hugo', 9, 'Ask @demo.test about this', {}),
        below: answer(w, 'reply', 'jo', 5, 'Yes, that one is better.', { replyTo: gita }),
        quote: answer(w, 'quote', 'erin', 12, 'Look at this.', {
          embed: { type: 'quote', uri: parent },
        }),
      };
      did(w, 'dan', 'like', 2, mine);
      did(w, 'erin', 'like', 3, mine);
      did(w, 'dan', 'repost', 4, mine);
      did(w, 'ines', 'follow', 6);
      did(w, 'jo', 'starterpack-joined', 7);
      edit(w, refs);
      return refs;
    });
}

const world = makeWorld();
const built = world.build() as World;
const refs = world.refs() as Refs;

/** The stored watch of the reader's post with the replies, which it has found. */
function watchedParent() {
  const listed = (uri: string, author: string, path: string[]) => ({
    ...{ uri, rkey: rkey(uri), authorDid: built.resolve(`${author}.test`) },
    ...{ authorHandle: `${author}.test`, authorName: author, authorAvatar: '', path },
    ...{ text: built.posts.get(uri)!.text, indexedAt: built.posts.get(uri)!.createdAt },
  });
  const record = {
    postId: rkey(refs.parent),
    uri: refs.parent,
    url: `/profile/${built.me}/post/${rkey(refs.parent)}`,
    authorDid: built.me,
    authorHandle: 'demo.test',
    snippet: 'Which oven do you use?',
    watchedAt: timeAgo(600),
    updatedAt: timeAgo(0),
    lastActivityAt: timeAgo(5),
    removedAt: null,
    baselined: true,
    known: [refs.gita, refs.below],
    knownBefore: null,
    unseen: [listed(refs.gita, 'gita', []), listed(refs.below, 'jo', [rkey(refs.gita)])],
  };
  return JSON.stringify({ version: 1, watches: { [record.postId]: record } });
}
const PARENT_THREAD = `thread:${rkey(refs.parent)}`;

const settings = { hoverToFocus: false, toastNotifications: false, watchToasts: false };
test.use({ world, settings });

const panelOf = (page: Page) => page.locator(PANEL);
const summary = (page: Page) => page.locator('.bsky-nav-bar-toggle');
const group = (page: Page, key: string) =>
  panelOf(page).locator(`.bsky-nav-bar-group[data-bar-key="${key}"]`);
const likesOf = (page: Page, uri = refs.mine) => group(page, `likes:${uri}`);
const followers = (page: Page) => group(page, 'followers');
const answers = (page: Page) => group(page, 'answers');
const rowsOf = (page: Page, key: string) =>
  panelOf(page).locator(`.bsky-nav-bar-item[data-bar-key^="${key} "]`);
const answerRow = (page: Page, text: string) => rowsOf(page, 'answers').filter({ hasText: text });
const mainOf = (item: Locator) => item.locator('[data-bar-focus]');
const namesOf = (item: Locator) => item.locator('.bsky-nav-bar-names');
const post = (page: Page) => panelOf(page).locator('.bsky-nav-bar-post');
const popup = (page: Page) => page.locator('.bsky-nav-bar-hover-post');
const removeOf = (row: Locator) => row.getByRole('button', { name: /^Remove/ });
const foldOf = (heading: Locator) => heading.locator('[data-bar-action="fold"]');
const press = (page: Page, key: string) => page.keyboard.press(key);
const boxOf = async (locator: Locator) => (await locator.boundingBox())!;

async function ready(page: Page) {
  await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
}

async function openPanel(page: Page) {
  await ready(page);
  await expect(summary(page)).toContainText('new');
  await press(page, 'b');
  await expect(panelOf(page)).toBeVisible();
}

/** Go to a heading with the keys, and list what is in it. */
async function expand(page: Page, heading: Locator) {
  await mainOf(heading).focus();
  await press(page, 'ArrowRight');
  await expect(mainOf(heading)).toHaveAttribute('aria-expanded', 'true');
}

/** Hold the script's login back until what this gives is called: the news come after the page then. */
async function holdLogin(page: Page) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/com\.atproto\.server\.createSession/, async (route) => {
    await held;
    await route.fallback();
  });
  return () => release();
}

const nextFetch = (page: Page) => page.clock.fastForward(31 * SECOND);

type Item = { uri: string; cleared?: boolean; readAt?: string };
async function storedItems(fake: Fake): Promise<Item[]> {
  const values = await fake.gm();
  const key = Object.keys(values).find((name) => NEWS_KEY.test(name));
  return key ? JSON.parse(values[key] as string).items : [];
}
const clearedIds = async (fake: Fake) =>
  (await storedItems(fake)).filter((item) => item.cleared).map((item) => rkey(item.uri));

const watchesOf = async (fake: Fake) =>
  JSON.parse(((await fake.gm())[WATCHES_KEY] as string | undefined) ?? '{"watches":{}}').watches;

test.describe('what it lists', () => {
  test('one group for each liked post, one of followers, and one of answers', async ({ page }) => {
    await openPanel(page);
    // The liked post, the followers, and four answers
    await expect(summary(page)).toHaveText('6 new');
    const likes = likesOf(page);
    await expect(likes).toContainText('2 likes and 1 repost');
    await expect(likes.locator('.bsky-nav-bar-group-snippet')).toHaveText(POPULAR);
    await expect(namesOf(likes)).toHaveText('@dan.test · @erin.test');
    await expect(mainOf(likes)).toHaveAttribute('aria-expanded', 'false');
    await expect(followers(page)).toContainText('2 new followers');
    await expect(namesOf(followers(page))).toHaveText('@ines.test · @jo.test');
    await expect(answers(page)).toContainText('4 replies, mentions and quotes');
    await expect(rowsOf(page, 'answers')).toHaveCount(4);
    await expect(rowsOf(page, 'followers')).toHaveCount(0);

    // An answer to one that is listed is below it
    const levels = rowsOf(page, 'answers');
    await expect(levels.nth(0)).toContainText('Have you tried');
    await expect(levels.nth(1)).toContainText('Yes, that one');
    await expect(levels.nth(1)).toHaveClass(/bsky-nav-bar-level-2/);
    await expect(levels.nth(2)).toHaveClass(/bsky-nav-bar-level-1/);
    await expect(answerRow(page, 'Ask @demo.test')).toContainText('Mentioned you');
    await expect(answerRow(page, 'Look at this')).toContainText('Quoted');
  });

  test('each person has a row that leads to the profile', async ({ page }) => {
    await openPanel(page);
    await expand(page, likesOf(page));
    const people = rowsOf(page, `likes:${refs.mine}`);
    await expect(people).toHaveCount(3);
    await expect(people.nth(0)).toContainText('Dan');
    await expect(people.nth(0)).toContainText('Liked');
    await expect(people.nth(2)).toContainText('Dan');
    await expect(people.nth(2)).toContainText('Reposted');
    await expect(mainOf(people.nth(1))).toHaveAttribute('href', '/profile/erin.test');
    await expect(namesOf(likesOf(page))).toBeHidden();
    await expect(likesOf(page)).toContainText(POPULAR);

    await expand(page, followers(page));
    const joined = rowsOf(page, 'followers').nth(1);
    await expect(joined).toContainText('Joined your starter pack');
    await expect(rowsOf(page, 'followers').nth(0)).not.toContainText('Followed');
    await press(page, 'ArrowLeft');
    await expect(rowsOf(page, 'followers')).toHaveCount(0);
    // A press on it does the same, as it has no page
    await mainOf(followers(page)).click();
    await expect(rowsOf(page, 'followers')).toHaveCount(2);
    await expect(mainOf(followers(page))).toBeFocused();
    await foldOf(likesOf(page)).click();
    await expect(people).toHaveCount(0);
  });

  test('the newest is in the summary', async ({ page }) => {
    await ready(page);
    await expect(summary(page)).toHaveText('6 new @dan.test liked your post');
    await expect(summary(page)).toHaveAccessibleName(
      "What's new, 6 new, @dan.test liked your post"
    );
  });

  for (const [name, off, left] of [
    ['newsLikes', { newsLikes: false }, ['answers']],
    ['newsReplies', { newsReplies: false }, [`likes:${refs.mine}`, 'followers']],
  ] as const) {
    test.describe(`with ${name} off`, () => {
      test.use({ settings: { ...settings, ...off } });

      test('it lists only the others', async ({ page }) => {
        await openPanel(page);
        const keys = () =>
          panelOf(page)
            .locator('.bsky-nav-bar-group')
            .evaluateAll((els) => els.map((el) => el.getAttribute('data-bar-key')));
        await expect.poll(keys).toEqual(left);
      });
    });
  }

  test.describe('without an app password', () => {
    test.use({ settings: { ...settings, atprotoIdentifier: '', atprotoPassword: '' } });

    test('it is empty', async ({ page }) => {
      await ready(page);
      await press(page, 'b');
      await expect(panelOf(page)).toContainText('Nothing new');
      await page.clock.fastForward(31 * SECOND);
      await expect(panelOf(page)).toContainText('Nothing new');
    });
  });
});

test.describe('likes', () => {
  test('resting the mouse on the heading shows the post, and nothing on a person', async ({
    page,
  }) => {
    await openPanel(page);
    await expand(page, likesOf(page));
    const people = rowsOf(page, `likes:${refs.mine}`);
    await mainOf(people.nth(0)).hover();
    await page.clock.runFor(1000);
    await expect(popup(page)).toBeHidden();
    await mainOf(likesOf(page)).hover();
    await page.clock.runFor(400);
    await expect(popup(page).locator('.sidecar-post-content')).toHaveText(POPULAR);
    // Another group's heading has no post
    await mainOf(followers(page)).hover();
    await page.clock.runFor(1000);
    await expect(popup(page)).toBeHidden();
  });

  test('the keys for posts do nothing on a person or the headings', async ({ page, fake }) => {
    await openPanel(page);
    await expand(page, likesOf(page));
    const url = page.url();
    for (const target of [
      likesOf(page),
      rowsOf(page, `likes:${refs.mine}`).nth(0),
      followers(page),
      answers(page),
    ]) {
      await mainOf(target).focus();
      for (const key of ['l', 'p', 'P', 'w', 'W', 'M']) await press(page, key);
      await expect(mainOf(target)).toBeFocused();
    }
    await expect(page.locator('[role="menu"], .bsky-nav-mute-toast')).toHaveCount(0);
    await expect(post(page)).toHaveCount(0);
    await expect(likesOf(page).locator(BELL)).toHaveCount(0);
    expect(page.url()).toBe(url);
    expect(await watchesOf(fake)).toEqual({});
    expect(await clearedIds(fake)).toEqual([]);
    await expect(summary(page)).toHaveText('6 new');
  });

  test('× takes a person away, and the heading and count follow', async ({ page, fake }) => {
    await openPanel(page);
    await expand(page, likesOf(page));
    const people = rowsOf(page, `likes:${refs.mine}`);
    const top = (await boxOf(removeOf(people.nth(0)))).y;
    await removeOf(people.nth(0)).click();
    await expect(people).toHaveCount(2);
    await expect(likesOf(page)).toContainText('1 like and 1 repost');
    await expect(mainOf(people.nth(0))).toBeFocused();
    expect(Math.abs((await boxOf(removeOf(people.nth(0)))).y - top)).toBeLessThan(1.5);
    await expect(summary(page)).toHaveText('6 new');
    for (let i = 0; i < 2; i += 1) await press(page, 'x');
    await expect(likesOf(page)).toHaveCount(0);
    await expect(summary(page)).toHaveText('5 new');
    await expect.poll(async () => (await clearedIds(fake)).length).toBe(3);
  });

  test('"Mark all" clears one group, and the one at the top all of them', async ({ page }) => {
    await openPanel(page);
    await followers(page).getByRole('button', { name: 'Mark all: 2 new followers' }).click();
    await expect(followers(page)).toHaveCount(0);
    await expect(summary(page)).toHaveText('5 new');
    await panelOf(page).getByRole('button', { name: 'Mark all: everything' }).click();
    await expect(panelOf(page)).toContainText('Nothing new');
    await nextFetch(page);
    await expect(panelOf(page)).toContainText('Nothing new');
  });

  test.describe('across page loads', () => {
    test.use({ persistGm: true });

    test('a person is done with once followed, and so is a post', async ({ page, fake }) => {
      await openPanel(page);
      await expand(page, likesOf(page));
      const people = rowsOf(page, `likes:${refs.mine}`);
      await mainOf(people.nth(1)).click();
      await expect(page).toHaveURL(/\/profile\/erin\.test$/);
      await expect(panelOf(page)).toBeHidden();
      await expect.poll(async () => (await clearedIds(fake)).length).toBe(1);
      await expect(summary(page)).toContainText('6 new');
      await summary(page).click();
      await expect(likesOf(page)).toContainText('1 like and 1 repost');
      await mainOf(likesOf(page)).focus();
      await press(page, 'Enter');
      await expect(page).toHaveURL(new RegExp(`/post/${rkey(refs.mine)}$`));
      await expect.poll(async () => (await clearedIds(fake)).length).toBe(3);
      await expect(summary(page)).toContainText('5 new');
    });
  });

  test.describe('of a repost, a deleted post and a feed', () => {
    const GONE = 'at://did:plc:nobody/app.bsky.feed.post/gone';
    const feedUri = 'at://did:plc:nobody/app.bsky.feed.generator/cats';
    test.use({
      world: makeWorld((w, { theirs }) => {
        w.notifications.length = 0;
        did(w, 'dan', 'like-via-repost', 1, theirs);
        did(w, 'erin', 'repost-via-repost', 2, theirs);
        did(w, 'finn', 'like', 3, GONE);
        did(w, 'finn', 'like', 4, feedUri);
      }),
    });

    test('each says what it is', async ({ page }) => {
      await ready(page);
      await expect(summary(page)).toHaveText('3 new @dan.test liked your repost');
      await press(page, 'b');
      const reposted = likesOf(page, refs.theirs);
      await expect(reposted).toContainText('@gita.test: A post by Gita.');
      await expand(page, reposted);
      const people = rowsOf(page, `likes:${refs.theirs}`);
      await expect(people.nth(0)).toContainText('Liked your repost');
      await expect(people.nth(1)).toContainText('Reposted your repost');
      await expect(panelOf(page)).not.toContainText('your post');
      await expect(likesOf(page, GONE)).toContainText('Deleted post');
      await expect(likesOf(page, feedUri)).toContainText('Your feed');
      await mainOf(likesOf(page, GONE)).hover();
      await page.clock.runFor(1000);
      await expect(popup(page)).toBeHidden();
    });
  });

  test.describe('200 of one post', () => {
    test.use({
      world: makeWorld((w, { mine }) => {
        w.notifications.length = 0;
        for (let i = 0; i < 200; i += 1) {
          w.addAccount({
            handle: `fan${i}.test`,
            displayName: `Fan ${i}`,
            avatarKey: 'orla-finch',
          });
          did(w, `fan${i}`, 'like', 1 + i, mine);
        }
      }),
    });

    test('are one group with 10 rows, one in the count', async ({ page }) => {
      await openPanel(page);
      await expect(summary(page)).toHaveText('1 new');
      // One request gives 100, so it takes two
      await expect(likesOf(page)).toContainText('200 likes');
      await expand(page, likesOf(page));
      const people = rowsOf(page, `likes:${refs.mine}`);
      await expect(people).toHaveCount(10);
      await panelOf(page).getByRole('button', { name: 'Show 10 more' }).click();
      await expect(people).toHaveCount(20);
      await expect(mainOf(people.nth(10))).toBeFocused();
      await expect(summary(page)).toHaveText('1 new');
    });
  });
});

test.describe('while the list is open', () => {
  test('a like taken back and a new one leave the row the reader is on in place', async ({
    page,
    fake,
  }) => {
    await openPanel(page);
    await expand(page, likesOf(page));
    const people = rowsOf(page, `likes:${refs.mine}`);
    const erin = people.filter({ hasText: 'Erin' });
    await mainOf(erin).focus();
    const top = (await boxOf(mainOf(erin))).y;
    const { notifications } = fake.world;
    const dan = notifications.findIndex(
      (n: { reason: string; author: string }) => n.reason === 'like' && n.author === 'dan.test'
    );
    notifications.splice(dan, 1);
    did(fake.world, 'finn', 'like', 0, refs.mine);
    did(fake.world, 'gita', 'follow', 0);
    await nextFetch(page);
    await expect(people.filter({ hasText: 'Finn' })).toHaveCount(1);
    await expect(people).toHaveCount(3);
    await expect(followers(page)).toContainText('3 new followers');
    await expect(mainOf(erin)).toBeFocused();
    expect(Math.abs((await boxOf(mainOf(erin))).y - top)).toBeLessThan(1.5);
    // New ones come last
    await expect(people.nth(2)).toContainText('Finn');

    // Now the reader's own
    const erins = notifications.findIndex(
      (n: { reason: string; author: string }) => n.reason === 'like' && n.author === 'erin.test'
    );
    notifications.splice(erins, 1);
    await nextFetch(page);
    await expect(people).toHaveCount(2);
    // On to the one that followed it
    await expect(mainOf(people.nth(0))).toBeFocused();
    await expect(people.nth(0)).toContainText('Dan');
  });
});

test.describe('answers', () => {
  test('coming to one opens and reads it, and it stays, dimmed', async ({ page, fake }) => {
    await openPanel(page);
    const mention = answerRow(page, 'Ask @demo.test');
    await mainOf(mention).click();
    await expect(post(page)).toContainText('Ask @demo.test about this');
    await expect(summary(page)).toHaveText('5 new');
    await expect(answers(page)).toContainText('3 new');
    await press(page, 'j');
    await expect(mention).toHaveClass(/bsky-nav-bar-read/);
    await expect(summary(page)).toHaveText('4 new');
    await expect
      .poll(async () => (await storedItems(fake)).filter((item) => item.readAt).length)
      .toBe(2);
    await page.clock.fastForward(24 * 3600 * SECOND);
    await nextFetch(page);
    await expect(mention).toHaveCount(0);
  });

  test('l, the bell, w and W, and the post under the mouse work as in threads', async ({
    page,
    fake,
  }) => {
    await openPanel(page);
    const gita = answerRow(page, 'Have you tried');
    await mainOf(gita).hover();
    await page.clock.runFor(400);
    await expect(popup(page).locator('.sidecar-post-content')).toHaveText(
      'Have you tried the other one?'
    );
    await expect(summary(page)).toHaveText('6 new');

    // Beside one another: a mention has one too
    await expect(gita.locator(BELL)).toBeVisible();
    await expect(answerRow(page, 'Ask @demo.test').locator(BELL)).toBeVisible();
    await gita.locator(BELL).click();
    await expect(gita.locator(BELL)).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => Object.keys(await watchesOf(fake))).toEqual([rkey(refs.gita)]);
    // It is still here, as the watch is of what comes below it
    await expect(gita).toHaveCount(1);

    await mainOf(gita).focus();
    await press(page, 'w');
    await expect(gita.locator(BELL).first()).toHaveAttribute('aria-pressed', 'false');
    const { likeCount } = fake.world.posts.get(refs.gita)!;
    await press(page, 'l');
    await expect.poll(() => fake.world.posts.get(refs.gita)!.likeCount).toBe(likeCount + 1);
    await press(page, 'p');
    await expect(page.locator('.bsky-nav-sidecar-repost-menu')).toBeVisible();
    await press(page, 'Escape');
    await press(page, 'W');
    await expect(page.locator('.bsky-nav-watch-menu')).toBeVisible();
  });

  test('× and x take one away, and one below it moves up', async ({ page, fake }) => {
    await openPanel(page);
    await removeOf(answerRow(page, 'Have you tried')).click();
    await expect(answerRow(page, 'Have you tried')).toHaveCount(0);
    await expect(answerRow(page, 'Yes, that one')).toHaveClass(/bsky-nav-bar-level-1/);
    await expect(answers(page)).toContainText('3 replies, mentions and quotes');
    await expect(summary(page)).toHaveText('5 new');
    // Not read by that
    expect((await storedItems(fake)).filter((item) => item.readAt)).toEqual([]);
    expect(await clearedIds(fake)).toEqual([rkey(refs.gita)]);
  });

  test('collapsed it names the people, and the arrow keys open it again', async ({ page }) => {
    await openPanel(page);
    await mainOf(answers(page)).focus();
    await press(page, 'ArrowLeft');
    await expect(rowsOf(page, 'answers')).toHaveCount(0);
    await expect(namesOf(answers(page))).toHaveText(
      '@jo.test · @gita.test · @hugo.test · @erin.test'
    );
    await press(page, 'ArrowRight');
    await expect(rowsOf(page, 'answers')).toHaveCount(4);
    await expect(namesOf(answers(page))).toBeHidden();
    // A reply with an answer below it collapses too
    await foldOf(answerRow(page, 'Have you tried')).click();
    await expect(rowsOf(page, 'answers')).toHaveCount(3);
    await expect(answerRow(page, 'Have you tried')).toContainText('1 reply, 1 new');
  });

  test('replies move to their thread once that is watched, and are never there twice', async ({
    page,
  }) => {
    await openPanel(page);
    await expect(answerRow(page, 'Have you tried')).toHaveCount(1);
    // The most often a reply is listed at any moment
    await page.evaluate((uri) => {
      const w = window as unknown as { most: number };
      w.most = 0;
      const count = () => {
        const rows = document.querySelectorAll(`#bsky-nav-bar-panel [data-bar-key$="${uri}"]`);
        w.most = Math.max(w.most, rows.length);
      };
      new MutationObserver(count).observe(document.getElementById('bsky-nav-bar-panel')!, {
        childList: true,
        subtree: true,
      });
      count();
    }, refs.gita);
    // As a watch of another device that has found them already
    await page.evaluate(
      ([name, text]) => {
        (window as unknown as { GM_setValue(k: string, v: string): void }).GM_setValue(name, text);
        document.dispatchEvent(new Event('visibilitychange'));
      },
      [WATCHES_KEY, watchedParent()] as const
    );
    await expect(rowsOf(page, PARENT_THREAD).filter({ hasText: 'Have you tried' })).toHaveCount(1);
    await expect(answerRow(page, 'Have you tried')).toHaveCount(0);
    await expect(rowsOf(page, 'answers')).toHaveCount(2);
    await expect(summary(page)).toHaveText('6 new');
    expect(await page.evaluate(() => (window as unknown as { most: number }).most)).toBe(1);
  });
});

test.describe('with odd names and texts', () => {
  test.use({
    world: makeWorld((w, { mine }) => {
      w.notifications.length = 0;
      w.addAccount({ handle: 'odd.test', displayName: HOSTILE, avatarKey: 'orla-finch' });
      w.posts.get(mine)!.text = HOSTILE;
      did(w, 'odd', 'like', 1, mine);
      answer(w, 'mention', 'odd', 2, HOSTILE, {});
    }),
    settings: { ...settings, barNews: 'Buttons' },
  });

  test('they are only text', async ({ page }) => {
    await openPanel(page);
    await expand(page, likesOf(page));
    await expect(likesOf(page)).toContainText(HOSTILE);
    await expect(rowsOf(page, `likes:${refs.mine}`).locator('.bsky-nav-bar-name')).toHaveText(
      HOSTILE
    );
    await expect(answerRow(page, HOSTILE)).toHaveCount(1);
    await expect(page.locator('img[src="x"]')).toHaveCount(0);
  });
});

test.describe('as buttons', () => {
  test.use({ settings: { ...settings, barNews: 'Buttons' } });
  const tasks = (page: Page) => page.locator('.bsky-nav-bar-task[data-bar-task]');
  const task = (page: Page, key: string) =>
    page.locator(`.bsky-nav-bar-task[data-bar-task="${key}"]`);

  test('each group has one, which opens the list there', async ({ page }) => {
    await ready(page);
    await expect(tasks(page)).toHaveCount(3);
    // The newest first, also with news that come with the login
    await expect(tasks(page).nth(0)).toHaveAttribute('data-bar-task', `likes:${refs.mine}`);
    const likes = task(page, `likes:${refs.mine}`);
    await expect(likes).toHaveAttribute('title', `2 likes and 1 repost: ${POPULAR}`);
    await expect(likes).toHaveAccessibleName(`2 likes and 1 repost: ${POPULAR}`);
    await expect(likes.locator('.bsky-nav-bar-task-text')).toHaveText(POPULAR);
    await expect(likes.locator('.bsky-nav-bar-task-count')).toHaveText('3');
    await expect(likes.locator('svg').filter({ visible: true })).toHaveCount(1);
    await expect(task(page, 'followers')).toHaveAttribute(
      'title',
      '2 new followers: @ines.test · @jo.test'
    );
    await expect(task(page, 'answers')).toHaveAttribute(
      'title',
      /^4 replies, mentions and quotes: @jo\.test · /
    );

    await likes.click();
    await expect(mainOf(likesOf(page))).toBeFocused();
    await expect(rowsOf(page, `likes:${refs.mine}`)).toHaveCount(3);
    await expect(likes).toHaveAttribute('aria-current', 'true');
    await expect(summary(page)).toHaveText('6 new');
    await press(page, 'Shift+ArrowRight');
    await expect(mainOf(answers(page))).toBeFocused();
    await task(page, 'answers').click();
    await expect(panelOf(page)).toBeHidden();
  });
});

test.describe('with the list open as the page loads', () => {
  test.use({
    persistGm: true,
    settings: { ...settings, barNews: 'Buttons' },
    gmValues: { [WATCHES_KEY]: watchedParent() },
  });

  test('what comes with the login goes to its place, not to the end', async ({ page }) => {
    await openPanel(page);
    await expect(likesOf(page)).toBeVisible();
    const login = await holdLogin(page);
    await page.reload();
    await expect(group(page, PARENT_THREAD)).toBeVisible();
    await expect(summary(page)).toHaveText('2 new');
    login();
    await expect(answers(page)).toBeVisible();
    const keysOf = (attr: string, el: string) => () =>
      page
        .locator(`${el}[${attr}]`)
        .evaluateAll((els, a) => els.map((e) => e.getAttribute(a)), attr);
    const order = [`likes:${refs.mine}`, PARENT_THREAD, 'followers', 'answers'];
    await expect.poll(keysOf('data-bar-key', '.bsky-nav-bar-group')).toEqual(order);
    await expect.poll(keysOf('data-bar-task', '.bsky-nav-bar-task')).toEqual(order);
  });
});

test.describe('for screen readers', () => {
  test.use({ persistGm: true });
  const live = (page: Page) =>
    page.evaluate(() => (window as unknown as { heard: string[] }).heard);

  test('a page load says nothing, and a new one is said', async ({ page, fake }) => {
    await ready(page);
    await expect(summary(page)).toContainText('6 new');
    await page.addInitScript(() => {
      const w = window as unknown as { heard: string[] };
      w.heard = [];
      new MutationObserver((changes) => {
        for (const added of changes.flatMap((change) => [...change.addedNodes])) {
          const el = added as HTMLElement;
          if (el.matches?.('.sr-only[aria-live]')) w.heard.push(el.textContent!);
        }
      }).observe(document, { childList: true, subtree: true });
    });
    const login = await holdLogin(page);
    await page.reload();
    await ready(page);
    await expect(summary(page)).toHaveText('');
    login();
    await expect(summary(page)).toContainText('6 new');
    await page.clock.runFor(8 * SECOND);
    expect(await live(page)).toEqual([]);
    answer(fake.world, 'mention', 'finn', 0, 'And you?', {});
    await nextFetch(page);
    await expect(summary(page)).toContainText('7 new');
    await page.clock.runFor(8 * SECOND);
    await expect.poll(() => live(page)).toContain('7 new');
  });
});

test.describe('on a phone', () => {
  test.use({ mobile: true });

  test('it fits, and all there is to tap has room', async ({ page }) => {
    await ready(page);
    await expect(summary(page)).toContainText('6 new');
    await summary(page).tap();
    await expect(namesOf(likesOf(page))).toBeVisible();
    await foldOf(likesOf(page)).tap();
    await expect(rowsOf(page, `likes:${refs.mine}`)).toHaveCount(3);
    await mainOf(followers(page)).tap();
    await expect(rowsOf(page, 'followers')).toHaveCount(2);
    const controls = await panelOf(page)
      .locator('.bsky-nav-bar-list')
      .locator('a, button')
      .filter({ visible: true })
      .all();
    expect(controls.length).toBeGreaterThan(15);
    for (const control of controls) {
      const { x, width, height } = await boxOf(control);
      expect(height, await control.innerHTML()).toBeGreaterThanOrEqual(40);
      expect(x + width).toBeLessThanOrEqual(390);
    }
    const isWide = await panelOf(page)
      .locator('.bsky-nav-bar-list')
      .evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(isWide).toBe(false);
  });
});
