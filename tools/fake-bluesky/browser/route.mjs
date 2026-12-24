import { Buffer } from 'node:buffer';
import { CONSTELLATION_HOST, constellationResponse } from '../fake/constellation.mjs';
import { SKYLENS_HOST, skylensResponse } from '../fake/skylens.mjs';
import { imageJpeg } from '../world/images.mjs';
import { TOPIC_FEED_PREFIX } from '../world/world.mjs';

/**
 * Request routing for the fake Bluesky. Every request the browser makes goes through
 * `installRoutes`: bsky.app's own page and static assets load from the internet, XRPC, images
 * link cards, Skylens' most-blocked lists and Constellation's block counts are answered by the
 * fake, telemetry gets a neutral
 * local answer, and everything else is aborted and reported as blocked (which fails the run).
 */

/** Hosts whose `/xrpc/` paths the fake answers (see ENDPOINTS.md, "Hosts"). */
const XRPC_HOSTS = new Set([
  'pds.walkthrough.test',
  'bsky.social',
  'api.bsky.app',
  'public.api.bsky.app',
  'api.bsky.chat',
]);
/** Any real PDS, e.g. `oyster.us-east.host.bsky.network`. */
const PDS_HOST = /\.host\.bsky\.network$/;

/** bsky.app's page and static bundles: loaded from the internet, carry no credential. */
const PAGE_HOSTS = new Set(['bsky.app', 'web-cdn.bsky.app']);

/** Analytics, feature flags and config: answered locally by `harmlessResponse`. */
const HARMLESS_HOSTS = new Set([
  'events.bsky.app',
  'ip.bsky.app',
  'app-config.workers.bsky.app',
  'live-events.workers.bsky.app',
]);

/**
 * Third-party noise bsky.app may load that is safe to drop: aborted without failing the run.
 * Each entry says what it is. Nothing here is answered or let through.
 */
const SILENT_DROP_HOSTS = new Map([
  // Add `['host', 'why it is safe to drop']` entries as they turn up.
  [
    'video.bsky.app',
    "video embeds' HLS playlists and subtitles (the fake has no video; posters are answered)",
  ],
  ['video.cdn.bsky.app', 'video segments behind video.bsky.app (the fake has no video)'],
]);

const CARD_IMAGE_HOST = 'https://img.walkthrough.test/';

/**
 * Who answers a URL: `'page'` (the internet), `'fake-xrpc'`, `'fake-image'`, `'fake-card'`,
 * `'fake-skylens'` (any path on Skylens' host; fake/skylens.mjs), `'fake-constellation'` (any
 * path on Constellation's host; fake/constellation.mjs),
 * `'harmless'` (a local neutral answer), `'drop'` (silently aborted noise) or `'blocked'`.
 */
export function classifyRequest(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return 'blocked';
  }
  const { protocol, hostname, pathname } = parsed;
  if (protocol !== 'https:') return 'blocked';
  if (pathname.startsWith('/xrpc/')) {
    return XRPC_HOSTS.has(hostname) || PDS_HOST.test(hostname) ? 'fake-xrpc' : 'blocked';
  }
  if (PAGE_HOSTS.has(hostname)) return 'page';
  if (hostname === 'cdn.bsky.app' && pathname.startsWith('/img/')) return 'fake-image';
  if (hostname === 'cardyb.bsky.app' && pathname === '/v1/extract') return 'fake-card';
  if (hostname === 'cardyb.bsky.app' && pathname === '/v1/image') return 'fake-image';
  // A video embed's poster is a photo; the rest of video.bsky.app is in SILENT_DROP_HOSTS.
  if (hostname === 'video.bsky.app' && /^\/watch\/.+\/thumbnail\.jpg$/.test(pathname)) {
    return 'fake-image';
  }
  if (hostname === SKYLENS_HOST) return 'fake-skylens';
  if (hostname === CONSTELLATION_HOST) return 'fake-constellation';
  if (HARMLESS_HOSTS.has(hostname)) return 'harmless';
  if (SILENT_DROP_HOSTS.has(hostname)) return 'drop';
  return 'blocked';
}

