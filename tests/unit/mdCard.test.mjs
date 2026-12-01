/* global Blob */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CARDYB_EXTRACT,
  CARD_MESSAGES,
  buildCard,
  embedHasMedia,
  linkDomain,
  withCardEmbed,
} from '../../src/markdownLinks/card.js';
import {
  dataUriSize,
  dataUriToBytes,
  fitWithin,
  searchQuality,
} from '../../src/markdownLinks/thumb.js';

const BLOB = { $type: 'blob', ref: { $link: 'bafk' }, mimeType: 'image/jpeg', size: 10 };
const GOOD = {
  error: '',
  title: 'GitHub',
  description: 'd',
  image: 'https://cardyb.bsky.app/v1/image?url=x',
  url: 'https://github.com/',
};

// Maps request URLs to {status, body}; a body of Error rejects.
function fakeFetch(routes) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    const route = routes[url] ?? { status: 404, body: '' };
    if (route.body instanceof Error) throw route.body;
    return {
      status: route.status,
      ok: route.status >= 200 && route.status < 300,
      text: async () => (typeof route.body === 'string' ? route.body : JSON.stringify(route.body)),
      json: async () => route.body,
      blob: async () => new Blob(['img']),
    };
  };
  fetch.calls = calls;
  return fetch;
}

function deps(routes, overrides = {}) {
  const uploads = [];
  return {
    uploads,
    fetch: fakeFetch(routes),
    prepareThumb: async () => ({ dataUri: 'data:image/jpeg;base64,AAAA', mime: 'image/jpeg' }),
    uploadBlob: async (dataUri, mime) => {
      uploads.push([dataUri, mime]);
      return { blob: BLOB };
    },
    ...overrides,
  };
}

const metaUrl = (u) => CARDYB_EXTRACT + encodeURIComponent(u);
const IMG = GOOD.image;

test('linkDomain strips www and falls back to the input', () => {
  assert.equal(linkDomain('https://www.example.com/a'), 'example.com');
  assert.equal(linkDomain('nonsense'), 'nonsense');
});

test('requests the encoded extract URL', async () => {
  const url = 'https://en.wikipedia.org/wiki/Foo_(bar)';
  const d = deps({ [metaUrl(url)]: { status: 200, body: GOOD }, [IMG]: { status: 200, body: '' } });
  await buildCard(url, d);
  assert.equal(d.fetch.calls[0], CARDYB_EXTRACT + encodeURIComponent(url));
});

test('builds a full card with thumb', async () => {
  const d = deps({
    [metaUrl('https://github.com')]: { status: 200, body: GOOD },
    [IMG]: { status: 200, body: '' },
  });
  const result = await buildCard('https://github.com', d);
  assert.deepEqual(result.external, {
    uri: 'https://github.com',
    title: 'GitHub',
    description: 'd',
    thumb: BLOB,
  });
  assert.deepEqual(d.uploads, [['data:image/jpeg;base64,AAAA', 'image/jpeg']]);
});

test('HTTP 400 is unreadable', async () => {
  const d = deps({
    [metaUrl('https://example.com')]: {
      status: 400,
      body: { error: 'Unable to generate link preview' },
    },
  });
  assert.deepEqual(await buildCard('https://example.com', d), {
    error:
      "Couldn't load a preview for example.com. Remove the ! before the link to post without choosing its card.",
  });
});

test('all-empty result is unreadable', async () => {
  const d = deps({
    [metaUrl('https://example.com')]: {
      status: 200,
      body: { error: '', title: '', description: '', image: '' },
    },
  });
  assert.deepEqual(await buildCard('https://example.com', d), {
    error: CARD_MESSAGES.unreadable('example.com'),
  });
});

test('non-empty error string with 200 is unreadable', async () => {
  const d = deps({
    [metaUrl('https://example.com')]: { status: 200, body: { ...GOOD, error: 'nope' } },
  });
  assert.deepEqual(await buildCard('https://example.com', d), {
    error: CARD_MESSAGES.unreadable('example.com'),
  });
});

test('missing title uses the URL, no image means no thumb or upload', async () => {
  const d = deps({
    [metaUrl('https://example.com')]: {
      status: 200,
      body: { error: '', title: '', description: 'd', image: '' },
    },
  });
  const result = await buildCard('https://example.com', d);
  assert.deepEqual(result.external, {
    uri: 'https://example.com',
    title: 'https://example.com',
    description: 'd',
  });
  assert.equal('thumb' in result.external, false);
  assert.equal(d.uploads.length, 0);
});

