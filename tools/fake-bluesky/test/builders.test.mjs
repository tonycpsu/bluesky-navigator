import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFakeBluesky } from '../fake/xrpc.mjs';
import { worldBuilder } from '../world/builders.mjs';
import { imageJpeg } from '../world/images.mjs';
import { WALKTHROUGH_NOW, createWorld } from '../world/world.mjs';
import { assertWorldInvariants, imageKeys } from './helpers.mjs';

const timeline = (world) => {
  const fake = createFakeBluesky(world);
  const { status, json } = fake.handle({
    method: 'GET',
    nsid: 'app.bsky.feed.getTimeline',
    params: { limit: '100' },
  });
  assert.equal(status, 200);
  return json.feed;
};
const uris = (feed) => feed.map((item) => item.post.uri);

test('an empty build is a world with just the demo account', () => {
  const world = worldBuilder().build();
  assert.equal(world.accounts.get(world.me).handle, 'demo.test');
  assert.equal(world.accounts.size, 4);
  assert.deepEqual(timeline(world), []);
  assertWorldInvariants(world, 'empty');
});

test('withAccounts adds followed accounts with vendored avatars', () => {
  const world = worldBuilder().withAccounts(5).build();
  assert.equal(world.accounts.size, 6);
  assert.equal(world.follows.size, 5);
  for (const account of world.accounts.values()) assert.ok(imageJpeg(account.avatarKey).length);
  assert.throws(() => worldBuilder().withAccounts(0), /withAccounts/);
  assert.throws(() => worldBuilder().withAccounts(11), /at most 10/);
});

test('withFeed answers getTimeline with n posts, newest first, minutesApart apart', () => {
  const builder = worldBuilder().withAccounts(2).withFeed(4, { minutesApart: 10 });
  const world = builder.build();
  const feed = timeline(world);
  assert.deepEqual(uris(feed), builder.refs().feed);
  assert.equal(feed.length, 4);
  const times = feed.map((item) => Date.parse(item.post.record.createdAt));
  assert.deepEqual(
    times.slice(1).map((t, i) => times[i] - t),
    [600_000, 600_000, 600_000]
  );
  assert.equal(new Set(feed.map((item) => item.post.author.handle)).size, 2);
  assert.equal(new Set(feed.map((item) => item.post.record.text)).size, 4);
  assertWorldInvariants(world, 'feed');
});

test('builds are deterministic and independent of call order', () => {
  const make = () => worldBuilder().withFeed(3).withQuote(1).withLink(0).build();
  assert.deepStrictEqual(make(), make());
  assert.deepStrictEqual(
    worldBuilder().withLink(0).withQuote(1).withFeed(3).build(),
    worldBuilder().withFeed(3).withQuote(1).withLink(0).build()
  );
});

test('withSelfThread chains replies to the root, all in the feed', () => {
  const builder = worldBuilder().withFeed(3).withSelfThread({ length: 4 });
  const world = builder.build();
  const { feed, selfThread } = builder.refs();
  assert.equal(selfThread.length, 4);
  selfThread.forEach((uri, i) => {
    const post = world.posts.get(uri);
    assert.equal(post.authorDid, world.posts.get(selfThread[0]).authorDid);
    if (i === 0) assert.equal(post.reply, undefined);
    else assert.deepEqual(post.reply, { root: selfThread[0], parent: selfThread[i - 1] });
  });
  const items = timeline(world);
  assert.equal(items.length, 7);
  assert.deepEqual(uris(items), [...selfThread.toReversed(), ...feed]);
  assertWorldInvariants(world, 'self-thread');
});

test('withSelfThread({ firstInFeed: false }) leaves the first post out of the timeline', () => {
  const builder = worldBuilder().withFeed(2).withSelfThread({ firstInFeed: false });
  const world = builder.build();
  const { feed, selfThread } = builder.refs();
  assert.equal(selfThread.length, 3);
  assert.deepEqual(uris(timeline(world)), [...selfThread.slice(1).toReversed(), ...feed]);
  assert.ok(world.posts.has(selfThread[0]));
  assertWorldInvariants(world, 'self-thread, first not in feed');
});

