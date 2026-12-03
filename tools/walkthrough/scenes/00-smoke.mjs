// A harness check, not part of the video: the feed loads from the fake with the script
// running, and `j` moves the selection.

export default {
  id: 'smoke',
  title: 'Smoke test',
  chapter: false,
  setup() {},
  async run({ page }) {
    // The script reveals the feed and selects a post once it has taken the items over.
    await page.locator('body.bsky-nav-feed-ready .item-selection-active').waitFor({
      timeout: 30_000,
    });
    await page.waitForTimeout(1000);
    await page.keyboard.press('j');
    await page.waitForTimeout(500);
    await page.keyboard.press('j');
    await page.waitForTimeout(2000);
  },
};
