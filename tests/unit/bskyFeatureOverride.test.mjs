/* global EventTarget, Response, Headers */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VIRTUALIZATION_FEATURE,
  disableFeaturesInJson,
  installFeatureOverride,
  injectFeatureOverride,
} from '../../src/bskyFeatureOverride.js';

const KEYS = [VIRTUALIZATION_FEATURE];

/** A feature as bsky.app's GrowthBook config has it: off by default, rules forcing it on. */
const betaFeature = () => ({
  defaultValue: false,
  rules: [
    { id: 'r1', condition: { did: { $inGroup: 'grp_1' } }, force: true },
    { id: 'r2', condition: { isBetaUser: true }, force: true },
  ],
});

const gbPayload = () => ({
  status: 200,
  features: {
    [VIRTUALIZATION_FEATURE]: betaFeature(),
    'post_view_counts:enable': betaFeature(),
    'live_now_beta:disable': { defaultValue: false },
  },
  dateUpdated: '2026-12-15T19:00:00.000Z',
});

test('turns off the feature in a /gb/ response, keeping its rules and the other features', () => {
  const before = gbPayload();
  const out = JSON.parse(disableFeaturesInJson(JSON.stringify(before), KEYS));
  const feature = out.features[VIRTUALIZATION_FEATURE];
  assert.equal(feature.defaultValue, false);
  assert.deepEqual(
    feature.rules.map((r) => [r.id, r.condition, r.force]),
    [
      ['r1', { did: { $inGroup: 'grp_1' } }, false],
      ['r2', { isBetaUser: true }, false],
    ]
  );
  assert.deepEqual(
    out.features['post_view_counts:enable'],
    before.features['post_view_counts:enable']
  );
  assert.deepEqual(out.features['live_now_beta:disable'], { defaultValue: false });
  assert.equal(out.dateUpdated, before.dateUpdated);
});

test("turns off the feature in the page's bootstrap config", () => {
  const bootstrap = {
    schemaVersion: 1,
    apiHost: 'https://events.bsky.app/gb',
    clientKey: 'sdk-x',
    fetchedAt: '2026-12-15T19:02:59.193Z',
    payload: gbPayload(),
  };
  const out = JSON.parse(disableFeaturesInJson(JSON.stringify(bootstrap), KEYS));
  assert.equal(
    out.payload.features[VIRTUALIZATION_FEATURE].rules.every((r) => r.force === false),
    true
  );
  assert.equal(out.payload.features['post_view_counts:enable'].rules[1].force, true);
  assert.deepEqual({ ...out, payload: undefined }, { ...bootstrap, payload: undefined });
});

test("turns off the feature in GrowthBook's localStorage cache", () => {
  const cache = [['https://events.bsky.app/gb||sdk-x', { data: gbPayload(), sse: false }]];
  const out = JSON.parse(disableFeaturesInJson(JSON.stringify(cache), KEYS));
  assert.equal(out[0][1].data.features[VIRTUALIZATION_FEATURE].rules[1].force, false);
  assert.equal(out[0][1].data.features['post_view_counts:enable'].rules[1].force, true);
});

test('a feature on by default and experiment rules are turned off too', () => {
  const payload = {
    features: {
      [VIRTUALIZATION_FEATURE]: {
        defaultValue: true,
        rules: [{ key: 'exp', variations: [false, true], weights: [0.5, 0.5] }, null],
      },
    },
  };
  const out = JSON.parse(disableFeaturesInJson(JSON.stringify(payload), KEYS));
  assert.equal(out.features[VIRTUALIZATION_FEATURE].defaultValue, false);
  assert.deepEqual(out.features[VIRTUALIZATION_FEATURE].rules[0].variations, [false, false]);
});

