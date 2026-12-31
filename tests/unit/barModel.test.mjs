import test from 'node:test';
import assert from 'node:assert/strict';
import {
  arrange,
  buildGroups,
  extendOrder,
  fitCount,
  isGroupExpanded,
  rowId,
  shownKeys,
  startsCollapsed,
  summarize,
  taskGroups,
} from '../../src/bar/barModel.js';
import { TRENDING_DID } from '../../src/topics/topicTrends.js';

const NOW_MS = Date.parse('2026-12-29T12:00:00.000Z');
const MIN = 60000;
const HOUR = 60 * MIN;
const ago = (ms) => new Date(NOW_MS - ms).toISOString();

function reply(rkey, minsAgo, extra = {}) {
  return {
    uri: `at://did:plc:bob/app.bsky.feed.post/${rkey}`,
    rkey,
    authorDid: 'did:plc:bob',
    authorHandle: 'bob.test',
    authorName: 'Bob',
    text: `text ${rkey}`,
    indexedAt: ago(minsAgo * MIN),
    ...extra,
  };
}

function repost(name, minsAgo) {
  return { did: `did:plc:${name}`, handle: `${name}.test`, name, foundAt: ago(minsAgo * MIN) };
}

function watch(postId, extra = {}) {
  return {
    postId,
    url: `/profile/alice.test/post/${postId}`,
    authorDid: 'did:plc:alice',
    authorHandle: 'alice.test',
    snippet: `post ${postId}`,
    removedAt: null,
    unseen: [],
    ...extra,
  };
}

function post(rkey, minsAgo, extra = {}) {
  return {
    uri: `at://did:plc:carol/app.bsky.feed.post/${rkey}`,
    authorDid: 'did:plc:carol',
    authorHandle: 'carol.test',
    authorName: 'Carol',
    text: `text ${rkey}`,
    indexedAt: ago(minsAgo * MIN),
    seenAt: null,
    reportedAt: ago(0),
    hidden: false,
    unfiltered: false,
    ...extra,
  };
}

function topic(topicId, posts, extra = {}) {
  return { topicId, name: `Name ${topicId}`, removedAt: null, posts, ...extra };
}

const build = (input) => buildGroups({ nowMs: NOW_MS, ...input });
const rowUris = (group) => group.rows.map((row) => row.uri.split('/').pop());

const announced = (count) =>
  Array.from({ length: count }, (_, i) => ({
    topicId: `t${i}`,
    name: `Trend ${i}`,
    link: '',
    at: ago((i + 1) * MIN),
  }));

/** What names the row of a topic's post, as `rowId` does. */
const readRow = (topicId, id) =>
  `topic:${topicId} post:at://did:plc:carol/app.bsky.feed.post/${id}`;

test('a thread lists its replies, then its quotes and reposts, newest first', () => {
  const [group, ...rest] = build({
    watches: [
      watch('p1', {
        unseen: [reply('r1', 30), reply('r2', 5)],
        quotes: { unseen: [reply('q1', 10)] },
        reposts: { unseen: [repost('dan', 1)] },
      }),
    ],
  });
  assert.equal(rest.length, 0);
  assert.equal(group.key, 'thread:p1');
  assert.equal(group.kind, 'thread');
  assert.equal(group.title, 'Thread by @alice.test');
  assert.equal(group.by, '@alice.test');
  assert.equal(group.snippet, 'post p1');
  assert.equal(group.href, '/profile/alice.test/post/p1');
  assert.equal(group.unread, 4);
  assert.equal(group.newestMs, NOW_MS - MIN);
  assert.deepEqual(
    group.rows.map((r) => [r.kind, r.key]),
    [
      ['reply', 'reply:at://did:plc:bob/app.bsky.feed.post/r2'],
      ['reply', 'reply:at://did:plc:bob/app.bsky.feed.post/r1'],
      ['repost', 'repost:did:plc:dan'],
      ['quote', 'quote:at://did:plc:bob/app.bsky.feed.post/q1'],
    ]
  );
  const { atMs, ...row } = group.rows[0];
  assert.equal(atMs, NOW_MS - 5 * MIN);
  assert.deepEqual(row, {
    key: 'reply:at://did:plc:bob/app.bsky.feed.post/r2',
    kind: 'reply',
    uri: 'at://did:plc:bob/app.bsky.feed.post/r2',
    rkey: 'r2',
    href: '/profile/bob.test/post/r2',
    name: 'Bob',
    handle: '@bob.test',
    snippet: 'text r2',
    time: '5m',
    isRead: false,
    above: null,
    to: '',
    depth: 0,
  });
  const reposted = group.rows[2];
  assert.equal(reposted.uri, '');
  assert.equal(reposted.rkey, '');
  assert.equal(reposted.href, '/profile/dan.test');
  assert.equal(reposted.name, 'dan');
  assert.equal(reposted.time, '1m');
  assert.equal(reposted.isRead, false);
});