/** A request for `fake.handle()`: query as an object (repeated keys as arrays), parsed body. */
export function xrpcRequest({ url, method, headers, body }) {
  const parsed = new URL(url);
  const nsid = parsed.pathname.slice('/xrpc/'.length);
  const params = {};
  for (const [key, value] of parsed.searchParams) {
    if (!Object.hasOwn(params, key)) params[key] = value;
    else if (Array.isArray(params[key])) params[key].push(value);
    else params[key] = [params[key], value];
  }
  const contentType = headers['content-type'];
  let parsedBody;
  if (body && body.length > 0) {
    parsedBody = contentType?.includes('json') ? JSON.parse(body.toString('utf8')) : body;
  }
  return {
    method,
    host: parsed.hostname,
    nsid,
    params,
    body: parsedBody,
    auth: headers.authorization,
    contentType,
  };
}

/**
 * The photo for a CDN image URL, `cdn.bsky.app/img/<kind>/plain/<did>/<key>@jpeg` (any kind:
 * avatar, feed_thumbnail, feed_fullsize), a video poster URL
 * (`video.bsky.app/watch/<did>/<key>/thumbnail.jpg`) or a cardyb thumbnail proxy URL, as the JPEG
 * vendored for its key (world/images.mjs). A key with no vendored file throws, which the route
 * reports as a crash in the fake and fails the run.
 */
export function imageResponse(url) {
  const parsed = new URL(url);
  let key;
  if (parsed.hostname === 'cardyb.bsky.app') {
    key = decodeURIComponent((parsed.searchParams.get('url') ?? '').split('/').pop() ?? '');
  } else if (parsed.hostname === 'video.bsky.app') {
    // `/watch/<did>/<key>/thumbnail.jpg` (fake/views.mjs, mediaView)
    key = decodeURIComponent(parsed.pathname.split('/').at(-2));
  } else {
    key = decodeURIComponent(parsed.pathname.split('/').at(-1)).replace(/@[a-z]+$/, '');
  }
  return { status: 200, contentType: 'image/jpeg', body: imageJpeg(key) };
}

/**
 * cardyb's `/v1/extract` answer from `world.linkCards`. An unknown URL gets the same keys with
 * empty values and a non-empty `error`, which is how cardyb reports a page it can't preview.
 */
export function cardResponse(world, url) {
  const target = new URL(url).searchParams.get('url') ?? '';
  const card = world.linkCards.get(target);
  if (!card) {
    return {
      status: 200,
      json: {
        error: 'Unable to generate link preview',
        likely_type: '',
        url: '',
        title: '',
        description: '',
        image: '',
        icon: '',
      },
    };
  }
  const image = card.imageKey
    ? `https://cardyb.bsky.app/v1/image?url=${encodeURIComponent(CARD_IMAGE_HOST + card.imageKey)}`
    : '';
  return {
    status: 200,
    json: {
      error: '',
      likely_type: 'html',
      url: target,
      title: card.title,
      description: card.description ?? '',
      image,
      icon: '',
    },
  };
}

/** Neutral answers for telemetry and config hosts (ENDPOINTS.md, "Non-XRPC requests"). */
export function harmlessResponse(url) {
  const { hostname, pathname } = new URL(url);
  if (hostname === 'events.bsky.app') {
    if (pathname === '/t') return { status: 202, json: { success: true } };
    return { status: 200, json: { features: {} } };
  }
  if (hostname === 'ip.bsky.app') {
    return { status: 200, json: { city: '', countryCode: 'US', ip: '', regionCode: 'NY' } };
  }
  if (hostname === 'app-config.workers.bsky.app') {
    return { status: 200, json: { liveNow: { allow: [], exceptions: [] } } };
  }
  if (hostname === 'live-events.workers.bsky.app') return { status: 200, json: { feeds: [] } };
  return { status: 200, json: {} };
}

