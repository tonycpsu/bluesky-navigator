import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_NEWS,
  NEWS_TTL_MS,
  askToTell,
  clearNews,
  clearedAnswers,
  liveNews,
  markLooked,
  markRead,
  markShown,
  markUnlooked,
  markWatched,
  mergeFetched,
  newestAtOf,
  noteTold,
  pendingTell,
  prunedNews,
  reachOf,
  toNews,
} from '../../src/news/newsRecords.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-30T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const ago = (ms) => iso(NOW - ms);

const MINE = 'at://did:plc:me/app.bsky.feed.post/mine';
const COLLECTIONS = {
  like: 'feed.like',
  'like-via-repost': 'feed.like',
  repost: 'feed.repost',
  'repost-via-repost': 'feed.repost',
  follow: 'graph.follow',
};
const REACTIONS = ['like', 'like-via-repost', 'repost', 'repost-via-repost'];

const uriOf = (reason, rkey, who = 'dan') =>
  `at://did:plc:${who}/app.bsky.${COLLECTIONS[reason] ?? 'feed.post'}/${rkey}`;

/** A notification as `listNotifications` gives it. */
function note(reason, rkey, atMs, { who = 'dan', subject = MINE, ...extra } = {}) {
  return {
    uri: uriOf(reason, rkey, who),
    cid: `cid-${rkey}`,
    author: {
      did: `did:plc:${who}`,
      handle: `${who}.test`,
      displayName: `Name of ${who}`,
      avatar: `https://cdn.test/${who}`,
      description: 'A long biography',
      viewer: { muted: false },
    },
    reason,
    ...(reason !== 'follow' && { reasonSubject: subject }),
    record: REACTIONS.includes(reason)
      ? { subject: { uri: subject, cid: 'c' }, createdAt: iso(atMs) }
      : { text: `Text of ${rkey}`, langs: ['en'], createdAt: iso(atMs) },
    isRead: false,
    indexedAt: iso(atMs),
    labels: [],
    ...extra,
  };
}

const like = (rkey, atMs, extra) => note('like', rkey, atMs, extra);
const reply = (rkey, atMs, extra) => note('reply', rkey, atMs, extra);

/** A record that began a week ago, after one fetch. */
const recordOf = (notifications, { seenAt = ago(6 * DAY), nowMs = NOW } = {}) =>
  mergeFetched(null, { notifications, seenAt }, nowMs);
const rkeysOf = (record, options) =>
  liveNews(record, { nowMs: NOW, ...options }).map(({ uri }) => uri.split('/').pop());
/** What storage gives back. */
const stored = (record) => JSON.parse(JSON.stringify(record));
const idsOf = (...notes) => notes.map((n) => n.uri);

test('an item has what a row needs, newest first', () => {
  const record = recordOf([reply('r', NOW - HOUR), like('l', NOW - 2 * HOUR)]);
  assert.deepEqual(liveNews(record, { nowMs: NOW }), [
    {
      id: uriOf('reply', 'r'),
      reason: 'reply',
      kind: 'reply',
      author: {
        did: 'did:plc:dan',
        handle: 'dan.test',
        name: 'Name of dan',
        avatar: 'https://cdn.test/dan',
      },
      uri: uriOf('reply', 'r'),
      subjectUri: MINE,
      snippet: 'Text of r',
      at: ago(HOUR),
      isRead: false,
      isShown: false,
    },
    {
      id: uriOf('like', 'l'),
      reason: 'like',
      kind: 'like',
      author: {
        did: 'did:plc:dan',
        handle: 'dan.test',
        name: 'Name of dan',
        avatar: 'https://cdn.test/dan',
      },
      uri: uriOf('like', 'l'),
      subjectUri: MINE,
      snippet: '',
      at: ago(2 * HOUR),
      isRead: false,
      isShown: false,
    },
  ]);
});

test('an item says which post it is a reply to, for the list to put it below that', () => {
  const parent = { uri: uriOf('reply', 'above') };
  const noted = reply('r', NOW - HOUR);
  noted.record = { ...noted.record, reply: { parent, root: { uri: MINE } } };
  const items = liveNews(stored(recordOf([noted, reply('top', NOW - 2 * HOUR)])), { nowMs: NOW });
  assert.deepEqual(
    items.map((item) => item.parentUri),
    [parent.uri, undefined]
  );
});

test('only what the rows need is stored', () => {
  const json = JSON.stringify(recordOf([reply('r', NOW - HOUR)]));
  for (const left of ['biography', 'viewer', 'labels', 'langs', 'cid-r']) {
    assert.equal(json.includes(left), false, left);
  }
});

test('a long text is cut between characters', () => {
  const text = '\u{1F600}'.repeat(400);
  const [item] = liveNews(recordOf([reply('r', NOW - HOUR, { record: { text } })]), { nowMs: NOW });
  assert.equal(item.snippet, '\u{1F600}'.repeat(300));
});

