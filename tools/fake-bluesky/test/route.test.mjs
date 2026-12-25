import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import {
  cardResponse,
  classifyRequest,
  harmlessResponse,
  imageResponse,
  installRoutes,
  NO_LOGIN_IDENTIFIER,
  xrpcRequest,
} from '../browser/route.mjs';
import { constellationResponse } from '../fake/constellation.mjs';
import { skylensResponse } from '../fake/skylens.mjs';
import { imageJpeg } from '../world/images.mjs';
import { TOPIC_FEED_PREFIX, createWorld } from '../world/world.mjs';

test('classifyRequest sorts URLs by who answers them', () => {
  const cases = {
    'https://bsky.app/': 'page',
    // A caller's own path (the walkthrough's title card) is an ordinary bsky.app page here.
    'https://bsky.app/__walkthrough/card?title=A&line=B': 'page',
    'https://pds.walkthrough.test/xrpc/x': 'fake-xrpc',
    'https://bsky.social/xrpc/x': 'fake-xrpc',
    'https://api.bsky.app/xrpc/x': 'fake-xrpc',
    'https://public.api.bsky.app/xrpc/x': 'fake-xrpc',
    'https://api.bsky.chat/xrpc/x': 'fake-xrpc',
    'https://oyster.us-east.host.bsky.network/xrpc/x': 'fake-xrpc',
    'https://cdn.bsky.app/img/avatar/plain/did/x@jpeg': 'fake-image',
    'https://cardyb.bsky.app/v1/extract?url=x': 'fake-card',
    'https://video.bsky.app/watch/did%3Aplc%3Ax/ridge-sunrise/thumbnail.jpg': 'fake-image',
    'https://video.bsky.app/watch/did%3Aplc%3Ax/bafkrei/playlist.m3u8': 'drop',
    'https://video.cdn.bsky.app/hls/x/video0.ts': 'drop',
    'https://redflag.ps/x': 'blocked',
    'https://api.clearsky.app/api/v1/anon/lists/fun-facts': 'blocked',
    'https://skylens.redflag.ps/stats.json': 'fake-skylens',
    'https://skylens.redflag.ps/anything': 'fake-skylens',
    'http://skylens.redflag.ps/stats.json': 'blocked',
    'https://constellation.microcosm.blue/links/count?target=x': 'fake-constellation',
    'https://constellation.microcosm.blue/anything': 'fake-constellation',
    'http://constellation.microcosm.blue/links/count': 'blocked',
    'https://surreal.cloud/x': 'blocked',
    'https://example.org/': 'blocked',
  };
  for (const [url, expected] of Object.entries(cases)) {
    assert.equal(classifyRequest(url), expected, url);
  }
});

test('classifyRequest: static assets pass, telemetry is harmless, non-XRPC on API hosts is blocked', () => {
  assert.equal(classifyRequest('https://web-cdn.bsky.app/static/_expo/static/js/x.js'), 'page');
  assert.equal(classifyRequest('https://bsky.app/profile/orla.test'), 'page');
  assert.equal(classifyRequest('https://bsky.app/__walkthrough/other'), 'page');
  assert.equal(classifyRequest('https://example.org/__walkthrough/card'), 'blocked');
  assert.equal(classifyRequest('https://events.bsky.app/t'), 'harmless');
  assert.equal(classifyRequest('https://ip.bsky.app/geolocation'), 'harmless');
  assert.equal(classifyRequest('https://cardyb.bsky.app/v1/image?url=x'), 'fake-image');
  assert.equal(classifyRequest('https://bsky.social/'), 'blocked');
  assert.equal(classifyRequest('https://bsky.app/xrpc/x'), 'blocked');
  // Video embeds (withVideo): the poster is answered, bsky.app's HLS player is dropped
  assert.equal(classifyRequest('https://video.bsky.app/watch/x/playlist.m3u8'), 'drop');
  assert.equal(classifyRequest('https://video.bsky.app/watch/x/y/thumbnail.jpg'), 'fake-image');
});

