import test from 'node:test';
import assert from 'node:assert/strict';
import {
  barItems,
  moreTasksHtml,
  openPostHtml,
  rowBellInfo,
  summaryHtml,
  taskHtml,
  toggleLabel,
} from '../../src/bar/barHtml.js';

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
    by: '@alice.test',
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
const NOTHING_CHOSEN = { expanded: new Set(), collapsed: new Set(), shown: new Map() };
const items = (groups, view = {}) => barItems(groups, { ...NOTHING_CHOSEN, ...view });
const ids = (list) => list.map((item) => item.id);

const HOSTILE = '"><img src=x onerror=alert(1)>\'';
const assertEscaped = (html) => {
  assert.ok(!html.includes('<img'), html);
  assert.ok(html.includes('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;&#39;'), html);
};

test('names, handles, snippets, titles and keys are escaped', () => {
  for (const field of ['key', 'name', 'handle', 'snippet', 'time', 'href', 'to']) {
    assertEscaped(items([group([row(1, { [field]: HOSTILE })])])[1].html);
  }
  for (const field of ['key', 'title', 'by', 'snippet', 'href']) {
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

test("a reply's row has a bell, others don't", () => {
  const hasBell = (kind) =>
    items([group([row(1, { kind })])])[1].html.includes('class="bsky-nav-watch-btn');
  assert.deepEqual(['reply', 'quote', 'repost', 'topicPost'].map(hasBell), [
    true,
    false,
    false,
    false,
  ]);
  assert.deepEqual(rowBellInfo(row(1)), {
    postId: 'r1',
    url: '/profile/bob.test/post/r1',
    uri: 'at://did:plc:bob/app.bsky.feed.post/r1',
    authorDid: 'did:plc:bob',
    authorHandle: 'bob.test',
    snippet: 'text 1',
  });
  assert.equal(rowBellInfo(row(1, { handle: '' })).authorHandle, null);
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

const trendRow = (n, extra) =>
  row(n, {
    key: `trend:t${n}`,
    kind: 'trend',
    uri: '',
    name: `Trend ${n}`,
    handle: '',
    snippet: 'About it',
    trend: { topicId: `t${n}` },
    ...extra,
  });
const trends = (list) =>
  group(list, {
    key: 'trending',
    kind: 'trending',
    title: '2 new trending topics',
    snippet: 'Trend 1 · Trend 2',
  });

test('a trend has a bell of its own and Mute, and says whether it is watched', () => {
  const [heading, first, second] = items([
    trends([trendRow(1), trendRow(2, { isRead: true })]),
  ]).map((item) => item.html);
  assert.equal(slot(heading, 'group-snippet'), '');
  for (const [html, n, isWatched] of [
    [first, 1, false],
    [second, 2, true],
  ]) {
    assert.match(html, new RegExp(`aria-pressed="${isWatched}" aria-label="Watch Trend ${n}"`));
    assert.ok(
      html.includes(`aria-label="Mute topic: Trend ${n}"><span aria-hidden="true">🚫</span>`),
      html
    );
    assert.ok(html.includes(`aria-label="Dismiss: Trend ${n}"`), html);
    assert.equal(html.includes('bsky-nav-bar-read"'), isWatched);
    // The bells of posts are brought up to date by that class
    assert.ok(!html.includes('bsky-nav-watch-btn'), html);
  }
  assertEscaped(items([trends([trendRow(1, { name: HOSTILE })])])[1].html);
});

test('collapsed the trending heading names the new topics', () => {
  const list = trends([trendRow(1), trendRow(2, { isRead: true })]);
  const [heading, ...others] = items([list], { collapsed: new Set(['trending']) });
  assert.deepEqual(others, []);
  assert.equal(slot(heading.html, 'group-snippet'), 'Trend 1 · Trend 2');
  assert.equal(slot(heading.html, 'group-count'), '');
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
  const trending = group([], {
    kind: 'trending',
    title: '3 new trending topics',
    snippet: 'One · Two · Three',
  });
  assert.equal(
    text(summaryHtml({ ...summary, count: 1, newest: null, groups: [trending] })),
    '1 new 3 new trending topics: One · Two · Three'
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

/** The text in a slot of some markup. */
const slot = (html, name) => html.match(new RegExp(`data-bar-slot="${name}">([^<]*)<`))[1];

test("a thread's button has its snippet and count, and says in full what is new", () => {
  const five = group(rows(5), { title: 'Thread by @alice', by: '@alice' });
  const html = taskHtml(five, { isCurrent: false });
  assert.match(html, /^<button type="button" class="bsky-nav-bar-task" data-bar-task="thread:p1"/);
  assert.equal(slot(html, 'task-text'), 'the post');
  assert.equal(slot(html, 'task-count'), '5');
  assert.ok(html.includes('title="🧵 @alice: 5 new replies"'), html);
  assert.ok(html.includes('aria-label="Thread by @alice: 5 new replies"'), html);
  assert.ok(!html.includes('aria-current'));
  assert.ok(taskHtml(five, { isCurrent: true }).includes('aria-current="true"'));
  const noText = taskHtml({ ...five, snippet: '' }, { isCurrent: false });
  assert.equal(slot(noText, 'task-text'), '🧵 @alice');
});

test("a topic's button has its name, the trending one those of its topics", () => {
  const html = taskHtml(topic(2, { name: 'Fed' }), { isCurrent: false });
  assert.equal(slot(html, 'task-text'), 'Fed');
  assert.equal(slot(html, 'task-count'), '2');
  assert.ok(html.includes('aria-label="Topic: Fed: 2 new posts"'), html);
  const trending = group([], {
    key: 'trending',
    kind: 'trending',
    title: '2 new trending topics',
    snippet: 'Comet · Bake off',
    unread: 2,
  });
  const line = taskHtml(trending, { isCurrent: false });
  assert.equal(slot(line, 'task-text'), 'Comet · Bake off');
  assert.equal(slot(line, 'task-count'), '2');
  assert.ok(line.includes('aria-label="2 new trending topics: Comet · Bake off"'), line);
  const nameless = taskHtml({ ...trending, snippet: '' }, { isCurrent: false });
  assert.equal(slot(nameless, 'task-text'), '2 new trending topics');
});

test('a link at the start of the text is shown without what all links start with', () => {
  const textOf = (snippet) =>
    slot(taskHtml(group(rows(1), { snippet }), { isCurrent: false }), 'task-text');
  assert.equal(textOf('https://youtu.be/ZXaqaK'), 'youtu.be/ZXaqaK');
  assert.equal(textOf('http://www.example.com/a'), 'example.com/a');
  assert.equal(textOf('See https://a.test'), 'See https://a.test');
  assert.equal(textOf('https://'), 'https://');
});

test('the text of a button is escaped', () => {
  const bold = taskHtml(group(rows(1), { snippet: '<b>bold</b>' }), { isCurrent: false });
  assert.equal(slot(bold, 'task-text'), '&lt;b&gt;bold&lt;/b&gt;');
  for (const field of ['key', 'title', 'snippet']) {
    assertEscaped(taskHtml(group(rows(1), { [field]: HOSTILE }), { isCurrent: false }));
  }
  assertEscaped(taskHtml(topic(1, { name: HOSTILE }), { isCurrent: false }));
});

test('the button for the rest says how many there are', () => {
  const html = moreTasksHtml(2);
  assert.ok(html.includes('>+2<'), html);
  assert.ok(html.includes('aria-label="2 more with news"'), html);
});

test('with a taskbar the button for the whole list leaves the newest item out', () => {
  const summary = { count: 5, newest: row(1), groups: [], isOpen: false, isTaskbar: true };
  assert.equal(toggleLabel(summary), "What's new, 5 new");
  assert.ok(summaryHtml(summary).includes('5 new'));
  assert.ok(!summaryHtml(summary).includes('text 1'));
});

test('a thread heading shows 🧵, and says "Thread by"', () => {
  const [heading] = items([group(rows(1))]);
  assert.equal(slot(heading.html, 'title'), '@alice.test');
  assert.ok(heading.html.includes('<span aria-hidden="true">🧵 </span>'), heading.html);
  assert.ok(heading.html.includes('<span class="sr-only">Thread by </span>'), heading.html);
  assert.ok(heading.html.includes('aria-label="Mark all: Thread by @alice.test"'));
  assert.equal(slot(items([topic(1)])[0].html, 'title'), 'Topic: Fed');
});

test('a row has its level, up to one past the last that is indented, and whom it answers', () => {
  const of = (extra) => items([group([row(1, extra)])])[1].html;
  const levelOf = (depth) => of({ depth }).match(/bsky-nav-bar-level-(\d+)/)[1];
  assert.deepEqual([undefined, 0, 1, 3, 4, 9].map(levelOf), ['1', '1', '2', '4', '5', '5']);
  assert.equal(slot(of({}), 'to'), '');
  assert.equal(slot(of({}), 'read'), '');
  const answer = of({ depth: 1, to: '@erin.test' });
  assert.equal(slot(answer, 'to'), '↳ to @erin.test');
  assert.equal(slot(answer, 'read'), 'Answer to @erin.test');
  assert.equal(slot(of({ to: '@erin.test', isRead: true }), 'read'), 'Read, answer to @erin.test');
});

/** `r1` with `r2` below it and `r3` below that, `r4` beside them, and a quote. */
const [R1, R2, R3, R4] = [1, 2, 3, 4].map((n) => row(n).key);
const conversation = (extra = {}) => [
  row(1, { above: null, depth: 0 }),
  row(2, { above: R1, depth: 1, ...extra }),
  row(3, { above: R2, depth: 2, isRead: true }),
  row(4, { above: null, depth: 0 }),
  row(5, { kind: 'quote', key: 'quote:q' }),
];
const inThread = (key) => `thread:p1 ${key}`;
const collapsing = (...keys) => ({ collapsed: new Set(keys.map(inThread)) });
const shownRows = (list) => list.filter((item) => item.row).map((item) => item.row.key);

test('a collapsed reply hides all below it, also what is collapsed itself, and nothing else', () => {
  const list = [group(conversation())];
  assert.deepEqual(shownRows(items(list, collapsing(R1))), [R1, R4, 'quote:q']);
  assert.deepEqual(shownRows(items(list, collapsing(R2))), [R1, R2, R4, 'quote:q']);
  assert.deepEqual(shownRows(items(list, collapsing(R1, R2))), [R1, R4, 'quote:q']);
  // Nothing is below these
  assert.equal(shownRows(items(list, collapsing(R3, R4, 'gone'))).length, 5);
});

test('items say whether they are expanded, if anything is below them', () => {
  const statesOf = (view) =>
    items([group(conversation())], view).map(({ isExpanded }) => isExpanded);
  assert.deepEqual(statesOf(), [true, true, true, undefined, undefined, undefined]);
  assert.deepEqual(statesOf(collapsing(R2)), [true, true, false, undefined, undefined]);
  const [heading, first, , last] = items([group(conversation())]).map(({ html }) => html);
  for (const html of [heading, first]) {
    assert.match(html, /data-bar-slot="main"[^>]* aria-expanded="true"/);
    assert.match(html, /data-bar-slot="fold"[^>]* aria-expanded="true"/);
  }
  assert.doesNotMatch(last, /data-bar-slot="(main|fold)"[^>]* aria-expanded/);
  assert.match(last, /data-bar-slot="fold"[^>]* hidden/);
  const trending = group([], { key: 'trending', kind: 'trending', title: '3 new trending topics' });
  assert.equal(items([trending])[0].isExpanded, undefined);
  assert.ok(!items([trending])[0].html.includes('aria-expanded'));
});

test('a collapsed reply says how many are below it, and how many of those are new', () => {
  const textOf = (rowsOf, view) => slot(items([group(rowsOf)], view)[1].html, 'below');
  assert.equal(textOf(conversation(), collapsing(R1)), '2 replies, 1 new');
  assert.equal(textOf(conversation({ isRead: true }), collapsing(R1)), '2 replies');
  assert.equal(textOf(conversation().slice(0, 2), collapsing(R1)), '1 reply, 1 new');
  assert.equal(textOf(conversation()), '');
});

test('a collapsed thread is only its heading, which says what is hidden', () => {
  const view = { collapsed: new Set(['thread:p1']) };
  const countOf = (rowsOf) => {
    const list = items([group(rowsOf)], view);
    assert.deepEqual(ids(list), ['thread:p1']);
    assert.match(list[0].html, /aria-expanded="false"/);
    return slot(list[0].html, 'group-count');
  };
  assert.equal(countOf(conversation()), '4 replies, 1 quote, 4 new');
  // With all of it new that says it already
  assert.equal(countOf(rows(12)), '12 new replies');
  assert.equal(countOf(rows(2, { isRead: true })), '2 replies');
  const posts = rows(3, { kind: 'topicPost' }).map((r, i) => ({ ...r, isRead: i > 0 }));
  assert.equal(
    slot(items([topic(0, { rows: posts, unread: 1 })])[0].html, 'group-count'),
    '3 posts, 1 new'
  );
});

test('"Show more" counts only rows that are not hidden', () => {
  const below = Array.from({ length: 8 }, (_, i) => row(100 + i, { above: R1, depth: 1 }));
  const list = [group([row(1, { above: null }), ...below, ...rows(14).slice(1)])];
  const open = items(list);
  assert.equal(shownRows(open).length, 10);
  assert.ok(open.at(-1).html.includes('Show 10 more'));
  const closed = items(list, collapsing(R1));
  assert.deepEqual(
    shownRows(closed),
    rows(10).map((r) => r.key)
  );
  assert.ok(closed.at(-1).html.includes('Show 4 more'));
});

const person = (n, extra) =>
  row(n, { key: `like:${n}`, kind: 'like', uri: '', snippet: '', label: 'Liked', ...extra });
const likes = (list, extra) =>
  group(list, {
    ...{ key: 'likes:p1', kind: 'likes', title: '3 likes', snippet: 'My words' },
    ...{ names: '@dan · @erin', time: '2m' },
    ...extra,
  });
const followers = (extra) =>
  group([person(1, { kind: 'follow', label: '' })], {
    ...{ key: 'followers', kind: 'followers', title: '1 new follower', snippet: '' },
    ...{ names: '@ines', time: '2m', href: '#' },
    ...extra,
  });
const answers = (list, extra) =>
  group(list, {
    ...{ key: 'answers', kind: 'answers', title: '2 replies and mentions', snippet: '' },
    ...{ names: '@gita · @hugo', time: '5m', href: '#' },
    ...extra,
  });

test('a collapsed heading of likes or followers names the people, an expanded one lists them', () => {
  const [closed, ...none] = items([likes([person(1), person(2)])]);
  assert.deepEqual(none, []);
  for (const text of ['3 likes', 'My words', '@dan · @erin', '2m']) {
    assert.ok(closed.html.includes(text), text);
  }
  const open = items([likes([person(1), person(2)])], { expanded: new Set(['likes:p1']) });
  assert.equal(open.length, 3);
  assert.ok(open[0].html.includes('My words'));
  assert.ok(!open[0].html.includes('@dan'));
  assert.ok(items([followers()])[0].html.includes('@ines'));
});

test('only the heading of likes is a link, as the other groups have no page', () => {
  const headingOf = (g) => items([g])[0].html;
  assert.match(headingOf(likes([person(1)])), /<a [^>]*data-bar-focus/);
  assert.match(headingOf(followers()), /<button [^>]*data-bar-focus[^>]*data-bar-action="toggle"/);
  assert.match(
    headingOf(answers([row(1)])),
    /<button [^>]*data-bar-focus[^>]*data-bar-action="toggle"/
  );
});

test('a person has a label and ×, and nothing that needs a post', () => {
  const [, { html }] = items([likes([person(1)])], { expanded: new Set(['likes:p1']) });
  assert.ok(html.includes('Liked'));
  assert.ok(html.includes('data-bar-action="remove"'));
  assert.ok(!html.includes('bsky-nav-watch-btn'));
  assert.ok(!html.includes('data-bar-action="fold"'));
});

test('every answer has a bell, and a mention says what it is', () => {
  const list = items([
    answers([row(1), row(2, { kind: 'mention' }), row(3, { kind: 'quote', isRead: true })]),
  ]);
  assert.ok(list[0].html.includes('2 new'), 'one of them is read');
  for (const { html } of list.slice(1)) assert.ok(html.includes('class="bsky-nav-watch-btn'));
  assert.ok(list[2].html.includes('Mentioned you'));
  assert.ok(list[3].html.includes('Quoted'));
  assert.ok(!items([answers([row(1)])])[0].html.includes('1 new'));
});

test('the newest item says what somebody did', () => {
  const summaryOf = (newest) =>
    toggleLabel({ count: 1, isOpen: false, groups: [], newest: { ...person(1), ...newest } });
  assert.equal(
    summaryOf({ action: 'liked your repost' }),
    "What's new, 1 new, @bob.test liked your repost"
  );
  assert.equal(
    summaryOf({ kind: 'mention', snippet: 'hey', uri: 'at://x' }),
    "What's new, 1 new, @bob.test mentioned you: “hey”"
  );
});

test("the news' buttons have the words or names, the count, and all of it as a tooltip", () => {
  const html = taskHtml(likes([person(1), person(2)]), { isCurrent: false });
  assert.ok(html.includes('title="3 likes: My words"'), html);
  assert.ok(html.includes('>My words<'));
  assert.ok(html.includes('data-bar-slot="task-count">2<'));
  assert.ok(taskHtml(likes([person(1)], { snippet: '' }), {}).includes('>@dan · @erin<'));
  const followed = taskHtml(followers(), {});
  assert.ok(followed.includes('title="1 new follower: @ines"'), followed);
  assert.ok(followed.includes('>@ines<'));
  const answered = taskHtml(answers([row(1), row(2, { isRead: true })]), {});
  assert.ok(
    answered.includes('aria-label="2 replies and mentions: @gita · @hugo: 1 new"'),
    answered
  );
});

test('names, labels and titles of news are escaped', () => {
  for (const field of ['title', 'snippet', 'names', 'time']) {
    assertEscaped(items([likes([person(1)], { [field]: HOSTILE })])[0].html);
  }
  for (const field of ['title', 'names']) {
    assertEscaped(taskHtml(followers({ [field]: HOSTILE }), {}));
    assertEscaped(items([followers({ [field]: HOSTILE })])[0].html);
  }
  const open = { expanded: new Set(['likes:p1']) };
  assertEscaped(items([likes([person(1, { label: HOSTILE })])], open)[1].html);
  const newest = person(1, { action: HOSTILE });
  assertEscaped(summaryHtml({ count: 1, isOpen: false, groups: [], newest }));
});

test('the × of a like and of a repost by one person have names of their own', () => {
  const rowsOfDan = ['liked your post', 'reposted your post'].map((action, i) =>
    person(i, { name: 'Dan', action })
  );
  const list = items([likes(rowsOfDan)], { expanded: new Set(['likes:p1']) });
  assert.deepEqual(
    list.slice(1).map(({ html }) => /aria-label="(Remove[^"]*)"/.exec(html)[1]),
    ['Remove: Dan, liked your post', 'Remove: Dan, reposted your post']
  );
});