test('withSelfThread({ conversation: true }) starts the thread inside a conversation', () => {
  const builder = worldBuilder().withFeed(2).withSelfThread({ length: 2, conversation: true });
  const world = builder.build();
  const { conversation, selfThread, feed } = builder.refs();
  const [opening, answer] = conversation;
  const authorOf = (uri) => world.posts.get(uri).authorDid;
  assert.equal(authorOf(opening), authorOf(selfThread[0]));
  assert.notEqual(authorOf(answer), authorOf(opening));
  assert.deepEqual(world.posts.get(selfThread[0]).reply, { root: opening, parent: answer });
  assert.deepEqual(world.posts.get(selfThread[1]).reply, { root: opening, parent: selfThread[0] });
  assert.deepEqual(uris(timeline(world)), [...selfThread.toReversed(), opening, ...feed]);
  assertWorldInvariants(world, 'conversation');
});

test('withSelfThread takes an author, including the demo account', () => {
  const builder = worldBuilder().withSelfThread({ author: 'demo.test', length: 2 });
  const world = builder.build();
  for (const uri of builder.refs().selfThread) {
    assert.equal(world.posts.get(uri).authorDid, world.me);
  }
  assert.throws(() => worldBuilder().withSelfThread({ author: 'nobody.test' }).build());
});

test('withReplies adds replies under a feed post, out of the timeline', () => {
  const builder = worldBuilder().withFeed(3).withReplies(1, 4);
  const world = builder.build();
  const { feed, replies } = builder.refs();
  assert.equal(replies[1].length, 4);
  assert.equal(world.posts.get(feed[1]).replyCount, 4);
  for (const uri of replies[1]) assert.equal(world.posts.get(uri).reply.parent, feed[1]);
  assert.deepEqual(uris(timeline(world)), feed);
  assertWorldInvariants(world, 'replies');
});

test('withReplies nested gives each top-level reply its own children', () => {
  const b = worldBuilder().withFeed(3).withReplies(0, 2, { nested: 2 });
  const world = b.build();
  const refs = b.refs();
  assert.equal(refs.topLevelReplies[0].length, 2);
  assert.equal(refs.replies[0].length, 6);
  for (const top of refs.topLevelReplies[0]) {
    const children = refs.replies[0].filter((u) => world.posts.get(u).reply?.parent === top);
    assert.equal(children.length, 2);
  }
  assertWorldInvariants(world);
});

test('withRepost puts a repost of a feed post in the timeline', () => {
  const builder = worldBuilder().withFeed(3).withRepost(2, 'orla.test');
  const world = builder.build();
  const { feed } = builder.refs();
  const items = timeline(world);
  assert.equal(items.length, 4);
  const repost = items.find((item) => item.reason);
  assert.equal(repost.reason.by.handle, 'orla.test');
  assert.equal(repost.post.uri, feed[2]);
  assert.ok(Date.parse(repost.reason.indexedAt) > Date.parse(repost.post.record.createdAt));
  assertWorldInvariants(world, 'repost');
});

test('withQuote adds a post that embeds the feed post', () => {
  const builder = worldBuilder().withFeed(3).withQuote(0);
  const world = builder.build();
  const [quote] = builder.refs().quotes;
  const items = timeline(world);
  assert.equal(items.length, 4);
  const view = items.find((item) => item.post.uri === quote).post;
  assert.equal(view.embed.$type, 'app.bsky.embed.record#view');
  assert.equal(view.embed.record.uri, builder.refs().feed[0]);
  assertWorldInvariants(world, 'quote');
});

