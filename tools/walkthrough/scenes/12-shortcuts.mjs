// The keyboard shortcuts help: opened with ?, scrolled through its sections, closed with Esc.

export default {
  id: 'shortcuts',
  title: 'Keyboard shortcuts',
  intro: 'Every shortcut is one key away: ? lists them all',
  chapter: true,
  // The shared base is the script's defaults plus the fake login, which is what the help lists.
  setup() {},
  async run({ page, ov }) {
    await page.locator('body.bsky-nav-feed-ready .item-selection-active').waitFor({
      timeout: 30_000,
    });
    await page.waitForTimeout(ov.wait(1000));

    // ? toggles the help (src/handlers/Handler.js:97-99); it is a dialog titled
    // "Keyboard Shortcuts — Feed" on the feed (src/components/ShortcutOverlay.js:255-257).
    // Pressed with Shift held, as a keyboard sends it. A bare '?' from Playwright has the Slash
    // code without Shift, which bsky.app reads as its / shortcut: it focuses its Search box, and
    // focusing an input deactivates the feed handler and removes the toolbar (src/main.js
    // onFocus, setContext('input')). With Shift held, bsky.app leaves it alone.
    await ov.pressKey(page, 'Shift+?', '?: open the keyboard shortcuts help');
    const help = page.locator('.shortcut-overlay');
    await help.waitFor({ state: 'visible', timeout: 5000 });
    const body = help.locator('.shortcut-overlay-body');
    await page.waitForTimeout(ov.wait(800));

    // The sections are the help's own headings (ShortcutOverlay.js SHORTCUTS), so a new one is
    // named here by itself. Only those with a caption of their own below must be there.
    const captions = {
      "What's New (in the status bar)":
        "What's New: replies, notifications and topics in the status bar",
      Navigation: 'Navigation: moving between posts',
      'Post Actions': 'Post Actions: like, repost, reply, and more',
      'Feed Controls': 'Feed Controls: load posts, sort order, hide read',
      'Quick Filters': 'Quick Filters: apply filter rules with Alt+1-9',
    };
    const titles = await help.locator('.shortcut-category-title').allTextContents();
    const missing = [...Object.keys(captions), 'Other'].filter((name) => !titles.includes(name));
    if (missing.length > 0) {
      throw new Error(`help sections missing: ${missing.join(', ')}; it has ${titles.join(', ')}`);
    }

    const names = titles.map((title) => title.replace(/ \(.*\)$/, ''));
    await ov.showAnnotation(page, `Sections: ${names.join(', ')}`, 0);
    await page.waitForTimeout(ov.wait(3500));

    for (const [name, caption] of Object.entries(captions)) {
      // Scroll the list with the wheel so the section's heading reaches the top.
      const target = await body.evaluate((el, section) => {
        const title = [...el.querySelectorAll('.shortcut-category-title')].find(
          (t) => t.textContent === section
        );
        return Math.min(
          title.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 8,
          el.scrollHeight - el.clientHeight
        );
      }, name);
      const from = await body.evaluate((el) => el.scrollTop);
      await body.hover();
      await ov.smoothScroll(page, target - from, 12);
      // Smooth scrolling lags the wheel; wait for the list to stop before captioning it.
      let last = -1;
      for (let i = 0; i < 40; i += 1) {
        const now = await body.evaluate((el) => el.scrollTop);
        if (now === last) break;
        last = now;
        await page.waitForTimeout(150);
        if (i === 39) throw new Error('the shortcuts list never stopped scrolling');
      }
      await ov.showAnnotation(page, caption, 0);
      await page.waitForTimeout(ov.wait(2800));
    }

    await ov.showAnnotation(page, 'Other: includes ? and Esc, which close the help', 0);
    await body.evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }));
    await page.waitForTimeout(ov.wait(3000));

    await ov.pressKey(page, 'Escape', 'Esc: close the help');
    await help.waitFor({ state: 'detached', timeout: 5000 });

    // The feed must be back as it was: nothing focused, the toolbar's feed map drawn and the
    // position indicator filled in. Otherwise the clip would end on a broken toolbar.
    const end = await page.evaluate(() => ({
      focused: document.activeElement?.tagName ?? null,
      stats: document.querySelector('#itemCountStats')?.textContent?.trim() ?? '',
      segments: document.querySelectorAll('#feed-map-position-indicator .feed-map-segment').length,
    }));
    if (end.focused !== 'BODY' || end.stats === '' || end.segments === 0) {
      throw new Error(`the feed did not come back after the help closed: ${JSON.stringify(end)}`);
    }
    await page.waitForTimeout(ov.wait(1000));
  },
};
