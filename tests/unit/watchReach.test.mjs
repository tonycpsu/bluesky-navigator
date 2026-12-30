// How deep a watch goes: which replies are within its depth, and how that goes together with the
// branches turned off, in checks, merges, remote rows and the service.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_DEPTH,
  MAX_DEPTH,
  coversRepliesTo,
  depthOf,
  isReported,
  mergeDepth,
  renewDepth,
  replyLevelOf,
  reportedSince,
  setDepth,
  withoutUnreported,
} from '../../src/watch/reach.js';
import { MAX_BRANCHES, setBranch } from '../../src/watch/branches.js';
import {
  applyCheck,
  changedIds,
  createWatch,
  dismissEntries,
  markWatchSeen,
  mergeWatch,
  removeWatch,
  restoreWatch,
  setWatchKinds,
} from '../../src/watch/watchRecords.js';
import { parseWatchRows } from '../../src/watch/watchRemote.js';
import { learnPost, learnThread, pathBelow } from '../../src/watch/replyPaths.js';
import { collectReplies } from '../../src/watch/replyTree.js';
import { WatchService } from '../../src/watch/WatchService.js';

const NOW_MS = Date.parse('2026-11-27T12:00:00.000Z');
const MINUTE = 60_000;
/** The time some minutes from now. */
const at = (minutes) => new Date(NOW_MS + minutes * MINUTE).toISOString();
const INFO = {
  postId: 'post1',
  url: '/profile/alice.test/post/post1',
  authorDid: 'did:plc:alice',
  authorHandle: 'alice.test',
  snippet: '',
};
const deep = (depth, minutes = 0) => ({ depth, depthAt: at(minutes) });

test('a depth counts only with a valid number and time', () => {
  assert.deepEqual(depthOf(deep(2)), { depth: 2, at: at(0) });
  assert.deepEqual([DEFAULT_DEPTH, MAX_DEPTH], [1, 3]);
  for (const depth of [0, 4, 1.5, '2', null, undefined]) assert.equal(depthOf(deep(depth)), null);
  for (const depthAt of ['x', 5, null, undefined]) {
    assert.equal(depthOf({ depth: 1, depthAt }), null);
  }
  assert.equal(depthOf(undefined), null);
});

test('replies to the author going on are at level 1, others a level further down', () => {
  assert.equal(replyLevelOf(1, true), 1);
  assert.equal(replyLevelOf(1, false), 2);
  // The author answering someone is no continuation
  assert.equal(replyLevelOf(2, true), 3);
});

test('a reply is reported within the depth and in a branch that is on', () => {
  assert.equal(isReported(deep(1), { path: [], level: 1 }), true);
  assert.equal(isReported(deep(1), { path: ['a'], level: 2 }), false);
  assert.equal(isReported(deep(2), { path: ['a'], level: 2 }), true);
  // Before a check has added its level it shows
  assert.equal(isReported(deep(1), { path: ['a'] }), true);
  assert.equal(isReported({}, { path: ['a', 'b', 'c', 'd'], level: 5 }), true);
  const off = { ...deep(3), branches: { a: { on: false, at: at(0) } } };
  assert.equal(isReported(off, { path: ['a'], level: 2 }), false);
  assert.equal(isReported(off, { path: ['b'], level: 2 }), true);
});

test('a reply is covered if replies to it are surely within the depth', () => {
  assert.equal(coversRepliesTo(deep(1), 1), true);
  assert.equal(coversRepliesTo(deep(1), 2), false);
  assert.equal(coversRepliesTo(deep(3), 3), true);
  assert.equal(coversRepliesTo(deep(3), undefined), false);
  assert.equal(coversRepliesTo({}, undefined), true);
  assert.equal(coversRepliesTo({}, 9), true);
});

test('since when: the later of the branch and the depth, which tells nothing of level 1', () => {
  const branches = { a: { on: true, at: at(-10) } };
  const since = (record, place) => reportedSince(record, { path: ['a'], ...place });
  assert.equal(since({ ...deep(2, -5), branches }, { level: 2 }), Date.parse(at(-5)));
  assert.equal(since({ ...deep(2, -15), branches }, { level: 2 }), Date.parse(at(-10)));
  assert.equal(since(deep(2, -5), { level: 2 }), Date.parse(at(-5)));
  assert.equal(since({ ...deep(2, -5), branches }, { level: 1 }), Date.parse(at(-10)));
  assert.equal(since(deep(2, -5), { level: 1 }), null);
  assert.equal(since(deep(2, -5), { level: 3 }), null);
  assert.equal(since({}, { level: 2 }), null);
  // At the limit the setting it was skipped for may be gone, so the depth alone doesn't tell
  const many = Array.from({ length: MAX_BRANCHES }, (_, i) => [`x${i}`, { on: false, at: at(0) }]);
  const full = { ...deep(2, -5), branches: Object.fromEntries(many) };
  assert.equal(since(full, { level: 2 }), null);
});