test('withLink gives a feed post a link facet, an external embed and a link card', () => {
  const builder = worldBuilder().withFeed(3).withLink(1);
  const world = builder.build();
  const [link] = builder.refs().links;
  assert.equal(link, builder.refs().feed[1]);
  const view = timeline(world).find((item) => item.post.uri === link).post;
  assert.equal(view.embed.$type, 'app.bsky.embed.external#view');
  const { uri } = view.embed.external;
  assert.equal(view.record.facets[0].features[0].uri, uri);
  assert.ok(world.linkCards.get(uri).imageKey);
  assert.ok(imageKeys(world).size > 0);
  assertWorldInvariants(world, 'link');
});

test('withMutedWord adds one post, older than the feed, that says the word', () => {
  const builder = worldBuilder().withFeed(3).withMutedWord('toaster');
  const world = builder.build();
  const [muted] = builder.refs().muted;
  assert.match(world.posts.get(muted).text, /toaster/);
  assert.deepEqual(uris(timeline(world)), [...builder.refs().feed, muted]);
  for (const uri of builder.refs().feed) assert.doesNotMatch(world.posts.get(uri).text, /toaster/);
  assert.throws(() => worldBuilder().withMutedWord(''));
});

test('a builder that uses every method makes a valid world', () => {
  const builder = worldBuilder()
    .withAccounts(4)
    .withFeed(8)
    .withSelfThread({ author: 'orla.test', length: 3, firstInFeed: false })
    .withReplies(0, 6)
    .withReplies(3, 2)
    .withRepost(1)
    .withQuote(2)
    .withLink(4)
    .withMutedWord('beans');
  const world = builder.build();
  assertWorldInvariants(world, 'everything');
  assert.equal(imageKeys(world).size > 0, true);
  assert.ok(Date.parse(WALKTHROUGH_NOW) > 0);
});

test('post indexes outside the feed are rejected at build', () => {
  assert.throws(() => worldBuilder().withFeed(2).withReplies(2, 1).build(), /no post 2/);
  assert.throws(() => worldBuilder().withFeed(2).withRepost(5).build(), /no post 5/);
  assert.throws(() => worldBuilder().withQuote(0).build(), /no post 0/);
});

test('the base world is unchanged by the builder module', () => {
  assert.deepStrictEqual(createWorld(), createWorld());
});

test('reposts and quotes stay between their neighbors in the feed order', () => {
  const builder = worldBuilder().withFeed(4, { minutesApart: 2 }).withRepost(1).withQuote(2);
  const world = builder.build();
  const { feed, quotes } = builder.refs();
  const order = timeline(world).map((item) =>
    item.reason ? `repost:${item.post.uri}` : item.post.uri
  );
  assert.deepEqual(order, [feed[0], `repost:${feed[1]}`, feed[1], quotes[0], feed[2], feed[3]]);
  assertWorldInvariants(world, 'minutesApart 2');
});

test('reposts and quotes need minutesApart of at least 2', () => {
  assert.throws(
    () => worldBuilder().withFeed(3, { minutesApart: 1 }).withQuote(1).build(),
    /at least 2/
  );
  assert.throws(
    () => worldBuilder().withFeed(3, { minutesApart: 1 }).withRepost(1).build(),
    /at least 2/
  );
  const builder = worldBuilder().withFeed(3, { minutesApart: 1 }).withLink(1).withReplies(0, 2);
  const world = builder.build();
  assert.deepEqual(uris(timeline(world)), builder.refs().feed);
});

test('a long self-thread is rejected rather than interleaving with the feed', () => {
  assert.throws(
    () => worldBuilder().withFeed(2).withSelfThread({ length: 26 }).build(),
    /at most 25/
  );
  const builder = worldBuilder().withFeed(2).withSelfThread({ length: 25 });
  const items = uris(timeline(builder.build()));
  assert.deepEqual(items.slice(-2), builder.refs().feed);
});

