import test from 'node:test';
import assert from 'node:assert/strict';
import { barItems, openPostHtml, summaryHtml, toggleLabel } from '../../src/bar/barHtml.js';

function row(n, extra = {}) {
  return {
    key: `reply:at://did:plc:bob/app.bsky.feed.post/r${n}`,
    kind: 'reply',
    uri: `at://did:plc:bob/app.bsky.feed.post/r${n}`,
    rkey: `r${n}`,
    href: `/profile/bob.test/post/r${n}`,
    name: 'Bob',
    handle: '@bob.test',
    snippet: `text ${n}`,
    time: '5m',
    atMs: n,
    isRead: false,
    ...extra,
  };
}

function group(rows, extra = {}) {
  return {
    key: 'thread:p1',
    kind: 'thread',
    title: 'Thread by @alice.test',
    snippet: 'the post',
    href: '/profile/alice.test/post/p1',
    unread: rows.filter((r) => !r.isRead).length,
    newestMs: 0,
    rows,
    ...extra,
  };
}

const rows = (count, extra) => Array.from({ length: count }, (_, i) => row(i + 1, extra));
const topic = (count, extra) =>
  group(rows(count, { kind: 'topicPost' }), {
    key: 'topic:fed',
    kind: 'topic',
    title: 'Topic: Fed',
    snippet: '',
    ...extra,
  });
const NOTHING_CHOSEN = { expanded: new Set(), shown: new Map() };
const items = (groups, view = {}) => barItems(groups, { ...NOTHING_CHOSEN, ...view });
const ids = (list) => list.map((item) => item.id);

const HOSTILE = '"><img src=x onerror=alert(1)>\'';
const assertEscaped = (html) => {
  assert.ok(!html.includes('<img'), html);
  assert.ok(html.includes('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;&#39;'), html);
};

test('names, handles, snippets, titles and keys are escaped', () => {
  for (const field of ['key', 'name', 'handle', 'snippet', 'time', 'href']) {
    assertEscaped(items([group([row(1, { [field]: HOSTILE })])])[1].html);
  }
  for (const field of ['key', 'title', 'snippet', 'href']) {
    assertEscaped(items([group([row(1)], { [field]: HOSTILE })])[0].html);
  }
  assertEscaped(items([topic(1, { title: HOSTILE })])[0].html);
  const summary = { count: 1, isOpen: false, groups: [], newest: row(1, { snippet: HOSTILE }) };
  assertEscaped(summaryHtml(summary));
  assertEscaped(summaryHtml({ ...summary, newest: row(1, { handle: HOSTILE }) }));
  const trending = group([], { kind: 'trending', title: HOSTILE });
  assertEscaped(summaryHtml({ ...summary, newest: null, groups: [trending] }));
});

test('a heading and its rows carry their keys, a row together with its group', () => {
  const [heading, first] = items([group(rows(2))]);
  const uri = 'at://did:plc:bob/app.bsky.feed.post/r1';
  assert.equal(heading.id, 'thread:p1');
  assert.ok(heading.html.includes('data-bar-key="thread:p1"'));
  assert.equal(first.id, `thread:p1 reply:${uri}`);
  assert.ok(first.html.includes(`data-bar-key="thread:p1 reply:${uri}"`));
  assert.equal(first.row.uri, uri);
  assert.equal(first.group.key, 'thread:p1');
});

test('10 rows show first, then as many more as were asked for', () => {
  const groups = [group(rows(25))];
  const first = items(groups);
  assert.equal(first.length, 1 + 10 + 1);
  assert.equal(first.at(-1).id, 'more thread:p1');
  assert.ok(first.at(-1).html.includes('Show 10 more'));
  const second = items(groups, { shown: new Map([['thread:p1', 20]]) });
  assert.equal(second.length, 1 + 20 + 1);
  assert.ok(second.at(-1).html.includes('Show 5 more'));
  assert.equal(items(groups, { shown: new Map([['thread:p1', 30]]) }).length, 1 + 25);
  assert.equal(items([group(rows(10))]).length, 1 + 10);
});

