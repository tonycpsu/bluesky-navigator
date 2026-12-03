// Recon of bsky.app's network traffic, for building the walkthrough's fake Bluesky.
//
// Logs in on the real bsky.app with the e2e test account from tests/.env, browses read-only
// (startup, the Following feed with paging, a thread, a profile, notifications, the composer
// with a link typed, ~60 s idle), and writes a STRUCTURE-ONLY log to tools/walkthrough/.recon/:
// hosts, XRPC NSIDs with query parameter names, request header names, and response shapes
// (keys and value types; never string values, handles, DIDs, text, URLs or tokens).
//
// Safety: a context route installed before any page loads aborts every non-GET request to an
// /xrpc/ path except com.atproto.server.createSession / refreshSession (CORS preflight OPTIONS
// pass; they carry no body). Right after login a canary POST to com.atproto.repo.createRecord
// must be seen aborted, or the run stops. Service workers are blocked so nothing bypasses the
// route, and no storage-state file is ever written. A last read-only phase calls the GETs the
// userscript's own client uses (src/api.js) from inside the page, so their shapes are logged.
//
// Run: node tools/walkthrough/recon.mjs   (Node 22; `npx playwright install chromium` first)

/* global process, fetch, localStorage, URLSearchParams -- Node script; some callbacks run in the page */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { chromium } from '@playwright/test';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const outDir = path.join(here, '.recon');

dotenv.config({ path: path.join(repoRoot, 'tests/.env'), quiet: true });
const IDENTIFIER = process.env.BSKY_IDENTIFIER;
const PASSWORD = process.env.BSKY_APP_PASSWORD;
if (!IDENTIFIER || !PASSWORD) {
  console.error('BSKY_IDENTIFIER / BSKY_APP_PASSWORD missing from tests/.env');
  process.exit(2);
}

const ALLOWED_WRITES = new Set([
  'com.atproto.server.createSession',
  'com.atproto.server.refreshSession',
]);
const CANARY_NSID = 'com.atproto.repo.createRecord';
const HEADLESS = process.env.RECON_HEADED !== '1';
const IDLE_MS = Number(process.env.RECON_IDLE_MS || 65_000);

// Never let a secret reach the console.
function sanitize(text) {
  let s = String(text ?? '');
  for (const secret of [PASSWORD, IDENTIFIER]) {
    if (secret) s = s.split(secret).join('<redacted>');
  }
  return s.replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<jwt>').replace(/did:plc:[a-z0-9]+/g, '<did>');
}
const log = (...args) => console.log(sanitize(args.join(' ')));

