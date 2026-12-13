// Shared by the tests here and the walkthrough's scene tests.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { imageJpeg } from '../world/images.mjs';
import { WALKTHROUGH_NOW, textFacets } from '../world/world.mjs';

/** Width and height from a baseline or progressive JPEG's SOF segment. */
export function jpegSize(bytes) {
  let i = 2;
  while (i < bytes.length && bytes[i] === 0xff) {
    const marker = bytes[i + 1];
    const length = bytes.readUInt16BE(i + 2);
    if (marker === 0xc0 || marker === 0xc2) {
      return { width: bytes.readUInt16BE(i + 7), height: bytes.readUInt16BE(i + 5) };
    }
    i += 2 + length;
  }
  throw new Error('no SOF segment');
}

/**
 * Every image key a world shows: avatars, post images, link-card thumbnails, video posters,
 * cardyb images.
 */
export function imageKeys(world) {
  const keys = new Map();
  const add = (key, where) => keys.set(key, where);
  for (const account of world.accounts.values())
    add(account.avatarKey, `avatar of ${account.handle}`);
  for (const post of world.posts.values()) {
    // A quote with media (recordWithMedia) shows its media like a post's own embed
    const embed = post.embed?.type === 'recordWithMedia' ? post.embed.media : post.embed;
    if (embed?.type === 'images') {
      for (const image of embed.images) add(image.key, `image in ${post.uri}`);
    }
    if (embed?.type === 'external' && embed.thumbKey) {
      add(embed.thumbKey, `card thumbnail in ${post.uri}`);
    }
    if (embed?.type === 'video') add(embed.key, `video poster in ${post.uri}`);
  }
  for (const [url, card] of world.linkCards) if (card.imageKey) add(card.imageKey, `card ${url}`);
  return keys;
}

/**
 * What every world a test uses must satisfy, whoever built it: replies older than FAKE_NOW,
 * handles ending in .test, quote embeds that resolve, facets that cover the links, mentions and
 * hashtags in the text, and a vendored JPEG for every image key. `label` names the world in
 * failures.
 */
export function assertWorldInvariants(world, label = 'world') {
  const now = Date.parse(WALKTHROUGH_NOW);
  for (const account of world.accounts.values()) {
    assert.ok(account.handle.endsWith('.test'), `${label}: handle ${account.handle}`);
  }
  for (const post of world.posts.values()) {
    const where = `${label}: "${post.text}"`;
    if (post.reply) {
      assert.ok(world.posts.has(post.reply.parent), `${where}: parent is missing`);
      assert.ok(world.posts.has(post.reply.root), `${where}: root is missing`);
      assert.ok(Date.parse(post.createdAt) < now, `${where}: reply is not older than NOW`);
    }
    if (post.embed?.type === 'quote' || post.embed?.type === 'recordWithMedia') {
      assert.ok(world.posts.has(post.embed.uri), `${where}: quoted post is missing`);
    }
    const bytes = Buffer.from(post.text);
    for (const { index } of post.facets ?? []) {
      assert.ok(index.byteStart < index.byteEnd && index.byteEnd <= bytes.length, where);
    }
    assert.deepEqual(post.facets ?? [], textFacets(world, post.text), `${where}: facets`);
  }
  for (const [key, what] of imageKeys(world)) {
    assert.ok(imageJpeg(key).length > 0, `${label}: no image for "${key}" (${what})`);
  }
}
