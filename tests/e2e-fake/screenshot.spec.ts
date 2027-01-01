/**
 * Post screenshots (c, and C for a clean one without the script's styling) against the fake
 * Bluesky. html-to-image fetches the post's images itself; under injection the stand-in
 * GM_xmlhttpRequest goes through the page's routed fetch, so the fake answers those too.
 *
 * The capture must succeed and reach the clipboard ("copied to clipboard"; not "clipboard
 * unavailable" or "Screenshot failed"). In Chromium the context is given clipboard access, and
 * the test reads the image back; Firefox lets the page write the clipboard but offers no read
 * permission, so there only the notice is checked.
 */

import type { Page } from '@playwright/test';
import { FAKE_NOW, worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect } from '../fixtures/fake';
import { FeedPage } from '../shared/pages/FeedPage';
import { selectedNumber } from './helpers';

// The first post has a photo, so the capture has an image to inline.
test.use({ world: worldBuilder().withAccounts().withFeed(3).withImage(0) });

const canReadClipboard = (browserName: string) => browserName === 'chromium';
const THREAD_DESCRIBE = 'thread view full-thread capture';
const READER_DESCRIBE = 'reader view full-thread capture';
const COLUMNS_DESCRIBE = 'thread capture columns';
const FEED_DESCRIBE = 'feed full-thread capture';
const UNROLLED_DESCRIBE = 'c on an unrolled thread in the feed';

test.beforeEach(async ({ page, browserName }) => {
  if (canReadClipboard(browserName)) {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: 'https://bsky.app',
    });
  }
  // The thread world's feed starts with the self-thread, whose posts aren't "(post N)"
  if (test.info().titlePath.includes(UNROLLED_DESCRIBE)) {
    // With unrolled-post selection on, the item may hand its selection to its first post
    await expect(page.locator('.item-selection-active, .item-selection-child-focused')).toHaveCount(
      1
    );
  } else if (
    test.info().titlePath.includes(THREAD_DESCRIBE) ||
    test.info().titlePath.includes(READER_DESCRIBE) ||
    test.info().titlePath.includes(FEED_DESCRIBE) ||
    test.info().titlePath.some((title) => title.startsWith(COLUMNS_DESCRIBE))
  ) {
    await expect(page.locator('.item-selection-active')).toHaveCount(1);
  } else {
    await expect.poll(selectedNumber(new FeedPage(page))).toBe(1);
  }
});

/** Wait for the notice the capture ends with, and check it is the expected success. */
async function expectCaptured(page: Page, browserName: string, clean: boolean) {
  // The notice fades after two seconds, so read its text as soon as it appears.
  const toast = page.locator('.bsky-nav-status-toast');
  await expect(toast).toHaveCount(1);
  const text = await toast.textContent();
  const prefix = clean ? 'Clean screenshot' : 'Screenshot';
  expect(text).toBe(`${prefix} copied to clipboard!`);
  if (canReadClipboard(browserName)) {
    const size = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      const blob = await item.getType('image/png');
      const bitmap = await createImageBitmap(blob);
      return { width: bitmap.width, height: bitmap.height };
    });
    expect(size.width).toBeGreaterThan(0);
    expect(size.height).toBeGreaterThan(0);
  }
}

test('c captures the selected post', async ({ page, browserName }) => {
  await new FeedPage(page).pressKey('c');
  await expectCaptured(page, browserName, false);
});

test('C captures a clean copy and puts the selection styling back', async ({
  page,
  browserName,
}) => {
  const feed = new FeedPage(page);
  const selected = feed.feedItems.first();
  await expect(selected).toHaveClass(/item-selection-active/);
  const classes = async () => ((await selected.getAttribute('class')) ?? '').split(/\s+/).sort();
  const classesBefore = await classes();
  // The post count banner ("1/3") is hidden for the clean capture and shown again after.
  const banner = selected.locator('.item-banner');
  await expect(banner).toBeVisible();

  await feed.pressKey('C');
  await expectCaptured(page, browserName, true);

  await expect(selected).toHaveClass(/item-selection-active/);
  // The same classes as before (restored in another order).
  expect(await classes()).toEqual(classesBefore);
  await expect(feed.selectedPost).toHaveCount(1);
  await expect(banner).toBeVisible();
});

