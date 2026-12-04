import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The world's pictures: avatars, post images and link-card thumbnails are photos vendored in
 * `assets/` (public domain or CC0 only; `assets/README.md`), one JPEG per image key, listed in
 * `assets/manifest.json`. Nothing is fetched at record time.
 */

const ASSETS_DIR = fileURLToPath(new URL('../assets/', import.meta.url));
const MANIFEST_PATH = `${ASSETS_DIR}manifest.json`;

/** The manifest's entries, by image key. */
export function assetManifest() {
  const { images } = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  return new Map(images.map((image) => [image.key, image]));
}

const manifest = assetManifest();

/** The absolute path of the vendored file for `key`. Throws for a key with no vendored file. */
export function assetPath(key) {
  const entry = manifest.get(key);
  if (!entry) {
    throw new Error(
      `No vendored image for key "${key}": add it to tools/fake-bluesky/assets/ and manifest.json`
    );
  }
  return `${ASSETS_DIR}${entry.file}`;
}

/** The JPEG bytes for `key`. Throws for a key with no vendored file. */
export function imageJpeg(key) {
  return fs.readFileSync(assetPath(key));
}
