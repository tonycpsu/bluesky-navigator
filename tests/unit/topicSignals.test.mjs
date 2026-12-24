import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTopicIndex,
  factsOf,
  isWorthListing,
  normalizeLink,
  sharedUrls,
  tagsForFacts,
  tagsForId,
} from '../../src/topics/topicSignals.js';

const uriOf = (rkey, did = 'did:plc:author') => `at://${did}/app.bsky.feed.post/${rkey}`;
const NO_FACTS = {
  uri: null,
  authorDid: null,
  replyRoot: null,
  replyParent: null,
  quote: null,
  links: [],
};
const makeFacts = (rkey, extra) => ({
  ...NO_FACTS,
  uri: uriOf(rkey),
  authorDid: 'did:plc:author',
  ...extra,
});
const listedPost = (rkey, extra) => ({
  uri: uriOf(rkey, 'did:plc:lister'),
  quote: null,
  links: [],
  at: 1,
  ...extra,
});
/** Listed posts by three accounts, which is enough for what they share to count. */
const threePosts = (extra) =>
  ['l1', 'l2', 'l3'].map((rkey) =>
    listedPost(rkey, { uri: uriOf(rkey, `did:plc:${rkey}`), ...extra })
  );
const makeTopic = (topicId, posts, extra) => ({
  topicId,
  name: `Topic ${topicId}`,
  description: '',
  category: '',
  rank: 1,
  listedAt: 1,
  updatedAt: 1,
  readAt: 1,
  posts,
  ...extra,
});
const reasons = (tags) => tags.map((tag) => `${tag.topicId}:${tag.reason}`);
const reasonsFor = (facts, topics, options) =>
  reasons(tagsForFacts(facts, buildTopicIndex(topics), options));

/** A post view as getFeed and getPosts return it. */
const view = ({ record, ...extra } = {}) => ({
  uri: uriOf('p1'),
  cid: 'cid',
  author: { did: 'did:plc:author', handle: 'author.test' },
  record: { $type: 'app.bsky.feed.post', text: 'Hello', ...record },
  indexedAt: '2026-12-23T10:00:00.000Z',
  ...extra,
});
const linkFacet = (uri) => ({
  index: { byteStart: 0, byteEnd: 5 },
  features: [{ $type: 'app.bsky.richtext.facet#link', uri }],
});

test('factsOf reads a plain post', () => {
  assert.deepEqual(factsOf(view()), makeFacts('p1'));
});

test('factsOf reads a reply', () => {
  const reply = { root: { uri: uriOf('root'), cid: 'c' }, parent: { uri: uriOf('up'), cid: 'c' } };
  assert.deepEqual(
    factsOf(view({ record: { reply } })),
    makeFacts('p1', { replyRoot: uriOf('root'), replyParent: uriOf('up') })
  );
});

test('factsOf reads a quote from the record or the view', () => {
  const quoted = { uri: uriOf('q'), cid: 'c' };
  const expected = makeFacts('p1', { quote: uriOf('q') });
  const inRecord = { embed: { $type: 'app.bsky.embed.record', record: quoted } };
  const inView = {
    $type: 'app.bsky.embed.record#view',
    record: { $type: 'app.bsky.embed.record#viewRecord', ...quoted },
  };
  assert.deepEqual(factsOf(view({ record: inRecord })), expected);
  assert.deepEqual(factsOf(view({ embed: inView })), expected);
});

test('factsOf keeps the quote of a post that is gone', () => {
  const post = view({
    record: { embed: { $type: 'app.bsky.embed.record', record: { uri: uriOf('q'), cid: 'c' } } },
    embed: {
      $type: 'app.bsky.embed.record#view',
      record: { $type: 'app.bsky.embed.record#viewDetached' },
    },
  });
  assert.equal(factsOf(post).quote, uriOf('q'));
});

