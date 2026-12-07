import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  feedViewPost,
  postView,
  profileViewBasic,
  profileViewDetailed,
  threadView,
  threadViewV2,
} from '../fake/views.mjs';
import { createWorld } from '../world/world.mjs';

function threadWorld() {
  const world = createWorld();
  const did = world.addAccount({ handle: 'threader.test', displayName: 'Thread Er' });
  const other = world.addAccount({ handle: 'replier.test', displayName: 'Re Plier' });
  const root = world.addPost({ author: did, text: 'One', minutesAgo: 30 });
  const second = world.addPost({ author: did, text: 'Two', minutesAgo: 29, replyTo: root });
  const third = world.addPost({ author: did, text: 'Three', minutesAgo: 28, replyTo: second });
  const aside = world.addPost({ author: other, text: 'Aside', minutesAgo: 27, replyTo: root });
  return { world, did, root, second, third, aside };
}

test('postView has the fields bsky.app reads', () => {
  const world = createWorld();
  const uri = [...world.posts.keys()][0];
  const view = postView(world, uri);
  assert.equal(view.uri, uri);
  assert.match(view.cid, /^bafyrei/);
  assert.equal(view.$type, 'app.bsky.feed.defs#postView');
  assert.equal(view.author.did, world.posts.get(uri).authorDid);
  assert.equal(view.record.$type, 'app.bsky.feed.post');
  assert.equal(typeof view.record.text, 'string');
  assert.equal(view.record.createdAt, world.posts.get(uri).createdAt);
  assert.ok(Date.parse(view.indexedAt) >= Date.parse(view.record.createdAt));
  assert.equal(typeof view.likeCount, 'number');
  assert.deepEqual(view.labels, []);
  assert.equal(typeof view.viewer, 'object');
});

test('avatar URLs point at cdn.bsky.app', () => {
  const world = createWorld();
  const basic = profileViewBasic(world, world.me);
  assert.equal(new URL(basic.avatar).host, 'cdn.bsky.app');
  assert.match(basic.avatar, /\/img\/avatar\/plain\/did:plc:[a-z2-7]{24}\/.+@jpeg$/);
  const detailed = profileViewDetailed(world, world.me);
  assert.equal(detailed.handle, 'demo.test');
  assert.equal(typeof detailed.followersCount, 'number');
  // No banner: bsky.app draws a plain block without one, and no scene shows a profile page.
  assert.equal(detailed.banner, undefined);
});

test('image embeds become views with cdn URLs', () => {
  const world = createWorld();
  const withImages = [...world.posts.keys()].find(
    (u) => world.posts.get(u).embed?.type === 'images'
  );
  const view = postView(world, withImages);
  assert.equal(view.embed.$type, 'app.bsky.embed.images#view');
  assert.equal(new URL(view.embed.images[0].thumb).host, 'cdn.bsky.app');
  const { key } = world.posts.get(withImages).embed.images[0];
  assert.match(view.embed.images[0].thumb, new RegExp(`/img/feed_thumbnail/plain/.+/${key}@jpeg$`));
  assert.match(
    view.embed.images[0].fullsize,
    new RegExp(`/img/feed_fullsize/plain/.+/${key}@jpeg$`)
  );
  assert.equal(view.record.embed.$type, 'app.bsky.embed.images');
});

test('threadView nests replies and gives replies a parent', () => {
  const { world, root, second, third } = threadWorld();
  const view = threadView(world, root);
  assert.equal(view.$type, 'app.bsky.feed.defs#threadViewPost');
  assert.equal(view.post.uri, root);
  assert.equal(view.replies.length, 2);
  const chain = view.replies.find((r) => r.post.uri === second);
  assert.equal(chain.replies[0].post.uri, third);

  const leaf = threadView(world, third);
  assert.equal(leaf.parent.post.uri, second);
  assert.equal(leaf.parent.parent.post.uri, root);
  assert.deepEqual(leaf.replies, []);
});

test('threadView honors depth', () => {
  const { world, root, second, aside } = threadWorld();
  const view = threadView(world, root, { depth: 1 });
  const byUri = new Map(view.replies.map((r) => [r.post.uri, r]));
  // As the real AppView does: a post at the depth limit with replies has no replies key, so
  // clients know to fetch more; one without replies has an empty list
  assert.equal(byUri.get(second).post.replyCount, 1);
  assert.ok(!('replies' in byUri.get(second)));
  assert.deepEqual(byUri.get(aside).replies, []);
});

test('feedViewPost for a reply includes root and parent', () => {
  const { world, root, second, third } = threadWorld();
  const entry = feedViewPost(world, third);
  assert.equal(entry.post.uri, third);
  assert.equal(entry.reply.root.uri, root);
  assert.equal(entry.reply.parent.uri, second);
  assert.equal(feedViewPost(world, root).reply, undefined);
});

test('feedViewPost for a repost has a reasonRepost', () => {
  const world = createWorld();
  const entry = world.timeline.find((e) => typeof e === 'object');
  const view = feedViewPost(world, entry);
  assert.equal(view.reason.$type, 'app.bsky.feed.defs#reasonRepost');
  assert.equal(view.reason.by.did, entry.by);
  assert.equal(view.post.uri, entry.repostOf);
});

test('threadViewV2 is a flat list with ancestors above and replies below', () => {
  const { world, root, second, third, aside } = threadWorld();
  const view = threadViewV2(world, second);
  assert.equal(view.hasOtherReplies, false);
  assert.deepEqual(
    view.thread.map((t) => [t.depth, t.uri]),
    [
      [-1, root],
      [0, second],
      [1, third],
    ]
  );
  const anchor = view.thread[1].value;
  assert.equal(anchor.$type, 'app.bsky.unspecced.defs#threadItemPost');
  assert.equal(anchor.post.uri, second);
  assert.equal(anchor.moreParents, false);
  assert.equal(anchor.moreReplies, 0);
  assert.equal(anchor.opThread, true);
  const full = threadViewV2(world, root);
  assert.deepEqual(full.thread.map((t) => t.uri).sort(), [root, second, third, aside].sort());
  assert.equal(full.thread[0].uri, root);
});

test('threadViewV2 honors above, below and branchingFactor', () => {
  const { world, root, second } = threadWorld();
  const noAbove = threadViewV2(world, second, { above: false });
  assert.equal(noAbove.thread[0].uri, second);
  assert.equal(noAbove.thread[0].value.moreParents, true);
  const shallow = threadViewV2(world, root, { below: 1 });
  assert.ok(shallow.thread.every((t) => t.depth <= 1));
  assert.equal(shallow.thread.find((t) => t.uri === second).value.moreReplies, 1);
  // The anchor's direct replies are all returned; deeper levels are limited
  const narrow = threadViewV2(world, root, { branchingFactor: 1 });
  assert.equal(narrow.thread[0].value.moreReplies, 0);
  assert.equal(narrow.thread.filter((t) => t.depth === 1).length, 2);
  assert.equal(threadViewV2(world, 'at://nope/app.bsky.feed.post/x'), undefined);
});
