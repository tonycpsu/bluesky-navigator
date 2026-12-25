import test from 'node:test';
import assert from 'node:assert/strict';
import { createTopicSearch } from '../../src/topics/topicSearch.js';
import { createTopicWatch, removeTopicWatch } from '../../src/topics/topicRecords.js';

const MIN = 60 * 1000;
const T0 = Date.parse('2026-12-20T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

/** A topic watched 5 hours ago. */
const topic = (topicId, fields = {}) => ({
  ...createTopicWatch({ topicId, name: topicId }, iso(T0 - 300 * MIN)),
  ...fields,
});
const targets = (fields) => ({ quoted: [], urls: [], threads: [], ...fields });
const page = (fields) => ({
  posts: [],
  hiddenAuthors: [],
  cursor: null,
  oldestAt: null,
  ...fields,
});
const failure = (fields) => Object.assign(new Error('Failed'), fields);
const BUSY = page({ cursor: 'more', oldestAt: T0 });

/**
 * A search over a fake source and a fake of the poller's `request`, in which each takes 1 second.
 * `answer(name, call)` gives a page or an error for a request such as 'quote:q1' or 'link:u1#2'
 * (`#` and the cursor); `call` counts those of the same name. The default is an empty last page.
 */
function makeSearch({
  topics = [topic('a')],
  options = { search: true, replies: true },
  answer = () => page(),
} = {}) {
  const s = { topics, options, answer, now: T0, requests: [], found: [], beforeRead: () => {} };
  const calls = new Map();
  const source = {
    async search(filter, via, cursor) {
      const [values] = Object.values(filter);
      const name = `${via}:${[values].flat().join()}${cursor ? `#${cursor}` : ''}`;
      s.requests.push(name);
      s.lastFilter = filter;
      calls.set(name, (calls.get(name) ?? 0) + 1);
      const result = s.answer(name, calls.get(name));
      if (result instanceof Error) throw result;
      return result;
    },
  };
  s.search = createTopicSearch({ source, timers: { now: () => s.now } });
  s.request = async (what, read) => {
    s.beforeRead(what);
    s.now += 1000;
    try {
      return { outcome: 'done', value: await read() };
    } catch (error) {
      return error.status === 429 ? { outcome: 'stop' } : { outcome: 'skip', error };
    }
  };
  s.run = async () => {
    s.requests.length = 0;
    s.found.length = 0;
    await s.search.run({
      getTopics: () => s.topics,
      getOptions: () => s.options,
      request: s.request,
      onFound: (id, result) => s.found.push([id, result]),
    });
    return s.requests;
  };
  s.searched = () =>
    s.found.filter(([, { searchedAt }]) => searchedAt).map(([id, r]) => [id, r.searchedAt]);
  return s;
}

test('quotes and links are searched for each topic, and what a page gives is passed on', async () => {
  const s = makeSearch({
    answer: (name) => page({ posts: [{ uri: name }], hiddenAuthors: [`did:${name}`] }),
  });
  s.search.noteTargets('a', targets({ quoted: ['q1', 'q2'], urls: ['u1'] }));
  assert.deepEqual(await s.run(), ['quote:q1,q2', 'link:u1']);
  assert.deepEqual(s.lastFilter, { urls: ['u1'] });
  assert.deepEqual(s.found, [
    [
      'a',
      { posts: [{ uri: 'quote:q1,q2' }], hiddenAuthors: ['did:quote:q1,q2'], searchedAt: null },
    ],
    [
      'a',
      {
        posts: [{ uri: 'link:u1' }],
        hiddenAuthors: ['did:link:u1'],
        // When the first request was made, not the last
        searchedAt: iso(T0 + 1000),
      },
    ],
  ]);
});

test('either search alone makes a complete one', async () => {
  for (const fields of [{ quoted: ['q'] }, { urls: ['u'] }]) {
    const s = makeSearch();
    s.search.noteTargets('a', targets(fields));
    assert.equal((await s.run()).length, 1);
    assert.deepEqual(s.searched(), [['a', iso(T0 + 1000)]]);
  }
});

test('paging stops 10 minutes before the last complete search, or the start of the watch', async () => {
  const at = T0 - 60 * MIN;
  const legacy = topic('a', { watchedAt: iso(at) });
  delete legacy.searchedAt;
  for (const record of [
    topic('a', { searchedAt: iso(at) }),
    topic('a', { watchedAt: iso(at) }),
    legacy,
  ]) {
    for (const [oldestAt, pages] of [
      [at - 10 * MIN, 1],
      [at - 10 * MIN + 1, 2],
    ]) {
      const s = makeSearch({
        topics: [record],
        answer: (name) => (name.includes('#') ? page() : page({ cursor: 'c2', oldestAt })),
      });
      s.search.noteTargets('a', targets({ quoted: ['q'] }));
      assert.deepEqual(await s.run(), ['quote:q', 'quote:q#c2'].slice(0, pages));
      assert.equal(s.found.length, pages);
      assert.deepEqual(s.searched(), [['a', iso(T0 + 1000)]]);
    }
  }
});

test('paging stops after 3 pages, which counts as complete', async () => {
  for (const oldestAt of [T0, null]) {
    const s = makeSearch({
      answer: (name) => page({ cursor: `${name.split('#')[1] ?? ''}x`, oldestAt }),
    });
    s.search.noteTargets('a', targets({ quoted: ['q'] }));
    assert.deepEqual(await s.run(), ['quote:q', 'quote:q#x', 'quote:q#xx']);
    assert.deepEqual(
      s.found.map(([, { searchedAt }]) => searchedAt),
      [null, null, iso(T0 + 1000)]
    );
  }
});

test('a failed page keeps what came before, and the search is not complete', async () => {
  for (const failing of ['quote:q#more', 'link:u']) {
    const s = makeSearch({
      topics: [topic('a'), topic('b')],
      answer: (name) => {
        if (name === failing) return failure({ status: 500 });
        return name === 'quote:q' ? { ...BUSY, posts: [{ uri: 'p' }] } : page();
      },
    });
    s.search.noteTargets('a', targets({ quoted: ['q'], urls: ['u'] }));
    s.search.noteTargets('b', targets({ quoted: ['q2'] }));
    assert.deepEqual(await s.run(), ['quote:q', 'quote:q#more', 'link:u', 'quote:q2']);
    assert.deepEqual(s.found[0], [
      'a',
      { posts: [{ uri: 'p' }], hiddenAuthors: [], searchedAt: null },
    ]);
    assert.deepEqual(
      s.searched().map(([id]) => id),
      ['b']
    );
  }
});

test('nothing is asked or reported for topics without targets, ended or not watched', async () => {
  const full = targets({ quoted: ['q'], urls: ['u'], threads: [{ uri: 't', replyCount: 3 }] });
  for (const [topics, noted] of [
    [[topic('a')], undefined],
    [[topic('a')], targets()],
    [[topic('a', { endedAt: iso(T0) })], full],
    [[removeTopicWatch(topic('a'), iso(T0))], full],
    [[], full],
  ]) {
    const s = makeSearch({ topics });
    if (noted) s.search.noteTargets('a', noted);
    assert.deepEqual(await s.run(), []);
    assert.deepEqual(s.found, []);
  }
});

test('targets of an earlier round are not used', async () => {
  const s = makeSearch();
  s.search.noteTargets('a', targets({ quoted: ['q'] }));
  s.search.clear();
  assert.deepEqual(await s.run(), []);
});

test('a topic stopped while a request waits is not asked for, nor its answer passed on', async () => {
  const noted = targets({ quoted: ['q'], urls: ['u'], threads: [{ uri: 't', replyCount: 3 }] });
  const waiting = makeSearch({ topics: [topic('a'), topic('b')] });
  waiting.search.noteTargets('a', noted);
  waiting.search.noteTargets('b', targets({ quoted: ['q2'] }));
  waiting.beforeRead = () => (waiting.topics = [topic('b')]);
  assert.deepEqual(await waiting.run(), ['quote:q2']);

  const asking = makeSearch({
    answer: () => {
      asking.topics = [];
      return BUSY;
    },
  });
  asking.search.noteTargets('a', noted);
  assert.deepEqual(await asking.run(), ['quote:q']);
  assert.deepEqual(asking.found, []);
});

test('a refused request ends all searching for good', async () => {
  for (const fields of [
    { status: 400, error: 'InvalidRequest' },
    { error: 'Forbidden' },
    { status: 403 },
  ]) {
    const s = makeSearch({
      topics: [topic('a'), topic('b')],
      answer: () => failure(fields),
    });
    for (const id of ['a', 'b']) {
      s.search.noteTargets(
        id,
        targets({ quoted: ['q'], urls: ['u'], threads: [{ uri: 't', replyCount: 1 }] })
      );
    }
    assert.deepEqual(await s.run(), ['quote:q']);
    s.answer = () => page();
    s.search.clear();
    s.search.noteTargets('a', targets({ quoted: ['q'] }));
    assert.deepEqual(await s.run(), []);
  }
});

test('an expired login, a server error or a timeout does not end searching', async () => {
  for (const fields of [{ status: 400, error: 'ExpiredToken' }, { status: 500 }, {}]) {
    const s = makeSearch({ topics: [topic('a'), topic('b')], answer: () => failure(fields) });
    s.search.noteTargets('a', targets({ quoted: ['q1'] }));
    s.search.noteTargets('b', targets({ quoted: ['q2'] }));
    assert.deepEqual(await s.run(), ['quote:q1', 'quote:q2']);
    assert.equal((await s.run()).length, 2);
  }
});

test('a stop ends the run, but not the next one', async () => {
  const s = makeSearch({
    topics: [topic('a'), topic('b')],
    answer: () => failure({ status: 429 }),
  });
  s.search.noteTargets('a', targets({ quoted: ['q1'], urls: ['u1'] }));
  s.search.noteTargets('b', targets({ quoted: ['q2'] }));
  assert.deepEqual(await s.run(), ['quote:q1']);
  s.answer = () => page();
  // The one that was stopped comes after the one not reached
  assert.deepEqual(await s.run(), ['quote:q2', 'quote:q1', 'link:u1']);
});

test('topics never searched go first, then those searched longest ago', async () => {
  const s = makeSearch({
    topics: [
      topic('a', { searchedAt: iso(T0 - 10 * MIN) }),
      topic('b', { searchedAt: iso(T0 - 30 * MIN) }),
      topic('c'),
      // The clock was set back since
      topic('d', { searchedAt: iso(T0 + 500 * MIN) }),
    ],
  });
  for (const id of ['a', 'b', 'c', 'd']) s.search.noteTargets(id, targets({ quoted: [id] }));
  assert.deepEqual(await s.run(), ['quote:c', 'quote:d', 'quote:b', 'quote:a']);
});

test('a topic whose search keeps failing does not stay first', async () => {
  const s = makeSearch({
    topics: [topic('a'), topic('b', { searchedAt: iso(T0 - 30 * MIN) })],
    answer: (name) => (name === 'quote:a' ? failure({ status: 500 }) : page()),
  });
  for (const id of ['a', 'b']) s.search.noteTargets(id, targets({ quoted: [id] }));
  assert.deepEqual(await s.run(), ['quote:a', 'quote:b']);
  s.topics = [topic('a'), topic('b', { searchedAt: iso(T0 - 30 * MIN) })];
  s.answer = () => failure({ status: 429 });
  // Tried before b in the last run, so still first; then b, as each run gets one request
  assert.deepEqual(await s.run(), ['quote:a']);
  assert.deepEqual(await s.run(), ['quote:b']);
  assert.deepEqual(await s.run(), ['quote:a']);
});

// Replies

const threads = (counts) =>
  targets({ threads: Object.entries(counts).map(([uri, replyCount]) => ({ uri, replyCount })) });

test('the 5 threads that grew most since they were last read are read, one page each', async () => {
  const s = makeSearch({ answer: () => BUSY });
  s.search.noteTargets('a', threads({ t1: 1, t2: 20, t3: 30, t4: 40, t5: 50, t6: 60, t7: 7 }));
  assert.deepEqual(await s.run(), ['reply:t6', 'reply:t5', 'reply:t4', 'reply:t3', 'reply:t2']);
  assert.deepEqual(s.lastFilter, { threadRootUri: 't2' });
  assert.equal(s.found.length, 5);
  assert.deepEqual(s.searched(), []);

  // Those left out come up now, with those that grew
  s.search.noteTargets('a', threads({ t1: 1, t2: 20, t3: 33, t4: 40, t5: 49, t6: 60, t7: 7 }));
  assert.deepEqual(await s.run(), ['reply:t7', 'reply:t3', 'reply:t1']);
  assert.deepEqual(await s.run(), []);
});

test('a thread that could not be read is tried again, and the search is still complete', async () => {
  const s = makeSearch({
    answer: (name, call) => (name === 'reply:t1' && call === 1 ? failure({ status: 500 }) : page()),
  });
  s.search.noteTargets('a', { ...threads({ t1: 5, t2: 3 }), quoted: ['q'] });
  assert.deepEqual(await s.run(), ['quote:q', 'reply:t1', 'reply:t2']);
  assert.deepEqual(s.searched(), [['a', iso(T0 + 1000)]]);
  assert.deepEqual(await s.run(), ['quote:q', 'reply:t1']);
});

test('reply counts are forgotten once a topic is no longer watched', async () => {
  const s = makeSearch();
  s.search.noteTargets('a', threads({ t1: 5 }));
  assert.deepEqual(await s.run(), ['reply:t1']);
  s.topics = [];
  await s.run();
  s.topics = [topic('a')];
  assert.deepEqual(await s.run(), ['reply:t1']);
});

// Options

test('each option works without the other', async () => {
  for (const [options, expected] of [
    [{ search: true, replies: false }, ['quote:q', 'link:u']],
    [{ search: false, replies: true }, ['reply:t']],
    [{ search: false, replies: false }, []],
  ]) {
    const s = makeSearch({ options });
    s.search.noteTargets('a', { ...threads({ t: 1 }), quoted: ['q'], urls: ['u'] });
    assert.deepEqual(await s.run(), expected);
  }
});

test('turning an option off ends its requests and ignores the answer still to come', async () => {
  const noted = { ...threads({ t1: 2, t2: 1 }), quoted: ['q'], urls: ['u'] };
  const noSearch = makeSearch({
    answer: (name) => {
      if (name === 'quote:q') noSearch.options = { search: false, replies: true };
      return page();
    },
  });
  noSearch.search.noteTargets('a', noted);
  assert.deepEqual(await noSearch.run(), ['quote:q', 'reply:t1', 'reply:t2']);
  assert.equal(noSearch.found.length, 2);
  assert.deepEqual(noSearch.searched(), []);

  const noReplies = makeSearch({
    answer: (name) => {
      if (name === 'reply:t1') noReplies.options = { search: true, replies: false };
      return page();
    },
  });
  noReplies.search.noteTargets('a', noted);
  assert.deepEqual(await noReplies.run(), ['quote:q', 'link:u', 'reply:t1']);
  assert.equal(noReplies.found.length, 2);
  // Its answer wasn't used, so it is read once replies are on again
  noReplies.options = { search: false, replies: true };
  noReplies.answer = () => page();
  assert.deepEqual(await noReplies.run(), ['reply:t1', 'reply:t2']);

  // While the request waits for its turn
  const waiting = makeSearch();
  waiting.search.noteTargets('a', noted);
  waiting.beforeRead = () => (waiting.options = { search: false, replies: false });
  assert.deepEqual(await waiting.run(), []);
});