test.describe('with a content rule highlighting the post text', () => {
  test.use({
    settings: { rulesConfig: '[marker]\nallow content "post 1"\n', ruleColorCoding: true },
  });

  test('C twice leaves the highlighted phrase in the text once', async ({ page, browserName }) => {
    const feed = new FeedPage(page);
    const postText = feed.feedItems.first().locator('div[data-testid="postText"]');
    const highlight = postText.locator('.rule-content-highlight');
    await expect(highlight).toHaveText('post 1');
    const count = async () => ((await postText.textContent()) ?? '').split('post 1').length - 1;
    expect(await count()).toBe(1);

    for (let i = 0; i < 2; i++) {
      await feed.pressKey('C');
      await expectCaptured(page, browserName, true);
      await expect(page.locator('.bsky-nav-status-toast')).toHaveCount(0, { timeout: 5000 });
    }

    await expect(highlight).toHaveCount(1);
    expect(await count()).toBe(1);
  });
});

/** The size of the image on the clipboard (Chromium only). */
const clipboardImageSize = (page: Page) =>
  page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const blob = await item.getType('image/png');
    const bitmap = await createImageBitmap(blob);
    return { width: bitmap.width, height: bitmap.height };
  });

/** Colors of the clipboard image's pixels in the middle of its edges (Chromium only). */
const clipboardEdgeColors = (page: Page) =>
  page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const bitmap = await createImageBitmap(await item.getType('image/png'));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const at = (x: number, y: number) => [...context.getImageData(x, y, 1, 1).data].join(',');
    const [midX, midY] = [Math.floor(bitmap.width / 2), Math.floor(bitmap.height / 2)];
    return {
      top: at(midX, 1),
      bottom: at(midX, bitmap.height - 2),
      left: at(1, midY),
      right: at(bitmap.width - 2, midY),
    };
  });

test('the image holds the whole post: its selection ring shows on every edge', async ({
  page,
  browserName,
}) => {
  test.skip(!canReadClipboard(browserName), 'reads the image back from the clipboard');
  await new FeedPage(page).pressKey('c');
  await expectCaptured(page, browserName, false);
  const { top, bottom, left, right } = await clipboardEdgeColors(page);
  // The ring is drawn just inside the post, in the accent color. The post's margin used to push
  // it down and right, which cut off as much at the bottom and the right.
  expect(top).toBe('16,133,254,255');
  expect({ bottom, left, right }).toEqual({ bottom: top, left: top, right: top });
});

test.describe('with posts fit to the screen', () => {
  const text = Array.from({ length: 20 }, (_, i) => `Line ${i + 1}`).join('\n');
  test.use({
    world: worldBuilder()
      .withAccounts()
      .withFeed(3)
      .withImage(0, 'ridge-sunrise', { width: 1053, height: 1340 })
      .withText(0, text),
    settings: { fitPostsToScreen: true },
  });

  /** Make the post's images slow to fetch, and record the post's size at each capture. */
  const slowCaptures = (page: Page) =>
    page.locator('.item-selection-active').evaluate((item) => {
      const w = window as any;
      const pageFetch = window.fetch;
      window.fetch = async (...args) => {
        const url = args[0] instanceof Request ? args[0].url : String(args[0]);
        if (url.includes('cdn.bsky.app')) await new Promise((r) => setTimeout(r, 1000));
        return pageFetch(...args);
      };
      w.__captures = [];
      w.__bskyNavCaptureHook = () =>
        w.__captures.push({ height: item.clientHeight, content: item.scrollHeight });
    });
  const captures = (page: Page): Promise<{ height: number; content: number }[]> =>
    page.evaluate(() => (window as any).__captures);

  test('a capture started while another runs still gets the whole post', async ({ page }) => {
    const feed = new FeedPage(page);
    const capped = await feed.feedItems.first().evaluate((el) => el.clientHeight);
    await slowCaptures(page);
    await feed.pressKey('C');
    await page.waitForTimeout(600);
    await feed.pressKey('c');
    await expect.poll(async () => (await captures(page)).length, { timeout: 10000 }).toBe(2);
    for (const { height, content } of await captures(page)) {
      expect(height).toBeGreaterThan(capped + 100);
      expect(content).toBe(height);
    }
  });

  test('pressing c again while it runs takes one screenshot', async ({ page }) => {
    const feed = new FeedPage(page);
    await slowCaptures(page);
    await feed.pressKey('c');
    await page.waitForTimeout(600);
    await feed.pressKey('c');
    await expect.poll(async () => (await captures(page)).length, { timeout: 10000 }).toBe(1);
    await page.waitForTimeout(2500);
    expect(await captures(page)).toHaveLength(1);
  });
});

