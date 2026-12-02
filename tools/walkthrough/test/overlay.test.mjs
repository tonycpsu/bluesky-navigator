/* global process */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  APP_PASSWORD_INTRO_NOTE,
  INTRO_MAX_LENGTH,
  NO_INTRO_SCENES,
  SPEED,
  captionPlacement,
  introHoldTime,
  introProblem,
  withIntro,
  createRng,
  keyLabel,
  labelPosition,
  readTime,
  wait,
} from '../overlay.mjs';

test('readTime has a 2500 ms floor and reads at 250 words per minute', () => {
  assert.equal(readTime('one two'), 2500);
  assert.equal(readTime(Array(500).fill('word').join(' ')), 120_000);
});

test('the seeded generator repeats its sequence and varies by seed', () => {
  const take = (seed) => {
    const rng = createRng(seed);
    return Array.from({ length: 5 }, rng);
  };
  assert.deepEqual(take(7), take(7));
  assert.notDeepEqual(take(7), take(8));
  for (const value of take(7)) assert.ok(value >= 0 && value < 1);
});

test('wait scales by SPEED', () => {
  assert.equal(wait(1000), 1000 / SPEED);
});

test('WALKTHROUGH_SPEED sets SPEED and speeds up wait', () => {
  const out = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { SPEED, wait } from ${JSON.stringify(new URL('../overlay.mjs', import.meta.url).href)};
       console.log(SPEED, wait(1000));`,
    ],
    { env: { ...process.env, WALKTHROUGH_SPEED: '2' }, encoding: 'utf8' }
  );
  assert.equal(out.trim(), '2 500');
});

test('labelPosition keeps the label out of the caption zone and inside the frame', () => {
  const vh = 800;
  const limit = vh - 170 - 26;
  const label = (y, height) => labelPosition({ x: 0, y, width: 400, height }, vh).top;
  // Tall ring reaching the bottom: above the ring.
  assert.equal(label(200, 570), 200 - 4 - 6 - 26);
  // Small ring near the bottom: clamped, never under the caption.
  assert.equal(label(760, 30), limit);
  // Ring at the top of the frame, too tall to fit below: inside its top edge.
  assert.equal(label(0, 780), 6);
  // Ring in the middle: below it.
  assert.equal(label(300, 100), 300 + 100 + 4 + 6);
  for (const [y, h] of [
    [0, 800],
    [760, 30],
    [0, 10],
    [500, 40],
    [200, 570],
  ]) {
    const top = label(y, h);
    assert.ok(top >= 0 && top <= limit, `y=${y} h=${h} top=${top}`);
  }
});

test('keyLabel shows arrow keys as arrows and other keys as they are', () => {
  assert.equal(keyLabel('ArrowRight'), '→');
  assert.equal(keyLabel('ArrowLeft'), '←');
  assert.equal(keyLabel('ArrowUp'), '↑');
  assert.equal(keyLabel('ArrowDown'), '↓');
  assert.equal(keyLabel('Escape'), 'Esc');
  assert.equal(keyLabel('j'), 'j');
  assert.equal(keyLabel('"'), '"');
  assert.equal(keyLabel('Shift+?'), '?');
});

test('captions move left of an open replies sidecar and fit beside it', () => {
  assert.equal(captionPlacement(undefined), undefined);
  assert.equal(captionPlacement(0), undefined);
  const { center, maxWidth } = captionPlacement(850);
  // The widest caption ends left of the panel, with a margin.
  assert.ok(center + maxWidth / 2 <= 850 - 16, `${center} ${maxWidth}`);
  assert.ok(center - maxWidth / 2 >= 0);
});

test('introProblem requires a one-line intro on feature scenes only', () => {
  assert.equal(introProblem({ id: 'feed-map', intro: 'A map of the feed' }), undefined);
  assert.match(introProblem({ id: 'feed-map' }), /feed-map.*no intro/);
  assert.match(introProblem({ id: 'feed-map', intro: '  ' }), /no intro/);
  assert.match(introProblem({ id: 'x', intro: 'a'.repeat(INTRO_MAX_LENGTH + 1) }), /one line/);
  for (const id of NO_INTRO_SCENES) assert.equal(introProblem({ id }), undefined);
});

test('every scene in scenes/ passes introProblem', async () => {
  const dir = new URL('../scenes/', import.meta.url);
  const files = fs.readdirSync(dir).filter((f) => /^\d\d-.+\.mjs$/.test(f));
  assert.ok(files.length > 10);
  for (const file of files) {
    const scene = (await import(pathToFileURL(new URL(file, dir).pathname).href)).default;
    assert.equal(introProblem(scene), undefined, file);
  }
});

test('introHoldTime is 2.5 to 3.5 s, plus a second for a note', () => {
  assert.equal(introHoldTime('short'), 2500);
  assert.equal(introHoldTime(Array(40).fill('word').join(' ')), 3500);
  assert.equal(introHoldTime('short', 'a note'), 3500);
});

test('withIntro shows the intro once, before the first caption, with the App Password note', async () => {
  const calls = [];
  const fake = {
    wait: (ms) => ms,
    showIntro: async (...args) => calls.push(['showIntro', ...args]),
    showAnnotation: async (page, text) => calls.push(['showAnnotation', page, text]),
    highlight: async () => calls.push(['highlight']),
    spotlightWith: async () => calls.push(['spotlightWith']),
    hoverAndClick: async () => calls.push(['hoverAndClick']),
    pressKey: async (page, key) => calls.push(['pressKey', page, key]),
  };
  const ov = withIntro(fake, { id: 'threads', title: 'Threads', intro: 'Read a thread' });
  assert.equal(ov.introShown(), false);
  assert.equal(ov.wait(5), 5);
  await ov.pressKey('page', 'j');
  await ov.showAnnotation('page', 'hello');
  assert.equal(ov.introShown(), true);
  assert.deepEqual(calls, [
    ['showIntro', 'page', 'Threads', 'Read a thread', undefined],
    ['pressKey', 'page', 'j'],
    ['showAnnotation', 'page', 'hello'],
  ]);

  calls.length = 0;
  const gated = withIntro(fake, {
    id: 'threads',
    title: 'Threads',
    intro: 'Read a thread',
    requiresAppPassword: true,
  });
  await gated.highlight('page');
  assert.deepEqual(calls[0], [
    'showIntro',
    'page',
    'Threads',
    'Read a thread',
    APP_PASSWORD_INTRO_NOTE,
  ]);
});