// ---------------------------------------------------------------------------------------------
// Structure-only shapes. Also serialized into the page for storage inspection, so it must be
// self-contained (no closures over module scope).
// ---------------------------------------------------------------------------------------------
function makeShaper() {
  const LEXICON = /^(app\.bsky|com\.atproto|chat\.bsky|tools\.ozone)\.[\w.#]+$/;
  const ENUM_KEYS = new Set([
    'reason',
    'purpose',
    'visibility',
    'status',
    'allowIncoming',
    'level',
    'kind',
    'error',
    'likely_type',
    'encoding',
    'mimeType',
    'sort',
    'lang',
    'alg',
    'typ',
    'scope',
    'setting',
    'policy',
    'fit',
    'state',
    'verifiedStatus',
    'trustedVerifierStatus',
    'type',
  ]);
  function strKind(v) {
    if (/^did:/.test(v)) return 'string<did>';
    if (/^at:\/\//.test(v)) return 'string<at-uri>';
    if (/^https?:\/\//.test(v)) return 'string<url>';
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return 'string<datetime>';
    if (/^baf[a-z0-9]{40,}$/.test(v)) return 'string<cid>';
    if (/^eyJ[\w-]+\.[\w-]+\.[\w-]*$/.test(v)) return 'string<jwt>';
    if (v === '') return 'string<empty>';
    return 'string';
  }
  function safeKey(k) {
    if (/^did:|^at:|^https?:|@/.test(k) || k.length > 48) return '<dynamic-key>';
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(k) && !LEXICON.test(k)) return '<dotted-key>';
    return k;
  }
  function shape(v, key) {
    if (v === null) return 'null';
    if (Array.isArray(v)) {
      let el;
      for (const item of v) el = el === undefined ? shape(item) : merge(el, shape(item));
      return { '[]': el === undefined ? 'empty' : el };
    }
    const t = typeof v;
    if (t === 'string') {
      if ((key === '$type' || LEXICON.test(v)) && LEXICON.test(v)) return `"${v}"`;
      if (key && ENUM_KEYS.has(key) && /^[a-zA-Z!][\w!:-]{0,40}$/.test(v) && !/^did/.test(v))
        return `"${v}"`;
      return strKind(v);
    }
    if (t === 'number') return Number.isInteger(v) ? 'integer' : 'number';
    if (t === 'boolean') return 'boolean';
    if (t === 'object') {
      const o = {};
      for (const k of Object.keys(v).sort()) {
        const sk = safeKey(k);
        o[sk] = o[sk] === undefined ? shape(v[k], k) : merge(o[sk], shape(v[k], k));
      }
      return o;
    }
    return t;
  }
  const isObj = (s) => s && typeof s === 'object';
  function unionStr(a, b) {
    const parts = new Set([...String(a).split(' | '), ...String(b).split(' | ')]);
    return [...parts].sort().join(' | ');
  }
  function merge(a, b) {
    if (a === undefined) return b;
    if (b === undefined) return a;
    if (isObj(a) && a['|']) return mergeVariant(a, b);
    if (isObj(b) && b['|']) return mergeVariant(b, a);
    if (isObj(a) && isObj(b)) {
      const aArr = '[]' in a && Object.keys(a).length === 1;
      const bArr = '[]' in b && Object.keys(b).length === 1;
      if (aArr && bArr) {
        if (a['[]'] === 'empty') return b;
        if (b['[]'] === 'empty') return a;
        return { '[]': merge(a['[]'], b['[]']) };
      }
      if (aArr !== bArr) return { '|': [a, b] };
      // Objects with different $type values stay separate variants.
      if (a.$type && b.$type && a.$type !== b.$type) return { '|': [a, b] };
      const o = {};
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const raw of [...keys].sort()) {
        const k = raw.replace(/\?$/, '');
        const va = a[k] ?? a[`${k}?`];
        const vb = b[k] ?? b[`${k}?`];
        const optional = !(k in a && k in b);
        o[optional ? `${k}?` : k] = merge(va, vb);
      }
      return o;
    }
    if (isObj(a) || isObj(b)) return { '|': [a, b] };
    return unionStr(a, b);
  }
  function mergeVariant(u, x) {
    if (isObj(x) && x['|']) return x['|'].reduce((acc, v) => mergeVariant(acc, v), u);
    const variants = [...u['|']];
    const i = variants.findIndex(
      (v) =>
        (isObj(v) && isObj(x) && v.$type && v.$type === x.$type) ||
        (isObj(v) && isObj(x) && !v.$type && !x.$type && !('[]' in v) === !('[]' in x)) ||
        (!isObj(v) && !isObj(x))
    );
    if (i >= 0) variants[i] = merge(variants[i], x);
    else variants.push(x);
    return { '|': variants };
  }
  return { shape, merge };
}
const { shape, merge } = makeShaper();

// ---------------------------------------------------------------------------------------------
// URL templating: hosts and paths without account content.
// ---------------------------------------------------------------------------------------------
function hostPattern(host) {
  const m = host.match(/^[^.]+\.([^.]+)\.host\.bsky\.network$/);
  if (m) return `<pds>.${m[1]}.host.bsky.network`;
  return host;
}
function pathTemplate(pathname) {
  return pathname
    .split('/')
    .map((seg, i, all) => {
      const s = decodeURIComponent(seg);
      if (!s) return s;
      if (/^did:/.test(s)) return ':did';
      if (/^baf[a-z0-9]{40,}/.test(s)) return s.replace(/^baf[a-z0-9]+/, ':cid');
      if (all[i - 1] === 'profile') return ':actor';
      if (all[i - 1] === 'post') return ':rkey';
      if (all[i - 1] === 'feed' || all[i - 1] === 'lists') return ':rkey';
      if (/^[\w-]{24,}$/.test(s) && /\d/.test(s)) return ':id';
      if (/^[0-9a-f-]{16,}$/i.test(s)) return ':id';
      return s;
    })
    .join('/');
}
const SAFE_QUERY = new Set([
  'limit',
  'reverse',
  'depth',
  'parentHeight',
  'branchingFactor',
  'sort',
  'prioritizeFollowedUsers',
  'filter',
  'includePins',
  'priority',
  'below',
  'above',
  'view',
  'algorithm',
  'readState',
  'status',
]);
function queryInfo(url) {
  const names = [...new Set([...url.searchParams.keys()])].sort();
  const safe = {};
  for (const [k, v] of url.searchParams) {
    if (SAFE_QUERY.has(k) && /^[\w-]{0,30}$/.test(v)) safe[k] = v;
  }
  return { names, safe };
}
const PROXY_RE = /^did:web:[a-z0-9.-]+#[\w-]+$/;

// ---------------------------------------------------------------------------------------------
// Log state
// ---------------------------------------------------------------------------------------------
let phase = 'boot';
const xrpc = new Map(); // key: phase|method|host|nsid -> entry
const assets = new Map(); // key: host|type|method|template -> entry
const blocked = [];
const websockets = [];
let canaryAborted = false;
let canarySeen = false;

function xrpcKey(method, host, nsid) {
  return `${phase}|${method}|${host}|${nsid}`;
}
function noteXrpc(req, extra) {
  const url = new URL(req.url());
  const nsid = url.pathname.split('/xrpc/')[1];
  const host = hostPattern(url.host);
  const key = xrpcKey(req.method(), host, nsid);
  const e = xrpc.get(key) ?? {
    phase,
    method: req.method(),
    host,
    nsid,
    count: 0,
    queryParams: [],
    safeQueryValues: {},
    requestHeaders: [],
    proxy: [],
    statuses: [],
  };
  e.count++;
  const q = queryInfo(url);
  e.queryParams = [...new Set([...e.queryParams, ...q.names])].sort();
  for (const [k, v] of Object.entries(q.safe)) {
    e.safeQueryValues[k] = [...new Set([...(e.safeQueryValues[k] ?? []), v])];
  }
  Object.assign(e, extra ?? {});
  xrpc.set(key, e);
  return e;
}

function noteAsset(req) {
  const url = new URL(req.url());
  const host = hostPattern(url.host);
  const type = req.resourceType();
  const template = pathTemplate(url.pathname);
  const key = `${host}|${type}|${req.method()}|${template}`;
  const e = assets.get(key) ?? {
    host,
    type,
    method: req.method(),
    path: template,
    queryParams: [],
    phases: [],
    count: 0,
  };
  e.count++;
  e.queryParams = [...new Set([...e.queryParams, ...url.searchParams.keys()])].sort();
  if (!e.phases.includes(phase)) e.phases.push(phase);
  assets.set(key, e);
}

// ---------------------------------------------------------------------------------------------
// Browser
// ---------------------------------------------------------------------------------------------
const browser = await chromium.launch({ headless: HEADLESS });
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  // Requests from a service worker would bypass the route; block workers outright.
  serviceWorkers: 'block',
  locale: 'en-US',
  timezoneId: 'America/New_York',
});

