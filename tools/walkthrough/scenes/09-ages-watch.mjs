// Timestamp ages and watched threads: post times colored by age, then watching a thread with
// w, a jump of the page's clock past the script's check interval, and the new-reply indicators
// the script's own polling puts up.

import { WALKTHROUGH_NOW } from '../../fake-bluesky/world/world.mjs';

const NOW_MS = Date.parse(WALKTHROUGH_NOW);
const MINUTE = 60_000;
const DAY_MINUTES = 1440;

// Where the page's clock lands after the jump: past the first scheduled check of watched
// threads (every 3 minutes by default; src/watch/WatchPoller.js DEFAULT_INTERVAL_MS, and the
// "Check watched threads every (minutes)" setting, default 3, src/components/ConfigModal.js).
const AFTER_JUMP_MS = NOW_MS + 4 * MINUTE;
// The new reply is written between the watch and the check: after the scene's start, before
// the new "now", and far enough from both that its relative time ("1m") is stable.
const NEW_REPLY_AT = new Date(NOW_MS + 2.5 * MINUTE).toISOString();

const WATCHED_TEXT =
  'Our used book sale is on Saturday. Which section should get the tables by the front door?';
const NEW_REPLY_TEXT = 'Picture books up front, so the kids pull their grown-ups in.';

// Conversations under the two older posts (as for world.addReplies), out of the timeline.
const LONG_TRAIL_REPLIES = [
  ['marlowe', 40, 'A confident marmot is the best kind. Did it want your lunch?'],
  ['wilder', 95, 'It wanted my lunch, my map and, I think, my boots.', 1],
  ['tobias', 180, '23 km on day one! Pace yourself. There are a lot of days.'],
  ['juno', 1440, 'Following along from the couch. More marmot updates, please.'],
];
const QUOTE_REPLIES = [
  ['calder', 3, 'Did you check the monthly job?'],
  ['sunita', 6, 'It ran this morning. It passed. This has made things worse.', 1],
  ['dex', 10, 'Have you tried breaking something on purpose, just to relax?'],
  ['tobias', 14, 'This is how I feel for the whole first week after a tune-up.'],
];