test.describe('a post quoting another', () => {
  test.use({ world: worldBuilder().withAccounts().withFeed(3).withImage(0).withQuote(0) });

  test('C keeps the quoted post', async ({ page, browserName }) => {
    const item = page.locator('.item-selection-active');
    await expect(item).toContainText('Quoting this');
    const quote = item.locator('.item');
    await expect(quote).toContainText('(post 1)');
    await quote.evaluate((el) => {
      const w = window as any;
      w.__bskyNavCaptureHook = () => (w.__quoteOpacity = getComputedStyle(el).opacity);
    });
    const style = await quote.getAttribute('style');
    await new FeedPage(page).pressKey('C');
    await expectCaptured(page, browserName, true);
    expect(await page.evaluate(() => (window as any).__quoteOpacity)).toBe('1');
    await expect(quote).toHaveCSS('opacity', '1');
    expect(await quote.getAttribute('style')).toBe(style);
  });
});

test.describe(THREAD_DESCRIBE, () => {
  // Three posts by one author; another account replies to the first, the second has a photo.
  const world = worldBuilder()
    .withAccounts()
    .withFeed(3)
    .withSelfThread({ length: 3, imageAt: 1, otherReplyAt: 0 });
  const refs = world.refs();
  test.use({ world });

  const REPLY_TEXT = '(reply to the thread)';

  /** Open a thread post's page (default the root) and wait for it to be selected. */
  const openThread = async (page: Page, index = 0) => {
    const [, , did, , postRkey] = refs.selfThread[index].split('/');
    await page.goto(`https://bsky.app/profile/${did}/post/${postRkey}`);
    await expect(page.locator('.item-selection-active')).toContainText(`(${index + 1}/3)`);
    // The other account's reply (to the root) is on the root's page, so leaving it out is the
    // capture's doing
    if (index === 0) await expect(page.getByText(REPLY_TEXT)).toBeVisible();
  };

  /**
   * Record each capture: the captured element's HTML and, at that moment, how the off-screen
   * thread container shows its post numbers.
   */
  const recordCaptures = (page: Page) =>
    page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      const captures: { html: string; numberDisplay: string | null }[] = [];
      w.__captures = captures;
      w.__bskyNavCaptureHook = (html: string) => {
        const number = document.querySelector('.bsky-nav-thread-capture .reader-mode-post-number');
        captures.push({ html, numberDisplay: number ? getComputedStyle(number).display : null });
      };
    });

  const captures = (page: Page) =>
    page.evaluate(
      () =>
        (window as unknown as Record<string, unknown>).__captures as {
          html: string;
          numberDisplay: string | null;
        }[]
    );

  /** Wait for the success notice (the "Capturing thread…" one comes and goes first). */
  const expectSuccess = async (page: Page, clean: boolean) => {
    const prefix = clean ? 'Clean screenshot' : 'Screenshot';
    await expect(page.locator('.bsky-nav-status-toast-success')).toHaveText(
      `${prefix} copied to clipboard!`
    );
  };

  /** Option+c as macOS sends it: the key is the accented letter, the code is still KeyC. */
  const pressOptionC = (page: Page, shift = false) =>
    page.evaluate((shiftKey) => {
      document.body.focus();
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: shiftKey ? 'Ç' : 'ç',
          code: 'KeyC',
          altKey: true,
          shiftKey,
          bubbles: true,
          cancelable: true,
        })
      );
    }, shift);

  const waitForToastsGone = (page: Page) =>
    expect(page.locator('.bsky-nav-status-toast')).toHaveCount(0, { timeout: 5000 });

  /** Parse captured HTML and return its post texts in order. */
  const capturedPostTexts = (page: Page, html: string) =>
    page.evaluate((h) => {
      const doc = new DOMParser().parseFromString(h, 'text/html');
      return {
        posts: [...doc.querySelectorAll('.reader-mode-post')].map((p) => p.textContent ?? ''),
        text: doc.body.textContent ?? '',
        images: doc.querySelectorAll('.reader-mode-post img[alt="A photo"]').length,
      };
    }, html);

  test("Alt+c copies the author's thread", async ({ page, browserName }) => {
    await openThread(page);
    await recordCaptures(page);

    let singleHeight = 0;
    if (canReadClipboard(browserName)) {
      // The selected post alone, for comparison
      await new FeedPage(page).pressKey('c');
      await expectSuccess(page, false);
      singleHeight = (await clipboardImageSize(page)).height;
      await waitForToastsGone(page);
    }

    await pressOptionC(page);
    await expectSuccess(page, false);

    const all = await captures(page);
    const html = all[all.length - 1].html;
    const { posts, text, images } = await capturedPostTexts(page, html);
    expect(posts).toHaveLength(3);
    posts.forEach((post, i) => expect(post).toContain(`(${i + 1}/3)`));
    expect(text).not.toContain(REPLY_TEXT);
    expect(images).toBeGreaterThan(0);
    // Post numbers show in the regular capture
    expect(all[all.length - 1].numberDisplay).not.toBe('none');

    if (canReadClipboard(browserName)) {
      expect((await clipboardImageSize(page)).height).toBeGreaterThan(singleHeight);
    }
  });

  test('Alt+c on a later post still copies the whole thread', async ({ page }) => {
    await openThread(page, 1);
    await recordCaptures(page);

    await pressOptionC(page);
    await expectSuccess(page, false);

    const all = await captures(page);
    expect(all).toHaveLength(1);
    const { posts, text } = await capturedPostTexts(page, all[0].html);
    expect(posts).toHaveLength(3);
    posts.forEach((post, i) => expect(post).toContain(`(${i + 1}/3)`));
    expect(text).not.toContain(REPLY_TEXT);
  });

  test('Alt+C copies a clean thread', async ({ page }) => {
    await openThread(page);
    await recordCaptures(page);

    await pressOptionC(page, true);
    await expectSuccess(page, true);

    const all = await captures(page);
    expect(all).toHaveLength(1);
    const { posts } = await capturedPostTexts(page, all[0].html);
    expect(posts).toHaveLength(3);
    expect(all[0].numberDisplay).toBe('none');
  });

  test('the off-screen container is removed', async ({ page }) => {
    await openThread(page);
    await recordCaptures(page);
    await pressOptionC(page);
    await expectSuccess(page, false);
    await expect(page.locator('.bsky-nav-thread-capture')).toHaveCount(0);
    // It was there while capturing
    const all = await captures(page);
    expect(all[0].numberDisplay).not.toBeNull();
  });

  test('c still captures only the selected post', async ({ page }) => {
    await openThread(page);
    await recordCaptures(page);

    await new FeedPage(page).pressKey('c');
    await expectSuccess(page, false);

    const all = await captures(page);
    expect(all).toHaveLength(1);
    const root = await page.evaluate((h) => {
      const doc = new DOMParser().parseFromString(h, 'text/html');
      const el = doc.body.firstElementChild;
      return { testId: el?.getAttribute('data-testid') ?? '', text: el?.textContent ?? '' };
    }, all[0].html);
    expect(root.testId).toMatch(/^postThreadItem-by-/);
    expect(root.text).toContain('(1/3)');
    expect(root.text).not.toContain('(2/3)');
    await expect(page.locator('.bsky-nav-thread-capture')).toHaveCount(0);
  });
});

