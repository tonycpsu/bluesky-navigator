import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTopicWatch,
  removeTopicWatch,
  isLiveTopic,
  isEnded,
  applyTopicFeed,
  applyFoundPosts,
  endTopic,
  isBusy,
  isDue,
  needsCheck,
  unreported,
  unseenPosts,
  listedPosts,
  markPostsSeen,
  markReported,
  mergeTopicWatch,
  mergeTopicMaps,
  pruneTopics,
  canAddTopic,
  sortTopics,
} from '../../src/topics/topicRecords.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-12-20T12:00:00.000Z');

const iso = (ms) => new Date(ms).toISOString();

function post(n, atMs, extra = {}) {
  return {
    uri: `at://did:plc:a/app.bsky.feed.post/p${n}`,
    authorDid: 'did:plc:a',
    authorHandle: 'a.test',
    authorName: 'A',
    authorAvatar: null,
    text: `post ${n}`,
    indexedAt: iso(atMs),
    likeCount: 0,
    ...extra,
  };
}

const trend = { topicId: 'abc123', name: 'Kerch Bridge attack', category: 'politics' };

/** A record watched at T0 with an empty first check. */
function watching(topicId = 'abc123') {
  return applyTopicFeed(createTopicWatch({ ...trend, topicId }, iso(T0)), [], T0);
}

/** A watched record with `count` new posts, indexed a minute apart from `atMs`. */
function withPosts(count, atMs = T0 + MIN, record = watching()) {
  const posts = Array.from({ length: count }, (_, i) => post(i, atMs + i));
  return applyTopicFeed(record, posts, atMs + MIN);
}

test('createTopicWatch starts a live, unchecked record', () => {
  const record = createTopicWatch(trend, iso(T0));
  assert.equal(record.topicId, 'abc123');
  assert.equal(record.name, 'Kerch Bridge attack');
  assert.equal(record.category, 'politics');
  assert.equal(record.watchedAt, iso(T0));
  assert.equal(record.baselined, false);
  assert.equal(isLiveTopic(record), true);
  assert.equal(isEnded(record), false);
});

test('removeTopicWatch leaves a tombstone without posts', () => {
  const removed = removeTopicWatch(withPosts(2), iso(T0 + HOUR));
  assert.equal(isLiveTopic(removed), false);
  assert.equal(removed.removedAt, iso(T0 + HOUR));
  assert.deepEqual(removed.posts, []);
  assert.deepEqual(removed.known, []);
});

test('the first check records earlier posts silently and keeps later ones as new', () => {
  const record = applyTopicFeed(
    createTopicWatch(trend, iso(T0)),
    [post(1, T0 - MIN), post(2, T0 + MIN)],
    T0 + 2 * MIN
  );
  assert.equal(record.baselined, true);
  assert.deepEqual(
    record.posts.map((p) => p.text),
    ['post 2']
  );
  assert.equal(record.known.length, 2);
  assert.equal(record.lastNewestAt, iso(T0 + MIN));
  assert.equal(record.lastCheckedAt, iso(T0 + 2 * MIN));
});

test('a late first check on a second device does not hide a post', () => {
  const unchecked = createTopicWatch(trend, iso(T0));
  const first = applyTopicFeed(unchecked, [], T0 + MIN);
  const late = applyTopicFeed(unchecked, [post(5, T0 + 5 * MIN)], T0 + 6 * MIN);
  const merged = mergeTopicWatch(first, late);
  assert.equal(unreported(applyTopicFeed(merged, [post(5, T0 + 5 * MIN)], T0 + HOUR)).length, 1);
});

test('only an unknown post indexed after watchedAt is added', () => {
  const record = applyTopicFeed(watching(), [post(1, T0 + MIN), post(2, T0 - MIN)], T0 + HOUR);
  assert.deepEqual(
    record.posts.map((p) => p.text),
    ['post 1']
  );
  assert.equal(record.known.length, 2);
  assert.equal(record.posts[0].seenAt, null);
  assert.equal(record.posts[0].reportedAt, null);
  assert.equal(record.posts[0].unfiltered, false);
});

test('a URI repeated within a check is added once, and checks do not mutate the record', () => {
  const before = watching();
  const record = applyTopicFeed(before, [post(1, T0 + MIN), post(1, T0 + MIN)], T0 + HOUR);
  assert.equal(record.posts.length, 1);
  assert.equal(record.known.length, 1);
  assert.equal(before.known.length, 0);
});

test('the 1,001st known post drops the oldest, which stays known by knownBefore', () => {
  const old = Array.from({ length: 1000 }, (_, i) => post(i, T0 + MIN + i));
  let record = applyTopicFeed(createTopicWatch(trend, iso(T0)), old, T0 + HOUR);
  assert.equal(record.knownBefore, null);
  record = applyTopicFeed(record, [post(1000, T0 + 2 * MIN)], T0 + HOUR);
  assert.equal(record.known.length, 1000);
  assert.equal(record.knownBefore, old[0].indexedAt);
  assert.ok(!record.known.some((k) => k.uri === old[0].uri));
  const posts = record.posts.length;
  record = applyTopicFeed(record, [old[0]], T0 + HOUR);
  assert.equal(record.posts.length, posts);
  assert.equal(record.known.length, 1000);
  assert.ok(!record.known.some((k) => k.uri === old[0].uri));
});

test('posts keeps the newest 200', () => {
  const record = withPosts(201);
  assert.equal(record.posts.length, 200);
  assert.ok(!record.posts.some((p) => p.text === 'post 0'));
});

test('isBusy is false at 9 posts in the last hour and true at 10', () => {
  assert.equal(isBusy(withPosts(9), T0 + 2 * MIN), false);
  assert.equal(isBusy(withPosts(10), T0 + 2 * MIN), true);
  assert.equal(isBusy(withPosts(10), T0 + 2 * HOUR), false);
});

test('isBusy counts posts that were recorded silently', () => {
  const posts = Array.from({ length: 10 }, (_, i) => post(i, T0 - MIN - i));
  const record = applyTopicFeed(createTopicWatch(trend, iso(T0)), posts, T0);
  assert.equal(isBusy(record, T0), true);
});

test('a topic that is not busy is due an hour after the watch started', () => {
  const record = withPosts(1);
  assert.equal(isDue(record, T0 + 59 * MIN), false);
  assert.equal(isDue(record, T0 + 60 * MIN), true);
});

test('a busy topic is due after three hours, or sooner to join a toast', () => {
  // Posts late enough to still be in the last hour at the times asked about
  const record = withPosts(10, T0 + 150 * MIN);
  assert.equal(isDue(record, T0 + 179 * MIN), false);
  assert.equal(isDue(record, T0 + 180 * MIN), true);
  assert.equal(isDue(record, T0 + 150 * MIN, 30 * MIN), true);
  assert.equal(isDue(record, T0 + 149 * MIN, 30 * MIN), false);
});

test('due timing counts from the last alert', () => {
  let record = markReported(withPosts(1), iso(T0 + 2 * HOUR));
  record = applyTopicFeed(record, [post(50, T0 + 2 * HOUR + MIN)], T0 + 2 * HOUR + MIN);
  assert.equal(isDue(record, T0 + 3 * HOUR - MIN), false);
  assert.equal(isDue(record, T0 + 3 * HOUR), true);
});

test('a topic with nothing unreported is not due', () => {
  assert.equal(isDue(watching(), T0 + 10 * HOUR), false);
});

test('a newest post over 24 hours old ends the topic and keeps its posts', () => {
  const record = withPosts(1);
  const newest = T0 + MIN;
  assert.equal(applyTopicFeed(record, [], newest + DAY).endedAt, null);
  const ended = applyTopicFeed(record, [post(0, newest)], newest + DAY + MIN);
  assert.equal(ended.endedAt, iso(newest + DAY + MIN));
  assert.equal(ended.posts.length, 1);
  assert.equal(isEnded(ended), true);
});

