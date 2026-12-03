import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { postView } from '../fake/views.mjs';
import { POSTS as FEED_MAP_POSTS } from '../scenes/03-feed-map.mjs';
import { BASE_REPLIES, MORE_ACCOUNTS, MORE_POSTS } from '../world/content.mjs';
import { blobCidFor, cidFor, didFor, tidFor } from '../world/ids.mjs';
import { WALKTHROUGH_NOW, createWorld, textFacets } from '../world/world.mjs';

const SCENES_DIR = fileURLToPath(new URL('../scenes/', import.meta.url));

/** The base world, and the world each scene's setup() makes of it. */
async function sceneWorlds() {
  const worlds = [['base world', createWorld()]];
  for (const file of fs
    .readdirSync(SCENES_DIR)
    .filter((f) => f.endsWith('.mjs'))
    .sort()) {
    const { default: scene } = await import(pathToFileURL(path.join(SCENES_DIR, file)).href);
    const world = createWorld();
    scene.setup?.(world);
    worlds.push([file, world]);
  }
  return worlds;
}

const postWithText = (world, text) => [...world.posts.values()].find((p) => p.text === text);

test('ids match their formats and are stable', () => {
  assert.match(didFor('demo.test'), /^did:plc:[a-z2-7]{24}$/);
  assert.match(cidFor('some-key'), /^bafyrei[a-z2-7]{52}$/);
  assert.match(tidFor(7, '2026-06-01T15:00:00.000Z'), /^[234567abcdefghij][2-7a-z]{12}$/);
  assert.equal(didFor('demo.test'), didFor('demo.test'));
  assert.notEqual(didFor('a.test'), didFor('b.test'));
  assert.equal(cidFor('k'), cidFor('k'));
  assert.equal(tidFor(3, '2026-06-01T15:00:00.000Z'), tidFor(3, '2026-06-01T15:00:00.000Z'));
  assert.notEqual(tidFor(3, '2026-06-01T15:00:00.000Z'), tidFor(4, '2026-06-01T15:00:00.000Z'));
});

/** The bytes of a `b`-prefixed (multibase base32, lowercase, unpadded) CID string. */
function decodeCid(cid) {
  assert.equal(cid[0], 'b', 'multibase prefix');
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  const bytes = [];
  let bits = 0;
  let value = 0;
  for (const char of cid.slice(1)) {
    const digit = alphabet.indexOf(char);
    assert.ok(digit >= 0, `bad base32 character ${char}`);
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
    value &= (1 << bits) - 1;
  }
  assert.equal(value, 0, 'leftover padding bits must be zero');
  return bytes;
}

function assertCid(cid, codec) {
  const bytes = decodeCid(cid);
  assert.equal(bytes.length, 36, 'version + codec + multihash header + 32-byte digest');
  // CIDv1, the codec, then a sha2-256 multihash (code 0x12, length 32).
  assert.deepEqual(bytes.slice(0, 4), [0x01, codec, 0x12, 0x20]);
}

test('cidFor gives decodable dag-cbor CIDs', () => {
  for (const key of ['some-key', 'k', 'repost:x', 'a', 'b', 'c', 'd', 'e']) {
    assertCid(cidFor(key), 0x71);
  }
});

test('blobCidFor gives decodable raw-codec CIDs, distinct per key and stable', () => {
  for (const key of ['sourdough-crumb', 'k', 'upload-1', 'a', 'b', 'c', 'd', 'e']) {
    assert.match(blobCidFor(key), /^bafkrei[a-z2-7]{52}$/);
    assertCid(blobCidFor(key), 0x55);
  }
  assert.equal(blobCidFor('k'), blobCidFor('k'));
  assert.notEqual(blobCidFor('a'), blobCidFor('b'));
  assert.notEqual(blobCidFor('k'), cidFor('k'));
});

test('two worlds are deep-equal', () => {
  assert.deepStrictEqual(createWorld(), createWorld());
});

test('the demo account and a lived-in feed are seeded', () => {
  const world = createWorld();
  const me = world.accounts.get(world.me);
  assert.equal(me.handle, 'demo.test');
  assert.equal(me.displayName, 'Demo Reader');
  assert.ok(world.posts.size >= 25);
  assert.ok(world.accounts.size >= 10);
  assert.ok(world.timeline.some((e) => typeof e === 'object'));
});

test('every createdAt is NOW minus whole minutes minus 30 seconds', () => {
  const world = createWorld();
  const now = Date.parse(WALKTHROUGH_NOW);
  for (const post of world.posts.values()) {
    const diff = now - Date.parse(post.createdAt) - 30_000;
    assert.ok(diff >= 0 && diff % 60_000 === 0, `${post.uri} ${post.createdAt}`);
  }
});

test('every handle ends in .test and every DID is well formed', () => {
  const world = createWorld();
  for (const account of world.accounts.values()) {
    assert.ok(account.handle.endsWith('.test'), account.handle);
    assert.match(account.did, /^did:plc:[a-z2-7]{24}$/);
  }
});