test.describe(FEED_DESCRIBE, () => {
  const world = worldBuilder()
    .withAccounts()
    .withFeed(3)
    .withSelfThread({ length: 3, imageAt: 1, otherReplyAt: 0 });
  test.use({ world });

  const recordHtml = (page: Page) =>
    page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      const captures: string[] = [];
      w.__captures = captures;
      w.__bskyNavCaptureHook = (html: string) => captures.push(html);
    });

  const capturedHtml = (page: Page) =>
    page.evaluate(() => (window as unknown as Record<string, unknown>).__captures as string[]);

  const postTexts = (page: Page, html: string) =>
    page.evaluate(
      (h) =>
        [
          ...new DOMParser().parseFromString(h, 'text/html').querySelectorAll('.reader-mode-post'),
        ].map((p) => p.textContent ?? ''),
      html
    );

  test("Alt+c on the thread's first post copies the whole thread", async ({ page }) => {
    await recordHtml(page);
    await pressAltC(page);
    await expect(page.locator('.bsky-nav-status-toast-success')).toHaveText(
      'Screenshot copied to clipboard!'
    );
    const all = await capturedHtml(page);
    expect(all).toHaveLength(1);
    const posts = await postTexts(page, all[0]);
    expect(posts).toHaveLength(3);
    posts.forEach((post, i) => expect(post).toContain(`(${i + 1}/3)`));
    expect(posts.join('')).not.toContain('(reply to the thread)');
  });

  test('Alt+c on a feed post that is not in a thread copies just that post', async ({ page }) => {
    const feed = new FeedPage(page);
    // Move off the self-thread to a post that is not part of it
    for (let i = 0; i < 6; i++) {
      const text = (await page.locator('.item-selection-active').textContent()) ?? '';
      if (!/\(\d\/3\)/.test(text)) break;
      await feed.pressKey('j');
    }
    await expect(page.locator('.item-selection-active')).not.toContainText('/3)');
    await recordHtml(page);
    await pressAltC(page);
    await expect(page.locator('.bsky-nav-status-toast-success')).toHaveText(
      'Screenshot copied to clipboard!'
    );
    const all = await capturedHtml(page);
    expect(all).toHaveLength(1);
    expect(await postTexts(page, all[0])).toHaveLength(1);
  });
});

