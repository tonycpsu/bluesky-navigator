/**
 * The second line of the topics bar, with the posts of the topic (src/bar/PostLine.js), against the
 * fake Bluesky. Which posts are chosen is in tests/unit/topicPicks.test.mjs, and when they are read
 * in topicPosts.test.mjs.
 */

import type { Page } from '@playwright/test';
import { TRENDING_DID, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';
import { changeSettings, trending, type Topic } from './topics-bar-helpers';

const BAR = '#bsky-navigator-global-statusbar';
const TOPIC = '.bsky-nav-bar-topics';
const POSTS = '.bsky-nav-bar-topic-posts';
const CURRENT = '.bsky-nav-bar-topic-item:not(.bsky-nav-bar-topic-leaving)';
const HOSTILE =
  '<img src=x onerror=alert(1)> Harbor Bridge is closed after cracks were found today';
const HOSTILE_NAME = '<b>Mayor</b> Hollis resigns';

type World = ReturnType<ReturnType<typeof worldBuilder>['build']>;

const BRIDGE: Topic = {
  id: 'bridge',
  name: 'Harbor Bridge',
  description: 'The harbor bridge is closed',
};
const COMET: Topic = { id: 'comet', name: 'Comet', description: 'Seen with the naked eye' };

const TAKES = [
  'My ferry commute doubles until the spring because that harbor bridge is closed to everyone',
  'Engineers warned about harbor bridge corrosion in a report eleven months before this happened',
  'Trucks are queueing along the northern tunnel as the harbor bridge cannot carry them anymore',
  'Council budget papers show harbor bridge maintenance was postponed for four winters running',
  'Cyclists lost their only crossing, since the harbor bridge had the sole protected lane there',
];

/** Harbor Bridge, whose posts quote one that isn't among them, and Comet, whose posts say nothing. */
const world = worldBuilder()
  .withAccounts(8)
  .withFeed(6)
  .withTrends([
    { id: 'bridge', name: BRIDGE.name },
    { id: 'comet', name: COMET.name, posts: [{ text: 'So pretty' }, { text: 'Wow, look up!' }] },
  ])
  .withEdit((w: World) => {
    const source = w.addPost({
      author: 'orla.test',
      minutesAgo: 170,
      text: HOSTILE,
      timeline: false,
    });
    const authors = [...w.accounts.values()].map(({ handle }) => handle);
    const others = authors.filter((handle) => !['orla.test', 'demo.test'].includes(handle));
    TAKES.forEach((text, i) => {
      const uri = w.addQuote({ uri: source, author: others[i], text, minutesAgo: 20 + i });
      w.posts.get(uri)!.likeCount = 10 + i;
      w.topicFeeds.get('bridge')!.push(uri);
    });
    return { source };
  });
const { source } = world.refs() as unknown as { source: string };
const sourcePath = `/profile/${source.split('/')[2]}/post/${source.split('/').pop()}`;

const ON = {
  hoverToFocus: false,
  topicAlerts: false,
  topicsBar: true,
  topicsBarSeconds: 2,
  topicsBarPosts: 2,
  topicsBarPostsPlace: 'Below the topic',
};
const HELD = { ...ON, topicsBarSeconds: 60 };
test.use({ world, settings: ON, gmValues: trending(BRIDGE, COMET) });

const posts = (page: Page) => page.locator(POSTS);
const link = (page: Page) => posts(page).getByRole('link');
const post = (page: Page) => posts(page).locator(CURRENT);
const topic = (page: Page) => page.locator(`${TOPIC} ${CURRENT} .bsky-nav-bar-topic-name`);
const leaving = (page: Page) => page.locator('.bsky-nav-bar-topic-leaving');
const preview = (page: Page) => page.locator('.bsky-nav-bar-hover-post').filter({ visible: true });
const heightOf = async (page: Page, selector: string) =>
  (await page.locator(selector).boundingBox())!.height;
const ready = (page: Page) => expect.poll(selectedNumber(new FeedPage(page))).toBe(1);

/** The topic feeds read from now on, by topic. */
function watchReads(page: Page) {
  const read: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!url.pathname.endsWith('app.bsky.feed.getFeed')) return;
    const feed = url.searchParams.get('feed')!;
    if (feed.includes(TRENDING_DID)) read.push(feed.split('/').pop()!);
  });
  return read;
}

