import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TIMESTAMP_AGE_PERIODS,
  DEFAULT_TIMESTAMP_AGE_PERIOD,
  OLD_LEVEL,
  periodToMs,
  timestampAgeLevel,
  parsePostTime,
  tagTimestampAgeAt,
  tagTimestampAge,
  refreshTimestampAges,
  TIMESTAMP_LINK_SELECTOR,
  TIMESTAMP_AGE_SELECTOR,
  stripTimestampAge,
  timestampAgeColorVars,
} from '../../src/timestampAge.js';

const H = 3600e3,
  D = 24 * H;
test('periodToMs', () => {
  assert.equal(periodToMs('1 day'), D);
  assert.equal(periodToMs('3 days'), 3 * D);
  assert.equal(periodToMs('1 week'), 7 * D);
  assert.equal(periodToMs('2 weeks'), 14 * D);
  assert.equal(periodToMs('1 month'), 30 * D);
  assert.equal(periodToMs('bogus'), 7 * D);
  assert.deepEqual(TIMESTAMP_AGE_PERIODS, ['1 day', '3 days', '1 week', '2 weeks', '1 month']);
  assert.equal(DEFAULT_TIMESTAMP_AGE_PERIOD, '1 week');
});
test('levels for a 1-week period', () => {
  const P = 7 * D;
  const cases = [
    [30 * 60e3, 0],
    [H, 1],
    [5 * H, 1],
    [6 * H, 2],
    [23 * H, 2],
    [D, 3],
    [83 * H, 3],
    [84 * H, 4],
    [167 * H, 4],
    [168 * H, OLD_LEVEL],
    [400 * D, OLD_LEVEL],
  ];
  for (const [age, level] of cases) assert.equal(timestampAgeLevel(age, P), level, `age ${age}`);
});
test('a 1-day period collapses to four in-period steps', () => {
  const P = D; // bounds 1h, 6h, 12h, 1d
  const cases = [
    [30 * 60e3, 0],
    [2 * H, 1],
    [8 * H, 3],
    [13 * H, 4],
    [D, OLD_LEVEL],
  ];
  for (const [age, level] of cases) assert.equal(timestampAgeLevel(age, P), level, `age ${age}`);
});
test('3-day period keeps all five steps', () => {
  const P = 3 * D; // bounds 1h, 6h, 1d, 36h, 72h
  assert.equal(timestampAgeLevel(30 * H, P), 3);
  assert.equal(timestampAgeLevel(36 * H, P), 4);
  assert.equal(timestampAgeLevel(72 * H, P), OLD_LEVEL);
});
test('future, invalid and bad period', () => {
  assert.equal(timestampAgeLevel(-5 * 60e3, 7 * D), 0);
  assert.equal(timestampAgeLevel(NaN, 7 * D), null);
  assert.equal(timestampAgeLevel(H, 0), null);
});
test('parsePostTime', () => {
  assert.equal(
    parsePostTime('November 27, 2026 at 4:12 PM'),
    new Date('November 27, 2026 4:12 PM').getTime()
  );
  assert.equal(parsePostTime('27. November 2026 um 16:12'), null);
  assert.equal(parsePostTime(''), null);
  assert.equal(parsePostTime(undefined), null);
});

