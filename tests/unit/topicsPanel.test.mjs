import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIMIT_MESSAGE,
  TOPICS_EMPTY_MESSAGE,
  TRENDS_EMPTY_MESSAGE,
  emptyView,
  morePage,
  openPage,
  orderTopics,
  parseTarget,
  parseView,
  refreshPage,
  serializeView,
  shownUris,
  taggedPostsText,
  topicsPanelHtml,
  updateView,
} from '../../src/topics/topicsPanel.js';
import { createTopicWatch, markPostsSeen } from '../../src/topics/topicRecords.js';

const NOW_MS = Date.parse('2026-12-23T12:00:00.000Z');
const MIN = 60000;
const HOUR = 60 * MIN;
const ago = (ms) => new Date(NOW_MS - ms).toISOString();
const uriOf = (rkey) => `at://did:plc:author/app.bsky.feed.post/${rkey}`;

function post(rkey, minsAgo, overrides = {}) {
  return {
    uri: uriOf(rkey),
    authorDid: 'did:plc:author',
    authorHandle: 'author.test',
    authorName: 'Author',
    authorAvatar: null,
    text: `text ${rkey}`,
    indexedAt: ago(minsAgo * MIN),
    likeCount: 3,
    seenAt: null,
    reportedAt: null,
    unfiltered: false,
    ...overrides,
  };
}

/** `count` posts p0, p1, ... each a minute older than the one before. */
const posts = (count) => Array.from({ length: count }, (_, i) => post(`p${i}`, i + 1));

function trend(topicId, overrides = {}) {
  return {
    topicId,
    name: `Topic ${topicId}`,
    description: `About ${topicId}`,
    category: 'politics',
    status: 'cooling',
    link: `/profile/trending.bsky.app/feed/${topicId}`,
    postCount: 10,
    rank: 1,
    ...overrides,
  };
}

const watch = (topicId, overrides = {}) => ({
  ...createTopicWatch(trend(topicId), ago(5 * HOUR)),
  ...overrides,
});

const panel = (options = {}) =>
  topicsPanelHtml({
    topics: [],
    trends: [],
    expandedIds: new Set(),
    pages: new Map(),
    status: 'ok',
    nowMs: NOW_MS,
    isNew: () => false,
    ...options,
  });

/** The markup of one section. */
function section(html, name) {
  const start = html.indexOf(`data-topic-section="${name}"`);
  assert.notEqual(start, -1, `no ${name} section`);
  return html.slice(start, html.indexOf('</section>', start));
}

const count = (html, text) => html.split(text).length - 1;

test('escapes names, descriptions, categories and post text', () => {
  const evil = '"><img src=x onerror=alert(1)>';
  const html = panel({
    topics: [
      watch('a', {
        name: evil,
        posts: [post('p', 1, { text: evil, authorName: evil, authorHandle: evil })],
      }),
    ],
    trends: [trend('b', { name: evil, description: evil, category: evil })],
    expandedIds: new Set(['a']),
    limitTopicId: 'b',
  });
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;img'));
});

test('unsafe links become #', () => {
  const trends = [trend('a', { link: 'javascript:alert(1)' })];
  const html = panel({ topics: [watch('a')], trends, expandedIds: new Set(['a']) });
  assert.ok(!html.includes('javascript:'));
  assert.match(section(html, 'trending'), /href="#"/);
  assert.match(section(html, 'watched'), /href="#"[^>]*>\s*Open topic page/);
});

test('links posts by author DID and a topic off the list by its id', () => {
  const html = panel({
    topics: [watch('a', { posts: [post('p', 12)] })],
    trends: [trend('b')],
    expandedIds: new Set(['a']),
  });
  assert.ok(html.includes('href="/profile/did:plc:author/post/p"'));
  assert.ok(html.includes('href="/profile/did:plc:qrz3lhbyuxbeilrc6nekdqme/feed/a"'));
  assert.ok(html.includes('12m'));
  assert.ok(html.includes('3 likes'));
});