test('each reason counts as its kind, and unknown ones are left out', () => {
  const reasons = [
    ['like', 'like'],
    ['like-via-repost', 'like'],
    ['repost', 'repost'],
    ['repost-via-repost', 'repost'],
    ['follow', 'follow'],
    ['starterpack-joined', 'follow'],
    ['reply', 'reply'],
    ['mention', 'mention'],
    ['quote', 'quote'],
    ['subscribed-post', null],
    ['verified', null],
    ['constructor', null],
  ];
  for (const [reason, kind] of reasons) {
    const news = liveNews(recordOf([note(reason, 'x', NOW - HOUR)]), { nowMs: NOW });
    assert.deepEqual(
      news.map((item) => [item.reason, item.kind]),
      kind ? [[reason, kind]] : [],
      reason
    );
  }
});

test('a like of a repost is about the post, not the repost', () => {
  const viaRepost = note('like-via-repost', 'x', NOW - HOUR, {
    reasonSubject: 'at://did:plc:me/app.bsky.feed.repost/again',
  });
  const [item] = liveNews(recordOf([viaRepost]), { nowMs: NOW });
  assert.equal(item.subjectUri, MINE);
});

// The starting point

test('the first run starts from what Bluesky counts as unseen, for every kind', () => {
  const seenAt = ago(DAY);
  const record = recordOf(
    [
      reply('new', NOW - HOUR),
      reply('at', NOW - DAY),
      reply('old', NOW - DAY - 1),
      like('oldLike', NOW - 2 * DAY),
    ],
    { seenAt }
  );
  assert.deepEqual(rkeysOf(record), ['new']);
  // Nor do they come with the next fetch
  const next = mergeFetched(
    stored(record),
    { notifications: [reply('new', NOW - HOUR), reply('old', NOW - DAY - 1)], seenAt },
    NOW
  );
  assert.deepEqual(rkeysOf(next), ['new']);
});

test('the first run goes back 7 days at most, also without a seen time', () => {
  const notifications = [reply('in', NOW - NEWS_TTL_MS + 1), reply('out', NOW - NEWS_TTL_MS)];
  for (const seenAt of [undefined, null, 'never', ago(30 * DAY)]) {
    assert.deepEqual(rkeysOf(mergeFetched(null, { notifications, seenAt }, NOW)), ['in']);
  }
});

test('a first run that finds nothing has its starting point too', () => {
  const record = recordOf([], { seenAt: ago(DAY) });
  const next = mergeFetched(
    record,
    { notifications: [reply('late', NOW - 2 * DAY)], seenAt: ago(DAY) },
    NOW
  );
  assert.deepEqual(rkeysOf(next), []);
});

test('an answer without a list sets no starting point and changes nothing', () => {
  const notifications = [reply('new', NOW - HOUR), reply('old', NOW - 2 * DAY)];
  for (const none of [undefined, null, {}]) {
    const failed = mergeFetched(null, { notifications: none, seenAt: undefined }, NOW);
    const record = mergeFetched(stored(failed), { notifications, seenAt: ago(DAY) }, NOW);
    assert.deepEqual(rkeysOf(record), ['new']);
    const seenAt = iso(NOW);
    assert.deepEqual(mergeFetched(record, { notifications: none, seenAt }, NOW + 1), record);
  }
});

// Seen on Bluesky

test('likes, reposts and follows go once Bluesky counts them as seen, answers stay', () => {
  const notifications = [
    like('after', NOW - HOUR),
    like('at', NOW - 2 * HOUR, { who: 'erin' }),
    note('repost', 'rp', NOW - 3 * HOUR),
    note('follow', 'f', NOW - 3 * HOUR),
    reply('r', NOW - 3 * HOUR),
    note('mention', 'm', NOW - 4 * HOUR),
    note('quote', 'q', NOW - 5 * HOUR),
  ];
  const before = recordOf(notifications);
  assert.equal(rkeysOf(before).length, 7);
  const after = mergeFetched(before, { notifications, seenAt: ago(2 * HOUR) }, NOW);
  assert.deepEqual(rkeysOf(after), ['after', 'r', 'm', 'q']);
  assert.equal(JSON.stringify(after).includes(uriOf('repost', 'rp')), false);
});

test('a seen time that is missing or goes back changes nothing', () => {
  const notifications = [like('new', NOW - HOUR), like('old', NOW - 3 * HOUR, { who: 'erin' })];
  const record = recordOf(notifications, { seenAt: ago(2 * HOUR) });
  for (const seenAt of [undefined, null, '', 'never', ago(4 * HOUR)]) {
    assert.deepEqual(rkeysOf(mergeFetched(record, { notifications, seenAt }, NOW)), ['new']);
  }
});