test('a thread by an author without a handle is titled by DID', () => {
  const [group] = build({
    watches: [watch('p1', { authorHandle: null, unseen: [reply('r1', 1)] })],
  });
  assert.equal(group.title, 'Thread by did:plc:alice');
});

test('a reply read an hour ago stays, dimmed and uncounted; one read a day ago goes', () => {
  const [group] = build({
    watches: [
      watch('p1', {
        unseen: [
          reply('hour', 90, { readAt: ago(HOUR) }),
          reply('day', 90, { readAt: ago(24 * HOUR) }),
          reply('again', 90, { readAt: ago(2 * HOUR), unreadAt: ago(HOUR) }),
        ],
        quotes: { unseen: [reply('quoted', 90, { readAt: ago(24 * HOUR) })] },
      }),
    ],
  });
  assert.deepEqual(rowUris(group), ['hour', 'again']);
  assert.equal(group.rows[0].isRead, true);
  assert.equal(group.rows[1].isRead, false);
  assert.equal(group.unread, 1);
});

test('tombstones and groups with no rows are left out', () => {
  const groups = build({
    watches: [
      watch('empty'),
      watch('old', { unseen: [reply('r1', 90, { readAt: ago(25 * HOUR) })] }),
      watch('gone', { removedAt: ago(0), unseen: [reply('r2', 1)] }),
    ],
    topics: [
      topic('none', []),
      topic('removed', [post('a', 1)], { removedAt: ago(0) }),
      topic('unreported', [post('b', 1, { reportedAt: null })]),
    ],
    announced: [],
  });
  assert.deepEqual(groups, []);
  assert.deepEqual(build({}), []);
});

test('a topic lists reported unseen posts and the ones read in the bar', () => {
  const [group] = build({
    topics: [
      topic('fed', [
        post('older', 20),
        post('newer', 2),
        post('readHere', 10, { seenAt: ago(0) }),
        post('seenElsewhere', 1, { seenAt: ago(0) }),
        post('unreported', 1, { reportedAt: null }),
        post('hidden', 1, { hidden: true }),
        post('unfiltered', 1, { unfiltered: true }),
        post('hiddenRead', 1, { hidden: true, seenAt: ago(0) }),
      ]),
    ],
    readTopicRows: new Set([readRow('fed', 'readHere'), readRow('fed', 'hiddenRead')]),
  });
  assert.equal(group.key, 'topic:fed');
  assert.equal(group.kind, 'topic');
  assert.equal(group.title, 'Topic: Name fed');
  assert.equal(group.href, `/profile/${TRENDING_DID}/feed/fed`);
  assert.deepEqual(rowUris(group), ['newer', 'readHere', 'older']);
  assert.deepEqual(
    group.rows.map((r) => r.isRead),
    [false, true, false]
  );
  assert.equal(group.unread, 2);
  const [row] = group.rows;
  assert.equal(row.key, 'post:at://did:plc:carol/app.bsky.feed.post/newer');
  assert.equal(row.kind, 'topicPost');
  assert.equal(row.rkey, 'newer');
  assert.equal(row.href, '/profile/carol.test/post/newer');
  assert.equal(row.name, 'Carol');
  assert.equal(row.handle, '@carol.test');
  assert.equal(row.snippet, 'text newer');
  assert.equal(row.time, '2m');
});

test('postOptions lets unconfirmed topic posts through', () => {
  const topics = [topic('fed', [post('a', 1, { unfiltered: true })])];
  assert.deepEqual(build({ topics }), []);
  const [group] = build({ topics, postOptions: { includeUnfiltered: true } });
  assert.deepEqual(rowUris(group), ['a']);
});