test('factsOf reads a quote with media, and the link card beside a quote', () => {
  const external = { uri: 'https://www.news.test/story/?ref=x', title: 'Story' };
  const inRecord = {
    embed: {
      $type: 'app.bsky.embed.recordWithMedia',
      record: { $type: 'app.bsky.embed.record', record: { uri: uriOf('q'), cid: 'c' } },
      media: { $type: 'app.bsky.embed.external', external },
    },
  };
  const inView = {
    $type: 'app.bsky.embed.recordWithMedia#view',
    record: { record: { $type: 'app.bsky.embed.record#viewRecord', uri: uriOf('q') } },
    media: { $type: 'app.bsky.embed.external#view', external },
  };
  const expected = makeFacts('p1', { quote: uriOf('q'), links: ['news.test/story'] });
  assert.deepEqual(factsOf(view({ record: inRecord })), expected);
  assert.deepEqual(factsOf(view({ embed: inView })), expected);

  inRecord.embed.media = { $type: 'app.bsky.embed.images', images: [] };
  assert.deepEqual(factsOf(view({ record: inRecord })), makeFacts('p1', { quote: uriOf('q') }));
});

test('factsOf gives no quote for an embedded feed, list or starter pack', () => {
  for (const collection of [
    'app.bsky.feed.generator',
    'app.bsky.graph.list',
    'app.bsky.graph.starterpack',
  ]) {
    const record = { uri: `at://did:plc:author/${collection}/x`, cid: 'c' };
    const post = view({
      record: { embed: { $type: 'app.bsky.embed.record', record } },
      embed: { $type: 'app.bsky.embed.record#view', record },
    });
    assert.equal(factsOf(post).quote, null, collection);
  }
});

test('factsOf reads a link card and links in the text, each link once', () => {
  const external = { uri: 'https://news.test/card', title: 'Card' };
  const facets = [
    linkFacet('https://news.test/text'),
    linkFacet('https://news.test/card?utm_source=x'),
    linkFacet('https://news.test/'),
    { features: [{ $type: 'app.bsky.richtext.facet#tag', tag: 'news' }] },
  ];
  const links = ['news.test/card', 'news.test/text'];
  const inRecord = view({
    record: { facets, embed: { $type: 'app.bsky.embed.external', external } },
  });
  const inView = view({
    record: { facets },
    embed: { $type: 'app.bsky.embed.external#view', external },
  });
  assert.deepEqual(factsOf(inRecord), makeFacts('p1', { links }));
  assert.deepEqual(factsOf(inView), makeFacts('p1', { links }));
});

test('factsOf gives empty facts for a malformed view', () => {
  for (const post of [
    undefined,
    null,
    'post',
    {},
    { uri: 5, author: null, record: null, embed: null },
    { author: { did: 5 }, record: { reply: { root: null, parent: { uri: 5 } }, facets: {} } },
    { record: { facets: [null, {}, { features: {} }, { features: [null, linkFacet(5)] }] } },
    { record: { facets: [linkFacet(5)], embed: { $type: 5 } } },
    { record: { embed: { $type: 'app.bsky.embed.record' } } },
    { embed: { $type: 'app.bsky.embed.recordWithMedia#view', record: null, media: null } },
    { embed: { $type: 'app.bsky.embed.external#view' } },
  ]) {
    assert.deepEqual(factsOf(post), NO_FACTS, JSON.stringify(post));
  }
});

test('normalizeLink drops what does not tell pages apart', () => {
  for (const url of [
    'https://news.test/World/Story',
    'http://news.test/World/Story',
    'https://www.news.test/World/Story/',
    'https://NEWS.test/World/Story?utm_source=x#top',
  ]) {
    assert.equal(normalizeLink(url), 'news.test/World/Story', url);
  }
  assert.notEqual(normalizeLink('https://news.test/a'), normalizeLink('https://news.test/A'));
});

