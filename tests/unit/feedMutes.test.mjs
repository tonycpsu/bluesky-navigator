/* global structuredClone */
import test from 'node:test';
import assert from 'node:assert/strict';
import { decideMutes } from '../../src/topics/feedMutes.js';

const tagOf = (topicId) => ({ topicId, name: `Topic ${topicId}`, reason: 'listed' });
const A = tagOf('a');
const B = tagOf('b');

const entry = (id, extra) => ({
  id,
  tags: [],
  exempt: false,
  group: null,
  unrolled: false,
  place: 'below',
  selected: false,
  ...extra,
});
const match = (id, extra) => entry(id, { tags: [A], ...extra });
/** Entries the feed shows together. */
const group = (...entries) => entries.map((each) => ({ ...each, group: `g:${entries[0].id}` }));
const before = (...ids) => new Map(ids.map((id) => [id, A]));

/** The result as plain values: the muted ids with their topics, and the waiting ids. */
function decide(entries, { before: previous = new Map(), settle = false } = {}) {
  const { muted, waiting } = decideMutes(entries, { before: previous, settle });
  return {
    muted: Object.fromEntries([...muted].map(([id, tag]) => [id, tag.topicId])),
    waiting: [...waiting].sort(),
  };
}
const result = (muted = {}, waiting = []) => ({ muted, waiting });

const EVERYWHERE = [
  match('above', { place: 'above' }),
  match('screen', { place: 'onScreen' }),
  match('selected', { place: 'onScreen', selected: true }),
  match('below'),
];

test('when settling, every matching post is muted, the selected one too', () => {
  assert.deepEqual(
    decide([...EVERYWHERE, entry('plain')], { settle: true }),
    result({ above: 'a', screen: 'a', selected: 'a', below: 'a' })
  );
});

test('without settling, a new match is muted only if it is below the screen', () => {
  assert.deepEqual(
    decide([...EVERYWHERE, entry('plain', { place: 'onScreen' })]),
    result({ below: 'a' }, ['above', 'screen', 'selected'])
  );
});

test('a new match that is selected waits, even below the screen', () => {
  assert.deepEqual(decide([match('p', { selected: true })]), result({}, ['p']));
});

test('a post already muted stays muted wherever it is', () => {
  assert.deepEqual(
    decide(EVERYWHERE, { before: before('above', 'screen', 'selected', 'below') }),
    result({ above: 'a', screen: 'a', selected: 'a', below: 'a' })
  );
});

test('a post that no longer matches, or became exempt, is shown at once', () => {
  const entries = [entry('gone'), match('own', { exempt: true })];
  for (const settle of [false, true]) {
    assert.deepEqual(decide(entries, { before: before('gone', 'own'), settle }), result());
  }
});

test('a muted post is given its new tag', () => {
  const entries = [match('p', { tags: [B], place: 'onScreen' })];
  assert.deepEqual(decide(entries, { before: before('p') }), result({ p: 'b' }));
});

test('a post in two muted topics gives the first tag', () => {
  const { muted } = decideMutes([match('p', { tags: [B, A] })], {
    before: new Map(),
    settle: true,
  });
  assert.equal(muted.get('p'), B);
});

test('an exempt post is never muted', () => {
  assert.deepEqual(decide([match('p', { exempt: true })], { settle: true }), result());
  assert.deepEqual(decide([match('p', { exempt: true, place: 'onScreen' })]), result());
});

test('a group is muted whole, with the tag of its first post, when that one matches', () => {
  const entries = group(match('root'), entry('parent'), match('reply', { tags: [B] }));
  assert.deepEqual(
    decide(entries, { settle: true }),
    result({ root: 'a', parent: 'a', reply: 'a' })
  );
});

test('a group whose first post matches is muted whole inside an unrolled thread too', () => {
  const entries = group(match('root', { unrolled: true }), entry('reply', { unrolled: true }));
  assert.deepEqual(decide(entries, { settle: true }), result({ root: 'a', reply: 'a' }));
});

test('a group with an exempt post is not muted at all', () => {
  for (const entries of [
    group(match('root'), entry('parent'), entry('reply', { exempt: true })),
    group(entry('root'), match('parent'), entry('reply', { exempt: true })),
    group(match('root', { exempt: true }), match('reply')),
  ]) {
    assert.deepEqual(decide(entries, { settle: true }), result());
    assert.deepEqual(
      decide(entries, { before: before('root', 'parent', 'reply'), settle: false }),
      result()
    );
  }
});

test('when only a later post of a group matches, only that one is muted', () => {
  const entries = group(
    entry('root', { place: 'onScreen' }),
    match('parent', { tags: [B] }),
    entry('reply')
  );
  assert.deepEqual(decide(entries), result({ parent: 'b' }));
});

test('a later post that matches inside an unrolled thread is left alone', () => {
  const entries = group(
    entry('root', { unrolled: true }),
    match('reply', { unrolled: true, place: 'onScreen' })
  );
  assert.deepEqual(decide(entries, { settle: true }), result());
  assert.deepEqual(decide(entries, { before: before('reply') }), result());
});

test('a group waits as a whole if any of its posts is on screen or above', () => {
  for (const place of ['above', 'onScreen']) {
    const entries = group(match('root'), entry('parent', { place }), entry('reply'));
    assert.deepEqual(decide(entries), result({}, ['parent', 'reply', 'root']));
  }
  assert.deepEqual(decide(group(match('root'), entry('reply'))), result({ root: 'a', reply: 'a' }));
});