test('a seen time ahead of the clock counts as Bluesky has it, but hides no answers', () => {
  const seenAt = iso(NOW + HOUR);
  const later = [
    reply('r', NOW + MINUTE),
    like('new', NOW + HOUR + 1),
    like('seen', NOW + HOUR, { who: 'erin' }),
  ];
  const first = mergeFetched(null, { notifications: [], seenAt }, NOW);
  assert.equal(first.seenAt, seenAt);
  const nowMs = NOW + 2 * HOUR;
  const next = mergeFetched(first, { notifications: later, seenAt }, nowMs);
  assert.deepEqual(rkeysOf(next, { nowMs }), ['new', 'r']);
});

// Several tabs

test('what another tab cleared, read or showed stays so after a fetch', () => {
  const notes = ['a', 'b', 'c', 'd'].map((rkey, i) => reply(rkey, NOW - (i + 1) * HOUR));
  let record = recordOf(notes);
  record = clearNews(stored(record), idsOf(notes[0]));
  record = markRead(stored(record), new Map([['b', true]]), NOW);
  record = markShown(stored(record), idsOf(notes[2]));
  record = mergeFetched(stored(record), { notifications: notes, seenAt: ago(6 * DAY) }, NOW);
  assert.deepEqual(
    liveNews(record, { nowMs: NOW }).map(({ uri, isRead, isShown }) => [
      uri.split('/').pop(),
      isRead,
      isShown,
    ]),
    [
      ['b', true, false],
      ['c', false, true],
      ['d', false, false],
    ]
  );
});

test('marks leave what they get as it is, and ids that are not listed do nothing', () => {
  const record = recordOf([reply('a', NOW - HOUR)]);
  const before = stored(record);
  for (const mark of [clearNews, markShown]) {
    assert.deepEqual(mark(record, ['at://nobody']), before);
    mark(record, [uriOf('reply', 'a')]);
  }
  assert.deepEqual(record, before);
});

test('an answer that comes late, asked before the last one, only adds', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((rkey, i) =>
    like(rkey, NOW - (i + 1) * HOUR, { who: `who${i}` })
  );
  const seenAt = ago(6 * DAY);
  let record = mergeFetched(null, { notifications: [b, c], seenAt, askedAtMs: NOW - 5000 }, NOW);
  // c was taken back, a is new
  record = mergeFetched(record, { notifications: [a, b], seenAt, askedAtMs: NOW, cursor: '' }, NOW);
  assert.deepEqual(rkeysOf(record), ['a', 'b']);
  const late = { notifications: [b, c], seenAt, askedAtMs: NOW - 1000 };
  record = mergeFetched(stored(record), late, NOW);
  assert.deepEqual(rkeysOf(record), ['a', 'b']);
});

test('a clock that was set back does not make every answer late', () => {
  const a = like('a', NOW - HOUR);
  const b = like('b', NOW - 2 * HOUR, { who: 'erin' });
  const seenAt = ago(6 * DAY);
  const record = mergeFetched(null, { notifications: [a, b], seenAt }, NOW + DAY);
  assert.deepEqual(rkeysOf(mergeFetched(record, { notifications: [b], seenAt }, NOW)), ['b']);
});

// Taken back

test('one missing from the time a fetch covers is gone, an older one stays', () => {
  const at = (rkey, hours) => like(rkey, NOW - hours * HOUR, { who: `who-${rkey}` });
  const all = [at('a', 1), at('b', 2), at('c', 3), at('tie', 3), at('d', 4)];
  const seenAt = ago(6 * DAY);
  const record = recordOf(all, { seenAt });
  // It ends at the time of c: what else is of that time can be on the next page
  const next = mergeFetched(record, { notifications: [all[2]], seenAt, cursor: 'more' }, NOW);
  assert.deepEqual(rkeysOf(next).sort(), ['c', 'd', 'tie']);
});

test('a fetch of all there is covers every time, also when that is nothing', () => {
  const [a, b] = [like('a', NOW - HOUR), like('b', NOW - 2 * HOUR, { who: 'erin' })];
  const seenAt = ago(6 * DAY);
  const record = recordOf([a, b], { seenAt });
  const all = (notifications) => ({ notifications, seenAt, cursor: undefined });
  assert.deepEqual(rkeysOf(mergeFetched(record, all([a]), NOW)), ['a']);
  assert.deepEqual(rkeysOf(mergeFetched(record, all([]), NOW)), []);
  // Without a list, or word on whether there is more, nothing is known to be gone
  assert.deepEqual(rkeysOf(mergeFetched(record, all(undefined), NOW)), ['a', 'b']);
  assert.deepEqual(rkeysOf(mergeFetched(record, { notifications: [], seenAt }, NOW)), ['a', 'b']);
});