test.describe(UNROLLED_DESCRIBE, () => {
  // The feed starts with a three-post self-thread, unrolled into one item
  test.use({
    world: worldBuilder().withAccounts().withFeed(3).withSelfThread({ length: 3 }),
    settings: { unrollThreads: true, unrolledPostSelection: true },
  });

  /** Record the text each capture shows (what is rendered: hidden parts left out). */
  const recordVisibleText = (page: Page) =>
    page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      const captures: string[] = [];
      w.__captures = captures;
      w.__bskyNavCaptureHook = () => {
        const el = document.querySelector('.bsky-nav-fit-capture') as HTMLElement;
        captures.push(el.innerText);
      };
    });

  const capturedText = (page: Page) =>
    page.evaluate(() => (window as unknown as Record<string, unknown>).__captures as string[]);

  const expectOnly = (text: string, n: number) => {
    for (let i = 1; i <= 3; i++) {
      if (i === n) expect(text).toContain(`(${i}/3)`);
      else expect(text).not.toContain(`(${i}/3)`);
    }
  };

  test.beforeEach(async ({ page }) => {
    await expect(page.locator('.unrolled-reply')).toHaveCount(2);
  });

  for (const key of ['c', 'C']) {
    test(`${key} copies the thread's first post, not the unrolled posts`, async ({ page }) => {
      await recordVisibleText(page);
      await new FeedPage(page).pressKey(key);
      await expect(page.locator('.bsky-nav-status-toast-success')).toBeVisible();
      const all = await capturedText(page);
      expect(all).toHaveLength(1);
      expectOnly(all[0], 1);
      // The unrolled posts show again afterward
      await expect(page.locator('.unrolled-replies')).toBeVisible();
      await expect(page.locator('.unrolled-reply').first()).toBeVisible();
    });
  }

  test('c copies the unrolled post that is selected', async ({ page }) => {
    const feed = new FeedPage(page);
    const selectedReply = page.locator('.unrolled-reply.reply-selection-active');
    for (let i = 0; i < 8 && !(await selectedReply.count()); i++) {
      await feed.pressKey('j');
    }
    await expect(selectedReply).toContainText('(2/3)');
    await recordVisibleText(page);
    await feed.pressKey('c');
    await expect(page.locator('.bsky-nav-status-toast-success')).toBeVisible();
    const all = await capturedText(page);
    expect(all).toHaveLength(1);
    expectOnly(all[0], 2);
  });
});

