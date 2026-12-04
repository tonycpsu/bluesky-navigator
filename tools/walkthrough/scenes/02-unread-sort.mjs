// Unread filter and sort order: " switches between all posts and only the unread ones, and :
// switches between newest first and oldest first. The scene ends in oldest-first order.

// bsky.app's page size for the Following feed (the `limit` of its getTimeline call).
const FIRST_PAGE = 30;

export default {
  id: 'unread-sort',
  title: 'Unread filter and sort order',
  intro: 'Hide the posts you have already read, or read the feed oldest first',
  chapter: true,
  // The base world's feed, cut to bsky.app's first page of 30 items (newest first; the last is
  // the trail map update), so the fake returns no cursor and no second page can load. Once in a
  // while bsky.app fetched page 2 during the j walk (seen in 1 of 5 full runs, not reproduced in
  // 10 traced runs), which put 31 posts in the feed and 28 unread, not 25 and 22, and changed the
  // oldest loaded post. Nothing past the fourth post is shown, so the video is the same.
  setup(world) {
    world.timeline.length = FIRST_PAGE;
  },
  async run({ page, ov }) {
    await page.locator('body.bsky-nav-feed-ready .item-selection-active').waitFor({
      timeout: 30_000,
    });
    await page.waitForTimeout(ov.wait(1000));

    const position = page.locator('#itemCountStats');
    const positionText = async () => (await position.textContent()) ?? '';
    const selectedNumber = async () =>
      Number.parseInt((await position.locator('strong').first().textContent()) ?? '0', 10);
    const waitForPosition = (matches, what) =>
      page
        .waitForFunction(
          ({ matches, selector }) =>
            new RegExp(matches).test(document.querySelector(selector)?.textContent ?? ''),
          { matches, selector: '#itemCountStats' },
          { timeout: 10_000 }
        )
        .catch(async () => {
          throw new Error(
            `position indicator never showed ${what}; it reads ${await positionText()}`
          );
        });

    // Read a few posts first, so that "only unread" has something to hide. Posts you move past
    // with j are marked read. Bounded, and throws if the selection gets stuck.
    await ov.showAnnotation(page, 'Posts you move past with j are marked read', 0);
    for (let presses = 0; (await selectedNumber()) < 4; presses += 1) {
      if (presses >= 9)
        throw new Error(`j pressed 9 times but the selection is ${await positionText()}`);
      const before = await positionText();
      await page.keyboard.press('j');
      await page
        .waitForFunction(
          ({ before, selector }) => document.querySelector(selector)?.textContent !== before,
          { before, selector: '#itemCountStats' },
          { timeout: 1500 }
        )
        .catch(() => {});
      await page.waitForTimeout(ov.wait(500));
    }
    await page.waitForTimeout(ov.wait(600));
    await ov.hideAnnotation(page);

    // Near the top of the feed the list redraws straight away (far down it goes blank for a
    // couple of seconds, a known script issue).
    await ov.pressKey(page, '"', '": show only the unread posts');
    await waitForPosition('/22 ', 'only the 22 unread posts');
    await page.waitForTimeout(ov.wait(2800));
    await ov.pressKey(page, '"', '": show all posts again');
    await waitForPosition('/25 ', 'all 25 posts again');
    await page.waitForTimeout(ov.wait(1500));

    // : flips the order of the feed (state feedSortReverse, saved with the script's other state).
    // The oldest loaded post comes first, and the selection starts again at the top. The feed is
    // the first page only (setup), so that is the trail map update (fake-bluesky/world/world.mjs).
    await ov.pressKey(page, ':', ': switch between newest first and oldest first');
    await page
      .waitForFunction(
        () => document.querySelector('.item')?.textContent?.includes('Trail map update'),
        null,
        { timeout: 10_000 }
      )
      .catch(() => {
        throw new Error('the feed never showed the oldest loaded post (Trail map update) first');
      });
    await waitForPosition('^\\s*1/25 ', 'post 1 of 25');
    await page.waitForTimeout(ov.wait(800));
    await ov.spotlightWith(
      page,
      page.locator('.item.item-selection-active').first(),
      'Oldest first: the top post is now the oldest one loaded, and the position counts from it',
      3500,
      { scrim: false }
    );

    await page.waitForTimeout(ov.wait(1500));
  },
};