test('withSelfThread copies its options and names an unknown author', () => {
  const opts = { length: 2 };
  const builder = worldBuilder().withSelfThread(opts);
  opts.length = 5;
  builder.build();
  assert.equal(builder.refs().selfThread.length, 2);
  assert.throws(
    () => worldBuilder().withSelfThread({ author: 'nobody.test' }).build(),
    /unknown author "nobody.test"/
  );
});

test("withSelfThread places a photo and another account's reply at the given posts", () => {
  const builder = worldBuilder()
    .withAccounts()
    .withSelfThread({ length: 3, imageAt: 1, otherReplyAt: 2 });
  const world = builder.build();
  const { selfThread, selfThreadReplies } = builder.refs();
  const byUri = new Map(timeline(world).map((item) => [item.post.uri, item.post]));
  assert.deepEqual(
    selfThread.map((uri) => byUri.get(uri).embed?.$type),
    [undefined, 'app.bsky.embed.images#view', undefined]
  );
  assert.equal(selfThreadReplies.length, 1);
  const { status, json } = createFakeBluesky(world).handle({
    method: 'GET',
    nsid: 'app.bsky.feed.getPostThread',
    params: { uri: selfThread[2] },
  });
  assert.equal(status, 200);
  assert.deepEqual(
    json.thread.replies.map((reply) => reply.post.uri),
    selfThreadReplies
  );
  assert.notEqual(json.thread.replies[0].post.author.did, json.thread.post.author.did);
  assertWorldInvariants(world, 'self thread image and reply');
});

test('withSelfThread({ linkAt }) gives a post a link card', () => {
  const builder = worldBuilder().withSelfThread({ length: 2, linkAt: 1 });
  const world = builder.build();
  const uri = builder.refs().selfThread[1];
  const { embed } = timeline(world).find((item) => item.post.uri === uri).post;
  assert.equal(embed.$type, 'app.bsky.embed.external#view');
  assert.ok(embed.external.thumb);
});

test('withSelfThread takes several posts for imageAt, each with its own photo', () => {
  const builder = worldBuilder().withSelfThread({ length: 3, imageAt: [0, 2] });
  const world = builder.build();
  const thumbs = builder
    .refs()
    .selfThread.map((uri) => timeline(world).find((item) => item.post.uri === uri).post.embed)
    .map((embed) => embed?.images[0].thumb);
  assert.equal(thumbs[1], undefined);
  assert.ok(thumbs[0] && thumbs[2] && thumbs[0] !== thumbs[2]);
  assert.throws(() =>
    worldBuilder()
      .withSelfThread({ length: 3, imageAt: [0, 3] })
      .build()
  );
});

test('withSelfThread rejects imageAt and otherReplyAt outside the thread', () => {
  for (const name of ['imageAt', 'otherReplyAt']) {
    for (const at of [-1, 3, 1.5, '1']) {
      assert.throws(
        () =>
          worldBuilder()
            .withSelfThread({ length: 3, [name]: at })
            .build(),
        new RegExp(`${name} must be a thread post index`)
      );
    }
  }
});

test('refs() throws when the builder changed after the last build', () => {
  const builder = worldBuilder().withFeed(2);
  assert.equal(builder.refs().feed.length, 2);
  builder.build();
  builder.withFeed(3);
  assert.throws(() => builder.refs(), /stale/);
  builder.build();
  assert.equal(builder.refs().feed.length, 3);
});

test('withImage gives a feed post an image embed with the vendored photo', () => {
  const builder = worldBuilder().withFeed(2).withImage(1);
  const feed = timeline(builder.build());
  const view = feed.find((item) => item.post.uri === builder.refs().feed[1]).post;
  assert.equal(view.embed.$type, 'app.bsky.embed.images#view');
  assert.match(view.embed.images[0].thumb, /garden-tomatoes@jpeg$/);
  assert.ok(imageJpeg('garden-tomatoes').length > 0);
  assert.throws(() => worldBuilder().withFeed(1).withImage(3).build(), /no post 3/);
  assert.throws(() => worldBuilder().withFeed(1).withLink(0).withImage(0).build(), /link card/);
});

