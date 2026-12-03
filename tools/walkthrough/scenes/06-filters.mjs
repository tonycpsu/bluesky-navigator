// Filters and rules: the quick filter box (/), rules that match authors and phrases, adding an
// author to a rule with +, activating and negating rules with Alt+1..9, and Alt+0 to clear.

const MOVE_CAPTION = 'j / k: next / previous post';

// The rules, in the script's own format (README, "Dynamic Post Filtering"; parsed by
// parseRulesConfig in src/main.js). Order matters: Alt+1 is the first category, Alt+2 the second.
// Authors and phrases are invented. The scene adds @tobias.test to [workshop] on screen.
const RULES = `[birds]
allow from @marlowe.test
allow content kestrel

[workshop]
allow from @dex.test
`;

export default {
  id: 'filters',
  title: 'Filters and rules',
  intro: 'Narrow the feed to the posts you want, by words or by rules',
  chapter: true,
  settings: {
    // "Filter rules" (src/components/ConfigModal.js, Rules tab). The categories are preset, since
    // writing them out in the settings window would take most of the scene; the scene adds an
    // author to one of them on screen. "Color-code rule matches" is off by default.
    rulesConfig: RULES,
    ruleColorCoding: true,
    showReplySidecar: true,
  },
  // The base world's feed has posts that the rules and the quick filter match.
  setup() {},
  async run({ page, ov }) {
    await page.locator('body.bsky-nav-feed-ready .item-selection-active').waitFor({
      timeout: 30_000,
    });
    await page.waitForTimeout(ov.wait(500));

    const positionText = async () => (await page.locator('#itemCountStats').textContent()) ?? '';
    const waitForPosition = (matches, what) =>
      page
        .waitForFunction(
          (pattern) =>
            new RegExp(pattern).test(document.querySelector('#itemCountStats')?.textContent ?? ''),
          matches,
          { timeout: 10_000 }
        )
        .catch(async () => {
          throw new Error(
            `position indicator never showed ${what}; it reads ${await positionText()}`
          );
        });

    // "Show replies sidecar" is off by default (src/components/ConfigModal.js:419-436); it is on
    // here so the replies under the feed's posts show beside them.
    const sidecar = page.locator('#fixed-sidecar-panel.visible');
    await sidecar.locator('.sidecar-post').first().waitFor({ timeout: 10_000 });
    await ov.spotlightWith(
      page,
      page.locator('#fixed-sidecar-panel'),
      'The replies to the selected post, beside it (setting: Show replies sidecar; needs an App Password)',
      2800
    );

    // The categories are preset; say where they come from (settings window: Rules tab, "Filter rules").
    await ov.showAnnotation(
      page,
      'Rules are grouped into categories, set up in the Rules settings',
      2500
    );

    // --- Quick filter: / then words. Enter applies it.
    await ov.pressKey(page, '/', '/: type in the filter box to find posts by words');
    await page.waitForFunction(() => document.activeElement?.id === 'bsky-navigator-search', null, {
      timeout: 5000,
    });
    await ov.showAnnotation(page, 'Enter: show only posts that match; matches are highlighted', 0);
    await page.keyboard.type('oven', { delay: ov.wait(180) });
    await page.waitForTimeout(ov.wait(300));
    await page.keyboard.press('Enter');
    await page.locator('mark.filter-highlight').first().waitFor({ timeout: 10_000 });
    await page.waitForTimeout(ov.wait(1200));
    await ov.hideAnnotation(page);

    // --- Alt+0 clears the filter.
    await ov.pressKey(page, 'Alt+0', 'Alt+0: clear the filter');
    await page.waitForFunction(() => !document.querySelector('#bsky-navigator-filter-pill'), null, {
      timeout: 10_000,
    });
    // While the filter showed only a few posts, the feed's second page was loaded, so the whole
    // feed is now all 31 items, not the first page's 25.
    await waitForPosition('/31 ', 'the whole feed again, all 31 posts');
    // Leave the filter box so j / k work on the feed.
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.waitForTimeout(ov.wait(300));

    // t hides the replies sidecar before the selection moves on. Moving it quickly with j, adding
    // an author (+) and the filters below can leave the panel showing the replies of the post
    // selected before, for a moment or (after a filter) until the next move, so it is put away
    // while it still matches the selected post.
    // Let the panel finish loading the selected post's replies first: an update still in flight
    // would show the panel again after t hid it.
    await page.waitForFunction(
      () =>
        document.querySelector('#fixed-sidecar-panel.visible .sidecar-post') &&
        !document.querySelector('#fixed-sidecar-panel .sidecar-skeleton'),
      null,
      { timeout: 10_000 }
    );
    await page.waitForTimeout(ov.wait(500));
    await ov.pressKey(page, 't', 't: hide the replies sidecar');
    await page
      .locator('#fixed-sidecar-panel.visible')
      .waitFor({ state: 'detached', timeout: 5000 })
      .catch(() => {
        throw new Error('t did not hide the replies sidecar');
      });

    // --- Add an author to a rule with +. Move to a post by tobias.test first.
    const selectedAuthor = () =>
      page.evaluate(() => {
        const item = document.querySelector('.item.item-selection-active');
        const own = item?.matches('[data-testid^="feedItem-by-"]')
          ? item
          : item?.querySelector('[data-testid^="feedItem-by-"]');
        return own?.getAttribute('data-testid')?.replace('feedItem-by-', '') ?? '';
      });
    await ov.showAnnotation(page, MOVE_CAPTION, 0);
    for (let presses = 0; (await selectedAuthor()) !== 'tobias.test'; presses += 1) {
      if (presses >= 12)
        throw new Error('j pressed 12 times without reaching a post by tobias.test');
      const before = await positionText();
      await page.keyboard.press('j');
      await page
        .waitForFunction(
          (was) => document.querySelector('#itemCountStats')?.textContent !== was,
          before,
          {
            timeout: 1500,
          }
        )
        .catch(() => {});
      await page.waitForTimeout(ov.wait(300));
    }
    await ov.hideAnnotation(page);

    // The categories are listed; type the name to pick one, Enter adds the author to it.
    await ov.pressKey(page, '+', '+: add this post’s author to a rule category');
    const dropdown = page.locator('.bsky-nav-rules-dropdown');
    await dropdown.waitFor({ timeout: 5000 });
    await ov.showAnnotation(page, 'Pick a category (name or number) and press Enter', 0);
    await page.keyboard.type('work', { delay: ov.wait(180) });
    await page.waitForTimeout(ov.wait(400));
    await page.keyboard.press('Enter');
    await dropdown.waitFor({ state: 'detached', timeout: 5000 });
    await ov.hideAnnotation(page);
    await page.waitForTimeout(ov.wait(400));

    // --- Activate rule 2 (workshop): only its authors are shown, their names colored by rule
    // ("Color-code rule matches" setting).
    // Applied from far down the feed the list is blank for a couple of seconds (bsky.app's own
    // empty-feed message), so go back to the top first.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(ov.wait(300));
    await ov.pressKey(page, 'Alt+2', 'Alt+2: show only posts matching rule 2, workshop');
    await page.waitForFunction(
      () => document.querySelector('#bsky-navigator-search')?.value === '$workshop',
      null,
      {
        timeout: 5000,
      }
    );
    await waitForPosition('/[1-9] ', 'a short list of matching posts');
    await page.waitForTimeout(ov.wait(400));
    await ov.spotlightWith(
      page,
      page.locator('.item.item-selection-active').first(),
      'Names and avatars take their rule’s color (setting: Color-code rule matches)',
      2800,
      { scrim: false }
    );

    // --- Alt+Shift+2 negates it: everything except the workshop posts.
    await ov.pressKey(page, 'Alt+Shift+2', 'Alt+Shift+2: hide the posts matching rule 2 instead');
    await page.waitForFunction(
      () => document.querySelector('#bsky-navigator-search')?.value === '!$workshop',
      null,
      {
        timeout: 5000,
      }
    );
    await page.waitForTimeout(ov.wait(700));

    await ov.pressKey(page, 'Alt+0', 'Alt+0: clear the filter');
    await waitForPosition('/31 ', 'the whole feed again, all 31 posts');
    await page.waitForTimeout(ov.wait(500));
  },
};
