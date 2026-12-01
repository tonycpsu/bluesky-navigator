/* global Buffer, structuredClone */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RichText } from '@atproto/api';
import {
  TOO_MANY_CARDS_ERROR,
  rewritePostRecord,
  rewriteApplyWrites,
} from '../../src/markdownLinks/rewrite.js';
import { byteToIndex, utf8Length } from '../../src/markdownLinks/parse.js';
import { recordCid } from '../../src/markdownLinks/cid.js';
import { CARD_MESSAGES } from '../../src/markdownLinks/card.js';

const LINK = 'app.bsky.richtext.facet#link';
const MENTION = 'app.bsky.richtext.facet#mention';
const TAG = 'app.bsky.richtext.facet#tag';
const MISMATCH = 'Could not match links in the post; nothing was sent.';
const fixtureText = readFileSync(
  new URL('./fixtures/applyWrites-thread.json', import.meta.url),
  'utf8'
);
const fixture = () => JSON.parse(fixtureText);

const DOCS_URL =
  'https://example.com/a/very/long/path/that/goes/on/and/on/for/a/while/0123456789/abcdefghij';

function featureType(facet) {
  return facet.features[0].$type;
}

// bsky.app's display form of a detected URL (social-app toShortUrl): scheme dropped, and a path
// over 15 characters cut to 13 plus "...".
function toShortUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return url;
    const path = (u.pathname === '/' ? '' : u.pathname) + u.search + u.hash;
    return path.length > 15 ? u.host + path.slice(0, 13) + '...' : u.host + path;
  } catch {
    return url;
  }
}

// Builds a post record the way bsky.app does: run the real detector on the raw editor text, then
// replace each link facet's text with its display form and re-index the facets. With
// `fromUri`, the display form is computed from the facet URI instead of the raw span text, so
// tests do not depend on which of the two bsky.app uses.
function bskyRecord(raw, { fromUri = false } = {}) {
  const rt = new RichText({ text: raw });
  rt.detectFacetsWithoutResolution();
  let text = raw;
  const facets = structuredClone(rt.facets || []).sort(
    (a, b) => a.index.byteStart - b.index.byteStart
  );
  for (const facet of facets) {
    if (featureType(facet) !== LINK) continue;
    const { byteStart, byteEnd } = facet.index;
    const s = byteToIndex(text, byteStart);
    const e = byteToIndex(text, byteEnd);
    const shown = toShortUrl(fromUri ? facet.features[0].uri : text.slice(s, e));
    const delta = utf8Length(shown) - (byteEnd - byteStart);
    text = text.slice(0, s) + shown + text.slice(e);
    facet.index.byteEnd = byteEnd + delta;
    for (const other of facets) {
      if (other !== facet && other.index.byteStart >= byteEnd) {
        other.index.byteStart += delta;
        other.index.byteEnd += delta;
      }
    }
  }
  return { $type: 'app.bsky.feed.post', text, facets, createdAt: '2026-11-30T00:00:00.000Z' };
}

function sliceBytes(s, start, end) {
  return Buffer.from(s, 'utf8').subarray(start, end).toString('utf8');
}

// Rewrites `raw` as bsky.app would send it and returns the post text plus each facet as
// [type, covered text, uri].
function convert(raw, typed, options) {
  const before = bskyRecord(raw, options);
  const result = rewritePostRecord(before, typed);
  assert.ok(result.record, result.error);
  const { record } = result;
  return {
    before,
    text: record.text,
    facets: record.facets.map((f) => [
      featureType(f),
      sliceBytes(record.text, f.index.byteStart, f.index.byteEnd),
      f.features[0].uri,
    ]),
    offsets: record.facets.map((f) => [f.index.byteStart, f.index.byteEnd]),
    record,
  };
}

