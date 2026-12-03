// Author timeouts: ! on a post opens the timeout popup, a duration is picked and confirmed, and
// the author's posts leave the feed. The Timeouts settings tab lists the timeout, and its ✕ ends
// it early, which brings the posts back.

// The author to time out: live-posting a contest, three posts at the top of the feed.
const AUTHOR = 'harborradio.test';
const LIVE_POSTS = [
  [2, 'Contest update: 212 contacts and the coffee is holding. Band is wide open.'],
  [9, 'Contest update: 140 contacts. Someone in the next county keeps calling us back.'],
  [21, 'Contest update: 58 contacts in the first hour. Rain on the tent, nobody cares.'],
];

export default {
  id: 'timeouts',
  title: 'Author timeouts',
  intro: 'Take a break from someone: hide their posts for an hour or up to 30 days',
  chapter: true,
  // Timeouts need no setting; the default duration (1 day, Timeouts settings) is changed in the
  // popup on screen, not in the settings.
  setup(world) {
    for (const [minutesAgo, text] of LIVE_POSTS) {
      world.addPost({ author: AUTHOR, minutesAgo, text, repostCount: 0, quoteCount: 0 });
    }
  },
  async run({ page, ov }) {
    await page.locator('body.bsky-nav-feed-ready .item-selection-active').waitFor({
      timeout: 30_000,
    });
    const byAuthor = page.locator(`[data-testid="feedItem-by-${AUTHOR}"]`);
    const visibleByAuthor = () =>
      page.evaluate(
        (author) =>
          [...document.querySelectorAll(`[data-testid="feedItem-by-${author}"]`)].filter(
            (el) => el.getClientRects().length > 0
          ).length,
        AUTHOR
      );
    await page
      .waitForFunction(
        (author) =>
          document
            .querySelector('.item.item-selection-active')
            ?.matches(
              `[data-testid="feedItem-by-${author}"], :has([data-testid="feedItem-by-${author}"])`
            ),
        AUTHOR,
        { timeout: 10_000 }
      )
      .catch(() => {
        throw new Error(`the first selected post is not by ${AUTHOR}`);
      });
    if ((await visibleByAuthor()) < 3) {
      throw new Error(`fewer than three posts by ${AUTHOR} in the feed`);
    }
    await page.waitForTimeout(ov.wait(800));

    await ov.showAnnotation(page, 'Harbor Radio Club is live-posting a contest', 0);
    await ov.highlight(page, byAuthor.nth(0), undefined, 1400, { scrim: false });
    await ov.highlight(page, byAuthor.nth(1), undefined, 1400, { scrim: false });
    await ov.clearHighlight(page);
    await ov.hideAnnotation(page);

    // ! opens the popup for the selected post's author (src/handlers/ItemHandler.js,
    // showTimeoutPopup), with the default duration (1 day) chosen.
    await ov.pressKey(page, '!', '!: time out the author of the selected post');
    const popup = page.locator('.bsky-nav-timeout-popup');
    await popup.waitFor({ timeout: 5000 });
    const select = popup.locator('.bsky-nav-timeout-select');
    if ((await select.inputValue()) !== '1d') throw new Error('the popup did not default to 1 day');

    // A native dropdown isn't drawn in the recording, so the choice is made on the select itself.
    await ov.highlight(page, select, undefined, 0, { scrim: false });
    await ov.showAnnotation(page, 'Pick how long: 1 hour to 30 days (1 day by default)', 0);
    await page.waitForTimeout(ov.wait(1800));
    await select.selectOption('6h');
    await page.waitForTimeout(ov.wait(1400));
    await ov.clearHighlight(page);
    await ov.hideAnnotation(page);

    await ov.hoverAndClick(page, popup.locator('.bsky-nav-timeout-btn.confirm'));
    await popup.waitFor({ state: 'detached', timeout: 5000 });
    await page
      .waitForFunction(
        (author) =>
          ![...document.querySelectorAll(`[data-testid="feedItem-by-${author}"]`)].some(
            (el) => el.getClientRects().length > 0
          ),
        AUTHOR,
        { timeout: 10_000 }
      )
      .catch(() => {
        throw new Error(`posts by ${AUTHOR} are still shown after the timeout`);
      });
    await page.evaluate(() => window.scrollTo(0, 0));
    await ov.showAnnotation(
      page,
      'Their posts and reposts are hidden from the feed until the timeout ends',
      3200
    );

    // The Timeouts tab of the settings window lists active timeouts (ConfigModal.js,
    // renderTimeoutsPanel).
    await ov.pressKey(page, 'Alt+.', 'Alt+.: open the settings window');
    const modal = page.locator('.config-modal');
    await modal.waitFor({ state: 'visible', timeout: 5000 });
    await ov.hoverAndClick(page, modal.locator('.config-tab[data-tab="Timeouts"]'));
    const item = modal.locator(`.timeout-item[data-handle="${AUTHOR}"]`);
    await item.waitFor({ timeout: 5000 }).catch(() => {
      throw new Error('the Timeouts tab does not list the timeout');
    });
    await ov.spotlightWith(
      page,
      modal.locator('.timeouts-active-section'),
      'Settings → Timeouts lists active timeouts; ✕ ends one early',
      3500,
      { scrim: false }
    );
    await ov.hoverAndClick(page, item.locator('.timeout-clear-btn'));
    await item.waitFor({ state: 'detached', timeout: 5000 });
    await page.waitForTimeout(ov.wait(1000));
    await ov.pressKey(page, 'Escape', 'Esc: close the settings window');
    await modal.waitFor({ state: 'detached', timeout: 5000 }).catch(async () => {
      await modal.waitFor({ state: 'hidden', timeout: 2000 });
    });

    await page
      .waitForFunction(
        (author) =>
          [...document.querySelectorAll(`[data-testid="feedItem-by-${author}"]`)].some(
            (el) => el.getClientRects().length > 0
          ),
        AUTHOR,
        { timeout: 10_000 }
      )
      .catch(() => {
        throw new Error(`posts by ${AUTHOR} did not come back after the timeout was cleared`);
      });
    await page.evaluate(() => window.scrollTo(0, 0));
    await ov.showAnnotation(page, 'Timeout ended early: their posts are back', 2500);
  },
};
