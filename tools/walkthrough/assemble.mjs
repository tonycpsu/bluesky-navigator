// Turns out/raw/NN-<id>.webm into out/clips/NN-<id>.mp4 (one per chapter scene, except the
// title) and out/overview.mp4 (title, every chapter scene and the outro, with a chapter each).
//
// Run (Node 22): node tools/walkthrough/assemble.mjs [--include-smoke] [--overview-max-mib <n>]
//
// Only scenes with a .json are used, so failed recordings (.failed.webm) are ignored.

/* global process */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ffmetadata, layChapters, orderScenes } from './chapters.mjs';
import { kbitPerSecond, overviewTargetBytes, twoPassKbps } from './overview-size.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'out');
const rawDir = path.join(outDir, 'raw');
const scenesDir = path.join(here, 'scenes');
const clipsDir = path.join(outDir, 'clips');
const workDir = path.join(outDir, '.assemble');
const chaptersFile = path.join(outDir, 'chapters.json');
const TITLE_ID = 'title';
const OUTRO_ID = 'outro';
const SMOKE_ID = 'smoke';
// The clips and the overview are published on GitHub Pages (site.mjs, the "Walkthrough video"
// workflow), not attached to the README. The 10 MB warning is kept from when they were to be
// attached (GitHub plays attachments inline only up to 10 MB on free plans), as a sign that a clip
// has grown: it warns at 10,000,000 bytes. The overview is encoded
// like the clips, with no size limit unless --overview-max-mib asks for one.
const CLIP_WARN_BYTES = 10_000_000;
// The raw recordings are 60 fps (record.mjs, VIDEO_FPS); every output keeps that rate.
const FPS = 60;
const ENCODE_TAIL = ['-pix_fmt', 'yuv420p', '-r', String(FPS), '-movflags', '+faststart', '-an'];
const ENCODE = ['-c:v', 'libx264', '-crf', '23', ...ENCODE_TAIL];

function fail(message) {
  console.error(`walkthrough: ${message}`);
  process.exit(1);
}

const { values: args } = parseArgs({
  options: {
    'include-smoke': { type: 'boolean' },
    'overview-max-mib': { type: 'string' },
  },
});
let overviewMaxBytes;
try {
  overviewMaxBytes = overviewTargetBytes(args['overview-max-mib']);
} catch (error) {
  fail(error.message);
}