test('xrpcRequest parses the NSID and turns repeated query keys into arrays', () => {
  const req = xrpcRequest({
    url: 'https://pds.walkthrough.test/xrpc/app.bsky.actor.getProfiles?actors=a&actors=b&limit=3',
    method: 'GET',
    headers: {},
  });
  assert.equal(req.nsid, 'app.bsky.actor.getProfiles');
  assert.deepEqual(req.params, { actors: ['a', 'b'], limit: '3' });

  const post = xrpcRequest({
    url: 'https://pds.walkthrough.test/xrpc/com.atproto.repo.createRecord',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: Buffer.from('{"a":1}'),
  });
  assert.deepEqual(post.body, { a: 1 });

  const blob = xrpcRequest({
    url: 'https://pds.walkthrough.test/xrpc/com.atproto.repo.uploadBlob',
    method: 'POST',
    headers: { 'content-type': 'image/png' },
    body: Buffer.from([1, 2, 3]),
  });
  assert.equal(blob.contentType, 'image/png');
  assert.equal(blob.body.length, 3);
});

test('xrpcRequest says which server was asked, and with what login', () => {
  const url = 'https://api.bsky.app/xrpc/app.bsky.feed.searchPostsV2?limit=1';
  const signedOut = xrpcRequest({ url, method: 'GET', headers: {} });
  assert.equal(signedOut.host, 'api.bsky.app');
  assert.equal(signedOut.auth, undefined);
  const headers = { authorization: 'Bearer x' };
  assert.equal(xrpcRequest({ url, method: 'GET', headers }).auth, 'Bearer x');
});

const JPEG_START = [0xff, 0xd8, 0xff];

test('imageResponse serves the vendored JPEG for every kind of image URL', () => {
  const cdn = (kind, key) => `https://cdn.bsky.app/img/${kind}/plain/did:plc:x/${key}@jpeg`;
  for (const [kind, key] of [
    ['avatar', 'orla-finch'],
    ['avatar_thumbnail', 'orla-finch'],
    ['feed_thumbnail', 'ridge-sunrise'],
    ['feed_fullsize', 'ridge-sunrise'],
  ]) {
    const answer = imageResponse(cdn(kind, key));
    assert.equal(answer.status, 200);
    assert.equal(answer.contentType, 'image/jpeg');
    assert.deepEqual([...answer.body.subarray(0, 3)], JPEG_START);
    assert.ok(answer.body.equals(imageJpeg(key)), `${kind} ${key}`);
  }
});

test('imageResponse serves a video poster from the key in its path', () => {
  const answer = imageResponse(
    'https://video.bsky.app/watch/did%3Aplc%3Ax/ridge-sunrise/thumbnail.jpg'
  );
  assert.equal(answer.status, 200);
  assert.ok(answer.body.equals(imageJpeg('ridge-sunrise')));
});

test('imageResponse throws for a key with no vendored file, never drawing a stand-in', () => {
  assert.throws(
    () => imageResponse('https://cdn.bsky.app/img/avatar/plain/did:plc:x/nobody-here@jpeg'),
    /No vendored image for key "nobody-here"/
  );
  assert.throws(
    () => imageResponse('https://cdn.bsky.app/img/banner/plain/did:plc:x/orla-finch-banner@jpeg'),
    /No vendored image/
  );
  assert.throws(
    () =>
      imageResponse(
        'https://cardyb.bsky.app/v1/image?url=' +
          encodeURIComponent('https://img.walkthrough.test/nothing')
      ),
    /No vendored image for key "nothing"/
  );
});

test('cardResponse answers from world.linkCards, with an error for unknown URLs', () => {
  const world = createWorld();
  world.linkCards.set('https://notes.example.test/a', {
    title: 'A note',
    description: 'About things',
    imageKey: 'plant-swap-map',
  });
  const known = cardResponse(
    world,
    'https://cardyb.bsky.app/v1/extract?url=' + encodeURIComponent('https://notes.example.test/a')
  );
  assert.equal(known.status, 200);
  assert.equal(known.json.title, 'A note');
  assert.equal(known.json.error, '');
  assert.equal(classifyRequest(known.json.image), 'fake-image');
  // The page decodes the proxy's answer itself (createImageBitmap in src/markdownLinks/thumb.js),
  // so it must be a raster image: the vendored JPEG.
  const thumb = imageResponse(known.json.image);
  assert.equal(thumb.contentType, 'image/jpeg');
  assert.ok(thumb.body.equals(imageJpeg('plant-swap-map')));

  const unknown = cardResponse(
    world,
    'https://cardyb.bsky.app/v1/extract?url=https%3A%2F%2Fx.test'
  );
  assert.notEqual(unknown.json.error, '');
  assert.equal(unknown.json.title, '');
});