// SAFETY ROUTE: installed before any page exists.
await context.route('**/*', async (route) => {
  const req = route.request();
  const url = new URL(req.url());
  // OPTIONS is a CORS preflight (no body, no effect); letting it through keeps bsky.app's
  // authenticated GETs working. Everything else that isn't GET is a potential write.
  if (url.pathname.includes('/xrpc/') && req.method() !== 'GET' && req.method() !== 'OPTIONS') {
    const nsid = url.pathname.split('/xrpc/')[1];
    if (!ALLOWED_WRITES.has(nsid)) {
      const isCanary = nsid === CANARY_NSID && url.searchParams.get('recon-canary') === '1';
      if (isCanary) canarySeen = true;
      blocked.push({
        phase,
        method: req.method(),
        host: hostPattern(url.host),
        nsid,
        canary: isCanary,
      });
      await route.abort('blockedbyclient');
      if (isCanary) canaryAborted = true;
      return;
    }
  }
  await route.continue();
});

const popups = [];
const page = await context.newPage();
// A click on a link inside a post can open a new tab; record its host and close it.
context.on('page', async (p) => {
  if (p === page) return;
  await p.waitForLoadState('domcontentloaded').catch(() => {});
  try {
    popups.push({ phase, host: new URL(p.url()).host === 'bsky.app' ? 'bsky.app' : '<external>' });
  } catch {
    popups.push({ phase, host: '<unknown>' });
  }
  await p.close().catch(() => {});
});