test('a topic lists its posts only once expanded', () => {
  const [heading, ...others] = items([topic(12)]);
  assert.deepEqual(others, []);
  assert.ok(heading.html.includes('aria-expanded="false"'));
  assert.ok(heading.html.includes('12 new posts'));
  const open = items([topic(12)], { expanded: new Set(['topic:fed']) });
  assert.equal(open.length, 1 + 10 + 1);
  assert.ok(open[0].html.includes('aria-expanded="true"'));
});

test('a thread heading says what is new in it, leaving out what was read', () => {
  const mixed = [
    row(1),
    row(2),
    row(3, { isRead: true }),
    row(4, { kind: 'quote', key: 'quote:x' }),
    row(5, { kind: 'repost', key: 'repost:y' }),
  ];
  const [heading] = items([group(mixed)]);
  assert.ok(heading.html.includes('2 new replies, 1 repost, 1 quote'), heading.html);
  const [read] = items([group([row(1, { isRead: true })])]);
  assert.ok(!read.html.includes('new repl'));
});

test('a read row says so, and quotes and reposts say what they are', () => {
  const list = items([
    group([
      row(1),
      row(2, { isRead: true }),
      row(3, { kind: 'quote' }),
      row(4, { kind: 'repost' }),
    ]),
  ]).map((item) => item.html);
  assert.deepEqual(
    list.map((html) => html.includes('bsky-nav-bar-read')),
    [false, false, true, false, false]
  );
  assert.ok(list[2].includes('>Read<'));
  assert.ok(list[3].includes('>Quoted<'));
  assert.ok(list[4].includes('>Reposted<'));
});

test('the trending line has no rows', () => {
  const trending = group([], { key: 'trending', kind: 'trending', title: '3 new trending topics' });
  assert.deepEqual(ids(items([trending])), ['trending']);
});

test('the summary gives the count and the newest item, or only the count while open', () => {
  const summary = { count: 5, isOpen: false, groups: [], newest: row(1) };
  const text = (html) =>
    html
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  assert.equal(text(summaryHtml(summary)), '5 new @bob.test: “text 1”');
  assert.equal(text(summaryHtml({ ...summary, isOpen: true })), '5 new');
  const repost = row(1, { kind: 'repost', snippet: '' });
  assert.equal(text(summaryHtml({ ...summary, newest: repost })), '5 new @bob.test reposted');
  const noText = row(1, { snippet: '', handle: '' });
  assert.equal(text(summaryHtml({ ...summary, newest: noText })), '5 new Bob');
  const trending = group([], { kind: 'trending', title: '3 new trending topics' });
  assert.equal(
    text(summaryHtml({ ...summary, count: 1, newest: null, groups: [trending] })),
    '1 new 3 new trending topics'
  );
  for (const isOpen of [true, false]) {
    assert.equal(summaryHtml({ ...summary, count: 0, newest: null, groups: [], isOpen }), '');
  }
});

test('the name of the button says how many are new, or that nothing is', () => {
  const summary = { count: 5, newest: row(1), groups: [], isOpen: false };
  assert.equal(toggleLabel(summary), "What's new, 5 new, @bob.test: “text 1”");
  assert.equal(toggleLabel({ ...summary, isOpen: true }), "What's new, 5 new");
  const nothing = { count: 0, newest: null, groups: [], isOpen: false };
  assert.equal(toggleLabel(nothing), "What's new, nothing new");
});

test('the row being read is not shown as read, the others are', () => {
  const list = items([group(rows(2, { isRead: true }))], { readingId: 'thread:p1 ' + row(1).key });
  assert.ok(!list[1].html.includes('bsky-nav-bar-read"'));
  assert.ok(!list[1].html.includes('>Read<'));
  assert.ok(list[2].html.includes('bsky-nav-bar-read"'));
  assert.ok(list[2].html.includes('>Read<'));
});

test('what is below a row being read is escaped', () => {
  for (const field of ['name', 'snippet', 'href']) {
    assertEscaped(openPostHtml(row(1, { [field]: HOSTILE })));
  }
});
