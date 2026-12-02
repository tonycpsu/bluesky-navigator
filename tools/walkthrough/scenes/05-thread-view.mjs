// Thread view and reader mode: a reply that is a self-thread, unrolled in the feed with the
// replies sidecar beside it, then `v` (the full-screen post view with its replies) and `V`
// (reader mode: the thread's own posts, numbered).

// The post being answered. It stays out of the timeline; the sidecar shows it under
// "Replying to".
const ASK = 'Help us fill the summer reading shelf. What should be on it?';

// The reply: a self-thread by Sunita, oldest first. Its first post reaches the timeline as a
// repost, so bsky.app shows it on its own, without the post it answers above it. (Shown under
// that post, as the second item of a reply slice, the script hides the reply as it unrolls it:
// ItemHandler.js unrollThread, isRedundant, filters items with a thread offset other than 0 in
// the unrolled item's own slice, which includes the item itself.)
const THREAD = [
  'Three picks for the summer shelf, a short thread.',
  'One: a fat mystery with a map in the front.',
  'Two: a book about how a city works. Water, trash, trains.',
  'Three: a cookbook you can read like a novel.',
];

// Replies from others: [author, minutes ago, text, likes]. To the question:
const ASK_REPLIES = [
  ['orla', 26, 'Anything about seeds. The garden club will borrow them all.', 7],
  ['tobias', 24, 'A bike touring memoir, please. Ideally one where it rains a lot.', 5],
];
// To Sunita's first post, seen in her thread's sidecar:
const THREAD_REPLIES = [
  ['ines', 7, 'Seconding the map in the front. The best books have one.', 11],
  ['dex', 6, 'A city book! Ours had a whole chapter on storm drains.', 6],
];

export default {
  id: 'thread-view',
  title: 'Thread view and reader mode',
  intro: 'Open a thread full screen, or read just its author’s posts in order',
  requiresAppPassword: true,
  chapter: true,
  // Both are off by default (src/components/ConfigModal.js:419-436): "Unroll threads" and
  // "Show replies sidecar". `v` and `V` need no setting (ItemHandler.js handleItemAction).
  settings: { unrollThreads: true, showReplySidecar: true },
  setup(world) {
    const ask = world.addPost({
      author: 'lumenpark.test',
      minutesAgo: 30,
      text: ASK,
      likeCount: 22,
      repostCount: 4,
      quoteCount: 0,
      timeline: false,
    });
    const reply = (to, [author, minutesAgo, text, likeCount]) =>
      world.addPost({
        author: `${author}.test`,
        minutesAgo,
        text,
        replyTo: to,
        likeCount,
        repostCount: 0,
        quoteCount: 0,
        timeline: false,
      });
    ASK_REPLIES.forEach((spec) => reply(ask, spec));
    let parent = ask;
    const thread = THREAD.map((text, i) => {
      parent = world.addPost({
        author: 'sunita.test',
        minutesAgo: 9 - i,
        text,
        replyTo: parent,
        likeCount: [31, 12, 15, 18][i],
        repostCount: [3, 1, 1, 2][i],
        quoteCount: 0,
        timeline: false,
      });
      return parent;
    });
    THREAD_REPLIES.forEach((spec) => reply(thread[0], spec));
    world.addRepost({ uri: thread[0], by: 'harborradio.test', minutesAgo: 4 });
  },
  async run({ page, ov }) {
    // The reposted reply is the first item; the script selects it, finds that Sunita's own
    // replies continue it and unrolls it (ItemHandler.js expandItem, unrollThread).
    const threadItem = page.locator('.item:has(.unrolled-replies)').first();
    await page
      .locator('body.bsky-nav-feed-ready .unrolled-reply')
      .nth(THREAD.length - 2)
      .waitFor({ timeout: 30_000 });
    // The fixed replies panel fills in once the thread is fetched: "Replying to", then replies.
    const sidecar = page.locator('#fixed-sidecar-panel.visible');
    await sidecar.locator('.sidecar-post').nth(THREAD_REPLIES.length).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(ov.wait(1000));

    await ov.spotlightWith(
      page,
      threadItem,
      'A reply that continues in more posts is unrolled in the feed (setting: Unroll threads)',
      4000,
      { scrim: false }
    );
    await ov.spotlightWith(
      page,
      page.locator('#fixed-sidecar-panel'),
      'The post it answers, then the replies to it (setting: Show replies sidecar)',
      4000
    );

    // v: the selected post full screen, with its replies beside it.
    const modal = page.locator('.post-view-modal.post-view-modal-thread');
    await ov.pressKey(page, 'v', 'v: thread view, the thread and its replies side by side');
    await modal.locator('.post-view-modal-sidecar .sidecar-post').first().waitFor({
      timeout: 10_000,
    });
    await ov.pressKey(page, 'j', 'j / k: step through the thread');
    await ov.pressKey(page, 'j', 'j / k: step through the thread');
    await ov.pressKey(page, 'ArrowRight', '→: over to the replies pane');
    await ov.pressKey(page, 'j', 'j / k: step through the replies');
    await ov.pressKey(page, 'Escape', 'Esc: close');
    await modal.waitFor({ state: 'detached', timeout: 5000 });

    // V: reader mode, the thread author's posts only, numbered (ItemHandler.js
    // showReaderModeModal, buildReaderContent).
    const reader = page.locator('.post-view-modal.post-view-modal-reader');
    await ov.pressKey(page, 'V', "V: reader mode, just the thread's own posts, numbered");
    await reader
      .locator('.reader-mode-post')
      .nth(THREAD.length - 1)
      .waitFor({ timeout: 10_000 });
    await page.waitForTimeout(ov.wait(2000));
    await ov.pressKey(page, 'Escape', 'Esc: close');
    await reader.waitFor({ state: 'detached', timeout: 5000 });
    await page.waitForTimeout(ov.wait(1000));
  },
};
