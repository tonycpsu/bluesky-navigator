import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assetManifest, assetPath, imageJpeg } from '../world/images.mjs';
import { createWorld } from '../world/world.mjs';

const ASSETS_DIR = fileURLToPath(new URL('../assets/', import.meta.url));
const SCENES_DIR = fileURLToPath(new URL('../scenes/', import.meta.url));

/** Width and height from a baseline or progressive JPEG's SOF segment. */
function jpegSize(bytes) {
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

/** Every image key a world shows: avatars, post images, link-card thumbnails, cardyb images. */
function imageKeys(world) {
  const keys = new Map();
  const add = (key, where) => keys.set(key, where);
  for (const account of world.accounts.values())
    add(account.avatarKey, `avatar of ${account.handle}`);
  for (const post of world.posts.values()) {
    if (post.embed?.type === 'images') {
      for (const image of post.embed.images) add(image.key, `image in ${post.uri}`);
    }
    if (post.embed?.type === 'external' && post.embed.thumbKey) {
      add(post.embed.thumbKey, `card thumbnail in ${post.uri}`);
    }
  }
  for (const [url, card] of world.linkCards) if (card.imageKey) add(card.imageKey, `card ${url}`);
  return keys;
}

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

test('the manifest lists every asset file, with matching sha256 and size', () => {
  const manifest = assetManifest();
  const files = fs.readdirSync(ASSETS_DIR).filter((f) => f.endsWith('.jpg'));
  assert.deepEqual(
    files.sort(),
    [...manifest.values()].map((e) => e.file).sort(),
    'every .jpg in assets/ is in manifest.json and every manifest entry has its file'
  );
  for (const entry of manifest.values()) {
    const bytes = fs.readFileSync(path.join(ASSETS_DIR, entry.file));
    assert.equal(
      createHash('sha256').update(bytes).digest('hex'),
      entry.sha256,
      `${entry.file}: sha256 does not match the manifest`
    );
    assert.deepEqual(jpegSize(bytes), { width: entry.width, height: entry.height }, entry.file);
  }
});

test('the manifest records source, author, license and date, and only CC0 or public domain', () => {
  for (const entry of assetManifest().values()) {
    for (const field of ['key', 'file', 'use', 'shows', 'sourcePage', 'fileUrl', 'author']) {
      assert.ok(entry[field], `${entry.key}: ${field} is empty`);
    }
    assert.match(entry.sourcePage, /^https:\/\//, entry.key);
    assert.match(entry.fileUrl, /^https:\/\//, entry.key);
    assert.match(entry.licenseUrl, /^https?:\/\//, entry.key);
    assert.match(entry.retrieved, /^\d{4}-\d{2}-\d{2}$/, entry.key);
    assert.match(entry.sha256, /^[0-9a-f]{64}$/, entry.key);
    assert.match(entry.use, /^(avatar|post|card)$/, entry.key);
    // Each license stated on the source page must be CC0 or public domain; nothing else.
    for (const license of entry.license.split(' + ')) {
      assert.match(
        license,
        /^(Creative Commons Zero, Public Domain Dedication|Public domain)$/,
        `${entry.key}: license "${license}"`
      );
    }
  }
});

test('vendored files carry no metadata segments (EXIF, ICC, comments)', () => {
  for (const entry of assetManifest().values()) {
    const bytes = imageJpeg(entry.key);
    let i = 2;
    while (bytes[i] === 0xff && bytes[i + 1] !== 0xda) {
      const marker = bytes[i + 1];
      assert.ok(
        !(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe,
        `${entry.file} has segment 0x${marker.toString(16)}`
      );
      i += 2 + bytes.readUInt16BE(i + 2);
    }
  }
});

test('avatars are 256x256, card thumbnails 800x420, post images at most 1000 px', () => {
  for (const entry of assetManifest().values()) {
    if (entry.use === 'avatar') assert.deepEqual([entry.width, entry.height], [256, 256]);
    if (entry.use === 'card') assert.deepEqual([entry.width, entry.height], [800, 420]);
    if (entry.use === 'post') assert.equal(Math.max(entry.width, entry.height), 1000);
  }
});
