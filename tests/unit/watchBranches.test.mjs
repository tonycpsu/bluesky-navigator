import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_BRANCHES,
  cleanBranches,
  isBranchOn,
  mergeBranches,
  ownSetting,
  setBranch,
} from '../../src/watch/branches.js';

const T0 = '2026-12-30T10:00:00.000Z';
const T1 = '2026-12-30T11:00:00.000Z';
const T2 = '2026-12-30T12:00:00.000Z';

const on = (at = T0) => ({ on: true, at });
const off = (at = T0) => ({ on: false, at });

test('every branch is on without settings', () => {
  assert.equal(isBranchOn({}, ['a', 'b'], 'c'), true);
  assert.equal(isBranchOn({ branches: {} }, []), true);
  assert.equal(isBranchOn(undefined, undefined), true);
});

test('the nearest setting decides, however deep', () => {
  const record = { branches: { a: off(), c: on() } };
  assert.equal(isBranchOn(record, ['a']), false);
  assert.equal(isBranchOn(record, ['a', 'b']), false);
  assert.equal(isBranchOn(record, ['a', 'b', 'c']), true);
  assert.equal(isBranchOn(record, ['a', 'b', 'c', 'd']), true);
  assert.equal(isBranchOn(record, ['x']), true);
});

test("with an rkey, the reply's own setting comes first", () => {
  const record = { branches: { a: off(), b: on() } };
  assert.equal(isBranchOn(record, ['a'], 'b'), true);
  assert.equal(isBranchOn(record, [], 'a'), false);
  // The reply itself isn't below itself
  assert.equal(isBranchOn(record, []), true);
});

test('a gap in the path leaves the decision to the nearest known reply', () => {
  assert.equal(isBranchOn({ branches: { a: off() } }, ['a', 'd']), false);
  assert.equal(isBranchOn({ branches: { lost: off() } }, ['a', 'd']), true);
});

test('unusable settings and inherited names are ignored', () => {
  const record = { branches: { a: { on: 'no' }, b: null } };
  assert.equal(isBranchOn(record, ['a', 'b']), true);
  assert.equal(isBranchOn({ branches: {} }, ['constructor']), true);
});

test('setBranch adds and replaces, always with a later time', () => {
  const first = setBranch({ postId: 'p' }, 'a', false, T1);
  assert.deepEqual(first, { postId: 'p', branches: { a: off(T1) }, updatedAt: T1 });
  const again = setBranch(first, 'a', true, T1);
  assert.equal(again.branches.a.on, true);
  assert.ok(again.branches.a.at > T1);
  assert.deepEqual(first.branches, { a: off(T1) });
});

test('setBranch keeps the latest settings, up to the limit', () => {
  const branches = Object.fromEntries(
    Array.from({ length: MAX_BRANCHES }, (_, i) => [
      `r${i}`,
      off(new Date(Date.parse(T0) + i).toISOString()),
    ])
  );
  const next = setBranch({ branches }, 'new', false, T1).branches;
  assert.equal(Object.keys(next).length, MAX_BRANCHES);
  assert.equal(next.r0, undefined);
  assert.deepEqual(next.new, off(T1));
});

test('the setting just made is kept when the others are dated later', () => {
  const branches = Object.fromEntries(
    Array.from({ length: MAX_BRANCHES }, (_, i) => [`r${i}`, off(T2)])
  );
  const next = setBranch({ branches }, 'new', false, T1).branches;
  assert.equal(next.new.on, false);
  assert.equal(Object.keys(next).length, MAX_BRANCHES);
});

test('a merge takes the later setting of each reply, in either order', () => {
  const a = { branches: { x: off(T1), y: on(T0) } };
  const b = { branches: { x: on(T0), y: off(T2), z: off(T0) } };
  const merged = { x: off(T1), y: off(T2), z: off(T0) };
  assert.deepEqual(mergeBranches([a, b]), merged);
  assert.deepEqual(mergeBranches([b, a]), merged);
});

test('a merge of settings made at the same time leaves the branch on', () => {
  const a = { branches: { x: off(T1) } };
  const b = { branches: { x: on(T1) } };
  assert.deepEqual(mergeBranches([a, b]), { x: on(T1) });
  assert.deepEqual(mergeBranches([b, a]), { x: on(T1) });
});

test('a copy without settings changes none', () => {
  const a = { branches: { x: off(T1) } };
  assert.deepEqual(mergeBranches([a, {}]), a.branches);
  assert.deepEqual(mergeBranches([{}, a]), a.branches);
  assert.equal(mergeBranches([{}, {}]), undefined);
});

test('a merge keeps to the limit, in either order', () => {
  const copy = (prefix) => ({
    branches: Object.fromEntries(
      Array.from({ length: MAX_BRANCHES }, (_, i) => [
        `${prefix}${i}`,
        off(new Date(Date.parse(T0) + (i % 7)).toISOString()),
      ])
    ),
  });
  const ab = mergeBranches([copy('a'), copy('b')]);
  assert.equal(Object.keys(ab).length, MAX_BRANCHES);
  assert.deepEqual(mergeBranches([copy('b'), copy('a')]), ab);
});

test('cleanBranches keeps what is valid', () => {
  assert.deepEqual(
    cleanBranches({
      a: { on: false, at: '2026-12-30T10:00:00Z', more: 1 },
      b: { on: 'yes', at: T0 },
      c: { on: true, at: 'soon' },
      'not a key': on(),
      d: null,
    }),
    { a: off(T0) }
  );
  for (const value of [undefined, null, 'x', [], {}, [off()]]) {
    assert.equal(cleanBranches(value), undefined);
  }
});

test('a setting of null is none of its own, and wins merges by its time', () => {
  const none = (at) => ({ on: null, at });
  assert.equal(isBranchOn({ branches: { a: off(), b: none(T1) } }, ['a'], 'b'), false);
  assert.equal(isBranchOn({ branches: { b: none(T1) } }, ['b']), true);
  assert.equal(ownSetting({ branches: { b: none(T1) } }, 'b'), null);
  assert.equal(ownSetting({}, 'b'), null);
  assert.equal(ownSetting({ branches: { b: off() } }, 'b'), false);
  const later = { branches: { x: none(T2) } };
  for (const other of [on(T1), off(T1)]) {
    const copy = { branches: { x: other } };
    assert.deepEqual(mergeBranches([copy, later]), later.branches);
    assert.deepEqual(mergeBranches([later, copy]), later.branches);
  }
  // At the same time the one that reports more wins
  for (const [winner, loser] of [
    [on(T1), none(T1)],
    [none(T1), off(T1)],
  ]) {
    const [a, b] = [{ branches: { x: winner } }, { branches: { x: loser } }];
    assert.deepEqual(mergeBranches([a, b]), a.branches);
    assert.deepEqual(mergeBranches([b, a]), a.branches);
  }
  assert.deepEqual(cleanBranches({ x: none(T0) }), { x: none(T0) });
});

test('settings from before a time are left out of a merge', () => {
  const a = { branches: { x: off(T0), y: off(T1) } };
  assert.deepEqual(mergeBranches([a, {}], T1), { y: off(T1) });
  assert.equal(mergeBranches([a], T2), undefined);
});

test('a setting is never dated before its watch began, or merges would drop it', () => {
  // Watched on a device whose clock is ahead
  assert.equal(setBranch({ watchedAt: T2 }, 'a', false, T1).branches.a.at, T2);
});
