/**
 * Markdown links tests for Bluesky Navigator
 *
 * Types [text](url) in the composer and checks the preview, blocking and the rewritten
 * applyWrites body. Every write request is aborted before any typing, so nothing is posted.
 */

import { test, expect } from '../fixtures/index.js';
import type { Page } from '@playwright/test';

const WRITE_PATTERN = /com\.atproto\.repo\.(applyWrites|createRecord)|app\.bsky\.draft\./;

async function blockWrites(page: Page, applyWritesBodies: string[]): Promise<void> {
  await page.route(WRITE_PATTERN, async (route) => {
    const request = route.request();
    if (request.url().includes('com.atproto.repo.applyWrites')) {
      applyWritesBodies.push(request.postData() ?? '');
    }
    await route.abort();
  });
}

async function closeComposer(page: Page): Promise<void> {
  const dialog = page.locator('[role=dialog]').filter({
    has: page.locator('[data-testid=composePostView]'),
  });
  if ((await dialog.count()) === 0) return;
  await dialog.getByRole('button', { name: 'Cancel' }).first().click();
  // "Save draft?" prompt: discard, never save.
  const discard = page.getByRole('button', { name: /discard/i }).first();
  if (await discard.isVisible({ timeout: 2000 }).catch(() => false)) {
    await discard.click();
  }
}

test.describe('Markdown links', () => {
  test('preview, blocking and rewritten request', async ({ authenticatedPage: page }) => {
    test.slow();
    const bodies: string[] = [];
    await blockWrites(page, bodies);

    try {
      await page.locator('button[aria-label="Compose new post"]').first().click();
      const composer = page.locator('[data-testid=composePostView]');
      await expect(composer).toBeVisible({ timeout: 10000 });
      const editor = composer.locator('.ProseMirror').first();
      const strip = page.locator('.bsky-nav-md-preview');
      const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

      // Preview of a valid link
      await editor.click();
      await page.keyboard.type('[the docs](https://example.com/a)');
      await expect(strip).toBeVisible();
      await expect(strip.locator('.bsky-nav-md-link')).toHaveText('the docs');

      // Hook status becomes active once bsky.app's authenticated requests are seen
      await expect
        .poll(() => page.evaluate(() => document.documentElement.dataset.bskyNavMdHook), {
          timeout: 20000,
        })
        .toBe('active');

      // A valid post: aborted applyWrites body has no markup and a link facet
      await page.keyboard.press(`${modifier}+Enter`);
      await expect.poll(() => bodies.length, { timeout: 10000 }).toBeGreaterThan(0);
      const body = JSON.parse(bodies[0]);
      const record = body.writes[0].value;
      expect(record.text).toContain('the docs');
      expect(record.text).not.toContain('](');
      expect(record.text).not.toContain('https://example.com/a');
      const uris = (record.facets ?? []).flatMap((f: { features: { uri?: string }[] }) =>
        f.features.map((feature) => feature.uri)
      );
      expect(uris).toContain('https://example.com/a');

      // Broken markup is flagged and blocks sending
      const before = bodies.length;
      await editor.click();
      await page.keyboard.press(`${modifier}+a`);
      await page.keyboard.press('Backspace');
      await page.keyboard.type('[x](https://exa');
      await expect(strip.locator('.bsky-nav-md-reason')).toContainText('missing ")"');
      await page.keyboard.press(`${modifier}+Enter`);
      await expect(strip.locator('.bsky-nav-md-message')).toBeVisible();
      await page.waitForTimeout(1000);
      expect(bodies.length).toBe(before);
    } finally {
      await closeComposer(page);
    }
  });
});