test('announced topics make one group with a row each, newest first', () => {
  const [one] = build({ announced: announced(1) });
  assert.equal(one.title, '1 new trending topic');
  const [oldest, ...others] = announced(3).reverse();
  const [group] = build({
    announced: [{ ...oldest, description: 'About it', category: 'other' }, ...others],
  });
  const { rows, ...rest } = group;
  assert.deepEqual(rest, {
    key: 'trending',
    kind: 'trending',
    title: '3 new trending topics',
    snippet: 'Trend 0 · Trend 1 · Trend 2',
    href: '/notifications#watched',
    unread: 3,
    newestMs: NOW_MS - MIN,
  });
  assert.deepEqual(
    rows.map((r) => [r.key, r.kind, r.name, r.snippet, r.time, r.uri, r.isRead]),
    [
      ['trend:t0', 'trend', 'Trend 0', '', '1m', '', false],
      ['trend:t1', 'trend', 'Trend 1', '', '2m', '', false],
      ['trend:t2', 'trend', 'Trend 2', 'About it', '3m', '', false],
    ]
  );
  assert.equal(rows[2].trend.topicId, 't2');
});

test("a trend's row has its category without a description, and leads only to Bluesky", () => {
  const rowOf = (extra) => build({ announced: [{ ...announced(1)[0], ...extra }] })[0].rows[0];
  assert.equal(rowOf({ category: 'politics' }).snippet, 'politics');
  assert.equal(rowOf({ description: 5, category: {} }).snippet, '');
  assert.equal(rowOf({ link: '/topic/a' }).href, '/topic/a');
  const feed = `/profile/${TRENDING_DID}/feed/t0`;
  for (const link of ['', 'https://evil.test/', '//evil.test', 'javascript:alert(1)']) {
    assert.equal(rowOf({ link }).href, feed);
  }
  assert.equal(rowOf({ topicId: 'a b', link: '' }).href, '#');
  assert.equal(rowOf({ name: ' ' }).name, 't0');
});

test('a watched trend is no longer new, and the group counts and names the others', () => {
  const input = { announced: announced(2), topics: [topic('t0', [])] };
  const [group] = build(input);
  assert.deepEqual(
    group.rows.map((r) => r.isRead),
    [true, false]
  );
  assert.equal(group.title, '1 new trending topic');
  assert.equal(group.snippet, 'Trend 1');
  assert.equal(group.unread, 1);
  const [all] = build({ ...input, topics: [topic('t0', []), topic('t1', [])] });
  assert.equal(all.title, 'Trending topics');
  assert.deepEqual(summarize([all]), { count: 0, newest: null });
});

test('a trend is never the newest item, which is a post', () => {
  const groups = build({
    watches: [watch('p1', { unseen: [reply('r1', 30)] })],
    announced: announced(1),
  });
  assert.equal(summarize(groups).newest.rkey, 'r1');
  assert.equal(summarize(build({ announced: announced(1) })).newest, null);
});

test('a post read in the bar is kept only in the topics it was listed in', () => {
  const [, fed, war] = build({
    topics: [
      topic('law', [post('a', 1)]),
      topic('fed', [post('both', 2, { seenAt: ago(0) }), post('b', 3)]),
      topic('war', [post('both', 2, { seenAt: ago(60) }), post('c', 4)]),
    ],
    readTopicRows: [readRow('fed', 'both')],
  });
  assert.deepEqual(rowUris(fed), ['both', 'b']);
  assert.deepEqual(rowUris(war), ['c']);
});

test('summarize counts thread items, one per unread topic and one for trending', () => {
  const groups = build({
    watches: [
      watch('p1', {
        unseen: [reply('r1', 30), reply('r2', 5), reply('read', 1, { readAt: ago(0) })],
        reposts: { unseen: [repost('dan', 40)] },
      }),
    ],
    topics: [
      topic('fed', [post('a', 3), post('b', 4)]),
      topic('done', [post('c', 1, { seenAt: ago(0) })]),
    ],
    readTopicRows: [readRow('done', 'c')],
    announced: announced(3),
  });
  const { count, newest } = summarize(groups);
  assert.equal(count, 3 + 1 + 1);
  assert.equal(newest.rkey, 'a');
});

test('summarize of nothing', () => {
  assert.deepEqual(summarize([]), { count: 0, newest: null });
});

const threads = (spec) =>
  build({
    watches: Object.entries(spec).map(([postId, replies]) =>
      watch(postId, { unseen: replies.map((r) => reply(...r)) })
    ),
  });
const keys = (groups) => groups.map((g) => g.key);

