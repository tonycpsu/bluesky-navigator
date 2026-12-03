// Builds the walkthrough's web page into out/site/: index.html, overview.mp4, clips/NN-<id>.mp4,
// poster.jpg and posters/NN-<id>.jpg. Published to GitHub Pages by the "Walkthrough video"
// workflow (.github/workflows/walkthrough.yml).
//
// Run (Node 22), after assemble.mjs: node tools/walkthrough/site.mjs
//
// Reads out/chapters.json (assemble.mjs), out/overview.mp4, out/clips/ and the scenes' intro lines.

/* global process */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { renderPage, siteFeatures } from './site-page.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'out');
const siteDir = path.join(outDir, 'site');
const scenesDir = path.join(here, 'scenes');
// The page's poster (and the README's): this clip's poster. Its middle shows a self-thread with
// its replies in the sidecar, the feed map and a caption: most of the script on one screen.
const POSTER_CLIP_ID = 'threads';
// Mid-clip: past the intro card, with the feature on screen. Same for every clip's poster.
const POSTER_AT = 0.5;

function fail(message) {
  console.error(`walkthrough: ${message}`);
  process.exit(1);
}

function durationMs(file) {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    { encoding: 'utf8' }
  );
  const seconds = Number(out.trim());
  if (!(seconds > 0)) fail(`could not measure the duration of ${file}`);
  return Math.round(seconds * 1000);
}

/** One frame of `video`, at `fraction` of its length, as a JPEG. */
function frame(video, fraction, target) {
  const at = ((durationMs(video) * fraction) / 1000).toFixed(3);
  try {
    execFileSync(
      'ffmpeg',
      ['-y', '-v', 'error', '-ss', at, '-i', video, '-frames:v', '1', '-q:v', '3', target],
      { stdio: ['ignore', 'inherit', 'inherit'] }
    );
  } catch {
    fail(`ffmpeg failed while taking a poster frame from ${video}`);
  }
}

/** Where the build came from: the commit, from GitHub Actions or the local checkout. */
function buildLine() {
  let sha = process.env.GITHUB_SHA;
  if (!sha) {
    try {
      sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', cwd: here }).trim();
    } catch {
      return undefined;
    }
  }
  return `Built from commit ${sha.slice(0, 7)}.`;
}

const chaptersFile = path.join(outDir, 'chapters.json');
const overview = path.join(outDir, 'overview.mp4');
for (const file of [chaptersFile, overview]) {
  if (!fs.existsSync(file))
    fail(`${path.relative(process.cwd(), file)} is missing; assemble first`);
}
const chapters = JSON.parse(fs.readFileSync(chaptersFile, 'utf8'));

// Each chapter's intro line, from its scene module (scenes/NN-<id>.mjs).
const intros = {};
for (const { base } of chapters) {
  const file = path.join(scenesDir, `${base}.mjs`);
  if (!fs.existsSync(file)) fail(`no scenes/${base}.mjs for chapter ${base}`);
  const scene = (await import(pathToFileURL(file).href)).default;
  if (scene.intro) intros[scene.id] = scene.intro;
}
let features;
try {
  features = siteFeatures(chapters, intros);
} catch (error) {
  fail(error.message);
}

fs.rmSync(siteDir, { recursive: true, force: true });
fs.mkdirSync(path.join(siteDir, 'clips'), { recursive: true });
fs.mkdirSync(path.join(siteDir, 'posters'), { recursive: true });
fs.copyFileSync(overview, path.join(siteDir, 'overview.mp4'));
for (const feature of features) {
  const clip = path.join(outDir, feature.clip);
  if (!fs.existsSync(clip))
    fail(`${path.relative(process.cwd(), clip)} is missing; assemble first`);
  fs.copyFileSync(clip, path.join(siteDir, feature.clip));
  frame(clip, POSTER_AT, path.join(siteDir, feature.poster));
}
const posterFeature = features.find((f) => f.id === POSTER_CLIP_ID) ?? features[0];
fs.copyFileSync(path.join(siteDir, posterFeature.poster), path.join(siteDir, 'poster.jpg'));
fs.writeFileSync(
  path.join(siteDir, 'index.html'),
  renderPage({ chapters, features, build: buildLine() })
);
console.log(
  `walkthrough: site in ${path.relative(process.cwd(), siteDir)} ` +
    `(${features.length} clips, ${chapters.length} chapters)`
);
