// The feed map: a bar of one segment per post, shaded by engagement, with a zoom window around
// the selected post. Clicking a segment jumps to that post.

const MOVE_CAPTION = 'j / k: next / previous post';

// [author, minutes ago, text, likes, reposts, replies]. A few posts draw most of the engagement,
// as in a real feed; most have a handful of likes. Authors are the base world's invented accounts.
export const POSTS = [
  ['pellmill', 25, 'Bread is out. The cinnamon rolls are going fast, so come early.', 214, 38, 17],
  ['sunita', 50, 'Reminder that a queue is just a very patient bug.', 6, 0, 1],
  ['orla', 75, 'The tomato plants have opinions about this weather.', 3, 0, 0],
  [
    'marlowe',
    100,
    'A heron stood in the creek for forty minutes. I stood in the rain for forty minutes.',
    41,
    6,
    4,
  ],
  ['tobias', 130, 'New chain, new noises. Mostly good ones.', 2, 0, 0],
  ['dex', 160, 'Soldering at midnight is a lifestyle, not a mistake.', 8, 1, 2],
  ['lumenpark', 190, 'Story time is moved to the big room today, because of the leak.', 5, 2, 0],
  ['ines', 225, 'Sketched the harbor in pencil. The pencil won.', 487, 112, 31],
  ['wilder', 260, 'Trail report: muddy, quiet, lovely.', 4, 0, 1],
  ['harborradio', 300, 'Field day signup sheet is on the clubhouse door.', 7, 1, 0],
  ['orla', 340, 'Zucchini again. Please take some.', 12, 0, 3],
  ['sunita', 380, 'Wrote a test for the bug I just fixed. Growth.', 2, 0, 0],
  ['marlowe', 430, 'Warbler season starts this week. Notebooks ready.', 63, 9, 5],
  ['dex', 480, 'Oscilloscope says the problem is me.', 9, 0, 2],
  ['pellmill', 540, 'Closed Tuesday. Back Wednesday with rye.', 3, 0, 0],
  ['tobias', 600, 'Fifty kilometers before breakfast and I still want toast.', 17, 2, 1],
  ['ines', 660, 'The October ink challenge is months away and I am already behind.', 5, 0, 0],
  [
    'lumenpark',
    720,
    'New on the shelf: a field guide to local mushrooms. Do not eat the pictures.',
    1,
    0,
    0,
  ],
  ['wilder', 800, 'Knees report: the stairs won.', 4, 0, 0],
  ['harborradio', 900, 'Test transmission, please ignore.', 2, 0, 0],
];

// Conversations under some of the posts above, out of the timeline: [index in POSTS, or
// 'pencil' for the scene's reply "The pencil always wins", replies as for world.addReplies].
// They would raise the reply counts the heat ranks on, so setup() puts the declared counts back.
const CONVERSATIONS = [
  [
    0,
    [
      [
        'sunita',
        2,
        'Please set one cinnamon roll aside for me. I have a standup until 9 and I will be thinking about nothing else.',
      ],
      [
        'pellmill',
        4,
        "We can't hold them, sorry! But the second tray comes out at 9:15, so you might be in luck.",
        1,
      ],
      ['sunita', 6, '9:15. Understood. This meeting is now ending at 9:05.', 2],
      [
        'dex',
        9,
        'Unpopular opinion: the seeded rye is the real star and the cinnamon rolls are a distraction.',
      ],
      [
        'rafferty',
        13,
        'Got the last two from the first tray. Still warm 😋 Any chance of the seeded rolls on weekends?',
      ],
      [
        'lumenpark',
        19,
        'Our front desk would like it known that someone brought in a box this morning and morale is very high. Thank you, @pellmill.test!',
      ],
    ],
  ],
  [1, [['dex', 6, "And a stack is a bug that's in a hurry."]]],
  [
    3,
    [
      ['ines', 5, 'Who gave up first?'],
      ['marlowe', 9, 'I did. It had better rain gear.', 1],
      ['wilder', 16, 'Forty minutes standing in the rain is just a hike with fewer steps.'],
      [
        'juno',
        30,
        "Was this by the reeds below the footbridge? There's been one there every morning this week.",
      ],
    ],
  ],
  [
    5,
    [
      ['sunita', 7, "It's a mistake at 2 a.m. Midnight is fine."],
      ['calder', 15, 'The joints I make after midnight are the ones I redo at noon.'],
    ],
  ],
  [
    7,
    [
      [
        'harborradio',
        4,
        "Did the clubhouse make it into the sketch? We're the shed with the antenna.",
      ],
      ['ines', 8, 'It did. The antenna is the best line in the whole drawing.', 1],
      ['bexley', 15, 'Please post it! We promise to side with you over the pencil.'],
      ['tobias', 26, 'What does it look like when the pencil wins?'],
      ['ines', 31, "Forty boats' worth of rigging and one very smudged hand.", 4],
      ['marlowe', 50, 'Any gulls in it? I\'ll accept "vague gull shapes."'],
    ],
  ],
  [
    'pencil',
    [
      ['ines', 3, "I'd like to see this rulebook."],
      ['orla', 7, "You can't. It's written in pencil.", 1],
      ['dex', 12, 'Same rule applies to solder.'],
    ],
  ],
  [8, [['marlowe', 12, 'Quiet is the best trail condition. Anything singing?']]],
  [
    10,
    [
      ['pellmill', 8, "We'll take six. Zucchini bread on Friday if you do."],
      [
        'rafferty',
        15,
        "I'll take some! My kids won't eat it, but they don't need to know it's in the muffins.",
      ],
      ['tobias', 29, 'I found two on my bike rack this morning. Was that you?'],
      ['orla', 33, 'I can neither confirm nor deny. Check your porch.', 3],
    ],
  ],
  [
    12,
    [
      ['juno', 4, 'Ready since February. First one to hear a yellow buys the coffee?'],
      ['marlowe', 9, 'Deal. Bring your good ears.', 1],
      ['orla', 18, "Mine show up in the hedge. I'll report in."],
      [
        'lumenpark',
        35,
        "The field guides are back on the front display, and we've added a second copy of the one on birdsong.",
      ],
    ],
  ],
  [
    13,
    [
      ['sunita', 6, 'The logs usually say the same about me.'],
      ['harborradio', 14, "Ours says that to everyone. Don't take it personally."],
    ],
  ],
  [15, [['pellmill', 9, 'We have toast. Well, we have bread, and we believe in you.']]],
];

