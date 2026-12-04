import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { postView } from '../../fake-bluesky/fake/views.mjs';
import { assetManifest, assetPath, imageJpeg } from '../../fake-bluesky/world/images.mjs';
import { WALKTHROUGH_NOW, createWorld } from '../../fake-bluesky/world/world.mjs';
import { imageKeys, jpegSize } from '../../fake-bluesky/test/helpers.mjs';
import unreadSort from '../scenes/02-unread-sort.mjs';
import { POSTS as FEED_MAP_POSTS } from '../scenes/03-feed-map.mjs';
import { createFakeBluesky } from '../../fake-bluesky/fake/xrpc.mjs';

const SCENES_DIR = fileURLToPath(new URL('../scenes/', import.meta.url));

/** The base world, and the world each scene's setup() makes of it. */
async function sceneWorlds() {
  const files = fs.readdirSync(SCENES_DIR).filter((f) => f.endsWith('.mjs'));
  assert.ok(files.length > 0);
  const worlds = [['base world', createWorld()]];
  for (const file of files.sort()) {
    const { default: scene } = await import(pathToFileURL(path.join(SCENES_DIR, file)).href);
    const world = createWorld();
    scene.setup?.(world);
    worlds.push([file, world]);
  }
  return worlds;
}

const postWithText = (world, text) => [...world.posts.values()].find((p) => p.text === text);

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

test('every image key the world and every scene setup() show has a vendored file', async () => {
  const manifest = assetManifest();
  for (const [name, world] of await sceneWorlds()) {
    for (const [key, where] of imageKeys(world)) {
      assert.ok(manifest.has(key), `${name}: no vendored image for "${key}" (${where})`);
      assert.ok(fs.existsSync(assetPath(key)), `${name}: ${assetPath(key)} is missing`);
    }
  }
});

test('post images declare the aspect ratio of their vendored file', async () => {
  for (const [name, world] of await sceneWorlds()) {
    for (const post of world.posts.values()) {
      if (post.embed?.type !== 'images') continue;
      for (const image of post.embed.images) {
        const { width, height } = jpegSize(imageJpeg(image.key));
        assert.ok(
          Math.abs(image.width / image.height - width / height) < 0.01,
          `${name}: ${image.key} is ${image.width}x${image.height} in the world, ${width}x${height} on disk`
        );
      }
    }
  }
});

test('scene 02 trims the feed to one page of 30, ending at the trail map update, with no cursor', () => {
  const world = createWorld();
  unreadSort.setup(world);
  const fake = createFakeBluesky(world);
  const call = (nsid, params = {}) => fake.handle({ method: 'GET', nsid, params });
  assert.equal(world.timeline.length, 30);
  const last = world.timeline.at(-1);
  assert.match(
    world.posts.get(typeof last === 'object' ? last.uri : last).text,
    /^Trail map update/
  );
  const page = call('app.bsky.feed.getTimeline');
  assert.equal(page.json.feed.length, 30);
  assert.equal(page.json.cursor, undefined);
  const limited = call('app.bsky.feed.getTimeline', { limit: '30' });
  assert.equal(limited.json.feed.length, 30);
  assert.equal(limited.json.cursor, undefined);
});