test.describe(READER_DESCRIBE, () => {
  const world = worldBuilder()
    .withAccounts()
    .withFeed(3)
    .withSelfThread({ length: 3, imageAt: 1, otherReplyAt: 0 });
  test.use({ world });

  const openReader = async (page: Page) => {
    await expect(page.locator('.item-selection-active')).toHaveCount(1);
    await new FeedPage(page).pressKey('V');
    await expect(page.locator('.post-view-modal .reader-mode-thread')).toBeVisible();
  };

  /** Record what each capture sees: the thread's HTML, its padding, and the post numbers' display. */
  const recordCaptures = (page: Page) =>
    page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      const captures: {
        html: string;
        numberDisplay: string | null;
        padding: string;
        width: number;
      }[] = [];
      w.__captures = captures;
      w.__bskyNavCaptureHook = (html: string) => {
        const thread = document.querySelector('.post-view-modal .bsky-nav-capture-frame');
        const number = thread?.querySelector('.reader-mode-post-number');
        captures.push({
          html,
          numberDisplay: number ? getComputedStyle(number).display : null,
          padding: thread ? getComputedStyle(thread).paddingLeft : '',
          width: thread ? thread.getBoundingClientRect().width : 0,
        });
      };
    });

  const captures = (page: Page) =>
    page.evaluate(
      () =>
        (window as unknown as Record<string, unknown>).__captures as {
          html: string;
          numberDisplay: string | null;
          padding: string;
          width: number;
        }[]
    );

  const postCount = (page: Page, html: string) =>
    page.evaluate(
      (h) =>
        new DOMParser().parseFromString(h, 'text/html').querySelectorAll('.reader-mode-post')
          .length,
      html
    );

  test('Alt+c copies the whole thread', async ({ page }) => {
    await openReader(page);
    await recordCaptures(page);
    await pressAltC(page);
    await expect(page.locator('.bsky-nav-status-toast-success')).toHaveText(
      'Screenshot copied to clipboard!'
    );
    const all = await captures(page);
    expect(all).toHaveLength(1);
    expect(await postCount(page, all[0].html)).toBe(3);
    expect(all[0].numberDisplay).not.toBe('none');
    expect(all[0].padding).toBe('16px');
    // Same width as the thread-view capture
    expect(all[0].width).toBe(600);
    // The modal stays open and loses nothing
    await expect(page.locator('.post-view-modal .reader-mode-thread')).toBeVisible();
  });

  const scrollPostToTop = (page: Page, index: number) =>
    page.evaluate((i) => {
      const content = document.querySelector('.post-view-modal-reader-content') as HTMLElement;
      const post = content.querySelectorAll('.reader-mode-post')[i] as HTMLElement;
      content.scrollTop += post.getBoundingClientRect().top - content.getBoundingClientRect().top;
    }, index);

  const postIndexes = (page: Page, html: string) =>
    page.evaluate(
      (h) =>
        [
          ...new DOMParser().parseFromString(h, 'text/html').querySelectorAll('.reader-mode-post'),
        ].map((p) => p.getAttribute('data-post-index')),
      html
    );

  test('c copies just the post at the top of the view', async ({ page }) => {
    await openReader(page);
    await recordCaptures(page);
    await page.keyboard.press('c');
    await expect(page.locator('.bsky-nav-status-toast-success')).toHaveText(
      'Screenshot copied to clipboard!'
    );
    const all = await captures(page);
    // One capture only: the key does not reach the feed's own c handler
    expect(all).toHaveLength(1);
    expect(await postIndexes(page, all[0].html)).toEqual(['0']);
    expect(all[0].numberDisplay).not.toBe('none');
    // Frame padding plus the number's gutter
    expect(all[0].padding).toBe('68px');
    expect(all[0].width).toBe(600);
    // The frame is gone afterward and the modal stays open
    await expect(page.locator('.post-view-modal .bsky-nav-capture-frame')).toHaveCount(0);
    await expect(page.locator('.post-view-modal .reader-mode-post')).toHaveCount(3);
  });

  test('c copies the post scrolled to the top', async ({ page }) => {
    await openReader(page);
    await page.evaluate(() => {
      const content = document.querySelector('.post-view-modal-reader-content') as HTMLElement;
      content.insertAdjacentHTML('beforeend', '<div style="height: 3000px"></div>');
    });
    await scrollPostToTop(page, 2);
    await recordCaptures(page);
    await page.keyboard.press('c');
    await expect(page.locator('.bsky-nav-status-toast-success')).toBeVisible();
    const all = await captures(page);
    expect(all).toHaveLength(1);
    expect(await postIndexes(page, all[0].html)).toEqual(['2']);
  });

  test('C copies a clean single post without numbering', async ({ page }) => {
    await openReader(page);
    await recordCaptures(page);
    await page.keyboard.press('Shift+C');
    await expect(page.locator('.bsky-nav-status-toast-success')).toHaveText(
      'Clean screenshot copied to clipboard!'
    );
    const all = await captures(page);
    expect(all).toHaveLength(1);
    expect(await postIndexes(page, all[0].html)).toEqual(['0']);
    expect(all[0].numberDisplay).toBe('none');
    expect(all[0].padding).toBe('16px');
    await expect(page.locator('.post-view-modal .bsky-nav-clean-capture')).toHaveCount(0);
  });

  test('Alt+C copies a clean thread without numbering', async ({ page }) => {
    await openReader(page);
    await recordCaptures(page);
    await pressAltC(page, true);
    await expect(page.locator('.bsky-nav-status-toast-success')).toHaveText(
      'Clean screenshot copied to clipboard!'
    );
    const all = await captures(page);
    expect(all).toHaveLength(1);
    expect(await postCount(page, all[0].html)).toBe(3);
    expect(all[0].numberDisplay).toBe('none');
    // Numbering is back once the capture is done
    await expect(page.locator('.post-view-modal .bsky-nav-clean-capture')).toHaveCount(0);
  });

  test('Alt+C right after Alt+c is ignored while the first capture runs', async ({ page }) => {
    await openReader(page);
    await recordCaptures(page);
    await pressAltC(page);
    await pressAltC(page, true);
    await expect(page.locator('.bsky-nav-status-toast-success')).toHaveText(
      'Screenshot copied to clipboard!'
    );
    await expect(page.locator('.bsky-nav-status-toast')).toHaveCount(0, { timeout: 5000 });
    expect(await captures(page)).toHaveLength(1);
  });

  test('reader view opened on a later post shows and captures the whole chain', async ({
    page,
  }) => {
    const [, , did, , rkey] = world.refs().selfThread[1].split('/');
    await page.goto(`https://bsky.app/profile/${did}/post/${rkey}`);
    await expect(page.locator('.item-selection-active')).toContainText('(2/3)');
    await new FeedPage(page).pressKey('V');
    await expect(page.locator('.post-view-modal .reader-mode-post')).toHaveCount(3);
    await recordCaptures(page);
    await pressAltC(page);
    await expect(page.locator('.bsky-nav-status-toast-success')).toBeVisible();
    const all = await captures(page);
    expect(all).toHaveLength(1);
    expect(await postCount(page, all[0].html)).toBe(3);
  });

  test('Alt+c while the thread is still loading does nothing', async ({ page }) => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/xrpc/app.bsky.feed.getPostThread*', async (route) => {
      await gate;
      await route.fallback();
    });
    await expect(page.locator('.item-selection-active')).toHaveCount(1);
    await new FeedPage(page).pressKey('V');
    await expect(page.locator('.post-view-modal')).toBeVisible();
    await expect(page.locator('.post-view-modal .reader-mode-thread')).toHaveCount(0);
    await pressAltC(page);
    await expect(page.locator('.bsky-nav-status-toast')).toHaveCount(0, { timeout: 1000 });
    release();
    await expect(page.locator('.post-view-modal .reader-mode-thread')).toBeVisible();
  });
});