test('timeline is newest first', () => {
  const world = createWorld();
  const times = world.timeline.map((e) =>
    Date.parse(typeof e === 'string' ? world.posts.get(e).createdAt : e.at)
  );
  for (let i = 1; i < times.length; i++) assert.ok(times[i - 1] >= times[i]);
});

test('addPost and addAccount add scene content and bump parent counts', () => {
  const world = createWorld();
  const did = world.addAccount({ handle: 'newcomer.test', displayName: 'New Comer' });
  const root = world.addPost({ author: did, text: 'Hello', minutesAgo: 2 });
  const reply = world.addPost({ author: did, text: 'Again', minutesAgo: 1, replyTo: root });
  assert.equal(world.posts.get(root).replyCount, 1);
  assert.deepEqual(world.posts.get(reply).reply, { root, parent: root });
  assert.throws(() => world.addAccount({ handle: 'bad.example' }), /\.test/);
});

test('every reply and quote is newer than the post it responds to', () => {
  const world = createWorld();
  for (const post of world.posts.values()) {
    if (post.reply) {
      const parent = world.posts.get(post.reply.parent);
      assert.ok(Date.parse(parent.createdAt) < Date.parse(post.createdAt), `reply ${post.uri}`);
      const root = world.posts.get(post.reply.root);
      assert.ok(Date.parse(root.createdAt) < Date.parse(post.createdAt), `root of ${post.uri}`);
    }
    if (post.embed?.type === 'quote') {
      const quoted = world.posts.get(post.embed.uri);
      assert.ok(Date.parse(quoted.createdAt) < Date.parse(post.createdAt), `quote ${post.uri}`);
    }
  }
  for (const entry of world.timeline) {
    if (typeof entry === 'object') {
      const original = world.posts.get(entry.repostOf);
      assert.ok(
        Date.parse(original.createdAt) < Date.parse(entry.at),
        `repost of ${entry.repostOf}`
      );
    }
  }
});

test('addPost takes an explicit createdAt for a post written after NOW', () => {
  const world = createWorld();
  const root = world.addPost({ author: 'orla.test', text: 'Question', minutesAgo: 3 });
  const later = new Date(Date.parse(WALKTHROUGH_NOW) + 150_000).toISOString();
  const reply = world.addPost({
    author: 'tobias.test',
    text: 'Answer',
    createdAt: later,
    replyTo: root,
  });
  assert.equal(world.posts.get(reply).createdAt, later);
  assert.throws(
    () => world.addPost({ author: 'orla.test', text: 'x', minutesAgo: 1, createdAt: later }),
    /either minutesAgo or createdAt/
  );
  assert.throws(
    () => world.addPost({ author: 'orla.test', text: 'x', createdAt: 'soon' }),
    /createdAt/
  );
});

test('in every scene, replies are newer than what they answer and older than NOW', async () => {
  const now = Date.parse(WALKTHROUGH_NOW);
  for (const [name, world] of await sceneWorlds()) {
    for (const post of world.posts.values()) {
      if (!post.reply) continue;
      const parent = world.posts.get(post.reply.parent);
      assert.ok(parent, `${name}: parent of "${post.text}"`);
      assert.ok(Date.parse(parent.createdAt) < Date.parse(post.createdAt), `${name}: ${post.text}`);
      // Scene 09 adds one reply after NOW, during the scene; setup() never does.
      assert.ok(Date.parse(post.createdAt) < now, `${name}: "${post.text}" is not older than NOW`);
    }
  }
});

test('in every scene, every handle ends in .test and every mention names one', async () => {
  for (const [name, world] of await sceneWorlds()) {
    for (const account of world.accounts.values()) {
      assert.ok(account.handle.endsWith('.test'), `${name}: ${account.handle}`);
    }
    for (const post of world.posts.values()) {
      for (const handle of post.text.match(/@[\w.-]+/g) ?? []) {
        assert.match(handle, /^@[a-z0-9-]+\.test$/, `${name}: ${post.text}`);
      }
    }
  }
});

test('the new accounts and conversations are seeded, out of the home timeline', () => {
  const world = createWorld();
  for (const { handle } of MORE_ACCOUNTS) assert.ok(world.resolve(handle));
  const conversation = new Set(
    [...BASE_REPLIES, ...MORE_POSTS].flatMap(({ replies }) => replies.map((r) => r[2]))
  );
  assert.equal(conversation.size, 155);
  for (const text of conversation) assert.ok(postWithText(world, text), text);
  const inTimeline = world.timeline.filter((e) => typeof e === 'string');
  for (const uri of inTimeline) {
    assert.ok(!conversation.has(world.posts.get(uri).text), world.posts.get(uri).text);
  }
});