test('setDepth is always later than before, and not from before the watch', () => {
  assert.deepEqual(setDepth({}, 2, at(0)), { ...deep(2), updatedAt: at(0) });
  const again = setDepth(deep(2, 5), 1, at(0));
  assert.equal(again.depth, 1);
  assert.equal(Date.parse(again.depthAt), Date.parse(at(5)) + 1);
  assert.equal(setDepth({ watchedAt: at(9) }, 1, at(0)).depthAt, at(9));
});

test('the depth set last wins a merge, and a copy without one never does', () => {
  const both = (a, b, since) => {
    const merged = mergeDepth([a, b], since);
    assert.deepEqual(mergeDepth([b, a], since), merged);
    return merged;
  };
  assert.deepEqual(both(deep(1, 1), deep(3, 0)), deep(1, 1));
  // At the same time the one that reports more
  assert.deepEqual(both(deep(1), deep(3)), deep(3));
  assert.deepEqual(both({ updatedAt: at(9) }, deep(1)), deep(1));
  assert.deepEqual(both({ depth: 9, depthAt: at(9) }, deep(1)), deep(1));
  assert.deepEqual(both({}, {}), {});
  // Of a watch stopped before this one began
  assert.deepEqual(both(deep(1, -1), {}, at(0)), {});
  assert.deepEqual(renewDepth(deep(2, -1), at(0)), deep(2, 0));
  assert.deepEqual(renewDepth(deep(2, 1), at(0)), deep(2, 1));
  assert.deepEqual(renewDepth({}, at(0)), {});
});

test('withoutUnreported hides what is off or too deep', () => {
  const entry = (rkey, level, path = []) => ({ rkey, path, ...(level && { level }) });
  const unseen = [entry('a', 1), entry('b', 2, ['a']), entry('c', 3, ['a', 'b']), entry('d')];
  const shown = (record) => withoutUnreported({ ...record, unseen }).unseen.map((e) => e.rkey);
  assert.deepEqual(shown(deep(1)), ['a', 'd']);
  assert.deepEqual(shown(deep(2)), ['a', 'b', 'd']);
  assert.deepEqual(shown({ branches: { b: { on: false, at: at(0) } } }), ['a', 'b', 'd']);
  const all = { unseen };
  assert.equal(withoutUnreported(all), all);
  const placeIn = () => ({ path: [], level: 2 });
  assert.deepEqual(withoutUnreported({ ...deep(1), unseen }, placeIn).unseen, []);
});

// The thread below: alice's post goes on in x and y; bob answers x, and so on.
//   post1 > x (alice) > y (alice) > d (bob)
//                     > b (bob) > a (alice) > c (carol)
//         > e (carol)
const PARENTS = { x: 'post1', y: 'x', d: 'y', b: 'x', a: 'b', c: 'a', e: 'post1' };
const BY = { post1: 'alice', x: 'alice', y: 'alice', d: 'bob', b: 'bob', a: 'alice' };
const LEVELS = { x: 1, y: 1, d: 1, b: 1, a: 2, c: 3, e: 1 };
const REPLY_LEVELS = { x: 1, y: 1, d: 2, b: 2, a: 3, c: 4, e: 2 };
const TIMES = { x: -9, y: -8, d: -7, b: -6, a: -5, c: -4, e: -3 };

let threads = 0;
/** The thread under names no other test has used, as what is learned stays. */
function makeThread() {
  const n = threads++;
  const by = (name) => BY[name] ?? 'carol';
  const id = (name) => `${name}n${n}`;
  const uri = (name) => `at://did:plc:${by(name)}/app.bsky.feed.post/${id(name)}`;
  const post = (name) => ({
    uri: uri(name),
    author: { did: `did:plc:${by(name)}`, handle: `${by(name)}.test` },
    record: {
      text: name,
      ...(PARENTS[name] && {
        reply: { parent: { uri: uri(PARENTS[name]) }, root: { uri: uri('post1') } },
      }),
    },
    indexedAt: at(TIMES[name] ?? -60),
  });
  const node = (name) => ({
    post: post(name),
    replies: Object.keys(PARENTS)
      .filter((child) => PARENTS[child] === name)
      .map(node),
  });
  const thread = node('post1');
  return { id, uri, post, thread, replies: collectReplies(thread) };
}