/** How a thread capture is laid out at the moment it is rendered. */
type ColumnLayout = {
  columns: string;
  frameWidth: number;
  headerWidth: number;
  posts: number;
  /** Posts whose box is wider than one column or broken into more than one piece. */
  split: number[];
  /** Distinct column positions the posts start at. */
  postColumns: number;
};

/** Record the layout of the capture frame (thread view's off-screen one, or the reader's). */
const recordLayouts = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const layouts: ColumnLayout[] = [];
    w.__layouts = layouts;
    w.__bskyNavCaptureHook = () => {
      const frame = document.querySelector('.bsky-nav-capture-frame') as HTMLElement;
      const header = frame.querySelector('.reader-mode-author') as HTMLElement;
      const posts = [...frame.querySelectorAll('.reader-mode-post')];
      const lefts = new Set<number>();
      const split: number[] = [];
      posts.forEach((post, i) => {
        const rects = post.getClientRects();
        const box = post.getBoundingClientRect();
        if (rects.length !== 1 || box.width > 601) split.push(i);
        lefts.add(Math.round(box.left));
      });
      layouts.push({
        columns: getComputedStyle(frame).columnCount,
        frameWidth: frame.getBoundingClientRect().width,
        headerWidth: header.getBoundingClientRect().width,
        posts: posts.length,
        split,
        postColumns: lefts.size,
      });
    };
  });

const layouts = (page: Page) =>
  page.evaluate(() => (window as unknown as Record<string, unknown>).__layouts as ColumnLayout[]);

/** Option+c as macOS sends it (see the thread view tests). */
const pressAltC = (page: Page, shift = false) =>
  page.evaluate((shiftKey) => {
    document.body.focus();
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ç',
        code: 'KeyC',
        altKey: true,
        shiftKey,
        bubbles: true,
        cancelable: true,
      })
    );
  }, shift);

/** Open the thread's first post on its own page (thread view) and wait for it to be selected. */
const openThreadRoot = async (page: Page, root: string, length: number) => {
  const [, , did, , rkey] = root.split('/');
  await page.goto(`https://bsky.app/profile/${did}/post/${rkey}`);
  await expect(page.locator('.item-selection-active')).toContainText(`(1/${length})`);
};

test.describe(`${COLUMNS_DESCRIBE}, short thread`, () => {
  const world = worldBuilder().withAccounts().withFeed(3).withSelfThread({ length: 3, imageAt: 1 });
  test.use({ world });

  test('a three-post thread stays one column, 600px wide', async ({ page }) => {
    await openThreadRoot(page, world.refs().selfThread[0], 3);
    await recordLayouts(page);
    await pressAltC(page);
    await expect(page.locator('.bsky-nav-status-toast-success')).toBeVisible();
    const [layout] = await layouts(page);
    expect(layout.posts).toBe(3);
    expect(layout.frameWidth).toBe(600);
    expect(layout.postColumns).toBe(1);
  });
});