test('unknown reasons count for what a fetch covers', () => {
  const seenAt = ago(6 * DAY);
  const record = recordOf([like('a', NOW - HOUR)], { seenAt });
  const notifications = [note('verified', 'v', NOW - 2 * HOUR)];
  assert.deepEqual(rkeysOf(mergeFetched(record, { notifications, seenAt }, NOW)), []);
});

test('one that was missing for one fetch comes back as it was, cleared meanwhile or not', () => {
  const notes = [reply('a', NOW - HOUR), reply('b', NOW - 2 * HOUR), reply('c', NOW - 3 * HOUR)];
  const seenAt = ago(6 * DAY);
  let record = markShown(recordOf(notes, { seenAt }), idsOf(...notes));
  record = mergeFetched(record, { notifications: [notes[2]], seenAt }, NOW);
  assert.deepEqual(rkeysOf(record), ['c']);
  record = clearNews(stored(record), idsOf(notes[1]));
  record = mergeFetched(record, { notifications: notes, seenAt }, NOW);
  assert.deepEqual(
    liveNews(record, { nowMs: NOW }).map((item) => [item.id, item.isShown]),
    [
      [notes[0].uri, true],
      [notes[2].uri, true],
    ]
  );
});

// Identity

test('a like taken back and given again is new, and listed once', () => {
  const first = like('first', NOW - 5 * HOUR);
  const again = like('again', NOW - HOUR);
  const seenAt = ago(6 * DAY);
  const cleared = clearNews(recordOf([first], { seenAt }), idsOf(first));
  const fetched = { notifications: [again], seenAt, cursor: 'more' };
  assert.deepEqual(rkeysOf(mergeFetched(cleared, fetched, NOW)), ['again']);
  // The fetch doesn't reach back to the first one, which the second one shows to be gone
  const both = mergeFetched(recordOf([first], { seenAt }), fetched, NOW);
  assert.deepEqual(rkeysOf(both), ['again']);
  assert.deepEqual(rkeysOf(clearNews(both, idsOf(again))), []);
});

test('with the newer of two likes by one account gone, the older one is listed', () => {
  const notes = [like('newer', NOW - HOUR), like('older', NOW - 2 * HOUR)];
  const seenAt = ago(6 * DAY);
  const both = recordOf(notes, { seenAt });
  assert.deepEqual(rkeysOf(both), ['newer']);
  const next = mergeFetched(both, { notifications: [notes[1]], seenAt }, NOW);
  assert.deepEqual(rkeysOf(next), ['older']);
});

test('a like and a repost of one post by one account are two, as are likes of two posts', () => {
  const record = recordOf([
    like('x', NOW - HOUR),
    note('repost', 'x', NOW - HOUR),
    like('y', NOW - HOUR, { subject: `${MINE}2` }),
  ]);
  assert.equal(rkeysOf(record).length, 3);
});

test('a follow, unfollow and follow is one follower', () => {
  const [again, first] = [
    note('follow', 'again', NOW - HOUR),
    note('follow', 'first', NOW - 2 * HOUR),
  ];
  assert.deepEqual(rkeysOf(recordOf([again, first])), ['again']);
});

test('two replies by one account are two', () => {
  assert.equal(rkeysOf(recordOf([reply('a', NOW - HOUR), reply('b', NOW - HOUR)])).length, 2);
});

test('one post or like given for two reasons is listed once', () => {
  const twice = [reply('x', NOW - HOUR), note('mention', 'x', NOW - HOUR)];
  const record = recordOf(twice);
  // Under the same one, whichever comes first
  const next = mergeFetched(record, { notifications: twice.reverse(), seenAt: null }, NOW);
  assert.deepEqual(
    liveNews(next, { nowMs: NOW }).map(({ reason }) => reason),
    ['reply']
  );
  const likes = [like('l', NOW - HOUR), note('like-via-repost', 'l', NOW - HOUR)];
  assert.equal(rkeysOf(recordOf(likes)).length, 1);
});

test('several at the same time are all kept, in the same order every time', () => {
  const notes = ['b', 'a', 'c'].map((rkey) => like(rkey, NOW - HOUR, { who: rkey }));
  assert.deepEqual(rkeysOf(recordOf(notes)), ['a', 'b', 'c']);
  assert.deepEqual(rkeysOf(recordOf(notes.reverse())), ['a', 'b', 'c']);
});

// Read elsewhere

test('answers read elsewhere are read, and leave a day later', () => {
  const record = recordOf([
    reply('now', NOW - 3 * DAY),
    reply('before', NOW - 3 * DAY),
    reply('unread', NOW - 3 * DAY),
    like('now', NOW - 3 * DAY),
  ]);
  const times = { now: ago(DAY - 1), before: ago(DAY) };
  const news = liveNews(record, { nowMs: NOW, readTimeOf: (postId) => times[postId] });
  assert.deepEqual(
    news.map(({ id, isRead }) => [id, isRead]),
    [
      [uriOf('like', 'now'), false],
      [uriOf('reply', 'now'), true],
      [uriOf('reply', 'unread'), false],
    ]
  );
});