test('rewrites the fixture first post', () => {
  const original = fixture().writes[0].value;
  const result = rewritePostRecord(original, [{ text: 'the docs', url: DOCS_URL }]);
  assert.ok(result.record, result.error);
  const { record } = result;
  assert.equal(record.text, 'Read the docs now @tonyc.org #test');

  const link = record.facets.find((f) => featureType(f) === LINK);
  assert.deepEqual(link, {
    index: { byteStart: 5, byteEnd: 13 },
    features: [{ $type: LINK, uri: DOCS_URL }],
  });
  const mention = record.facets.find((f) => featureType(f) === 'app.bsky.richtext.facet#mention');
  assert.deepEqual(mention.index, { byteStart: 18, byteEnd: 28 });
  assert.equal(mention.$type, 'app.bsky.richtext.facet');
  assert.deepEqual(mention.features, original.facets[1].features);
  const tag = record.facets.find((f) => featureType(f) === 'app.bsky.richtext.facet#tag');
  assert.deepEqual(tag.index, { byteStart: 29, byteEnd: 34 });
  assert.equal(record.facets.length, 3);

  assert.deepEqual(record.embed, original.embed);
  assert.deepEqual(record.langs, original.langs);
  assert.equal(record.createdAt, original.createdAt);
  assert.equal(record.$type, original.$type);
  // The input record is not mutated.
  assert.equal(original.text, fixture().writes[0].value.text);
});

test('the test helper reproduces bsky.app display forms', () => {
  assert.equal(bskyRecord('[a](https://example.com/a) x').text, '[a](example.com/a) x');
  assert.equal(
    bskyRecord('[Foo](https://en.wikipedia.org/w/Foo_(bar))').text,
    '[Foo](en.wikipedia.org/w/Foo_(bar))'
  );
  assert.equal(
    bskyRecord('[Foo](https://en.wikipedia.org/wiki/Foo_(bar))').text,
    '[Foo](en.wikipedia.org/wiki/Foo_(ba...'
  );
});

test('converts a simple link with mention and tag after it', () => {
  const out = convert('see [the docs](https://example.com/a) now @alice.test #tag', [
    { text: 'the docs', url: 'https://example.com/a' },
  ]);
  assert.equal(out.text, 'see the docs now @alice.test #tag');
  assert.deepEqual(out.facets, [
    [LINK, 'the docs', 'https://example.com/a'],
    [MENTION, '@alice.test', undefined],
    [TAG, '#tag', undefined],
  ]);
});

test('handles multi-byte characters before, inside and after a link', () => {
  const url = 'https://x.com/long/path/that/goes/on';
  const out = convert(`🎉 [é](${url}) 👍 @alice.test`, [{ text: 'é', url }]);
  assert.match(out.before.text, /\.\.\.\)/);
  assert.equal(out.text, '🎉 é 👍 @alice.test');
  const link = out.record.facets.find((f) => featureType(f) === LINK);
  assert.deepEqual(link.index, { byteStart: 5, byteEnd: 7 });
  const mentionBefore = out.before.facets.find((f) => featureType(f) === MENTION).index;
  const mentionAfter = out.record.facets.find((f) => featureType(f) === MENTION).index;
  const removed = utf8Length(out.before.text) - utf8Length(out.text);
  assert.deepEqual(mentionAfter, {
    byteStart: mentionBefore.byteStart - removed,
    byteEnd: mentionBefore.byteEnd - removed,
  });
  assert.deepEqual(out.facets[1], [MENTION, '@alice.test', undefined]);
});

test('Wikipedia-style URL, short display form', () => {
  const url = 'https://en.wikipedia.org/w/Foo_(bar)';
  const out = convert(`wiki [Foo](${url}) end`, [{ text: 'Foo', url }]);
  assert.equal(out.before.text, 'wiki [Foo](en.wikipedia.org/w/Foo_(bar)) end');
  assert.equal(out.text, 'wiki Foo end');
  assert.deepEqual(out.facets, [[LINK, 'Foo', url]]);
  assert.deepEqual(out.record.facets[0].index, { byteStart: 5, byteEnd: 8 });
});

test('Wikipedia-style URL, truncated display form', () => {
  const url = 'https://en.wikipedia.org/wiki/Foo_(bar)';
  const out = convert(`wiki [Foo](${url}) end #tag`, [{ text: 'Foo', url }]);
  assert.equal(out.before.text, 'wiki [Foo](en.wikipedia.org/wiki/Foo_(ba... end #tag');
  assert.equal(out.text, 'wiki Foo end #tag');
  assert.deepEqual(out.facets, [
    [LINK, 'Foo', url],
    [TAG, '#tag', undefined],
  ]);
});