function corsHeaders(request) {
  // A credentialed request (bsky.app's analytics pings) needs its origin echoed, not `*`.
  const origin = request.headers().origin;
  return {
    'access-control-allow-origin': origin || '*',
    ...(origin && { 'access-control-allow-credentials': 'true', vary: 'Origin' }),
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
    // `*` doesn't cover `authorization`, so echo what the preflight asked for.
    'access-control-allow-headers':
      request.headers()['access-control-request-headers'] || 'authorization, content-type',
    'access-control-max-age': '600',
  };
}

function fulfillJson(route, request, { status, json }) {
  return route.fulfill({
    status,
    headers: { ...corsHeaders(request), 'content-type': 'application/json' },
    body: JSON.stringify(json ?? {}),
  });
}

/**
 * The identifier that makes the script's API login fail without failing the run (see
 * EXPECTED_ERRORS): `scriptSettings({ overrides: { atprotoIdentifier: NO_LOGIN_IDENTIFIER } })`.
 */
export const NO_LOGIN_IDENTIFIER = 'no-login.test';

/**
 * Error answers (status >= 400) from the fake that a normal run triggers on purpose, as
 * `{nsid, params?, body?, status, error?, why}` (a param or body value may be a function that tests
 * the request's; `error` is the answer's error name). Every other 4xx/5xx answer, and any crash inside the fake, is reported
 * through `onFakeError` and fails the scene, so a clip can't silently show something broken.
 * (A 501 for an unknown NSID is not listed: the fake records those itself, in `fake.unknown`.)
 */
export const EXPECTED_ERRORS = [
  {
    nsid: 'com.atproto.identity.resolveHandle',
    params: { handle: 'mod-authority.test' },
    status: 400,
    // bsky.app's own startup code resolves this handle on every load, to find an extra
    // moderation authority for test environments, and ignores the failure (it `.catch`es it).
    // The fake has no such account, as the real service wouldn't. Checked in the bundle
    // (index-*.js, 2026-12-01).
    why: 'bsky.app looks up a test-only moderation authority on each load and ignores the failure',
  },
  {
    nsid: 'com.atproto.server.createSession',
    body: { identifier: NO_LOGIN_IDENTIFIER },
    status: 401,
    // The script's own API client logs in with this identifier when a test sets it to check
    // what the script does without a working login; the fake rejects it as bsky.social would.
    why: "a test of the script's failed API login (scriptSettings identifier NO_LOGIN_IDENTIFIER)",
  },
  {
    nsid: 'app.bsky.feed.getFeed',
    params: { feed: (uri) => uri?.startsWith(TOPIC_FEED_PREFIX) },
    status: 400,
    error: 'UnknownFeed',
    // Bluesky deletes a trending topic's feed some days after the topic ends (UnknownFeed); the
    // script then ends the topic. A test deletes the feed from `world.topicFeeds`.
    why: "a trending topic's feed that no longer exists",
  },
];

const matchesAll = (wanted, actual) =>
  Object.entries(wanted ?? {}).every(([key, value]) =>
    typeof value === 'function' ? value(actual?.[key]) : actual?.[key] === value
  );

/** Is this answer listed? An entry's `params` and `body` must all match the request's. */
const isExpectedError = (request, status, error) =>
  EXPECTED_ERRORS.some(
    (e) =>
      e.nsid === request?.nsid &&
      e.status === status &&
      (e.error === undefined || e.error === error) &&
      matchesAll(e.params, request.params) &&
      matchesAll(e.body, request.body)
  );