test('an answer can be marked read and unread again, a like cannot', () => {
  let record = recordOf([reply('a', NOW - HOUR), like('a', NOW - 2 * HOUR)]);
  const isReadNow = () => liveNews(record, { nowMs: NOW }).map(({ isRead }) => isRead);
  record = markRead(record, new Map([['a', true]]), NOW - 2);
  assert.deepEqual(isReadNow(), [true, false]);
  record = markRead(record, new Map([['a', false]]), NOW - 1);
  assert.deepEqual(isReadNow(), [false, false]);
  record = markRead(record, new Map([['a', true]]), NOW);
  assert.deepEqual(isReadNow(), [true, false]);
});

test('one that a watch has taken in is left out for good', () => {
  const notes = [reply('a', NOW - HOUR), reply('b', NOW - 2 * HOUR), like('c', NOW - HOUR)];
  const record = markWatched(recordOf(notes), idsOf(...notes.slice(0, 1)));
  assert.deepEqual(rkeysOf(record), ['c', 'b']);
  assert.deepEqual(rkeysOf(mergeFetched(stored(record), { notifications: notes }, NOW)), [
    'c',
    'b',
  ]);
});

test('one that a watch has taken in makes room for live ones', () => {
  const taken = Array.from({ length: MAX_NEWS }, (_, i) => reply(`t${i}`, NOW - MINUTE - i));
  const record = markWatched(recordOf(taken), idsOf(...taken));
  const older = reply('older', NOW - HOUR);
  const next = mergeFetched(record, { notifications: [...taken, older] }, NOW);
  assert.deepEqual(rkeysOf(next), ['older']);
});

test('marking what is marked, or not there, gives the same record', () => {
  const note = reply('a', NOW - HOUR);
  const record = markWatched(recordOf([note]), idsOf(note));
  assert.equal(markWatched(record, idsOf(note)), record);
  assert.equal(markWatched(record, ['at://other']), record);
  assert.equal(markWatched(null, idsOf(note)), null);
});

test('a single notification can be had as an item', () => {
  const note = reply('a', NOW - HOUR);
  assert.deepEqual(toNews(note), liveNews(recordOf([note]), { nowMs: NOW })[0]);
  assert.equal(toNews({ ...note, reason: 'verified' }), null);
  assert.equal(toNews(undefined), null);
});

// Toasts

test('what Bluesky counts as seen needs no toast', () => {
  const notes = [reply('a', NOW - HOUR), reply('b', NOW - 3 * HOUR)];
  const record = mergeFetched(
    recordOf(notes),
    { notifications: notes, seenAt: ago(2 * HOUR) },
    NOW
  );
  assert.deepEqual(
    liveNews(record, { nowMs: NOW }).map(({ isShown }) => isShown),
    [false, true]
  );
});

// Limits

test('after 7 days all of an item goes, its marks too', () => {
  const notes = [reply('a', NOW - HOUR), reply('b', NOW - 2 * HOUR)];
  const record = clearNews(recordOf(notes), idsOf(notes[1]));
  const lastMs = NOW - HOUR + NEWS_TTL_MS;
  assert.deepEqual(rkeysOf(record, { nowMs: lastMs - 1 }), ['a']);
  assert.deepEqual(rkeysOf(record, { nowMs: lastMs }), []);
  // A fetch that still has them doesn't bring them back
  const later = mergeFetched(record, { notifications: notes, seenAt: null }, lastMs);
  assert.deepEqual(rkeysOf(later, { nowMs: lastMs }), []);
  assert.equal(JSON.stringify(later).includes('at://'), false);
});

/** `count` likes by as many accounts, newest first, the newest `fromMs` ago. */
const likes = (count, name, fromMs = 0) =>
  Array.from({ length: count }, (_, i) =>
    like(`${name}${i}`, NOW - fromMs - i * 1000, { who: `${name}${i}` })
  );

test('at most 200 are kept, the newest, and a dropped one does not return', () => {
  const old = clearNews(recordOf(likes(100, 'old', 3 * HOUR)), idsOf(...likes(100, 'old')));
  const seenAt = ago(6 * DAY);
  const fetched = (notifications) => ({ notifications, seenAt, cursor: 'more' });
  let record = mergeFetched(old, fetched(likes(100, 'mid', 2 * HOUR)), NOW);
  record = mergeFetched(record, fetched(likes(100, 'new', HOUR)), NOW);
  const { length } = JSON.stringify(record).match(/"uri"/g);
  assert.equal(length, MAX_NEWS);
  assert.equal(JSON.stringify(record).includes('old'), false);
  // Most of the others are taken back, so the next fetch reaches the dropped ones
  const reaching = [...likes(1, 'new', HOUR), ...likes(99, 'old', 3 * HOUR)];
  record = mergeFetched(stored(record), fetched(reaching), NOW);
  assert.deepEqual(rkeysOf(record), ['new0']);
});