test('two links with nothing between them', () => {
  const out = convert('[a](https://a.com)[b](https://b.com) x #tag', [
    { text: 'a', url: 'https://a.com' },
    { text: 'b', url: 'https://b.com' },
  ]);
  assert.equal(out.text, 'ab x #tag');
  assert.deepEqual(out.facets, [
    [LINK, 'a', 'https://a.com'],
    [LINK, 'b', 'https://b.com'],
    [TAG, '#tag', undefined],
  ]);
});

test('two adjacent links with a truncated display form and text glued after', () => {
  const a = 'https://a.com/a/very/long/path/x';
  const b = 'https://b.com/another/long/path';
  const out = convert(`[a](${a})[b](${b})'s @alice.test`, [
    { text: 'a', url: a },
    { text: 'b', url: b },
  ]);
  assert.match(out.before.text, /\.\.\. @alice/);
  assert.equal(out.text, "ab's @alice.test");
  assert.deepEqual(out.facets, [
    [LINK, 'a', a],
    [LINK, 'b', b],
    [MENTION, '@alice.test', undefined],
  ]);
});

test('text glued after the closing parenthesis', () => {
  const out = convert("[a](https://a.com)'s great @alice.test", [
    { text: 'a', url: 'https://a.com' },
  ]);
  assert.equal(out.text, "a's great @alice.test");
  assert.deepEqual(out.facets, [
    [LINK, 'a', 'https://a.com'],
    [MENTION, '@alice.test', undefined],
  ]);
});

test('URL ending in punctuation', () => {
  const url = 'https://a.com/foo.';
  assert.equal(convert(`[x](${url})x more`, [{ text: 'x', url }]).text, 'xx more');
  assert.equal(convert(`[x](${url}). Next`, [{ text: 'x', url }]).text, 'x. Next');
  const bang = convert('say [x](https://a.com/foo!)', [{ text: 'x', url: 'https://a.com/foo!' }]);
  assert.equal(bang.text, 'say x');
  assert.deepEqual(bang.facets, [[LINK, 'x', 'https://a.com/foo!']]);
  const parens = convert('[x](https://a.com/(y)).', [{ text: 'x', url: 'https://a.com/(y)' }]);
  assert.equal(parens.text, 'x.');
  assert.deepEqual(parens.facets, [[LINK, 'x', 'https://a.com/(y)']]);
});

test('the posted URI is always the typed URL', () => {
  const out = convert('[a](https://a.com/)', [{ text: 'a', url: 'https://a.com/' }]);
  assert.deepEqual(out.facets, [[LINK, 'a', 'https://a.com/']]);
});

test('leaves ordinary link facets alone', () => {
  const record = bskyRecord('plain https://example.com link (https://b.com)');
  assert.equal(rewritePostRecord(record, []).record, record);
});

test('a typed link that does not fit the facet URI is an error', () => {
  const record = bskyRecord('[a](https://a.com)[b](https://b.com)');
  assert.deepEqual(rewritePostRecord(record, [{ text: 'a', url: 'https://a.com' }]), {
    error: MISMATCH,
  });
  assert.deepEqual(
    rewritePostRecord(record, [
      { text: 'a', url: 'https://a.com' },
      { text: 'c', url: 'https://b.com' },
    ]),
    { error: MISMATCH }
  );
  assert.deepEqual(
    rewritePostRecord(bskyRecord('[a](https://a.com/x)'), [{ text: 'a', url: 'https://a.com/y' }]),
    { error: MISMATCH }
  );
});

test('a record without markup is returned as the same object', () => {
  const record = { $type: 'app.bsky.feed.post', text: 'hello [world]', createdAt: 'x' };
  assert.equal(rewritePostRecord(record, []).record, record);
});

