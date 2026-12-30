import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WATCHED_EMPTY_MESSAGE,
  safeAppPath,
  buildWatchedEntries,
  watchedPanelHtml,
} from '../../src/watch/watchedList.js';
import { NEEDS_LOGIN_MESSAGE } from '../../src/watch/watchCopy.js';

const NOW_MS = Date.parse('2026-11-27T12:00:00.000Z');
const MIN = 60000;
const ago = (ms) => new Date(NOW_MS - ms).toISOString();

function reply(rkey, handle, minsAgo, text, name = '') {
  return {
    uri: `at://did:plc:${handle}/app.bsky.feed.post/${rkey}`,
    rkey,
    authorDid: `did:plc:${handle}`,
    authorHandle: `${handle}.test`,
    authorName: name,
    authorAvatar: '',
    text,
    indexedAt: ago(minsAgo * MIN),
  };
}

function record(postId, overrides = {}) {
  return {
    postId,
    url: `/profile/owner.test/post/${postId}`,
    uri: null,
    authorDid: 'did:plc:owner',
    authorHandle: 'owner.test',
    snippet: `post ${postId}`,
    watchedAt: ago(3 * 60 * MIN),
    updatedAt: ago(0),
    lastActivityAt: ago(0),
    removedAt: null,
    baselined: true,
    knownBefore: null,
    known: [],
    unseen: [],
    unavailable: false,
    ...overrides,
  };
}

test('empty-state copy is the spec text', () => {
  assert.equal(
    WATCHED_EMPTY_MESSAGE,
    'No watched threads. Press w on a post, or click its bell, to watch it for new replies and quotes.'
  );
});

test('safeAppPath keeps app paths and refuses anything else', () => {
  assert.equal(safeAppPath('/profile/a.test/post/1'), '/profile/a.test/post/1');
  assert.equal(safeAppPath('/profile/a/post/b'), '/profile/a/post/b');
  // Both resolve to https://evil.example/x: a backslash reads as / and tabs/newlines are dropped
  assert.equal(safeAppPath('/\\evil.example/x'), '#');
  assert.equal(safeAppPath('/\t/evil.example/x'), '#');
  assert.equal(safeAppPath('/\n/evil.example/x'), '#');
  assert.equal(safeAppPath('//evil'), '#');
  assert.equal(safeAppPath('javascript:alert(1)'), '#');
  assert.equal(safeAppPath('//evil.example/x'), '#');
  assert.equal(safeAppPath('https://evil.example/'), '#');
  assert.equal(safeAppPath(null), '#');
});

test('buildWatchedEntries keeps the given order and builds the view model', () => {
  const a = record('a', { unseen: [reply('r1', 'alice', 10, 'first', 'Alice')] });
  const b = record('b', { authorHandle: null, unavailable: true });
  const entries = buildWatchedEntries([a, b], NOW_MS);
  assert.deepEqual(
    entries.map((e) => e.postId),
    ['a', 'b']
  );
  assert.deepEqual(entries[0], {
    postId: 'a',
    kinds: { replies: true, reposts: false, quotes: false },
    depth: null,
    href: '/profile/owner.test/post/a',
    author: '@owner.test',
    snippet: 'post a',
    watchedLabel: 'Watched 3h',
    unavailable: false,
    replies: [
      {
        href: '/profile/alice.test/post/r1',
        name: 'Alice',
        handle: '@alice.test',
        text: 'first',
        time: '10m',
        isRead: false,
      },
    ],
    quotes: [],
    reposts: [],
    summary: '1 new reply',
  });
  // No handle: fall back to the DID; unavailable is carried through
  assert.equal(entries[1].author, 'did:plc:owner');
  assert.equal(entries[1].unavailable, true);
  assert.deepEqual(entries[1].replies, []);
});

test('a reply without a display name shows its handle as the name', () => {
  const [entry] = buildWatchedEntries(
    [record('a', { unseen: [reply('r1', 'bob', 1, 'x')] })],
    NOW_MS
  );
  assert.equal(entry.replies[0].name, 'bob.test');
});

test('panel: empty state, with the login notice when there is no API', () => {
  const withApi = watchedPanelHtml({ entries: [], hasApi: true });
  assert.ok(withApi.includes(WATCHED_EMPTY_MESSAGE));
  assert.ok(!withApi.includes(NEEDS_LOGIN_MESSAGE));

  const noApi = watchedPanelHtml({ entries: [], hasApi: false });
  assert.ok(noApi.includes(WATCHED_EMPTY_MESSAGE));
  assert.ok(noApi.includes(NEEDS_LOGIN_MESSAGE));
});

test('panel: login notice also shows above a non-empty list', () => {
  const entries = buildWatchedEntries([record('a')], NOW_MS);
  const html = watchedPanelHtml({ entries, hasApi: false });
  assert.ok(html.includes(NEEDS_LOGIN_MESSAGE));
  assert.ok(!html.includes(WATCHED_EMPTY_MESSAGE));
  assert.ok(html.indexOf(NEEDS_LOGIN_MESSAGE) < html.indexOf('data-post-id="a"'));
});