test('returns null when there is nothing to change', () => {
  // the feature is missing (renamed or retired)
  const missing = gbPayload();
  delete missing.features[VIRTUALIZATION_FEATURE];
  assert.equal(disableFeaturesInJson(JSON.stringify(missing), KEYS), null);
  // already off
  const off = {
    features: { [VIRTUALIZATION_FEATURE]: { defaultValue: false, rules: [{ force: false }] } },
  };
  assert.equal(disableFeaturesInJson(JSON.stringify(off), KEYS), null);
  // other shapes
  for (const text of ['{}', '[]', 'null', '42', '"text"', '{"features":[]}', '{"features":null}']) {
    assert.equal(disableFeaturesInJson(text, KEYS), null, text);
  }
  assert.equal(
    disableFeaturesInJson(JSON.stringify({ features: { [VIRTUALIZATION_FEATURE]: 'on' } }), KEYS),
    null
  );
});

test('malformed JSON is left alone, without throwing', () => {
  for (const text of ['', '{', 'not json', '{"features": {', undefined, null]) {
    assert.equal(disableFeaturesInJson(text, KEYS), null);
  }
});

// ----- the page function -----

function makeStorage(entries = {}) {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    map,
  };
}

/** The page's own Response, so patching its prototype doesn't touch Node's. */
const pageResponse = () => class PageResponse extends Response {};