test('mismatched count or text is an error', () => {
  const original = fixture().writes[0].value;
  assert.deepEqual(rewritePostRecord(original, []), { error: MISMATCH });
  assert.deepEqual(rewritePostRecord(original, [{ text: 'other', url: DOCS_URL }]), {
    error: MISMATCH,
  });
  assert.deepEqual(
    rewritePostRecord(original, [
      { text: 'the docs', url: DOCS_URL },
      { text: 'extra', url: DOCS_URL },
    ]),
    { error: MISMATCH }
  );
  const plain = { $type: 'app.bsky.feed.post', text: 'no markup', createdAt: 'x' };
  assert.deepEqual(rewritePostRecord(plain, [{ text: 'x', url: 'https://x.com' }]), {
    error: MISMATCH,
  });
});

test('rewriteApplyWrites returns the identical string when nothing changes', async () => {
  const body = JSON.stringify({
    repo: 'did:plc:x',
    writes: [
      {
        $type: 'com.atproto.repo.applyWrites#create',
        collection: 'app.bsky.feed.post',
        value: { $type: 'app.bsky.feed.post', text: 'hello', createdAt: 'x' },
      },
    ],
  });
  assert.equal((await rewriteApplyWrites(body, [])).body, body);

  const like = JSON.stringify({
    repo: 'did:plc:x',
    writes: [
      {
        $type: 'com.atproto.repo.applyWrites#create',
        collection: 'app.bsky.feed.like',
        value: { $type: 'app.bsky.feed.like', subject: { uri: 'at://x', cid: 'y' } },
      },
    ],
  });
  assert.equal((await rewriteApplyWrites(like, [])).body, like);
  assert.equal((await rewriteApplyWrites('not json', [])).body, 'not json');
});

test('rewriteApplyWrites pairs the k-th post create with typedPerPost[k]', async () => {
  const result = await rewriteApplyWrites(fixtureText, [
    [{ text: 'the docs', url: DOCS_URL }],
    [{ text: 'b', url: 'https://example.org/b' }],
  ]);
  assert.ok(typeof result.body === 'string', result.error);
  const out = JSON.parse(result.body);
  assert.equal(out.writes[0].value.text, 'Read the docs now @tonyc.org #test');
  assert.equal(out.writes[1].value.text, 'second post in thread b');
  assert.deepEqual(out.writes[1].value.facets, [
    {
      index: { byteStart: 22, byteEnd: 23 },
      features: [{ $type: LINK, uri: 'https://example.org/b' }],
    },
  ]);
  // Post 1 changed, so post 2's refs hold its new CID (see mdCid.test.mjs).
  const { reply } = fixture().writes[1].value;
  assert.equal(out.writes[1].value.reply.root.uri, reply.root.uri);
  assert.equal(out.writes[1].value.reply.parent.uri, reply.parent.uri);
  assert.notEqual(out.writes[1].value.reply.root.cid, reply.root.cid);
  assert.equal(out.writes[1].value.reply.parent.cid, out.writes[1].value.reply.root.cid);
  assert.equal(out.validate, true);
});

test('rewriteApplyWrites reports a mismatch as an error', async () => {
  assert.deepEqual(await rewriteApplyWrites(fixtureText, []), { error: MISMATCH });
});