test('panel: entries in order, with copy, reply links and the right buttons', () => {
  const entries = buildWatchedEntries(
    [
      record('a', { unseen: [reply('r1', 'alice', 5, 'hello there', 'Alice')] }),
      record('b'),
      record('c', { unavailable: true }),
    ],
    NOW_MS
  );
  const html = watchedPanelHtml({ entries, hasApi: true });
  const order = [...html.matchAll(/data-post-id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['a', 'b', 'c']);

  const parts = html.split('data-post-id=');
  const [, a, b, c] = parts;
  assert.ok(a.includes('href="/profile/owner.test/post/a"'));
  assert.ok(a.includes('@owner.test'));
  assert.ok(a.includes('Watched 3h'));
  assert.ok(a.includes('href="/profile/alice.test/post/r1"'));
  assert.ok(a.includes('hello there'));
  assert.ok(a.includes('5m'));
  assert.ok(a.includes('>Mark seen<'));
  assert.ok(a.includes('>Stop watching<'));

  assert.ok(!b.includes('Mark seen'));
  assert.ok(b.includes('>Stop watching<'));
  assert.ok(!b.includes('Post unavailable'));

  assert.ok(c.includes('Post unavailable'));
});

test('panel: escapes every piece of user text', () => {
  const evil = '<img src=x onerror=alert(1)>"\'&';
  const entries = buildWatchedEntries(
    [
      record('p"1', {
        authorHandle: evil,
        snippet: evil,
        url: '/profile/x/post/"><script>',
        unseen: [{ ...reply('r"1', 'alice', 1, evil, evil), authorHandle: evil }],
      }),
    ],
    NOW_MS
  );
  const html = watchedPanelHtml({ entries, hasApi: true });
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('p"1'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;'));
});

test('reposts and quotes get their own lists, a summary and Mark seen', () => {
  const quote = reply('q1', 'carol', 4, 'look at this', 'Carol');
  const watch = record('a', {
    quotes: { count: 1, known: [quote.uri], knownBefore: null, unseen: [quote] },
    reposts: {
      count: 2,
      known: ['did:plc:dave'],
      unseen: [
        { did: 'did:plc:dave', handle: 'dave.test', name: '<Dave>', avatar: '', foundAt: ago(MIN) },
      ],
    },
  });
  const [entry] = buildWatchedEntries([watch], NOW_MS);
  assert.equal(entry.summary, '1 new repost, 1 quote');
  assert.deepEqual(entry.reposts, [
    { href: '/profile/dave.test', name: '<Dave>', handle: '@dave.test', time: '1m' },
  ]);
  assert.equal(entry.quotes[0].href, '/profile/carol.test/post/q1');

  const html = watchedPanelHtml({ entries: [entry], hasApi: true });
  assert.ok(html.includes('bsky-nav-watched-entry-unseen'));
  assert.ok(html.includes('bsky-nav-watched-quotes'));
  assert.ok(html.includes('bsky-nav-watched-reposts'));
  assert.ok(html.includes('&lt;Dave&gt;'), 'names are escaped');
  assert.ok(html.includes('Reposted'));
  assert.ok(html.includes('Quoted'));
  assert.ok(html.includes('data-watched-action="mark-seen"'));
  assert.ok(html.includes('1 new repost, 1 quote'));
});

test('an older record without reposts or quotes builds empty lists', () => {
  const [entry] = buildWatchedEntries([record('a')], NOW_MS);
  assert.deepEqual(entry.reposts, []);
  assert.deepEqual(entry.quotes, []);
  assert.equal(entry.summary, '');
  const html = watchedPanelHtml({ entries: [entry], hasApi: true });
  assert.ok(!html.includes('bsky-nav-watched-entry-unseen'));
  assert.ok(!html.includes('mark-seen'));
});

test('each entry carries its kinds: its own, else the defaults given', () => {
  const own = record('a', { kinds: { replies: false, reposts: true, quotes: false } });
  const old = record('b');
  const entries = buildWatchedEntries([own, old], NOW_MS, { reposts: false, quotes: true });
  assert.deepEqual(entries[0].kinds, { replies: false, reposts: true, quotes: false });
  assert.deepEqual(entries[1].kinds, { replies: true, reposts: false, quotes: true });
});

test('panel: a Replies / Reposts / Quotes checkbox per entry, checked by its kinds', () => {
  const [entry] = buildWatchedEntries(
    [record('a', { kinds: { replies: false, reposts: true, quotes: true } })],
    NOW_MS
  );
  const html = watchedPanelHtml({ entries: [entry], hasApi: true });
  const box = (kind) =>
    new RegExp(`<input type="checkbox" data-watched-kind="${kind}"( checked)?>`).exec(html);
  assert.equal(box('replies')?.[1], undefined);
  assert.equal(box('reposts')?.[1], ' checked');
  assert.equal(box('quotes')?.[1], ' checked');
  assert.match(html, /<legend class="bsky-nav-watched-kinds-legend">Watch for<\/legend>/);
});

test('panel: how deep each watch goes, with "All levels" only until one is chosen', () => {
  const depthOf = (more) => {
    const entries = buildWatchedEntries([record('a', more)], NOW_MS);
    const html = watchedPanelHtml({ entries, hasApi: true });
    const [, attrs, options] = /<select data-watched-depth([^>]*)>(.*?)<\/select>/s.exec(html);
    const texts = [...options.matchAll(/<option value="(\d?)"( selected)?>([^<]*)</g)];
    return { attrs, options: texts.map(([, value, on, text]) => [value, text, Boolean(on)]) };
  };
  const levels = (chosen) => [
    ['1', 'Direct replies', chosen === 1],
    ['2', '2 levels', chosen === 2],
    ['3', '3 levels', chosen === 3],
  ];
  assert.deepEqual(depthOf({}), { attrs: '', options: [['', 'All levels', true], ...levels()] });
  const set = { depth: 2, depthAt: new Date(NOW_MS).toISOString() };
  assert.deepEqual(depthOf(set), { attrs: '', options: levels(2) });
  const kinds = { replies: false, reposts: true, quotes: false };
  assert.equal(depthOf({ ...set, kinds }).attrs, ' disabled');
});

test('read replies and quotes stay listed, marked as read, and are not counted', () => {
  const read = (post) => ({ ...post, readAt: ago(MIN) });
  const watch = record('a', {
    unseen: [read(reply('r1', 'alice', 10, 'one')), reply('r2', 'bob', 5, 'two')],
    quotes: {
      count: 1,
      known: [],
      knownBefore: null,
      unseen: [read(reply('q1', 'carol', 4, 'quoting'))],
    },
  });
  const [entry] = buildWatchedEntries([watch], NOW_MS);
  assert.deepEqual(
    entry.replies.map((r) => [r.text, r.isRead]),
    [
      ['one', true],
      ['two', false],
    ]
  );
  assert.equal(entry.quotes[0].isRead, true);
  assert.equal(entry.summary, '1 new reply');
});

test('a reply or quote marked unread after it was read is listed as new', () => {
  const marked = { ...reply('r1', 'alice', 10, 'one'), readAt: ago(2 * MIN), unreadAt: ago(MIN) };
  const [entry] = buildWatchedEntries([record('a', { unseen: [marked] })], NOW_MS);
  assert.equal(entry.replies[0].isRead, false);
  assert.equal(entry.summary, '1 new reply');
});

test('replies and quotes read 24 hours ago or more are left out', () => {
  const DAY = 24 * 60 * MIN;
  const readAgo = (post, ms) => ({ ...post, readAt: ago(ms) });
  const watch = record('a', {
    unseen: [
      readAgo(reply('r1', 'alice', 3000, 'expired'), DAY),
      readAgo(reply('r2', 'bob', 3000, 'kept'), DAY - MIN),
    ],
    quotes: {
      count: 1,
      known: [],
      knownBefore: null,
      unseen: [readAgo(reply('q1', 'carol', 3000, 'old quote'), DAY + MIN)],
    },
  });
  const [entry] = buildWatchedEntries([watch], NOW_MS);
  assert.deepEqual(
    entry.replies.map((r) => r.text),
    ['kept']
  );
  assert.deepEqual(entry.quotes, []);
});

test('panel: a read row has its class and hidden "Read" text, an unread one neither', () => {
  const [entry] = buildWatchedEntries(
    [
      record('a', {
        unseen: [
          { ...reply('r1', 'alice', 10, 'one'), readAt: ago(MIN) },
          reply('r2', 'bob', 5, 'two'),
        ],
      }),
    ],
    NOW_MS
  );
  const html = watchedPanelHtml({ entries: [entry], hasApi: true });
  const [, first, second] = html.split('<li class="bsky-nav-watched-reply');
  assert.ok(first.startsWith(' bsky-nav-watched-reply-read"'));
  assert.ok(first.includes('<span class="sr-only">Read</span>'));
  assert.ok(second.startsWith('"'));
  assert.ok(!second.includes('sr-only'));
  assert.ok(html.includes('bsky-nav-watched-entry-unseen'));
  assert.ok(html.includes('mark-seen'));
});

test('panel: with only read rows, no Mark seen, no summary and no unseen bar', () => {
  const read = (post) => ({ ...post, readAt: ago(MIN) });
  const [entry] = buildWatchedEntries(
    [
      record('a', {
        unseen: [read(reply('r1', 'alice', 10, 'one'))],
        quotes: {
          count: 1,
          known: [],
          knownBefore: null,
          unseen: [read(reply('q1', 'carol', 4, 'quoting'))],
        },
      }),
    ],
    NOW_MS
  );
  const html = watchedPanelHtml({ entries: [entry], hasApi: true });
  assert.ok(html.includes('bsky-nav-watched-reply bsky-nav-watched-reply-read'));
  assert.ok(html.includes('bsky-nav-watched-quote bsky-nav-watched-reply-read'));
  assert.ok(!html.includes('mark-seen'));
  assert.ok(!html.includes('bsky-nav-watched-summary'));
  assert.ok(!html.includes('bsky-nav-watched-entry-unseen'));
});
