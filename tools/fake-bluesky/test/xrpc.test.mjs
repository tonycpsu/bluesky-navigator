import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import { HARMLESS } from '../fake/allowlist.mjs';
import { KNOWN_NUXS, createFakeBluesky } from '../fake/xrpc.mjs';
import { worldBuilder } from '../world/builders.mjs';
import { TOPIC_FEED_PREFIX, WALKTHROUGH_NOW, createWorld, textFacets } from '../world/world.mjs';

function setup(extraPosts = 0) {
  const world = createWorld();
  for (let i = 0; i < extraPosts; i++) {
    world.addPost({ author: 'orla.test', text: `Extra ${i}`, minutesAgo: 3000 + i });
  }
  const fake = createFakeBluesky(world);
  const call = (nsid, params = {}, body) => fake.handle({ method: 'GET', nsid, params, body });
  const post = (nsid, body) => fake.handle({ method: 'POST', nsid, params: {}, body });
  return { world, fake, call, post };
}

const likeBody = (world, uri) => ({
  repo: world.me,
  collection: 'app.bsky.feed.like',
  record: {
    $type: 'app.bsky.feed.like',
    subject: { uri, cid: world.posts.get(uri).cid },
    createdAt: 'x',
  },
});

test('getTimeline pages 30 at a time and ends without a cursor', () => {
  const { world, call } = setup(20);
  const total = world.timeline.length;
  assert.ok(total > 30);
  const page1 = call('app.bsky.feed.getTimeline', { limit: '30' });
  assert.equal(page1.status, 200);
  assert.equal(page1.json.feed.length, 30);
  assert.ok(page1.json.cursor);
  const page2 = call('app.bsky.feed.getTimeline', { limit: '30', cursor: page1.json.cursor });
  assert.equal(page2.json.feed.length, total - 30);
  assert.equal(page2.json.cursor, undefined);
  const seen = [...page1.json.feed, ...page2.json.feed].map(
    (f) => `${f.post.uri}|${f.reason?.by.did}`
  );
  assert.equal(new Set(seen).size, total);
});

test('a getTimeline poll (limit=1) with nothing new matches the top of the loaded feed', () => {
  const { call } = setup();
  const page = call('app.bsky.feed.getTimeline', { limit: '30' }).json.feed;
  const poll = call('app.bsky.feed.getTimeline', { limit: '1' }).json.feed;
  assert.equal(poll.length, 1);
  // The fields a client compares to decide "new posts": post identity and the repost reason.
  const identity = (item) => ({
    uri: item.post.uri,
    cid: item.post.cid,
    indexedAt: item.post.indexedAt,
    reason: item.reason && {
      type: item.reason.$type,
      by: item.reason.by.did,
      uri: item.reason.uri,
      cid: item.reason.cid,
      indexedAt: item.reason.indexedAt,
    },
  });
  assert.deepEqual(identity(poll[0]), identity(page[0]));
});

test('getTimeline default page is 30, and the last page has no cursor', () => {
  const { world, call } = setup();
  // The base world has more than one page of Following feed (06-filters relies on that: its `/31`; 02-unread-sort cuts the feed to this first page).
  assert.ok(world.timeline.length > 30 && world.timeline.length <= 60);
  const first = call('app.bsky.feed.getTimeline');
  assert.equal(first.json.feed.length, 30);
  assert.ok(first.json.cursor);
  const last = call('app.bsky.feed.getTimeline', { cursor: first.json.cursor });
  assert.equal(last.json.feed.length, world.timeline.length - 30);
  assert.equal(last.json.cursor, undefined);
  assert.equal(call('app.bsky.feed.getTimeline', { limit: '1' }).json.feed.length, 1);
});

test('createSession for demo.test returns decodable JWTs', () => {
  const { world, post } = setup();
  const res = post('com.atproto.server.createSession', {
    identifier: 'demo.test',
    password: 'anything',
  });
  assert.equal(res.status, 200);
  assert.equal(res.json.did, world.me);
  const parts = res.json.accessJwt.split('.');
  assert.equal(parts.length, 3);
  assert.equal(parts[2], 'fake');
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  assert.equal(claims.scope, 'com.atproto.access');
  assert.equal(claims.sub, world.me);
  assert.ok(claims.exp > Date.parse(WALKTHROUGH_NOW) / 1000 + 86400 * 365);
  const refresh = JSON.parse(
    Buffer.from(res.json.refreshJwt.split('.')[1], 'base64url').toString()
  );
  assert.equal(refresh.scope, 'com.atproto.refresh');
  assert.ok(refresh.jti);
  assert.equal(
    post('com.atproto.server.createSession', { identifier: 'someone.else', password: 'x' }).status,
    401
  );
});

test('session endpoints and handle resolution', () => {
  const { world, call, post } = setup();
  assert.equal(call('com.atproto.server.getSession').json.handle, 'demo.test');
  assert.ok(post('com.atproto.server.refreshSession').json.accessJwt);
  assert.equal(
    call('com.atproto.identity.resolveHandle', { handle: 'orla.test' }).json.did,
    world.resolve('orla.test')
  );
  assert.equal(call('com.atproto.identity.resolveHandle', { handle: 'nobody.test' }).status, 400);
});

