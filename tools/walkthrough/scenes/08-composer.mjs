// Markdown links: writing [text](url) in bsky.app's composer, the preview strip under the editor,
// clicking a link in the preview to give it the link card (the ! marker), and posting: the post
// goes out with the link text and the chosen link's card. "Markdown links in posts" is on by
// default (src/components/ConfigModal.js, markdownLinks).

const SIGNUP_URL = 'https://example.com/plant-swap/signup';
const MAP_URL = 'https://example.com/plant-swap/map';

// What is written, in order: plain words go in a word at a time, links whole. Text goes in with
// insertText, not key presses: typing key by key into bsky.app's composer can drop characters
// (recon), and a key that lands outside the editor would reach the script as a shortcut.
const PIECES = [
  { type: 'Plant swap at the community garden on Saturday. ' },
  { insert: `[Sign up here](${SIGNUP_URL})` },
  { type: ' and bring a friend. ' },
  { insert: `[Map to the garden](${MAP_URL})` },
];
const TYPED = PIECES.map((p) => p.type ?? p.insert).join('');
// Clicking the second link in the preview puts a ! before it (src/markdownLinks/composer.js,
// cardToggleEdits).
const WITH_CARD = TYPED.replace('[Map to the garden]', '![Map to the garden]');

const COMPOSER = '[data-testid=composePostView]';