test('says where a watched topic stands', () => {
  const standing = (record, trends) => section(panel({ topics: [record], trends }), 'watched');
  assert.match(standing(watch('a'), [trend('a')]), /cooling/);
  assert.match(standing(watch('a'), [trend('b')]), /off the list/);
  const ended = standing(watch('a', { endedAt: ago(HOUR) }), [trend('b')]);
  assert.match(ended, /Ended/);
  assert.doesNotMatch(ended, /off the list/);
  // Without a list, whether the topic is on it isn't known
  assert.doesNotMatch(standing(watch('a'), []), /off the list/);
});

test('counts the unseen posts this device may show', () => {
  const topics = [
    watch('a', {
      posts: [post('x', 1), post('y', 2, { seenAt: ago(MIN) }), post('z', 3, { unfiltered: true })],
    }),
  ];
  assert.match(panel({ topics }), /1 new/);
  assert.match(panel({ topics, postOptions: { includeUnfiltered: true } }), /2 new/);
  assert.doesNotMatch(panel({ topics: [watch('a')] }), /\d new/);
});

test('lists 50 posts, then offers the rest', () => {
  const topics = [watch('a', { posts: posts(60) })];
  assert.equal(count(panel({ topics }), 'data-topic-post='), 0);
  const html = panel({ topics, expandedIds: new Set(['a']) });
  assert.equal(count(html, 'data-topic-post='), 50);
  assert.match(html, /data-topic-action="more"[^>]*>\s*and 10 more/);

  const all = panel({
    topics,
    expandedIds: new Set(['a']),
    pages: new Map([['a', morePage(openPage(topics[0], NOW_MS))]]),
  });
  assert.equal(count(all, 'data-topic-post='), 60);
  assert.ok(!all.includes('data-topic-action="more"'));
});

test('dims only seen posts', () => {
  const topics = [watch('a', { posts: [post('new', 1), post('old', 2, { seenAt: ago(MIN) })] })];
  const items = panel({ topics, expandedIds: new Set(['a']) }).match(
    /<li[^>]*data-topic-post[^>]*>/g
  );
  assert.deepEqual(
    items.map((li) => li.includes('bsky-nav-watched-topic-post-seen')),
    [false, true]
  );
});

test('says in the heading line how a post was found, but not for listed ones', () => {
  const vias = ['quote', 'link', 'reply', undefined, 'other', 'constructor'];
  const found = vias.map((via, i) => post(`p${i}`, i + 1, via ? { via } : {}));
  const html = panel({ topics: [watch('a', { posts: found })], expandedIds: new Set(['a']) });
  const labels = html
    .split('data-topic-post=')
    .slice(1)
    .map((item) => {
      const head = item.slice(
        item.indexOf('bsky-nav-watched-reply-head'),
        item.indexOf('bsky-nav-watched-reply-text')
      );
      const all = [...item.matchAll(/<span class="bsky-nav-watched-topic-via">([^<]*)<\/span>/g)];
      for (const [span] of all) assert.ok(head.includes(span));
      return all.map(([, label]) => label);
    });
  assert.deepEqual(labels, [['Quote'], ['Shared link'], ['Reply'], [], [], []]);
  assert.equal(count(html, 'bsky-nav-watched-topic-via'), 3);
});

test('toggles and bells carry their state and the topic name', () => {
  const html = panel({
    topics: [watch('a'), watch('b')],
    trends: [trend('a'), trend('c')],
    expandedIds: new Set(['a']),
  });
  const watched = section(html, 'watched');
  assert.deepEqual(watched.match(/aria-expanded="\w+"/g), [
    'aria-expanded="true"',
    'aria-expanded="false"',
  ]);
  const bells = (part) =>
    part
      .match(/<button[^>]*data-topic-action="(?:un)?watch"[^>]*>/g)
      .map((b) => [
        /data-topic-action="(\w+)"/.exec(b)[1],
        /aria-pressed="(\w+)"/.exec(b)[1],
        /aria-label="([^"]+)"/.exec(b)[1],
      ]);
  assert.deepEqual(bells(watched), [
    ['unwatch', 'true', 'Watch Topic a'],
    ['unwatch', 'true', 'Watch Topic b'],
  ]);
  // A watched topic that is trending is in both sections, with its bell on in both
  assert.deepEqual(bells(section(html, 'trending')), [
    ['unwatch', 'true', 'Watch Topic a'],
    ['watch', 'false', 'Watch Topic c'],
  ]);
});