test('a fresh post resumes an ended topic', () => {
  const ended = applyTopicFeed(markReported(withPosts(1), iso(T0 + HOUR)), [], T0 + 2 * DAY);
  assert.equal(isEnded(ended), true);
  const resumed = applyTopicFeed(ended, [post(9, T0 + 2 * DAY)], T0 + 2 * DAY + MIN);
  assert.equal(resumed.endedAt, null);
  assert.equal(unreported(resumed).length, 1);
});

test('an ended topic resumes only on a post newer than its newest', () => {
  const newest = post(0, T0 + MIN);
  const ended = endTopic(withPosts(1), T0 + HOUR);
  const same = applyTopicFeed(ended, [newest, post(7, T0)], T0 + 2 * HOUR);
  assert.equal(same.endedAt, ended.endedAt);
  assert.equal(mergeTopicWatch(ended, same).endedAt, ended.endedAt);
  const newer = applyTopicFeed(same, [post(8, T0 + 2 * MIN)], T0 + 3 * HOUR);
  assert.equal(newer.endedAt, null);
  const stale = applyTopicFeed(same, [post(9, T0 + 2 * MIN)], T0 + 3 * DAY);
  assert.equal(stale.endedAt, ended.endedAt);
});

test('an empty feed keeps posts and ends only when lastNewestAt is over 24 h old', () => {
  const record = withPosts(2);
  const soon = applyTopicFeed(record, [], T0 + HOUR);
  assert.equal(soon.endedAt, null);
  assert.equal(soon.posts.length, 2);
  assert.equal(soon.lastNewestAt, record.lastNewestAt);
  assert.equal(isEnded(applyTopicFeed(record, [], T0 + 2 * DAY)), true);
});

test('a topic that never had a post ends 24 h after it was watched', () => {
  assert.equal(isEnded(applyTopicFeed(watching(), [], T0 + DAY)), false);
  const ended = applyTopicFeed(watching(), [], T0 + DAY + MIN);
  assert.equal(ended.endedAt, iso(T0 + DAY + MIN));
  assert.equal(ended.lastNewestAt, null);
  const first = createTopicWatch(trend, iso(T0));
  assert.equal(isEnded(applyTopicFeed(first, [], T0 + 2 * DAY)), true);
});

test('endTopic ends a topic whose feed is gone, once', () => {
  const ended = endTopic(withPosts(1), T0 + HOUR);
  assert.equal(ended.endedAt, iso(T0 + HOUR));
  assert.equal(ended.posts.length, 1);
  assert.equal(endTopic(ended, T0 + 2 * HOUR).endedAt, iso(T0 + HOUR));
});

test('needsCheck: active always, ended hourly for 7 days, then only when trending', () => {
  const none = new Set();
  assert.equal(needsCheck(watching(), T0, none), true);
  assert.equal(needsCheck(removeTopicWatch(watching(), iso(T0)), T0, none), false);
  const ended = endTopic(watching(), T0);
  assert.equal(needsCheck(ended, T0 + 59 * MIN, none), false);
  assert.equal(needsCheck(ended, T0 + HOUR, none), true);
  assert.equal(needsCheck(ended, T0 + 8 * DAY, none), false);
  assert.equal(needsCheck(ended, T0 + 8 * DAY, new Set(['abc123'])), true);
});

test('a post seen 25 h ago is listed only once the topic has ended', () => {
  const uri = post(0, T0).uri;
  const record = markPostsSeen(withPosts(2), [uri], iso(T0 + HOUR));
  assert.equal(listedPosts(record, T0 + 24 * HOUR).length, 2);
  assert.equal(listedPosts(record, T0 + 26 * HOUR).length, 1);
  assert.equal(listedPosts(endTopic(record, T0 + 2 * HOUR), T0 + 26 * HOUR).length, 2);
});

test('listedPosts puts unseen first, each newest first', () => {
  const record = markPostsSeen(withPosts(4), [post(3, T0).uri, post(1, T0).uri], iso(T0 + HOUR));
  assert.deepEqual(
    listedPosts(record, T0 + HOUR).map((p) => p.text),
    ['post 2', 'post 0', 'post 3', 'post 1']
  );
  assert.deepEqual(
    unseenPosts(record).map((p) => p.text),
    ['post 2', 'post 0']
  );
});

test('markPostsSeen and markReported take posts out of unreported', () => {
  let record = markPostsSeen(withPosts(2), [post(0, T0).uri], iso(T0 + HOUR));
  assert.equal(unreported(record).length, 1);
  record = markReported(record, iso(T0 + 2 * HOUR));
  assert.equal(unreported(record).length, 0);
  assert.equal(record.lastAlertAt, iso(T0 + 2 * HOUR));
  assert.equal(record.updatedAt, iso(T0 + 2 * HOUR));
});

test('markReported with uris marks only those posts', () => {
  const record = withPosts(2);
  const reported = markReported(record, iso(T0 + HOUR), { uris: [post(0, T0).uri] });
  assert.deepEqual(
    unreported(reported).map((p) => p.text),
    ['post 1']
  );
  assert.equal(reported.lastAlertAt, iso(T0 + HOUR));
});

test('markReported leaves a stopped topic unchanged', () => {
  const removed = removeTopicWatch(withPosts(1), iso(T0 + HOUR));
  assert.equal(markReported(removed, iso(T0 + 2 * HOUR)), removed);
});

test('unfiltered posts wait for a filtered check to be reportable', () => {
  let record = applyTopicFeed(watching(), [post(1, T0 + MIN, { unfiltered: true })], T0 + MIN);
  assert.equal(unreported(record).length, 0);
  assert.equal(isDue(record, T0 + 2 * HOUR), false);
  assert.equal(markReported(record, iso(T0 + HOUR)).posts[0].reportedAt, null);
  record = applyTopicFeed(record, [post(1, T0 + MIN)], T0 + HOUR);
  assert.equal(record.posts[0].unfiltered, false);
  assert.equal(unreported(record).length, 1);
  record = applyTopicFeed(record, [post(1, T0 + MIN, { unfiltered: true })], T0 + HOUR);
  assert.equal(record.posts[0].unfiltered, false);
});

test('a device without a login can report its unfiltered posts', () => {
  const options = { includeUnfiltered: true };
  const record = applyTopicFeed(watching(), [post(1, T0 + MIN, { unfiltered: true })], T0 + MIN);
  assert.equal(unreported(record, options).length, 1);
  assert.equal(isDue(record, T0 + 2 * HOUR, 0, options), true);
  const reported = markReported(record, iso(T0 + 2 * HOUR), options);
  assert.equal(unreported(reported, options).length, 0);
});

test('the listing helpers leave unfiltered posts out unless asked to include them', () => {
  const options = { includeUnfiltered: true };
  const hidden = applyTopicFeed(
    watching('hidden'),
    [post(1, T0 + HOUR, { unfiltered: true })],
    T0 + HOUR
  );
  assert.equal(unseenPosts(hidden).length, 0);
  assert.equal(unseenPosts(hidden, options).length, 1);
  assert.equal(listedPosts(hidden, T0 + HOUR).length, 0);
  assert.equal(listedPosts(hidden, T0 + HOUR, options).length, 1);
  const seen = markPostsSeen(hidden, [hidden.posts[0].uri], iso(T0 + HOUR));
  assert.equal(listedPosts(seen, T0 + HOUR).length, 0);
  assert.equal(listedPosts(seen, T0 + HOUR, options).length, 1);
  const shown = withPosts(1, T0 + MIN, watching('shown'));
  const ids = (list) => list.map((r) => r.topicId);
  assert.deepEqual(ids(sortTopics({ hidden, shown })), ['shown', 'hidden']);
  assert.deepEqual(ids(sortTopics({ hidden, shown }, options)), ['hidden', 'shown']);
});