test.describe('as the settings come', () => {
  test.use({ settings: { ...HELD, topicsBarPosts: undefined, topicsBarPostsPlace: undefined } });

  test('there is no second line, nor a request for it, until the settings say so', async ({
    page,
  }) => {
    const read = watchReads(page);
    await page.reload();
    await ready(page);
    await expect(topic(page)).toHaveText('Harbor Bridge');
    await expect(posts(page)).toBeHidden();
    const low = await heightOf(page, `${BAR} .bsky-nav-bar-summary`);
    await page.waitForTimeout(500);
    expect(read).toEqual([]);

    await changeSettings(page, {
      topicsBarPostsPlace: 'Below the topic',
      topicsBarPosts: '2',
    });
    await expect(posts(page)).toBeVisible();
    await expect(post(page)).toContainText('Harbor Bridge is closed after cracks');
    expect(await heightOf(page, `${BAR} .bsky-nav-bar-summary`)).toBeCloseTo(low + 26, 0);
    // That of the topic shown and the next one
    await expect.poll(() => read).toEqual(['bridge', 'comet']);

    await changeSettings(page, { topicsBarPostsPlace: 'None' });
    await expect(posts(page)).toBeHidden();
    expect(await heightOf(page, `${BAR} .bsky-nav-bar-summary`)).toBe(low);
  });
});

test('the source comes first, then another post, and only then the next topic', async ({
  page,
}) => {
  const read = watchReads(page);
  await page.reload();
  await expect(post(page)).toHaveText(`Source · Orla Finch: ${HOSTILE}`);
  await expect(posts(page).locator('img')).toHaveCount(0);
  await expect(link(page)).toHaveAttribute('href', sourcePath);
  await expect(topic(page)).toHaveText('Harbor Bridge');

  await expect(link(page)).not.toHaveAttribute('href', sourcePath);
  await expect(post(page)).not.toContainText('Source');
  await expect(topic(page)).toHaveText('Harbor Bridge');
  const shownAt = Date.now();
  await expect(topic(page)).toHaveText('Comet');
  expect(Date.now() - shownAt).toBeGreaterThan(1500);

  // Nothing stands for this one. The line keeps its height
  await expect(link(page)).toBeHidden();
  await expect(posts(page)).toBeVisible();
  expect(await heightOf(page, POSTS)).toBe(26);
  await expect(topic(page)).toHaveText('Harbor Bridge');
  await expect(link(page)).toHaveAttribute('href', sourcePath);
  expect(read.sort()).toEqual(['bridge', 'comet']);
});

test('a topic whose posts can’t be read or come late isn’t held up', async ({ page }) => {
  let answer: () => void = () => {};
  const isAnswered = new Promise<void>((resolve) => (answer = resolve));
  await page.route(/getFeed\?.*generator%2Fbridge/, async (route) => {
    await isAnswered;
    await route.fallback();
  });
  await page.reload();
  await expect(topic(page)).toHaveText('Harbor Bridge');
  await expect(topic(page)).toHaveText('Comet', { timeout: 6000 });
  await expect(link(page)).toBeHidden();
  await expect(topic(page)).toHaveText('Harbor Bridge');
  answer();
  await expect(link(page)).toHaveAttribute('href', sourcePath);
});

test.describe('the author of the source muted on Bluesky', () => {
  test('it is not shown, though others quote it', async ({ page, fake }) => {
    fake.world.mutes.add(fake.world.resolve('orla.test'));
    await page.reload();
    await expect(link(page)).toBeVisible();
    await expect(post(page)).toContainText('harbor bridge');
    await expect(post(page)).not.toContainText('cracks');
    await expect(post(page)).not.toContainText('Source');
  });
});