export default {
  id: 'feed-map',
  title: 'Feed map',
  intro: 'A map of the whole feed: where you are, and where the busy posts are',
  chapter: true,
  // The Advanced feed map: heat by engagement, and the zoom window around the selection.
  settings: {
    feedMapStyle: 'Advanced',
    feedMapHeatmap: 'Raw Engagement',
    feedMapZoomEnabled: true,
    feedMapZoom: 7,
    // "Show replies sidecar" is off by default (src/components/ConfigModal.js:419-436). It starts
    // hidden (as after pressing t; ItemHandler.js toggleFixedSidecarPanel), because some of the
    // posts the walk below passes have no replies and would leave the panel empty; t shows it at
    // the end, on a post with replies.
    showReplySidecar: true,
    fixedSidecarVisible: false,
  },
  setup(world) {
    // Replace the base feed with this scene's own posts.
    world.posts.clear();
    world.timeline.length = 0;
    const uris = POSTS.map(([author, minutesAgo, text, likeCount, repostCount, replyCount]) =>
      world.addPost({
        author: `${author}.test`,
        minutesAgo,
        text,
        likeCount,
        repostCount,
        replyCount,
        quoteCount: 0,
      })
    );
    // Some replies and reposts, so the map's icons show a mix. Reply counts are set directly.
    const reply = (author, minutesAgo, text, to, likeCount, replyCount) =>
      world.addPost({
        author: `${author}.test`,
        minutesAgo,
        text,
        replyTo: uris[to],
        likeCount,
        repostCount: 0,
        replyCount,
        quoteCount: 0,
      });
    reply('tobias', 14, 'Save me a cinnamon roll!', 0, 29, 0);
    const pencil = reply('orla', 215, 'The pencil always wins. That is the rule.', 7, 71, 2);
    reply('wilder', 420, 'Sending you a tin of the good pencils.', 12, 3, 0);
    const replyCounts = new Map([...uris.map((uri, i) => [uri, POSTS[i][5]]), [pencil, 2]]);
    for (const [to, replies] of CONVERSATIONS) {
      world.addReplies(to === 'pencil' ? pencil : uris[to], replies);
    }
    // The replies above bumped their parents' counts; put the declared counts back.
    for (const [uri, count] of replyCounts) world.posts.get(uri).replyCount = count;
    world.addRepost({ uri: uris[7], by: 'dex.test', minutesAgo: 120 });
    world.addRepost({ uri: uris[0], by: 'lumenpark.test', minutesAgo: 10 });
    world.addRepost({ uri: uris[12], by: 'sunita.test', minutesAgo: 320 });
  },
  async run({ page, ov }) {
    await page.locator('body.bsky-nav-feed-ready .item-selection-active').waitFor({
      timeout: 30_000,
    });
    await page.waitForTimeout(ov.wait(1000));

    const feedMap = page.locator('#feed-map-position-indicator');
    const zoomMap = page.locator('#feed-map-position-indicator-zoom');
    await feedMap.locator('.feed-map-segment').first().waitFor({ timeout: 10_000 });
    await zoomMap.locator('.feed-map-segment').first().waitFor({ timeout: 10_000 });

    // Waits for the zoom window to be drawn with the heat classes.
    const heatSegments = feedMap.locator('[class*="feed-map-segment-heat-"]');
    if ((await heatSegments.count()) === 0) throw new Error('feed map shows no heat');

    // The map is in the top toolbar (the shared Position setting), so captions stay at the bottom.
    const say = async (text, ms = ov.readTime(text)) => {
      await ov.showAnnotation(page, text, 0);
      if (ms > 0) await page.waitForTimeout(ov.wait(ms));
    };
    const clearSay = () => ov.hideAnnotation(page);

    // The bar shades each post by how its engagement ranks against the rest of the feed
    // (feedMapUtils.js, createHeatLevelFn), five levels from light (less) to dark (more).
    await ov.highlight(page, page.locator('.feed-map-wrapper'), undefined, 0);
    // Position (Top toolbar here) is a shared setting; its other choices are Bottom status bar
    // and Hidden (src/components/ConfigModal.js, feedMapPosition).
    await say('One segment per post, here in the top toolbar (it can also sit at the bottom)');
    // Raw Engagement scores likes + reposts + replies (FeedItemHandler.js,
    // calculateEngagementScore), ranked against the rest of the feed.
    await say(
      'Darker means more likes, replies and reposts (settings: Style Advanced, Heatmap mode)'
    );
    await ov.clearHighlight(page);
    await clearSay();

    // Hovering a segment shows the post, its counts, and its rank in this feed.
    const hottest = feedMap.locator('.feed-map-segment-heat-5').first();
    const box = await hottest.boundingBox();
    if (!box) throw new Error('no top-heat segment to hover');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
    await page.locator('.feed-map-tooltip').waitFor({ state: 'visible', timeout: 5000 });
    await say('Hover a segment: the post, its counts, and how it ranks in this feed');
    await page.mouse.move(640, 300, { steps: 6 });
    await clearSay();

    // The zoom window follows the selection, and the lines connect it to the map.
    await ov.highlight(page, page.locator('.feed-map-zoom-container'), undefined, 0);
    await say('The posts around your selection, with author and age (setting: Enable zoom view)');
    await ov.clearHighlight(page);
    await say(MOVE_CAPTION, 0);
    const position = page.locator('#itemCountStats strong').first();
    const selected = async () => {
      const text = await position.textContent();
      const n = Number.parseInt(text ?? '', 10);
      if (Number.isNaN(n)) throw new Error(`can't read the position indicator: "${text}"`);
      return n;
    };
    // Walk down until the selection nears the edge of the window and the window slides along.
    // The first press may only scroll the post into view, so allow a few extra presses.
    for (let presses = 0; (await selected()) < 9; presses += 1) {
      if (presses >= 14) throw new Error('j pressed 14 times but the selection never reached 9');
      await page.keyboard.press('j');
      await page.waitForTimeout(ov.wait(800));
    }
    await page.waitForTimeout(ov.wait(1200));
    await clearSay();

    // Click a segment of the main map to jump there.
    const before = (await position.textContent()) ?? '';
    // Jump back up to the second-hottest-shade post: near the top of the feed the list redraws
    // straight away (a jump far down leaves bsky.app's list blank for a few seconds).
    const target = feedMap.locator('.feed-map-segment-heat-5').nth(1);
    await say('Click a segment: jump straight to that post', 0);
    await ov.hoverAndClick(page, target);
    await page.waitForFunction(
      (was) => document.querySelector('#itemCountStats strong')?.textContent !== was,
      before,
      { timeout: 5000 }
    );
    await page.mouse.move(640, 300, { steps: 6 });
    await page.waitForTimeout(ov.wait(3500));
    await clearSay();

    // t: the replies sidecar, on the post jumped to (it has replies).
    const sidecar = page.locator('#fixed-sidecar-panel.visible');
    await ov.pressKey(page, 't', 't: show the replies sidecar');
    await sidecar.locator('.sidecar-post').first().waitFor({ timeout: 10_000 });
    await ov.spotlightWith(
      page,
      page.locator('#fixed-sidecar-panel'),
      'The replies to the selected post, beside it (setting: Show replies sidecar; needs an App Password)',
      4000
    );
  },
};