test('merge keeps seenAt and reportedAt from either side, symmetrically', () => {
  const base = withPosts(3);
  const a = markPostsSeen(base, [post(0, T0).uri], iso(T0 + HOUR));
  const b = markReported(base, iso(T0 + 2 * HOUR));
  const merged = mergeTopicWatch(a, b);
  const first = merged.posts.find((p) => p.text === 'post 0');
  assert.equal(first.seenAt, iso(T0 + HOUR));
  assert.equal(first.reportedAt, iso(T0 + 2 * HOUR));
  assert.equal(merged.lastAlertAt, iso(T0 + 2 * HOUR));
  assert.deepEqual(merged, mergeTopicWatch(b, a));
  assert.deepEqual(mergeTopicWatch(merged, a), merged);
});

test('merge is symmetric when copies differ only in content', () => {
  const a = withPosts(1);
  const b = {
    ...a,
    name: 'Other name',
    posts: [{ ...a.posts[0], likeCount: 5, text: 'edited', unfiltered: true }],
  };
  const merged = mergeTopicWatch(a, b);
  assert.deepEqual(merged, mergeTopicWatch(b, a));
  assert.equal(merged.posts[0].likeCount, 5);
  assert.equal(merged.posts[0].unfiltered, false);
});

test('merge: the later lastNewestAt decides endedAt', () => {
  const base = withPosts(1);
  const ended = endTopic(base, T0 + 2 * HOUR);
  const resumed = applyTopicFeed(base, [post(9, T0 + 3 * HOUR)], T0 + 3 * HOUR);
  assert.equal(mergeTopicWatch(ended, resumed).endedAt, null);
  assert.equal(mergeTopicWatch(resumed, ended).endedAt, null);
  // With the same newest post, the copy that found it ended knows more
  assert.equal(mergeTopicWatch(base, ended).endedAt, ended.endedAt);
});

test('merge: a tombstone beats an older watch and loses to a newer one', () => {
  const older = withPosts(1);
  const removed = removeTopicWatch(older, iso(T0 + HOUR));
  assert.equal(isLiveTopic(mergeTopicWatch(older, removed)), false);
  assert.deepEqual(mergeTopicWatch(older, removed), mergeTopicWatch(removed, older));
  const newer = createTopicWatch(trend, iso(T0 + 2 * HOUR));
  const rewatched = { ...newer, clearedAt: removed.removedAt };
  assert.deepEqual(mergeTopicWatch(removed, newer), rewatched);
  assert.deepEqual(mergeTopicWatch(newer, removed), rewatched);
});

/** Every order and grouping of merging three copies. */
function allMerges(a, b, c) {
  const orders = [
    [a, b, c],
    [a, c, b],
    [b, a, c],
    [b, c, a],
    [c, a, b],
    [c, b, a],
  ];
  return orders.flatMap(([x, y, z]) => [
    mergeTopicWatch(mergeTopicWatch(x, y), z),
    mergeTopicWatch(x, mergeTopicWatch(y, z)),
  ]);
}

for (const [label, stale] of [
  ['unreported posts', (w1) => w1],
  ['an end', (w1) => endTopic(w1, T0 + 2 * HOUR)],
  ['a last alert', (w1) => markReported(w1, iso(T0 + HOUR))],
]) {
  test(`merge: a stale copy with ${label} does not come back after stop and rewatch`, () => {
    const w1 = stale(withPosts(2));
    const tomb = removeTopicWatch(w1, iso(T0 + 2 * HOUR));
    const fresh = createTopicWatch(trend, iso(T0 + 3 * HOUR));
    // A rewatch is made over the tombstone, so it carries the removal
    const w2 = mergeTopicWatch(tomb, fresh);
    assert.deepEqual(w2, { ...fresh, clearedAt: iso(T0 + 2 * HOUR) });
    assert.equal(w2.removedAt, null);
    for (const merged of allMerges(w1, tomb, w2)) assert.deepEqual(merged, w2);
    assert.deepEqual(mergeTopicWatch(w1, w2), w2);
    assert.deepEqual(mergeTopicWatch(w2, w1), w2);
  });
}

test('merge: two watches made after a removal still union and remember it', () => {
  const tomb = removeTopicWatch(withPosts(1), iso(T0 + HOUR));
  const at = T0 + 2 * HOUR;
  const one = withPosts(1, at + MIN, applyTopicFeed(createTopicWatch(trend, iso(at)), [], at));
  const other = applyTopicFeed(createTopicWatch(trend, iso(at)), [post(7, at + MIN)], at + MIN);
  for (const merged of allMerges(tomb, one, other)) {
    assert.equal(merged.clearedAt, iso(T0 + HOUR));
    assert.equal(merged.removedAt, null);
    assert.equal(merged.posts.length, 2);
  }
});

test('merge: a later removal of a rewatch leaves a tombstone', () => {
  const w1 = withPosts(1);
  const tomb = removeTopicWatch(w1, iso(T0 + HOUR));
  const w2 = mergeTopicWatch(tomb, createTopicWatch(trend, iso(T0 + 2 * HOUR)));
  const again = removeTopicWatch(w2, iso(T0 + 3 * HOUR));
  for (const merged of allMerges(w1, w2, again)) {
    assert.equal(merged.removedAt, iso(T0 + 3 * HOUR));
    assert.deepEqual(merged.posts, []);
  }
});

test('merge is associative across three devices', () => {
  const base = withPosts(3);
  const a = markPostsSeen(base, [post(0, T0).uri], iso(T0 + HOUR));
  const b = markReported(
    applyTopicFeed(base, [post(10, T0 + 2 * HOUR)], T0 + 2 * HOUR),
    iso(T0 + 2 * HOUR)
  );
  const many = Array.from({ length: 1000 }, (_, i) => post(100 + i, T0 + 3 * HOUR + i));
  const c = applyTopicFeed(base, many, T0 + 4 * HOUR);
  const left = mergeTopicWatch(mergeTopicWatch(a, b), c);
  assert.deepEqual(left, mergeTopicWatch(a, mergeTopicWatch(b, c)));
  assert.deepEqual(left, mergeTopicWatch(mergeTopicWatch(c, a), b));
  assert.equal(left.known.length, 1000);
  assert.equal(left.posts.length, 200);
});

test('mergeTopicMaps merges record by record', () => {
  const a = { one: watching('one') };
  const b = { two: watching('two') };
  assert.deepEqual(Object.keys(mergeTopicMaps(a, b)).sort(), ['one', 'two']);
  assert.deepEqual(mergeTopicMaps(a, undefined), a);
});

function mapOf(active, ended) {
  const map = {};
  for (let i = 0; i < active; i++) map[`a${i}`] = watching(`a${i}`);
  for (let i = 0; i < ended; i++) map[`e${i}`] = endTopic(watching(`e${i}`), T0);
  return map;
}

test('canAddTopic allows 20 active and 50 in all', () => {
  assert.equal(canAddTopic(mapOf(19, 0)), true);
  assert.equal(canAddTopic(mapOf(20, 0)), false);
  assert.equal(canAddTopic(mapOf(19, 30)), true);
  assert.equal(canAddTopic(mapOf(0, 50)), false);
  const map = mapOf(19, 0);
  map.gone = removeTopicWatch(watching('gone'), iso(T0));
  assert.equal(canAddTopic(map), true);
});

test('pruneTopics keeps ended topics and drops tombstones after 30 days', () => {
  const map = {
    ended: endTopic(watching('ended'), T0),
    gone: removeTopicWatch(watching('gone'), iso(T0)),
  };
  assert.deepEqual(Object.keys(pruneTopics(map, T0 + 30 * DAY)), ['ended', 'gone']);
  assert.deepEqual(Object.keys(pruneTopics(map, T0 + 365 * DAY)), ['ended']);
});

test('sortTopics: unseen first, then newest post, ended last', () => {
  const unseenOld = withPosts(1, T0 + MIN, watching('unseenOld'));
  const unseenNew = withPosts(1, T0 + HOUR, watching('unseenNew'));
  const quiet = applyTopicFeed(watching('quiet'), [post(1, T0 - MIN)], T0);
  const fresh = markPostsSeen(
    withPosts(1, T0 + 2 * HOUR, watching('fresh')),
    [post(0, T0).uri],
    iso(T0 + 3 * HOUR)
  );
  const ended = endTopic(withPosts(1, T0 + 3 * HOUR, watching('ended')), T0 + 4 * HOUR);
  const map = { ended, quiet, unseenOld, fresh, unseenNew };
  map.gone = removeTopicWatch(watching('gone'), iso(T0));
  assert.deepEqual(
    sortTopics(map).map((r) => r.topicId),
    ['unseenNew', 'unseenOld', 'fresh', 'quiet', 'ended']
  );
});