export default {
  id: 'ages-watch',
  title: 'Timestamp ages and watched threads',
  intro: 'See at a glance how old posts are, and hear about new replies',
  chapter: true,
  // "Highlight timestamp age" is off by default (src/components/ConfigModal.js:63-66). "Watch
  // threads" is on by default (ConfigModal.js:358-361).
  settings: { timestampAgeHighlight: true },
  setup(world) {
    // The thread to watch, at the top of the feed, with two replies already.
    const watched = world.addPost({
      author: 'lumenpark.test',
      minutesAgo: 4,
      text: WATCHED_TEXT,
      likeCount: 9,
      repostCount: 1,
      quoteCount: 0,
    });
    world.addPost({
      author: 'orla.test',
      minutesAgo: 3,
      text: 'Cookbooks. People linger over cookbooks.',
      replyTo: watched,
      likeCount: 4,
      repostCount: 0,
      quoteCount: 0,
      timeline: false,
    });
    world.addPost({
      author: 'dex.test',
      minutesAgo: 2,
      text: 'Anything with a repair manual in it.',
      replyTo: watched,
      likeCount: 2,
      repostCount: 0,
      quoteCount: 0,
      timeline: false,
    });
    // Older posts near the top, so the first screen shows a range of ages: a repost of a post
    // from nine days ago (past the default one-week period), and a quote of a day-and-a-half-old
    // post from the base feed.
    const longTrail = world.addPost({
      author: 'wilder.test',
      minutesAgo: 9 * DAY_MINUTES + 200,
      text: 'Day one on the long trail: 23 km, two river crossings, and a very confident marmot.',
      likeCount: 44,
      repostCount: 6,
      quoteCount: 0,
      timeline: false,
    });
    world.addReplies(longTrail, LONG_TRAIL_REPLIES);
    world.addRepost({ uri: longTrail, by: 'marlowe.test', minutesAgo: 12 });
    const migration = [...world.posts.values()].find((p) =>
      p.text.startsWith('Finished the migration.')
    );
    const stillSuspicious = world.addPost({
      author: 'sunita.test',
      minutesAgo: 20,
      text: 'A day and a half later, still nothing broken. Still suspicious.',
      embed: { type: 'quote', uri: migration.uri },
      likeCount: 17,
      repostCount: 2,
      quoteCount: 0,
    });
    world.addReplies(stillSuspicious, QUOTE_REPLIES);
  },
  async run({ page, world, clock, ov }) {
    await page.locator('body.bsky-nav-feed-ready .item-selection-active').waitFor({
      timeout: 30_000,
    });
    // The script tags each post time with its age level (src/timestampAge.js,
    // tagTimestampAge); the pill is level 5, at or past the period.
    const items = page.locator('.item');
    const watchedItem = items.filter({ hasText: WATCHED_TEXT.slice(0, 40) }).first();
    const freshTime = watchedItem.locator('[data-bsky-nav-age-level="0"]').first();
    const quotedTime = items
      .filter({ hasText: 'A day and a half later' })
      .locator('[data-bsky-nav-age-level="3"]')
      .first();
    const oldTime = items.locator('[data-bsky-nav-age-level="5"]').first();
    for (const [locator, what] of [
      [freshTime, 'a fresh time on the watched post'],
      [quotedTime, 'a day-and-a-half-old time on the quoted post'],
      [oldTime, 'an old (pill) time on the repost'],
    ]) {
      await locator.waitFor({ timeout: 10_000 }).catch(() => {
        throw new Error(`no ${what}`);
      });
    }
    await page.waitForTimeout(ov.wait(1000));

    // --- Timestamp ages. Off by default, so the caption names the setting by its label.
    // No scrim: the times' own colors are the point.
    const AGE_CAPTION =
      'New posts’ times stand out, fading to gray with age (setting: Highlight timestamp age)';
    await ov.showAnnotation(page, AGE_CAPTION, 0);
    await ov.highlight(page, freshTime, undefined, 2200, { scrim: false });
    await ov.highlight(page, quotedTime, undefined, 2200, { scrim: false });
    await ov.clearHighlight(page);
    await ov.spotlightWith(
      page,
      oldTime,
      'Older than the “Old after” period (1 week by default): a pill',
      3000,
      { scrim: false }
    );

    // --- Watch the thread. The selection starts on the first post, the one to watch.
    const bell = watchedItem.locator('.bsky-nav-watch-btn');
    await bell.waitFor({ timeout: 10_000 });
    await ov.pressKey(page, 'w', 'w: watch the thread for new replies (or click its bell)');
    await watchedItem.locator('.bsky-nav-watch-btn-watched').waitFor({ timeout: 5000 });
    await ov.spotlightWith(page, bell, 'The filled bell: this thread is watched', 2500, {
      scrim: false,
    });

    // --- A few minutes pass. Someone replies, then the page's clock jumps past the script's
    // next check of watched threads. The script's own poller finds the reply.
    await ov.showAnnotation(page, 'A few minutes later…', 0);
    await page.waitForTimeout(ov.wait(1200));
    const watchedUri = [...world.posts.values()].find((p) => p.text === WATCHED_TEXT).uri;
    world.addPost({
      author: 'ines.test',
      createdAt: NEW_REPLY_AT,
      text: NEW_REPLY_TEXT,
      replyTo: watchedUri,
      likeCount: 0,
      repostCount: 0,
      quoteCount: 0,
      timeline: false,
    });
    // Jump to a fixed instant (not by a fixed amount), so everything timed after the jump is
    // the same on every run, however long the scene took to get here.
    // The poller's first round ran when the script started (just after NOW) and its next is
    // 3 minutes after that, so landing at NOW + 4 minutes passes it while the scene is under a
    // minute old. fastForward fires each due timer once (Playwright's clock).
    const pageNow = await page.evaluate(() => Date.now());
    if (pageNow - NOW_MS > MINUTE) {
      throw new Error(`the scene took ${(pageNow - NOW_MS) / 1000} s to reach the jump`);
    }
    await clock.fastForward(AFTER_JUMP_MS - pageNow);

    const toast = page.locator('.bsky-nav-toast.visible[data-toast-kind="watch"]');
    const bellCount = watchedItem.locator('.bsky-nav-watch-count:not([hidden])');
    const navBadge = page.locator('.bsky-nav-watch-nav-badge:not([hidden])').first();
    for (const [locator, what] of [
      [toast, 'the watch toast'],
      [bellCount, 'the count on the bell'],
      [navBadge, 'the badge on Notifications'],
    ]) {
      await locator.waitFor({ timeout: 10_000 }).catch(() => {
        throw new Error(`after the jump, ${what} never appeared`);
      });
    }
    await page.waitForTimeout(ov.wait(800));
    await ov.hideAnnotation(page);
    // The toast goes away on its own after 5 seconds (default "Duration"), so it comes first.
    await ov.spotlightWith(
      page,
      toast,
      'A new reply: watched threads are checked every 3 minutes (needs an App Password)',
      3000,
      { scrim: false }
    );
    await ov.spotlightWith(page, bellCount, 'The bell counts the new replies', 2500, {
      scrim: false,
    });
    await ov.spotlightWith(page, navBadge, 'So does the Notifications icon', 2500, {
      scrim: false,
    });
    await page.waitForTimeout(ov.wait(600));
  },
};