test('trends show rank, New, category, and the description as a title', () => {
  const html = section(
    panel({
      trends: [trend('a'), trend('b', { rank: 2, category: 'culture' })],
      isNew: (id) => id === 'b',
    }),
    'trending'
  );
  const [, a, b] = html.split('<li');
  assert.doesNotMatch(a, />New</);
  assert.match(b, />New</);
  assert.match(b, />2</);
  assert.match(b, />culture</);
  assert.match(b, /title="About b"/);
});

test('the limit message shows by the refused bell only', () => {
  const trends = [trend('a'), trend('b')];
  assert.ok(!panel({ trends }).includes('role="status"'));
  const [, a, b] = panel({ trends, limitTopicId: 'b' }).split('<li');
  assert.ok(!a.includes('role="status"'));
  assert.ok(b.includes('role="status"') && b.includes(LIMIT_MESSAGE));
});

test('notices and empty messages', () => {
  assert.ok(!panel({ trends: [trend('a')] }).includes('bsky-nav-watched-notice'));
  assert.match(panel({ status: 'public' }), /bsky-nav-watched-notice[^<]*muted or blocked/);
  assert.match(panel({ status: 'loginFailed' }), /bsky-nav-watched-notice[^<]*login/);
  const html = panel();
  assert.ok(html.includes(TOPICS_EMPTY_MESSAGE));
  assert.equal(TRENDS_EMPTY_MESSAGE, "Trending topics aren't available right now.");
  assert.ok(html.includes('Trending topics aren&#39;t available right now.'));
  assert.equal(count(html, '<h2'), 2);
});

test('an open page keeps its order when its posts are marked seen', () => {
  const record = watch('a', { posts: posts(60) });
  const page = openPage(record, NOW_MS);
  assert.equal(shownUris(page).length, 50);
  const seen = markPostsSeen(record, shownUris(page), ago(0));
  // Listed afresh, the ten posts still unseen would come first
  assert.equal(openPage(seen, NOW_MS).uris[0], uriOf('p50'));
  assert.deepEqual(refreshPage(page, seen, NOW_MS), page);
});

test('new posts join an open page at the top and push none off it', () => {
  const record = watch('a', { posts: posts(60) });
  const page = openPage(record, NOW_MS);
  const grown = { ...record, posts: [post('n2', 0.2), post('n1', 0.1), ...record.posts] };
  const next = refreshPage(page, grown, NOW_MS);
  assert.deepEqual(shownUris(next), [uriOf('n1'), uriOf('n2'), ...shownUris(page)]);
  assert.equal(next.uris.length, 62);
});

test('posts that are gone leave an open page without listing others', () => {
  const record = watch('a', { posts: posts(60) });
  const page = openPage(record, NOW_MS);
  const next = refreshPage(page, { ...record, posts: record.posts.slice(1) }, NOW_MS);
  assert.deepEqual(shownUris(next), shownUris(page).slice(1));
});

test('a post hidden after its topic was expanded is no longer listed', () => {
  const record = watch('a', { posts: posts(60) });
  const page = openPage(record, NOW_MS);
  const hide = (p) =>
    p.uri === uriOf('p0') || p.uri === uriOf('p55') ? { ...p, hidden: true } : p;
  const changed = { ...record, posts: record.posts.map(hide) };
  assert.ok(!refreshPage(page, changed, NOW_MS).uris.includes(uriOf('p0')));
  // Even when drawn with the page as it was
  const html = panel({
    topics: [changed],
    expandedIds: new Set(['a']),
    pages: new Map([['a', page]]),
  });
  assert.ok(!html.includes('text p0<'));
  assert.equal(count(html, 'data-topic-post='), 49);
  assert.match(html, /and 9 more/);
});