test('withText replaces a feed post text, keeping its marker', () => {
  const builder = worldBuilder().withFeed(2).withText(1, 'One\ntwo');
  const feed = timeline(builder.build());
  const text = (index) =>
    feed.find((item) => item.post.uri === builder.refs().feed[index]).post.record.text;
  assert.equal(text(1), 'One\ntwo (post 2)');
  assert.match(text(0), /\(post 1\)$/);
  assert.throws(() => worldBuilder().withFeed(1).withText(2, 'x').build(), /no post 2/);
  assert.throws(() => worldBuilder().withText(0, ''), /needs a text/);
});

test('withImage declares the given size as the aspect ratio, landscape by default', () => {
  const builder = worldBuilder()
    .withFeed(2)
    .withImage(0)
    .withImage(1, 'ridge-sunrise', { width: 1053, height: 1340 });
  const feed = timeline(builder.build());
  const ratio = (index) =>
    feed.find((item) => item.post.uri === builder.refs().feed[index]).post.embed.images[0]
      .aspectRatio;
  assert.deepEqual(ratio(0), { width: 1200, height: 800 });
  assert.deepEqual(ratio(1), { width: 1053, height: 1340 });
  assert.throws(() => worldBuilder().withImage(0, 'ridge-sunrise', { width: 0 }), /width/);
});

test('withSelfThread({ longText: true }) fills each post close to the 300-character limit', () => {
  const builder = worldBuilder().withAccounts().withSelfThread({ length: 4, longText: true });
  const world = builder.build();
  const byUri = new Map(timeline(world).map((item) => [item.post.uri, item.post]));
  builder.refs().selfThread.forEach((uri, i) => {
    const text = byUri.get(uri).record.text;
    assert.ok(text.length > 250 && text.length <= 300, `post ${i + 1} is ${text.length} long`);
    assert.ok(text.endsWith(`(${i + 1}/4)`));
  });
  assertWorldInvariants(world, 'self thread long text');
});

test('withMostBlocked puts accounts on the Skylens lists by index', () => {
  const world = worldBuilder()
    .withAccounts(3)
    .withMostBlocked({ all: [0], recent: [1, 2] })
    .build();
  const handles = (list) => world.skylens[list].map((entry) => entry.handle);
  assert.equal(handles('all').length, 1);
  assert.equal(handles('recent').length, 2);
  for (const handle of [...handles('all'), ...handles('recent')]) {
    assert.ok(world.resolve(handle).startsWith('did:'), handle);
  }
  assert.throws(
    () =>
      worldBuilder()
        .withAccounts(2)
        .withMostBlocked({ all: [5] })
        .build(),
    /no account 5/
  );
  assert.deepEqual(worldBuilder().withAccounts().build().skylens, { all: [], recent: [] });
});

test('withBlockCounts sets Constellation block counts by account index', () => {
  const world = worldBuilder().withAccounts(3).withBlockCounts({ 0: 5000, 2: 12 }).build();
  assert.equal(world.blockCounts.size, 2);
  for (const [did, count] of world.blockCounts) {
    assert.ok(did.startsWith('did:'), did);
    assert.ok([5000, 12].includes(count));
  }
  assert.throws(
    () => worldBuilder().withAccounts(2).withBlockCounts({ 5: 1 }).build(),
    /no account 5/
  );
  assert.throws(() => worldBuilder().withBlockCounts({ 0: -1 }), /count must be an integer/);
  assert.throws(() => worldBuilder().withBlockCounts({ x: 1 }), /index must be an integer/);
  assert.equal(worldBuilder().withAccounts().build().blockCounts.size, 0);
});