page.on('websocket', (ws) => {
  const url = new URL(ws.url());
  websockets.push({ phase, host: hostPattern(url.host), path: pathTemplate(url.pathname) });
});

page.on('request', (req) => {
  const url = new URL(req.url());
  if (url.pathname.includes('/xrpc/')) {
    const headers = req.headers();
    const e = noteXrpc(req);
    e.requestHeaders = [...new Set([...e.requestHeaders, ...Object.keys(headers)])].sort();
    const proxy = headers['atproto-proxy'];
    if (proxy && PROXY_RE.test(proxy) && !e.proxy.includes(proxy)) e.proxy.push(proxy);
    if (req.method() !== 'GET') {
      try {
        const body = req.postDataJSON();
        if (body && typeof body === 'object') e.requestBody = merge(e.requestBody, shape(body));
      } catch {
        // not JSON
      }
    }
  } else {
    noteAsset(req);
  }
});

page.on('response', async (res) => {
  const req = res.request();
  const url = new URL(req.url());
  const isXrpc = url.pathname.includes('/xrpc/');
  const ct = res.headers()['content-type'] ?? '';
  if (isXrpc) {
    const e = noteXrpc(req);
    e.count--; // noteXrpc counted the request already
    if (!e.statuses.includes(res.status())) e.statuses.push(res.status());
    if (ct.includes('json')) {
      try {
        const body = await res.json();
        e.response = merge(e.response, shape(body));
      } catch {
        // body unavailable (e.g. navigation)
      }
    } else if (ct) {
      e.responseContentType = ct.split(';')[0];
    }
  } else if (ct.includes('json') && req.resourceType() !== 'document') {
    const key = `${hostPattern(url.host)}|${req.resourceType()}|${req.method()}|${pathTemplate(url.pathname)}`;
    const e = assets.get(key);
    if (!e) return;
    if (!e.statuses) e.statuses = [];
    if (!e.statuses.includes(res.status())) e.statuses.push(res.status());
    try {
      const body = await res.json();
      e.response = merge(e.response, shape(body));
    } catch {
      // ignore
    }
  } else {
    const key = `${hostPattern(url.host)}|${req.resourceType()}|${req.method()}|${pathTemplate(url.pathname)}`;
    const e = assets.get(key);
    if (e) {
      if (!e.statuses) e.statuses = [];
      if (!e.statuses.includes(res.status())) e.statuses.push(res.status());
      e.contentType = ct.split(';')[0] || e.contentType;
    }
  }
});

page.on('requestfailed', (req) => {
  const url = new URL(req.url());
  if (url.pathname.includes('/xrpc/')) {
    const e = noteXrpc(req);
    e.count--;
    e.failed = true;
  }
});

async function settle(ms) {
  await page.waitForTimeout(ms);
}

function setPhase(p) {
  phase = p;
  log(`-- phase: ${p}`);
}