test('server errors, rate limits, network errors and bad JSON are unreachable', async () => {
  const u = 'https://example.com';
  const cases = [
    { status: 500, body: '' },
    { status: 429, body: '' },
    { status: 408, body: '' },
    { status: 200, body: 'not json' },
    { status: 0, body: new Error('network') },
  ];
  for (const route of cases) {
    const d = deps({ [metaUrl(u)]: route });
    assert.deepEqual(await buildCard(u, d), { error: CARD_MESSAGES.failed('example.com') });
  }
});

test('thumbnail failures still yield a card without thumb', async () => {
  const u = 'https://github.com';
  const meta = { [metaUrl(u)]: { status: 200, body: GOOD } };
  const variants = [
    deps({ ...meta, [IMG]: { status: 404, body: '' } }),
    deps({ ...meta, [IMG]: { status: 200, body: '' } }, { prepareThumb: async () => null }),
    deps(
      { ...meta, [IMG]: { status: 200, body: '' } },
      {
        prepareThumb: async () => {
          throw new Error('boom');
        },
      }
    ),
    deps(
      { ...meta, [IMG]: { status: 200, body: '' } },
      { uploadBlob: async () => ({ error: 'x', status: 400 }) }
    ),
    deps(
      { ...meta, [IMG]: { status: 200, body: '' } },
      { uploadBlob: async () => ({ error: 'x', status: 0 }) }
    ),
  ];
  for (const d of variants) {
    const result = await buildCard(u, d);
    assert.deepEqual(result.external, { uri: u, title: 'GitHub', description: 'd' });
  }
});

test('upload authorization failures block', async () => {
  const u = 'https://github.com';
  for (const status of [401, 403]) {
    const d = deps(
      { [metaUrl(u)]: { status: 200, body: GOOD }, [IMG]: { status: 200, body: '' } },
      { uploadBlob: async () => ({ error: 'x', status }) }
    );
    assert.deepEqual(await buildCard(u, d), { error: CARD_MESSAGES.failed('github.com') });
  }
});

test('embedHasMedia', () => {
  assert.equal(embedHasMedia({ $type: 'app.bsky.embed.images', images: [] }), true);
  assert.equal(
    embedHasMedia({
      $type: 'app.bsky.embed.recordWithMedia',
      record: {},
      media: { $type: 'app.bsky.embed.video' },
    }),
    true
  );
  assert.equal(
    embedHasMedia({
      $type: 'app.bsky.embed.external',
      external: { uri: 'https://media.tenor.com/abc.gif' },
    }),
    true
  );
  assert.equal(
    embedHasMedia({
      $type: 'app.bsky.embed.external',
      external: { uri: 'https://static.klipy.com/ii/abc/def.gif' },
    }),
    true
  );
  assert.equal(
    embedHasMedia({ $type: 'app.bsky.embed.external', external: { uri: 'https://example.com' } }),
    false
  );
  assert.equal(embedHasMedia({ $type: 'app.bsky.embed.record', record: {} }), false);
  assert.equal(embedHasMedia(undefined), false);
});

test('withCardEmbed', () => {
  const external = { uri: 'https://example.com', title: 't', description: '' };
  const wrapped = { $type: 'app.bsky.embed.external', external };
  assert.deepEqual(withCardEmbed(undefined, external), wrapped);
  assert.deepEqual(
    withCardEmbed({ $type: 'app.bsky.embed.external', external: { uri: 'old' } }, external),
    wrapped
  );
  const record = { uri: 'at://x', cid: 'y' };
  const recordEmbed = { $type: 'app.bsky.embed.record', record };
  const quoted = withCardEmbed(recordEmbed, external);
  assert.equal(quoted.record, recordEmbed);
  assert.equal(quoted.$type, 'app.bsky.embed.recordWithMedia');
  assert.equal(quoted.record.record, record);
  assert.deepEqual(quoted.media, wrapped);
  const again = withCardEmbed(
    { $type: 'app.bsky.embed.recordWithMedia', record: quoted.record, media: { $type: 'x' } },
    external
  );
  assert.equal(again.record, quoted.record);
  assert.deepEqual(again.media, wrapped);
});

test('fitWithin', () => {
  assert.deepEqual(fitWithin({ width: 4000, height: 1000 }, 2000), { width: 2000, height: 500 });
  assert.deepEqual(fitWithin({ width: 1200, height: 630 }, 2000), { width: 1200, height: 630 });
});

test('dataUriSize and searchQuality', async () => {
  assert.equal(dataUriSize('x'.repeat(8)), 6);
  const encode = async (quality) => 'x'.repeat(Math.round(quality * 1000));
  assert.equal(await searchQuality(encode, 60), 'x'.repeat(70));
  assert.equal(await searchQuality(async () => 'x'.repeat(1000), 60), null);
});

test('dataUriToBytes decodes the base64 payload', () => {
  assert.deepEqual([...dataUriToBytes('data:image/jpeg;base64,AQID')], [1, 2, 3]);
});