test('mergeTopicMaps handles ids that name Object.prototype properties', () => {
  const map = { constructor: withPosts(1, T0 + MIN, watching('constructor')) };
  assert.deepEqual(mergeTopicMaps(map, {}), map);
  assert.deepEqual(mergeTopicMaps({}, map), map);
  assert.deepEqual(mergeTopicMaps(map, map), map);
});

test('a record without known or posts is read as having none', () => {
  const full = withPosts(2);
  for (const missing of [undefined, null, {}]) {
    const broken = { ...watching(), known: missing, posts: missing };
    assert.deepEqual(mergeTopicWatch(broken, full).posts, full.posts);
    assert.deepEqual(mergeTopicWatch(full, broken).known, full.known);
    // The merged copy is repaired, even with nothing to merge or only one survivor
    const later = { ...broken, watchedAt: iso(T0 + 2 * HOUR) };
    const tombstone = removeTopicWatch(full, iso(T0 + HOUR));
    for (const merged of [
      mergeTopicWatch(broken, undefined),
      mergeTopicWatch(undefined, broken),
      mergeTopicWatch(later, tombstone),
      mergeTopicWatch(tombstone, later),
    ]) {
      assert.deepEqual([merged.known, merged.posts], [[], []]);
    }

    assert.equal(applyTopicFeed(broken, [post(1, T0 + MIN)], T0 + HOUR).posts.length, 1);
    assert.equal(isBusy(broken, T0), false);
    assert.equal(isDue(broken, T0 + DAY), false);
    assert.deepEqual(unreported(broken), []);
    assert.deepEqual(unseenPosts(broken), []);
    assert.deepEqual(listedPosts(broken, T0), []);
    assert.equal(markPostsSeen(broken, ['x'], iso(T0)), broken);
    assert.deepEqual(markReported(broken, iso(T0)).posts, []);
    assert.equal(sortTopics({ abc123: broken }).length, 1);
  }
});

/** A record with posts p0 (by did:plc:a) and p1 (by did:plc:b), then a's author hidden. */
function withHidden(record = watching()) {
  const both = [post(0, T0 + MIN), post(1, T0 + 2 * MIN, { authorDid: 'did:plc:b' })];
  const before = applyTopicFeed(record, both, T0 + 3 * MIN);
  const after = applyTopicFeed(before, [], T0 + HOUR, { hiddenAuthors: ['did:plc:a'] });
  return { before, after };
}

const hiddenFlags = (record) => Object.fromEntries(record.posts.map((p) => [p.text, p.hidden]));

test('applyTopicFeed hides the stored posts of hidden authors and keeps them hidden', () => {
  const { before, after } = withHidden();
  assert.deepEqual(hiddenFlags(before), { 'post 0': false, 'post 1': false });
  assert.deepEqual(hiddenFlags(after), { 'post 0': true, 'post 1': false });
  assert.equal(after.updatedAt, iso(T0 + HOUR));
  // Hiding them again changes nothing, and neither does a check that returns the post
  const again = { hiddenAuthors: ['did:plc:a'] };
  assert.equal(applyTopicFeed(after, [], T0 + 2 * HOUR, again).updatedAt, after.updatedAt);
  const returned = applyTopicFeed(after, [post(0, T0 + MIN)], T0 + 2 * HOUR);
  assert.deepEqual(hiddenFlags(returned), hiddenFlags(after));
  // A new post by a hidden author is hidden from the start
  const added = applyTopicFeed(after, [post(2, T0 + HOUR)], T0 + 2 * HOUR, again);
  assert.equal(hiddenFlags(added)['post 2'], true);
});

test('hidden posts are never listed, counted or alerted about', () => {
  const { before, after } = withHidden();
  const texts = (posts) => posts.map((p) => p.text);
  const now = T0 + 5 * HOUR;
  const onlyHidden = applyTopicFeed(before, [], T0 + HOUR, {
    hiddenAuthors: ['did:plc:a', 'did:plc:b'],
  });
  const seen = markPostsSeen(after, [post(0, T0).uri, post(1, T0).uri], iso(now));
  for (const options of [undefined, { includeUnfiltered: true }]) {
    assert.deepEqual(texts(unreported(after, options)), ['post 1']);
    assert.deepEqual(texts(unseenPosts(after, options)), ['post 1']);
    assert.deepEqual(texts(listedPosts(after, now, options)), ['post 1']);
    assert.deepEqual(texts(listedPosts(seen, now, options)), ['post 1']);
    assert.equal(isDue(before, now, 0, options), true);
    assert.equal(isDue(onlyHidden, now, 0, options), false);
    // The hidden topic has the newer posts, but none to show
    const quiet = withPosts(1, T0 + 30 * 1000, watching('quiet'));
    assert.deepEqual(
      sortTopics({ abc123: onlyHidden, quiet }, options).map((r) => r.topicId),
      ['quiet', 'abc123']
    );
  }
});

test('hiding posts does not change whether a topic is busy', () => {
  const busy = withPosts(12);
  const hidden = applyTopicFeed(busy, [], T0 + 2 * MIN, { hiddenAuthors: ['did:plc:a'] });
  assert.equal(isBusy(busy, T0 + 2 * MIN), true);
  assert.equal(isBusy(hidden, T0 + 2 * MIN), true);
});

test('merge: a post hidden on either side is hidden, symmetrically', () => {
  const { before, after } = withHidden();
  const merged = mergeTopicWatch(before, after);
  assert.deepEqual(hiddenFlags(merged), { 'post 0': true, 'post 1': false });
  assert.deepEqual(merged, mergeTopicWatch(after, before));
  // A copy from before `hidden` existed
  const strip = (r) => ({
    ...r,
    posts: r.posts.map((p) =>
      Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'hidden'))
    ),
  });
  assert.deepEqual(mergeTopicWatch(strip(before), after), merged);
  assert.deepEqual(hiddenFlags(mergeTopicWatch(strip(before), strip(before))), {
    'post 0': false,
    'post 1': false,
  });
});

test('a partial check never ends a topic but can add posts and resume one', () => {
  const partial = { partial: true };
  const record = withPosts(1);
  const later = T0 + 2 * DAY;
  assert.equal(applyTopicFeed(record, [], later, partial).endedAt, null);
  assert.equal(applyTopicFeed(watching(), [], later, partial).endedAt, null);
  const ended = applyTopicFeed(record, [], later);
  assert.equal(ended.endedAt, iso(later));
  assert.equal(applyTopicFeed(ended, [], later + HOUR, partial).endedAt, iso(later));
  const resumed = applyTopicFeed(ended, [post(9, later)], later + HOUR, partial);
  assert.equal(resumed.endedAt, null);
  assert.equal(resumed.posts.length, 2);
});

test('the post cap drops hidden posts first, then the oldest', () => {
  const full = withPosts(200, T0 + MIN);
  // The newest post is hidden; one more by someone else arrives
  const newest = { ...full, posts: full.posts.map((p, i) => ({ ...p, hidden: i === 0 })) };
  const extra = (n) => post(n, T0 + HOUR + n, { authorDid: 'did:plc:b' });
  const one = applyTopicFeed(newest, [extra(500)], T0 + 2 * HOUR);
  assert.equal(one.posts.length, 200);
  assert.equal(
    one.posts.some((p) => p.hidden),
    false
  );
  assert.ok(one.posts.some((p) => p.text === 'post 0'));
  const two = applyTopicFeed(one, [extra(501)], T0 + 2 * HOUR);
  assert.equal(two.posts.length, 200);
  assert.equal(
    two.posts.some((p) => p.text === 'post 0'),
    false
  );
  // Hidden posts stay, in order, while there is room
  const { after } = withHidden();
  assert.deepEqual(
    after.posts.map((p) => p.text),
    ['post 1', 'post 0']
  );
});