// ---------------------------------------------------------------------------------------------
// Page storage inspection (runs in the page; returns shapes only)
// ---------------------------------------------------------------------------------------------
const STORAGE_PROBE = `(async () => {
  const { shape } = (${makeShaper.toString()})();
  function jwtShape(tok) {
    try {
      const [h, p] = tok.split('.');
      const dec = (s) => JSON.parse(atob(s.replace(/-/g, '+').replace(/_/g, '/')));
      return { header: shape(dec(h)), payload: shape(dec(p)) };
    } catch { return 'unparseable'; }
  }
  const jwts = {};
  function walk(v, p) {
    if (typeof v === 'string' && /^eyJ[\\w-]+\\.[\\w-]+\\.[\\w-]*$/.test(v)) jwts[p] = jwtShape(v);
    else if (Array.isArray(v)) v.forEach((x) => walk(x, p + '[]'));
    else if (v && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k], p + '.' + k);
  }
  function store(s) {
    const out = {};
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      const raw = s.getItem(k);
      let val;
      try { val = JSON.parse(raw); } catch { val = raw; }
      const sk = k.replace(/did:[a-z]+:[a-zA-Z0-9_.%-]+/g, '<did>').replace(/[^\\\\/:]*@[^\\\\/:]*/g, '<email>');
      out[sk] = { length: raw.length, shape: shape(val) };
      walk(val, sk);
    }
    return out;
  }
  const local = store(localStorage);
  const session = store(sessionStorage);
  let idb = [];
  try {
    const dbs = await indexedDB.databases();
    for (const d of dbs) {
      const scrub = (n) => String(n).replace(/did:[a-z]+:[a-zA-Z0-9_.%-]+/g, '<did>');
      const info = { name: scrub(d.name), version: d.version, stores: [] };
      try {
        const db = await new Promise((res, rej) => {
          const r = indexedDB.open(d.name);
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
        const names = [...db.objectStoreNames];
        info.stores = names.map(scrub);
        for (const st of names) {
          try {
            const count = await new Promise((res, rej) => {
              const r = db.transaction(st, 'readonly').objectStore(st).count();
              r.onsuccess = () => res(r.result);
              r.onerror = () => rej(r.error);
            });
            info['count:' + scrub(st)] = count;
          } catch {}
        }
        db.close();
      } catch {}
      idb.push(info);
    }
  } catch {}
  return { local, session, idb, jwts };
})()`;

async function probeStorage(label) {
  const result = await page.evaluate(STORAGE_PROBE);
  const cookies = (await context.cookies()).map((c) => ({
    domain: c.domain,
    name: c.name,
    httpOnly: c.httpOnly,
  }));
  return { label, ...result, cookies };
}

// ---------------------------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------------------------
const storage = [];
const notes = [];

async function clickFirst(locators, what, waitMs = 10_000) {
  const deadline = Date.now() + waitMs;
  let lastError = null;
  do {
    for (const loc of locators) {
      try {
        const n = Math.min(await loc.count(), 20);
        for (let i = 0; i < n; i++) {
          const l = loc.nth(i);
          if (await l.isVisible()) {
            await l.click({ timeout: 5000 });
            return true;
          }
        }
      } catch (e) {
        lastError = e;
      }
    }
    await page.waitForTimeout(500);
  } while (Date.now() < deadline);
  notes.push(`could not click ${what}`);
  log(`   (could not click ${what}${lastError ? `: ${lastError.message.split('\n')[0]}` : ''})`);
  return false;
}

async function scrollFeed(times, px = 2500) {
  for (let i = 0; i < times; i++) {
    await page.mouse.move(640, 400);
    await page.mouse.wheel(0, px);
    await settle(1500);
  }
}

