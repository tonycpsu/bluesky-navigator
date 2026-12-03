// Records the walkthrough's scenes: the live bsky.app frontend in Chromium, every API, CDN
// and link-card request answered by the fake Bluesky from an invented world, and the built
// userscript injected with GM_* stand-ins.
//
// Run (Node 22):
//   npx vite build --outDir tools/walkthrough/out/script --emptyOutDir
//   node tools/walkthrough/record.mjs [--scene <id>] [--speed <n>] [--headed] [--script <path>]
//
// Writes out/raw/NN-<id>.webm and out/raw/NN-<id>.json per scene. Exits non-zero, naming the
// cause, if the fake saw an NSID it doesn't know, answered an error it shouldn't (or crashed), a
// request was blocked, or the page threw.

/* global process, fetch */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { installRoutes } from './browser/route.mjs';
import { sessionInitScript, FAKE_PDS } from './browser/session.mjs';
import { walkthroughSettings } from './browser/settings.mjs';
import { parseHeader, userscriptInitScript } from './browser/userscript.mjs';
import { createFakeBluesky } from './fake/xrpc.mjs';
import { WALKTHROUGH_NOW, createWorld } from './world/world.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const outDir = path.join(here, 'out');
const rawDir = path.join(outDir, 'raw');
const cacheDir = path.join(outDir, '.cache');
const scenesDir = path.join(here, 'scenes');
const VIEWPORT = { width: 1280, height: 800 };
// Playwright records at 25 fps unless told otherwise; 60 keeps smooth scrolling smooth. Chromium's
// screencast delivers a frame per rendered frame (about 60 per second while something moves).
const VIDEO_FPS = 60;
const SCRIPT_CANDIDATES = [
  path.join(outDir, 'script/bluesky-navigator.user.js'),
  path.join(repoRoot, 'dist/bluesky-navigator.user.js'),
];
// A harness check, not part of the video: recorded only when asked for by name.
const SMOKE_ID = 'smoke';

function fail(message) {
  console.error(`walkthrough: ${message}`);
  process.exit(1);
}

const { values: args } = parseArgs({
  options: {
    scene: { type: 'string' },
    speed: { type: 'string' },
    headed: { type: 'boolean', default: false },
    script: { type: 'string' },
  },
});
if (args.speed !== undefined) {
  if (!(Number(args.speed) > 0)) fail(`--speed must be a positive number, got "${args.speed}"`);
  // Read by overlay.mjs when it loads (SPEED is fixed at import), so that import comes after.
  process.env.WALKTHROUGH_SPEED = args.speed;
}

// After the --speed handling above: the overlay reads WALKTHROUGH_SPEED once, when it loads.
const ov = await import('./overlay.mjs');

/** A scene that runs longer than this (at speed 1; scaled by --speed) is hung: fail it. */
const SCENE_TIMEOUT_MS = 120_000 / ov.SPEED;

/** Rejects if `promise` has not settled within `ms`, naming the scene. */
async function withTimeout(promise, ms, sceneId) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`scene "${sceneId}" timed out after ${Math.round(ms / 1000)} s`)),
      ms
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function findScript() {
  if (args.script) {
    if (!fs.existsSync(args.script)) fail(`--script ${args.script} does not exist`);
    return path.resolve(args.script);
  }
  const found = SCRIPT_CANDIDATES.find((p) => fs.existsSync(p));
  if (!found) {
    fail(
      `no userscript build found (looked in ${SCRIPT_CANDIDATES.join(', ')}). Build one with ` +
        '`npx vite build --outDir tools/walkthrough/out/script --emptyOutDir`.'
    );
  }
  return found;
}

/** An `@require`d file, fetched once from its CDN and cached under out/.cache. */
async function requireSource(url) {
  // Keyed by the whole URL (it carries the version), so a version bump can't reuse a stale copy.
  const hash = crypto.createHash('sha256').update(url).digest('hex').slice(0, 16);
  const cached = path.join(cacheDir, `${hash}-${path.basename(new URL(url).pathname)}`);
  if (fs.existsSync(cached)) return fs.readFileSync(cached, 'utf8');
  const res = await fetch(url);
  if (!res.ok) fail(`fetching ${url} failed: HTTP ${res.status}`);
  const text = await res.text();
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(cached, text);
  return text;
}