const textsOf = (record) => record.posts.map((p) => p.text);
const found = (n, atMs, extra = {}) => post(n, atMs, { via: 'quote', ...extra });

test('an unknown found post is stored with how it was found, an earlier one only known', () => {
  const at = T0 + HOUR;
  const before = watching();
  const record = applyFoundPosts(
    before,
    [found(1, T0 + MIN), found(2, T0 + 2 * MIN, { via: 'reply' }), found(3, T0 - MIN)],
    at
  );
  assert.deepEqual(
    record.posts.map((p) => [p.text, p.via]),
    [
      ['post 2', 'reply'],
      ['post 1', 'quote'],
    ]
  );
  assert.equal(record.known.length, 3);
  assert.equal(record.updatedAt, iso(at));
  assert.equal(unreported(record).length, 2);
  assert.equal(before.posts.length, 0);
  assert.equal(before.known.length, 0);
});

test('a listed post that is found too keeps its content and gets no mark', () => {
  const listed = applyTopicFeed(
    watching(),
    [post(1, T0 + MIN, { likeCount: 5, unfiltered: true })],
    T0 + HOUR
  );
  assert.equal('via' in listed.posts[0], false);
  const bare = { uri: listed.posts[0].uri, indexedAt: iso(T0 + MIN), via: 'link' };
  const unsure = applyFoundPosts(listed, [{ ...bare, unfiltered: true }], T0 + 2 * HOUR);
  assert.deepEqual(unsure.posts, listed.posts);
  assert.equal(unsure.updatedAt, listed.updatedAt);
  // A search with a login confirms that the author isn't muted
  const confirmed = applyFoundPosts(listed, [bare], T0 + 2 * HOUR);
  assert.deepEqual(confirmed.posts, [{ ...listed.posts[0], unfiltered: false }]);
  assert.equal(confirmed.updatedAt, iso(T0 + 2 * HOUR));
});

test('a post found again keeps its first via, and seen, reported and hidden', () => {
  let record = applyFoundPosts(watching(), [found(1, T0 + MIN)], T0 + HOUR);
  record = markReported(record, iso(T0 + HOUR));
  record = markPostsSeen(record, [record.posts[0].uri], iso(T0 + 2 * HOUR));
  record = applyFoundPosts(record, [], T0 + 2 * HOUR, { hiddenAuthors: ['did:plc:a'] });
  assert.equal(record.posts[0].hidden, true);
  const again = applyFoundPosts(
    record,
    [found(1, T0 + MIN, { via: 'link', likeCount: 7 })],
    T0 + 3 * HOUR
  );
  assert.deepEqual(again.posts, [{ ...record.posts[0], likeCount: 7 }]);
  assert.equal(again.updatedAt, record.updatedAt);
  assert.equal(again.known.length, 1);
});

test('applyFoundPosts hides stored and found posts of hidden authors', () => {
  const at = T0 + HOUR;
  const record = applyFoundPosts(
    withPosts(1),
    [found(8, T0 + MIN), found(9, T0 + MIN, { authorDid: 'did:plc:b' })],
    at,
    { hiddenAuthors: ['did:plc:a'] }
  );
  const hidden = Object.fromEntries(record.posts.map((p) => [p.text, p.hidden]));
  assert.deepEqual(hidden, { 'post 0': true, 'post 8': true, 'post 9': false });
  const noPosts = applyFoundPosts(withPosts(1), [], at, { hiddenAuthors: ['did:plc:a'] });
  assert.equal(noPosts.posts[0].hidden, true);
  assert.equal(noPosts.updatedAt, iso(at));
});

test('applyFoundPosts leaves the check times and the end of a topic alone', () => {
  const record = withPosts(1);
  // Stale enough for a check to end the topic
  for (const at of [T0 + 2 * HOUR, T0 + 3 * DAY]) {
    const after = applyFoundPosts(record, [found(9, T0 + HOUR)], at);
    assert.equal(after.posts.length, 2);
    for (const field of ['lastNewestAt', 'lastCheckedAt', 'endedAt', 'baselined']) {
      assert.equal(after[field], record[field], field);
    }
  }
  assert.equal(applyFoundPosts(createTopicWatch(trend, iso(T0)), [], T0).baselined, false);
  const options = { hiddenAuthors: ['did:plc:a'], searchedAt: iso(T0 + 3 * HOUR) };
  for (const over of [
    endTopic(record, T0 + 2 * HOUR),
    removeTopicWatch(record, iso(T0 + 2 * HOUR)),
  ]) {
    assert.equal(applyFoundPosts(over, [found(9, T0 + HOUR)], T0 + 3 * HOUR, options), over);
  }
});

test('searchedAt only moves forward, and does not move updatedAt', () => {
  const record = withPosts(1);
  assert.equal(createTopicWatch(trend, iso(T0)).searchedAt, null);
  assert.equal(applyFoundPosts(record, [], T0 + HOUR).searchedAt, null);
  const search = (r, atMs) => applyFoundPosts(r, [], T0 + 5 * HOUR, { searchedAt: iso(atMs) });
  const searched = search(record, T0 + 2 * HOUR);
  assert.deepEqual(searched, { ...record, searchedAt: iso(T0 + 2 * HOUR) });
  assert.equal(search(searched, T0 + HOUR).searchedAt, iso(T0 + 2 * HOUR));
  assert.equal(search(searched, T0 + 3 * HOUR).searchedAt, iso(T0 + 3 * HOUR));
  assert.equal(applyFoundPosts(searched, [], T0 + 5 * HOUR).searchedAt, iso(T0 + 2 * HOUR));
  assert.equal(applyTopicFeed(searched, [], T0 + 5 * HOUR).searchedAt, iso(T0 + 2 * HOUR));
  const { searchedAt, ...older } = record;
  assert.equal(searchedAt, null);
  assert.equal(applyFoundPosts(older, [], T0 + HOUR).searchedAt, null);
});

test('ten posts found in the last hour make a topic busy', () => {
  const posts = Array.from({ length: 10 }, (_, i) => found(i, T0 + MIN + i));
  assert.equal(isBusy(applyFoundPosts(watching(), posts.slice(1), T0 + 2 * MIN), T0 + HOUR), false);
  assert.equal(isBusy(applyFoundPosts(watching(), posts, T0 + 2 * MIN), T0 + HOUR), true);
});

test('a found post that the feed lists later loses its mark, once', () => {
  let record = applyFoundPosts(watching(), [found(1, T0 + MIN)], T0 + HOUR);
  record = markReported(record, iso(T0 + HOUR));
  record = markPostsSeen(record, [record.posts[0].uri], iso(T0 + 2 * HOUR));
  const listed = applyTopicFeed(record, [post(1, T0 + MIN)], T0 + 3 * HOUR);
  const { via, ...unmarked } = record.posts[0];
  assert.equal(via, 'quote');
  assert.deepEqual(listed.posts, [unmarked]);
  assert.equal(listed.posts[0].seenAt, iso(T0 + 2 * HOUR));
  assert.equal(listed.posts[0].reportedAt, iso(T0 + HOUR));
  assert.equal(listed.updatedAt, iso(T0 + 3 * HOUR));
  const again = applyTopicFeed(listed, [post(1, T0 + MIN)], T0 + 4 * HOUR);
  assert.equal(again.updatedAt, listed.updatedAt);
});

