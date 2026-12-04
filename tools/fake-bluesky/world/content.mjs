// The base world's invented conversations: four more accounts, replies under the base feed's
// posts, and more posts (quotes, links, hashtags, a self-thread). Approved text; every name,
// place and link is invented (example.com is reserved for examples).
//
// A reply is [author, minutes after the post it is listed under, text, reply number]: the
// minutes count from that post even for a nested reply, and the optional last item is the
// 1-based number of the reply it answers in the same list (none: it answers the post).

export const MORE_ACCOUNTS = [
  {
    handle: 'juno.test',
    displayName: 'Juno Abara',
    description: 'early riser, bird counter, snack carrier',
  },
  {
    handle: 'rafferty.test',
    displayName: 'Rafferty Oyelaran',
    description: 'dad of two, always hungry',
  },
  {
    handle: 'bexley.test',
    displayName: 'Bexley Tran',
    description: 'Knits on the bus. Regularly misses her stop.',
  },
  {
    handle: 'calder.test',
    displayName: 'Calder Yoon',
    description: 'New to ham radio, old to servers. Call sign pending.',
  },
];

/** Replies under the base feed's posts, by [author, start of the post's text]. */
export const BASE_REPLIES = [
  {
    to: ['pellmill', 'Third loaf of the day is out of'],
    replies: [
      [
        'rafferty',
        2,
        'That crumb! I can practically smell this photo. Are there any left, or did I just torture myself?',
      ],
      [
        'pellmill',
        5,
        'Eight on the shelf as of right now. No promises past the next half hour.',
        1,
      ],
      ['rafferty', 9, 'Shoes on. Kids in the car. Going.', 2],
      [
        'ines',
        12,
        'I would like to draw this loaf, but I would have to not eat it first, which is a problem.',
      ],
      ['sunita', 17, '4 a.m. is a time I only ever see from the other side. Respect.'],
      ['tobias', 21, 'Reposted this and immediately regretted telling people.'],
      [
        'dex',
        24,
        "What's the hydration on this one? Asking as someone whose loaves come out as doorstops.",
      ],
      [
        'pellmill',
        30,
        "78%, and a long cold rest overnight. Bring a doorstop in sometime and we'll diagnose it.",
        7,
      ],
    ],
  },
  {
    to: ['sunita', 'Hot take: most retry logic is a bug'],
    replies: [
      [
        'dex',
        4,
        'Counterpoint: turning it off and on again is a retry, and it has never once let me down.',
      ],
      [
        'sunita',
        9,
        'Turning it off and on again is idempotent. You have accidentally agreed with me.',
        1,
      ],
      ['dex', 12, 'Unbelievable.', 2],
      [
        'bexley',
        15,
        "I understood about four words of this and I still feel like I've been told off.",
      ],
      [
        'harborradio',
        22,
        'We retry by saying the call sign again, slower and louder. Works about half the time.',
      ],
      [
        'calder',
        31,
        "Mild disagreement: sometimes you inherit the thing and can't make it idempotent this quarter. A careful retry with a cap beats nothing.",
      ],
      ['sunita', 38, 'Fair. "With a cap" is doing the heavy lifting there, but fair.', 6],
    ],
  },
  {
    to: ['orla', 'First ripe tomato of the season. I am'],
    replies: [
      ['marlowe', 6, 'Not asking. Just noting that I know where the garden is.'],
      ['pellmill', 15, 'We would trade a whole loaf for it. Just putting that on the table.'],
      [
        'orla',
        21,
        'A loaf for one cherry tomato is a terrible deal for you. I accept, but next week, when there are two.',
        2,
      ],
      ['wilder', 33, 'The green one next to it looks nervous.'],
      [
        'rafferty',
        47,
        "My kids planted tomatoes in April and ask me every single morning if they're ready. How long did yours take from the first flowers?",
      ],
      [
        'orla',
        55,
        'About six weeks. Tell them the plant can hear them asking and it slows things down.',
        5,
      ],
      [
        'lumenpark',
        70,
        "Congratulations! The seed library's tomato packets all went out in March, so we expect many more of these posts. 🍅",
      ],
    ],
  },
  {
    to: ['tobias', 'You have to at least tell us the'],
    replies: [['wilder', 2, 'Seconded. Some of us need to know what to be jealous of.']],
  },
  {
    to: ['orla', 'Sungold. Everything else this year is still green.'],
    replies: [
      [
        'tobias',
        3,
        "Good choice. I had one off a friend's plant last year and it was basically candy.",
      ],
      ['juno', 10, 'Sungolds split the second it rains, though. Pick it today.'],
      ['orla', 14, 'Already eaten. It lasted about four minutes after the photo.', 2],
    ],
  },
  {
    to: ['tobias', 'Replaced a chain that looked fine and rode'],
    replies: [
      ['dex', 5, '"Looks fine" is also how I describe every solder joint right before it fails.'],
      [
        'wilder',
        11,
        "How do you tell when it's worn if it looks fine? Mine has about three years on it and now I'm nervous.",
      ],
      [
        'tobias',
        16,
        "A chain checker costs about as much as a coffee. Or bring it by on Saturday and I'll measure it. Three years is... a lot.",
        2,
      ],
      ['wilder', 20, "I'll bring it by. Please be kind.", 3],
      ['sunita', 29, 'This is the same lesson as "the tests pass."'],
      [
        'bexley',
        44,
        'Mine snapped halfway up the hill by the library before I replaced it, so you are already ahead of me.',
      ],
    ],
  },
  {
    to: ['marlowe', 'Kestrel hovering over the soccer field again this'],
    replies: [
      [
        'juno',
        4,
        'Sixteen! My best is eleven and I may have blinked. Was the wind out of the west?',
      ],
      [
        'marlowe',
        9,
        "Light westerly, yes. It faces into it and just hangs there like it's on a string.",
        1,
      ],
      [
        'tobias',
        15,
        "I can't go sixteen seconds without checking my phone, and this bird is out there doing that.",
      ],
      [
        'ines',
        22,
        "Does it come at the same time every day? I'd like to try drawing it. Hovering is the only pose a bird has ever held for me.",
      ],
      [
        'marlowe',
        27,
        'Most mornings between 7 and 8, over the far goal. Bring a folding stool.',
        4,
      ],
      ['ines', 30, "Tomorrow, then. I'll bring coffee for two.", 5],
      [
        'harborradio',
        41,
        "Our antenna mast gets a kestrel most evenings. We've decided it's a member. Dues are waived.",
      ],
    ],
  },
  {
    to: ['marlowe', 'Counting wingbeats between pauses is oddly relaxing. Highly'],
    replies: [
      [
        'sunita',
        6,
        'Tried this with the pigeons outside the office window. Lost count at 200 and missed a meeting. Would recommend.',
      ],
      ['wilder', 12, 'I count steps between rests on the way up. Same idea, less graceful.'],
      ['bexley', 19, 'I count stitches. Monday people, all of us. #mondaymorning'],
      ['marlowe', 24, 'Stitches hold still, at least. You have the easier bird.', 3],
    ],
  },
  {
    to: ['wilder', 'Summit at sunrise. The knees filed a complaint'],
    replies: [
      ['tobias', 5, 'What time did you have to leave to make sunrise?'],
      ['wilder', 11, 'Boots on at 3:40. I do not recommend 3:40 as a time.', 1],
      [
        'pellmill',
        14,
        '3:40 is a lovely time. The streets are empty and nobody asks you anything.',
        2,
      ],
      ['ines', 19, "That low cloud in the valley! Saving this to paint, if you don't mind."],
      ['wilder', 23, 'Go ahead. I have the full-size one if you want it.', 4],
      [
        'marlowe',
        35,
        'Hear anything up there at first light? The ridge should have thrushes by now.',
      ],
      ['rafferty', 52, '"Worth the paperwork" 😂 My knees send their regards to your knees.'],
      [
        'juno',
        64,
        "Sunrise from a summit is the one thing that beats sunrise from the creek. I'll allow it.",
      ],
    ],
  },
  {
    to: ['harborradio', 'Field day schedule is up: 40 meters from'],
    replies: [
      [
        'calder',
        8,
        "First field day for me. Is it OK to come and just listen if my license hasn't arrived yet?",
      ],
      [
        'harborradio',
        13,
        'Absolutely. You can operate too, with one of us sitting beside you. Come at 9 and ask for the person holding the clipboard.',
        1,
      ],
      ['calder', 16, "I'll be there. Slightly terrified. Thank you!", 2],
      [
        'dex',
        25,
        'Bringing the portable rig I built over the winter. It has not been tested outdoors, or really at all. #fieldday',
      ],
      [
        'tobias',
        37,
        "I don't know what 40 meters means, but I know what sandwiches means. Can non-members come?",
      ],
      [
        'harborradio',
        45,
        "Everyone's welcome. 40 meters is the band we'll be on, not the length of the sandwich line. Usually.",
        5,
      ],
      ['pellmill', 58, 'Rolls for the sandwiches are on us. How many people are you expecting?'],
      ['harborradio', 66, "You're the best. About thirty, forty if the weather holds.", 7],
    ],
  },
  {
    to: ['dex', 'Reflowed a board with a toaster oven and'],
    replies: [
      ['sunita', 7, '"A thermometer I do not fully trust" is how every monitoring system starts.'],
      [
        'calder',
        13,
        "What profile did you run? I've been wanting to try this, but I only have the one toaster and I also need it for toast.",
      ],
      [
        'dex',
        18,
        'Warm it up slowly, hold for a minute and a half, full blast until the paste goes shiny, then crack the door. Very scientific. Get a second toaster. You do not want to share.',
        2,
      ],
      [
        'harborradio',
        26,
        'Bring it to field day. We have a member who will have opinions about that thermometer.',
      ],
      [
        'rafferty',
        48,
        'Wait, is this a toaster that people also make food in? Asking before I accept any snacks at your place.',
      ],
      [
        'dex',
        53,
        'Separate toaster. It lives in the garage and has a label on it. The label says NO.',
        5,
      ],
    ],
  },
  {
    to: ['ines', 'Is the toaster oven now a lab instrument?'],
    replies: [['tobias', 4, "It needs a calibration sticker or it doesn't count."]],
  },
  {
    to: ['dex', 'It has been promoted. Salary negotiations pending.'],
    replies: [
      ['ines', 3, "I'll draw its staff portrait."],
      ['sunita', 9, 'Careful. Next the soldering iron will want a title.'],
      ['dex', 12, 'The soldering iron is already Senior Iron. It has been here the longest.', 2],
    ],
  },
  {
    to: ['ines', 'Day four of drawing the same teapot. It'],
    replies: [
      ['orla', 5, 'It resembles a teapot very much. Day one must have been something.'],
      ['ines', 9, 'Day one resembled a potato with a handle.', 1],
      ['bexley', 14, 'The spout is so good. Spouts are the hard part of everything.'],
      [
        'dex',
        21,
        "Why the same teapot four days running? Honest question from someone who can't draw a straight line with a ruler.",
      ],
      [
        'ines',
        28,
        'By day four you stop drawing "a teapot" and start drawing this one. That\'s the whole trick, really.',
        4,
      ],
      ['dex', 33, "Huh. That's also how debugging works.", 5],
      [
        'lumenpark',
        50,
        "We'd happily hang days one through seven in the reading room, if you're willing to show day one.",
      ],
    ],
  },
  {
    to: ['lumenpark', 'Story time moves to the garden room this'],
    replies: [
      [
        'rafferty',
        6,
        'Noted. Is the garden room the one with the big windows, past the magazines?',
      ],
      ['lumenpark', 10, "That's the one. Follow the paper footprints taped to the floor.", 1],
      [
        'rafferty',
        13,
        "The footprints will add twenty minutes to our trip and I wouldn't have it any other way.",
        2,
      ],
      ['orla', 19, 'The garden room is the best room. You may not want to move back.'],
      ['wilder', 34, 'What happened to the ceiling?'],
      [
        'lumenpark',
        41,
        'A small leak over the picture books. No books were harmed. One beanbag did not make it.',
        5,
      ],
      ['ines', 45, 'A moment of silence for the beanbag.', 6],
    ],
  },
  {
    to: ['sunita', 'If your dashboard has twelve red tiles and'],
    replies: [
      [
        'calder',
        5,
        'We had a tile that was red for two years. Someone finally fixed it and three people asked what was wrong with the dashboard.',
      ],
      ['sunita', 11, "This is the most believable thing I've read all week.", 1],
      ['dex', 18, 'My car has had a warning light on since March, so I feel seen.'],
      ['tobias', 22, 'Dex. Please get that looked at.', 3],
      [
        'harborradio',
        36,
        'Twelve red lights is also what our clubhouse coffee maker looks like, and it still makes coffee. Sort of.',
      ],
    ],
  },
  {
    to: ['pellmill', 'Rye is back on the Thursday list. Come'],
    replies: [
      ['dex', 3, 'Finally. The seeded one?'],
      ['pellmill', 8, 'Seeded and plain, both. We heard you the first six times.', 1],
      ['juno', 14, "How early is early? I'm up at 5 anyway."],
      [
        'pellmill',
        19,
        "Doors at 7. If you're there at 5 you can watch through the window, but it gets awkward for everyone.",
        3,
      ],
      [
        'marlowe',
        33,
        "Rye and a thermos is the correct bird count lunch. Putting in a standing order, if that's a thing.",
      ],
      [
        'rafferty',
        61,
        "Is it a strong rye? I need to know whether I'm sharing it with the kids or hiding it.",
      ],
    ],
  },
  {
    to: ['ines', 'Pencils sharpened. Coffee made. The page is still'],
    replies: [
      [
        'sunita',
        7,
        'This is exactly how I feel about an empty editor, except mine has a blinking cursor judging me.',
      ],
      ['orla', 13, "Same as a seed tray in February. Enjoy it. It's the only time it's perfect."],
      ['ines', 20, "That is either very comforting or very bleak and I can't decide.", 2],
      ['bexley', 41, 'Did the page stay blank? We need a follow-up.'],
      ['ines', 52, 'There is now most of a teapot on it.', 4],
    ],
  },
  {
    to: ['tobias', 'Ride report: 62 km, one flat, zero regrets.'],
    replies: [
      ['wilder', 6, 'Where was the flat?'],
      [
        'tobias',
        10,
        'Bottom of the hill past the quarry, naturally. As far from home as the route gets.',
        1,
      ],
      ['pellmill', 17, "62 km earns you a second pastry. That's the rule here."],
      [
        'rafferty',
        31,
        '62 km is my entire month. Do you stop for snacks, or is that frowned upon?',
      ],
      ['tobias', 36, 'Snacks are the reason. The riding is just how you get between them.', 4],
      [
        'juno',
        48,
        'Was that you on the creek path around 7? Thank you for slowing down by the reeds. Not everyone does.',
      ],
    ],
  },
  {
    to: ['wilder', 'Trail map update: the north loop is reopened,'],
    replies: [
      ['marlowe', 8, 'How deep is the wade? Asking for my boots and my notebook.'],
      [
        'wilder',
        14,
        'Mid-shin at the gravel bar, knee-deep anywhere else. Hold the notebook over your head.',
        1,
      ],
      ['tobias', 20, "Any idea when the footbridge reopens? It's the only way across with a bike."],
      ['wilder', 27, 'The sign says "soon," and it has said that since April.', 3],
      [
        'juno',
        39,
        'Honestly, I hope they take their time. The creek has been so quiet with nobody crossing.',
      ],
      ['tobias', 44, "Easy to say when you don't have to carry a bike through it!", 5],
      ['juno', 47, "I'd carry the snacks. That's my offer.", 6],
    ],
  },
  {
    to: ['orla', 'Slugs have discovered the lettuce. War has been'],
    replies: [
      [
        'pellmill',
        6,
        'We have spent grain if you want to try a decoy pile. No idea if it works, but we have a lot of it.',
      ],
      ['orla', 12, "I'll try anything. Saving you a head of whatever survives.", 1],
      [
        'dex',
        19,
        'Copper tape around the bed. I have about forty meters of it, for unrelated reasons.',
      ],
      ['marlowe', 25, 'Leave them a night or two. The thrushes will find them.'],
      ['orla', 31, 'With respect, the thrushes have had their chance.', 4],
      ['wilder', 54, 'Whose side are we on here? The slugs were there first.'],
      ['orla', 58, 'Mine. We are on my side.', 6],
    ],
  },
  {
    to: ['harborradio', 'Antenna is up. Wind has opinions. Antenna is'],
    replies: [
      ['wilder', 9, "Third time's the charm?"],
      ['harborradio', 15, "Fourth. We don't talk about the third.", 1],
      ['calder', 22, 'How tall is the mast? I walked past and it looked enormous.'],
      ['harborradio', 30, 'Ten meters, plus whatever the wind adds.', 3],
      [
        'marlowe',
        47,
        'A crow was sitting on top of it this afternoon looking very pleased with itself. I\'ve logged it under "club members."',
      ],
    ],
  },
  {
    to: ['lumenpark', 'New this month: a shelf of graphic novels'],
    replies: [
      ['rafferty', 11, "My seven-year-old took out five. I have now read all five. They're great."],
      [
        'ines',
        18,
        "Is the one about the ferry captain's goat in there? I've been on the hold list since winter.",
      ],
      [
        'lumenpark',
        26,
        "Two copies, both on the new shelf as of this morning. We'll set one aside at the desk under your name.",
        2,
      ],
      ['ines', 29, 'You are wonderful. On my way.', 3],
      ['sunita', 40, '"And the adults who borrow them." I feel personally addressed.'],
      [
        'bexley',
        75,
        "Any chance of a shelf of knitting patterns next? I'll stop asking when it happens.",
      ],
      [
        'lumenpark',
        83,
        "It's on the list! In the meantime, try aisle 7, bottom shelf, next to the cookbooks.",
        6,
      ],
    ],
  },
  {
    to: ['dex', 'Hours spent finding a bug: 6. Size of'],
    replies: [
      ['sunita', 5, 'Which character?'],
      ['dex', 8, "A semicolon. It's always a semicolon.", 1],
      ['sunita', 10, 'My condolences to you and your evening.', 2],
      ['calder', 19, "Look at it this way: that's the most valuable character you've ever typed."],
      [
        'tobias',
        27,
        'I once spent a whole afternoon truing a wheel that was fine. The brake was bent. Same energy.',
      ],
      ['ines', 44, 'One character! I erase more than that by accident with my sleeve.'],
    ],
  },
  {
    to: ['sunita', 'Finished the migration. Nothing broke. I am suspicious.'],
    replies: [
      ['dex', 4, 'Nothing broke YET.'],
      ['calder', 12, 'The suspicion is correct. Check the thing that only runs once a month.'],
      ['sunita', 17, 'Oh no. There is absolutely a thing that only runs once a month.', 2],
      ['calder', 21, 'There always is. Good luck.', 3],
      [
        'harborradio',
        35,
        'Congratulations! We felt the same way the first time the repeater worked.',
      ],
      [
        'orla',
        90,
        "I don't know what a migration is here, but I say exactly this every time I transplant seedlings.",
      ],
    ],
  },
];