/** A response as fetch gives it, with its URL. */
function fetched(ResponseClass, url, body, init) {
  const response = new ResponseClass(body, init);
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

function makeWindow({ bootstrap, storage = {}, respond, readyState = 'loading' } = {}) {
  const document = new EventTarget();
  document.readyState = readyState;
  const el = bootstrap === undefined ? null : { textContent: bootstrap };
  document.getElementById = (id) => (id === 'bsky-app-config' ? el : null);
  const calls = [];
  const win = {
    document,
    location: { href: 'https://bsky.app/' },
    URL,
    Headers,
    Response: pageResponse(),
    console: { warn() {} },
    localStorage: makeStorage(storage),
    fetch(...args) {
      calls.push(args);
      return Promise.resolve(respond ? respond(...args) : new Response('{}'));
    },
  };
  return { win, el, calls };
}

const install = (win) => installFeatureOverride(win, { features: KEYS }, disableFeaturesInJson);

test('rewrites the bootstrap config already in the page', () => {
  const { win, el } = makeWindow({ bootstrap: JSON.stringify({ payload: gbPayload() }) });
  install(win);
  const features = JSON.parse(el.textContent).payload.features;
  assert.equal(features[VIRTUALIZATION_FEATURE].rules[1].force, false);
  assert.equal(features['post_view_counts:enable'].rules[1].force, true);
});

test("rewrites GrowthBook's cache in localStorage, under bsky.app's storage prefix", () => {
  const key = 'bsky_features_cache\\gbFeaturesCache';
  const cache = JSON.stringify([['u', { data: gbPayload() }]]);
  const { win } = makeWindow({ storage: { [key]: cache, other: 'x' } });
  install(win);
  const out = JSON.parse(win.localStorage.getItem(key));
  assert.equal(out[0][1].data.features[VIRTUALIZATION_FEATURE].rules[1].force, false);
  assert.equal(win.localStorage.getItem('other'), 'x');
});

test('rewrites /gb/ responses and passes every other request through untouched', async () => {
  const gbResponse = new Response(JSON.stringify(gbPayload()), {
    headers: { 'content-type': 'application/json' },
  });
  const other = new Response(JSON.stringify(gbPayload()));
  const { win, calls } = makeWindow({
    respond: (url) => (String(url).includes('/gb/') ? gbResponse : other),
  });
  install(win);

  const init = { headers: { a: 'b' } };
  const res = await win.fetch('https://events.bsky.app/gb/api/features/sdk-x', init);
  assert.deepEqual(calls[0], ['https://events.bsky.app/gb/api/features/sdk-x', init]);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/json');
  const body = await res.json();
  assert.equal(body.features[VIRTUALIZATION_FEATURE].rules[1].force, false);
  assert.equal(body.features['post_view_counts:enable'].rules[1].force, true);

  // a URL object works too
  const viaUrl = await win.fetch(new URL('https://events.bsky.app/gb/api/features/sdk-x'));
  assert.notEqual(viaUrl, gbResponse);

  // not GrowthBook: the very same response
  assert.equal(await win.fetch('https://bsky.social/xrpc/app.bsky.feed.getTimeline'), other);
  assert.equal(await win.fetch('https://events.bsky.app/t'), other);
});

test('a /gb/ response that is not JSON, or an error, comes back as it was', async () => {
  const notJson = new Response('<html>');
  const failed = new Response('{}', { status: 500 });
  let next = notJson;
  const { win } = makeWindow({ respond: () => next });
  install(win);
  assert.equal(await win.fetch('https://events.bsky.app/gb/api/features/x'), notJson);
  next = failed;
  assert.equal(await win.fetch('https://events.bsky.app/gb/api/features/x'), failed);
});

test('rewrites /gb/ bodies read with json() or text(), even through a fetch saved earlier', async () => {
  // GrowthBook keeps the fetch it saw when bsky.app's bundle started: when the script runs
  // later than that, the fetch wrapper never sees its request, but the body is still read
  const { win } = makeWindow({ readyState: 'complete' });
  install(win);
  const gbUrl = 'https://events.bsky.app/gb/api/features/sdk-x';
  const body = JSON.stringify(gbPayload());

  const json = await fetched(win.Response, gbUrl, body).json();
  assert.equal(json.features[VIRTUALIZATION_FEATURE].rules[1].force, false);
  assert.equal(json.features['post_view_counts:enable'].rules[1].force, true);
  const text = JSON.parse(await fetched(win.Response, gbUrl, body).text());
  assert.equal(text.features[VIRTUALIZATION_FEATURE].rules[1].force, false);

  // Other URLs, errors and bodies that are not feature JSON are read as they are
  const other = await fetched(win.Response, 'https://bsky.social/xrpc/x', body).json();
  assert.equal(other.features[VIRTUALIZATION_FEATURE].rules[1].force, true);
  const failed = await fetched(win.Response, gbUrl, body, { status: 500 }).json();
  assert.equal(failed.features[VIRTUALIZATION_FEATURE].rules[1].force, true);
  assert.equal(await fetched(win.Response, gbUrl, 'plain').text(), 'plain');
  await assert.rejects(fetched(win.Response, gbUrl, '{').json(), SyntaxError);

  // Node's own Response is untouched
  assert.equal(Response.prototype.json, pageResponse().prototype.json);
});

test('says whether it ran before the page was parsed', () => {
  const early = makeWindow();
  install(early.win);
  assert.equal(early.win.__bskyNavFeatureOverride.inTime, true);
  const late = makeWindow({ readyState: 'interactive' });
  install(late.win);
  assert.equal(late.win.__bskyNavFeatureOverride.inTime, false);
  assert.equal(late.win.__bskyNavFeatureOverride.readyState, 'interactive');
});

test('installs once, and not at all without features', () => {
  const { win } = makeWindow();
  installFeatureOverride(win, { features: [] }, disableFeaturesInJson);
  const original = win.fetch;
  assert.equal(win.__bskyNavFeatureOverride, undefined);
  install(win);
  const wrapped = win.fetch;
  assert.notEqual(wrapped, original);
  install(win);
  assert.equal(win.fetch, wrapped);
});

test('the injected script is self-contained', () => {
  let source;
  const doc = {
    head: { appendChild: (el) => (source = el.textContent) },
    createElement: () => ({ remove() {} }),
  };
  injectFeatureOverride(doc);
  const { win, el } = makeWindow({ bootstrap: JSON.stringify(gbPayload()) });
  // Run it with nothing from this module in scope
  new Function('window', source)(win);
  assert.equal(JSON.parse(el.textContent).features[VIRTUALIZATION_FEATURE].rules[1].force, false);
});