for (const fromUri of [false, true]) {
  const how = fromUri ? 'display from URI' : 'display from text';

  test(`label containing a domain after a space (${how})`, () => {
    const url = 'https://bsky.app/x';
    const out = convert(`[see bsky.app](${url})`, [{ text: 'see bsky.app', url }], { fromUri });
    assert.equal(out.text, 'see bsky.app');
    assert.deepEqual(out.facets, [[LINK, 'see bsky.app', url]]);
    assert.deepEqual(out.offsets, [[0, 12]]);
  });

  test(`label containing a domain, long URL (${how})`, () => {
    const url = 'https://bsky.app/profile/someone.test/post/abc123';
    const out = convert(`go [see bsky.app now](${url}) #tag`, [{ text: 'see bsky.app now', url }], {
      fromUri,
    });
    assert.equal(out.text, 'go see bsky.app now #tag');
    assert.deepEqual(out.facets, [
      [LINK, 'see bsky.app now', url],
      [TAG, '#tag', undefined],
    ]);
    assert.deepEqual(out.offsets, [
      [3, 19],
      [20, 24],
    ]);
  });

  test(`label that is a domain (${how})`, () => {
    const out = convert(
      '[example.com](https://example.com)',
      [{ text: 'example.com', url: 'https://example.com' }],
      { fromUri }
    );
    assert.equal(out.text, 'example.com');
    assert.deepEqual(out.facets, [[LINK, 'example.com', 'https://example.com']]);
    assert.deepEqual(out.offsets, [[0, 11]]);
  });

  test(`label with a space glued after a link (${how})`, () => {
    const out = convert(
      '[a](https://a.com)[b c](https://b.com)',
      [
        { text: 'a', url: 'https://a.com' },
        { text: 'b c', url: 'https://b.com' },
      ],
      { fromUri }
    );
    assert.equal(out.text, 'ab c');
    assert.deepEqual(out.facets, [
      [LINK, 'a', 'https://a.com'],
      [LINK, 'b c', 'https://b.com'],
    ]);
    assert.deepEqual(out.offsets, [
      [0, 1],
      [1, 4],
    ]);
  });

  test(`domain label next to a mention (${how})`, () => {
    const typed = [{ text: 'bsky.app', url: 'https://bsky.app' }];
    const plain = convert('[bsky.app](https://bsky.app) @a.b', typed, { fromUri });
    assert.equal(plain.text, 'bsky.app @a.b');
    assert.deepEqual(plain.facets, [[LINK, 'bsky.app', 'https://bsky.app']]);
    assert.deepEqual(plain.offsets, [[0, 8]]);

    const out = convert('[bsky.app](https://bsky.app) @alice.test', typed, { fromUri });
    assert.equal(out.text, 'bsky.app @alice.test');
    assert.deepEqual(out.facets, [
      [LINK, 'bsky.app', 'https://bsky.app'],
      [MENTION, '@alice.test', undefined],
    ]);
    assert.deepEqual(out.offsets, [
      [0, 8],
      [9, 20],
    ]);
  });

  test(`an ordinary link next to markup keeps its display form (${how})`, () => {
    const out = convert(
      '[a](https://a.com) and https://example.com/a/very/long/path',
      [{ text: 'a', url: 'https://a.com' }],
      { fromUri }
    );
    assert.equal(out.text, 'a and example.com/a/very/long/...');
    assert.deepEqual(out.facets, [
      [LINK, 'a', 'https://a.com'],
      [LINK, 'example.com/a/very/long/...', 'https://example.com/a/very/long/path'],
    ]);
  });

  test(`a bare URL with parentheses and no markup is left alone (${how})`, () => {
    const record = bskyRecord('see (https://x.com/(a)) ok', { fromUri });
    assert.equal(rewritePostRecord(record, []).record, record);
    const label = bskyRecord('[note: see bsky.app', { fromUri });
    assert.equal(rewritePostRecord(label, []).record, label);
  });
}

test('a post with 12 links converts', () => {
  const letters = 'abcdefghijkl'.split('');
  const raw = letters.map((c) => `[${c}](https://${c}.com/${c})`).join(' ');
  const typed = letters.map((c) => ({ text: c, url: `https://${c}.com/${c}` }));
  const out = convert(raw, typed);
  assert.equal(out.text, letters.join(' '));
  assert.deepEqual(
    out.facets,
    letters.map((c) => [LINK, c, `https://${c}.com/${c}`])
  );
  assert.deepEqual(
    out.offsets,
    letters.map((_, n) => [2 * n, 2 * n + 1])
  );
});

test('a bare URL glued before markup keeps its scheme', () => {
  const out = convert('https://example.com[a](https://a.com)', [
    { text: 'a', url: 'https://a.com' },
  ]);
  assert.equal(out.text, 'https://example.coma');
  assert.deepEqual(out.facets, [[LINK, 'a', 'https://a.com']]);
  assert.deepEqual(out.offsets, [[19, 20]]);
});

const CARD_ERROR =
  'The link card is for a broken copy of a link. Remove the card in the composer and post again (or post it without a card).';
const WIKI_URL = 'https://en.wikipedia.org/wiki/Bluesky_(social_network)';
const WIKI_RAW = `[Wiki](${WIKI_URL})`;
const WIKI_TYPED = [{ text: 'Wiki', url: WIKI_URL }];