function fakeEl(attrs = {}) {
  const a = new Map(Object.entries(attrs));
  const classes = new Set();
  return {
    classList: { add: (c) => classes.add(c), contains: (c) => classes.has(c) },
    getAttribute: (k) => (a.has(k) ? a.get(k) : null),
    setAttribute: (k, v) => a.set(k, String(v)),
    removeAttribute: (k) => a.delete(k),
    hasAttribute: (k) => a.has(k),
  };
}
test('tagTimestampAgeAt tags a non-link element', () => {
  const now = Date.now();
  const el = fakeEl();
  tagTimestampAgeAt(el, now - 2 * H, now, 7 * D);
  assert.equal(el.getAttribute('data-bsky-nav-posted'), String(now - 2 * H));
  assert.equal(el.getAttribute('data-bsky-nav-age-level'), '1');
  assert.ok(el.classList.contains('bsky-nav-ts-age'));
});
test('tagTimestampAgeAt with null removes the attributes', () => {
  const now = Date.now();
  const el = fakeEl();
  tagTimestampAgeAt(el, now - 2 * H, now, 7 * D);
  tagTimestampAgeAt(el, null, now, 7 * D);
  assert.equal(el.hasAttribute('data-bsky-nav-posted'), false);
  assert.equal(el.hasAttribute('data-bsky-nav-age-level'), false);
});
test('tagTimestampAge wraps the aria-label parse', () => {
  const posted = new Date('November 27, 2026 4:12 PM').getTime();
  const el = fakeEl({ 'aria-label': 'November 27, 2026 at 4:12 PM' });
  tagTimestampAge(el, posted + 2 * H, 7 * D);
  assert.equal(el.getAttribute('data-bsky-nav-posted'), String(posted));
  assert.equal(el.getAttribute('data-bsky-nav-age-level'), '1');
});
test('a span tagged via tagTimestampAgeAt is re-leveled by refreshTimestampAges', () => {
  const now = Date.now();
  const el = fakeEl();
  tagTimestampAgeAt(el, now - 2 * H, now, 7 * D);
  refreshTimestampAges({ querySelectorAll: () => [el] }, now + 8 * D, 7 * D);
  assert.equal(el.getAttribute('data-bsky-nav-age-level'), '5');
});
test('tagTimestampAge falls back to data-tooltip when there is no aria-label', () => {
  const now = new Date('2026-11-27T16:30:00').getTime();
  const attrs = { 'data-tooltip': 'November 27, 2026 at 4:12 PM' };
  const el = {
    classList: { add() {} },
    getAttribute: (a) => attrs[a] ?? null,
    setAttribute: (a, v) => (attrs[a] = v),
    removeAttribute: (a) => delete attrs[a],
  };
  tagTimestampAge(el, now, 7 * D);
  assert.equal(attrs['data-bsky-nav-posted'], String(new Date('2026-11-27T16:12:00').getTime()));
  assert.equal(attrs['data-bsky-nav-age-level'], '0');
});
test('timestamp selectors: links only vs any tooltip element', () => {
  assert.equal(TIMESTAMP_LINK_SELECTOR, 'a[href^="/profile/"][data-tooltip*=" at "]');
  assert.equal(TIMESTAMP_AGE_SELECTOR, '[data-tooltip*=" at "]');
});

test('stripTimestampAge removes class and both attributes under root', () => {
  const attrs = new Map();
  const cls = new Set(['bsky-nav-ts-age', 'other']);
  const el = {
    classList: { remove: (c) => cls.delete(c) },
    removeAttribute: (a) => attrs.set(a, 'removed'),
  };
  stripTimestampAge({ querySelectorAll: () => [el] });
  assert.equal(cls.has('bsky-nav-ts-age'), false);
  assert.equal(cls.has('other'), true);
  assert.equal(attrs.get('data-bsky-nav-posted'), 'removed');
  assert.equal(attrs.get('data-bsky-nav-age-level'), 'removed');
});

test('timestampAgeColorVars is empty when theme colors are on', () => {
  assert.deepEqual(
    timestampAgeColorVars({ themeColors: true, freshColor: '#1085fe', oldColor: '#ffc404' }),
    {}
  );
});

test('timestampAgeColorVars maps custom colors to CSS variables', () => {
  assert.deepEqual(
    timestampAgeColorVars({ themeColors: false, freshColor: '#1085fe', oldColor: '#ffc404' }),
    { '--bsky-nav-ts-fresh': '#1085fe', '--bsky-nav-ts-old': '#ffc404' }
  );
});