test('withFollowerCounts sets Constellation follower counts by account index', () => {
  const world = worldBuilder().withAccounts(3).withFollowerCounts({ 1: 13068 }).build();
  assert.equal(world.followerCounts.size, 1);
  assert.deepEqual([...world.followerCounts.values()], [13068]);
  assert.throws(
    () => worldBuilder().withAccounts(2).withFollowerCounts({ 5: 1 }).build(),
    /no account 5/
  );
  assert.throws(() => worldBuilder().withFollowerCounts({ 0: -1 }), /count must be an integer/);
  assert.equal(worldBuilder().withAccounts().build().followerCounts.size, 0);
});

test('withUnfollowed unfollows accounts by index and keeps their posts on the timeline', () => {
  const builder = worldBuilder().withAccounts(3).withFeed(3).withUnfollowed([0, 2]);
  const world = builder.build();
  const authors = builder.refs().feed.map((uri) => world.posts.get(uri).authorDid);
  assert.equal(world.follows.size, 1);
  assert.ok(world.follows.has(authors[1]));
  assert.ok(!world.follows.has(authors[0]));
  for (const uri of builder.refs().feed) assert.ok(world.timeline.includes(uri));
  assert.throws(() => worldBuilder().withAccounts(2).withUnfollowed([5]).build(), /no account 5/);
  assert.throws(() => worldBuilder().withUnfollowed([-1]), /index must be an integer/);
});

test('withProfileFollowerCounts sets the followersCount getProfiles answers', () => {
  const builder = worldBuilder()
    .withAccounts(3)
    .withFeed(3)
    .withProfileFollowerCounts({ 0: 44740 });
  const world = builder.build();
  const author = world.posts.get(builder.refs().feed[0]).authorDid;
  const fake = createFakeBluesky(world);
  const { status, json } = fake.handle({
    method: 'GET',
    nsid: 'app.bsky.actor.getProfiles',
    params: { actors: [author] },
  });
  assert.equal(status, 200);
  assert.equal(json.profiles[0].followersCount, 44740);
  assert.throws(
    () => worldBuilder().withAccounts(2).withProfileFollowerCounts({ 5: 1 }).build(),
    /no account 5/
  );
  assert.throws(
    () => worldBuilder().withProfileFollowerCounts({ 0: -1 }),
    /count must be an integer/
  );
});

test('withVideo gives a feed post a video embed with a vendored poster', () => {
  const builder = worldBuilder().withFeed(3).withVideo(1, 'teapot-sketch');
  const world = builder.build();
  const view = timeline(world).find((item) => item.post.uri === builder.refs().feed[1]).post;
  assert.equal(view.embed.$type, 'app.bsky.embed.video#view');
  assert.match(view.embed.thumbnail, /\/teapot-sketch\/thumbnail\.jpg$/);
  assert.ok(imageKeys(world).has('teapot-sketch'));
  assertWorldInvariants(world, 'video');
  assert.throws(() => worldBuilder().withFeed(2).withLink(0).withVideo(0).build(), /embed/);
});

test('withQuote takes media beside the quote and an unavailable state', () => {
  const builder = worldBuilder()
    .withFeed(3)
    .withQuote(0, { media: 'images' })
    .withQuote(1, { state: 'blocked' })
    .withQuote(2, { media: 'video', state: 'detached' });
  const world = builder.build();
  const [withImage, blocked, detached] = builder
    .refs()
    .quotes.map((uri) => timeline(world).find((item) => item.post.uri === uri).post.embed);
  assert.equal(withImage.$type, 'app.bsky.embed.recordWithMedia#view');
  assert.equal(withImage.record.record.uri, builder.refs().feed[0]);
  assert.equal(withImage.media.$type, 'app.bsky.embed.images#view');
  assert.equal(blocked.record.$type, 'app.bsky.embed.record#viewBlocked');
  assert.equal(detached.record.record.$type, 'app.bsky.embed.record#viewDetached');
  assert.equal(detached.media.$type, 'app.bsky.embed.video#view');
  assertWorldInvariants(world, 'quote media');
  assert.throws(() => worldBuilder().withQuote(0, { media: 'gif' }), /media/);
  assert.throws(() => worldBuilder().withQuote(0, { state: 'gone' }), /state/);
});

