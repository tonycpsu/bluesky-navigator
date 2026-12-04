// Global setup for the fake-backed projects (`fake`, `fake-firefox`): builds the userscript once
// to tests/.fake-build/ and copies its two `@require`s (jQuery, jQuery UI) from node_modules into
// tests/.fake-build/requires/, where tests/fixtures/fake.ts reads them. No network: each
// `@require` URL maps to an exact-pinned devDependency whose file is byte-identical to the CDN's
// (checked by sha256 below). A version bump in the script's header fails here until the
// devDependency and hash are bumped to match.

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHeader } from '../tools/fake-bluesky/index.mjs';

const __filename = fileURLToPath(import.meta.url);
const here = path.dirname(__filename);
const repoRoot = path.dirname(here);
const FAKE_BUILD_DIR = path.join(here, '.fake-build');
const SCRIPT = path.join(FAKE_BUILD_DIR, 'bluesky-navigator.user.js');
const REQUIRES_DIR = path.join(FAKE_BUILD_DIR, 'requires');

/** The script's `@require` URLs, the local copy of each, and the CDN file's sha256. */
const REQUIRES = {
  'https://code.jquery.com/jquery-3.7.1.min.js': {
    file: 'node_modules/jquery/dist/jquery.min.js',
    sha256: 'fc9a93dd241f6b045cbff0481cf4e1901becd0e12fb45166a8f17f95823f0b1a',
  },
  'https://code.jquery.com/ui/1.14.2/jquery-ui.min.js': {
    file: 'node_modules/jquery-ui/dist/jquery-ui.min.js',
    sha256: '99b95259f6d8cdaabf7fee1a93232113a5c42c2a2ee236e480fbfe2503c44763',
  },
};

export default async function fakeSetup() {
  execFileSync('npx', ['vite', 'build', '--outDir', FAKE_BUILD_DIR, '--emptyOutDir'], {
    cwd: repoRoot,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  if (!fs.existsSync(SCRIPT)) throw new Error(`vite build did not write ${SCRIPT}`);

  const { requires } = parseHeader(fs.readFileSync(SCRIPT, 'utf8'));
  if (requires.length !== 2) {
    throw new Error(`expected two @require lines (jQuery, jQuery UI), found ${requires.length}`);
  }
  fs.mkdirSync(REQUIRES_DIR, { recursive: true });
  for (const [index, url] of requires.entries()) {
    const local = REQUIRES[url];
    if (!local) {
      throw new Error(`no local copy for @require ${url}: add it to REQUIRES in ${__filename}`);
    }
    const source = fs.readFileSync(path.join(repoRoot, local.file));
    const sha256 = crypto.createHash('sha256').update(source).digest('hex');
    if (sha256 !== local.sha256) {
      throw new Error(`${local.file} does not match ${url} (sha256 ${sha256})`);
    }
    fs.writeFileSync(path.join(REQUIRES_DIR, `${index}.js`), source);
  }
}