/** Copies of entries as versions without depths stored them. */
const withoutLevels = (entries) =>
  entries.map((r) => {
    const entry = { ...r };
    delete entry.level;
    return entry;
  });

test('collectReplies counts the levels, with the author going on as the watched post', () => {
  const { replies } = makeThread();
  assert.deepEqual(Object.fromEntries(replies.map((r) => [r.text, r.level])), LEVELS);
});

test('pathBelow has the levels where nothing is missing, by the authors on the way', () => {
  const t = makeThread();
  learnPost(t.post('c'));
  const gap = pathBelow(t.uri('c'), t.id('post1'));
  assert.equal(gap.isComplete, false);
  assert.deepEqual([gap.level, gap.replyLevel], [undefined, undefined]);
  learnThread(t.thread);
  for (const [name, level] of Object.entries(LEVELS)) {
    const place = pathBelow(t.uri(name), t.id('post1'));
    assert.deepEqual([place.level, place.replyLevel], [level, REPLY_LEVELS[name]], name);
    // Also by its rkey alone
    assert.deepEqual(pathBelow(t.id(name), t.id('post1')), place);
  }
  // Below another watched post, whose author is another
  assert.equal(pathBelow(t.uri('c'), t.id('b')).level, 2);
});

// ----- checks and merges -----

const reply = (name, path, level, minutes, more = {}) => ({
  uri: `at://did:plc:bob/app.bsky.feed.post/${name}`,
  rkey: name,
  authorDid: 'did:plc:bob',
  authorHandle: 'bob.test',
  text: name,
  indexedAt: at(minutes),
  path,
  level,
  ...more,
});
const watch = (more = {}) => ({ ...createWatch(INFO, at(-600)), baselined: true, ...more });
const check = (record, replies, minutes = 0) =>
  applyCheck(record, replies, { nowIso: at(minutes), selfDid: 'did:plc:me' });
const listed = (record) => (record.unseen || []).map((r) => r.rkey).sort();
const skipped = (record) => (record.skipped || []).map((r) => r.uri.split('/').pop()).sort();
/** Merge both ways: the result must not depend on the order. */
function merge(a, b) {
  const merged = mergeWatch(a, b);
  assert.deepEqual(changedIds({ x: merged }, { x: mergeWatch(b, a) }), new Set());
  return merged;
}

test('createWatch keeps the depth it is given, and has none otherwise', () => {
  assert.equal('depth' in createWatch(INFO, at(0)), false);
  const { depth, depthAt } = createWatch(INFO, at(0), undefined, 1);
  assert.deepEqual({ depth, depthAt }, deep(1));
});

test('a check only notes what is too deep, and never reports it later', () => {
  const replies = [reply('a', [], 1, -9), reply('b', ['a'], 2, -8), reply('c', ['a', 'b'], 3, -7)];
  const first = check(watch(deep(1, -600)), replies);
  assert.deepEqual(listed({ unseen: first.newReplies }), ['a']);
  assert.deepEqual([listed(first.record), skipped(first.record)], [['a'], ['b', 'c']]);
  const deeper = setDepth(first.record, 3, at(1));
  const later = check(deeper, [...replies, reply('d', ['a'], 2, 2)], 3);
  assert.deepEqual(listed({ unseen: later.newReplies }), ['d']);
  assert.deepEqual(skipped(later.record), ['b', 'c']);
});

test('one that came after the depth was made more, but was skipped elsewhere, is reported', () => {
  const x = reply('x', ['a'], 2, -5);
  const old = watch(deep(1, -600));
  const deeper = setDepth(old, 2, at(-10));
  const behind = check(old, [x]).record;
  const row = merge(deeper, behind);
  assert.deepEqual([listed(row), skipped(row)], [[], ['x']]);
  assert.deepEqual(listed(check(row, [x]).record), ['x']);
  // Not if it came before
  const lateChange = merge(setDepth(old, 2, at(-1)), behind);
  assert.deepEqual(listed(check(lateChange, [x]).record), []);
  // Dismissed by the device that had heard, it stays gone
  const dismissed = dismissEntries(check(deeper, [x]).record, new Set([`reply:${x.uri}`]), at(0));
  assert.deepEqual(listed(check(merge(dismissed, behind), [x]).record), []);
});