test('arrange puts groups with unread items first, newest first', () => {
  const groups = threads({
    readNew: [['a', 1, { readAt: ago(0) }]],
    oldUnread: [['b', 50]],
    newUnread: [['c', 10]],
    readOld: [['d', 60, { readAt: ago(0) }]],
  });
  assert.deepEqual(keys(arrange(groups, null)), [
    'thread:newUnread',
    'thread:oldUnread',
    'thread:readNew',
    'thread:readOld',
  ]);
});

test('a read reply newer than the unread ones does not move its group up', () => {
  const groups = threads({
    mostlyRead: [
      ['a1', 1, { readAt: ago(0) }],
      ['a2', 50],
    ],
    unread: [['b1', 10]],
  });
  assert.deepEqual(keys(arrange(groups, null)), ['thread:unread', 'thread:mostlyRead']);
});

test('the trending line is placed by its newest topic', () => {
  const groups = build({
    watches: [
      watch('p1', { unseen: [reply('r1', 10)] }),
      watch('p2', { unseen: [reply('r2', 0)] }),
    ],
    announced: announced(2),
  });
  assert.deepEqual(keys(arrange(groups, null)), ['thread:p2', 'trending', 'thread:p1']);
});

test('arrange keeps what is shown in place and adds the new at the end', () => {
  const shown = arrange(
    threads({
      a: [
        ['a1', 30],
        ['a2', 40],
      ],
      b: [['b1', 50]],
      gone: [['g1', 55]],
    }),
    null
  );
  const next = threads({
    fresh: [['f1', 1]],
    b: [['b1', 50]],
    a: [
      ['a3', 2],
      ['a1', 30, { readAt: ago(0) }],
      ['a2', 40],
    ],
    newer: [['n1', 0]],
  });
  const arranged = arrange(next, shownKeys(shown));
  assert.deepEqual(keys(arranged), ['thread:a', 'thread:b', 'thread:newer', 'thread:fresh']);
  assert.deepEqual(rowUris(arranged[0]), ['a1', 'a2', 'a3']);
});

test('arrange places the same reply in two watches per group', () => {
  const same = ['r1', 10];
  const shown = arrange(threads({ a: [['old', 20], same], b: [same, ['old', 20]] }), null);
  shown[1].rows.reverse();
  const arranged = arrange(
    threads({ a: [['old', 20], same], b: [same, ['old', 20]] }),
    shownKeys(shown)
  );
  assert.deepEqual(arranged.map(rowUris), shown.map(rowUris));
});

test('shownKeys lists group keys and their rows in order', () => {
  const groups = build({
    watches: [watch('p1', { reposts: { unseen: [repost('dan', 1)] } })],
    announced: announced(1),
  });
  assert.deepEqual(shownKeys(arrange(groups, null)), [
    'thread:p1',
    'thread:p1 repost:did:plc:dan',
    'trending',
    'trending trend:t0',
  ]);
});

test('rowId names a row in its group', () => {
  const [group] = threads({ a: [['a1', 1]] });
  assert.equal(
    rowId(group, group.rows[0]),
    'thread:a reply:at://did:plc:bob/app.bsky.feed.post/a1'
  );
});

test('stored URLs that are not app paths become #', () => {
  const [thread, topicGroup] = build({
    watches: [watch('p1', { url: 'javascript:alert(1)', unseen: [reply('r1', 1)] })],
    topics: [topic('x y', [post('a', 2)])],
  });
  assert.equal(thread.href, '#');
  assert.equal(topicGroup.href, '#');
});

test('a topic also has its name alone', () => {
  const [group] = build({ topics: [topic('fed', [post('a', 2)])] });
  assert.equal(group.title, 'Topic: Name fed');
  assert.equal(group.name, 'Name fed');
});

test('taskGroups gives the groups with unread items, the one with the newest first', () => {
  const groups = threads({
    a: [['a1', 20]],
    b: [['b1', 10]],
    read: [['r1', 1, { readAt: ago(0) }]],
  });
  assert.deepEqual(keys(taskGroups(groups, [])), ['thread:b', 'thread:a']);
  const partlyRead = threads({
    a: [
      ['a1', 1, { readAt: ago(0) }],
      ['a2', 30],
    ],
    b: [['b1', 10]],
  });
  assert.deepEqual(keys(taskGroups(partlyRead, [])), ['thread:b', 'thread:a']);
});