test.describe('the post in full', () => {
  test.use({ settings: HELD });

  test('comes with the mouse, which holds both lines, and can be liked there', async ({ page }) => {
    await expect(link(page)).toHaveAttribute('href', sourcePath);
    await expect(leaving(page)).toHaveCount(0);
    await link(page).hover();
    await expect(preview(page)).toContainText(HOSTILE);
    const box = (await preview(page).boundingBox())!;
    const row = (await link(page).boundingBox())!;
    // The bar is at the bottom of the window
    expect(box.y + box.height).toBeLessThanOrEqual(row.y);

    await page.clock.runFor(130_000);
    await preview(page).hover();
    await page.clock.runFor(130_000);
    await expect(topic(page)).toHaveText('Harbor Bridge');
    await expect(link(page)).toHaveAttribute('href', sourcePath);

    const liked = page.waitForRequest(/createRecord/);
    await preview(page).locator('.sidecar-like-button').click();
    expect((await liked).postDataJSON().collection).toBe('app.bsky.feed.like');

    await page.mouse.move(600, 100);
    await page.clock.runFor(1000);
    await expect(preview(page)).toHaveCount(0);
    await page.clock.runFor(125_000);
    await expect(link(page)).not.toHaveAttribute('href', sourcePath);
  });

  test('comes with the keyboard focus; Escape closes it', async ({ page }) => {
    await expect(link(page)).toHaveAttribute('href', sourcePath);
    await page.locator(`${TOPIC} button`).last().focus();
    await page.keyboard.press('Tab');
    await expect(link(page)).toBeFocused();
    await expect(preview(page)).toContainText(HOSTILE);
    await page.keyboard.press('Escape');
    await expect(preview(page)).toHaveCount(0);
    await expect(link(page)).toBeFocused();
    await page.clock.runFor(130_000);
    await expect(link(page)).toHaveAttribute('href', sourcePath);
  });

  test('a click opens its page; one with Ctrl is the browser’s', async ({ page }) => {
    await expect(link(page)).toHaveAttribute('href', sourcePath);
    await expect(leaving(page)).toHaveCount(0);
    const isPrevented = await link(page).evaluate((el) => {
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
    await link(page).click();
    await expect(page).toHaveURL(`https://bsky.app${sourcePath}`);
  });

  for (const position of ['Top of page', 'Top toolbar']) {
    test.describe(`with the bar at ${position}`, () => {
      test.use({
        settings: { ...HELD, topicsBarPosition: position, feedMapPosition: 'Top toolbar' },
      });

      test('opens downward, and the line counts in the heights', async ({ page }) => {
        await ready(page);
        await expect(link(page)).toHaveAttribute('href', sourcePath);
        await expect(leaving(page)).toHaveCount(0);
        const own = (await posts(page).boundingBox())!;
        const above = (await page.locator(TOPIC).boundingBox())!;
        expect(own.y).toBeCloseTo(above.y + above.height, 0);
        const top = await page.evaluate(() =>
          parseFloat(document.documentElement.style.getPropertyValue('--bsky-nav-page-top'))
        );
        if (position === 'Top of page') expect(top).toBeCloseTo(own.y + own.height, 0);
        await page.keyboard.press('j');
        await page.keyboard.press('j');
        await expect.poll(selectedNumber(new FeedPage(page))).toBe(3);
        // The toolbar sticks to the top once the page has scrolled
        const end = async () => {
          const { y, height } = (await posts(page).boundingBox())!;
          return y + height;
        };
        const selected = (await page.locator('.item-selection-active').first().boundingBox())!;
        expect(selected.y).toBeGreaterThanOrEqual((await end()) - 1);

        await link(page).hover();
        await expect(preview(page)).toContainText(HOSTILE);
        const row = (await link(page).boundingBox())!;
        expect((await preview(page).boundingBox())!.y).toBeGreaterThanOrEqual(row.y + row.height);

        await page.mouse.move(600, 600);
        await expect(preview(page)).toHaveCount(0);
        await page.keyboard.press('t');
        const list = (await page.locator('#bsky-nav-topics-list').boundingBox())!;
        expect(list.y).toBeGreaterThanOrEqual((await end()) - 1);
      });
    });
  }
});

test.describe('with reduced motion', () => {
  test.use({ settings: { ...ON, reducedMotion: 'Always' } });

  test('posts change without moving', async ({ page }) => {
    await expect(link(page)).toHaveAttribute('href', sourcePath);
    await page.evaluate(() => {
      const w = window as unknown as { __moved: number };
      w.__moved = 0;
      new MutationObserver(() => {
        w.__moved += document.querySelectorAll('.bsky-nav-bar-topic-leaving').length;
      }).observe(document.querySelector('.bsky-nav-bar-topic-posts')!, {
        childList: true,
        subtree: true,
      });
    });
    await expect(link(page)).not.toHaveAttribute('href', sourcePath);
    expect(await page.evaluate(() => (window as unknown as { __moved: number }).__moved)).toBe(0);
  });
});

test.describe('on a phone', () => {
  test.use({ mobile: true });

  test('a long post scrolls to its end before the next, in a line high enough to tap', async ({
    page,
  }) => {
    test.slow();
    await expect(link(page)).toHaveAttribute('href', sourcePath);
    expect(await heightOf(page, `${POSTS} a`)).toBe(40);
    const beyond = () =>
      post(page)
        .locator('.bsky-nav-bar-topic-description')
        .evaluate((el) => {
          const clip = el.parentElement!.getBoundingClientRect();
          return Math.round(el.getBoundingClientRect().right - clip.right);
        });
    await expect.poll(beyond, { timeout: 30_000, intervals: [100] }).toBeLessThanOrEqual(1);
    await expect(link(page)).toHaveAttribute('href', sourcePath);
    await expect(link(page)).not.toHaveAttribute('href', sourcePath);
  });

  test('an icon stands for what the post is, and a dot for a new topic', async ({ page }) => {
    await expect(post(page)).toHaveText(`Source · Orla Finch: ${HOSTILE}`);
    const mark = post(page).locator('.bsky-nav-bar-topic-new');
    await expect(mark.locator('svg')).toBeVisible();
    expect((await mark.boundingBox())!.width).toBeLessThan(20);
  });

  test.describe('with a new topic', () => {
    test.use({ settings: HELD, gmValues: trending({ ...BRIDGE, isNew: true }, COMET) });

    test('the word gives way to a dot', async ({ page }) => {
      const mark = page.locator(`${TOPIC} ${CURRENT} .bsky-nav-bar-topic-new`);
      await expect(mark).toHaveText('new');
      const { width } = (await mark.boundingBox())!;
      expect(width).toBeGreaterThan(0);
      expect(width).toBeLessThan(12);
    });
  });
});

test.describe('a topic that Bluesky renames', () => {
  const ROUND_MS = 10 * 60_000;
  test.use({ settings: { ...HELD, topicsBarPostsPlace: 'None' }, gmValues: trending(BRIDGE) });

  test('has its earlier name after the new one, if it is about something else', async ({
    page,
    fake,
  }) => {
    const trends = fake.world.trends as { id: string; name: string; description: string }[];
    trends.splice(1);
    const text = page.locator(`${TOPIC} ${CURRENT}`);
    await expect(topic(page)).toHaveText('Harbor Bridge');
    await page.clock.fastForward(ROUND_MS);
    await expect(text).toContainText('People are talking about Harbor Bridge.');

    trends[0].name = 'Bridge in the harbor';
    await page.clock.fastForward(ROUND_MS);
    await expect(topic(page)).toHaveText('Bridge in the harbor');
    await expect(text).not.toContainText('earlier');

    trends[0].name = HOSTILE_NAME;
    await page.clock.fastForward(ROUND_MS);
    await expect(topic(page)).toHaveText(HOSTILE_NAME);
    await expect(text).toContainText(
      `${HOSTILE_NAME} · earlier: Harbor Bridge · People are talking about Harbor Bridge.`
    );
    await expect(text.locator('b')).toHaveCount(0);

    // For a few hours
    await page.clock.fastForward(6 * 60 * 60_000);
    await expect(text).not.toContainText('earlier', { timeout: 15_000 });
    await expect(topic(page)).toHaveText(HOSTILE_NAME);
  });
});

test.describe('the keys', () => {
  const MANY: Topic[] = Array.from({ length: 7 }, (_, i) => ({ id: `t${i}`, name: `Topic ${i}` }));
  const press = (page: Page, key: string) => page.keyboard.press(key);
  /** Where the one that leaves goes, as its animation has it, once it is there. */
  const exit = (page: Page, selector: string) =>
    page.evaluate((within) => {
      const el = document.querySelector(`${within} .bsky-nav-bar-topic-leaving`);
      const effect = el?.getAnimations()[0]?.effect as KeyframeEffect | undefined;
      return effect?.getKeyframes().at(-1)?.transform ?? null;
    }, selector);
  test.use({ settings: { ...HELD, topicsBarPosts: 3 } });

  test('} and { go through the topics, around the ends, also held and from the panels', async ({
    page,
  }) => {
    await ready(page);
    await expect(topic(page)).toHaveText('Harbor Bridge');
    await press(page, '}');
    expect(await exit(page, TOPIC)).toBe('translateY(-100%)');
    await expect(topic(page)).toHaveText('Comet');
    await expect(leaving(page)).toHaveCount(0);
    await press(page, '}');
    await expect(topic(page)).toHaveText('Harbor Bridge');
    await expect(leaving(page)).toHaveCount(0);
    await press(page, '{');
    expect(await exit(page, TOPIC)).toBe('translateY(100%)');
    await expect(topic(page)).toHaveText('Comet');

    // The mouse holds what came
    await page.locator(`${TOPIC} a`).hover();
    await press(page, '{');
    await expect(topic(page)).toHaveText('Harbor Bridge');
    await expect(link(page)).toHaveAttribute('href', sourcePath);
    await page.clock.runFor(200_000);
    await expect(topic(page)).toHaveText('Harbor Bridge');
    await page.mouse.move(600, 100);

    for (const [key, panel] of [
      ['t', '#bsky-nav-topics-list'],
      ['b', '#bsky-nav-bar-panel'],
    ]) {
      await press(page, key);
      await expect(page.locator(panel)).toBeVisible();
      await press(page, '}');
      await expect(topic(page)).toHaveText('Comet');
      await expect(page.locator(panel)).toBeVisible();
      await press(page, '{');
      await expect(topic(page)).toHaveText('Harbor Bridge');
      await press(page, 'Escape');
      await expect(page.locator(panel)).toBeHidden();
    }
  });

  test('] and [ go through the posts, and on to the topics before and after', async ({ page }) => {
    await ready(page);
    await expect(link(page)).toHaveAttribute('href', sourcePath);
    const shown = [sourcePath];
    for (let i = 0; i < 2; i++) {
      await press(page, ']');
      await expect(link(page)).not.toHaveAttribute('href', shown.at(-1)!);
      shown.push((await link(page).getAttribute('href'))!);
    }
    expect(new Set(shown).size).toBe(3);
    await expect(topic(page)).toHaveText('Harbor Bridge');
    await press(page, '[');
    expect(await exit(page, POSTS)).toBe('translateY(100%)');
    await expect(link(page)).toHaveAttribute('href', shown[1]);
    await press(page, ']');

    // After the last one, to the next topic, which has none and is passed
    await press(page, ']');
    await expect(topic(page)).toHaveText('Comet');
    await expect(link(page)).toBeHidden();
    await press(page, ']');
    await expect(topic(page)).toHaveText('Harbor Bridge');
    await expect(link(page)).toHaveAttribute('href', sourcePath);

    // And back, to the last post
    await press(page, '[');
    await expect(topic(page)).toHaveText('Comet');
    await press(page, '[');
    await expect(topic(page)).toHaveText('Harbor Bridge');
    await expect(link(page)).toHaveAttribute('href', shown[2]);
    // With { it starts at its first
    await press(page, '{');
    await press(page, '{');
    await expect(link(page)).toHaveAttribute('href', sourcePath);
  });

  test('[ to a topic whose posts come late stays at its first', async ({ page }) => {
    let answer: () => void = () => {};
    const isAnswered = new Promise<void>((resolve) => (answer = resolve));
    await page.route(/getFeed\?.*generator%2Fbridge/, async (route) => {
      await isAnswered;
      await route.fallback();
    });
    await page.reload();
    await ready(page);
    await expect(topic(page)).toHaveText('Harbor Bridge');
    await press(page, ']');
    await expect(topic(page)).toHaveText('Comet');
    await press(page, '[');
    await expect(topic(page)).toHaveText('Harbor Bridge');
    await expect(link(page)).toBeHidden();
    answer();
    await expect(link(page)).toHaveAttribute('href', sourcePath);
  });

  test('the post shown in full goes along, for the mouse and for the focus, which stays', async ({
    page,
  }) => {
    await ready(page);
    await expect(link(page)).toHaveAttribute('href', sourcePath);
    await link(page).hover();
    await expect(preview(page)).toContainText(HOSTILE);
    await press(page, ']');
    await expect(link(page)).not.toHaveAttribute('href', sourcePath);
    const text = (await post(page).locator('.bsky-nav-bar-topic-description').textContent())!;
    await expect(preview(page)).toContainText(text.trim());
    await press(page, '[');
    await expect(preview(page)).toContainText(HOSTILE);
    await press(page, '}');
    await expect(preview(page)).toHaveCount(0);
    await page.mouse.move(600, 100);
    await press(page, '{');

    await page.locator(`${TOPIC} button`).last().focus();
    await press(page, 'Tab');
    await expect(preview(page)).toContainText(HOSTILE);
    await press(page, ']');
    await expect(preview(page)).toContainText(text.trim());
    await expect(link(page)).toBeFocused();
    await page.clock.runFor(200_000);
    await expect(preview(page)).toContainText(text.trim());
  });

  test('they are left alone while typing, in a dialog and with Ctrl or Alt', async ({ page }) => {
    await ready(page);
    await expect(topic(page)).toHaveText('Harbor Bridge');
    await page.evaluate(() => {
      for (const modifier of ['ctrlKey', 'altKey', 'metaKey']) {
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', { key: '}', bubbles: true, [modifier]: true })
        );
      }
    });
    await press(page, '/');
    const search = page.locator('#bsky-navigator-search');
    await expect(search).toBeFocused();
    await press(page, '}');
    await expect(search).toHaveValue('}');
    await press(page, 'Backspace');
    await search.blur();
    await press(page, 'Shift+?');
    const help = page.locator('.shortcut-overlay');
    await expect(help).toContainText('Next/previous topic in the topics bar');
    await expect(help).toContainText('Next/previous post there');
    await press(page, '}');
    await press(page, 'Escape');
    await expect(help).toHaveCount(0);
    await expect(topic(page)).toHaveText('Harbor Bridge');

    // AltGr types it on some keyboards
    await page.evaluate(() =>
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '}',
          bubbles: true,
          ctrlKey: true,
          altKey: true,
          modifierAltGraph: true,
        })
      )
    );
    await expect(topic(page)).toHaveText('Comet');
  });

  test.describe('on many topics', () => {
    test.use({
      world: worldBuilder()
        .withAccounts()
        .withFeed(3)
        .withTrends(MANY.map(({ id, name }) => ({ id, name, posts: 1 }))),
      gmValues: trending(...MANY),
    });

    test('going past topics reads none of them; a held key goes at a readable pace', async ({
      page,
    }) => {
      const read = watchReads(page);
      await page.reload();
      await ready(page);
      await expect.poll(() => read).toEqual(['t0', 't1']);
      for (let i = 0; i < 4; i++) await press(page, '}');
      await expect(topic(page)).toHaveText('Topic 4');
      await expect.poll(() => read).toEqual(['t0', 't1', 't4', 't5']);

      const steps = await page.evaluate(async (selector) => {
        const names: string[] = [];
        const until = performance.now() + 1500;
        let isRepeat = false;
        while (performance.now() < until) {
          document.body.dispatchEvent(
            new KeyboardEvent('keydown', { key: '{', bubbles: true, repeat: isRepeat })
          );
          isRepeat = true;
          const name = document.querySelector(selector)!.textContent!;
          if (names.at(-1) !== name) names.push(name);
          await new Promise(requestAnimationFrame);
        }
        return names;
      }, `${TOPIC} ${CURRENT} .bsky-nav-bar-topic-name`);
      expect(steps.slice(0, 3)).toEqual(['Topic 3', 'Topic 2', 'Topic 1']);
      expect(steps.length).toBeLessThanOrEqual(4);
    });
  });

  test.describe('without posts', () => {
    test.use({ settings: { ...HELD, topicsBarPostsPlace: 'None' } });

    test('only those for topics work and are in the help', async ({ page }) => {
      await ready(page);
      await press(page, ']');
      await expect(topic(page)).toHaveText('Harbor Bridge');
      await press(page, '}');
      await expect(topic(page)).toHaveText('Comet');
      await press(page, 'Shift+?');
      const help = page.locator('.shortcut-overlay');
      await expect(help).toContainText('Next/previous topic in the topics bar');
      await expect(help).not.toContainText('Next/previous post there');
    });
  });
});