// A link card the way bsky.app attaches one for the first link it detects.
function external(uri) {
  return { uri, title: 'Title', description: 'Description' };
}

function withCard(record, uri) {
  return { ...record, embed: { $type: 'app.bsky.embed.external', external: external(uri) } };
}

function postsBody(records) {
  return JSON.stringify({
    repo: 'did:plc:x',
    writes: records.map((value, n) => ({
      $type: 'com.atproto.repo.applyWrites#create',
      collection: 'app.bsky.feed.post',
      rkey: `rkey${n}`,
      value,
    })),
  });
}

test('the detector swallows the closing parenthesis into the card URI', () => {
  const record = bskyRecord(WIKI_RAW);
  const link = record.facets.find((f) => featureType(f) === LINK);
  assert.equal(link.features[0].uri, `${WIKI_URL})`);
});

test('a link card for a broken copy of a typed link blocks the send', () => {
  const record = withCard(bskyRecord(WIKI_RAW), `${WIKI_URL})`);
  assert.deepEqual(rewritePostRecord(record, WIKI_TYPED), { error: CARD_ERROR });
});

test('a link card for the typed link passes', () => {
  const typed = [{ text: 'ex', url: 'https://example.com' }];
  const record = withCard(bskyRecord('[ex](https://example.com)'), 'https://example.com');
  const result = rewritePostRecord(record, typed);
  assert.ok(result.record, result.error);
  assert.equal(result.record.text, 'ex');
  assert.deepEqual(result.record.embed, record.embed);
});

test('a link card for an unrelated plain link passes', () => {
  const record = withCard(bskyRecord(`https://bsky.app ${WIKI_RAW}`), 'https://bsky.app');
  const result = rewritePostRecord(record, WIKI_TYPED);
  assert.ok(result.record, result.error);
  assert.deepEqual(result.record.embed, record.embed);
});

test('a post with markup and no card passes', () => {
  const result = rewritePostRecord(bskyRecord(WIKI_RAW), WIKI_TYPED);
  assert.ok(result.record, result.error);
  assert.equal(result.record.text, 'Wiki');
  assert.equal(result.record.embed, undefined);
});

test('a broken link card under recordWithMedia blocks the send', () => {
  const record = {
    ...bskyRecord(WIKI_RAW),
    embed: {
      $type: 'app.bsky.embed.recordWithMedia',
      record: { $type: 'app.bsky.embed.record', record: { uri: 'at://x', cid: 'y' } },
      media: { $type: 'app.bsky.embed.external', external: external(`${WIKI_URL})`) },
    },
  };
  assert.deepEqual(rewritePostRecord(record, WIKI_TYPED), { error: CARD_ERROR });
});

test('a post without markup keeps a card the send would otherwise block', async () => {
  const record = withCard(bskyRecord(`see ${WIKI_URL})`), `${WIKI_URL})`);
  assert.equal(rewritePostRecord(record, []).record, record);
  const body = postsBody([record]);
  assert.equal((await rewriteApplyWrites(body, [[]])).body, body);
});

test('a broken link card on the second post of a thread blocks the send', async () => {
  const first = bskyRecord('[ex](https://example.com)');
  const second = withCard(bskyRecord(WIKI_RAW), `${WIKI_URL})`);
  const body = postsBody([first, second]);
  assert.deepEqual(
    await rewriteApplyWrites(body, [[{ text: 'ex', url: 'https://example.com' }], WIKI_TYPED]),
    { error: CARD_ERROR }
  );
});

test('a card link is matched and its "!" is stripped', () => {
  const record = bskyRecord('see ![ex](https://example.com) now');
  const result = rewritePostRecord(record, [
    { text: 'ex', url: 'https://example.com', card: true },
  ]);
  assert.equal(result.record.text, 'see ex now');
  assert.deepEqual(result.record.facets[0].index, { byteStart: 4, byteEnd: 6 });
  assert.equal(result.record.facets[0].features[0].uri, 'https://example.com');
});

test('typed card: false does not match a "![" in the text', () => {
  const record = bskyRecord('see ![ex](https://example.com) now');
  const result = rewritePostRecord(record, [
    { text: 'ex', url: 'https://example.com', card: false },
  ]);
  assert.deepEqual(result, { error: MISMATCH });
});