test('taskGroups puts new groups first and leaves the others in their order', () => {
  const groups = threads({ a: [['a1', 20]], b: [['b1', 1]], c: [['c1', 5]], d: [['d1', 3]] });
  const before = ['thread:a', 'thread:gone', 'thread:b'];
  assert.deepEqual(keys(taskGroups(groups, before)), [
    'thread:d',
    'thread:c',
    'thread:a',
    'thread:b',
  ]);
});

test('fitCount leaves room for the button for the rest, if there is a rest', () => {
  const cases = [
    [3, 296, 3],
    [3, 295, 2],
    [5, 340, 3],
    [5, 339, 2],
    [1, 95, 0],
    [2, 20, 0],
    [0, 500, 0],
  ];
  for (const [total, width, expected] of cases) {
    assert.equal(fitCount(total, width), expected, `${total} in ${width}px`);
  }
});

/** A reply at a path, by the author of the post it answers if that isn't the watched one. */
const at = (rkey, minsAgo, path, extra = {}) =>
  reply(rkey, minsAgo, { path, ...(path.length > 0 && { to: `${path.at(-1)}.test` }), ...extra });
const thread = (unseen, more = {}) => build({ watches: [watch('p1', { unseen, ...more })] });
/** Each row as its rkey after a dot for each level it is in, with who it says it answers. */
const tree = ([group]) =>
  group.rows.map(({ rkey, depth = 0, to }) => `${'.'.repeat(depth)}${rkey}${to && ` to ${to}`}`);

test('replies are below the ones they answer, oldest first, in the conversation newest last', () => {
  const groups = thread([
    at('dan', 9, []),
    at('bob', 12, []),
    at('carol', 8, ['bob']),
    at('later', 3, ['bob']),
    at('bob2', 2, ['bob', 'carol']),
  ]);
  assert.deepEqual(tree(groups), ['bob', '.carol', '..bob2', '.later', 'dan']);
  assert.equal(groups[0].newestMs, NOW_MS - 2 * MIN);
});

test('a reply to a post that is not listed says whose that is, one level below the line', () => {
  const groups = thread([
    at('fay', 5, ['erin']),
    at('gus', 4, ['erin', 'fay']),
    at('bob', 12, []),
    at('deep', 8, ['bob', 'x', 'y']),
    // From an older version: nothing is known of the post it answers
    at('unnamed', 20, ['z'], { to: undefined }),
    reply('unplaced', 30),
    at('did', 40, ['z'], { to: 'did:plc:zed' }),
  ]);
  assert.deepEqual(tree(groups), [
    '.fay to @erin.test',
    '..gus',
    'bob',
    '..deep to @y.test',
    'unnamed',
    'unplaced',
    '.did to did:plc:zed',
  ]);
});

test('replies whose stored paths make a circle are all listed', () => {
  const groups = thread([at('a', 1, ['b']), at('b', 2, ['a']), at('c', 3, ['c'])]);
  assert.equal(groups[0].rows.length, 3);
});

/** What the open panel shows once it has shown these, one after the other. */
function shownAfter(...steps) {
  let order = null;
  let groups;
  for (const step of steps) {
    groups = arrange(thread(step), order);
    order = extendOrder(order ?? [], shownKeys(groups));
  }
  return tree(groups);
}

test('while the panel is open conversations keep their places, and new replies go to theirs', () => {
  const bob = at('bob', 12, []);
  const dan = at('dan', 9, []);
  const carol = at('carol', 8, ['bob']);
  const before = [bob, dan, carol];
  assert.deepEqual(shownAfter(before), ['bob', '.carol', 'dan']);
  assert.deepEqual(
    shownAfter(before, [
      ...before,
      at('late', 1, ['dan']),
      at('first', 0, []),
      at('between', 10, ['bob']),
      at('last', 0, ['bob']),
    ]),
    ['bob', '.between', '.carol', '.last', 'dan', '.late', 'first']
  );
});