test('normalizeLink keeps a query that tells pages apart', () => {
  const differ = (a, b) => assert.notEqual(normalizeLink(a), normalizeLink(b), `${a} ${b}`);
  differ('https://news.ycombinator.com/item?id=1', 'https://news.ycombinator.com/item?id=2');
  differ('https://news.test/article?id=5', 'https://news.test/article?id=6');
  differ('https://news.test/?p=1', 'https://news.test/?p=2');
  differ('https://news.test/two-words?id=1', 'https://news.test/two-words?id=2');
  differ('https://news.test/2026/12/23?id=1', 'https://news.test/2026/12/23?id=2');
  assert.equal(
    normalizeLink('https://news.test/article?b=2&id=5&a=1'),
    normalizeLink('https://news.test/article?a=1&b=2&id=5')
  );
});

test('normalizeLink drops tracking and sharing parameters, whatever their case', () => {
  const article = normalizeLink('https://news.test/article?id=5');
  for (const extra of [
    'utm_source=x&UTM_Medium=y',
    'fbclid=1',
    'CMP=1',
    'giftcopy=1',
    'at_format=x',
    'source=rss',
    'cid=social_x',
    'mibextid=1',
    'ocid=1',
    'xtor=1',
    'googsrc=1',
  ]) {
    assert.equal(normalizeLink(`https://news.test/article?${extra}&id=5`), article, extra);
  }
  assert.equal(normalizeLink('https://news.test/?utm_source=x&ref=y'), null);
});

test('normalizeLink keeps parameters that are only sometimes tracking', () => {
  for (const host of ['x.com', 'twitter.com']) {
    assert.equal(normalizeLink(`https://${host}/a/lists?S=20`), `${host}/a/lists`);
  }
  assert.equal(normalizeLink('https://news.test/find?s=ice'), 'news.test/find?s=ice');
  assert.equal(normalizeLink('https://news.test/data?source=12'), 'news.test/data?source=12');
  assert.equal(normalizeLink('https://news.test/data?cid=12'), 'news.test/data?cid=12');
  assert.equal(normalizeLink('https://news.test/data?cid=abc123'), 'news.test/data?cid=abc123');
});

test('normalizeLink keeps the query of scripts and of numbered folders', () => {
  for (const page of [
    'show_news_story.php?id=1',
    'view-123456.cgi?id=1',
    'a-b-c.asp?id=1',
    'a-b-c.ASPX?id=1',
    'a-b-c.jsp?id=1',
    'show-story-123456.php?id=1',
    '123456/comments?page=2',
  ]) {
    assert.equal(normalizeLink(`https://news.test/${page}`), `news.test/${page}`);
  }
});

test('normalizeLink compares web.archive.org pages by the archived address', () => {
  const archived = (address) => normalizeLink(`https://web.archive.org/web/${address}`);
  assert.equal(
    archived('20261223101010/https://www.news.test/item?id=1&ref=x'),
    'news.test/item?id=1'
  );
  assert.equal(
    archived('20261223101010if_/http://news.test/one-two-three?a=1'),
    'news.test/one-two-three'
  );
  assert.equal(archived('https://news.test/story'), 'news.test/story');
  assert.equal(archived('2026/news.test/story'), 'news.test/story');
  assert.equal(archived('20261223101010/https://news.test/'), null);
});