test('harmlessResponse gives telemetry hosts a neutral answer', () => {
  assert.equal(harmlessResponse('https://events.bsky.app/t').status, 202);
  assert.deepEqual(harmlessResponse('https://live-events.workers.bsky.app/config').json, {
    feeds: [],
  });
});

test('installRoutes reports and closes every WebSocket', async () => {
  let wsHandler;
  const context = {
    route: async () => {},
    routeWebSocket: async (pattern, handler) => {
      assert.ok(pattern.test('wss://anything.example/socket'));
      wsHandler = handler;
    },
  };
  const blocked = [];
  await installRoutes(context, {}, { world: createWorld(), onBlocked: (url) => blocked.push(url) });
  let closed = false;
  wsHandler({ url: () => 'wss://events.example/socket', close: () => (closed = true) });
  assert.deepEqual(blocked, ['wss://events.example/socket']);
  assert.equal(closed, true);
});

test('installRoutes answers a URL from extraRoutes before the shared routing, and only that URL', async () => {
  let handler;
  const context = {
    route: async (pattern, fn) => (handler = fn),
    routeWebSocket: async () => {},
  };
  const extraRoutes = (url) =>
    url === 'https://bsky.app/__extra'
      ? { status: 200, contentType: 'text/plain', body: 'hi' }
      : undefined;
  await installRoutes(context, {}, { world: createWorld(), onBlocked: () => {}, extraRoutes });
  const send = async (url) => {
    const result = {};
    await handler({
      request: () => ({ url: () => url, method: () => 'GET', headers: () => ({}) }),
      fulfill: async (response) => (result.fulfilled = response),
      continue: async () => (result.continued = true),
    });
    return result;
  };
  assert.deepEqual((await send('https://bsky.app/__extra')).fulfilled, {
    status: 200,
    contentType: 'text/plain',
    body: 'hi',
  });
  assert.equal((await send('https://bsky.app/__other')).continued, true);
});

/** A route handler for `installRoutes`, plus what it fulfilled and reported. */
async function routeWith(fake, world = createWorld()) {
  let handler;
  const context = {
    route: async (pattern, fn) => (handler = fn),
    routeWebSocket: async () => {},
  };
  const errors = [];
  await installRoutes(context, fake, {
    world,
    onBlocked: () => {},
    onFakeError: (message) => errors.push(message),
  });
  const send = async (url, body) => {
    let fulfilled;
    await handler({
      request: () => ({
        url: () => url,
        method: () => (body ? 'POST' : 'GET'),
        headers: () => (body ? { 'content-type': 'application/json' } : {}),
        postDataBuffer: () => (body ? Buffer.from(JSON.stringify(body)) : null),
      }),
      fulfill: async (response) => (fulfilled = response),
    });
    return fulfilled;
  };
  return { send, errors };
}

test('installRoutes answers 500 and reports a handler that throws', async () => {
  const { send, errors } = await routeWith({
    handle: () => {
      throw new Error('boom');
    },
  });
  const res = await send('https://pds.walkthrough.test/xrpc/app.bsky.feed.getTimeline');
  assert.equal(res.status, 500);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /getTimeline/);
  assert.match(errors[0], /boom/);
});

test('installRoutes reports a 4xx answer, naming the endpoint', async () => {
  const { send, errors } = await routeWith({
    handle: () => ({ status: 400, json: { error: 'InvalidRequest' } }),
  });
  const res = await send('https://pds.walkthrough.test/xrpc/app.bsky.feed.getPosts');
  assert.equal(res.status, 400);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /getPosts.*400/);
});