test('what is below a removed reply stays where it is, also below new ones', () => {
  const bob = at('bob', 12, []);
  const x = at('x', 11, ['bob']);
  const x1 = at('x1', 10, ['bob', 'x']);
  const x2 = at('x2', 5, ['bob', 'x']);
  const y = at('y', 7, ['bob']);
  const dan = at('dan', 6, []);
  const all = [bob, x, x1, x2, y, dan];
  assert.deepEqual(shownAfter(all), ['bob', '.x', '..x1', '..x2', '.y', 'dan']);
  assert.deepEqual(shownAfter(all, [bob, x1, x2, y, dan]), [
    'bob',
    '..x1 to @x.test',
    '..x2 to @x.test',
    '.y',
    'dan',
  ]);
  // Back again, as by Undo
  assert.deepEqual(shownAfter(all, [bob, x1, x2, y, dan], all), shownAfter(all));
  // One that came while the panel was open keeps the place of its conversation
  const late = at('late', 1, ['bob']);
  const old = at('old', 20, []);
  assert.deepEqual(shownAfter([bob, old], [bob, old, late], [old, late]), [
    '.late to @bob.test',
    'old',
  ]);
});

test('extendOrder puts new keys after what they follow, past what is gone', () => {
  assert.deepEqual(extendOrder([], ['a', 'b']), ['a', 'b']);
  assert.deepEqual(extendOrder(['a', 'gone', 'b'], ['a', 'new', 'b', 'end']), [
    'a',
    'gone',
    'new',
    'b',
    'end',
  ]);
  assert.deepEqual(extendOrder(['a'], ['first', 'a']), ['first', 'a']);
  // What is shown in another order now has its places in that one
  assert.deepEqual(extendOrder(['a', 'b', 'gone', 'c'], ['a', 'c', 'b']), ['a', 'c', 'b', 'gone']);
});

const ME = 'did:plc:me';
const postUri = (rkey, did = ME) => `at://${did}/app.bsky.feed.post/${rkey}`;
const COLLECTIONS = { like: 'feed.like', repost: 'feed.repost', follow: 'graph.follow' };

/** A NewsItem of somebody, as NewsService gives it. */
function news(kind, who, minsAgo, extra = {}) {
  const did = `did:plc:${who}`;
  const rkey = extra.rkey ?? `${kind}${minsAgo}`;
  const isPost = !COLLECTIONS[kind];
  const uri = `at://${did}/app.bsky.${COLLECTIONS[kind] ?? 'feed.post'}/${rkey}`;
  return {
    id: uri,
    reason: kind,
    kind,
    author: { did, handle: `${who}.test`, name: who.toUpperCase(), avatar: '' },
    uri,
    subjectUri: kind === 'follow' ? '' : postUri('mine'),
    parentUri: '',
    snippet: isPost ? `text ${rkey}` : '',
    at: ago(minsAgo * MIN),
    isRead: false,
    isShown: true,
    ...extra,
  };
}
const view = (text, who = 'me') => ({
  author: { did: `did:plc:${who}`, handle: `${who}.test` },
  record: { text },
});

test('likes and reposts of one post are one group, which names each account once', () => {
  const [group, ...rest] = build({
    news: [
      news('like', 'dan', 2),
      news('repost', 'erin', 3),
      news('repost', 'dan', 4),
      news('like', 'finn', 5, { subjectUri: postUri('other') }),
    ],
    subjectOf: (uri) => (uri === postUri('mine') ? view('First\n words') : undefined),
  });
  assert.equal(rest.length, 1);
  assert.equal(group.key, `likes:${postUri('mine')}`);
  assert.equal(group.kind, 'likes');
  assert.equal(group.title, '1 like and 2 reposts');
  assert.equal(group.snippet, 'First words');
  assert.equal(group.names, '@dan.test · @erin.test');
  assert.equal(group.href, `/profile/${ME}/post/mine`);
  assert.equal(group.postUri, postUri('mine'));
  assert.equal(group.time, '2m');
  assert.deepEqual(
    group.rows.map((r) => [r.kind, r.name, r.label, r.href, r.uri, r.time, r.isRead]),
    [
      ['like', 'DAN', 'Liked', '/profile/dan.test', '', '2m', false],
      ['repost', 'ERIN', 'Reposted', '/profile/erin.test', '', '3m', false],
      ['repost', 'DAN', 'Reposted', '/profile/dan.test', '', '4m', false],
    ]
  );
  assert.equal(group.rows[0].newsId, news('like', 'dan', 2).id);
  assert.equal(rest[0].title, '1 like');
  // Not known yet
  assert.equal(rest[0].snippet, '');
});

test('titles count likes and reposts', () => {
  const titleOf = (...kinds) =>
    build({ news: kinds.map((kind, i) => news(kind, `a${i}`, i)) })[0].title;
  assert.equal(titleOf('like', 'like', 'like'), '3 likes');
  assert.equal(titleOf('like', 'repost', 'like'), '2 likes and 1 repost');
  assert.equal(titleOf('repost'), '1 repost');
  assert.equal(titleOf('follow'), '1 new follower');
  assert.equal(titleOf('follow', 'follow'), '2 new followers');
});

