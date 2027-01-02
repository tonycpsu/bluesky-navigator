import test from 'node:test';
import assert from 'node:assert/strict';
import { pickPosts, postWords } from '../../src/topics/topicPicks.js';
import { WordBackground, keywordsOf, wordsOf } from '../../src/topics/topicWords.js';
import { shortText } from '../../src/topics/topicPostText.js';

const NOW = Date.parse('2027-01-02T12:00:00Z');
const ago = (hours) => new Date(NOW - hours * 3600_000).toISOString();
const TREND = {
  topicId: 't',
  name: 'Harbor bridge closure',
  description: 'Inspectors found cracks in the harbor bridge',
  startedAt: ago(3),
};

const author = (n) => ({ did: `did:plc:a${n}`, handle: `a${n}.test` });
const uriOf = (n) => `at://did:plc:a${n}/app.bsky.feed.post/p${n}`;
const post = (n, text, extra = {}) => ({
  uri: uriOf(n),
  author: author(n),
  record: { text },
  indexedAt: ago(1),
  likeCount: 20,
  replyCount: 3,
  ...extra,
});
const source = (n, { text = 'The harbor bridge is closed after cracks', ...extra } = {}) => ({
  $type: 'app.bsky.embed.record#viewRecord',
  uri: uriOf(n),
  author: author(n),
  value: { text, createdAt: ago(3) },
  ...extra,
});
const quoting = (record) => ({ embed: { $type: 'app.bsky.embed.record#view', record } });
const linking = (uri) => ({
  embed: {
    $type: 'app.bsky.embed.external#view',
    external: { uri, title: 'Cracks close the harbor bridge', description: '' },
  },
});

/** Distinct posts about the topic, from account `from` on. */
const TAKES = [
  'Harbor bridge closure means my ferry commute doubles until the spring, says everyone at work',
  'Engineers warned about harbor bridge cracks in a report eleven months before this closure',
  'Trucks are queueing along the northern tunnel because the harbor bridge cannot carry them',
  'My grandfather riveted that harbor bridge, and he always said the eastern span would crack',
  'Council budget papers show harbor bridge maintenance was postponed four winters running',
  'Cyclists lost their only harbor crossing, since the bridge had the sole protected lane',
];
const takes = (from, extra) => TAKES.map((text, i) => post(from + i, text, extra));
const outside = () => 0.004;
const pick = (posts, options = {}) =>
  pickPosts(TREND, posts, {
    count: 3,
    nowMs: NOW,
    outside,
    canShow: () => true,
    accountOf: () => undefined,
    ...options,
  });
const uris = (picks) => picks.map((p) => p.post.uri);

test('the post that others quote comes first, as the source or as quoted most', () => {
  const posts = takes(1, quoting(source(90)));
  const [first, ...rest] = pick(posts);
  assert.equal(first.post.uri, uriOf(90));
  assert.equal(first.label, 'Source');
  assert.deepEqual(
    rest.map((p) => p.label),
    ['', '']
  );

  const late = pick(
    takes(
      1,
      quoting(source(90, { value: { text: 'The harbor bridge is closed', createdAt: ago(40) } }))
    )
  );
  assert.equal(late[0].label, 'Most quoted');
});

test('three quotes, or many by one account, make no source', () => {
  const view = quoting(source(90));
  const few = [...takes(1).slice(3), ...takes(1, view).slice(0, 3)];
  assert.ok(!uris(pick(few)).includes(uriOf(90)));
  const alone = takes(1, { ...view, author: author(1) });
  assert.ok(!uris(pick([...alone, ...takes(20)])).includes(uriOf(90)));
});

test('a quoted post that is labeled or must not be shown is no source', () => {
  const quoted = (view, options) => uris(pick(takes(1, quoting(view)), options));
  assert.ok(!quoted(source(90, { labels: [{ val: 'porn' }] })).includes(uriOf(90)));
  assert.ok(!quoted(source(90), { canShow: () => false }).includes(uriOf(90)));
});

test('a quote that is gone, blocked or detached is passed over', () => {
  for (const kind of ['viewNotFound', 'viewBlocked', 'viewDetached']) {
    const view = { $type: `app.bsky.embed.record#${kind}`, uri: uriOf(90) };
    assert.ok(!uris(pick(takes(1, quoting(view)))).includes(uriOf(90)));
  }
});