test('the broken-card check is skipped when a card link is wanted', () => {
  const record = withCard(bskyRecord(`!${WIKI_RAW}`), `${WIKI_URL})`);
  const result = rewritePostRecord(record, [{ ...WIKI_TYPED[0], card: true }]);
  assert.ok(result.record, JSON.stringify(result));
});

// Building the chosen card at send.
const THUMB_URL = 'https://github.com/bluesky-social/atproto';
const BLOB = {
  $type: 'blob',
  ref: { $link: 'bafkreihp5dkldwayzg4r2v5amrzqnqzqx67yl73stnk2bf4ytmaa7lnaie' },
  mimeType: 'image/jpeg',
  size: 1234,
};
const thumbFixtureText = readFileSync(
  new URL('./fixtures/applyWrites-thumb-thread.json', import.meta.url),
  'utf8'
);

// A fake buildCard that records the URLs it was asked for.
function fakeBuildCard(result) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    return result || { external: { uri: url, title: 'T', description: 'D', thumb: BLOB } };
  };
  fn.calls = calls;
  return fn;
}

const cardExpected = (uri) => ({
  $type: 'app.bsky.embed.external',
  external: { uri, title: 'T', description: 'D', thumb: BLOB },
});

// The thumb fixture with post 1's link marked for its card, and post 2's refs holding the CID
// bsky.app would compute for that post 1.
async function markedThumbBody() {
  const f = JSON.parse(thumbFixtureText);
  const p1 = f.writes[0].value;
  p1.text = '![docs](github.com/bluesky-soci...) thumb thread test';
  p1.facets[0].index = { byteStart: 8, byteEnd: 34 };
  const cid = await recordCid(p1);
  f.writes[1].value.reply.root.cid = cid;
  f.writes[1].value.reply.parent.cid = cid;
  return JSON.stringify(f);
}

const THUMB_CARD_TYPED = [[{ text: 'docs', url: THUMB_URL, card: true }], []];

test('a card link gets the built card, and later refs get the new CID', async () => {
  const buildCard = fakeBuildCard();
  const result = await rewriteApplyWrites(await markedThumbBody(), THUMB_CARD_TYPED, {
    buildCard,
  });
  assert.ok(typeof result.body === 'string', result.error);
  const [p1, p2] = JSON.parse(result.body).writes.map((w) => w.value);
  assert.equal(p1.text, 'docs thumb thread test');
  assert.deepEqual(p1.embed, cardExpected(THUMB_URL));
  const cid1 = await recordCid(p1);
  assert.equal(p2.reply.root.cid, cid1);
  assert.equal(p2.reply.parent.cid, cid1);
  assert.deepEqual(buildCard.calls, [THUMB_URL]);
});

test('a card on a quote post becomes recordWithMedia keeping the record', async () => {
  const quoted = {
    $type: 'app.bsky.embed.record',
    record: { uri: 'at://did:plc:x/app.bsky.feed.post/abc', cid: 'bafyquoted' },
  };
  const record = { ...bskyRecord('see ![ex](https://example.com) now'), embed: quoted };
  const result = await rewriteApplyWrites(
    postsBody([record]),
    [[{ text: 'ex', url: 'https://example.com', card: true }]],
    { buildCard: fakeBuildCard() }
  );
  assert.ok(typeof result.body === 'string', result.error);
  const p1 = JSON.parse(result.body).writes[0].value;
  assert.equal(p1.text, 'see ex now');
  assert.deepEqual(p1.embed, {
    $type: 'app.bsky.embed.recordWithMedia',
    record: quoted,
    media: cardExpected('https://example.com'),
  });
});

test('a card link on a post with images, video or a GIF is refused before fetching', async () => {
  const embeds = [
    { $type: 'app.bsky.embed.images', images: [] },
    { $type: 'app.bsky.embed.video', video: BLOB },
    {
      $type: 'app.bsky.embed.external',
      external: { uri: 'https://media.tenor.com/abc/x.gif', title: '', description: '' },
    },
  ];
  for (const embed of embeds) {
    const record = { ...bskyRecord('see ![ex](https://example.com) now'), embed };
    const buildCard = fakeBuildCard();
    assert.deepEqual(
      await rewriteApplyWrites(
        postsBody([record]),
        [[{ text: 'ex', url: 'https://example.com', card: true }]],
        { buildCard }
      ),
      { error: CARD_MESSAGES.media }
    );
    assert.deepEqual(buildCard.calls, []);
  }
});