test('normalizeLink refuses profiles and channels, but not what they posted', () => {
  for (const page of [
    'www.youtube.com/@x',
    'www.youtube.com/@x?sub_confirmation=1',
    'youtube.com/c/x',
    'youtube.com/channel/x',
    'm.youtube.com/user/x',
    'youtube.com/shorts',
    'www.patreon.com/x',
    'x.com/x',
    'x.com/a_b_c?lang=en',
    'twitter.com/x/',
    'mobile.twitter.com/x',
    'www.instagram.com/x',
    'www.facebook.com/x',
    'www.facebook.com/profile.php?id=1',
    'www.facebook.com/watch',
    'www.facebook.com/watch?mode=1',
    'www.facebook.com/story.php?v=',
    'www.facebook.com/people/x/1000123456',
    'www.youtube.com/x',
    'www.youtube.com/playlist',
    'www.youtube.com/@x/videos',
    'www.youtube.com/@x/featured?view=0',
    'www.youtube.com/c/x/shorts',
    'www.youtube.com/channel/x/streams',
    'www.youtube.com/user/x/playlists',
    'www.youtube.com/x/community',
    'www.youtube.com/@x/about',
    'music.youtube.com/channel/x',
    'www.patreon.com/c/x',
    'www.patreon.com/cw/x',
    'www.patreon.com/x/posts',
    'ko-fi.com/x',
    'www.threads.net/@x',
    'www.threads.com/@x',
    'substack.com/@x',
    'www.tiktok.com/@x',
    'bsky.app/profile/x.test',
    'linktr.ee/x',
  ]) {
    assert.equal(normalizeLink(`https://${page}`), null, page);
  }
  for (const page of [
    'patreon.com/posts/x-1',
    'x.com/x/status/123456',
    'instagram.com/p/x',
    'facebook.com/x/posts/1',
    'facebook.com/photo.php?fbid=1',
    'facebook.com/watch?v=1',
    'facebook.com/story.php?id=1&story_fbid=2',
    'facebook.com/permalink.php?id=1',
    'youtube.com/playlist?list=PL1',
    'youtube.com/post/x',
    'music.youtube.com/watch?v=x',
    'ko-fi.com/s/x',
    'threads.net/@x/post/y',
    'substack.com/@x/note/y',
    'tiktok.com/@x/video/123456',
    'bsky.app/profile/x.test/post/y',
  ]) {
    assert.equal(normalizeLink(`https://${page}`), page);
  }
});

test('normalizeLink drops the whole query when the path identifies an article', () => {
  const nyt = 'https://www.nytimes.com/2026/12/23/world/europe/kerch-bridge-attack.html';
  const article = normalizeLink(nyt);
  for (const query of [
    'unlocked_article_code=1.a.b&smid=url-share',
    'unlocked_article_code=1.c.d&smid=nytcore',
    'utm_source=x&utm_medium=y',
    'anything=1',
  ]) {
    assert.equal(normalizeLink(`${nyt}?${query}`), article, query);
  }
  for (const path of [
    'one_two_three',
    'news/boca-chica-sale-gina-hinojosa-22595104.php',
    'news/c123456x',
    '123456.html',
  ]) {
    assert.equal(normalizeLink(`https://news.test/${path}?page=2`), `news.test/${path}`);
  }
});

test('normalizeLink compares YouTube videos by id, and playlists by theirs', () => {
  const video = normalizeLink('https://www.youtube.com/watch?v=aBc-1&t=30');
  assert.ok(video);
  for (const url of [
    'https://youtube.com/watch?list=x&v=aBc-1',
    'https://m.youtube.com/watch?v=aBc-1',
    'https://youtu.be/aBc-1?si=x',
    'https://www.youtube.com/shorts/aBc-1?feature=share',
    'https://www.youtube.com/live/aBc-1?si=x',
    'https://www.youtube.com/embed/aBc-1',
  ]) {
    assert.equal(normalizeLink(url), video, url);
  }
  assert.notEqual(normalizeLink('https://youtu.be/abc-1'), video);
  assert.equal(normalizeLink('https://youtube.com/watch'), null);
  for (const path of ['playlist', 'embed/videoseries']) {
    const [one, same, two] = ['PL1&si=x', 'PL1', 'PL2'].map((list) =>
      normalizeLink(`https://www.youtube.com/${path}?list=${list}`)
    );
    assert.equal(one, same);
    assert.notEqual(one, two);
  }
});