/**
 * More top-level posts. `text` is one post, or a self-thread's posts oldest first, with
 * `minutesAgo` a number per post. `quote` names the quoted post as in BASE_REPLIES; `link` is
 * the link card. Replies are under the post (the last one of a self-thread).
 */
export const MORE_POSTS = [
  {
    author: 'ines',
    minutesAgo: 195,
    text: "Reporting back: I got the one about the ferry captain's goat and read the whole thing standing up in the entryway. Go borrow things.",
    quote: ['lumenpark', 'New this month: a shelf of graphic novels'],
    replies: [
      ['lumenpark', 6, "This is the best review we've had all year."],
      [
        'rafferty',
        15,
        "Standing up in the entryway is the only way I've read anything since the kids were born.",
      ],
    ],
  },
  {
    author: 'lumenpark',
    minutesAgo: 225,
    text: 'Summer hours start next week: open until 8 on weeknights. The full schedule and the story time calendar are here: https://example.com/lumen-park/summer-hours',
    link: {
      uri: 'https://example.com/lumen-park/summer-hours',
      title: 'Summer hours at Lumen Park Library',
      description: 'Open late on weeknights all summer. Story time stays at 10.',
    },
    replies: [
      [
        'bexley',
        8,
        'Open until 8! I can finally return things after work instead of feeling guilty about them.',
      ],
      ['lumenpark', 13, 'No guilt here. Just bring them back eventually.', 1],
    ],
  },
  {
    author: 'pellmill',
    minutesAgo: 275,
    text: "We're bringing two trays of seeded rolls to Saturday's seed swap. @orla.test says the garden gate opens at 9. #seedswap #freshbread",
    replies: [
      ['orla', 4, 'Gate at 9, tables by the tool shed. Thank you, truly.'],
      ['tobias', 12, 'Do I need to bring seeds to get a roll?'],
      [
        'orla',
        16,
        'One packet of anything gets you in. The roll is between you and the bakery.',
        2,
      ],
    ],
  },
  {
    author: 'orla',
    minutesAgo: [565, 563, 561],
    text: [
      'Slug war, a status report in three parts. The lettuce has taken losses.',
      'What did not work: eggshells, coffee grounds, and a decoy pile of spent grain from the bakery, which they treated as a second course.',
      'What is working: going out with a flashlight at 10 p.m. and moving them by hand to the far compost heap. Eleven last night. They will be back, and so will I.',
    ],
    replies: [
      ['dex', 20, 'The copper tape offer stands.'],
      ['marlowe', 34, 'Eleven! Please log them. For science.'],
      ['orla', 40, 'I am not starting a slug notebook, Marlowe.', 2],
    ],
  },
  {
    author: 'marlowe',
    minutesAgo: 840,
    text: 'Speaking for the birds: please take your time with the footbridge. The green herons underneath it have never had a quieter spring.',
    quote: ['wilder', 'Trail map update: the north loop is reopened,'],
    replies: [
      [
        'wilder',
        10,
        "I'll pass that along to the trail crew. They'll be thrilled to have an excuse.",
      ],
    ],
  },
  {
    author: 'wilder',
    minutesAgo: 1000,
    text: 'Wrote up the ridge loop for anyone planning it this month: distances, water, and where the trail markers give up. https://example.com/trail-notes/ridge-loop',
    link: {
      uri: 'https://example.com/trail-notes/ridge-loop',
      title: 'Ridge loop trail notes',
      description:
        '14 km and 600 m of climbing, with two reliable water stops and one unreliable signpost.',
    },
    replies: [
      [
        'tobias',
        15,
        '"Where the trail markers give up" is the most useful phrase in any trail guide.',
      ],
    ],
  },
];