test('a card that cannot be built blocks the send with its error', async () => {
  assert.deepEqual(
    await rewriteApplyWrites(await markedThumbBody(), THUMB_CARD_TYPED, {
      buildCard: fakeBuildCard({ error: 'E' }),
    }),
    { error: 'E' }
  );
});

test('a card link with no card builder is refused', async () => {
  assert.deepEqual(await rewriteApplyWrites(await markedThumbBody(), THUMB_CARD_TYPED), {
    error: CARD_MESSAGES.failed('github.com'),
  });
});

test('the same URL marked in two posts of a thread gives both the card', async () => {
  const url = 'https://example.com';
  const body = postsBody([bskyRecord(`one ![ex](${url})`), bskyRecord(`two ![ex](${url})`)]);
  const typed = [{ text: 'ex', url, card: true }];
  const result = await rewriteApplyWrites(body, [typed, typed], { buildCard: fakeBuildCard() });
  assert.ok(typeof result.body === 'string', result.error);
  const [p1, p2] = JSON.parse(result.body).writes.map((w) => w.value);
  assert.equal(p1.text, 'one ex');
  assert.equal(p2.text, 'two ex');
  assert.deepEqual(p1.embed, cardExpected(url));
  assert.deepEqual(p2.embed, cardExpected(url));
});

test('a body with no card marker passes through and builds no card', async () => {
  const buildCard = fakeBuildCard();
  const plain = postsBody([{ $type: 'app.bsky.feed.post', text: 'hello', createdAt: 'x' }]);
  assert.equal((await rewriteApplyWrites(plain, [[]], { buildCard })).body, plain);
  const result = await rewriteApplyWrites(
    fixtureText,
    [[{ text: 'the docs', url: DOCS_URL }], [{ text: 'b', url: 'https://example.org/b' }]],
    { buildCard }
  );
  assert.ok(typeof result.body === 'string', result.error);
  assert.deepEqual(buildCard.calls, []);
});

test('a post with two card links is refused before any card is built', async () => {
  const buildCard = fakeBuildCard();
  const body = postsBody([bskyRecord('![a](https://a.example.com) ![b](https://b.example.com)')]);
  const result = await rewriteApplyWrites(
    body,
    [
      [
        { text: 'a', url: 'https://a.example.com', card: true },
        { text: 'b', url: 'https://b.example.com', card: true },
      ],
    ],
    { buildCard }
  );
  assert.deepEqual(result, { error: TOO_MANY_CARDS_ERROR });
  assert.equal(TOO_MANY_CARDS_ERROR, 'Only one link per post can have the card; nothing was sent.');
  assert.deepEqual(buildCard.calls, []);
});

test('a later post that does not match blocks the send before any card is built', async () => {
  const buildCard = fakeBuildCard();
  const url = 'https://example.com';
  const body = postsBody([bskyRecord(`one ![ex](${url})`), bskyRecord('two [b](https://b.org)')]);
  const result = await rewriteApplyWrites(
    body,
    [[{ text: 'ex', url, card: true }], [{ text: 'not b', url: 'https://b.org' }]],
    { buildCard }
  );
  assert.deepEqual(result, { error: MISMATCH });
  assert.deepEqual(buildCard.calls, []);
});

test('a ref that does not hold the original CID blocks the send before any card is built', async () => {
  const buildCard = fakeBuildCard();
  const f = JSON.parse(await markedThumbBody());
  f.writes[1].value.reply.parent.cid = 'bafywrong';
  const result = await rewriteApplyWrites(JSON.stringify(f), THUMB_CARD_TYPED, { buildCard });
  assert.deepEqual(result, {
    error: 'Could not update the links between the posts in this thread; nothing was sent.',
  });
  assert.deepEqual(buildCard.calls, []);
});