test('normalizeLink refuses home pages, GIF hosts and what is not a web page', () => {
  for (const url of [
    'https://news.test',
    'https://www.news.test/?ref=x#b',
    'https://youtu.be/',
    'https://tenor.com/view/x',
    'https://media.tenor.com/x.gif',
    'https://klipy.com/gifs/x',
    'https://static.klipy.com/x.gif',
    'https://giphy.com/gifs/x',
    'https://media1.giphy.com/x.gif',
    'mailto:a@news.test',
    'ftp://news.test/file',
    'news.test/story',
    '',
    null,
    undefined,
  ]) {
    assert.equal(normalizeLink(url), null, String(url));
  }
  assert.equal(normalizeLink('https://nottenor.com/a'), 'nottenor.com/a');
});

test('a listed post is recognized by URI and by rkey', () => {
  const index = buildTopicIndex([makeTopic('a', [listedPost('l1')], { rank: 3 })]);
  const expected = [{ topicId: 'a', name: 'Topic a', description: '', reason: 'listed', rank: 3 }];
  assert.deepEqual(tagsForFacts({ ...NO_FACTS, uri: listedPost('l1').uri }, index), expected);
  assert.deepEqual(tagsForId('l1', index), expected);
  assert.deepEqual(tagsForId('l1', index, 'did:plc:lister'), expected);
  assert.deepEqual(tagsForId('other', index), []);
});

test('an rkey match is refused when the known author differs', () => {
  const index = buildTopicIndex([
    makeTopic('a', [listedPost('l1')]),
    makeTopic('b', [{ ...listedPost('l1'), uri: uriOf('l1', 'did:plc:second') }]),
  ]);
  assert.deepEqual(tagsForId('l1', index, 'did:plc:stranger'), []);
  assert.deepEqual(reasons(tagsForId('l1', index, 'did:plc:second')), ['b:listed']);
  assert.deepEqual(tagsForFacts(makeFacts('l1'), index), []);
});

test('a reply is matched by its thread root and by its parent', () => {
  const topics = [makeTopic('a', [listedPost('l1')])];
  const listed = listedPost('l1').uri;
  const other = uriOf('other');
  const reply = (replyRoot, replyParent) => makeFacts('r', { replyRoot, replyParent });
  assert.deepEqual(reasonsFor(reply(listed, other), topics), ['a:thread']);
  assert.deepEqual(reasonsFor(reply(other, listed), topics), ['a:thread']);
  assert.deepEqual(reasonsFor(reply(other, other), topics), []);
});

test('a quote of a listed post is matched', () => {
  const topics = [makeTopic('a', [listedPost('l1')])];
  assert.deepEqual(reasonsFor(makeFacts('p', { quote: listedPost('l1').uri }), topics), [
    'a:quote',
  ]);
  assert.deepEqual(reasonsFor(makeFacts('p', { quote: uriOf('other') }), topics), []);
});

test('an outside post or link counts once listed posts by 3 accounts share it', () => {
  for (const [reason, shared] of [
    ['quote', { quote: uriOf('outside') }],
    ['link', { links: ['news.test/story'] }],
  ]) {
    const [l1, l2, l3] = threePosts(shared);
    const facts = makeFacts('p', shared);
    assert.deepEqual(reasonsFor(facts, [makeTopic('a', [l1, l2])]), [], `${reason}: 2 accounts`);
    assert.deepEqual(reasonsFor(facts, [makeTopic('a', [l1, l2, l3])]), [`a:${reason}`]);
    assert.deepEqual(
      reasonsFor(facts, [makeTopic('a', [l1, l2]), makeTopic('b', [l3])]),
      [],
      `${reason}: 3 accounts across topics`
    );
    const byOneAccount = ['l1', 'l2', 'l3'].map((rkey) => listedPost(rkey, shared));
    assert.deepEqual(reasonsFor(facts, [makeTopic('a', byOneAccount)]), [], `${reason}: 1 account`);
    assert.deepEqual(
      reasonsFor(facts, [makeTopic('a', [...byOneAccount, l1])]),
      [],
      `${reason}: 4 posts by 2 accounts`
    );
  }
});