test('posts of a group already muted stay so, and the rest wait by the whole group', () => {
  const onScreen = group(match('root', { place: 'onScreen' }), entry('reply'));
  assert.deepEqual(decide(onScreen, { before: before('root') }), result({ root: 'a' }, ['reply']));
  const below = group(match('root'), entry('reply'));
  assert.deepEqual(decide(below, { before: before('root') }), result({ root: 'a', reply: 'a' }));
});

test('entries next to each other without a group are decided one by one', () => {
  assert.deepEqual(
    decide([match('one', { place: 'onScreen' }), entry('two'), match('three')]),
    result({ three: 'a' }, ['one'])
  );
});

test('two groups next to each other are decided apart', () => {
  const entries = [
    ...group(match('root'), entry('reply')),
    ...group(entry('other'), entry('answer')),
  ];
  assert.deepEqual(decide(entries, { settle: true }), result({ root: 'a', reply: 'a' }));
});

test('a new match waits if any entry with its id is on screen or above', () => {
  const places = [
    [match('p'), match('p', { place: 'onScreen' })],
    [match('p', { place: 'above' }), match('p')],
  ];
  for (const entries of places) assert.deepEqual(decide(entries), result({}, ['p']));
});

test('a group waits when one of its posts waits elsewhere in the feed', () => {
  const entries = [
    ...group(match('root'), entry('reply')),
    ...group(match('second'), entry('root')),
    match('second', { place: 'onScreen' }),
  ];
  assert.deepEqual(decide(entries), result({}, ['reply', 'root', 'second']));
});

test('an id that is exempt in one place is muted in none', () => {
  const entries = [match('p'), ...group(match('root'), match('p', { exempt: true }))];
  assert.deepEqual(decide(entries, { settle: true }), result());
});

test('the arguments are left as they were', () => {
  const entries = [
    ...group(match('root', { tags: [B, A], place: 'onScreen' }), entry('reply')),
    match('p'),
  ];
  const previous = before('root', 'gone');
  const copies = structuredClone({ entries, previous });
  decideMutes(entries, { before: previous, settle: false });
  assert.deepEqual({ entries, previous }, copies);
});

test('a new match waits if a copy that does not match is on screen or above', () => {
  for (const place of ['above', 'onScreen']) {
    const entries = [entry('r', { place }), ...group(match('root'), entry('r'))];
    assert.deepEqual(decide(entries), result({}, ['r', 'root']));
  }
});

test('a new match waits if its copy left alone in an unrolled thread is on screen', () => {
  const entries = [
    ...group(entry('root', { unrolled: true }), match('r', { unrolled: true, place: 'onScreen' })),
    match('r'),
  ];
  assert.deepEqual(decide(entries), result({}, ['r']));
});

test('deciding again with the last result changes nothing', () => {
  const entries = [
    entry('copy', { place: 'onScreen' }),
    ...group(match('root'), entry('copy')),
    ...group(match('partly', { place: 'onScreen' }), entry('rest')),
    ...group(entry('head'), match('later', { tags: [B] })),
    match('later', { tags: [A] }),
    match('low'),
  ];
  for (const settle of [false, true]) {
    const first = decideMutes(entries, { before: before('partly'), settle });
    const second = decideMutes(entries, { before: first.muted, settle });
    assert.deepEqual(second, first);
  }
});

/** The same for a mute the reader has just asked for, with the ids that go by its topic. */
function decideFor(topicIds, entries, previous = new Map()) {
  const { muted, waiting, settled } = decideMutes(entries, {
    before: previous,
    settle: false,
    settleTopicIds: new Set(topicIds),
  });
  return {
    muted: Object.fromEntries([...muted].map(([id, tag]) => [id, tag.topicId])),
    waiting: [...waiting].sort(),
    settled: Object.fromEntries([...settled].map(([id, ids]) => [id, [...ids].sort()])),
  };
}

test('settling one topic takes its posts wherever they are, and leaves the others waiting', () => {
  const entries = [
    ...EVERYWHERE,
    match('other', { tags: [B], place: 'onScreen' }),
    // Named after another topic, which didn't take it
    match('both', { tags: [B, A], place: 'onScreen' }),
  ];
  assert.deepEqual(decideFor(['a'], entries), {
    muted: { above: 'a', screen: 'a', selected: 'a', below: 'a', both: 'b' },
    waiting: ['other'],
    settled: { a: ['above', 'below', 'both', 'screen', 'selected'] },
  });
});

test('settling a topic none of the posts are in is told apart from one that has some', () => {
  const entries = [match('p', { place: 'onScreen' })];
  assert.deepEqual(decideFor(['b'], entries), { muted: {}, waiting: ['p'], settled: {} });
  assert.deepEqual(decideFor(['a', 'b'], entries).settled, { a: ['p'] });
});

test('a post whose topic settles goes from a group that waits, too', () => {
  const entries = [
    ...group(match('root', { tags: [B], place: 'onScreen' }), entry('reply')),
    match('reply', { place: 'onScreen' }),
  ];
  const { muted, waiting } = decideFor(['a'], entries);
  assert.deepEqual({ muted, waiting }, result({ reply: 'b' }, ['root']));
});