test('many likes do not push out unread answers', () => {
  const answers = [
    reply('unread', NOW - 2 * DAY),
    reply('read', NOW - 2 * DAY),
    reply('cleared', NOW - 2 * DAY),
  ];
  let record = clearNews(recordOf(answers), idsOf(answers[2]));
  record = markRead(record, new Map([['read', true]]), NOW);
  const fetch = (name, ms) => ({ notifications: likes(100, name, ms), seenAt: null, cursor: 'x' });
  record = mergeFetched(record, fetch('mid', 2 * HOUR), NOW);
  record = mergeFetched(record, fetch('new', HOUR), NOW);
  const kept = rkeysOf(record);
  assert.equal(kept.length, MAX_NEWS);
  assert.equal(kept.at(-1), 'unread');
  assert.equal(JSON.stringify(record).includes('/cleared'), false);
});

test('a cleared answer that was dropped does not return once there is room again', () => {
  const cleared = reply('cleared', NOW - 2 * DAY);
  let record = clearNews(recordOf([cleared]), idsOf(cleared));
  const fetch = (notifications, seenAt) => ({ notifications, seenAt, cursor: 'more' });
  record = mergeFetched(record, fetch(likes(100, 'mid', 2 * HOUR)), NOW);
  record = mergeFetched(record, fetch(likes(100, 'new', HOUR)), NOW);
  record = mergeFetched(stored(record), fetch([cleared], iso(NOW)), NOW);
  assert.deepEqual(rkeysOf(record), []);
});

test('likes given and taken back do not push out live ones', () => {
  const real = likes(50, 'real', 5 * HOUR);
  let record = recordOf(real);
  for (let i = 0; i < 250; i++) {
    const again = like(`again${i}`, NOW - HOUR + i * 1000, { who: 'mallory' });
    const notifications = [again, ...real];
    record = mergeFetched(record, { notifications, seenAt: null, cursor: 'more' }, NOW);
  }
  assert.equal(rkeysOf(record).length, 51);
  assert.equal(record.items.length, MAX_NEWS);
});

test('cleared items make room for live ones, and stay away', () => {
  const cleared = likes(100, 'cleared', HOUR);
  let record = clearNews(recordOf(cleared), idsOf(...cleared));
  const live = Array.from({ length: 150 }, (_, i) => reply(`r${i}`, NOW - 3 * HOUR - i * 1000));
  const fetched = { notifications: [...cleared, ...live], seenAt: null, cursor: 'more' };
  for (let i = 0; i < 2; i++) {
    record = mergeFetched(stored(record), fetched, NOW);
    assert.equal(record.items.length, MAX_NEWS);
    assert.deepEqual(
      rkeysOf(record),
      live.map((_, n) => `r${n}`)
    );
  }
});

test('of more than 200 unread answers 100 are safe from newer likes', () => {
  const answers = Array.from({ length: 250 }, (_, i) => reply(`r${i}`, NOW - DAY - i * 1000));
  const newer = likes(120, 'l', HOUR);
  const notifications = [...newer, ...answers];
  const kept = rkeysOf(recordOf(notifications));
  assert.equal(kept.length, MAX_NEWS);
  assert.deepEqual(
    kept.slice(0, 100),
    idsOf(...newer.slice(0, 100)).map((id) => id.split('/').pop())
  );
  assert.deepEqual(
    kept.slice(100),
    answers.slice(0, 100).map((_, i) => `r${i}`)
  );
});

// Stored data

test('a damaged record, or one of another version, gives an empty one', () => {
  const { version } = recordOf([]);
  const damaged = [
    null,
    undefined,
    'x',
    7,
    [],
    {},
    { version },
    { version, items: {} },
    { version: 99, items: recordOf([reply('a', NOW - HOUR)]).items },
  ];
  for (const value of damaged) {
    assert.deepEqual(liveNews(value, { nowMs: NOW }), []);
    for (const mark of [clearNews, markShown]) {
      assert.deepEqual(liveNews(mark(value, ['x']), { nowMs: NOW }), []);
    }
    const notifications = [reply('a', NOW - HOUR), reply('b', NOW - 3 * DAY)];
    const record = mergeFetched(clearNews(value, []), { notifications, seenAt: ago(DAY) }, NOW);
    assert.deepEqual(rkeysOf(record), ['a']);
  }
});