test('withReplies embeds gives top-level replies the named embeds', () => {
  const kinds = [
    'image',
    'images',
    'video',
    'link',
    'quote',
    'quoteWithImage',
    'quoteBlocked',
    'quoteNotFound',
    'quoteDetached',
    null,
  ];
  const builder = worldBuilder()
    .withFeed(2)
    .withReplies(0, kinds.length, { embeds: kinds, quoteOf: 1 });
  const world = builder.build();
  const fake = createFakeBluesky(world);
  const { json } = fake.handle({
    method: 'GET',
    nsid: 'app.bsky.feed.getPostThread',
    params: { uri: builder.refs().feed[0] },
  });
  const embeds = json.thread.replies.map((reply) => reply.post.embed);
  assert.equal(embeds.length, kinds.length);
  const quotedUri = builder.refs().feed[1];
  assert.equal(embeds[0].images.length, 1);
  assert.equal(embeds[1].images.length, 4);
  assert.ok(embeds[1].images.every((image) => image.alt && image.thumb && image.fullsize));
  assert.equal(embeds[2].$type, 'app.bsky.embed.video#view');
  assert.equal(embeds[3].$type, 'app.bsky.embed.external#view');
  assert.equal(embeds[4].record.uri, quotedUri);
  assert.equal(embeds[5].$type, 'app.bsky.embed.recordWithMedia#view');
  assert.equal(embeds[5].record.record.uri, quotedUri);
  assert.equal(embeds[6].record.blocked, true);
  assert.equal(embeds[7].record.notFound, true);
  assert.equal(embeds[8].record.detached, true);
  assert.equal(embeds[9], undefined);
  assertWorldInvariants(world, 'reply embeds');
  assert.throws(() => worldBuilder().withReplies(0, 1, { embeds: ['gif'] }), /unknown embed/);
  assert.throws(() => worldBuilder().withReplies(0, 1, { embeds: ['image', 'video'] }), /at most/);
});

test('withTrends takes posts as a count or a list of specs only', () => {
  const build = (posts) =>
    worldBuilder()
      .withAccounts()
      .withTrends([{ id: 'a', name: 'A', posts }]);
  for (const posts of [-1, 1.5, '3', null, {}]) assert.throws(() => build(posts), /posts/);
  assert.equal(build(3).build().topicFeeds.get('a').length, 3);
  assert.equal(
    build([{ text: 'One' }])
      .build()
      .topicFeeds.get('a').length,
    1
  );
  assert.equal(build(undefined).build().topicFeeds.get('a').length, 0);
});

test('withEdit changes each world as it is built, and can add refs', () => {
  const builder = worldBuilder()
    .withAccounts(4)
    .withFeed(2)
    .withTrends([{ id: 'a', name: 'A', posts: 1 }])
    .withEdit((world, refs) => {
      world.topicFeeds.get('a').push(refs.feed[0]);
      const listed = world.topicFeeds.get('a')[0];
      return {
        reply: world.addPost({
          author: 'orla.test',
          minutesAgo: 0,
          text: 'A reply',
          replyTo: listed,
        }),
      };
    })
    .withEdit((world, refs) => ({ first: refs.feed[0] }));
  for (let i = 0; i < 2; i++) {
    const world = builder.build();
    const { feed, reply, first } = builder.refs();
    const topic = world.topicFeeds.get('a');
    assert.equal(topic.length, 2);
    assert.equal(topic[1], feed[0]);
    assert.equal(world.posts.get(reply).reply.parent, topic[0]);
    assert.equal(world.timeline[0], reply);
    assert.equal(first, feed[0]);
  }
  assert.throws(() => worldBuilder().withEdit('x'), /withEdit/);
});