test('installRoutes does not report a 2xx answer or a 501 (the fake logs it)', async () => {
  const { send, errors } = await routeWith({
    handle: ({ nsid }) =>
      nsid === 'unknown.thing' ? { status: 501, json: {} } : { status: 200, json: {} },
  });
  await send('https://pds.walkthrough.test/xrpc/app.bsky.feed.getTimeline');
  await send('https://pds.walkthrough.test/xrpc/unknown.thing');
  assert.deepEqual(errors, []);
});

test('installRoutes does not report an expected error, but reports the same endpoint otherwise', async () => {
  const { send, errors } = await routeWith({ handle: () => ({ status: 400, json: {} }) });
  const resolve = 'https://pds.walkthrough.test/xrpc/com.atproto.identity.resolveHandle?handle=';
  await send(`${resolve}mod-authority.test`);
  assert.deepEqual(errors, []);
  await send(`${resolve}someone-else.test`);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /someone-else/);
});

test('installRoutes expects a missing feed for a trending topic only, and no other error', async () => {
  let error = 'UnknownFeed';
  const { send, errors } = await routeWith({
    handle: () => ({ status: 400, json: { error } }),
  });
  const getFeed = 'https://pds.walkthrough.test/xrpc/app.bsky.feed.getFeed?feed=';
  await send(getFeed + encodeURIComponent(`${TOPIC_FEED_PREFIX}111`));
  assert.deepEqual(errors, []);
  await send(getFeed + encodeURIComponent('at://did:plc:x/app.bsky.feed.generator/111'));
  assert.equal(errors.length, 1);
  error = 'InvalidRequest';
  await send(getFeed + encodeURIComponent(`${TOPIC_FEED_PREFIX}111`));
  assert.equal(errors.length, 2);
});

test('installRoutes expects the failed login of NO_LOGIN_IDENTIFIER, and only that one', async () => {
  const { send, errors } = await routeWith({ handle: () => ({ status: 401, json: {} }) });
  const login = 'https://pds.walkthrough.test/xrpc/com.atproto.server.createSession';
  await send(login, { identifier: NO_LOGIN_IDENTIFIER, password: 'x' });
  assert.deepEqual(errors, []);
  await send(login, { identifier: 'demo.test', password: 'x' });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /createSession/);
});

test('installRoutes answers 500 and reports a throw in the image and card handlers', async () => {
  const { send, errors } = await routeWith({ handle: () => ({ status: 200, json: {} }) });
  // A malformed percent escape makes decodeURIComponent throw in the handlers.
  const image = await send('https://cdn.bsky.app/img/avatar/plain/%E0%A4%A');
  assert.equal(image.status, 500);
  assert.equal(errors.length, 1);
});

test('installRoutes serves vendored photos and fails the run for a key with none', async () => {
  const { send, errors } = await routeWith({ handle: () => ({ status: 200, json: {} }) });
  const photo = await send(
    'https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:x/teapot-sketch@jpeg'
  );
  assert.equal(photo.status, 200);
  assert.equal(photo.headers['content-type'], 'image/jpeg');
  assert.ok(photo.body.equals(imageJpeg('teapot-sketch')));
  assert.deepEqual(errors, []);
  const missing = await send('https://cdn.bsky.app/img/avatar/plain/did:plc:x/no-such-key@jpeg');
  assert.equal(missing.status, 500);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /No vendored image for key "no-such-key"/);
});

test('installRoutes answers Skylens most-blocked lists from the world', async () => {
  const world = createWorld();
  world.skylens.all.push({ handle: 'rafferty.test', blockCount: 4210 });
  world.skylens.recent.push({ handle: 'calder.test', blockCount: 312 });
  const { send, errors } = await routeWith({ handle: () => ({ status: 200, json: {} }) }, world);
  const res = await send('https://skylens.redflag.ps/stats.json');
  assert.equal(res.status, 200);
  const body = JSON.parse(res.body);
  // The script reads teasers.alltime.blocked and top.blocked24h, each [[did, count], ...]
  // (src/StateManager.js, handleBlockListResponse).
  assert.deepEqual(body.teasers.alltime.blocked, [[world.resolve('rafferty.test'), 4210]]);
  assert.deepEqual(body.top.blocked24h, [[world.resolve('calder.test'), 312]]);
  assert.equal(typeof body.generated, 'number');
  assert.deepEqual(errors, []);
});