export default {
  id: 'composer',
  title: 'Markdown links',
  intro: 'Put links behind your own words in a post, and pick the link card',
  chapter: true,
  // "Markdown links in posts" is the script's default; nothing to turn on.
  setup(world) {
    // cardyb's answers for the two links (route.mjs cardResponse); the thumbnails are the
    // photos vendored for the image keys (assets/).
    world.linkCards.set(SIGNUP_URL, {
      title: 'Spring plant swap: sign-up sheet',
      description: 'Add what you are bringing so we can plan the tables.',
      imageKey: 'plant-swap-signup',
    });
    world.linkCards.set(MAP_URL, {
      title: 'Map to the community garden',
      description: 'Enter by the north gate; the swap is by the tool shed.',
      imageKey: 'plant-swap-map',
    });
  },
  async run({ page, ov }) {
    await page.locator('body.bsky-nav-feed-ready .item-selection-active').waitFor({
      timeout: 30_000,
    });
    // The script's page hook must be the one sending posts (src/markdownLinks/pageHook.js): it
    // turns "active" once it has seen one of bsky.app's signed-in requests.
    await page
      .waitForFunction(() => document.documentElement.dataset.bskyNavMdHook === 'active', null, {
        timeout: 10_000,
      })
      .catch(() => {
        throw new Error('the Markdown links page hook never became active');
      });
    await page.waitForTimeout(ov.wait(800));

    const editor = page.locator(`${COMPOSER} .ProseMirror`).first();
    const editorText = async () => (await editor.innerText()).replace(/\s+$/, '');
    const expectEditor = async (expected, what) => {
      await page
        .waitForFunction(
          ({ selector, expected }) =>
            document.querySelector(selector)?.innerText.replace(/\s+$/, '') === expected,
          { selector: `${COMPOSER} .ProseMirror`, expected },
          { timeout: 5000 }
        )
        .catch(async () => {
          throw new Error(`composer text is not ${what}; it reads: ${await editorText()}`);
        });
    };

    // bsky.app's composer shows a one-time tip ("Psst! You can edit who can interact with this
    // post.") a second after it opens, which takes the focus from the editor. Mark it seen, in
    // bsky.app's own device storage (its `threadgateNudged` flag), as for anyone who has posted
    // before.
    await page.evaluate(() =>
      window.localStorage.setItem('bsky_device\\threadgateNudged', JSON.stringify({ data: true }))
    );

    // --- Open bsky.app's composer.
    await ov.showAnnotation(page, 'Write links as [text](url) in the composer', 0);
    await ov.hoverAndClick(page, page.getByRole('button', { name: 'New Post' }).first());
    await editor.waitFor({ timeout: 10_000 });
    await editor.click();
    const editorFocused = () =>
      page.evaluate(
        (selector) => document.activeElement === document.querySelector(selector),
        `${COMPOSER} .ProseMirror`
      );
    // bsky.app focuses the editor itself once the composer has settled.
    await page
      .waitForFunction(
        (selector) => document.activeElement === document.querySelector(selector),
        `${COMPOSER} .ProseMirror`,
        { timeout: 5000 }
      )
      .catch(() => {
        throw new Error('the composer editor never took focus');
      });
    await page.waitForTimeout(ov.wait(600));
    const write = async (text) => {
      if (!(await editorFocused())) throw new Error('the composer editor lost focus');
      await page.keyboard.insertText(text);
    };

    const preview = page.locator('.bsky-nav-md-preview');
    for (const [i, piece] of PIECES.entries()) {
      if (piece.type) {
        for (const word of piece.type.match(/\s*\S+\s*/g)) {
          await write(word);
          await page.waitForTimeout(ov.wait(160));
        }
      } else {
        await write(piece.insert);
      }
      await expectEditor(
        PIECES.slice(0, i + 1)
          .map((p) => p.type ?? p.insert)
          .join('')
          .replace(/\s+$/, ''),
        `what was typed so far`
      );
      if (i === 1) {
        // The first link is in: the preview strip appears under the editor.
        await preview.waitFor({ state: 'visible', timeout: 5000 });
        await ov.hideAnnotation(page);
        await ov.spotlightWith(
          page,
          preview,
          'The preview shows the post as it will go out: the link text, linked',
          3200
        );
      } else {
        await page.waitForTimeout(ov.wait(400));
      }
    }
    await expectEditor(TYPED, 'the whole post');
    await page.locator('.bsky-nav-md-link').nth(1).waitFor({ timeout: 5000 });
    await page.waitForTimeout(ov.wait(800));

    // --- Choose the second link for the card by clicking it in the preview.
    await ov.showAnnotation(page, 'Click a link in the preview to give it the link card', 1200);
    await ov.hoverAndClick(page, page.locator('.bsky-nav-md-link').nth(1), 900);
    await expectEditor(WITH_CARD, 'marked with ! for the card');
    await page.locator('.bsky-nav-md-card-link').waitFor({ timeout: 5000 });
    // Out of the composer, so the pointer covers nothing being shown.
    await page.mouse.move(1150, 420, { steps: 6 });
    await page.waitForTimeout(ov.wait(600));
    await ov.hideAnnotation(page);
    await ov.spotlightWith(
      page,
      editor,
      'A ! before the link marks it: ![text](url) gets the card',
      3000,
      { scrim: false }
    );
    await ov.spotlightWith(
      page,
      page.locator('.bsky-nav-md-card'),
      'The preview names the card’s site',
      2000,
      { scrim: false }
    );

    // --- Post. bsky.app's composer keeps showing its own card for the first link until then.
    await ov.showAnnotation(
      page,
      'bsky.app still shows its card for the first link; the post gets the chosen one',
      0
    );
    await page.waitForTimeout(ov.wait(2600));
    await ov.hoverAndClick(page, page.getByTestId('composerPublishBtn'), 500);
    await page.locator(COMPOSER).waitFor({ state: 'detached', timeout: 20_000 });
    await ov.hideAnnotation(page);

    // bsky.app reloads the feed after posting; the new post is at the top.
    const posted = page
      .locator('[data-testid^="feedItem-by-demo.test"]')
      .filter({ hasText: 'Plant swap at the community garden' })
      .first();
    await posted.waitFor({ timeout: 15_000 });
    const card = posted.getByText('Map to the community garden');
    await card.waitFor({ timeout: 10_000 });
    // The card's thumbnail is the picture cardyb served for the chosen link.
    await page
      .waitForFunction(
        (selector) => {
          const item = [...document.querySelectorAll(selector)].find((el) =>
            el.textContent.includes('Map to the community garden')
          );
          const img = item?.querySelector('img[src*="plant-swap-map"]');
          return Boolean(img?.complete && img.naturalWidth > 0);
        },
        '[data-testid^="feedItem-by-demo.test"]',
        { timeout: 10_000 }
      )
      .catch(() => {
        throw new Error('the posted card has no thumbnail for the chosen link');
      });
    const text = await posted.innerText();
    if (/[[\]!]\s*\(?https?:/.test(text) || text.includes('](')) {
      throw new Error(`the posted text still has link markup: ${text}`);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(ov.wait(600));
    await ov.spotlightWith(
      page,
      posted,
      'Posted: the link text without the markup, and the card for the chosen link',
      3600
    );
    await page.waitForTimeout(ov.wait(600));
  },
};