test('damaged items are left out, and the others stay', () => {
  const record = recordOf([reply('a', NOW - HOUR)]);
  const [good] = record.items;
  const bad = [
    null,
    'x',
    { ...good, uri: 5 },
    { ...good, uri: 'at://b', at: 'then' },
    { ...good, uri: 'at://c', reason: 'dislike' },
    { ...good, uri: 'at://d', author: null },
    { ...good, uri: 'at://e', author: { did: 5 } },
    good,
  ];
  assert.deepEqual(rkeysOf({ ...record, items: [...bad, good] }), ['a']);
  const partial = { ...good, author: { did: 'did:plc:dan' }, snippet: null, subjectUri: 3 };
  const [item] = liveNews({ ...record, items: [partial] }, { nowMs: NOW });
  assert.deepEqual(item.author, { did: 'did:plc:dan', handle: '', name: '', avatar: '' });
  assert.deepEqual([item.snippet, item.subjectUri], ['', '']);
});

test('a damaged read time neither hides an answer nor stays', () => {
  const notifications = [reply('a', NOW - HOUR)];
  const good = recordOf(notifications);
  for (const mark of ['x', 5, {}, true]) {
    const items = good.items.map((item) => ({ ...item, readAt: mark, unreadAt: mark }));
    const record = { ...good, items };
    assert.equal(liveNews(record, { nowMs: NOW })[0]?.isRead, false);
    assert.deepEqual(clearNews(record, []), good);
    assert.deepEqual(mergeFetched(record, { notifications, seenAt: null }, NOW), good);
    assert.equal(liveNews(good, { nowMs: NOW, readTimeOf: () => mark })[0]?.isRead, false);
  }
});

test('damaged times are as good as none', () => {
  const notifications = [reply('a', NOW - HOUR), reply('b', NOW - 3 * DAY)];
  const record = { ...recordOf(notifications), from: 'x', seenAt: 'y', askedAt: 'z' };
  assert.deepEqual(rkeysOf(record), ['a', 'b']);
  assert.deepEqual(rkeysOf(mergeFetched(record, { notifications, seenAt: null }, NOW)), ['a', 'b']);
});

test('notifications that lack something are left out', () => {
  const good = reply('a', NOW - HOUR);
  const bad = [
    null,
    { ...good, uri: undefined },
    { ...good, uri: 'at://b', author: undefined },
    { ...good, uri: 'at://c', indexedAt: undefined },
  ];
  assert.deepEqual(rkeysOf(recordOf([...bad, good])), ['a']);
  const bare = {
    uri: 'at://d',
    reason: 'mention',
    author: { did: 'did:plc:x' },
    indexedAt: ago(1),
  };
  assert.equal(liveNews(recordOf([bare]), { nowMs: NOW })[0].snippet, '');
});

// What Bluesky has been told, or shown

test('the newest time fetched counts notifications of every kind', () => {
  const others = [note('subscribed-post', 's', NOW - MINUTE), like('l', NOW - HOUR)];
  let record = recordOf(others);
  assert.equal(newestAtOf(record), ago(MINUTE));
  record = mergeFetched(stored(record), { notifications: others.slice(1) }, NOW);
  assert.equal(newestAtOf(record), ago(MINUTE));
  assert.equal(newestAtOf(null), null);
});

test('what Bluesky is still to be told is kept until it is told, or knows', () => {
  const record = recordOf([like('l', NOW - HOUR)]);
  assert.equal(pendingTell(record), null);
  assert.equal(askToTell(record, ago(6 * DAY)), record, 'it knows that already');
  let asked = askToTell(record, ago(HOUR));
  asked = askToTell(asked, ago(2 * HOUR));
  assert.equal(pendingTell(asked), ago(HOUR));
  assert.equal(pendingTell(mergeFetched(stored(asked), { notifications: [] }, NOW)), ago(HOUR));
  const known = mergeFetched(stored(asked), { notifications: [], seenAt: ago(MINUTE) }, NOW);
  assert.equal(pendingTell(known), null);

  const told = noteTold(asked, ago(HOUR));
  assert.equal(pendingTell(told), null);
  assert.deepEqual(rkeysOf(told), []);
  assert.equal(pendingTell(noteTold(asked, ago(2 * HOUR))), ago(HOUR), 'asked for more since');
});

test("looking at Bluesky's list clears likes, reposts and follows, not answers", () => {
  const notes = ['like', 'repost', 'follow', 'reply', 'mention', 'quote'].map((reason, i) =>
    note(reason, reason, NOW - (i + 1) * MINUTE)
  );
  const record = markLooked(recordOf(notes));
  assert.deepEqual(rkeysOf(record), ['reply', 'mention', 'quote']);
  assert.equal(markLooked(record), record);
  assert.equal(markLooked(null), null);
});

