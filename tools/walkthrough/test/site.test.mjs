import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layChapters } from '../chapters.mjs';
import {
  ASSETS_MANIFEST_URL,
  INSTALL_URL,
  REPO_URL,
  escapeHtml,
  formatTime,
  renderPage,
  seconds,
  siteFeatures,
} from '../site-page.mjs';

const CHAPTERS = layChapters([
  { id: 'title', base: '00-title', title: 'Bluesky Navigator', durationMs: 4150 },
  {
    id: 'navigation',
    base: '01-navigation',
    title: 'Navigation and read tracking',
    durationMs: 35050,
  },
  { id: 'timeouts', base: '10-timeouts', title: 'Author timeouts', durationMs: 27250 },
]);
const INTROS = {
  navigation: 'Move through the feed from the keyboard, and see what you have read',
  timeouts: 'Take a break from someone: hide their posts for an hour or up to 30 days',
};

test('layChapters lays chapters end to end and keeps their fields', () => {
  assert.deepEqual(
    CHAPTERS.map(({ id, startMs, endMs }) => [id, startMs, endMs]),
    [
      ['title', 0, 4150],
      ['navigation', 4150, 39200],
      ['timeouts', 39200, 66450],
    ]
  );
  assert.equal(CHAPTERS[1].base, '01-navigation');
});

test('formatTime shows m:ss, and h:mm:ss from an hour on, rounding down', () => {
  assert.equal(formatTime(0), '0:00');
  assert.equal(formatTime(4150), '0:04');
  assert.equal(formatTime(482584), '8:02');
  assert.equal(formatTime(3_725_999), '1:02:05');
});

test('seconds gives the seek time in seconds, to the millisecond', () => {
  assert.equal(seconds(39200), '39.2');
  assert.equal(seconds(0), '0');
});

test('escapeHtml escapes markup and quotes', () => {
  assert.equal(
    escapeHtml(`<a href="x">'&'</a>`),
    '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;'
  );
});

test('siteFeatures drops the title card and pairs each chapter with its intro and files', () => {
  assert.deepEqual(siteFeatures(CHAPTERS, INTROS), [
    {
      id: 'navigation',
      title: 'Navigation and read tracking',
      intro: INTROS.navigation,
      startMs: 4150,
      clip: 'clips/01-navigation.mp4',
      poster: 'posters/01-navigation.jpg',
    },
    {
      id: 'timeouts',
      title: 'Author timeouts',
      intro: INTROS.timeouts,
      startMs: 39200,
      clip: 'clips/10-timeouts.mp4',
      poster: 'posters/10-timeouts.jpg',
    },
  ]);
});

test('siteFeatures fails on a chapter without an intro or with a reserved id', () => {
  assert.throws(() => siteFeatures(CHAPTERS, { navigation: 'x' }), /"timeouts" has no intro/);
  const reserved = layChapters([
    { id: 'overview', base: '01-overview', title: 'O', durationMs: 1 },
  ]);
  assert.throws(() => siteFeatures(reserved, { overview: 'x' }), /reserved/);
});

test('renderPage lists every chapter as a seek link into the overview', () => {
  const html = renderPage({ chapters: CHAPTERS, features: siteFeatures(CHAPTERS, INTROS) });
  assert.match(html, /<title>Bluesky Navigator walkthrough<\/title>/);
  assert.match(
    html,
    /<video controls preload="metadata" playsinline poster="poster.jpg" src="overview.mp4">/
  );
  const chapterList = html.slice(html.indexOf('<section id="chapters">'), html.indexOf('</ol>'));
  const links = [
    ...chapterList.matchAll(/data-start="([\d.]+)"><time>([\d:]+)<\/time><span>([^<]+)/g),
  ];
  assert.deepEqual(
    links.map((m) => m.slice(1)),
    [
      ['0', '0:00', 'Bluesky Navigator'],
      ['4.15', '0:04', 'Navigation and read tracking'],
      ['39.2', '0:39', 'Author timeouts'],
    ]
  );
  assert.ok(chapterList.includes('href="overview.mp4#t=39.2"'));
});

test('renderPage gives each feature an anchored section with its intro, clip and poster', () => {
  const html = renderPage({ chapters: CHAPTERS, features: siteFeatures(CHAPTERS, INTROS) });
  const start = html.indexOf('<section class="feature" id="timeouts">');
  assert.ok(start > 0, 'the timeouts section has its scene id as anchor');
  const section = html.slice(start, html.indexOf('</section>', start));
  assert.match(section, /<h3><a href="#timeouts">Author timeouts<\/a><\/h3>/);
  assert.match(
    section,
    /<p>Take a break from someone: hide their posts for an hour or up to 30 days<\/p>/
  );
  assert.match(section, /poster="posters\/10-timeouts.jpg" src="clips\/10-timeouts.mp4"/);
  assert.match(section, /data-start="39.2">In the full walkthrough at 0:39</);
  assert.ok(html.indexOf('id="navigation"') < start, 'features keep chapter order');
  assert.ok(!html.includes('id="title"'), 'the title card has no feature section');
});

test('renderPage links the repository, the install steps and the image sources', () => {
  const html = renderPage({
    chapters: CHAPTERS,
    features: [],
    build: 'Built from commit abc1234.',
  });
  for (const url of [REPO_URL, INSTALL_URL, ASSETS_MANIFEST_URL]) {
    assert.ok(html.includes(`href="${url}"`), url);
  }
  assert.ok(html.includes('Built from commit abc1234.'));
});

test('renderPage escapes scene text', () => {
  const chapters = layChapters([{ id: 'x', base: '01-x', title: 'A <b> & "c"', durationMs: 1 }]);
  const html = renderPage({ chapters, features: siteFeatures(chapters, { x: '<script>' }) });
  assert.ok(html.includes('A &lt;b&gt; &amp; &quot;c&quot;'));
  assert.ok(html.includes('<p>&lt;script&gt;</p>'));
});