test('a page with none of its shown posts left starts afresh', () => {
  const record = watch('a', { posts: posts(60) });
  const page = openPage(record, NOW_MS);
  // The 50 shown posts were seen, and have now been listed for more than a day
  const seen = markPostsSeen(record, shownUris(page), ago(25 * HOUR));
  const next = refreshPage(page, seen, NOW_MS);
  assert.deepEqual(next, openPage(seen, NOW_MS));
  assert.equal(shownUris(next).length, 10);
  const html = panel({
    topics: [seen],
    expandedIds: new Set(['a']),
    pages: new Map([['a', next]]),
  });
  assert.match(html, /10 new/);
  assert.doesNotMatch(html, /No new posts|and \d+ more/);

  const empty = openPage(watch('b'), NOW_MS);
  assert.equal(shownUris(refreshPage(empty, record, NOW_MS)).length, 50);
});

test('updating the view opens missing pages and forgets topics no longer watched', () => {
  const a = watch('a', { posts: posts(3) });
  const view = {
    expanded: new Set(['a', 'gone']),
    pages: new Map([['gone', { uris: ['x'], shown: 50 }]]),
    order: ['gone', 'a'],
    scrollY: 7,
  };
  assert.deepEqual(updateView(view, [watch('b'), a], NOW_MS), {
    expanded: new Set(['a']),
    pages: new Map([['a', openPage(a, NOW_MS)]]),
    order: ['b', 'a'],
    scrollY: 7,
  });
});

test('only a topic id or the trending section can be an open target', () => {
  assert.deepEqual(parseTarget('{"topicId":"a","x":1}'), { topicId: 'a' });
  assert.deepEqual(parseTarget('{"section":"trending"}'), { section: 'trending' });
  for (const bad of [null, '', '{', 'null', '3', '{"topicId":3}', '{"section":"\\"],x"}']) {
    assert.equal(parseTarget(bad), null);
  }
});

test('topics keep their order, with new ones first and removed ones gone', () => {
  const topics = ['c', 'new', 'a'].map((id) => watch(id));
  assert.deepEqual(
    orderTopics(['a', 'gone', 'c'], topics).map((t) => t.topicId),
    ['new', 'a', 'c']
  );
});

test('the view survives storage, and bad stored data gives an empty one', () => {
  const page = openPage(watch('a', { posts: posts(3) }), NOW_MS);
  const view = {
    expanded: new Set(['a']),
    pages: new Map([['a', page]]),
    order: ['a', 'b'],
    scrollY: 420,
  };
  assert.deepEqual(parseView(serializeView(view)), view);
  for (const bad of [null, '', '{', 'null', '[]', '{"expanded":3,"pages":[1],"order":{}}']) {
    assert.deepEqual(parseView(bad), emptyView());
  }
});

test('the count line gives the share of posts tagged and each reason that has any', () => {
  const counts = (overrides = {}) => ({
    posts: 260,
    tagged: 0,
    listed: 0,
    thread: 0,
    quote: 0,
    link: 0,
    ...overrides,
  });
  assert.equal(
    taggedPostsText(counts({ tagged: 41, listed: 25, thread: 9, quote: 4, link: 3 })),
    '41 of 260 posts tagged: 25 listed, 9 by thread, 4 by quote, 3 by link'
  );
  assert.equal(
    taggedPostsText(counts({ tagged: 5, listed: 3, link: 2 })),
    '5 of 260 posts tagged: 3 listed, 2 by link'
  );
  assert.equal(
    taggedPostsText(counts({ posts: 1, tagged: 1, quote: 1 })),
    '1 of 1 post tagged: 1 by quote'
  );
  assert.equal(taggedPostsText(counts()), 'No posts tagged yet.');
  assert.equal(taggedPostsText(counts({ posts: 0 })), 'No posts tagged yet.');
});

test('the trending section has a place for the count line, hidden until it is filled in', () => {
  const html = panel({ trends: [trend('a')] });
  assert.doesNotMatch(section(html, 'watched'), /bsky-nav-topics-tagged/);
  assert.match(section(html, 'trending'), /<p [^>]*id="bsky-nav-topics-tagged" hidden><\/p>/);
});