function ffmpeg(step, ...argv) {
  try {
    execFileSync('ffmpeg', ['-y', '-v', 'error', ...argv], {
      stdio: ['ignore', 'inherit', 'inherit'],
    });
  } catch {
    fail(`ffmpeg failed while ${step}`);
  }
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

/** Prints a file's size and average bitrate; a clip over 10 MB also gets a warning. */
function report(file, { isClip }) {
  const bytes = fs.statSync(file).size;
  const mib = (bytes / 1024 / 1024).toFixed(2);
  const kbps = Math.round(kbitPerSecond(bytes, durationMs(file)));
  const rel = path.relative(process.cwd(), file);
  const warning =
    isClip && bytes > CLIP_WARN_BYTES ? '  WARNING: over 10 MB (10,000,000 bytes)' : '';
  console.log(`${rel}  ${mib} MiB (${bytes} bytes), ${kbps} kbit/s${warning}`);
}

// Cleared first, so a run that fails validation or encoding never leaves old outputs that look
// current.
fs.rmSync(clipsDir, { recursive: true, force: true });
fs.rmSync(path.join(outDir, 'overview.mp4'), { force: true });
fs.rmSync(chaptersFile, { force: true });
fs.rmSync(path.join(outDir, 'site'), { recursive: true, force: true });

// Scenes with metadata, in NN order. A webm with no json is a failed or partial recording.
if (!fs.existsSync(rawDir)) fail(`${rawDir} does not exist; record first`);
// Only scenes that still have a module in scenes/ count; leftovers from a deleted or renamed
// scene are warned about and skipped.
const knownBases = new Set(
  fs
    .readdirSync(scenesDir)
    .filter((name) => /^\d+-.+\.mjs$/.test(name))
    .map((name) => name.replace(/\.mjs$/, ''))
);
const rawBases = fs
  .readdirSync(rawDir)
  .filter((name) => /^\d+-.+\.json$/.test(name))
  .map((name) => name.replace(/\.json$/, ''));
for (const base of rawBases.filter((b) => !knownBases.has(b))) {
  console.warn(`walkthrough: ignoring raw/${base}: no scenes/${base}.mjs`);
}
const scenes = rawBases
  .filter((base) => knownBases.has(base))
  .map((base) => `${base}.json`)
  .map((name) => {
    const base = name.replace(/\.json$/, '');
    const meta = JSON.parse(fs.readFileSync(path.join(rawDir, name), 'utf8'));
    const webm = path.join(rawDir, `${base}.webm`);
    if (!fs.existsSync(webm)) fail(`${name} has no matching ${base}.webm`);
    return { ...meta, base, webm };
  });
const orderedScenes = orderScenes(scenes);

const isChapter = (s) => s.chapter || (args['include-smoke'] && s.id === SMOKE_ID);
const chapterScenes = orderedScenes.filter(isChapter);
const outro = scenes.find((s) => s.id === OUTRO_ID);

// A chapter scene whose recording failed leaves only .failed.webm, so it never reaches `scenes`.
const missing = fs
  .readdirSync(rawDir)
  .filter((name) => name.endsWith('.failed.webm'))
  .map((name) => name.replace(/\.failed\.webm$/, ''))
  .filter((base) => knownBases.has(base) && !scenes.some((s) => s.base === base));
if (missing.length) {
  fail(`no .json for ${missing.join(', ')} (the recording failed); re-record before assembling`);
}
if (!chapterScenes.length) fail('no chapter scenes recorded; nothing to assemble');
if (!outro) fail('99-outro is missing; record it before building the overview');

fs.mkdirSync(clipsDir, { recursive: true });
fs.rmSync(workDir, { recursive: true, force: true });
fs.mkdirSync(workDir, { recursive: true });

// Every overview input is encoded once (a clip for chapter scenes, a temp file for the title and
// outro), measured as the mp4 it became, then concatenated and encoded again.
const overviewScenes = [...chapterScenes, outro];
const inputs = [];
for (const scene of overviewScenes) {
  const isClip = scene.id !== TITLE_ID && scene.id !== OUTRO_ID;
  const target = isClip
    ? path.join(clipsDir, `${scene.base}.mp4`)
    : path.join(workDir, `${scene.base}.mp4`);
  ffmpeg(`encoding ${scene.base}.webm`, '-i', scene.webm, ...ENCODE, target);
  if (isClip) report(target, { isClip: true });
  inputs.push({ scene, file: target, durationMs: durationMs(target) });
}

// The outro is folded into the last chapter, so the overview ends on a chapter, not a stub.
const chapters = inputs
  .filter((i) => i.scene.id !== OUTRO_ID)
  .map((i) => ({
    id: i.scene.id,
    base: i.scene.base,
    title: i.scene.title,
    durationMs: i.durationMs,
  }));
chapters[chapters.length - 1].durationMs += inputs.find((i) => i.scene.id === OUTRO_ID).durationMs;

const metaFile = path.join(workDir, 'chapters.ffmetadata');
fs.writeFileSync(metaFile, ffmetadata(chapters));

// Normalize size and frame rate so inputs of any length and origin join cleanly (the recordings
// are 1280x800, record.mjs VIEWPORT).
const filter =
  inputs
    .map(
      (_, n) =>
        `[${n}:v]scale=1280:800:force_original_aspect_ratio=decrease,pad=1280:800:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS}[v${n}]`
    )
    .join(';') + `;${inputs.map((_, n) => `[v${n}]`).join('')}concat=n=${inputs.length}:v=1:a=0[v]`;
const overview = path.join(outDir, 'overview.mp4');
const overviewInputs = inputs.flatMap((i) => ['-i', i.file]);
const overviewMaps = [
  '-filter_complex',
  filter,
  '-map',
  '[v]',
  '-map_metadata',
  String(inputs.length),
  '-map_chapters',
  String(inputs.length),
];
ffmpeg(
  'building overview.mp4',
  ...overviewInputs,
  '-i',
  metaFile,
  ...overviewMaps,
  ...ENCODE,
  overview
);
if (overviewMaxBytes !== undefined && fs.statSync(overview).size > overviewMaxBytes) {
  // Over the size asked for: re-encode two-pass at the bitrate that fits the measured duration
  // (the clips themselves keep crf 23). x264's two-pass rate control lands a few percent off the
  // request, so a miss is corrected by scaling the bitrate and trying again.
  const totalMs = inputs.reduce((sum, i) => sum + i.durationMs, 0);
  let kbps = twoPassKbps({ targetBytes: overviewMaxBytes, durationMs: totalMs });
  const passlog = path.join(workDir, 'overview-pass');
  for (let attempt = 1; ; attempt += 1) {
    console.log(`overview over ${overviewMaxBytes} bytes; two-pass encode at ${kbps} kbit/s`);
    const common = [
      ...overviewInputs,
      '-i',
      metaFile,
      ...overviewMaps,
      '-c:v',
      'libx264',
      '-b:v',
      `${kbps}k`,
      ...ENCODE_TAIL,
      '-passlogfile',
      passlog,
    ];
    ffmpeg('overview.mp4, first pass', ...common, '-pass', '1', '-f', 'mp4', '/dev/null');
    ffmpeg('overview.mp4, second pass', ...common, '-pass', '2', overview);
    const bytes = fs.statSync(overview).size;
    if (bytes <= overviewMaxBytes) break;
    if (attempt >= 3) {
      // Delete it, so no over-target overview is left looking like current output.
      fs.rmSync(overview, { force: true });
      fail(`overview.mp4 was still ${bytes} bytes after ${attempt} two-pass tries; deleted it`);
    }
    kbps = twoPassKbps({
      targetBytes: overviewMaxBytes,
      durationMs: totalMs,
      lastKbps: kbps,
      lastBytes: bytes,
    });
  }
}
report(overview, { isClip: false });
// The overview's chapters with their start and end times, for the site (site.mjs). Written last,
// so it exists only beside an overview that was built.
fs.writeFileSync(chaptersFile, `${JSON.stringify(layChapters(chapters), null, 2)}\n`);
fs.rmSync(workDir, { recursive: true, force: true });