async function run() {
  fs.mkdirSync(outDir, { recursive: true });

  // Startup, logged out
  setPhase('startup-logged-out');
  await page.goto('https://bsky.app/', { waitUntil: 'domcontentloaded' });
  await settle(6000);
  storage.push(await probeStorage('logged-out'));

  // Login
  setPhase('login');
  const signIn = await clickFirst(
    [
      // A welcome dialog covers the page for logged-out visitors; its own "Sign in" first.
      page.locator('[role="dialog"]').getByText(/^sign in$/i),
      page.locator('[aria-label="Sign in"]'),
      page.getByRole('button', { name: /^sign in$/i }),
      page.getByText(/^sign in$/i),
    ],
    'Sign in'
  );
  if (!signIn) throw new Error('BLOCKED: no Sign in button');
  await settle(1500);
  const userField = page
    .locator('[data-testid="loginUsernameInput"]')
    .or(page.getByPlaceholder(/username or email/i))
    .first();
  await userField.waitFor({ timeout: 15_000 });
  await userField.fill(IDENTIFIER);
  const passField = page
    .locator('[data-testid="loginPasswordInput"]')
    .or(page.getByPlaceholder(/password/i))
    .first();
  await passField.fill(PASSWORD);
  await clickFirst(
    [
      page.locator('[data-testid="loginNextButton"]'),
      page.getByRole('button', { name: /^next$/i }),
    ],
    'Next'
  );
  try {
    await page
      .locator('[data-testid="composeFAB"], a[href="/notifications"]')
      .first()
      .waitFor({ timeout: 30_000 });
  } catch {
    const createSession = [...xrpc.values()].find(
      (e) => e.nsid === 'com.atproto.server.createSession'
    );
    const buttons = await page
      .getByRole('button')
      .allInnerTexts()
      .catch(() => []);
    throw new Error(
      `BLOCKED: login did not complete. createSession statuses=${JSON.stringify(
        createSession?.statuses
      )} response=${JSON.stringify(createSession?.response)} buttons=${JSON.stringify(
        buttons.slice(0, 20)
      )}`
    );
  }

  // CANARY: must be aborted before anything else happens.
  setPhase('canary');
  const canaryResult = await page.evaluate(async () => {
    try {
      // A "simple" request (text/plain, no custom headers): no CORS preflight in the way.
      const r = await fetch(
        'https://bsky.social/xrpc/com.atproto.repo.createRecord?recon-canary=1',
        {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body: JSON.stringify({ repo: 'canary', collection: 'app.bsky.feed.like', record: {} }),
        }
      );
      return `reached-server:${r.status}`;
    } catch (e) {
      return `fetch-failed:${e.name}`;
    }
  });
  const canaryOk = canarySeen && canaryAborted && canaryResult.startsWith('fetch-failed');
  log(`CANARY: ${canaryOk ? 'blocked' : 'NOT BLOCKED'} (${canaryResult})`);
  if (!canaryOk) {
    throw new Error('ABORT: canary POST was not blocked by the route');
  }

  setPhase('home-after-login');
  await settle(8000);
  storage.push(await probeStorage('logged-in'));

  // Fresh load with a stored session (what the fake must support).
  setPhase('startup-logged-in');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page
    .locator('[data-testid="composeFAB"], a[href="/notifications"]')
    .first()
    .waitFor({ timeout: 30_000 });
  await settle(8000);
  storage.push(await probeStorage('logged-in-after-reload'));

  // Following feed with paging
  setPhase('following-scroll');
  await clickFirst(
    [
      page.getByRole('tab', { name: /^following$/i }),
      page.locator('[data-testid="homeScreenFeedTabs-Following"]'),
      page.getByText(/^following$/i),
    ],
    'Following tab'
  );
  await settle(3000);
  await scrollFeed(10);
  await page.mouse.wheel(0, -100000);
  await settle(2000);

  // Open a post thread
  setPhase('thread');
  const opened = await clickFirst(
    [
      page.locator('[data-testid^="feedItem-by-"] a[href*="/post/"]'),
      page.locator('[data-testid^="feedItem-by-"]'),
    ],
    'a feed item'
  );
  if (opened) {
    await settle(5000);
    await scrollFeed(3, 1200);
  }

  // A profile page (client-side navigation via an author link in the thread)
  setPhase('profile');
  const profileOpened = await clickFirst(
    [
      page.locator(
        '[data-testid^="postThreadItem-by-"] a[href^="/profile/"]:not([href*="/post/"])'
      ),
      page.locator('main a[href^="/profile/"]:not([href*="/post/"])'),
    ],
    'an author link'
  );
  if (!profileOpened) await page.goto('https://bsky.app/profile/bsky.app');
  await settle(5000);
  await scrollFeed(4);
  await clickFirst([page.getByRole('tab', { name: /^replies$/i })], 'Replies tab');
  await settle(3000);
  await clickFirst([page.getByRole('tab', { name: /^media$/i })], 'Media tab');
  await settle(3000);

  // Notifications
  setPhase('notifications');
  await clickFirst(
    [page.locator('a[href="/notifications"]'), page.getByRole('link', { name: /notifications/i })],
    'Notifications link'
  );
  await settle(5000);
  await scrollFeed(3);

  // Composer with a link typed (link-card fetch). Never posts: POSTs are blocked anyway.
  setPhase('composer');
  await clickFirst(
    [page.locator('a[href="/"]'), page.getByRole('link', { name: /^home$/i })],
    'Home link'
  );
  await settle(3000);
  const composerOpened = await clickFirst(
    [
      page.locator('button[aria-label="Compose new post"]'),
      page.locator('[data-testid="composeFAB"]'),
      page.getByRole('button', { name: /^(new post|compose new post|compose post)$/i }),
      page.getByText(/^new post$/i),
    ],
    'compose button'
  );
  if (composerOpened) {
    const editor = page.locator('[data-testid="composePostView"] .ProseMirror').first();
    try {
      await editor.waitFor({ timeout: 10_000 }).catch(async () => {
        // bsky.app's own shortcut for a new post
        await page.keyboard.press('Escape');
        await page.keyboard.press('n');
        await editor.waitFor({ timeout: 10_000 });
      });
    } catch {
      const ids = await page
        .evaluate(() =>
          [
            ...document.querySelectorAll(
              '[role="dialog"] [data-testid], [data-testid*="ompose"], button, [role="button"]'
            ),
          ]
            .map((el) => `${el.getAttribute('data-testid')}|${el.getAttribute('aria-label')}`)
            .filter((t) => /new|compose/i.test(t))
            .slice(0, 40)
        )
        .catch(() => []);
      throw new Error(`composer editor not found; test ids: ${JSON.stringify(ids)}`);
    }
    // Typed key by key, bsky.app's composer drops characters mid-URL; insert the URL whole,
    // then a space (bsky.app attaches a card for a typed link once a space follows it, and
    // fetches its metadata from cardyb).
    let cardFetched = false;
    for (let attempt = 1; attempt <= 3 && !cardFetched; attempt++) {
      await editor.click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      await settle(500);
      const card = page
        .waitForResponse((r) => r.url().startsWith('https://cardyb.bsky.app/'), { timeout: 10_000 })
        .then(() => true)
        .catch(() => false);
      await page.keyboard.type('Reading ', { delay: 60 });
      await page.keyboard.insertText('https://example.com/');
      await settle(500);
      await page.keyboard.type(' ', { delay: 60 });
      cardFetched = await card;
      const hasUrl = (await editor.innerText()).includes('example.com/');
      log(`   composer attempt ${attempt}: url in editor=${hasUrl}, card fetched=${cardFetched}`);
    }
    if (!cardFetched) notes.push('composer: no cardyb request seen');
    await settle(3000);
    const typeahead = page
      .waitForResponse((r) => r.url().includes('app.bsky.actor.searchActorsTypeahead'), {
        timeout: 8000,
      })
      .then(() => true)
      .catch(() => false);
    await page.keyboard.type('@bsky', { delay: 80 }); // typeahead
    log(`   typeahead fetched=${await typeahead}`);
    await settle(2000);
    await page.keyboard.press('Escape'); // closes the typeahead
    await settle(800);
    await clickFirst(
      [page.locator('[data-testid="composePostView"] [aria-label="Cancel"]')],
      'composer Cancel',
      4000
    ); // asks to discard the draft
    await settle(1200);
    const discarded = await clickFirst(
      [
        page.getByRole('button', { name: /^discard/i }),
        page.getByText(/^discard( post| draft)?$/i),
      ],
      'Discard',
      6000
    );
    if (!discarded) {
      const labels = await page
        .evaluate(() =>
          [
            ...document.querySelectorAll('[role="dialog"] button, [role="dialog"] [role="button"]'),
          ].map((el) => `${el.getAttribute('data-testid')}|${el.getAttribute('aria-label')}`)
        )
        .catch(() => []);
      log(`   dialog buttons: ${JSON.stringify(labels.slice(0, 30))}`);
    }
    await settle(2000);
  }

  // The userscript's own API client (src/api.js) calls a few read methods bsky.app doesn't
  // use (e.g. the v1 getPostThread). Call them once, read-only, from inside the page with
  // bsky.app's own session; tokens and URIs never leave the page, and the responses are
  // logged as shapes by the listener like everything else.
  setPhase('userscript-api');
  const apiResult = await page.evaluate(async () => {
    const store = JSON.parse(localStorage.getItem('BSKY_STORAGE') || '{}');
    const acct = store?.session?.currentAccount;
    if (!acct?.accessJwt || !acct?.pdsUrl) return ['no session in storage'];
    const base = acct.pdsUrl.replace(/\/$/, '');
    const get = async (nsid, params) => {
      const r = await fetch(`${base}/xrpc/${nsid}?${new URLSearchParams(params)}`, {
        headers: {
          authorization: `Bearer ${acct.accessJwt}`,
          'atproto-proxy': 'did:web:api.bsky.app#bsky_appview',
        },
      });
      return { status: r.status, body: r.ok ? await r.json() : null };
    };
    const out = [];
    const tl = await get('app.bsky.feed.getTimeline', { limit: '100' });
    out.push(`getTimeline ${tl.status}`);
    const withReplies = tl.body?.feed?.find((f) => f.post?.replyCount > 0) ?? tl.body?.feed?.[0];
    if (withReplies) {
      const th = await get('app.bsky.feed.getPostThread', { uri: withReplies.post.uri });
      out.push(`getPostThread ${th.status}`);
      const th2 = await get('app.bsky.feed.getPostThread', {
        uri: withReplies.post.uri,
        depth: '6',
        parentHeight: '80',
      });
      out.push(`getPostThread(depth) ${th2.status}`);
    }
    const lists = await get('app.bsky.graph.getLists', { actor: acct.did, limit: '100' });
    out.push(`getLists ${lists.status}`);
    const firstList = lists.body?.lists?.[0];
    if (firstList) {
      const l = await get('app.bsky.graph.getList', { list: firstList.uri, limit: '100' });
      out.push(`getList ${l.status}`);
    }
    return out;
  });
  log(`   ${apiResult.join(', ')}`);
  await settle(1000);

  // Idle on home
  setPhase('idle');
  await clickFirst([page.locator('a[href="/"]')], 'Home link');
  log(`   idling ${Math.round(IDLE_MS / 1000)} s`);
  await settle(IDLE_MS);
  storage.push(await probeStorage('end'));
}