test('a heading says that a liked post is deleted or has no text, and leads on', () => {
  const groupOf = (subject) =>
    build({ news: [news('like', 'dan', 1)], subjectOf: () => subject })[0];
  assert.equal(groupOf(null).snippet, 'Deleted post');
  assert.equal(groupOf(null).postUri, undefined);
  assert.equal(groupOf(view(' ')).snippet, 'Post without text');
});

test("a like of the reader's repost names whose post it is, and never says it is theirs", () => {
  const item = news('like', 'dan', 1, {
    reason: 'like-via-repost',
    subjectUri: postUri('theirs', 'did:plc:gita'),
  });
  const groups = build({
    news: [
      item,
      news('repost', 'erin', 2, {
        ...item,
        ...news('repost', 'erin', 2),
        reason: 'repost-via-repost',
        subjectUri: item.subjectUri,
      }),
    ],
    subjectOf: () => view('Their words', 'gita'),
  });
  assert.equal(groups[0].snippet, '@gita.test: Their words');
  assert.deepEqual(
    groups[0].rows.map((r) => [r.label, r.action]),
    [
      ['Liked your repost', 'liked your repost'],
      ['Reposted your repost', 'reposted your repost'],
    ]
  );
  assert.ok(!JSON.stringify(groups).includes('your post'));
});

test('a liked feed is no deleted post', () => {
  const subjectUri = `at://${ME}/app.bsky.feed.generator/cats`;
  const asked = [];
  const [group] = build({
    news: [news('like', 'dan', 1, { subjectUri })],
    subjectOf: (uri) => asked.push(uri) && null,
  });
  assert.deepEqual(asked, []);
  assert.equal(group.snippet, 'Your feed');
  assert.equal(group.href, `/profile/${ME}/feed/cats`);
  assert.equal(group.postUri, undefined);
  assert.equal(group.rows[0].action, 'liked your feed');
  const [none] = build({ news: [news('like', 'dan', 1, { subjectUri: '' })] });
  assert.equal(none.href, '#');
});

test('new followers are one group, and one through a starter pack says so', () => {
  const [group] = build({
    news: [
      news('follow', 'ines', 1),
      news('follow', 'jo', 2, { reason: 'starterpack-joined' }),
      news('follow', 'kim', 3, {
        author: { did: 'did:plc:kim', handle: 'handle.invalid', name: '', avatar: '' },
      }),
    ],
  });
  assert.equal(group.key, 'followers');
  assert.equal(group.title, '3 new followers');
  assert.equal(group.names, '@ines.test · @jo.test · did:plc:kim');
  assert.deepEqual(
    group.rows.map((r) => [r.label, r.name, r.handle, r.href]),
    [
      ['', 'INES', '@ines.test', '/profile/ines.test'],
      ['Joined your starter pack', 'JO', '@jo.test', '/profile/jo.test'],
      ['', 'did:plc:kim', '', '/profile/did:plc:kim'],
    ]
  );
});

test('replies, mentions and quotes are one group of posts', () => {
  const [group] = build({
    news: [news('reply', 'gita', 5), news('mention', 'hugo', 9), news('quote', 'ines', 12)],
  });
  assert.equal(group.key, 'answers');
  assert.equal(group.title, '3 replies, mentions and quotes');
  assert.equal(group.names, '@gita.test · @hugo.test · @ines.test');
  const [first] = group.rows;
  assert.equal(first.key, `reply:${first.uri}`);
  assert.equal(first.uri, 'at://did:plc:gita/app.bsky.feed.post/reply5');
  assert.equal(first.rkey, 'reply5');
  assert.equal(first.href, '/profile/gita.test/post/reply5');
  assert.equal(first.snippet, 'text reply5');
  assert.equal(first.newsId, first.uri);
  assert.deepEqual(
    group.rows.map((r) => [r.kind, r.above, r.depth]),
    [
      ['reply', null, 0],
      ['mention', null, 0],
      ['quote', null, 0],
    ]
  );
});