test('two articles on one host do not match each other', () => {
  const topics = [makeTopic('a', threePosts({ links: ['news.test/one'] }))];
  assert.deepEqual(reasonsFor(makeFacts('p', { links: ['news.test/two'] }), topics), []);
});

test('a listed post counts once, however often it repeats a link or is listed', () => {
  const links = ['news.test/one', 'news.test/one', 'news.test/one'];
  const facts = makeFacts('p', { links: ['news.test/one'] });
  const repeating = listedPost('l1', { links });
  assert.deepEqual(reasonsFor(facts, [makeTopic('a', [repeating])]), []);
  assert.deepEqual(reasonsFor(facts, [makeTopic('a', [repeating, repeating, repeating])]), []);
});

test('a post tagged by a signal adds no signals', () => {
  const index = buildTopicIndex([makeTopic('a', [listedPost('l1')])]);
  const quoting = makeFacts('q1', { quote: listedPost('l1').uri });
  assert.deepEqual(reasons(tagsForFacts(quoting, index)), ['a:quote']);
  assert.deepEqual(tagsForFacts(makeFacts('q2', { quote: quoting.uri }), index), []);
  assert.deepEqual(tagsForFacts(makeFacts('q3', { replyParent: quoting.uri }), index), []);
});

test("an author's own reply continues a tagged thread; another person's does not", () => {
  const topics = [makeTopic('a', [listedPost('l1')])];
  const rootFacts = makeFacts('root', { quote: listedPost('l1').uri });
  const own = makeFacts('r', { replyRoot: rootFacts.uri, replyParent: rootFacts.uri });
  assert.deepEqual(reasonsFor(own, topics, { rootFacts }), ['a:continues']);
  assert.deepEqual(reasonsFor(own, topics), []);
  assert.deepEqual(
    reasonsFor({ ...own, authorDid: 'did:plc:stranger' }, topics, { rootFacts }),
    []
  );
  assert.deepEqual(reasonsFor(own, topics, { rootFacts: makeFacts('root') }), [], 'untagged root');
  assert.deepEqual(
    reasonsFor({ ...own, replyRoot: uriOf('elsewhere') }, topics, { rootFacts }),
    [],
    'the root of another thread'
  );
  assert.deepEqual(
    reasonsFor({ ...own, authorDid: null }, topics, {
      rootFacts: { ...rootFacts, authorDid: null },
    }),
    [],
    'unknown authors'
  );
});

test('a topic off the latest trending list comes after those on it, whatever its last rank', () => {
  const shared = listedPost('l1');
  const index = buildTopicIndex([
    makeTopic('old', [shared], { rank: 1, listedAt: 1000 }),
    makeTopic('never', [shared], { rank: 1, listedAt: null }),
    makeTopic('now', [shared], { rank: 2, listedAt: 2000 }),
  ]);
  const tags = tagsForId('l1', index);
  assert.deepEqual(
    tags.map((tag) => [tag.topicId, tag.rank]),
    [
      ['now', 2],
      ['old', null],
      ['never', null],
    ]
  );
});

test('ranks count while no topic has been on a trending list read since', () => {
  const shared = listedPost('l1');
  const index = buildTopicIndex([
    makeTopic('second', [shared], { rank: 2, listedAt: null }),
    makeTopic('first', [shared], { rank: 1, listedAt: null }),
  ]);
  assert.deepEqual(
    tagsForId('l1', index).map((tag) => [tag.topicId, tag.rank]),
    [
      ['first', 1],
      ['second', 2],
    ]
  );
});

test('topics come listed first, then by rank, with unranked ones last', () => {
  const both = listedPost('both');
  const quoted = listedPost('quoted');
  const topics = [
    makeTopic('gone', [quoted], { rank: null }),
    makeTopic('q2', [quoted], { rank: 2 }),
    makeTopic('l9', [both], { rank: 9 }),
    makeTopic('q1', [quoted], { rank: 1 }),
    makeTopic('l5', [both], { rank: 5 }),
  ];
  const facts = { ...makeFacts('p', { quote: quoted.uri }), uri: both.uri };
  assert.deepEqual(reasonsFor(facts, topics), [
    'l5:listed',
    'l9:listed',
    'q1:quote',
    'q2:quote',
    'gone:quote',
  ]);
  assert.deepEqual(reasons(tagsForId('both', buildTopicIndex(topics))), ['l5:listed', 'l9:listed']);
});

