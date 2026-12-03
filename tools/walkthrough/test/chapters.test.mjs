import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ffmetadata, orderScenes } from '../chapters.mjs';

test('ffmetadata lays chapters end to end', () => {
  assert.equal(
    ffmetadata([
      { title: 'A', durationMs: 1000 },
      { title: 'B', durationMs: 2500 },
    ]),
    ';FFMETADATA1\n' +
      '[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=A\n' +
      '[CHAPTER]\nTIMEBASE=1/1000\nSTART=1000\nEND=3500\ntitle=B\n'
  );
});

test('ffmetadata escapes special characters in titles', () => {
  assert.ok(ffmetadata([{ title: 'a=b;c', durationMs: 1 }]).includes('title=a\\=b\\;c\n'));
});

test('orderScenes puts the title first and the outro last, the rest by NN then id', () => {
  const scene = (base) => ({ base, id: base.replace(/^\d+-/, '') });
  const order = orderScenes(
    ['99-outro', '02-feed-map', '00-title', '01-navigation', '00-smoke'].map(scene)
  ).map((s) => s.base);
  assert.deepEqual(order, ['00-title', '00-smoke', '01-navigation', '02-feed-map', '99-outro']);
});
