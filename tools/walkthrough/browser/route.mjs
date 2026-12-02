import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CLEARSKY_HOST, clearskyResponse } from '../fake/clearsky.mjs';
import { imageJpeg } from '../world/images.mjs';

/**
 * Request routing for the walkthrough. Every request the browser makes goes through
 * `installRoutes`: bsky.app's own page and static assets load from the internet, XRPC, images
 * link cards and Clearsky's block lists are answered by the fake, telemetry gets a neutral local answer, and
 * everything else is aborted and reported as blocked (which fails the run).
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
  // (none needed yet; add `['host', 'why it is safe to drop']` entries as they turn up)
]);

/** The title and closing cards: `?title=…&line=…`, filled in by cards/card.html itself. */
const CARD_PATH = '/__walkthrough/card';
const CARD_HTML = fileURLToPath(new URL('../cards/card.html', import.meta.url));

const CARD_IMAGE_HOST = 'https://img.walkthrough.test/';

/**
 * Who answers a URL: `'page'` (the internet), `'page-card'` (a title card from cards/card.html), `'fake-xrpc'`, `'fake-image'`, `'fake-card'`,
 * `'fake-clearsky'` (any path on Clearsky's API host; fake/clearsky.mjs),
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
  if (hostname === 'bsky.app' && pathname === CARD_PATH) return 'page-card';
  if (PAGE_HOSTS.has(hostname)) return 'page';
  if (hostname === 'cdn.bsky.app' && pathname.startsWith('/img/')) return 'fake-image';
  if (hostname === 'cardyb.bsky.app' && pathname === '/v1/extract') return 'fake-card';
  if (hostname === 'cardyb.bsky.app' && pathname === '/v1/image') return 'fake-image';
  if (hostname === CLEARSKY_HOST) return 'fake-clearsky';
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
    nsid,
    params,
    body: parsedBody,
    auth: headers.authorization,
    contentType,
  };
}

/**
 * The photo for a CDN image URL, `cdn.bsky.app/img/<kind>/plain/<did>/<key>@jpeg` (any kind:
 * avatar, feed_thumbnail, feed_fullsize), or for a cardyb thumbnail proxy URL, as the JPEG
 * vendored for its key (world/images.mjs). A key with no vendored file throws, which the route
 * reports as a crash in the fake and fails the run.
 */
export function imageResponse(url) {
  const parsed = new URL(url);
  const key =
    parsed.hostname === 'cardyb.bsky.app'
      ? decodeURIComponent((parsed.searchParams.get('url') ?? '').split('/').pop() ?? '')
      : decodeURIComponent(parsed.pathname.split('/').at(-1)).replace(/@[a-z]+$/, '');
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
 * Error answers (status >= 400) from the fake that a normal run triggers on purpose, as
 * `{nsid, status, why}`. Every other 4xx/5xx answer, and any crash inside the fake, is reported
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
];

/** Does `expected` cover this answer? Its `params` must all match the request's. */
const isExpectedError = (request, status) =>
  EXPECTED_ERRORS.some(
    (e) =>
      e.nsid === request?.nsid &&
      e.status === status &&
      Object.entries(e.params ?? {}).every(([key, value]) => request.params?.[key] === value)
  );

/**
 * Route every request in `context`. `fake` is `createFakeBluesky(world)`; link cards come
 * from `world`. `onBlocked(url)` hears about every aborted unexpected request and
 * every WebSocket. `onFakeError(message)` hears about every unexpected error answer from the
 * fake and every throw inside it (which is answered with a 500), and about every request to a
 * Clearsky path the fake doesn't know (answered 404), so it fails the run as an unknown XRPC
 * method does.
 */
export async function installRoutes(
  context,
  fake,
  { world, onBlocked, onFakeError = (message) => console.error(`walkthrough: ${message}`) }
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
    const kind = classifyRequest(url);
    if (kind === 'page') return route.continue();
    if (kind === 'page-card') {
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: fs.readFileSync(CARD_HTML, 'utf8'),
      });
    }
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
    const checked = (parsed, status) => {
      if (status < 400 || status === 501 || isExpectedError(parsed, status)) return;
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
      checked(response.parsed, response.answer.status);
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
    if (kind === 'fake-clearsky') {
      let answer;
      try {
        answer = clearskyResponse(world, url);
      } catch (error) {
        return crashed(error);
      }
      if (!answer) {
        onFakeError(`${request.method()} ${url}: unknown Clearsky path`);
        return fulfillJson(route, request, { status: 404, json: { error: 'unknown path' } });
      }
      checked(undefined, answer.status);
      return fulfillJson(route, request, answer);
    }
    return fulfillJson(route, request, harmlessResponse(url));
  });
}
