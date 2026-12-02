// Threads: a self-thread unrolled inside its first post and stepped through with j / k, then
// the replies sidecar beside it, → into the replies, drilling into a reply's own replies, and
// ← back out.

// The self-thread, oldest first. All four posts are in the home timeline (the author is
// followed), so bsky.app shows the first post with the latest one, and the script folds the
// later posts into the first (src/handlers/ItemHandler.js, loadItems "Normal case: root post is
// visible").
const THREAD = [
  "Saturday's bird count along the creek: 41 species in four hours. A short thread on the highlights.",
  'The surprise of the day: a pair of green herons nesting under the footbridge. First record there in years.',
  'Warblers were thin. Two yellow, one common yellowthroat, and a lot of hopeful listening.',
  'Thanks to everyone who came out at 6 a.m. The full list goes to the county survey this week. Next count is in September.',
];

// Replies to the first post from other accounts: [author, minutes ago, text, likes].
const REPLIES = [
  ['orla', 17, 'Forty-one! The creek is having a good year.', 12],
  ['ines', 16, 'Green herons under the footbridge? Did anyone get a photo?', 31],
  ['tobias', 15, 'I rode past at seven and wondered why there were so many binoculars.', 8],
  [
    'lumenpark',
    14,
    'We have the county field guides on hold for anyone who wants to join in September.',
    15,
  ],
  ['wilder', 12, 'The yellowthroat counts double. Those are hard to see.', 6],
  ['harborradio', 10, 'Happy to run radios for the September count if you split up again.', 4],
];

// Replies to the reply at REPLIES[DRILL]: [author, minutes ago, text, likes].
const DRILL = 1;
const DRILL_REPLIES = [
  ['marlowe', 13, 'Only blurry ones. Herons do not hold still for amateurs.', 9],
  ['wilder', 11, 'I will bring the long lens next time.', 5],
];

const MOVE_CAPTION = 'j / k: next / previous post';
const REPLY_CAPTION = 'j / k: next / previous reply';

export default {
  id: 'threads',
  title: 'Threads',
  intro: 'Read a self-thread as one post, then step into its replies',
  requiresAppPassword: true,
  chapter: true,
  // All three are off by default (src/components/ConfigModal.js:419-436): "Unroll threads",
  // "Unrolled post selection" (j / k step through the posts of an unrolled thread;
  // ItemHandler.js handleMovementKey) and "Show replies sidecar".
  settings: { unrollThreads: true, unrolledPostSelection: true, showReplySidecar: true },
  setup(world) {
    let parent;
    const thread = THREAD.map((text, i) => {
      parent = world.addPost({
        author: 'marlowe.test',
        minutesAgo: 22 - i,
        text,
        replyTo: parent,
        likeCount: [58, 21, 14, 17][i],
        repostCount: [9, 2, 1, 1][i],
        quoteCount: 0,
      });
      return parent;
    });
    // Replies from others stay out of the home timeline: they are seen in the sidecar.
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
    const replies = REPLIES.map((spec) => reply(thread[0], spec));
    DRILL_REPLIES.forEach((spec) => reply(replies[DRILL], spec));
  },
  async run({ page, ov }) {
    // The script reveals the feed, selects the first item and, with the thread unrolled and
    // "Unrolled post selection" on, focuses its first post (ItemHandler.js, unrollThread).
    await page.locator('body.bsky-nav-feed-ready .unrolled-reply').first().waitFor({
      timeout: 30_000,
    });
    // The position indicator shows the focused thread post after the item: "1.2/22" is post 2
    // of the thread in item 1 (ItemHandler.js, updateInfoIndicator).
    const positionText = async () => (await page.locator('#itemCountStats').textContent()) ?? '';
    const threadPost = async () => {
      const match = /^\s*\d+\.(\d+)\//.exec(await positionText());
      return match ? Number(match[1]) : null;
    };
    await page.waitForFunction(
      () => /^\s*1\.1\//.test(document.querySelector('#itemCountStats')?.textContent ?? ''),
      null,
      { timeout: 10_000 }
    );
    // The fixed replies panel fills in once the thread is fetched.
    const sidecar = page.locator('#fixed-sidecar-panel.visible');
    await sidecar
      .locator('.sidecar-post')
      .nth(REPLIES.length - 1)
      .waitFor({ timeout: 10_000 });
    await page.waitForTimeout(ov.wait(1000));

    // Presses `key` until thread post `target` is focused. Bounded: a press that only scrolls
    // inside the thread is allowed, a stuck selection fails the scene.
    const stepTo = async (key, target) => {
      for (let presses = 0; (await threadPost()) !== target; presses += 1) {
        if (presses >= 8) {
          throw new Error(`${key} pressed 8 times but the thread shows ${await positionText()}`);
        }
        const before = await positionText();
        await page.keyboard.press(key);
        await page
          .waitForFunction(
            (was) => document.querySelector('#itemCountStats')?.textContent !== was,
            before,
            { timeout: 1500 }
          )
          .catch(() => {});
        await page.waitForTimeout(ov.wait(700));
      }
    };

    // The thread's later posts are folded into the first one, each numbered. Unrolling, stepping
    // through thread posts and the sidecar are all off by default, so each caption names its
    // setting by the label in the settings window (src/components/ConfigModal.js:419-436).
    await ov.spotlightWith(
      page,
      page.locator('.item:has(.unrolled-replies)').first(),
      'A self-thread shows as one post, numbered 1/4 to 4/4 (setting: Unroll threads)',
      4500,
      { scrim: false }
    );

    await ov.showAnnotation(
      page,
      `${MOVE_CAPTION} in the thread (setting: Unrolled post selection)`,
      0
    );
    await stepTo('j', 4);
    // Hold on the last post so 4/4 is seen focused.
    await page.waitForTimeout(ov.wait(1800));
    await stepTo('k', 1);
    await page.waitForTimeout(ov.wait(800));
    await ov.hideAnnotation(page);

    // The sidecar lists the replies to the selected post, minus the thread's own posts.
    await ov.spotlightWith(
      page,
      page.locator('#fixed-sidecar-panel'),
      'The replies to the selected post, beside it (setting: Show replies sidecar)',
      4000
    );

    // Focus moves into the sidecar; j / k then move between replies.
    const focusedReply = page.locator('#fixed-sidecar-panel .sidecar-post.reply-selection-active');
    await ov.pressKey(page, 'ArrowRight', '→: move into the replies');
    await focusedReply.waitFor({ timeout: 5000 });
    await ov.pressKey(page, 'j', REPLY_CAPTION);
    // The reply with replies of its own carries a › after its reply count.
    await page
      .locator('#fixed-sidecar-panel .sidecar-post.reply-selection-active[data-has-replies="true"]')
      .waitFor({ timeout: 5000 })
      .catch(() => {
        throw new Error('j did not focus the reply that has replies');
      });

    // → on a reply with replies shows them, under a breadcrumb.
    const breadcrumb = page.locator('#fixed-sidecar-panel .sidecar-breadcrumb');
    await ov.pressKey(page, 'ArrowRight', '→ on a reply with replies: show its replies');
    await breadcrumb.waitFor({ timeout: 5000 });
    await page.waitForTimeout(ov.wait(1500));

    // ← goes back up a level, then out of the sidecar to the post.
    await ov.pressKey(page, 'ArrowLeft', '←: back up a level');
    await breadcrumb.waitFor({ state: 'detached', timeout: 5000 });
    await ov.pressKey(page, 'ArrowLeft', '←: back to the post');
    await focusedReply.waitFor({ state: 'detached', timeout: 5000 });
    await page.waitForTimeout(ov.wait(1500));
  },
};