test('branches and depth both have to let a reply through', () => {
  const x = reply('x', ['a', 'b'], 3, -5);
  const on = { b: { on: true, at: at(-9) } };
  assert.deepEqual(skipped(check(watch({ ...deep(2, -600), branches: on }), [x]).record), ['x']);
  const off = check(watch({ ...deep(3, -600), branches: { b: { on: false, at: at(-9) } } }), [x]);
  assert.deepEqual(skipped(off.record), ['x']);
  // On again after it came
  const again = setBranch(off.record, 'b', true, at(0));
  assert.deepEqual(check(again, [x], 1).newReplies, []);
});

test('a check adds a missing level once, and leaves one that differs', () => {
  const x = reply('x', ['a'], 2, -5);
  const { record } = check(watch({ known: [x.uri], unseen: withoutLevels([x]) }), [x]);
  assert.deepEqual(record.unseen, [x]);
  assert.equal(record.updatedAt, at(0));
  assert.equal(check(record, [x], 5).record.updatedAt, at(0));
  // Correcting it could go back and forth with another copy
  const other = { ...record, unseen: [{ ...x, level: 1 }] };
  const checked = check(other, [x], 5).record;
  assert.deepEqual([checked.unseen, checked.updatedAt], [other.unseen, at(0)]);
});

test('of two copies of an entry one without a level never wins', () => {
  const x = reply('x', ['a'], 2, -5);
  const [bare] = withoutLevels([{ ...x, readAt: at(0) }]);
  const lists = (entry) => watch({ known: [x.uri], unseen: [entry] });
  assert.deepEqual(merge(lists(x), lists(bare)).unseen, [{ ...x, readAt: at(0) }]);
  // Which of two only matters in that it is always the same: the one that shows more
  assert.equal(merge(lists(x), lists({ ...x, level: 3 })).unseen[0].level, 2);
});

test('"Mark seen" leaves what is too deep, and the limit drops it first', () => {
  const unseen = [reply('a', [], 1, -9), reply('b', ['a'], 2, -8)];
  const record = watch({ ...deep(1, -600), known: unseen.map((r) => r.uri), unseen });
  assert.deepEqual(listed(markWatchSeen(record, at(0))), ['b']);
  const many = Array.from({ length: 200 }, (_, i) =>
    reply(`r${i}`, i < 5 ? [] : ['a'], i < 5 ? 1 : 2, -300 + i)
  );
  const full = watch({ ...deep(1, -600), known: many.map((r) => r.uri), unseen: many });
  const kept = listed(check(full, [reply('new', [], 1, 0)]).record);
  assert.ok(['r0', 'r4', 'new'].every((rkey) => kept.includes(rkey)));
  assert.ok(!kept.includes('r5'));
});

test('an older version that lists what is too deep and writes no depth changes neither', () => {
  const x = reply('x', ['a'], 2, -5);
  const mine = check(watch(deep(1, -600)), [x]).record;
  const theirs = check(watch(), withoutLevels([x])).record;
  const merged = merge(mine, { ...theirs, updatedAt: at(9) });
  assert.equal(merged.depth, 1);
  const checked = check(merged, [x], 10).record;
  assert.deepEqual(withoutUnreported(checked).unseen, []);
  assert.deepEqual(listed(checked), ['x']);
});

test('stopping, watching anew and Undo', () => {
  const old = watch(deep(3, -500));
  const stopped = removeWatch(old, at(-10));
  assert.equal('depth' in stopped, false);
  const renewed = createWatch(INFO, at(-5), undefined, 1);
  const older = createWatch(INFO, at(-5));
  for (const [next, depth] of [
    [renewed, 1],
    [older, undefined],
  ]) {
    for (const merged of [
      merge(merge(old, stopped), next),
      merge(merge(old, next), stopped),
      merge(merge(stopped, next), old),
    ]) {
      assert.equal(merged.depth, depth);
    }
  }
  const restored = restoreWatch(old, stopped, at(-10));
  for (const merged of [merge(stopped, restored), merge(merge(old, restored), stopped)]) {
    assert.deepEqual([merged.depth, merged.depthAt], [3, merged.watchedAt]);
  }
});