test('the page that most link to gives the first post, if nothing is quoted more', () => {
  const page = linking('https://news.test/2027/harbor-bridge-closed-today');
  const picks = pick(takes(1, page));
  assert.equal(picks[0].label, 'Shared article');
  assert.match(picks[0].post.uri, /did:plc:a[1-6]\//);
});

test('without either, posts with the topic’s words make a first post; a meme has none', () => {
  const picks = pick(takes(1));
  assert.equal(picks[0].label, '');
  assert.equal(picks.length, 3);
  const meme = Array.from({ length: 8 }, (_, i) =>
    post(i, `Number ${i}: here is my dog in a hat and my cat who is not at all amused, obviously`)
  );
  assert.deepEqual(pick(meme), []);
  assert.deepEqual(pick([]), []);
  assert.deepEqual(pick(takes(1), { count: 0 }), []);
});

test('each author has one post, and no two say the same', () => {
  const same = [1, 2, 3].map((n) => post(40 + n, `${TAKES[1]} (${n})`, { likeCount: 900 }));
  const byOne = TAKES.map((text, i) => post(60 + i, text, { author: author(1) }));
  const picks = pick([...same, ...byOne], { count: 5 });
  const dids = picks.map((p) => p.post.author.did);
  assert.equal(new Set(dids).size, dids.length);
  assert.equal(picks.filter((p) => p.post.record.text.startsWith(TAKES[1])).length, 1);
});

test('labeled, short and unnoticed posts are left out of the others', () => {
  const posts = [
    ...takes(1, quoting(source(90))),
    post(50, TAKES[0].replace('ferry', 'tram'), { labels: [{ val: 'graphic-media' }] }),
    post(51, 'Harbor bridge cracks!', { likeCount: 9000 }),
    post(52, `${TAKES[2]} again`, { likeCount: 0, replyCount: 0 }),
  ];
  const picked = uris(pick(posts, { count: 5 }));
  for (const n of [50, 51, 52]) assert.ok(!picked.includes(uriOf(n)));
});

test('of posts alike in all else, those of followed accounts come first', () => {
  const posts = takes(1, quoting(source(90)));
  const last = uris(pick(posts, { count: 6 })).at(-1);
  const did = last.split('/')[2];
  const accountOf = (d) => ({ followers: 1000, isFollowed: d === did });
  const before = uris(pick(posts, { count: 7 })).indexOf(last);
  assert.ok(uris(pick(posts, { count: 7, accountOf })).indexOf(last) <= before);
});

test('words leave out addresses, common and short ones, and match plurals', () => {
  assert.deepEqual(
    wordsOf('The bridges and Bridge’s cracks: https://a.test/about-harbor news.com/x cut…'),
    ['bridge', 'crack']
  );
  assert.deepEqual(wordsOf('glass'), ['glass']);
});

test('a word used as much by other topics says nothing about this one', () => {
  const background = new WordBackground();
  const docs = takes(1).map(postWords);
  const trends = [TREND, { topicId: 'o', name: 'Other', description: '' }];
  const weight = (word) =>
    keywordsOf({ name: '', description: '' }, docs, background.outside('t', trends)).get(word);
  assert.ok(weight('harbor') > 0);
  background.note('t', docs);
  assert.ok(weight('harbor') > 0);
  background.note('o', docs);
  assert.equal(weight('harbor'), undefined);
});

test('a text is cut at 200 characters as readers count them, in one line', () => {
  assert.equal(shortText('  one\n\ntwo  '), 'one two');
  const family = '👨‍👩‍👧‍👦';
  assert.equal(shortText(family.repeat(200)), family.repeat(200));
  assert.equal(shortText(family.repeat(201)), `${family.repeat(200)}…`);
});

test('a post on what a topic is called now comes first once enough new ones are about that', () => {
  const trend = { ...TREND, name: 'Mayor Hollis resigns', description: 'The mayor leaves office' };
  const old = takes(1, { ...quoting(source(90)), indexedAt: ago(4) });
  const fresh = (n) =>
    Array.from({ length: n }, (_, i) =>
      post(
        30 + i,
        `Mayor Hollis resigns over this, and take number ${i} says ${'vwxyz'[i].repeat(9)}, ${'klmno'[i].repeat(7)}`
      )
    );
  const choose = (n, count) =>
    pickPosts(trend, [...old, ...fresh(n)], {
      count,
      nowMs: NOW,
      outside,
      canShow: () => true,
      accountOf: () => undefined,
    });
  const [current, main] = choose(5, 3);
  assert.match(current.post.record.text, /^Mayor Hollis resigns/);
  assert.equal(current.label, '');
  assert.equal(main.post.uri, uriOf(90));
  assert.equal(main.label, 'Source');
  assert.equal(choose(5, 3).length, 3);
  // The only one is about what the line above it says
  assert.match(choose(5, 1)[0].post.record.text, /^Mayor Hollis/);
  assert.equal(choose(4, 3)[0].post.uri, uriOf(90));
});

test('what posts were about before makes up for a name that none of them has yet', () => {
  const trend = { ...TREND, name: 'Mayor Hollis resigns', description: 'The mayor leaves office' };
  const options = {
    count: 2,
    nowMs: NOW,
    outside,
    canShow: () => true,
    accountOf: () => undefined,
  };
  assert.deepEqual(pickPosts(trend, takes(1), options), []);
  const named = { ...trend, earlierName: TREND.name };
  assert.equal(pickPosts(named, takes(1), options).length, 2);
});
