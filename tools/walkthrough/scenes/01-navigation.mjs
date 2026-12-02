// Navigation and read tracking: j / k move the selection, and posts you move past are marked read.

const MOVE_CAPTION = 'j / k: next / previous post';
// Names the Smooth scrolling setting (in the shared base for every scene) once.
const FIRST_MOVE_CAPTION =
  'j / k: next / previous post, scrolling smoothly (setting: Smooth scrolling)';

export default {
  id: 'navigation',
  title: 'Navigation and read tracking',
  intro: 'Move through the feed from the keyboard, and see what you have read',
  chapter: true,
  settings: { showReplySidecar: true },
  // The base world's feed is the content.
  setup() {},
  async run({ page, ov }) {
    // The script reveals the feed and selects a post once it has taken the items over.
    await page.locator('body.bsky-nav-feed-ready .item-selection-active').waitFor({
      timeout: 30_000,
    });
    await page.waitForTimeout(ov.wait(1000));

    // The toolbar's position indicator reads "3/25 (23 new)": selected post, posts shown, and
    // how many of them are unread (src/handlers/ItemHandler.js, updateInfoIndicator).
    const position = page.locator('#itemCountStats');
    const selectedNumber = async () =>
      Number.parseInt((await position.locator('strong').first().textContent()) ?? '0', 10);

    // The text of the position indicator, e.g. "3/25 (23 new)".
    const positionText = async () => (await position.textContent()) ?? '';

    // Presses j, quickly, until the post numbered `target` is selected. Gives up after a few
    // more presses than the feed needs, so a stuck selection fails the scene instead of hanging.
    const goDownTo = async (target) => {
      const maxPresses = target + 5;
      for (let presses = 0; (await selectedNumber()) < target; presses += 1) {
        if (presses >= maxPresses) {
          throw new Error(
            `j pressed ${maxPresses} times but the selection is still ${await positionText()}`
          );
        }
        const before = await positionText();
        await page.keyboard.press('j');
        // The first press may only scroll, leaving the text unchanged: that is fine, move on.
        await page
          .waitForFunction(
            ({ before, selector }) => document.querySelector(selector)?.textContent !== before,
            { before, selector: '#itemCountStats' },
            { timeout: 1500 }
          )
          .catch(() => {});
        await page.waitForTimeout(ov.wait(500));
      }
    };

    await ov.spotlightWith(
      page,
      page.locator('#infoIndicator'),
      'The counter shows where you are: selected post / posts shown, and how many are new'
    );

    // "Show replies sidecar" is off by default (src/components/ConfigModal.js:419-436); it is on
    // here so the replies under the feed's posts show beside them.
    const sidecar = page.locator('#fixed-sidecar-panel.visible');
    await sidecar.locator('.sidecar-post').first().waitFor({ timeout: 10_000 });
    await ov.spotlightWith(
      page,
      page.locator('#fixed-sidecar-panel'),
      'The replies to the selected post, beside it (setting: Show replies sidecar; needs an App Password)',
      4000
    );

    // `j` first brings a post that is only partly on screen fully into view, and only then
    // moves on (ItemHandler.js, "Normal post - bring it into view first"). The first post here
    // is taller than the window, so the first press scrolls instead of moving the selection.
    await ov.pressKey(page, 'j', FIRST_MOVE_CAPTION);
    await ov.pressKey(page, 'j', MOVE_CAPTION);

    await ov.showAnnotation(page, MOVE_CAPTION, 0);
    await goDownTo(3);
    await page.waitForTimeout(ov.wait(600));
    await ov.pressKey(page, 'k', MOVE_CAPTION);

    // Go on down the feed, quickly.
    await ov.showAnnotation(page, MOVE_CAPTION, 0);
    await goDownTo(10);
    await page.waitForTimeout(ov.wait(600));
    await ov.pressKey(page, 'k', MOVE_CAPTION);
    // Spotlight the read post just below the selection (post 10), which is on screen and
    // dimmed. It is tagged so a locator can find it; nothing about the script's styling changes.
    const tagged = await page.evaluate(() => {
      const selected = document.querySelector('.item.item-selection-active');
      const top = selected?.getBoundingClientRect().bottom ?? 0;
      const below = [...document.querySelectorAll('.item.item-read')].find(
        (item) => item.getBoundingClientRect().top >= top - 1
      );
      below?.setAttribute('data-walkthrough-read', '');
      return Boolean(below);
    });
    if (!tagged) throw new Error('no read post found below the selected post to spotlight');
    await ov.spotlightWith(
      page,
      page.locator('[data-walkthrough-read]'),
      'Posts you move past with j are marked read: dimmed, and no longer counted as new',
      4500,
      // No scrim: the post's own dimming is the thing to see inside the ring.
      { scrim: false }
    );
  },
};