test('turning Replies off and on keeps the depth and reports nothing from meanwhile', () => {
  const x = reply('x', ['a'], 2, -5);
  const kinds = (replies) => ({ replies, reposts: false, quotes: true });
  const off = setWatchKinds(check(watch(deep(1, -600)), [x]).record, kinds(false), at(1));
  const on = setDepth(setWatchKinds(off, kinds(true), at(2)), 3, at(3));
  assert.deepEqual([skipped(off), off.depth], [[], 1]);
  assert.deepEqual(check(on, [x], 4).newReplies, []);
});

test('remote rows: a depth, its time and levels are kept only if valid', () => {
  const x = reply('x', [], 1, -5);
  const parse = (row) => parseWatchRows([{ ...watch(), ...row }]).post1;
  const row = parse({ depth: 2, depthAt: '2026-11-27T13:00:00+01:00', unseen: [x] });
  assert.deepEqual([row.depth, row.depthAt, row.unseen[0].level], [2, at(0), 1]);
  for (const bad of [{ depth: 4, depthAt: at(0) }, { depth: 2 }, { depthAt: at(0) }]) {
    const parsed = parse(bad);
    assert.deepEqual(['depth' in parsed, 'depthAt' in parsed], [false, false]);
  }
  for (const level of [0, -1, 1.5, '1', null]) {
    assert.equal('level' in parse({ unseen: [{ ...x, level }] }).unseen[0], false);
  }
  // What was pulled settles
  const local = watch({ ...deep(2), unseen: [x], known: [x.uri] });
  const pulled = parse(local);
  assert.deepEqual(changedIds({ x: pulled }, { x: merge(local, pulled) }), new Set());
});

// ----- the service -----

function setup(t, more = {}, { learn = true, records = {} } = {}) {
  if (learn) learnThread(t.thread);
  const postId = t.id('post1');
  const root = {
    ...createWatch({ ...INFO, postId }, at(-600)),
    baselined: true,
    known: t.replies.map((r) => r.uri),
    unseen: t.replies,
    ...more,
  };
  let stored = { [postId]: root, ...records };
  const store = { load: () => stored, save: (map) => (stored = map) };
  const checks = [];
  const toasts = [];
  let nowMs = NOW_MS;
  const service = new WatchService();
  service.init({
    store,
    api: {},
    enabled: true,
    selfDid: () => 'did:plc:me',
    showToasts: (list) => toasts.push(...list),
    now: () => nowMs++,
    createPoller: () => ({
      start() {},
      stop() {},
      checkNow: async (id) => checks.push(id),
    }),
  });
  const shown = () =>
    service
      .getWatch(postId)
      .unseen.map((r) => r.text)
      .sort();
  return { service, store, checks, toasts, postId, shown };
}

test('new watches have depth 1, also when watched for one kind or anew', () => {
  const t = setup(makeThread());
  const post = { ...INFO, postId: 'fresh' };
  t.service.watch(post);
  assert.equal(t.service.getDepth('fresh'), 1);
  t.service.setDepth('fresh', 3);
  t.service.unwatch('fresh');
  assert.equal(t.service.getDepth('fresh'), 1);
  t.service.setKind(post, 'replies', true);
  assert.equal(t.store.load().fresh.depth, 1);
  // From before: every level
  assert.equal(t.service.getDepth(t.postId), null);
});

test('setDepth hides and brings back, once per change', () => {
  const t = setup(makeThread());
  assert.deepEqual(t.shown(), ['a', 'b', 'c', 'd', 'e', 'x', 'y']);
  assert.equal(t.service.setDepth(t.postId, 1), true);
  assert.deepEqual(t.shown(), ['b', 'd', 'e', 'x', 'y']);
  assert.equal(t.service.unseenTotal(), 5);
  const { depthAt } = t.store.load()[t.postId];
  t.service.setDepth(t.postId, 1);
  assert.equal(t.store.load()[t.postId].depthAt, depthAt);
  t.service.setDepth(t.postId, 2);
  assert.deepEqual(t.shown(), ['a', 'b', 'd', 'e', 'x', 'y']);
  t.service.setDepth(t.postId, 3);
  assert.equal(t.service.unseenTotal(), 7);
  assert.equal(t.service.setDepth(t.postId, 4), false);
  assert.equal(t.service.setDepth('nothing', 1), false);
  // Every level was known, so nothing had to be asked for
  assert.deepEqual(t.checks, []);
});