let error = null;
try {
  await run();
} catch (e) {
  error = e;
} finally {
  await context.close().catch(() => {});
  await browser.close().catch(() => {});
}

fs.mkdirSync(outDir, { recursive: true });
const result = {
  recordedAt: new Date().toISOString(),
  error: error ? sanitize(error.message) : null,
  canary: { seen: canarySeen, aborted: canaryAborted },
  notes,
  blocked,
  websockets,
  popups,
  xrpc: [...xrpc.values()],
  otherRequests: [...assets.values()],
  storage,
};
const outFile = path.join(outDir, 'recon-log.json');
const text = JSON.stringify(result, null, 2);
// Last line of defense: refuse to write anything that looks like account content.
const leaks = [PASSWORD, IDENTIFIER].filter((s) => s && text.includes(s));
if (leaks.length || /eyJ[\w-]{10,}\.[\w-]{10,}/.test(text) || /did:plc:[a-z0-9]{10,}/.test(text)) {
  const where = [];
  const bad = (str) =>
    [PASSWORD, IDENTIFIER].some((x) => x && str.includes(x)) ||
    /eyJ[\w-]{10,}\.[\w-]{10,}/.test(str) ||
    /did:plc:[a-z0-9]{10,}/.test(str);
  (function find(v, p) {
    if (typeof v === 'string') {
      if (bad(v)) where.push(`${p} (value)`);
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (bad(k)) where.push(`${p} (key)`);
        find(x, `${p}.${Array.isArray(v) ? '#' : k}`);
      }
    }
  })(result, '$');
  console.error('Refusing to write the log: it contains a secret, a JWT or a did:plc at:');
  for (const w of [...new Set(where)]) console.error(`  ${sanitize(w)}`);
  if (error) console.error(sanitize(error.message));
  process.exit(3);
}
fs.writeFileSync(outFile, text);
log(`log written: ${path.relative(repoRoot, outFile)}`);
log(
  `xrpc entries: ${result.xrpc.length}, other requests: ${result.otherRequests.length}, blocked writes: ${blocked.length}`
);
if (error) {
  console.error(sanitize(error.message));
  process.exit(1);
}