test('the home timeline has the entries the scenes count on', () => {
  const world = createWorld();
  // 33 posts (25 base, of which 4 are replies, and 8 more, of which 2 are the later posts of the
  // self-thread) and 3 reposts: 36 entries. bsky.app loads 30 at a time. Scene 01 sees the first
  // 30; 06-filters sees 31 once its filter loads page 2; 02-unread-sort cuts the feed to the
  // first 30, which bsky.app shows as 25 items (02 waits for "/25"), ending at the trail map update.
  assert.equal(world.timeline.length, 36);
  assert.equal(world.timeline.filter((e) => typeof e === 'object').length, 3);
  assert.match(world.posts.get(world.timeline[29]).text, /^Trail map update/);
  // Nothing new above the posts scene 01 walks through: the posts from content.mjs are older.
  for (const { minutesAgo } of MORE_POSTS) assert.ok(Math.min(...[minutesAgo].flat()) >= 195);
});

test('the new posts in the timeline stay clear of what scene 06 looks for', () => {
  const world = createWorld();
  const added = new Set(MORE_POSTS.flatMap(({ text }) => [text].flat()));
  const newInTimeline = world.timeline
    .filter((e) => typeof e === 'string')
    .map((uri) => world.posts.get(uri))
    .filter((post) => added.has(post.text));
  assert.equal(newInTimeline.length, 8);
  for (const post of newInTimeline) {
    const { handle } = world.accounts.get(post.authorDid);
    // 06-filters filters on "oven" and walks to the first post by tobias.test; 06's rule 2 is
    // dex.test.
    assert.ok(!/oven/i.test(post.text), post.text);
    assert.ok(!['tobias.test', 'dex.test'].includes(handle), post.text);
  }
});

test('quote posts embed the quoted post, and link posts carry a card and a link facet', () => {
  const world = createWorld();
  for (const spec of MORE_POSTS.filter((p) => p.quote || p.link)) {
    const post = postWithText(world, spec.text);
    const view = postView(world, post.uri);
    if (spec.quote) {
      const quoted = world.posts.get(post.embed.uri);
      assert.ok(quoted.text.startsWith(spec.quote[1]), spec.text);
      assert.equal(view.embed.$type, 'app.bsky.embed.record#view');
      assert.equal(view.embed.record.$type, 'app.bsky.embed.record#viewRecord');
      assert.equal(view.embed.record.uri, quoted.uri);
      assert.equal(view.record.embed.record.cid, quoted.cid);
    }
    if (spec.link) {
      assert.equal(view.embed.$type, 'app.bsky.embed.external#view');
      assert.equal(view.embed.external.uri, spec.link.uri);
      assert.equal(view.embed.external.title, spec.link.title);
      const link = post.facets.find((f) => f.features[0].uri === spec.link.uri);
      assert.ok(link, `no link facet in ${spec.text}`);
    }
  }
});

test('in every scene, every quote embed resolves to the quoted post', async () => {
  for (const [name, world] of await sceneWorlds()) {
    for (const post of world.posts.values()) {
      if (post.embed?.type !== 'quote') continue;
      const { embed } = postView(world, post.uri);
      assert.equal(embed.record.$type, 'app.bsky.embed.record#viewRecord', `${name}: ${post.text}`);
      assert.equal(embed.record.uri, post.embed.uri);
    }
  }
});

test('every facet covers the text it names', async () => {
  for (const [name, world] of await sceneWorlds()) {
    for (const post of world.posts.values()) {
      const bytes = Buffer.from(post.text);
      for (const { index, features } of post.facets ?? []) {
        const covered = bytes.subarray(index.byteStart, index.byteEnd).toString();
        const [feature] = features;
        const expected = {
          'app.bsky.richtext.facet#link': feature.uri,
          'app.bsky.richtext.facet#tag': `#${feature.tag}`,
          'app.bsky.richtext.facet#mention': `@${world.accounts.get(feature.did)?.handle}`,
        }[feature.$type];
        assert.equal(covered, expected, `${name}: ${post.text}`);
      }
    }
  }
});

test('scene 03 keeps its declared reply counts under the added conversations', async () => {
  const worlds = new Map(await sceneWorlds());
  const world = worlds.get('03-feed-map.mjs');
  for (const [author, , text, , , replyCount] of FEED_MAP_POSTS) {
    const post = postWithText(world, text);
    assert.equal(post.replyCount, replyCount, `${author}: ${text}`);
  }
  assert.equal(postWithText(world, 'The pencil always wins. That is the rule.').replyCount, 2);
  assert.ok(world.posts.size > FEED_MAP_POSTS.length + 3, 'the conversations are there');
});

test('textFacets counts bytes, not characters, after non-ASCII text', () => {
  const world = createWorld();
  const text = 'Still warm 😋 ask @pellmill.test about #freshbread at https://example.com/rolls';
  const bytes = Buffer.from(text);
  const facets = textFacets(world, text);
  assert.deepEqual(
    facets.map(({ index }) => bytes.subarray(index.byteStart, index.byteEnd).toString()),
    ['@pellmill.test', '#freshbread', 'https://example.com/rolls']
  );
  // The emoji is 2 UTF-16 units but 4 bytes, so byte offsets run 2 past character offsets.
  assert.equal(facets[0].index.byteStart, text.indexOf('@') + 2);
  assert.equal(facets[0].features[0].did, world.resolve('pellmill.test'));
});