async function loadScenes() {
  const files = fs
    .readdirSync(scenesDir)
    .filter((f) => /^\d\d-.+\.mjs$/.test(f))
    .sort();
  const scenes = [];
  for (const file of files) {
    const scene = (await import(pathToFileURL(path.join(scenesDir, file)).href)).default;
    scenes.push({ ...scene, number: file.slice(0, 2) });
  }
  return scenes;
}

/**
 * `clock.install` at WALKTHROUGH_NOW; time then flows, and scenes jump it with `fastForward`.
 * Playwright's clock also fakes requestAnimationFrame, which changes the order of the script's
 * rAF-batched DOM handling against its timers: on the first feed load it wraps the posts before
 * it has styled them and hides the whole feed. So the page keeps the native rAF. The first init
 * script runs before the clock's own (init scripts run in the order added) and saves it.
 */
async function installClock(context) {
  await context.addInitScript({
    content:
      'window.__walkthroughRaf = [window.requestAnimationFrame, window.cancelAnimationFrame];',
  });
  await context.clock.install({ time: WALKTHROUGH_NOW });
  await context.addInitScript({
    content:
      '[window.requestAnimationFrame, window.cancelAnimationFrame] = window.__walkthroughRaf;' +
      ' delete window.__walkthroughRaf;',
  });
}

const errorText = (error) => error?.stack || String(error);

/**
 * Records one scene. Returns `{base, durationMs, problems}`; it never throws, so every failure
 * reaches the report with the scene's name. Only a clean scene leaves `NN-<id>.webm` and
 * `NN-<id>.json`; a failed one leaves just `NN-<id>.failed.webm` (when a video exists), for
 * debugging, so later steps can't mistake it for good output.
 */
async function recordScene(browser, scene, userscriptFor) {
  const base = `${scene.number}-${scene.id}`;
  const outputs = {
    webm: path.join(rawDir, `${base}.webm`),
    json: path.join(rawDir, `${base}.json`),
    failed: path.join(rawDir, `${base}.failed.webm`),
  };
  const tmpDir = path.join(rawDir, '.tmp', base);
  for (const file of [...Object.values(outputs), tmpDir]) {
    fs.rmSync(file, { recursive: true, force: true });
  }

  const problems = [];
  const blocked = [];
  const pageErrors = [];
  const fakeErrors = [];
  let fake;
  let context;
  let page;
  let durationMs = 0;
  try {
    const world = createWorld();
    scene.setup(world);
    fake = createFakeBluesky(world, { pdsOrigin: FAKE_PDS });
    context = await browser.newContext({
      viewport: VIEWPORT,
      recordVideo: { dir: tmpDir, size: VIEWPORT, fps: VIDEO_FPS },
      // Requests from a service worker would bypass the routes.
      serviceWorkers: 'block',
      locale: 'en-US',
      timezoneId: 'America/New_York',
    });
    await installClock(context);
    await installRoutes(context, fake, {
      world,
      onBlocked: (url) => blocked.push(url),
      onFakeError: (message) => fakeErrors.push(message),
    });
    await ov.installCursor(context);
    await context.addInitScript({ content: sessionInitScript(world) });
    await context.addInitScript({ content: userscriptFor(scene) });

    page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(errorText(error)));
    ov.resetJitter();
    // A feature scene's intro card goes up before its first caption (overlay.mjs, withIntro).
    const sceneOv = ov.NO_INTRO_SCENES.has(scene.id) ? ov : ov.withIntro(ov, scene);
    const started = Date.now();
    try {
      // A scene may open its own page (the title cards do); the default is the feed.
      await page.goto(scene.url ?? 'https://bsky.app/');
      await withTimeout(
        scene.run({ page, world, fake, clock: context.clock, ov: sceneOv }),
        SCENE_TIMEOUT_MS,
        scene.id
      );
      if (sceneOv.introShown && !sceneOv.introShown()) {
        problems.push('the scene never showed its intro card (it has no caption or key press)');
      }
    } catch (error) {
      problems.push(`scene threw: ${errorText(error)}`);
    }
    durationMs = Date.now() - started;
  } catch (error) {
    problems.push(`harness error: ${errorText(error)}`);
  } finally {
    if (context) {
      try {
        await context.close();
      } catch (error) {
        problems.push(`closing the browser context failed: ${errorText(error)}`);
      }
    }
  }

  if (fake?.unknown.length) problems.push(`unknown XRPC methods: ${fake.unknown.join(', ')}`);
  if (blocked.length) {
    problems.push(`blocked requests:\n    ${[...new Set(blocked)].join('\n    ')}`);
  }
  if (fakeErrors.length) {
    problems.push(`fake errors:\n    ${[...new Set(fakeErrors)].join('\n    ')}`);
  }
  if (pageErrors.length) problems.push(`page errors:\n    ${pageErrors.join('\n    ')}`);

  try {
    const video = page ? await page.video()?.path() : undefined;
    if (video && fs.existsSync(video)) {
      fs.renameSync(video, problems.length ? outputs.failed : outputs.webm);
    } else if (!problems.length) {
      problems.push('no video was recorded');
    }
    if (!problems.length) {
      const meta = { id: scene.id, title: scene.title, chapter: scene.chapter, durationMs };
      fs.writeFileSync(outputs.json, `${JSON.stringify(meta, null, 2)}\n`);
    }
  } catch (error) {
    problems.push(`saving the output failed: ${errorText(error)}`);
  }
  if (problems.length) {
    // Nothing that looks like good output survives a failure.
    fs.rmSync(outputs.webm, { force: true });
    fs.rmSync(outputs.json, { force: true });
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
  return { base, durationMs, problems };
}

