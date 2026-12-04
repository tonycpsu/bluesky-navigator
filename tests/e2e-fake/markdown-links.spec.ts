/**
 * Markdown links in bsky.app's composer against the fake Bluesky: [text](url) shows in the
 * script's preview strip, broken markup blocks sending, and the post that reaches the fake (read
 * back from `fake.world`) has the link text without the markup, a link facet, and the link card
 * of the link picked with a click in the preview (the ! marker).
 *
 * Text goes in with insertText, not key presses (as in tools/walkthrough/scenes/08-composer.mjs):
 * typing key by key into bsky.app's composer can drop characters, and a key that lands outside
 * the editor would reach the script as a shortcut.
 */

import type { Page } from '@playwright/test';
import { worldBuilder } from '../../tools/fake-bluesky/index.mjs';
import { test, expect, type Fake } from '../fixtures/fake';

const COMPOSER = '[data-testid=composePostView]';
const SEND = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter';

test.use({ world: worldBuilder().withAccounts().withFeed(3) });

/** The posts demo.test has written, read from the fake's world. */
const myPosts = (fake: Fake) =>
  [...fake.world.posts.values()].filter((post) => post.authorDid === fake.world.me);

/** Wait for the script's page hook, then open bsky.app's composer with the editor focused. */
async function openComposer(page: Page) {
  // The hook that rewrites posts goes active once it has seen bsky.app's signed-in requests
  // (src/markdownLinks/pageHook.js).
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.bskyNavMdHook))
    .toBe('active');
  // bsky.app's one-time "who can interact" tip takes the focus from the editor; mark it seen.
  await page.evaluate(() =>
    window.localStorage.setItem('bsky_device\\threadgateNudged', JSON.stringify({ data: true }))
  );
  await page.getByRole('button', { name: 'New Post' }).first().click();
  const editor = page.locator(`${COMPOSER} .ProseMirror`).first();
  await expect(editor).toBeVisible();
  await editor.click();
  await expect(editor).toBeFocused();
  return editor;
}

const editorText = (page: Page) => () =>
  page
    .locator(`${COMPOSER} .ProseMirror`)
    .first()
    .innerText()
    .then((text) => text.replace(/\s+$/, ''));

test('the preview, blocked broken markup, and the rewritten post', async ({ page, fake }) => {
  const editor = await openComposer(page);
  const strip = page.locator('.bsky-nav-md-preview');

  // Broken markup is flagged and blocks sending: nothing reaches the fake.
  await page.keyboard.insertText('[x](https://exa');
  await expect(strip.locator('.bsky-nav-md-reason')).toContainText('missing ")"');
  await page.keyboard.press(SEND);
  await expect(strip.locator('.bsky-nav-md-message')).toBeVisible();
  await expect(page.locator(COMPOSER)).toBeVisible();
  expect(myPosts(fake)).toEqual([]);

  // A valid link: previewed with its text, and posted without the markup, with a link facet.
  await editor.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText('Read [the docs](https://example.com/a) first');
  await expect(strip).toBeVisible();
  await expect(strip.locator('.bsky-nav-md-link')).toHaveText('the docs');
  await page.keyboard.press(SEND);
  await expect(page.locator(COMPOSER)).toHaveCount(0);

  await expect.poll(() => myPosts(fake).length).toBe(1);
  const [post] = myPosts(fake);
  expect(post.text).toBe('Read the docs first');
  const links = (post.facets ?? []).flatMap((f: { features: { uri?: string }[] }) =>
    f.features.map((feature) => feature.uri)
  );
  expect(links).toEqual(['https://example.com/a']);
  // The facet covers the link text.
  const [facet] = post.facets;
  const bytes = new TextEncoder().encode(post.text);
  expect(new TextDecoder().decode(bytes.slice(facet.index.byteStart, facet.index.byteEnd))).toBe(
    'the docs'
  );
});

test('clicking a preview link picks the link card', async ({ page, fake }) => {
  const A = 'https://example.com/a-page';
  const B = 'https://example.org/b-page';
  // cardyb's answers for the two links (no thumbnails, so no image upload).
  fake.world.linkCards.set(A, { title: 'Page A', description: 'The first page.' });
  fake.world.linkCards.set(B, { title: 'Page B', description: 'The second page.' });

  await openComposer(page);
  const strip = page.locator('.bsky-nav-md-preview');
  const link = (name: string) => strip.locator('.bsky-nav-md-link', { hasText: name });
  const text = editorText(page);

  await page.keyboard.insertText(`[a](${A}) [b](${B})`);
  await expect(strip.locator('.bsky-nav-md-link')).toHaveCount(2);

  // Clicking b gives it the card.
  await link('b').click();
  await expect.poll(text).toContain(`![b](${B})`);
  await expect(strip.locator('.bsky-nav-md-card')).toHaveText('Card: example.org');

  // Clicking a moves the card to a; clicking a again removes it.
  await link('a').click();
  await expect.poll(text).toBe(`![a](${A}) [b](${B})`);
  await link('a').click();
  await expect.poll(text).toBe(`[a](${A}) [b](${B})`);

  // Card on a, then post: the post reaching the fake carries a's card.
  await link('a').click();
  await expect.poll(text).toBe(`![a](${A}) [b](${B})`);
  await page.locator(COMPOSER).getByTestId('composerPublishBtn').click();
  await expect(page.locator(COMPOSER)).toHaveCount(0);

  await expect.poll(() => myPosts(fake).length).toBe(1);
  const [post] = myPosts(fake);
  expect(post.text).toBe('a b');
  expect(post.embed).toMatchObject({ type: 'external', uri: A, title: 'Page A' });
});