test('the title of the answers counts what is listed, until all of it is read', () => {
  const titleOf = (...items) => build({ news: items })[0].title;
  const read = { isRead: true };
  assert.equal(titleOf(news('reply', 'a', 1)), '1 reply');
  assert.equal(titleOf(news('mention', 'a', 1), news('mention', 'b', 2)), '2 mentions');
  assert.equal(titleOf(news('reply', 'a', 1), news('quote', 'b', 2, read)), '2 replies and quotes');
  assert.equal(
    titleOf(news('reply', 'a', 1, read), news('quote', 'b', 2, read)),
    'Replies and quotes'
  );
});

test('an answer is below the one it answers, if that is listed', () => {
  const top = news('reply', 'gita', 9, { rkey: 'top' });
  const below = news('mention', 'hugo', 3, { rkey: 'below', parentUri: top.uri });
  const third = news('reply', 'ines', 2, { rkey: 'third', parentUri: below.uri });
  const other = news('reply', 'jo', 5, { rkey: 'other', parentUri: postUri('mine') });
  const list = (items) => build({ news: items })[0].rows.map((r) => [r.rkey, r.depth, r.to]);
  assert.deepEqual(list([third, below, other, top]), [
    ['top', 0, ''],
    ['below', 1, ''],
    ['third', 2, ''],
    ['other', 0, ''],
  ]);
  assert.deepEqual(list([third, other, top]), [
    ['third', 0, ''],
    ['other', 0, ''],
    ['top', 0, ''],
  ]);
  // Posts that answer each other can't be real, but must not hang the page
  assert.equal(list([{ ...top, parentUri: third.uri }, below, third]).length, 3);
  // While the list is open a late one goes to its place
  const keys = shownKeys(build({ news: [other, top] }));
  const [group] = arrange(build({ news: [below, other, top] }), keys);
  assert.deepEqual(rowUris(group), ['other', 'top', 'below']);
});

test('each answer counts, a post that was liked and the followers once each', () => {
  const likes = Array.from({ length: 200 }, (_, i) => news('like', `a${i}`, i + 1));
  const groups = build({
    news: [
      ...likes,
      news('like', 'z', 1, { subjectUri: postUri('other') }),
      news('follow', 'ines', 1),
      news('follow', 'jo', 2),
      news('reply', 'gita', 5),
      news('mention', 'hugo', 9),
      news('quote', 'kim', 9, { isRead: true }),
    ],
  });
  assert.equal(groups.length, 4);
  assert.equal(summarize(groups).count, 1 + 1 + 1 + 2);
  const popular = groups.find((g) => g.key === `likes:${postUri('mine')}`);
  assert.equal(popular.title, '200 likes');
  assert.ok(popular.names.endsWith('@a19.test · 180 more'), popular.names);
});

test('likes and followers start collapsed, answers expanded', () => {
  const folds = { expanded: new Set(), collapsed: new Set() };
  const groups = build({
    news: [news('like', 'dan', 1), news('follow', 'ines', 1), news('reply', 'gita', 5)],
  });
  const state = Object.fromEntries(groups.map((g) => [g.kind, isGroupExpanded(g, folds)]));
  assert.deepEqual(state, { likes: false, followers: false, answers: true });
  for (const { kind, key } of groups) assert.equal(startsCollapsed(key), kind !== 'answers');
  for (const key of ['trending', 'thread:a']) assert.equal(startsCollapsed(key), false);
  assert.equal(startsCollapsed('topic:a'), true);
});

test('an author without a usable name or handle has neither in a row', () => {
  const answer = (author) =>
    build({ news: [news('reply', 'dan', 1, { author: { did: 'did:plc:dan', ...author } })] })[0];
  const blank = answer({ handle: 'dan.test', name: '  ', avatar: '' }).rows[0];
  assert.deepEqual([blank.name, blank.handle], ['dan.test', '@dan.test']);
  const invalid = answer({ handle: 'handle.invalid', name: 'Dan', avatar: '' });
  assert.deepEqual([invalid.rows[0].name, invalid.rows[0].handle], ['Dan', '']);
  assert.match(invalid.rows[0].href, /^\/profile\/did:plc:dan\/post\//);
  const neither = answer({ handle: 'handle.invalid', name: ' ', avatar: '' });
  assert.equal(neither.rows[0].name, 'did:plc:dan');
  assert.equal(neither.names, 'did:plc:dan');
  const liked = { author: { did: 'did:plc:dan', handle: 'handle.invalid', name: ' ' } };
  assert.equal(build({ news: [news('like', 'dan', 1, liked)] })[0].rows[0].name, 'did:plc:dan');
});