test.describe('the marks', () => {
  const MANY: Topic[] = Array.from({ length: 25 }, (_, i) => ({ id: `t${i}`, name: `Topic ${i}` }));
  /** How many marks a line has, and which is the current one, if it is shown. */
  const marks = (page: Page, within: string) =>
    page.evaluate((selector) => {
      const el = document.querySelector<HTMLElement>(`${selector} .bsky-nav-bar-marks`)!;
      const list = [...el.querySelectorAll('i')];
      return el.checkVisibility()
        ? [list.length, list.findIndex((mark) => mark.hasAttribute('data-current'))]
        : null;
    }, within);
  const places = (page: Page) =>
    page.evaluate(() =>
      [
        '.bsky-nav-bar-topics > a',
        '.bsky-nav-bar-topics .bsky-nav-bar-marks',
        '.bsky-nav-bar-topics .bsky-nav-bar-watch',
        '.bsky-nav-bar-topic-posts .bsky-nav-bar-topic-post-row',
      ].map((selector) => {
        const { left, right } = document.querySelector(selector)!.getBoundingClientRect();
        return [left, right];
      })
    );
  test.use({ settings: { ...HELD, topicsBarPosts: 3 } });

  test('show the topic and the post, and go along with the keys', async ({ page }) => {
    await ready(page);
    await expect(link(page)).toHaveAttribute('href', sourcePath);
    await expect.poll(() => marks(page, TOPIC)).toEqual([2, 0]);
    await expect.poll(() => marks(page, POSTS)).toEqual([3, 0]);
    const before = await places(page);
    await page.keyboard.press(']');
    expect(await marks(page, POSTS)).toEqual([3, 1]);
    await page.keyboard.press(']');
    await page.keyboard.press(']');
    expect(await marks(page, TOPIC)).toEqual([2, 1]);
    // No posts: no marks, in the same room
    expect((await marks(page, POSTS))?.[0]).toBe(0);
    await expect(leaving(page)).toHaveCount(0);
    expect(await places(page)).toEqual(before);
    await page.keyboard.press('[');
    expect(await marks(page, TOPIC)).toEqual([2, 0]);
    expect(await marks(page, POSTS)).toEqual([3, 2]);
    await page.locator(`${TOPIC} a`).hover();
    expect(await places(page)).toEqual(before);
    await expect(page.locator(`${TOPIC} .bsky-nav-bar-marks`)).toHaveAttribute(
      'aria-hidden',
      'true'
    );
  });

  test.describe('by themselves', () => {
    test.use({ settings: ON });

    test('go along too', async ({ page }) => {
      await expect.poll(() => marks(page, POSTS), { intervals: [100] }).toEqual([2, 1]);
      await expect.poll(() => marks(page, TOPIC), { intervals: [100] }).toEqual([2, 1]);
    });
  });

  test.describe('with one topic and one post', () => {
    test.use({ settings: { ...HELD, topicsBarPosts: 1 }, gmValues: trending(BRIDGE) });

    test('there are none', async ({ page }) => {
      await expect(link(page)).toHaveAttribute('href', sourcePath);
      expect(await marks(page, TOPIC)).toBeNull();
      expect(await marks(page, POSTS)).toBeNull();
    });
  });

  test.describe('of 25 topics', () => {
    test.use({
      settings: { ...HELD, topicsBarPostsPlace: 'None' },
      gmValues: trending(...MANY),
    });

    test('have room beside the text, also without posts', async ({ page }) => {
      await ready(page);
      const bar = page.locator(`${TOPIC} .bsky-nav-bar-marks`);
      await expect.poll(() => marks(page, TOPIC)).toEqual([25, 0]);
      const before = (await bar.boundingBox())!;
      await page.keyboard.press('{');
      await expect.poll(() => marks(page, TOPIC)).toEqual([25, 24]);
      const after = (await bar.boundingBox())!;
      expect(after.x).toBeCloseTo(before.x, 0);
      expect(after.width).toBeCloseTo(before.width, 0);
      const text = (await page.locator(`${TOPIC} a`).boundingBox())!;
      expect(text.x + text.width).toBeLessThanOrEqual(after.x);
      expect(text.width).toBeGreaterThan(300);
      expect(await heightOf(page, `${TOPIC} a`)).toBe(26);
    });

    test.describe('on a phone', () => {
      test.use({ mobile: true });

      test('give way to the text', async ({ page }) => {
        await expect(topic(page)).toBeVisible();
        await expect(page.locator(`${TOPIC} .bsky-nav-bar-marks`)).toBeHidden();
        const text = (await page.locator(`${TOPIC} a`).boundingBox())!;
        expect([text.width, text.height]).toEqual([390, 40]);
      });
    });
  });
});