const scriptPath = findScript();
const scriptSource = fs.readFileSync(scriptPath, 'utf8');
const requires = parseHeader(scriptSource).requires;
if (requires.length !== 2) {
  fail(
    `expected two @require lines (jQuery, jQuery UI) in ${scriptPath}, found ${requires.length}`
  );
}
const jquerySource = await requireSource(requires[0]);
const jqueryUiSource = await requireSource(requires[1]);
// The script's settings for one scene: the shared ones, plus the scene's own `settings`.
const userscriptFor = (scene) =>
  userscriptInitScript({
    scriptSource,
    jquerySource,
    jqueryUiSource,
    gmValues: walkthroughSettings(scene.settings),
  });

const allScenes = await loadScenes();
// Every feature scene introduces itself; one without an intro stops the run before recording.
const introProblems = allScenes.map(ov.introProblem).filter(Boolean);
if (introProblems.length) fail(introProblems.join('\n  '));
const scenes = args.scene
  ? allScenes.filter((s) => s.id === args.scene)
  : allScenes.filter((s) => s.id !== SMOKE_ID);
if (scenes.length === 0) {
  fail(`no scene "${args.scene}" (have: ${allScenes.map((s) => s.id).join(', ')})`);
}

fs.mkdirSync(rawDir, { recursive: true });
fs.rmSync(path.join(rawDir, '.tmp'), { recursive: true, force: true });
console.log(`walkthrough: script ${path.relative(repoRoot, scriptPath)}`);
const browser = await chromium.launch({ headless: !args.headed });
let failed = false;
try {
  for (const scene of scenes) {
    const { base, durationMs, problems } = await recordScene(browser, scene, userscriptFor);
    if (problems.length) {
      failed = true;
      console.error(
        `walkthrough: scene "${scene.id}" (${base}) FAILED; no output kept ` +
          `(video, if any, in raw/${base}.failed.webm)\n  ${problems.join('\n  ')}`
      );
    } else {
      console.log(
        `walkthrough: scene "${scene.id}" (${base}) ok (${(durationMs / 1000).toFixed(1)} s)`
      );
    }
  }
} finally {
  await browser.close();
  fs.rmSync(path.join(rawDir, '.tmp'), { recursive: true, force: true });
}
if (failed) {
  // The assembled output of an earlier run must not look current beside a failed recording.
  fs.rmSync(path.join(outDir, 'clips'), { recursive: true, force: true });
  fs.rmSync(path.join(outDir, 'overview.mp4'), { force: true });
  fs.rmSync(path.join(outDir, 'chapters.json'), { force: true });
  fs.rmSync(path.join(outDir, 'site'), { recursive: true, force: true });
  process.exit(1);
}
