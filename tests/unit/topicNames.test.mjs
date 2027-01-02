import test from 'node:test';
import assert from 'node:assert/strict';
import { earlierNameOf, isOtherSubject, noteNames } from '../../src/topics/topicNames.js';

const T0 = Date.parse('2027-01-01T12:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const A = 'Harbor bridge closure';
const B = 'Mayor Hollis resigns';
const C = 'Ferry strike begins';
const at = (name, topicId = 't') => [{ topicId, name }];
/** Note the names given, by minute. */
const noted = (byMinute, names) =>
  Object.entries(byMinute).reduce((n, [m, name]) => noteNames(n, at(name), T0 + m * MIN), names);
const earlier = (names, name, minute) =>
  earlierNameOf(names, { topicId: 't', name }, T0 + minute * MIN);

test('a name worded otherwise is for the same subject', () => {
  for (const [a, b] of [
    ['Harbor Bridge', 'Bridge Harbor'],
    ['Harbor bridge', 'Reported closure of the harbor bridge'],
    ['Mayor resigns', 'The mayor resign'],
    [A, A],
    ['', A],
  ]) {
    assert.equal(isOtherSubject(a, b), false, `${a} / ${b}`);
  }
  assert.equal(isOtherSubject(A, B), true);
  assert.equal(isOtherSubject('Harbor war', 'Harbor bridge'), true);
});

test('the earlier name is told for 6 hours after the change', () => {
  const names = noted({ 0: A, 10: A, 20: B });
  assert.equal(earlier(names, B, 20), A);
  assert.equal(earlier(names, B, 10 + 360), A);
  assert.equal(earlier(names, B, 10 + 361), '');
  assert.equal(earlier(noted({ 0: A, 10: `${A} today` }), `${A} today`, 10), '');
});

test('of several it is the one it had longest, and never one for the same subject as now', () => {
  const names = noted({ 0: A, 60: A, 70: B, 80: C });
  assert.equal(earlier(names, C, 80), A);
  const back = noteNames(names, at(A), T0 + 90 * MIN);
  assert.notEqual(earlier(back, A, 90), A);
});

test('small changes that add up to another subject count as one', () => {
  const names = noted({
    0: 'Harbor bridge cracks',
    10: 'Bridge cracks inquiry',
    20: 'Inquiry mayor',
  });
  assert.equal(earlier(names, 'Inquiry mayor', 20), 'Harbor bridge cracks');
});

test('names are dropped 6 hours after the topic left the list, and those of 200 topics kept', () => {
  const names = noted({ 0: A });
  assert.deepEqual(noteNames(names, [], T0 + 6 * HOUR), names);
  assert.deepEqual(noteNames(names, [], T0 + 6 * HOUR + 1), {});
  const many = Array.from({ length: 250 }, (_, i) => ({ topicId: `n${i}`, name: A }));
  assert.equal(Object.keys(noteNames({}, many, T0)).length, 200);
  let changing = {};
  for (let i = 0; i < 12; i++) changing = noteNames(changing, at([A, B, C][i % 3]), T0 + i * MIN);
  assert.equal(changing.t.earlier.length, 4);
});

test('stored data of any other shape is passed over', () => {
  const iso = new Date(T0).toISOString();
  for (const names of [
    undefined,
    null,
    7,
    [],
    'x',
    { t: null },
    { t: { name: 5 } },
    { t: { name: A, from: 'x', seenAt: 'y' } },
    { t: { name: A, from: iso, seenAt: iso, earlier: 'x' } },
    {
      t: {
        name: B,
        from: iso,
        seenAt: iso,
        earlier: [null, { name: A }, { name: 3, from: iso, until: iso }],
      },
    },
  ]) {
    assert.equal(earlier(names, B, 1), '');
    assert.equal(noteNames(names, at(B), T0).t.seenAt, iso);
  }
  assert.equal(earlierNameOf({}, { topicId: 'constructor', name: B }, T0), '');
});