/**
 * Route every request in `context`. `fake` is `createFakeBluesky(world)`; link cards come
 * from `world`. `onBlocked(url)` hears about every aborted unexpected request and
 * every WebSocket. `onFakeError(message)` hears about every unexpected error answer from the
 * fake and every throw inside it (which is answered with a 500), and about every request to a
 * Skylens or Constellation path the fake doesn't know (answered 404), so it fails the run as an
 * unknown XRPC method does.
 *
 * `extraRoutes(url)` lets a caller answer URLs of its own (the walkthrough's title cards). It runs
 * before the shared routing, and returns a `route.fulfill` response (`{status, contentType, body}`)
 * to answer the URL, or `undefined` to leave it to the shared routing. The shared router knows no
 * caller-specific paths: such a URL is otherwise classified like any other (a bsky.app path is
 * `'page'`).
 */
export async function installRoutes(
  context,
  fake,
  {
    world,
    onBlocked,
    extraRoutes,
    onFakeError = (message) => console.error(`fake-bluesky: ${message}`),
  }
) {
  // `context.route` doesn't see WebSockets. None is expected (recon saw none), so any socket
  // is reported as blocked, which fails the run, and closed without reaching a server.
  await context.routeWebSocket(/.*/, (ws) => {
    onBlocked(ws.url());
    ws.close();
  });
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = request.url();
    const extra = extraRoutes?.(url);
    if (extra) return route.fulfill(extra);
    const kind = classifyRequest(url);
    if (kind === 'page') return route.continue();
    if (kind === 'blocked' || kind === 'drop') {
      if (kind === 'blocked') onBlocked(url);
      return route.abort('blockedbyclient');
    }
    if (request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: corsHeaders(request) });
    }
    const crashed = (error) => {
      onFakeError(`${request.method()} ${url} crashed in the fake: ${error?.stack || error}`);
      return fulfillJson(route, request, {
        status: 500,
        json: { error: 'InternalServerError', message: String(error?.message || error) },
      });
    };
    const checked = (parsed, status, json) => {
      if (status < 400 || status === 501 || isExpectedError(parsed, status, json?.error)) return;
      onFakeError(`${request.method()} ${url} was answered ${status}`);
    };
    if (kind === 'fake-xrpc') {
      let response;
      try {
        const parsed = xrpcRequest({
          url,
          method: request.method(),
          headers: request.headers(),
          body: request.postDataBuffer() ?? Buffer.alloc(0),
        });
        response = { parsed, answer: fake.handle(parsed) };
      } catch (error) {
        return crashed(error);
      }
      checked(response.parsed, response.answer.status, response.answer.json);
      return fulfillJson(route, request, response.answer);
    }
    if (kind === 'fake-image') {
      let answer;
      try {
        answer = imageResponse(url);
      } catch (error) {
        return crashed(error);
      }
      checked(undefined, answer.status);
      return route.fulfill({
        status: answer.status,
        headers: { ...corsHeaders(request), 'content-type': answer.contentType },
        body: answer.body,
      });
    }
    if (kind === 'fake-card') {
      let answer;
      try {
        answer = cardResponse(world, url);
      } catch (error) {
        return crashed(error);
      }
      checked(undefined, answer.status);
      return fulfillJson(route, request, answer);
    }
    if (kind === 'fake-skylens') {
      let answer;
      try {
        answer = skylensResponse(world, url);
      } catch (error) {
        return crashed(error);
      }
      if (!answer) {
        onFakeError(`${request.method()} ${url}: unknown Skylens path`);
        return fulfillJson(route, request, { status: 404, json: { error: 'unknown path' } });
      }
      checked(undefined, answer.status);
      return fulfillJson(route, request, answer);
    }
    if (kind === 'fake-constellation') {
      let answer;
      try {
        answer = constellationResponse(world, url);
      } catch (error) {
        return crashed(error);
      }
      if (!answer) {
        onFakeError(`${request.method()} ${url}: unknown Constellation request`);
        return fulfillJson(route, request, { status: 404, json: { error: 'unknown path' } });
      }
      checked(undefined, answer.status);
      return fulfillJson(route, request, answer);
    }
    return fulfillJson(route, request, harmlessResponse(url));
  });
}