test('the post cap drops hidden posts, then found ones, then listed ones, oldest first', () => {
  const at = T0 + HOUR;
  // Newest: 3 hidden; then 3 found; oldest: 196 listed
  let record = withPosts(196);
  record = applyFoundPosts(
    record,
    [
      ...[301, 302, 303].map((n) => found(n, T0 + 30 * MIN + n)),
      ...[401, 402, 403].map((n) => found(n, T0 + 40 * MIN + n, { authorDid: 'did:plc:b' })),
    ],
    at,
    { hiddenAuthors: ['did:plc:b'] }
  );
  const count = (r, keep) => r.posts.filter(keep).length;
  const isHidden = (p) => p.hidden;
  const isFound = (p) => p.via && !p.hidden;
  const isListed = (p) => !p.via;
  const counts = (r) => [isHidden, isFound, isListed].map((keep) => count(r, keep));
  assert.deepEqual(counts(record), [1, 3, 196]);
  assert.ok(textsOf(record).includes('post 403'));

  const more = (n, from) => Array.from({ length: n }, (_, i) => post(from + i, T0 + 5 * MIN + i));
  record = applyTopicFeed(record, more(2, 500), at);
  assert.deepEqual(counts(record), [0, 2, 198]);
  assert.ok(!textsOf(record).includes('post 301'));

  record = applyTopicFeed(record, more(3, 600), at);
  assert.deepEqual(counts(record), [0, 0, 200]);
  assert.ok(!textsOf(record).includes('post 0'));
  assert.ok(textsOf(record).includes('post 1'));

  // Newer than any listed post, but there is no room
  const full = applyFoundPosts(record, [found(700, T0 + 50 * MIN)], at);
  assert.deepEqual(full.posts, record.posts);
  assert.ok(full.known.some((k) => k.uri === found(700, T0).uri));
});

test('merge: a copy of a post without via wins, whichever has more likes', () => {
  for (const [foundLikes, listedLikes] of [
    [9, 1],
    [1, 9],
    [3, 3],
  ]) {
    const a = applyFoundPosts(
      watching(),
      [found(1, T0 + MIN, { likeCount: foundLikes })],
      T0 + HOUR
    );
    const b = applyTopicFeed(
      watching(),
      [post(1, T0 + MIN, { likeCount: listedLikes })],
      T0 + HOUR
    );
    const merged = mergeTopicWatch(a, b);
    assert.equal('via' in merged.posts[0], false);
    assert.equal(merged.posts[0].likeCount, Math.max(foundLikes, listedLikes));
    assert.deepEqual(mergeTopicWatch(b, a), merged);
    assert.deepEqual(mergeTopicWatch(merged, a), merged);
    assert.deepEqual(mergeTopicWatch(b, merged), merged);
  }
});

test('merge: copies found in different ways agree on one', () => {
  const [a, b, c] = ['reply', 'quote', 'link'].map((via, i) =>
    applyFoundPosts(watching(), [found(1, T0 + MIN, { via, likeCount: i % 2 })], T0 + HOUR)
  );
  const results = allMerges(a, b, c);
  assert.equal(results[0].posts[0].via, 'quote');
  for (const merged of results) {
    assert.deepEqual(merged, results[0]);
    assert.deepEqual(mergeTopicWatch(merged, a), merged);
  }
  assert.equal(mergeTopicWatch(a, c).posts[0].via, 'link');
  assert.equal(mergeTopicWatch(c, a).posts[0].via, 'link');
});

test('merge: over the cap, found posts give way in either order', () => {
  const a = withPosts(150);
  const b = applyFoundPosts(
    watching(),
    // The first 20 are listed in the other copy
    Array.from({ length: 100 }, (_, i) =>
      i < 20 ? found(i, T0 + MIN + i) : found(200 + i, T0 + 30 * MIN + i)
    ),
    T0 + HOUR
  );
  const merged = mergeTopicWatch(a, b);
  assert.equal(merged.posts.length, 200);
  assert.equal(merged.posts.filter((p) => !p.via).length, 150);
  assert.deepEqual(mergeTopicWatch(b, a), merged);
  assert.deepEqual(mergeTopicWatch(merged, a), merged);
  assert.deepEqual(mergeTopicWatch(merged, b), merged);
});

test('merge: the later searchedAt wins, and a copy without the field merges', () => {
  const base = withPosts(1);
  const at = (ms) => applyFoundPosts(base, [], T0 + DAY, { searchedAt: iso(ms) });
  const early = at(T0 + HOUR);
  const late = at(T0 + 2 * HOUR);
  assert.deepEqual(mergeTopicWatch(early, late), late);
  assert.deepEqual(mergeTopicWatch(late, early), late);
  const { searchedAt, ...older } = base;
  assert.equal(searchedAt, null);
  assert.deepEqual(mergeTopicWatch(older, late), late);
  assert.deepEqual(mergeTopicWatch(late, older), late);
  assert.deepEqual(mergeTopicWatch(older, older), base);
});

const MUTED = 'did:plc:muted';
const uriOf = (n) => post(n, T0).uri;
const listOf = (count, from, atMs) =>
  Array.from({ length: count }, (_, i) => post(from + i, atMs + i));

for (const [label, knownPosts] of [
  ['', 0],
  [' and over 1,000 known posts', 1000],
]) {
  test(`a hidden post dropped at the cap stays gone from what is saved${label}`, () => {
    const oldest = post(999, T0 + 1, { authorDid: MUTED });
    let stored = applyTopicFeed(watching(), [oldest, ...listOf(150, 1, T0 + MIN)], T0 + HOUR);
    const others = listOf(49, 200, T0 + 2 * MIN).map((p) => ({ ...p, via: 'quote' }));
    stored = applyFoundPosts(stored, others, T0 + HOUR);
    assert.equal(stored.posts.length, 200);
    const newer = listOf(knownPosts, 2000, T0 + 3 * MIN).map((p) => ({ ...p, via: 'link' }));
    for (let i = 0; i < 4; i++) {
      const applied = applyTopicFeed(
        stored,
        [post(300 + i, T0 + HOUR + i), ...newer],
        T0 + 2 * HOUR + i,
        { hiddenAuthors: [MUTED] }
      );
      const saved = mergeTopicWatch(stored, applied);
      assert.deepEqual(mergeTopicWatch(applied, stored), saved);
      assert.ok(!saved.posts.some((p) => p.uri === oldest.uri), `check ${i}`);
      assert.equal(saved.known.find((k) => k.uri === oldest.uri).hidden, true);
      assert.ok(saved.known.length <= 1000);
      stored = saved;
    }
  });
}

test('a found post dropped after it was seen and reported comes back with both', () => {
  const at = T0 + HOUR;
  let a = applyFoundPosts(watching(), [found(1, T0 + 30 * MIN)], at);
  a = markPostsSeen(markReported(a, iso(at)), [uriOf(1)], iso(at + MIN));
  a = applyTopicFeed(a, listOf(200, 10, T0 + MIN), at + 2 * MIN);
  assert.ok(!a.posts.some((p) => p.uri === uriOf(1)));
  assert.deepEqual(
    a.known.find((k) => k.uri === uriOf(1)),
    { uri: uriOf(1), at: iso(T0 + 30 * MIN), seenAt: iso(at + MIN), reportedAt: iso(at) }
  );

  const b = applyTopicFeed(watching(), [post(1, T0 + 30 * MIN)], at);
  const merged = mergeTopicWatch(a, b);
  assert.deepEqual(mergeTopicWatch(b, a), merged);
  assert.deepEqual(mergeTopicWatch(merged, b), merged);
  const back = merged.posts.find((p) => p.uri === uriOf(1));
  assert.equal(back.seenAt, iso(at + MIN));
  assert.equal(back.reportedAt, iso(at));
  // The post holds its own state again
  assert.deepEqual(
    merged.known.find((k) => k.uri === uriOf(1)),
    { uri: uriOf(1), at: iso(T0 + 30 * MIN) }
  );
});

test('merge: what two copies kept of a dropped post is combined', () => {
  const full = applyTopicFeed(watching(), listOf(200, 10, T0 + MIN), T0 + HOUR);
  const entry = { uri: uriOf(1), at: iso(T0 + 1) };
  const withEntry = (state) => ({ ...full, known: [...full.known, { ...entry, ...state }] });
  const a = withEntry({ hidden: true, seenAt: iso(T0 + 3 * HOUR) });
  const b = withEntry({ seenAt: iso(T0 + 2 * HOUR), reportedAt: iso(T0 + HOUR) });
  const merged = mergeTopicWatch(a, b);
  assert.deepEqual(mergeTopicWatch(b, a), merged);
  assert.deepEqual(
    merged.known.find((k) => k.uri === entry.uri),
    { ...entry, hidden: true, seenAt: iso(T0 + 2 * HOUR), reportedAt: iso(T0 + HOUR) }
  );
});

