import test from 'node:test';
import assert from 'node:assert/strict';
import { arrange, buildGroups, rowId, shownKeys, summarize } from '../../src/bar/barModel.js';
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

test('a thread lists its replies, quote and repost in one group, newest first', () => {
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
  assert.equal(group.snippet, 'post p1');
  assert.equal(group.href, '/profile/alice.test/post/p1');
  assert.equal(group.unread, 4);
  assert.equal(group.newestMs, NOW_MS - MIN);
  assert.deepEqual(
    group.rows.map((r) => [r.kind, r.key]),
    [
      ['repost', 'repost:did:plc:dan'],
      ['reply', 'reply:at://did:plc:bob/app.bsky.feed.post/r2'],
      ['quote', 'quote:at://did:plc:bob/app.bsky.feed.post/q1'],
      ['reply', 'reply:at://did:plc:bob/app.bsky.feed.post/r1'],
    ]
  );
  const { atMs, ...row } = group.rows[1];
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
  });
  const reposted = group.rows[0];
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

test('announced topics make one line with no rows', () => {
  const [one] = build({ announced: announced(1) });
  assert.equal(one.title, '1 new trending topic');
  const [group] = build({ announced: announced(3) });
  assert.deepEqual(group, {
    key: 'trending',
    kind: 'trending',
    title: '3 new trending topics',
    snippet: '',
    href: '/notifications#watched',
    unread: 3,
    newestMs: NOW_MS - MIN,
    rows: [],
  });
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