test.describe(`${COLUMNS_DESCRIBE}, long thread`, () => {
  // Past the thread view's six-reply depth, so the capture has to fetch the rest
  const LENGTH = 24;
  const world = worldBuilder()
    .withAccounts()
    .withFeed(3)
    .withSelfThread({ length: LENGTH, imageAt: 4, longText: true });
  test.use({ world });

  const expectColumns = (layout: ColumnLayout) => {
    expect(layout.posts).toBe(LENGTH);
    const columns = Number(layout.columns);
    expect(columns).toBeGreaterThan(1);
    expect(columns).toBeLessThanOrEqual(4);
    // Every column has posts, and none is split between two
    expect(layout.postColumns).toBe(columns);
    expect(layout.split).toEqual([]);
    expect(layout.frameWidth).toBeGreaterThan(columns * 600);
    // The "Thread by" header spans all the columns
    expect(layout.headerWidth).toBeGreaterThan((columns - 1) * 600);
  };

  test('Alt+c wraps a long thread into columns', async ({ page, browserName }) => {
    await openThreadRoot(page, world.refs().selfThread[0], LENGTH);
    await recordLayouts(page);
    await pressAltC(page);
    await expect(page.locator('.bsky-nav-status-toast-success')).toBeVisible();
    const [layout] = await layouts(page);
    expectColumns(layout);
    if (canReadClipboard(browserName)) {
      const { width, height } = await clipboardImageSize(page);
      expect(width / height).toBeGreaterThan(0.5);
      expect(width / height).toBeLessThan(2);
    }
  });

  test('reader view Alt+c wraps into the same columns and restores the view', async ({
    page,
    browserName,
  }) => {
    await expect(page.locator('.item-selection-active')).toHaveCount(1);
    await new FeedPage(page).pressKey('V');
    const thread = page.locator('.post-view-modal .reader-mode-thread');
    await expect(thread.locator('.reader-mode-post')).toHaveCount(LENGTH);
    const widthBefore = (await thread.boundingBox())?.width;
    await recordLayouts(page);
    await pressAltC(page);
    await expect(page.locator('.bsky-nav-status-toast-success')).toBeVisible();
    const [layout] = await layouts(page);
    expectColumns(layout);
    if (canReadClipboard(browserName)) {
      const { width, height } = await clipboardImageSize(page);
      expect(width / height).toBeGreaterThan(0.5);
      expect(width / height).toBeLessThan(2);
    }
    // Back to one column at the modal's width
    expect(await thread.evaluate((el) => getComputedStyle(el).columnCount)).toBe('auto');
    expect((await thread.boundingBox())?.width).toBe(widthBefore);
  });
});

test.describe('a post in a muted topic that is shown', () => {
  const NAME = 'Kerch Bridge attack';
  const LINE = '.bsky-nav-muted-line';
  const mute = {
    topicId: 'bridge',
    name: NAME,
    description: '',
    category: '',
    mutedAt: FAKE_NOW,
    updatedAt: FAKE_NOW,
    removedAt: null,
    clearedAt: null,
    lastActiveAt: null,
  };

  test.use({
    world: worldBuilder()
      .withAccounts()
      .withFeed(3)
      .withTrends([{ id: 'bridge', name: NAME }])
      .withEdit((world, refs) => {
        world.topicFeeds.set('bridge', [refs.feed[1]]);
      }),
    gmValues: {
      bluesky_navigator_topic_mutes: JSON.stringify({ version: 1, mutes: { bridge: mute } }),
    },
  });

  /** Press the button that shows the muted post, once its topic has been read. */
  async function showWith(page: Page, button: string) {
    await expect
      .poll(async () => {
        await page.clock.fastForward(1000);
        return page.locator(button).count();
      })
      .toBe(1);
    await page.locator(button).click();
    await expect(page.locator(LINE)).toHaveText(`Muted: ${NAME}`);
  }

  /** Capture the selected post, and return its text as captured. */
  async function capture(page: Page, browserName: string, clean: boolean) {
    await page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      w.__bskyNavCaptureHook = () => {
        w.__captured = (document.querySelector('.bsky-nav-fit-capture') as HTMLElement).innerText;
      };
    });
    await new FeedPage(page).pressKey(clean ? 'C' : 'c');
    await expectCaptured(page, browserName, clean);
    return page.evaluate(() => (window as unknown as { __captured: string }).__captured);
  }

  for (const mode of ['Hide', 'Collapse']) {
    test.describe(mode, () => {
      test.use({ settings: { mutedTopicPosts: mode, hoverToFocus: false } });

      test.beforeEach(async ({ page }) => {
        if (mode === 'Collapse') {
          await showWith(page, '.bsky-nav-muted-stub-show');
        } else {
          await showWith(page, '.bsky-nav-muted-count');
          await new FeedPage(page).pressKey('j');
        }
        await expect.poll(selectedNumber(new FeedPage(page))).toBe(2);
      });

      test("C leaves out the line that names the reader's muted topic", async ({
        page,
        browserName,
      }) => {
        const text = await capture(page, browserName, true);
        expect(text).toContain('(post 2)');
        expect(text).not.toContain(NAME);
        await expect(page.locator(LINE)).toBeVisible();
      });

      test('c keeps the line', async ({ page, browserName }) => {
        expect(await capture(page, browserName, false)).toContain(`Muted: ${NAME}`);
      });
    });
  }
});
