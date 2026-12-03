// Replying and reposting: r opens bsky.app's composer as a reply to the selected post, p opens
// its repost menu, and P reposts at once. Every write goes to the fake only.

const ASKED = 'Who has a folding table we can borrow for Saturday’s seed swap? Ours just broke.';
const REPLY = 'I have one in the garage. I can drop it off Friday evening.';
const COMPOSER = '[data-testid=composePostView]';

export default {
  id: 'reply-repost',
  title: 'Replying and reposting',
  intro: 'Reply and repost from the keyboard, without reaching for the mouse',
  chapter: true,
  // No settings to turn on: r, p and P are always available (src/handlers/ItemHandler.js,
  // handleItemAction).
  setup(world) {
    // A fresh post at the top of the feed, so it is the selected post when the scene starts. Its
    // one reply came a minute after it.
    const asked = world.addPost({
      author: 'ines.test',
      minutesAgo: 2,
      text: ASKED,
      likeCount: 6,
      repostCount: 2,
      quoteCount: 0,
    });
    world.addPost({
      author: 'orla.test',
      minutesAgo: 1,
      text: 'Try the library, they lend out event gear.',
      replyTo: asked,
      likeCount: 1,
      repostCount: 0,
      quoteCount: 0,
      timeline: false,
    });
  },
  async run({ page, ov }) {
    await page.locator('body.bsky-nav-feed-ready .item-selection-active').waitFor({
      timeout: 30_000,
    });
    const item = page.locator('.item.item-selection-active');
    await item.filter({ hasText: ASKED.slice(0, 30) }).waitFor({ timeout: 10_000 });
    const repostBtn = item.locator("button[aria-label^='Repost']");
    const count = async (button) => (await button.innerText()).trim();
    await page.waitForTimeout(ov.wait(1000));

    // bsky.app's one-time composer tip takes focus from the editor; mark it seen, as for anyone
    // who has posted before (as in 08-composer).
    await page.evaluate(() =>
      window.localStorage.setItem('bsky_device\\threadgateNudged', JSON.stringify({ data: true }))
    );

    // --- p: the repost menu. Closed again, so P has something to do.
    await ov.pressKey(page, 'p', 'p: open the repost menu (Repost or Quote post)');
    const menu = page.locator("div[aria-label^='Repost'][role='menuitem']");
    await menu.waitFor({ timeout: 5000 });
    await page.waitForTimeout(ov.wait(1800));
    await ov.pressKey(page, 'Escape', 'Esc closes it again');
    await menu.waitFor({ state: 'detached', timeout: 5000 });

    // --- P: repost at once.
    const repostsBefore = await count(repostBtn);
    const expectedReposts = String(Number(repostsBefore) + 1);
    await ov.pressKey(page, 'P', 'P: repost immediately, no menu');
    await page
      .waitForFunction(
        ({ selector, expected }) => document.querySelector(selector)?.innerText.trim() === expected,
        {
          selector: '.item.item-selection-active button[aria-label^="Repost"]',
          expected: expectedReposts,
        },
        { timeout: 10_000 }
      )
      .catch(async () => {
        throw new Error(
          `the repost count is ${await count(repostBtn)} (label ${await repostBtn.getAttribute('aria-label')}), not ${expectedReposts}`
        );
      });
    await ov.spotlightWith(
      page,
      repostBtn,
      `The repost icon turns green and the count goes from ${repostsBefore} to ${expectedReposts}`,
      3000,
      { scrim: false }
    );

    // --- r: reply.
    await ov.pressKey(page, 'r', 'r: reply to the selected post');
    const editor = page.locator(`${COMPOSER} .ProseMirror`).first();
    await editor.waitFor({ timeout: 10_000 });
    await page
      .waitForFunction(
        (selector) => document.activeElement === document.querySelector(selector),
        `${COMPOSER} .ProseMirror`,
        { timeout: 5000 }
      )
      .catch(() => {
        throw new Error('the reply composer never took focus');
      });
    await page.waitForTimeout(ov.wait(600));
    await ov.showAnnotation(page, 'bsky.app’s composer opens, replying to that post', 0);
    // insertText, not key presses: typing key by key can drop characters.
    for (const word of REPLY.match(/\s*\S+\s*/g)) {
      await page.keyboard.insertText(word);
      await page.waitForTimeout(ov.wait(140));
    }
    const typed = (await editor.innerText()).replace(/\s+$/, '');
    if (typed !== REPLY) throw new Error(`the reply reads: ${typed}`);
    await page.waitForTimeout(ov.wait(1200));
    await ov.hoverAndClick(page, page.getByTestId('composerPublishBtn'), 500);
    await page.locator(COMPOSER).waitFor({ state: 'detached', timeout: 20_000 });
    await ov.hideAnnotation(page);

    // bsky.app confirms with a toast; its feed doesn't reload by itself, so reload it: the reply
    // is in the feed (the fake adds it to the timeline), and the post's count has gone up.
    await page.getByText('Your reply was sent').waitFor({ timeout: 10_000 });
    await ov.showAnnotation(page, 'Posted. bsky.app confirms; reload the feed to see it', 2600);
    // bsky.app shows an empty feed for about a second while it reloads (refreshing in place, by
    // the Following tab, does too). Cover that: an opaque card, put up by an init script before
    // the page's first paint after the reload, removed once the script has the feed ready.
    await page.evaluate(() => window.sessionStorage.setItem('wt-cover', '1'));
    await page.addInitScript(() => {
      if (window !== window.top || window.sessionStorage.getItem('wt-cover') !== '1') return;
      const cover = document.createElement('div');
      cover.id = 'walkthrough-cover';
      cover.textContent = 'Reloading the feed…';
      cover.style.cssText =
        'position:fixed;inset:0;z-index:2147483647;background:#fff;color:#334155;' +
        'display:flex;align-items:center;justify-content:center;font:600 22px system-ui,sans-serif';
      // The document element may not exist yet at this point; mount as soon as it does.
      const mount = () => {
        if (document.documentElement && !cover.isConnected) document.documentElement.append(cover);
      };
      mount();
      const done = () =>
        document.body?.classList.contains('bsky-nav-feed-ready') &&
        document.querySelector('.item-selection-active');
      const observer = new MutationObserver(() => {
        mount();
        if (!done()) return;
        observer.disconnect();
        cover.remove();
        window.sessionStorage.removeItem('wt-cover');
      });
      observer.observe(document, { subtree: true, childList: true, attributes: true });
    });
    await page.reload();
    await page.locator('body.bsky-nav-feed-ready .item-selection-active').waitFor({
      timeout: 30_000,
    });
    await page
      .locator('#walkthrough-cover')
      .waitFor({ state: 'detached', timeout: 5000 })
      .catch(() => {
        throw new Error('the cover over the reload was never removed');
      });
    const posted = page.locator('.item').filter({ hasText: REPLY }).first();
    await posted.waitFor({ timeout: 10_000 });
    await ov.hideAnnotation(page);
    await page.waitForTimeout(ov.wait(800));
    await ov.spotlightWith(page, posted, 'Your reply, in the feed', 2800, { scrim: false });
    const asked = page
      .locator('.item')
      .filter({ hasText: ASKED.slice(0, 30) })
      .first();
    const replyCount = asked.locator("button[aria-label^='Reply']");
    if ((await count(replyCount)) !== '2') {
      throw new Error(`the post's reply count is ${await count(replyCount)}, not 2`);
    }
    await ov.spotlightWith(page, replyCount, 'and one more reply counted on the post', 2800, {
      scrim: false,
    });
    await page.waitForTimeout(ov.wait(600));
  },
};