test('a topic is given once, with its strongest reason', () => {
  const links = ['news.test/one'];
  const posts = threePosts({ links });
  const topics = [makeTopic('a', posts)];
  const listed = posts[0].uri;
  const rootFacts = makeFacts('root', { links });
  const all = makeFacts('p', {
    replyRoot: rootFacts.uri,
    replyParent: listed,
    quote: listed,
    links,
  });
  const without = (...names) =>
    names.reduce((facts, name) => ({ ...facts, [name]: NO_FACTS[name] }), all);
  const check = (facts) => reasonsFor(facts, topics, { rootFacts });
  assert.deepEqual(check({ ...all, uri: listed }), ['a:listed']);
  assert.deepEqual(check(all), ['a:thread']);
  assert.deepEqual(check(without('replyParent')), ['a:quote']);
  assert.deepEqual(check(without('replyParent', 'quote')), ['a:link']);
  assert.deepEqual(check(without('replyParent', 'quote', 'links')), ['a:continues']);
});

/** A post by an account, with a link card and links in the text. */
const sharing = (name, cardUri, ...textUris) =>
  view({
    author: { did: `did:plc:${name}` },
    record: { text: 'Hello there', facets: textUris.map(linkFacet) },
    ...(cardUri && {
      embed: { $type: 'app.bsky.embed.external#view', external: { uri: cardUri } },
    }),
  });

test('sharedUrls gives every address of a page that 3 accounts share', () => {
  const one = 'https://www.news.test/story/?utm_source=x';
  const two = 'http://news.test/story';
  const posts = [sharing('a', one), sharing('b', null, two), sharing('c', one, two)];
  assert.deepEqual(sharedUrls(posts), [one, two]);
  assert.deepEqual(sharedUrls(posts.slice(0, 2)), []);
  assert.deepEqual(sharedUrls([...posts.slice(0, 2), sharing('a', two)]), [], '3 posts by 2');
  assert.deepEqual(
    sharedUrls(['a', 'b', 'c'].map((name) => sharing(name, 'HTTPS://News.test/a b'))),
    ['https://news.test/a%20b']
  );
});

test('sharedUrls gives the pages that most accounts share first', () => {
  const [three, five, four] = ['three', 'five', 'four'].map((name) => `https://news.test/${name}`);
  const posts = ['a', 'b', 'c', 'd', 'e'].map((name, i) =>
    sharing(name, null, ...(i < 3 ? [three] : []), five, ...(i < 4 ? [four] : []))
  );
  // More posts, but not more accounts
  posts.push(...Array.from({ length: 5 }, () => sharing('a', three)));
  assert.deepEqual(sharedUrls(posts), [five, four, three]);
});

test('sharedUrls leaves out what is no address, home pages and GIFs', () => {
  const links = ['news.test/story', 'https://', 'https://news.test/', 'https://tenor.com/view/x'];
  const posts = ['a', 'b', 'c'].map((name) => sharing(name, null, ...links, 5));
  assert.deepEqual(sharedUrls(posts), []);
  assert.deepEqual(sharedUrls([undefined, {}, ...posts]), []);
});

test('sharedUrls counts no post without a known author', () => {
  const url = 'https://news.test/story';
  const unknown = { ...sharing('x', url), author: undefined };
  assert.deepEqual(sharedUrls([sharing('a', url), sharing('b', url), unknown]), []);
});