test('a dropped post without any state leaves its known entry as it was', () => {
  const record = applyTopicFeed(withPosts(1), listOf(200, 10, T0 + 2 * MIN), T0 + HOUR);
  assert.deepEqual(
    record.known.find((k) => k.uri === uriOf(0)),
    { uri: uriOf(0), at: iso(T0 + MIN) }
  );
});

/**
 * A record at the cap whose oldest post is by `MUTED`, not hidden yet, after 900 newer found
 * posts were all seen and mostly dropped.
 */
function withFullReserve() {
  const oldest = post(999, T0 + 1, { authorDid: MUTED });
  let record = applyTopicFeed(watching(), [oldest, ...listOf(99, 1, T0 + MIN)], T0 + HOUR);
  for (let i = 0; i < 900; i += 50) {
    const batch = listOf(50, 2000 + i, T0 + 2 * MIN + i).map((p) => ({ ...p, via: 'quote' }));
    record = mergeTopicWatch(record, applyFoundPosts(record, batch, T0 + HOUR));
    const uris = batch.map((p) => p.uri);
    record = markPostsSeen(record, uris, iso(T0 + HOUR));
  }
  return { oldest, record };
}

test('a hidden post dropped at the cap stays gone when newer seen ones fill the reserve', () => {
  const { oldest, record } = withFullReserve();
  let stored = record;
  for (let i = 0; i < 5; i++) {
    const applied = applyTopicFeed(stored, [post(5000 + i, T0 + HOUR + i)], T0 + 2 * HOUR + i, {
      hiddenAuthors: [MUTED],
    });
    assert.ok(applied.known.filter((k) => k.seenAt).length >= 500);
    assert.ok(applied.knownBefore >= oldest.indexedAt);
    stored = mergeTopicWatch(stored, applied);
    assert.ok(!stored.posts.some((p) => p.uri === oldest.uri), `check ${i}`);
    assert.equal(stored.known.find((k) => k.uri === oldest.uri).hidden, true);
    assert.equal(stored.known.length, 1000);
  }
});

test('merge: with the reserve full, the order of the copies does not matter', () => {
  const { oldest, record } = withFullReserve();
  const next = (n, options) =>
    applyTopicFeed(record, [post(n, T0 + HOUR + n)], T0 + 2 * HOUR, options);
  const a = next(5000, { hiddenAuthors: [MUTED] });
  // More dropped posts that were seen, some at the same time as others in the reserve
  const more = listOf(60, 6000, T0 + 2 * MIN + 400).map((p) => ({ ...p, via: 'link' }));
  let b = applyFoundPosts(next(5001), more, T0 + 2 * HOUR);
  b = markPostsSeen(
    b,
    b.posts.map((p) => p.uri),
    iso(T0 + 2 * HOUR)
  );
  b = applyTopicFeed(b, listOf(120, 7000, T0 + 2 * HOUR), T0 + 3 * HOUR);
  const merged = mergeTopicWatch(a, b);
  assert.ok(merged.known.filter((k) => k.seenAt || k.hidden).length >= 500);
  assert.equal(merged.known.find((k) => k.uri === oldest.uri).hidden, true);
  assert.deepEqual(mergeTopicWatch(b, a), merged);
  for (const copy of [a, b, merged]) assert.deepEqual(mergeTopicWatch(merged, copy), merged);
});

test('applyFoundPosts returns the same record if nothing in it would change', () => {
  const posts = [found(1, T0 + MIN), found(2, T0 - MIN)];
  const searchedAt = iso(T0 + HOUR);
  const hiddenAuthors = [MUTED];
  const record = applyFoundPosts(watching(), posts, T0 + HOUR, { searchedAt });
  const again = (changedPosts, options) =>
    applyFoundPosts(record, changedPosts, T0 + 2 * HOUR, options);
  assert.equal(again(posts, { hiddenAuthors, searchedAt }), record);
  assert.equal(again([], { searchedAt: iso(T0) }), record);
  assert.equal(again([]), record);
  // The key order of a stored copy may differ
  const reversed = (o) => Object.fromEntries(Object.entries(o).reverse());
  const stored = {
    ...record,
    posts: record.posts.map(reversed),
    known: record.known.map(reversed),
  };
  assert.equal(applyFoundPosts(stored, posts, T0 + 2 * HOUR), stored);

  assert.notEqual(again([], { searchedAt: iso(T0 + 2 * HOUR) }), record);
  // An earlier post only becomes known
  assert.equal(again([found(3, T0 - MIN)]).known.length, 3);
  assert.equal(again([found(1, T0 + MIN, { likeCount: 4 })]).posts[0].likeCount, 4);
  assert.equal(again([], { hiddenAuthors: ['did:plc:a'] }).posts[0].hidden, true);
});

test('applyFoundPosts skips posts without a valid via', () => {
  const record = watching();
  const posts = [post(1, T0 + MIN), found(2, T0 + MIN, { via: 'feed' }), found(3, T0 + MIN)];
  const after = applyFoundPosts(record, posts, T0 + HOUR);
  assert.deepEqual(textsOf(after), ['post 3']);
  assert.equal(after.known.length, 1);
});

/** A repeatable source of random integers below `n`. */
function seeded(seed) {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
}

test('merge over the cap: symmetric, repeatable, and no post loses its state', () => {
  const random = seeded(7);
  const authorOf = (n) => `did:plc:a${n % 9}`;
  const randomPost = (isFound) => {
    const n = random(400);
    const via = isFound ? { via: ['quote', 'link', 'reply'][random(3)] } : {};
    return post(n, T0 + MIN + n, { authorDid: authorOf(n), likeCount: random(4), ...via });
  };
  const randomRecord = () => {
    let record = watching();
    for (let i = 0; i < 4; i++) {
      const isFound = random(2) === 1;
      const posts = Array.from({ length: 90 }, () => randomPost(isFound));
      const apply = isFound ? applyFoundPosts : applyTopicFeed;
      const hiddenAuthors = random(2) ? [authorOf(random(9))] : [];
      record = apply(record, posts, T0 + HOUR + i, { hiddenAuthors });
      const some = () => record.posts.filter(() => random(5) === 0).map((p) => p.uri);
      record = markPostsSeen(record, some(), iso(T0 + HOUR + random(99)));
      record = markReported(record, iso(T0 + HOUR + random(99)), { uris: some() });
    }
    return record;
  };

  let full = 0;
  let returned = 0;
  for (let run = 0; run < 150; run++) {
    const [a, b] = [randomRecord(), randomRecord()];
    const merged = mergeTopicWatch(a, b);
    if (merged.posts.length === 200) full += 1;
    assert.deepEqual(mergeTopicWatch(b, a), merged);
    for (const copy of [a, b, merged]) assert.deepEqual(mergeTopicWatch(merged, copy), merged);
    const byUri = new Map(merged.posts.map((p) => [p.uri, p]));
    for (const copy of [a, b]) {
      const inCopy = new Set(copy.posts.map((p) => p.uri));
      for (const old of [...copy.posts, ...copy.known]) {
        const now = byUri.get(old.uri);
        if (!now) continue;
        if (!inCopy.has(old.uri) && (old.hidden || old.seenAt || old.reportedAt)) returned += 1;
        if (old.hidden) assert.equal(now.hidden, true);
        if (old.seenAt) assert.ok(now.seenAt && now.seenAt <= old.seenAt);
        if (old.reportedAt) assert.ok(now.reportedAt && now.reportedAt <= old.reportedAt);
      }
    }
  }
  // The run is only worth something if it reaches the cap and brings dropped posts back
  assert.ok(full > 100, `${full} full`);
  assert.ok(returned > 100, `${returned} returned`);
});

// Seen posts that are no longer listed, at the cap

