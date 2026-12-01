/* global structuredClone */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { recordCid } from '../../src/markdownLinks/cid.js';
import { REF_ERROR, rewriteApplyWrites } from '../../src/markdownLinks/rewrite.js';

const fixtureText = readFileSync(
  new URL('./fixtures/applyWrites-thread.json', import.meta.url),
  'utf8'
);
const fixture = () => JSON.parse(fixtureText);

const DOCS_URL =
  'https://example.com/a/very/long/path/that/goes/on/and/on/for/a/while/0123456789/abcdefghij';
const BSKY_CID = 'bafyreiadyn3aig54ejdt6odpbhecbp2yp655qgu6sdilgbxf3ny7p5uhpi';

test('recordCid matches the CID bsky.app computed for the first post', async () => {
  const f = fixture();
  assert.equal(await recordCid(f.writes[0].value), BSKY_CID);
  assert.equal(f.writes[1].value.reply.parent.cid, BSKY_CID);
});

// Posts 1 and 2 from the fixture, plus a third replying to post 2, with bsky.app's CIDs for
// the unmodified records in the refs.
async function threeThread() {
  const f = fixture();
  const third = structuredClone(f.writes[1]);
  third.rkey = '3n3kgsch7xc3m';
  third.value.text = 'third post';
  delete third.value.facets;
  third.value.reply.parent = {
    cid: await recordCid(f.writes[1].value),
    uri: `at://${f.repo}/app.bsky.feed.post/${f.writes[1].rkey}`,
  };
  f.writes.push(third);
  return f;
}

test('markup in post 1 of a three-post thread updates the later refs', async () => {
  const body = JSON.stringify(await threeThread());
  const result = await rewriteApplyWrites(body, [
    [{ text: 'the docs', url: DOCS_URL }],
    [{ text: 'b', url: 'https://example.org/b' }],
    [],
  ]);
  assert.ok(typeof result.body === 'string', result.error);
  const [p1, p2, p3] = JSON.parse(result.body).writes.map((w) => w.value);
  assert.equal(p1.text, 'Read the docs now @tonyc.org #test');

  const cid1 = await recordCid(p1);
  assert.notEqual(cid1, BSKY_CID);
  assert.equal(p2.reply.root.cid, cid1);
  assert.equal(p2.reply.parent.cid, cid1);
  assert.equal(p3.reply.root.cid, cid1);
  // Post 2's CID after its own text and refs changed.
  assert.equal(p3.reply.parent.cid, await recordCid(p2));
  assert.equal(p3.reply.parent.uri, `at://${fixture().repo}/app.bsky.feed.post/3n3kgsch7xc2m`);
});

test('a later post with no markup still gets new refs, and other refs stay', async () => {
  const f = await threeThread();
  // Post 3 also links an unrelated record, which must keep its CID.
  f.writes[2].value.embed = {
    $type: 'app.bsky.embed.record',
    record: { uri: 'at://did:plc:other/app.bsky.feed.post/abc', cid: 'bafyother' },
  };
  const result = await rewriteApplyWrites(JSON.stringify(f), [
    [{ text: 'the docs', url: DOCS_URL }],
    [{ text: 'b', url: 'https://example.org/b' }],
    [],
  ]);
  const [p1, , p3] = JSON.parse(result.body).writes.map((w) => w.value);
  assert.equal(p3.text, 'third post');
  assert.equal(p3.reply.root.cid, await recordCid(p1));
  assert.equal(p3.embed.record.cid, 'bafyother');
});

// A two-post thread captured live on bsky.app before the rewrite. Post 1 has a link card with a
// thumbnail, so its record holds a blob ref ({"$link": ...}).
const thumbText = readFileSync(
  new URL('./fixtures/applyWrites-thumb-thread.json', import.meta.url),
  'utf8'
);
const thumbFixture = () => JSON.parse(thumbText);
const THUMB_BSKY_CID = 'bafyreieikjcl2lwxm6tnl5ly266bvudyrsz4aq6gjkdlnrkttfvj2nqpai';
const THUMB_TYPED = [[{ text: 'docs', url: 'https://github.com/bluesky-social/atproto' }], []];

test('recordCid encodes blob refs as CIDs, matching bsky.app for a card thumbnail', async () => {
  const f = thumbFixture();
  assert.equal(f.writes[1].value.reply.parent.cid, THUMB_BSKY_CID);
  assert.equal(f.writes[1].value.reply.root.cid, THUMB_BSKY_CID);
  assert.equal(await recordCid(f.writes[0].value), THUMB_BSKY_CID);
});