/** A post whose text has links, each given as the part of the text it covers. */
const linkedPost = (text, ...linkTexts) => {
  const bytes = (value) => new TextEncoder().encode(value).length;
  const facets = linkTexts.map((linkText) => {
    const byteStart = bytes(text.slice(0, text.indexOf(linkText)));
    return {
      ...linkFacet('https://www.bbc.com/news/articles/c123456'),
      index: { byteStart, byteEnd: byteStart + bytes(linkText) },
    };
  });
  return view({ record: { text, facets } });
};

test('a post that shares a link is worth listing only with words of its own', () => {
  const full = 'https://www.bbc.com/news/articles/c123456';
  const short = 'bbc.com/news/arti...';
  for (const [text, ...links] of [
    [''],
    [' \n'],
    ['\u{1F440} !'],
    [full, full],
    [short, short],
    [`\u{1F449}\u{1F3FD} ${short} \u{1F448}`, short],
    [`${short}\n${full}`, short, full],
    ...[
      'bbc.com',
      'www.bbc.com…',
      'bbc.com/news/…',
      'news.bbc.co.uk:80/a',
      'bbc.com?id=1',
      'https://bbc.com#top',
      'bücher.example/a',
    ].map((address) => [address, address]),
    [full],
    [`\u{1F449} HTTP://news.test/one-two (${full})`],
  ]) {
    assert.equal(isWorthListing(linkedPost(text, ...links), 'link'), false, text);
  }
  for (const [text, ...links] of [
    ['Read this'],
    [`Wow ${short}`, short],
    [`\u{1F449}\u{1F3FD} ${short} é`, short],
    [`読む ${short}`, short],
    [`${short} 2`, short],
    ['Bridge attacked overnight', 'Bridge attacked overnight'],
    ...['Story', 'Story...', 'U.S.', '3.55', '橋が一晩で攻撃された。', '大桥一夜之间遭到袭击'].map(
      (words) => [words, words]
    ),
    ['橋が一晩で攻撃された。'],
    [`${full} wow`],
    [`Wow:\n${full}`],
  ]) {
    assert.equal(isWorthListing(linkedPost(text, ...links), 'link'), true, text);
  }
});

test('only posts found by a link need words', () => {
  for (const via of ['quote', 'reply']) assert.equal(isWorthListing(linkedPost(''), via), true);
});

test('a facet that is not a link, or is malformed, takes no words away', () => {
  const tag = {
    index: { byteStart: 0, byteEnd: 5 },
    features: [{ $type: 'app.bsky.richtext.facet#tag', tag: 'news' }],
  };
  const withoutRange = { ...linkFacet('https://news.test/story'), index: undefined };
  for (const facets of [[tag], [withoutRange], [null], {}]) {
    assert.equal(isWorthListing(view({ record: { text: '#news', facets } }), 'link'), true);
  }
  assert.equal(isWorthListing({}, 'link'), false);
});

test('a link facet with an impossible range is ignored', () => {
  const text = 'bbc.com/a';
  const listing = (byteStart, byteEnd) => {
    const facets = [{ ...linkFacet('https://bbc.com/a'), index: { byteStart, byteEnd } }];
    return isWorthListing(view({ record: { text, facets } }), 'link');
  };
  assert.equal(listing(0, 9), false);
  for (const range of [
    [-9, 9],
    [0, -0.5],
    [0, 0],
    [9, 0],
    [0, '9'],
    [0, undefined],
  ]) {
    assert.equal(listing(...range), true, String(range));
  }
});

test('a post that links to more than 3 pages is not worth listing', () => {
  const pages = ['a', 'b', 'c', 'd'].map((name) => `https://news.test/${name}`);
  for (const via of ['quote', 'link', 'reply']) {
    assert.equal(isWorthListing(sharing('x', ...pages), via), false, via);
    assert.equal(isWorthListing(sharing('x', ...pages.slice(0, 3)), via), true, via);
    const repeated = sharing('x', ...pages.slice(0, 3), 'https://www.news.test/a/');
    assert.equal(isWorthListing(repeated, via), true, `${via}: 3 pages in 4 links`);
  }
});