/** An active topic at `T0 + 3 * DAY` whose 200 listed posts were seen two days before. */
function withOldSeenPosts() {
  const record = withPosts(200);
  const uris = record.posts.map((p) => p.uri);
  const seen = markPostsSeen(record, uris, iso(T0 + DAY));
  // Its newest post keeps it active
  return { ...seen, lastNewestAt: iso(T0 + 3 * DAY - HOUR) };
}
const NEW_POSTS = ['post 1000', 'post 1001', 'post 1002', 'post 1003'];
const isNew = (p) => NEW_POSTS.includes(p.text);

test('the post cap drops listed posts seen over a day ago before new ones', () => {
  const at = T0 + 3 * DAY;
  let record = applyTopicFeed(withOldSeenPosts(), [post(1000, at - 4)], at);
  const quotes = [1001, 1002, 1003].map((n, i) => found(n, at - 3 + i));
  record = applyFoundPosts(record, quotes, at);
  assert.equal(record.posts.length, 200);
  assert.deepEqual(textsOf(record).slice(0, 4), [...NEW_POSTS].reverse());
  assert.equal(unreported(record).length, 4);
  // The oldest went first, and what is known of them stays
  for (const n of [0, 1, 2, 3]) {
    assert.ok(!textsOf(record).includes(`post ${n}`));
    assert.equal(record.known.find((k) => k.uri === uriOf(n)).seenAt, iso(T0 + DAY));
  }
  assert.ok(textsOf(record).includes('post 4'));
});

test('merge: seen posts expire by the later time in the copies, in either order', () => {
  const at = T0 + 3 * DAY;
  const old = withOldSeenPosts();
  // Last checked an hour after its posts were seen
  const a = { ...old, lastCheckedAt: iso(T0 + DAY + HOUR) };
  const b = applyFoundPosts(
    { ...watching(), lastNewestAt: old.lastNewestAt },
    NEW_POSTS.map((_, i) => found(1000 + i, at - 4 + i)),
    at
  );
  const merged = mergeTopicWatch(a, b);
  assert.equal(merged.posts.length, 200);
  assert.equal(merged.posts.filter(isNew).length, 4);
  assert.deepEqual(mergeTopicWatch(b, a), merged);
  for (const copy of [a, b, merged]) assert.deepEqual(mergeTopicWatch(merged, copy), merged);

  // By these copies' times the seen posts are still listed, so the found ones give way
  const early = { ...b, updatedAt: iso(T0 + 2 * DAY), lastCheckedAt: iso(T0 + 2 * DAY) };
  const within = mergeTopicWatch(a, early);
  assert.equal(within.posts.filter(isNew).length, 0);
  assert.deepEqual(mergeTopicWatch(early, a), within);
  // `lastCheckedAt` alone can be the later one
  const checked = { ...early, lastCheckedAt: iso(at) };
  assert.equal(mergeTopicWatch(a, checked).posts.filter(isNew).length, 4);
});

test('the post cap drops hidden, long seen, found and other listed posts, in that order', () => {
  const at = T0 + 3 * DAY;
  const entry = (n, group) => {
    const extra = {
      hidden: { hidden: true },
      longSeen: { seenAt: iso(at - DAY - 1) },
      longSeenFound: { seenAt: iso(at - DAY - 1), via: 'quote' },
      found: { via: 'link' },
      // Seen a day ago to the millisecond is still listed
      listed: { seenAt: iso(at - DAY) },
    }[group];
    return post(n, T0 + HOUR - n, { seenAt: null, reportedAt: null, hidden: false, ...extra });
  };
  const groups = ['hidden', 'longSeen', 'longSeenFound', 'found', 'listed'];
  // 40 of each, the newest hidden and the oldest listed
  const posts = groups.flatMap((g, i) =>
    Array.from({ length: 40 }, (_, j) => entry(i * 40 + j, g))
  );
  const record = { ...watching(), posts, lastNewestAt: iso(at - 1), lastCheckedAt: iso(at - 1) };
  const dropped = (count) => {
    const after = applyTopicFeed(record, listOf(count, 5000, at - HOUR), at);
    assert.equal(after.posts.length, 200);
    const left = new Set(after.posts.map((p) => p.uri));
    return posts.filter((p) => !left.has(p.uri)).map((p) => Number(p.text.slice(5)));
  };
  const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);
  assert.deepEqual(dropped(10), range(30, 40));
  assert.deepEqual(dropped(50), [...range(0, 40), ...range(110, 120)]);
  assert.deepEqual(dropped(130), [...range(0, 120), ...range(150, 160)]);
  assert.deepEqual(dropped(170), [...range(0, 160), ...range(190, 200)]);
});

test('an ended topic keeps its seen listed posts over found ones, until it resumes', () => {
  const at = T0 + 3 * DAY;
  const active = withOldSeenPosts();
  const ended = endTopic(active, at);
  const quotes = applyFoundPosts(
    { ...watching(), lastNewestAt: active.lastNewestAt },
    [found(1001, at - 3), found(1002, at - 2)],
    at
  );
  const merged = mergeTopicWatch(ended, quotes);
  assert.equal(isEnded(merged), true);
  assert.deepEqual(textsOf(merged), textsOf(ended));
  assert.deepEqual(mergeTopicWatch(quotes, ended), merged);
  assert.equal(mergeTopicWatch(active, quotes).posts.filter(isNew).length, 2);

  // One of the 200 is a found post nobody has seen
  const [first, ...others] = ended.posts;
  const unseen = { ...first, via: 'quote', seenAt: null };
  const resumed = applyTopicFeed({ ...ended, posts: [unseen, ...others] }, [post(1000, at)], at);
  assert.equal(isEnded(resumed), false);
  assert.equal(resumed.posts.length, 200);
  assert.ok(resumed.posts.some((p) => p.uri === first.uri));
});

test('merge over the cap with long seen posts: symmetric, repeatable, no state is lost', () => {
  const random = seeded(11);
  const randomRecord = () => {
    let record = watching();
    for (let i = 1; i <= 5; i++) {
      const at = T0 + i * DAY + random(12) * HOUR;
      const isFound = random(2) === 1;
      const posts = Array.from({ length: 90 }, () => {
        const n = random(400);
        const via = isFound ? { via: 'quote' } : {};
        return post(n, T0 + MIN + n, { authorDid: `did:plc:a${n % 9}`, ...via });
      });
      // Keeps the topic active
      if (!isFound) posts.push(post(9000 + i, T0 + i * DAY - MIN));
      const hiddenAuthors = random(3) ? [] : [`did:plc:a${random(9)}`];
      const apply = isFound ? applyFoundPosts : applyTopicFeed;
      record = apply(record, posts, at, { hiddenAuthors });
      const some = () => record.posts.filter(() => random(3) === 0).map((p) => p.uri);
      record = markPostsSeen(record, some(), iso(at));
      record = markReported(record, iso(at), { uris: some() });
    }
    return record;
  };
  let expired = 0;
  for (let run = 0; run < 100; run++) {
    const [a, b] = [randomRecord(), randomRecord()];
    const merged = mergeTopicWatch(a, b);
    assert.deepEqual(mergeTopicWatch(b, a), merged);
    for (const copy of [a, b, merged]) assert.deepEqual(mergeTopicWatch(merged, copy), merged);
    // Fewer than 500 posts exist, so every state must be on its post or its known entry
    const now = new Map([...merged.known, ...merged.posts].map((e) => [e.uri, e]));
    const listed = new Set(merged.posts.map((p) => p.uri));
    for (const old of [a, b].flatMap((copy) => [...copy.posts, ...copy.known])) {
      const { hidden, seenAt, reportedAt } = now.get(old.uri);
      if (old.hidden) assert.equal(hidden, true);
      if (old.seenAt) assert.ok(seenAt && seenAt <= old.seenAt);
      if (old.reportedAt) assert.ok(reportedAt && reportedAt <= old.reportedAt);
      if (old.seenAt && !old.hidden && !listed.has(old.uri)) expired += 1;
    }
  }
  assert.ok(expired > 100, `${expired} seen posts dropped`);
});