test('a thread whose post 1 has a card thumbnail gets the rewritten post 1 CID', async () => {
  const result = await rewriteApplyWrites(thumbText, THUMB_TYPED);
  assert.ok(typeof result.body === 'string', result.error);
  const [p1, p2] = JSON.parse(result.body).writes.map((w) => w.value);
  assert.equal(p1.text, 'docs thumb thread test');
  assert.deepEqual(p1.embed, thumbFixture().writes[0].value.embed);
  const cid1 = await recordCid(p1);
  assert.notEqual(cid1, THUMB_BSKY_CID);
  // The CID with the blob ref as a CID (tag 42), as the PDS computes it (the live check computed
  // bafyreiefks... with jsonToIpld for this record). The {"$link"}-as-map form was bafyreibbnw...
  assert.equal(cid1, 'bafyreiefksnaxneveq6l4c2xugug6o5fcjwt6ue5527og7j3ifh4reejyi');
  assert.equal(p2.reply.root.cid, cid1);
  assert.equal(p2.reply.parent.cid, cid1);
});

test('a thread whose post 1 has images gets the rewritten post 1 CID', async () => {
  const f = thumbFixture();
  const p1 = f.writes[0].value;
  p1.embed = {
    $type: 'app.bsky.embed.images',
    images: [
      {
        alt: 'a photo',
        image: {
          $type: 'blob',
          ref: { $link: 'bafkreihp5dkldwayzg4r2v5amrzqnqzqx67yl73stnk2bf4ytmaa7lnaie' },
          mimeType: 'image/jpeg',
          size: 119471,
        },
        aspectRatio: { width: 4, height: 3 },
      },
    ],
  };
  // bsky.app's refs hold the CID of the record it built; use the IPLD encoding for them.
  const original = await recordCid(p1);
  for (const key of ['root', 'parent']) f.writes[1].value.reply[key].cid = original;

  const result = await rewriteApplyWrites(JSON.stringify(f), THUMB_TYPED);
  assert.ok(typeof result.body === 'string', result.error);
  const [n1, n2] = JSON.parse(result.body).writes.map((w) => w.value);
  assert.equal(n1.text, 'docs thumb thread test');
  assert.deepEqual(n1.embed, p1.embed);
  const cid1 = await recordCid(n1);
  assert.notEqual(cid1, original);
  assert.equal(n2.reply.root.cid, cid1);
  assert.equal(n2.reply.parent.cid, cid1);
});

test('refs that do not match the original record CID are refused', async () => {
  const f = thumbFixture();
  // The JSON-form CID of post 1, which the old encoder would have produced.
  f.writes[1].value.reply.parent.cid =
    'bafyreidg3eaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const result = await rewriteApplyWrites(JSON.stringify(f), THUMB_TYPED);
  assert.equal(result.error, REF_ERROR);
  assert.equal(result.body, undefined);
});

test('refs are matched by rkey when the request repo is a handle', async () => {
  const f = thumbFixture();
  f.repo = 'tonyc.example';
  const result = await rewriteApplyWrites(JSON.stringify(f), THUMB_TYPED);
  assert.ok(typeof result.body === 'string', result.error);
  const [p1, p2] = JSON.parse(result.body).writes.map((w) => w.value);
  assert.equal(p2.reply.parent.cid, await recordCid(p1));
  assert.equal(p2.reply.root.cid, await recordCid(p1));
});

test('a thread with no markup in post 1 keeps its refs when only post 2 changes', async () => {
  const f = thumbFixture();
  f.writes[0].value.text = 'plain first post';
  delete f.writes[0].value.facets;
  f.writes[1].value.text = 'see [x](https://example.com/x)';
  f.writes[1].value.facets = [
    {
      index: { byteStart: 8, byteEnd: 29 },
      features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://example.com/x' }],
    },
  ];
  const result = await rewriteApplyWrites(JSON.stringify(f), [
    [],
    [{ text: 'x', url: 'https://example.com/x' }],
  ]);
  assert.ok(typeof result.body === 'string', result.error);
  const [, p2] = JSON.parse(result.body).writes.map((w) => w.value);
  assert.equal(p2.text, 'see x');
  // Post 1 is unchanged, so the refs to it are left as bsky.app set them.
  assert.equal(p2.reply.parent.cid, THUMB_BSKY_CID);
});