test('what Bluesky marks seen behind the Watched tab stays until somebody looks', () => {
  const times = { new: MINUTE, old: 2 * HOUR, seen: DAY };
  const night = Object.entries(times).map(([who, ms]) => like(who, NOW - ms, { who }));
  const seenAt = ago(3 * HOUR);
  const before = recordOf(night, { seenAt });
  const open = markUnlooked(before, iso(NOW + MINUTE));
  const fetched = { notifications: night, seenAt: ago(0) };
  let record = mergeFetched(stored(open), fetched, NOW);
  assert.deepEqual(rkeysOf(record), ['new', 'old']);
  // Also what no fetch has found before, and the next time it is marked
  const late = like('late', NOW + 30 * MINUTE, { who: 'late' });
  record = markUnlooked(record, iso(NOW + HOUR));
  const next = { notifications: [late, ...night], seenAt: iso(NOW + 40 * MINUTE) };
  record = mergeFetched(stored(record), next, NOW + 45 * MINUTE);
  assert.deepEqual(rkeysOf(record), ['late', 'new', 'old']);

  assert.deepEqual(rkeysOf(markLooked(record)), []);
  const elsewhere = { notifications: next.notifications, seenAt: iso(NOW + 2 * HOUR) };
  assert.deepEqual(rkeysOf(mergeFetched(stored(record), elsewhere, NOW + 2 * HOUR)), []);
  assert.deepEqual(rkeysOf(mergeFetched(stored(before), fetched, NOW)), []);
  assert.equal(markUnlooked(null, iso(NOW)), null);
});

test('one a watch has taken in shows while nothing else shows it', () => {
  const notes = [reply('a', NOW - HOUR), reply('b', NOW - 2 * HOUR), reply('c', NOW - 3 * HOUR)];
  let record = markWatched(recordOf(notes), idsOf(...notes));
  const released = new Set(idsOf(notes[0], notes[1]));
  assert.deepEqual(rkeysOf(record, { released }), ['a', 'b']);
  record = clearNews(record, idsOf(notes[0]));
  assert.deepEqual(rkeysOf(record, { released }), ['b']);
  assert.deepEqual(clearedAnswers(record), idsOf(notes[0]));
  // The watch gave the toast
  assert.ok(liveNews(record, { nowMs: NOW, released }).every((item) => item.isShown));
});

test('coming from the list, the Watched tab keeps only what comes from then on', () => {
  const [seen, later] = [
    like('seen', NOW - MINUTE, { who: 'a' }),
    like('later', NOW + MINUTE, { who: 'b' }),
  ];
  const record = markUnlooked(recordOf([]), iso(NOW + HOUR), ago(0));
  const fetched = { notifications: [later, seen], seenAt: iso(NOW + 2 * MINUTE) };
  assert.deepEqual(rkeysOf(mergeFetched(stored(record), fetched, NOW + 2 * MINUTE)), ['later']);
});

test('answers asked for apart are added, and make nothing count as taken back', () => {
  const old = [like('l', NOW - 3 * HOUR, { who: 'x' }), reply('r', NOW - 4 * HOUR)];
  const record = recordOf(old);
  assert.equal(reachOf(record, null, NOW), NOW - 3 * HOUR);
  const fetched = {
    notifications: [like('new', NOW - HOUR, { who: 'y' })],
    answers: [reply('found', NOW - 2 * HOUR)],
    cursor: 'more',
  };
  const next = mergeFetched(stored(record), fetched, NOW);
  assert.deepEqual(rkeysOf(next), ['new', 'found', 'l', 'r']);
  assert.equal(newestAtOf(next), ago(HOUR));
  // Not all that is older was found: the next fetch has to reach as far
  const part = mergeFetched(stored(record), { ...fetched, answers: [], isPartial: true }, NOW);
  assert.equal(newestAtOf(part), ago(3 * HOUR));
  assert.equal(reachOf(part, null, NOW), NOW - 3 * HOUR);
});

test('the first fetch reaches back to what Bluesky counts as seen, at most 7 days', () => {
  assert.equal(reachOf(null, ago(HOUR), NOW), NOW - HOUR);
  assert.equal(reachOf(null, ago(30 * DAY), NOW), NOW - NEWS_TTL_MS);
  assert.equal(reachOf(null, undefined, NOW), NOW - NEWS_TTL_MS);
});

test('what is older than 7 days is dropped, and all of it once nothing newer was asked', () => {
  const record = recordOf([reply('a', NOW - HOUR), reply('b', NOW - 5 * DAY)]);
  assert.equal(prunedNews(record, NOW), record);
  const later = prunedNews(stored(record), NOW + 3 * DAY);
  assert.deepEqual(
    later.items.map(({ uri }) => uri),
    idsOf(reply('a', 0))
  );
  assert.equal(prunedNews(stored(record), NOW + 8 * DAY), null);
  assert.equal(prunedNews({ broken: true }, NOW), null);
});