test('skylensResponse gives empty lists for the base world and null for unknown paths', () => {
  const world = createWorld();
  const answer = skylensResponse(world, 'https://skylens.redflag.ps/stats.json');
  assert.deepEqual(answer.json.teasers.alltime.blocked, []);
  assert.deepEqual(answer.json.top.blocked24h, []);
  assert.equal(skylensResponse(world, 'https://skylens.redflag.ps/stats7d.json'), null);
  assert.equal(skylensResponse(world, 'https://example.org/stats.json'), null);
});

test('installRoutes fails the run for an unknown Skylens path', async () => {
  const { send, errors } = await routeWith({ handle: () => ({ status: 200, json: {} }) });
  const res = await send('https://skylens.redflag.ps/stats7d.json');
  assert.equal(res.status, 404);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /unknown Skylens path/);
  assert.match(errors[0], /stats7d/);
});

const blockCountUrl = (target, { collection = 'app.bsky.graph.block', path = '.subject' } = {}) =>
  `https://constellation.microcosm.blue/links/count?${new URLSearchParams({ target, collection, path })}`;

test('installRoutes answers Constellation block counts from the world', async () => {
  const world = createWorld();
  const rafferty = world.resolve('rafferty.test');
  world.blockCounts.set(rafferty, 21439);
  const { send, errors } = await routeWith({ handle: () => ({ status: 200, json: {} }) }, world);
  const res = await send(blockCountUrl(rafferty));
  assert.equal(res.status, 200);
  // The script reads `total` (src/blockCounts.js)
  assert.deepEqual(JSON.parse(res.body), { total: 21439 });
  const unknown = await send(blockCountUrl(world.resolve('calder.test')));
  assert.deepEqual(JSON.parse(unknown.body), { total: 0 });
  assert.deepEqual(errors, []);
});

test('installRoutes answers Constellation follower counts from the world', async () => {
  const world = createWorld();
  const rafferty = world.resolve('rafferty.test');
  world.blockCounts.set(rafferty, 4356);
  world.followerCounts.set(rafferty, 13068);
  const { send, errors } = await routeWith({ handle: () => ({ status: 200, json: {} }) }, world);
  const follow = { collection: 'app.bsky.graph.follow' };
  const res = await send(blockCountUrl(rafferty, follow));
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { total: 13068 });
  const unknown = await send(blockCountUrl(world.resolve('calder.test'), follow));
  assert.deepEqual(JSON.parse(unknown.body), { total: 0 });
  assert.deepEqual(errors, []);
});

test('constellationResponse gives 0 for unknown accounts and null for other requests', () => {
  const world = createWorld();
  assert.deepEqual(constellationResponse(world, blockCountUrl('did:plc:nobody')).json, {
    total: 0,
  });
  assert.equal(
    constellationResponse(world, 'https://constellation.microcosm.blue/links?target=x'),
    null
  );
  assert.equal(
    constellationResponse(world, blockCountUrl('did:plc:x', { collection: 'app.bsky.feed.like' })),
    null
  );
  assert.equal(constellationResponse(world, blockCountUrl('did:plc:x', { path: '.other' })), null);
  assert.equal(
    constellationResponse(
      world,
      blockCountUrl('did:plc:x', { collection: 'app.bsky.graph.follow', path: '.other' })
    ),
    null
  );
  assert.equal(constellationResponse(world, 'https://example.org/links/count?target=x'), null);
});

test('installRoutes fails the run for an unknown Constellation path', async () => {
  const { send, errors } = await routeWith({ handle: () => ({ status: 200, json: {} }) });
  const res = await send('https://constellation.microcosm.blue/links/all?target=x');
  assert.equal(res.status, 404);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /unknown Constellation request/);
  assert.match(errors[0], /links\/all/);
});