test('entries from before have no level: known threads give it, else a check does', () => {
  const thread = makeThread();
  const known = setup(thread, { unseen: withoutLevels(thread.replies) });
  known.service.setDepth(known.postId, 1);
  assert.deepEqual(known.shown(), ['b', 'd', 'e', 'x', 'y']);
  assert.ok(known.store.load()[known.postId].unseen.every((r) => r.level));
  assert.deepEqual(known.checks, []);

  const other = makeThread();
  const unknown = setup(other, { unseen: withoutLevels(other.replies) }, { learn: false });
  unknown.service.setDepth(unknown.postId, 1);
  assert.equal(unknown.shown().length, 7);
  assert.deepEqual(unknown.checks, [unknown.postId]);
  unknown.service.handleResult(unknown.postId, { status: 'ok', replies: other.replies });
  assert.deepEqual(unknown.shown(), ['b', 'd', 'e', 'x', 'y']);
});

test('a bell is one for the branch only where replies to it are within the depth', () => {
  const thread = makeThread();
  const t = setup(thread);
  const covered = () =>
    Object.keys(PARENTS).filter((name) => t.service.branchFor(thread.uri(name)) !== null);
  assert.deepEqual(covered(), Object.keys(PARENTS));
  t.service.setDepth(t.postId, 1);
  // Only the posts with which the author goes on
  assert.deepEqual(covered(), ['x', 'y']);
  assert.equal(t.service.setBranch(thread.uri('b'), false).ok, false);
  t.service.setDepth(t.postId, 2);
  assert.deepEqual(covered(), ['x', 'y', 'd', 'b', 'e']);
  t.service.setDepth(t.postId, 3);
  assert.deepEqual(covered(), ['x', 'y', 'd', 'b', 'a', 'e']);
});

test('what only the list or a part of the thread tells is covered if surely within the depth', () => {
  const coveredIn = (t, thread) => (name) => t.service.branchFor(thread.uri(name)) !== null;
  const listing = makeThread();
  const isOn = coveredIn(setup(listing, deep(1), { learn: false }), listing);
  assert.deepEqual(['x', 'y', 'b', 'a'].map(isOn), [true, true, false, false]);

  // Listed by a version without levels: the path tells how deep it is at most
  const bare = makeThread();
  const unseen = withoutLevels(bare.replies);
  const covers = coveredIn(setup(bare, { ...deep(3), unseen }, { learn: false }), bare);
  assert.deepEqual(['e', 'b', 'a', 'x'].map(covers), [true, true, false, true]);

  // Only c's own record: its parent and the thread's first post, but nothing between
  const part = makeThread();
  const serviceWith = (more) => setup(part, { unseen: [], ...more }, { learn: false }).service;
  learnPost(part.post('c'));
  assert.equal(serviceWith(deep(3)).branchFor(part.uri('c')), null);
  assert.equal(serviceWith({}).branchFor(part.uri('c')).on, true);
});

test('the nearest watch that covers a reply decides, and one it is too deep for is left', () => {
  const thread = makeThread();
  const b = { ...createWatch({ ...INFO, postId: thread.id('b') }, at(-60)), baselined: true };
  const t = setup(thread, deep(3), { records: { [thread.id('b')]: { ...b, ...deep(1) } } });
  // Replies to a are at level 2 below b, and at 3 below the first post
  assert.equal(t.service.branchFor(thread.uri('a')).watchId, t.postId);
  t.service.setBranch(thread.uri('a'), false);
  assert.equal('branches' in t.store.load()[thread.id('b')], false);
});

test('new replies too deep give no toast, also if made too deep before the round ends', () => {
  const thread = makeThread();
  const t = setup(thread, { known: [], unseen: [], ...deep(2, -600) });
  t.service.handleResult(t.postId, { status: 'ok', replies: thread.replies });
  assert.deepEqual(t.shown(), ['a', 'b', 'd', 'e', 'x', 'y']);
  t.service.setDepth(t.postId, 1);
  t.service.handleRoundDone();
  assert.deepEqual(
    t.toasts.flatMap((toast) => toast.replyUris).sort(),
    ['b', 'd', 'e', 'x', 'y'].map(thread.uri).sort()
  );
});