test('like then read shows viewer.like and likeCount+1, delete reverts', () => {
  const { world, call, post } = setup();
  const uri = [...world.posts.keys()][0];
  const before = call('app.bsky.feed.getPosts', { uris: [uri] }).json.posts[0];
  const liked = post('com.atproto.repo.createRecord', likeBody(world, uri));
  assert.equal(liked.status, 200);
  assert.match(liked.json.uri, /^at:\/\/did:plc:[a-z2-7]{24}\/app\.bsky\.feed\.like\//);
  const after = call('app.bsky.feed.getPosts', { uris: [uri] }).json.posts[0];
  assert.equal(after.viewer.like, liked.json.uri);
  assert.equal(after.likeCount, before.likeCount + 1);
  // liking twice does not count twice
  post('com.atproto.repo.createRecord', likeBody(world, uri));
  assert.equal(
    call('app.bsky.feed.getPosts', { uris: [uri] }).json.posts[0].likeCount,
    after.likeCount
  );

  const rkey = liked.json.uri.split('/').pop();
  const deleted = post('com.atproto.repo.deleteRecord', {
    repo: world.me,
    collection: 'app.bsky.feed.like',
    rkey,
  });
  assert.equal(deleted.status, 200);
  const reverted = call('app.bsky.feed.getPosts', { uris: [uri] }).json.posts[0];
  assert.equal(reverted.viewer.like, undefined);
  assert.equal(reverted.likeCount, before.likeCount);
});

test('likes and reposts show in later thread fetches, and deleting them reverts', () => {
  const { world, call, post } = setup();
  const uri = [...world.posts.keys()][0];
  const thread = () => call('app.bsky.feed.getPostThread', { uri }).json.thread.post;
  const before = thread();
  const liked = post('com.atproto.repo.createRecord', likeBody(world, uri)).json.uri;
  const reposted = post('com.atproto.repo.createRecord', {
    repo: world.me,
    collection: 'app.bsky.feed.repost',
    record: { subject: { uri, cid: world.posts.get(uri).cid } },
  }).json.uri;
  const after = thread();
  assert.equal(after.viewer.like, liked);
  assert.equal(after.viewer.repost, reposted);
  assert.equal(after.likeCount, before.likeCount + 1);
  assert.equal(after.repostCount, before.repostCount + 1);
  const v2 = call('app.bsky.unspecced.getPostThreadV2', { anchor: uri }).json.thread.find(
    (item) => item.depth === 0
  );
  assert.equal(v2.value.post.viewer.like, liked);

  for (const [collection, recordUri] of [
    ['app.bsky.feed.like', liked],
    ['app.bsky.feed.repost', reposted],
  ]) {
    post('com.atproto.repo.deleteRecord', { collection, rkey: recordUri.split('/').pop() });
  }
  const reverted = thread();
  assert.equal(reverted.viewer.like, undefined);
  assert.equal(reverted.viewer.repost, undefined);
  assert.equal(reverted.likeCount, before.likeCount);
  assert.equal(reverted.repostCount, before.repostCount);
});

test('repost shows in the timeline and delete removes it', () => {
  const { world, call, post } = setup();
  const uri = [...world.posts.keys()][0];
  const res = post('com.atproto.repo.createRecord', {
    repo: world.me,
    collection: 'app.bsky.feed.repost',
    record: { subject: { uri, cid: world.posts.get(uri).cid } },
  });
  const feed = call('app.bsky.feed.getTimeline').json.feed;
  assert.equal(feed[0].reason.by.did, world.me);
  assert.equal(feed[0].post.viewer.repost, res.json.uri);
  post('com.atproto.repo.deleteRecord', {
    collection: 'app.bsky.feed.repost',
    rkey: res.json.uri.split('/').pop(),
  });
  assert.ok(
    call('app.bsky.feed.getTimeline').json.feed.every((f) => f.reason?.by.did !== world.me)
  );
});

test('createRecord of a post adds it to the author feed, the timeline and the thread', () => {
  const { world, call, post } = setup();
  const parent = [...world.posts.keys()][0];
  const parentCount = world.posts.get(parent).replyCount;
  const res = post('com.atproto.repo.createRecord', {
    repo: world.me,
    collection: 'app.bsky.feed.post',
    record: {
      $type: 'app.bsky.feed.post',
      text: 'A brand new post',
      createdAt: 'ignored',
      reply: {
        root: { uri: parent, cid: world.posts.get(parent).cid },
        parent: { uri: parent, cid: world.posts.get(parent).cid },
      },
    },
  });
  assert.equal(res.status, 200);
  const feed = call('app.bsky.feed.getAuthorFeed', { actor: 'demo.test' }).json.feed;
  assert.equal(feed.length, 1);
  assert.equal(feed[0].post.record.text, 'A brand new post');
  assert.equal(feed[0].post.uri, res.json.uri);
  assert.equal(call('app.bsky.feed.getTimeline').json.feed[0].post.uri, res.json.uri);
  assert.equal(world.posts.get(parent).replyCount, parentCount + 1);
  const thread = call('app.bsky.unspecced.getPostThreadV2', { anchor: parent }).json.thread;
  assert.ok(thread.some((t) => t.uri === res.json.uri));
});

test('new records are deterministic across fresh worlds', () => {
  const run = () => {
    const { world, post } = setup();
    const res = post('com.atproto.repo.applyWrites', {
      repo: world.me,
      writes: [
        {
          $type: 'com.atproto.repo.applyWrites#create',
          collection: 'app.bsky.feed.post',
          value: { text: 'Same every time', createdAt: String(Math.random()) },
        },
      ],
    });
    return res.json;
  };
  assert.deepEqual(run(), run());
});

test('applyWrites creates and deletes, uploadBlob feeds an image embed', () => {
  const { world, call, post } = setup();
  const blob = post('com.atproto.repo.uploadBlob', Buffer.from('bytes')).json.blob;
  assert.equal(blob.$type, 'blob');
  assert.equal(blob.size, 5);
  const created = post('com.atproto.repo.applyWrites', {
    repo: world.me,
    writes: [
      {
        $type: 'com.atproto.repo.applyWrites#create',
        collection: 'app.bsky.feed.post',
        rkey: '3kabcdefghijk',
        value: {
          text: 'With a picture',
          embed: {
            $type: 'app.bsky.embed.images',
            images: [{ alt: 'A thing', image: blob, aspectRatio: { width: 4, height: 3 } }],
          },
        },
      },
    ],
  });
  const result = created.json.results[0];
  assert.equal(result.$type, 'com.atproto.repo.applyWrites#createResult');
  assert.ok(result.uri.endsWith('/app.bsky.feed.post/3kabcdefghijk'));
  const view = call('app.bsky.feed.getPosts', { uris: [result.uri] }).json.posts[0];
  assert.equal(view.embed.$type, 'app.bsky.embed.images#view');
  assert.equal(view.embed.images[0].alt, 'A thing');
  const removed = post('com.atproto.repo.applyWrites', {
    repo: world.me,
    writes: [
      {
        $type: 'com.atproto.repo.applyWrites#delete',
        collection: 'app.bsky.feed.post',
        rkey: '3kabcdefghijk',
      },
    ],
  });
  assert.equal(removed.json.results[0].$type, 'com.atproto.repo.applyWrites#deleteResult');
  assert.deepEqual(call('app.bsky.feed.getPosts', { uris: [result.uri] }).json.posts, []);
});

test('a link card thumbnail shows the image cardyb served for that link', () => {
  const { world, call, post } = setup();
  world.linkCards.set('https://example.com/card', {
    title: 'A card',
    description: '',
    imageKey: 'card-image',
  });
  const cardPost = (uri, rkey) => {
    const blob = post('com.atproto.repo.uploadBlob', Buffer.from('jpeg bytes')).json.blob;
    const created = post('com.atproto.repo.applyWrites', {
      repo: world.me,
      writes: [
        {
          $type: 'com.atproto.repo.applyWrites#create',
          collection: 'app.bsky.feed.post',
          rkey,
          value: {
            text: 'A link',
            embed: {
              $type: 'app.bsky.embed.external',
              external: { uri, title: 'A card', description: '', thumb: blob },
            },
          },
        },
      ],
    });
    const uri2 = created.json.results[0].uri;
    return call('app.bsky.feed.getPosts', { uris: [uri2] }).json.posts[0].embed.external;
  };
  const known = cardPost('https://example.com/card', '3kcardcardcard');
  assert.match(known.thumb, /\/feed_thumbnail\/plain\/[^/]+\/card-image@jpeg$/);
  // A link cardyb doesn't know keeps the uploaded blob's own picture.
  const other = cardPost('https://example.com/other', '3kotherotherot');
  assert.match(other.thumb, /\/upload-2@jpeg$/);
});

test('follow and unfollow change viewer.following', () => {
  const { world, call, post } = setup();
  world.addAccount({ handle: 'newbie.test', displayName: 'New Bie' });
  const did = world.resolve('newbie.test');
  assert.equal(call('app.bsky.actor.getProfile', { actor: did }).json.viewer.following, undefined);
  const res = post('com.atproto.repo.createRecord', {
    repo: world.me,
    collection: 'app.bsky.graph.follow',
    record: { subject: did },
  });
  assert.equal(
    call('app.bsky.actor.getProfile', { actor: did }).json.viewer.following,
    res.json.uri
  );
  post('com.atproto.repo.deleteRecord', {
    collection: 'app.bsky.graph.follow',
    rkey: res.json.uri.split('/').pop(),
  });
  assert.equal(call('app.bsky.actor.getProfile', { actor: did }).json.viewer.following, undefined);
});

test('lists: create, add, read and remove', () => {
  const { world, call, post } = setup();
  assert.deepEqual(call('app.bsky.graph.getLists', { actor: world.me }).json.lists, []);
  const list = post('com.atproto.repo.createRecord', {
    collection: 'app.bsky.graph.list',
    record: { name: 'Friends', purpose: 'app.bsky.graph.defs#curatelist' },
  }).json;
  const item = post('com.atproto.repo.createRecord', {
    collection: 'app.bsky.graph.listitem',
    record: { subject: world.resolve('orla.test'), list: list.uri },
  }).json;
  const lists = call('app.bsky.graph.getLists', { actor: 'demo.test' }).json.lists;
  assert.equal(lists[0].name, 'Friends');
  assert.equal(lists[0].listItemCount, 1);
  const read = call('app.bsky.graph.getList', { list: list.uri }).json;
  assert.equal(read.items[0].subject.handle, 'orla.test');
  post('com.atproto.repo.deleteRecord', {
    collection: 'app.bsky.graph.listitem',
    rkey: item.uri.split('/').pop(),
  });
  assert.deepEqual(call('app.bsky.graph.getList', { list: list.uri }).json.items, []);
});

test('notifications come from the world and updateSeen marks them read', () => {
  const { world, call, post } = setup();
  assert.deepEqual(call('app.bsky.notification.listNotifications').json.notifications, []);
  assert.equal(call('app.bsky.notification.getUnreadCount').json.count, 0);
  const mine = [...world.posts.keys()][0];
  world.notifications.push(
    {
      uri: `at://${world.resolve('orla.test')}/app.bsky.feed.like/aaa`,
      author: 'orla.test',
      reason: 'like',
      reasonSubject: mine,
      indexedAt: '2026-06-01T15:00:00.000Z',
    },
    {
      uri: `at://${world.resolve('tobias.test')}/app.bsky.feed.like/bbb`,
      author: 'tobias.test',
      reason: 'like',
      reasonSubject: mine,
      indexedAt: '2026-06-01T15:30:00.000Z',
    }
  );
  const list = call('app.bsky.notification.listNotifications').json;
  assert.equal(list.notifications.length, 2);
  assert.equal(list.notifications[0].author.handle, 'tobias.test');
  // bsky.app refuses the whole answer with another kind of profile
  assert.equal(list.notifications[0].author.$type, 'app.bsky.actor.defs#profileView');
  assert.equal(list.notifications[0].isRead, false);
  assert.equal(list.notifications[0].record.$type, 'app.bsky.feed.like');
  assert.equal(list.notifications[0].record.subject.uri, mine);
  world.notifications.push(
    {
      uri: 'at://x/app.bsky.feed.repost/r',
      author: 'orla.test',
      reason: 'repost',
      reasonSubject: mine,
      indexedAt: '2026-06-01T14:00:00.000Z',
    },
    {
      uri: 'at://x/app.bsky.feed.post/p',
      author: 'orla.test',
      reason: 'reply',
      reasonSubject: mine,
      indexedAt: '2026-06-01T13:00:00.000Z',
    },
    {
      uri: 'at://x/app.bsky.graph.follow/f',
      author: 'orla.test',
      reason: 'follow',
      indexedAt: '2026-06-01T12:00:00.000Z',
    }
  );
  const types = Object.fromEntries(
    call('app.bsky.notification.listNotifications').json.notifications.map((n) => [
      n.reason,
      n.record.$type,
    ])
  );
  assert.deepEqual(types, {
    like: 'app.bsky.feed.like',
    repost: 'app.bsky.feed.repost',
    reply: 'app.bsky.feed.post',
    follow: 'app.bsky.graph.follow',
  });
  world.notifications.splice(2);
  assert.equal(call('app.bsky.notification.getUnreadCount').json.count, 2);
  const grouped = call('app.bsky.notification.getGroupedNotifications').json;
  assert.equal(grouped.groups.length, 1);
  assert.equal(grouped.groups[0].count, 2);
  assert.ok(grouped.relatedViews.some((v) => v.uri === mine));
  const seenAt = '2026-06-01T15:30:00.001Z';
  assert.equal(post('app.bsky.notification.updateSeen', { seenAt }).status, 200);
  assert.equal(call('app.bsky.notification.getUnreadCount').json.count, 0);
});

test('notifications can be asked for by reason', () => {
  const { world, call } = setup();
  const before = world.notifications.length;
  for (const [i, reason] of ['like', 'reply', 'quote'].entries()) {
    const indexedAt = `2026-06-02T1${i}:00:00.000Z`;
    world.notifications.push({ uri: `at://x/y/${i}`, author: 'orla.test', reason, indexedAt });
  }
  const reasonsFor = (reasons) =>
    call('app.bsky.notification.listNotifications', { reasons }).json.notifications.map(
      (n) => n.reason
    );
  assert.deepEqual(reasonsFor(['reply', 'quote']), ['quote', 'reply']);
  assert.deepEqual(reasonsFor('quote'), ['quote']);
  assert.equal(reasonsFor(undefined).length, before + 3);
});

test('updateSeen marks what is older than its time', () => {
  const { world, call, post } = setup();
  const times = ['2026-06-01T15:00:00.000Z', '2026-06-01T16:00:00.000Z'];
  world.notifications.push(
    ...times.map((indexedAt, i) => ({
      uri: `at://x/app.bsky.graph.follow/${i}`,
      author: 'orla.test',
      reason: 'follow',
      indexedAt,
    }))
  );
  const readOf = () =>
    call('app.bsky.notification.listNotifications').json.notifications.map((n) => n.isRead);
  assert.equal(call('app.bsky.notification.listNotifications').json.seenAt, undefined);
  post('app.bsky.notification.updateSeen', { seenAt: times[0] });
  assert.equal(call('app.bsky.notification.listNotifications').json.seenAt, times[0]);
  assert.deepEqual(readOf(), [false, false]);
  post('app.bsky.notification.updateSeen', { seenAt: times[1] });
  assert.deepEqual(readOf(), [false, true]);
  post('app.bsky.notification.updateSeen', { seenAt: '2026-06-01T16:00:00.001Z' });
  assert.deepEqual(readOf(), [true, true]);
  assert.equal(post('app.bsky.notification.updateSeen', { seenAt: 'x' }).status, 400);
  assert.equal(post('app.bsky.notification.updateSeen', {}).status, 400);
});

test('profile, search and post reads', () => {
  const { world, call } = setup();
  assert.equal(
    call('app.bsky.actor.getProfile', { actor: 'orla.test' }).json.displayName,
    'Orla Finch'
  );
  assert.equal(call('app.bsky.actor.getProfile', { actor: 'nobody.test' }).status, 400);
  const profiles = call('app.bsky.actor.getProfiles', { actors: ['orla.test', world.me] }).json;
  assert.equal(profiles.profiles.length, 2);
  assert.equal(call('app.bsky.actor.searchActorsTypeahead', { q: 'ori' }).json.actors.length, 0);
  assert.equal(
    call('app.bsky.actor.searchActorsTypeahead', { q: 'orl' }).json.actors[0].handle,
    'orla.test'
  );
  assert.ok(call('app.bsky.actor.getPreferences').json.preferences.length > 0);
  const media = call('app.bsky.feed.getAuthorFeed', {
    actor: 'orla.test',
    filter: 'posts_with_media',
  }).json.feed;
  assert.ok(media.length > 0 && media.every((f) => f.post.embed));
  assert.equal(
    call('app.bsky.graph.getFollows', { actor: world.me }).json.follows.length,
    world.follows.size
  );
});

test('getPostThread and getPostThreadV2 answer the same anchor', () => {
  const { world, call } = setup();
  const reply = [...world.posts.values()].find((p) => p.reply);
  const v1 = call('app.bsky.feed.getPostThread', {
    uri: reply.uri,
    depth: '6',
    parentHeight: '80',
  });
  assert.equal(v1.json.thread.post.uri, reply.uri);
  assert.equal(v1.json.thread.parent.post.uri, reply.reply.parent);
  const v2 = call('app.bsky.unspecced.getPostThreadV2', {
    anchor: reply.uri,
    above: 'true',
    below: '6',
    branchingFactor: '10',
    sort: 'top',
  });
  assert.equal(v2.json.thread.find((t) => t.depth === 0).uri, reply.uri);
  assert.equal(call('app.bsky.feed.getPostThread', { uri: 'at://x/y/z' }).status, 400);
});

test('post threads accept a handle-form at:// URI as bsky.app builds it from a post URL', () => {
  const { world, call } = setup();
  const post = [...world.posts.values()][0];
  const handle = world.accounts.get(post.authorDid).handle;
  const handleUri = post.uri.replace(post.authorDid, handle);
  assert.notEqual(handleUri, post.uri);
  const v1 = call('app.bsky.feed.getPostThread', { uri: handleUri });
  assert.equal(v1.json.thread.post.uri, post.uri);
  const v2 = call('app.bsky.unspecced.getPostThreadV2', { anchor: handleUri });
  assert.equal(v2.json.thread.find((t) => t.depth === 0).uri, post.uri);
  assert.equal(
    call('app.bsky.unspecced.getPostThreadV2', { anchor: 'at://nobody.test/app.bsky.feed.post/x' })
      .status,
    400
  );
});

test('chat declaration record answers, other records are not found', () => {
  const { world, call } = setup();
  const ok = call('com.atproto.repo.getRecord', {
    repo: world.me,
    collection: 'chat.bsky.actor.declaration',
    rkey: 'self',
  });
  assert.equal(ok.json.value.allowIncoming, 'none');
  assert.equal(
    call('com.atproto.repo.getRecord', { repo: world.me, collection: 'x.y', rkey: 'self' }).status,
    400
  );
});

test('unknown endpoint is reported', () => {
  const { fake, call } = setup();
  const res = call('app.bsky.unspecced.nope');
  assert.equal(res.status, 501);
  call('app.bsky.unspecced.nope');
  assert.deepEqual(fake.unknown, ['app.bsky.unspecced.nope']);
});

test('harmless endpoints answer 200 and are not listed', () => {
  const { fake, call } = setup();
  const res = call('app.bsky.feed.sendInteractions', {}, { interactions: [] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, {});
  const logs = call('chat.bsky.convo.getLog');
  assert.equal(logs.status, 200);
  assert.deepEqual(logs.json.logs, []);
  for (const nsid of HARMLESS) assert.equal(call(nsid).status, 200);
  assert.deepEqual(fake.unknown, []);
});

test('inherited object names are unknown endpoints', () => {
  const { fake, call } = setup();
  assert.equal(call('constructor').status, 501);
  assert.equal(call('toString').status, 501);
  assert.deepEqual(fake.unknown, ['constructor', 'toString']);
});

test('a reply and a repost show in the next reads of the post and the feed', () => {
  const { world, call, post } = setup();
  const uri = [...world.posts.keys()][0];
  const cid = world.posts.get(uri).cid;
  const before = call('app.bsky.feed.getPosts', { uris: [uri] }).json.posts[0];
  const reply = post('com.atproto.repo.createRecord', {
    repo: world.me,
    collection: 'app.bsky.feed.post',
    record: {
      $type: 'app.bsky.feed.post',
      text: 'A reply',
      createdAt: 'ignored',
      reply: { root: { uri, cid }, parent: { uri, cid } },
    },
  });
  post('com.atproto.repo.createRecord', {
    repo: world.me,
    collection: 'app.bsky.feed.repost',
    record: { subject: { uri, cid } },
  });
  const after = call('app.bsky.feed.getPosts', { uris: [uri] }).json.posts[0];
  assert.equal(after.replyCount, before.replyCount + 1);
  assert.equal(after.repostCount, before.repostCount + 1);
  assert.ok(after.viewer.repost);
  const entry = call('app.bsky.feed.getTimeline').json.feed.find(
    (f) => f.post.uri === reply.json.uri
  );
  assert.equal(entry.post.record.reply.parent.uri, uri);
  assert.equal(entry.reply.parent.uri, uri);
});

test('getPreferences says isBetaUser only for a beta user', () => {
  const appState = (fake) =>
    fake
      .handle({ method: 'GET', nsid: 'app.bsky.actor.getPreferences', params: {} })
      .json.preferences.find((p) => p.$type === 'app.bsky.actor.defs#bskyAppStatePref');
  assert.equal(appState(createFakeBluesky(createWorld())).isBetaUser, undefined);
  assert.equal(appState(createFakeBluesky(createWorld(), { betaUser: true })).isBetaUser, true);
});

test('getPreferences lists every known announcement as completed', () => {
  const nuxs = (fake) =>
    fake
      .handle({ method: 'GET', nsid: 'app.bsky.actor.getPreferences', params: {} })
      .json.preferences.find((p) => p.$type === 'app.bsky.actor.defs#bskyAppStatePref').nuxs;
  const all = nuxs(createFakeBluesky(createWorld()));
  assert.ok(KNOWN_NUXS.includes('EditPostsAnnouncement'));
  assert.deepEqual(
    all,
    KNOWN_NUXS.map((id) => ({ id, completed: true }))
  );
  const some = nuxs(createFakeBluesky(createWorld(), { unseenNuxs: ['EditPostsAnnouncement'] }));
  assert.equal(some.length, KNOWN_NUXS.length - 1);
  assert.ok(!some.some((n) => n.id === 'EditPostsAnnouncement'));
  assert.deepEqual(nuxs(createFakeBluesky(createWorld(), { unseenNuxs: true })), []);
});

test('putPreferences keeps the app state preference bsky.app writes', () => {
  const fake = createFakeBluesky(createWorld(), { unseenNuxs: true, betaUser: true });
  const get = () =>
    fake.handle({ method: 'GET', nsid: 'app.bsky.actor.getPreferences', params: {} }).json
      .preferences;
  const before = get();
  const appState = before.find((p) => p.$type === 'app.bsky.actor.defs#bskyAppStatePref');
  appState.nuxs.push({ id: 'EditPostsAnnouncement', completed: true });
  const put = fake.handle({
    method: 'POST',
    nsid: 'app.bsky.actor.putPreferences',
    params: {},
    body: { preferences: before },
  });
  assert.equal(put.status, 200);
  const after = get().find((p) => p.$type === 'app.bsky.actor.defs#bskyAppStatePref');
  assert.deepEqual(after.nuxs, [{ id: 'EditPostsAnnouncement', completed: true }]);
  assert.equal(after.isBetaUser, true);
  // The other preferences stay as they were; a write without an app state preference keeps it.
  assert.equal(get().length, before.length);
  fake.handle({ method: 'POST', nsid: 'app.bsky.actor.putPreferences', body: { preferences: [] } });
  assert.deepEqual(
    get().find((p) => p.$type === 'app.bsky.actor.defs#bskyAppStatePref').nuxs,
    after.nuxs
  );
});

test('getRepostedBy lists added reposters newest first and pages; addReposter raises the count', () => {
  const { world, call } = setup();
  const uri = world.timeline.find((e) => typeof e === 'string');
  const before = world.posts.get(uri).repostCount;
  const authorDid = world.posts.get(uri).authorDid;
  const others = [...world.follows].filter((did) => did !== authorDid).slice(0, 3);
  others.forEach((did, i) => world.addReposter({ uri, by: did, minutesAgo: 10 - i }));
  assert.equal(world.posts.get(uri).repostCount, before + 3);

  const page1 = call('app.bsky.feed.getRepostedBy', { uri, limit: '2' });
  assert.equal(page1.status, 200);
  assert.equal(page1.json.uri, uri);
  assert.deepEqual(
    page1.json.repostedBy.map((p) => p.did),
    [others[2], others[1]]
  );
  assert.equal(page1.json.repostedBy[0].$type, 'app.bsky.actor.defs#profileView');
  assert.ok(page1.json.cursor);
  const page2 = call('app.bsky.feed.getRepostedBy', { uri, limit: '2', cursor: page1.json.cursor });
  assert.deepEqual(
    page2.json.repostedBy.map((p) => p.did),
    [others[0]]
  );
  assert.equal(page2.json.cursor, undefined);
  assert.equal(call('app.bsky.feed.getRepostedBy', { uri: `${uri}x` }).status, 400);
});

test("getRepostedBy follows demo.test's own repost and undo", () => {
  const { world, call, post } = setup();
  const uri = world.timeline.find(
    (e) => typeof e === 'string' && !world.posts.get(e).viewer.repost
  );
  const body = {
    repo: world.me,
    collection: 'app.bsky.feed.repost',
    record: { subject: { uri, cid: world.posts.get(uri).cid }, createdAt: 'x' },
  };
  const created = post('com.atproto.repo.createRecord', body);
  const dids = () => call('app.bsky.feed.getRepostedBy', { uri }).json.repostedBy.map((p) => p.did);
  assert.ok(dids().includes(world.me));
  post('com.atproto.repo.deleteRecord', {
    repo: world.me,
    collection: 'app.bsky.feed.repost',
    rkey: created.json.uri.split('/').pop(),
  });
  assert.ok(!dids().includes(world.me));
});

test('getQuotes lists quote posts newest first; addQuote raises the quote count', () => {
  const { world, call } = setup();
  const uri = world.timeline.find((e) => typeof e === 'string');
  const before = world.posts.get(uri).quoteCount;
  const existing = call('app.bsky.feed.getQuotes', { uri }).json.posts.length;
  const older = world.addQuote({ uri, author: 'orla.test', text: 'Older quote', minutesAgo: 5 });
  const newer = world.addQuote({ uri, author: 'dex.test', text: 'Newer quote', minutesAgo: 2 });
  assert.equal(world.posts.get(uri).quoteCount, before + 2);
  assert.ok(!world.timeline.includes(newer));
  const res = call('app.bsky.feed.getQuotes', { uri });
  assert.equal(res.status, 200);
  assert.equal(res.json.posts.length, existing + 2);
  assert.deepEqual(
    res.json.posts.slice(0, 2).map((p) => p.uri),
    [newer, older]
  );
  assert.equal(res.json.posts[0].record.text, 'Newer quote');
});

function topicSetup(topics) {
  const world = worldBuilder().withAccounts(3).withFeed(2).withTrends(topics).build();
  const fake = createFakeBluesky(world);
  const call = (nsid, params = {}) => fake.handle({ method: 'GET', nsid, params });
  const trends = (params) => call('app.bsky.unspecced.getTrends', params).json.trends;
  const topicFeed = (id, params = {}) =>
    call('app.bsky.feed.getFeed', { feed: TOPIC_FEED_PREFIX + id, ...params });
  return { world, fake, call, trends, topicFeed };
}

const manyTopics = (n) =>
  Array.from({ length: n }, (_, i) => ({ id: `t${i}`, name: `Topic ${i}`, posts: 1 }));

test('getTrends lists trends in order with their feed link, count and actors', () => {
  const { trends } = topicSetup([
    { id: '111', name: 'Comet watch', category: 'science', posts: 4 },
    { id: '222', name: 'Bake off' },
  ]);
  const [first, second] = trends();
  assert.equal(first.topic, '111');
  assert.equal(first.displayName, 'Comet watch');
  assert.equal(first.category, 'science');
  assert.equal(first.link, '/profile/did:plc:qrz3lhbyuxbeilrc6nekdqme/feed/111');
  assert.equal(first.postCount, 4);
  assert.equal(first.status, 'trending');
  assert.ok(first.description);
  assert.ok(Date.parse(first.startedAt) < Date.parse(WALKTHROUGH_NOW));
  assert.ok(first.actors.length > 0);
  assert.ok(first.actors.every((a) => a.handle.endsWith('.test') && a.avatar));
  assert.equal(second.topic, '222');
  assert.equal(second.postCount, 0);
  assert.deepEqual(second.actors, []);
});

test('getTrends defaults to 10, respects limit and rejects more than 25', () => {
  const { call, trends } = topicSetup(manyTopics(30));
  assert.equal(trends().length, 10);
  assert.equal(trends({ limit: '3' }).length, 3);
  assert.equal(trends({ limit: '25' }).length, 25);
  const tooMany = call('app.bsky.unspecced.getTrends', { limit: '26' });
  assert.equal(tooMany.status, 400);
  assert.deepEqual(tooMany.json, {
    error: 'InvalidRequest',
    message: 'Invalid app.bsky.unspecced.getTrends params: integer too big (maximum 25, got 26)',
  });
});

test('a topic feed pages by up to 100 and leaves the home timeline alone', () => {
  const { world, topicFeed } = topicSetup([{ id: '111', name: 'Busy', posts: 130 }]);
  const page1 = topicFeed('111', { limit: '200' }).json;
  assert.equal(page1.feed.length, 100);
  const page2 = topicFeed('111', { limit: '100', cursor: page1.cursor }).json;
  assert.equal(page2.feed.length, 30);
  assert.equal(page2.cursor, undefined);
  const posts = [...page1.feed, ...page2.feed].map((item) => item.post);
  assert.deepEqual(
    posts.map((p) => p.uri),
    world.topicFeeds.get('111')
  );
  const times = posts.map((p) => Date.parse(p.indexedAt));
  assert.deepEqual(
    times,
    [...times].sort((a, b) => b - a)
  );
  assert.equal(world.timeline.length, 2);
});

test('trends and topic feeds can be edited while running', () => {
  const { world, trends, topicFeed } = topicSetup([
    { id: '111', name: 'One', posts: [{ author: 'orla.test', text: 'First', minutesAgo: 9 }] },
    { id: '222', name: 'Two', posts: 1 },
  ]);
  const uri = world.addPost({
    author: 'tobias.test',
    text: 'Second',
    minutesAgo: 1,
    timeline: false,
  });
  world.topicFeeds.get('111').unshift(uri);
  world.trends.reverse();
  assert.deepEqual(
    trends().map((t) => [t.topic, t.postCount]),
    [
      ['222', 1],
      ['111', 2],
    ]
  );
  assert.deepEqual(
    topicFeed('111').json.feed.map((item) => item.post.record.text),
    ['Second', 'First']
  );
});

test('a removed topic feed answers UnknownFeed', () => {
  const { world, topicFeed } = topicSetup([{ id: '111', name: 'Gone', posts: 1 }]);
  world.topicFeeds.delete('111');
  const res = topicFeed('111');
  assert.equal(res.status, 400);
  assert.equal(res.json.error, 'UnknownFeed');
});

test('a topic feed leaves out muted and blocked authors, and getProfiles says who they are', () => {
  const { world, call, topicFeed } = topicSetup([
    {
      id: '111',
      name: 'Loud',
      posts: [
        { author: 'orla.test', text: 'Muted one' },
        { author: 'pellmill.test', text: 'Blocked one' },
        { author: 'tobias.test', text: 'Heard one' },
      ],
    },
  ]);
  const [muted, blocked, heard] = ['orla.test', 'pellmill.test', 'tobias.test'].map((handle) =>
    world.resolve(handle)
  );
  assert.equal(topicFeed('111').json.feed.length, 3);
  world.mutes.add(muted);
  world.blocks.add(blocked);
  const texts = (page) => page.feed.map((item) => item.post.record.text);
  assert.deepEqual(texts(topicFeed('111').json), ['Heard one']);
  // They still count towards a page, as on Bluesky
  const first = topicFeed('111', { limit: '2' }).json;
  assert.deepEqual(texts(first), []);
  assert.deepEqual(texts(topicFeed('111', { limit: '2', cursor: first.cursor }).json), [
    'Heard one',
  ]);

  const { profiles } = call('app.bsky.actor.getProfiles', { actors: [muted, blocked, heard] }).json;
  assert.deepEqual(
    profiles.map(({ viewer }) => [viewer.muted, Boolean(viewer.blocking)]),
    [
      [true, false],
      [false, true],
      [false, false],
    ]
  );
});

test('a world without trends answers getTrends and topic feeds with nothing', () => {
  const { call } = setup();
  for (const params of [{}, { limit: '26' }]) {
    assert.deepEqual(call('app.bsky.unspecced.getTrends', params), {
      status: 200,
      json: { trends: [], recIdStr: '0' },
    });
  }
  assert.deepEqual(call('app.bsky.feed.getFeed', { feed: `${TOPIC_FEED_PREFIX}111` }), {
    status: 200,
    json: { feed: [] },
  });
});

test('posts are looked up with what they reply to, quote and link to', () => {
  const { world, call, topicFeed } = topicSetup([
    { id: '111', name: 'Busy', posts: [{ author: 'orla.test' }] },
  ]);
  const [listed] = world.topicFeeds.get('111');
  const link = 'https://news.example.test/bridge-attack';
  const text = `More at ${link}`;
  const add = (spec) => world.addPost({ author: 'tobias.test', minutesAgo: 1, text, ...spec });
  const reply = add({ replyTo: listed });
  const nested = add({ replyTo: reply });
  const quote = world.addQuote({ uri: listed, author: 'tobias.test', text, minutesAgo: 1 });
  const card = add({ embed: { type: 'external', uri: link, title: 'News', description: '' } });
  const inText = add({ facets: textFacets(world, text) });
  const uris = [reply, nested, quote, card, inText];
  world.topicFeeds.get('111').push(...uris);

  const records = (posts) => posts.map(({ record }) => record);
  const looked = records(call('app.bsky.feed.getPosts', { uris }).json.posts);
  assert.deepEqual([looked[0].reply.root.uri, looked[0].reply.parent.uri], [listed, listed]);
  assert.deepEqual([looked[1].reply.root.uri, looked[1].reply.parent.uri], [listed, reply]);
  assert.equal(looked[2].embed.record.uri, listed);
  assert.equal(looked[3].embed.external.uri, link);
  assert.equal(looked[4].facets[0].features[0].uri, link);
  // The topic's feed says the same of them
  const inFeed = topicFeed('111').json.feed.map((item) => item.post);
  assert.deepEqual(records(inFeed.filter((post) => uris.includes(post.uri))), looked);

  const { profiles } = call('app.bsky.actor.getProfiles', {
    actors: ['orla.test', 'gone.test'],
  }).json;
  assert.deepEqual(
    profiles.map(({ did, handle }) => [did, handle]),
    [[world.resolve('orla.test'), 'orla.test']]
  );
});

test('lookups take 25 posts or accounts at most, and leave out posts by blocked accounts', () => {
  const { world, call } = topicSetup([]);
  const [mine, theirs] = ['orla.test', 'tobias.test'].map((author) =>
    world.addPost({ author, minutesAgo: 1, text: 'Hello.' })
  );
  const found = () =>
    call('app.bsky.feed.getPosts', { uris: [mine, theirs] }).json.posts.map(({ uri }) => uri);
  assert.deepEqual(found(), [mine, theirs]);
  world.mutes.add(world.resolve('orla.test'));
  world.blocks.add(world.resolve('tobias.test'));
  assert.deepEqual(found(), [mine]);

  for (const [nsid, name, item] of [
    ['app.bsky.feed.getPosts', 'uris', mine],
    ['app.bsky.actor.getProfiles', 'actors', 'orla.test'],
  ]) {
    assert.equal(call(nsid, { [name]: Array(25).fill(item) }).status, 200);
    const tooMany = call(nsid, { [name]: Array(26).fill(item) });
    assert.equal(tooMany.status, 400);
    assert.equal(tooMany.json.error, 'InvalidRequest');
  }
});

test("a trending topic's page has its feed's name, while the feed exists", () => {
  const { world, call } = topicSetup([{ id: '111', name: 'Comet watch', posts: 1 }]);
  const feed = `${TOPIC_FEED_PREFIX}111`;
  const { view } = call('app.bsky.feed.getFeedGenerator', { feed }).json;
  assert.equal(view.uri, feed);
  assert.equal(view.displayName, 'Comet watch');
  assert.equal(view.creator.did, TOPIC_FEED_PREFIX.split('/')[2]);
  const views = call('app.bsky.feed.getFeedGenerators', { feeds: [feed] }).json.feeds;
  assert.deepEqual(views, [view]);
  world.topicFeeds.delete('111');
  assert.equal(call('app.bsky.feed.getFeedGenerator', { feed }).status, 400);
});

test('getBookmarks lists the saved posts in order, in pages', () => {
  const { world, call } = topicSetup([]);
  const bookmarks = (params) => call('app.bsky.bookmark.getBookmarks', params).json;
  assert.deepEqual(bookmarks().bookmarks, []);
  world.bookmarks.push(...world.timeline);
  const first = bookmarks({ limit: '1' });
  assert.equal(first.bookmarks[0].item.uri, world.timeline[0]);
  assert.equal(first.bookmarks[0].item.viewer.bookmarked, true);
  assert.equal(first.bookmarks[0].subject.uri, world.timeline[0]);
  const second = bookmarks({ limit: '1', cursor: first.cursor });
  assert.equal(second.bookmarks[0].item.uri, world.timeline[1]);
  assert.equal(second.cursor, undefined);
});

const SEARCH = 'app.bsky.feed.searchPostsV2';
const LOGIN = { auth: 'Bearer x', host: 'pds.walkthrough.test' };
const SIGNED_OUT = { host: 'api.bsky.app' };

/** A world with two posts to refer to, and searches of it. `find` gives the texts found. */
function searchSetup() {
  const { world, fake } = topicSetup([]);
  let minutesAgo = 60;
  // Each is newer than the one before
  const add = (text, spec = {}) =>
    world.addPost({ author: 'tobias.test', text, minutesAgo: minutesAgo--, ...spec });
  const search = (params, from = LOGIN) =>
    fake.handle({ method: 'GET', nsid: SEARCH, params, ...from });
  const find = (params, from) => search(params, from).json.posts.map((p) => p.record.text);
  return { world, add, search, find, first: add('First'), second: add('Second') };
}
const card = (uri) => ({ type: 'external', uri, title: 'News', description: '' });

test('searchPostsV2 finds the posts that quote any of the given ones, newest first', () => {
  const { add, find, first, second } = searchSetup();
  const quote = (uri) => ({ embed: { type: 'quote', uri } });
  const media = card('https://news.example.test/a');
  add('Quotes the second', quote(second));
  add('Quotes the first', quote(first));
  add('Quotes it with a link', { embed: { type: 'recordWithMedia', uri: first, media } });
  add('Replies to it', { replyTo: first });
  assert.deepEqual(find({ embeddedAtUris: first }), ['Quotes it with a link', 'Quotes the first']);
  assert.deepEqual(find({ embeddedAtUris: [first, second] }), [
    'Quotes it with a link',
    'Quotes the first',
    'Quotes the second',
  ]);
});

test('searchPostsV2 finds the posts that link to any of the given pages', () => {
  const { world, add, find, first } = searchSetup();
  const page = 'https://news.example.test/a';
  const inText = `Read ${page}`;
  add('As a card', { embed: card(page) });
  add(inText, { facets: textFacets(world, inText) });
  add('Beside a quote', { embed: { type: 'recordWithMedia', uri: first, media: card(page) } });
  add('Spelled otherwise', { embed: card('https://www.news.example.test/a/?utm_source=x') });
  add('Without encryption', { embed: card('http://news.example.test/a') });
  add('Another page', { embed: card('https://news.example.test/b') });
  add('The page of a number', { embed: card('https://news.example.test/a?id=1') });
  const same = ['Spelled otherwise', 'Beside a quote', inText, 'As a card'];
  assert.deepEqual(find({ urls: page }), same);
  assert.deepEqual(find({ urls: 'https://www.news.example.test/a/?utm_medium=y' }), same);
  assert.deepEqual(find({ urls: [page, 'https://news.example.test/b'] }), [
    'Another page',
    ...same,
  ]);
  assert.deepEqual(find({ urls: 'http://news.example.test/a' }), ['Without encryption']);
});

test("searchPostsV2 finds all replies in a thread, but not the thread's first post", () => {
  const { add, find, first, second } = searchSetup();
  const reply = add('Reply', { replyTo: first });
  add('Nested', { replyTo: reply });
  add('Elsewhere', { replyTo: second });
  assert.deepEqual(find({ threadRootUri: first }), ['Nested', 'Reply']);
});

test('searchPostsV2 pages with a login, and gives only the first page without one', () => {
  const { add, search, first } = searchSetup();
  for (let i = 0; i < 5; i++) add(`Quote ${i}`, { embed: { type: 'quote', uri: first } });
  const params = { embeddedAtUris: first, limit: '2' };
  const texts = [];
  let cursor;
  do {
    const { status, json } = search({ ...params, ...(cursor && { cursor }) });
    assert.equal(status, 200);
    assert.ok(json.posts.length <= 2);
    texts.push(...json.posts.map((p) => p.record.text));
    cursor = json.cursor;
  } while (cursor);
  assert.deepEqual(texts, ['Quote 4', 'Quote 3', 'Quote 2', 'Quote 1', 'Quote 0']);

  const page = search(params, SIGNED_OUT);
  assert.equal(page.json.posts.length, 2);
  assert.ok(page.json.cursor);
  const next = search({ ...params, cursor: page.json.cursor }, SIGNED_OUT);
  assert.deepEqual([next.status, next.json.error], [403, 'Forbidden']);
  const elsewhere = search(params, { host: 'public.api.bsky.app' });
  assert.deepEqual([elsewhere.status, elsewhere.json.error], [403, 'Forbidden']);
});

test('searchPostsV2 refuses what Bluesky refuses', () => {
  const { search, first } = searchSetup();
  const since = '2026-06-01T00:00:00.000Z';
  for (const params of [
    {},
    { sort: 'recent' },
    { embeddedAtUris: first, since },
    { urls: 'https://news.example.test/a', since },
    { urls: 'news.example.test/a' },
    { urls: ['https://news.example.test/a', 'at://news.example.test/a'] },
  ]) {
    const { status, json } = search(params);
    assert.deepEqual([status, json.error], [400, 'InvalidRequest'], JSON.stringify(params));
  }
  assert.equal(search({ urls: 'https://news.example.test/a' }).status, 200);
});

test('searchPostsV2 lists muted and blocked authors, and says so only with a login', () => {
  const { world, add, search, first } = searchSetup();
  const embed = { type: 'quote', uri: first };
  add('Muted', { author: 'orla.test', embed });
  add('Blocked', { author: 'pellmill.test', embed });
  world.mutes.add(world.resolve('orla.test'));
  world.blocks.add(world.resolve('pellmill.test'));
  const viewers = (from) =>
    search({ embeddedAtUris: first }, from).json.posts.map(({ author }) => author.viewer);
  const [blocked, muted] = viewers(LOGIN);
  assert.ok(blocked.blocking);
  assert.equal(muted.muted, true);
  assert.deepEqual(viewers(SIGNED_OUT), [undefined, undefined]);
});
