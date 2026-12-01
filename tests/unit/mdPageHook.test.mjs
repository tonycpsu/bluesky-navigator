/* global EventTarget, CustomEvent, Request, Response, Blob, ReadableStream, Headers, atob */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installPageHook, injectPageHook, hookStatus } from '../../src/markdownLinks/pageHook.js';
import { startBridge } from '../../src/markdownLinks/bridge.js';

const APPLY_WRITES = new URL('https://pds.example.com/xrpc/com.atproto.repo.applyWrites');
const CREATE_DRAFT = 'https://bsky.social/xrpc/app.bsky.draft.createDraft';

function makeWindow({ readyState = 'loading', respond } = {}) {
  const calls = [];
  const document = new EventTarget();
  document.readyState = readyState;
  document.documentElement = { dataset: {} };
  const win = {
    document,
    CustomEvent,
    Response,
    Blob,
    atob,
    fetch(...args) {
      calls.push(args);
      if (respond) return respond(...args);
      return Promise.resolve({ ok: true, args });
    },
  };
  return { win, calls };
}

function recordRequests(doc) {
  const seen = [];
  doc.addEventListener('bsky-nav-md:request', (event) => seen.push(event.detail));
  return seen;
}

const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer t' };

test('non-applyWrites POST passes through with the same arguments', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 20 });
  const seen = recordRequests(win.document);
  const init = { method: 'POST', body: '{"a":1}', headers };
  await win.fetch(CREATE_DRAFT, init);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], CREATE_DRAFT);
  assert.equal(calls[0][1], init);
  assert.equal(seen.length, 0);
});

test('GET to applyWrites passes through untouched', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 20 });
  const seen = recordRequests(win.document);
  await win.fetch(APPLY_WRITES);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], APPLY_WRITES);
  assert.equal(seen.length, 0);
});

test('applyWrites is sent with the body the bridge answers', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 1000 });
  const seen = recordRequests(win.document);
  startBridge(win.document, async () => ({ body: 'X' }));
  await win.fetch(APPLY_WRITES, { method: 'POST', body: '{"orig":true}', headers });
  assert.equal(seen.length, 1);
  assert.equal(JSON.parse(seen[0]).body, '{"orig":true}');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], APPLY_WRITES);
  assert.equal(calls[0][1].body, 'X');
  assert.equal(calls[0][1].method, 'POST');
  assert.equal(calls[0][1].headers, headers);
});

test('applyWrites matches a string URL and lowercase method', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 1000 });
  startBridge(win.document, async (body) => ({ body: body + '!' }));
  await win.fetch(APPLY_WRITES.href, { method: 'post', body: 'b', headers });
  assert.equal(calls[0][1].body, 'b!');
});

test('a bridge error rejects without calling the original fetch', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 1000 });
  startBridge(win.document, async () => ({ error: 'nope' }));
  await assert.rejects(win.fetch(APPLY_WRITES, { method: 'POST', body: '{}', headers }), {
    message: 'nope',
  });
  assert.equal(calls.length, 0);
});

test('a bridge refusal is passed to onError; a sent body is not', async () => {
  const { win } = makeWindow();
  installPageHook(win, { timeoutMs: 1000 });
  const errors = [];
  let answer = { error: 'Could not match links in the post; nothing was sent.' };
  startBridge(
    win.document,
    async () => answer,
    (message) => errors.push(message)
  );
  await assert.rejects(win.fetch(APPLY_WRITES, { method: 'POST', body: '{}', headers }));
  assert.deepEqual(errors, ['Could not match links in the post; nothing was sent.']);
  answer = { body: 'ok' };
  await win.fetch(APPLY_WRITES, { method: 'POST', body: '{}', headers });
  assert.equal(errors.length, 1);
});

test('a handler that throws is reported as an error', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 1000 });
  startBridge(win.document, async () => {
    throw new Error('boom');
  });
  await assert.rejects(win.fetch(APPLY_WRITES, { method: 'POST', body: '{}', headers }), {
    message: 'boom',
  });
  assert.equal(calls.length, 0);
});

test('with no bridge, a body without markup is sent unchanged after the timeout', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 20 });
  const init = { method: 'POST', body: '{"text":"plain [sic] text"}', headers };
  await win.fetch(APPLY_WRITES, init);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].body, init.body);
  assert.equal(calls[0][1].headers, headers);
});

test('with no bridge, a body with markup is rejected after the timeout', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 20 });
  const body = JSON.stringify({ text: 'see [a](example.com/a/very/...)' });
  await assert.rejects(win.fetch(APPLY_WRITES, { method: 'POST', body, headers }));
  assert.equal(calls.length, 0);
});

test('the hook is pending after install, even at readyState interactive', () => {
  const { win } = makeWindow({ readyState: 'interactive' });
  installPageHook(win, { timeoutMs: 20 });
  assert.equal(win.document.documentElement.dataset.bskyNavMdHook, 'pending');
  assert.equal(hookStatus(win.document), 'pending');
});

test('an authenticated XRPC GET passes through and marks the hook active', async () => {
  const { win, calls } = makeWindow({ readyState: 'interactive' });
  installPageHook(win, { timeoutMs: 20 });
  const seen = recordRequests(win.document);
  const url = 'https://pds.example.com/xrpc/app.bsky.feed.getTimeline?limit=30';
  const init = { headers: { authorization: 'Bearer t' } };
  await win.fetch(url, init);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], url);
  assert.equal(calls[0][1], init);
  assert.equal(seen.length, 0);
  assert.equal(hookStatus(win.document), 'active');
});

test('an Authorization header in a Headers object or a Request also marks the hook active', async () => {
  const viaHeaders = makeWindow();
  installPageHook(viaHeaders.win, { timeoutMs: 20 });
  await viaHeaders.win.fetch('https://pds.example.com/xrpc/app.bsky.actor.getPrefs', {
    headers: new Headers({ Authorization: 'DPoP t' }),
  });
  assert.equal(hookStatus(viaHeaders.win.document), 'active');

  const viaArray = makeWindow();
  installPageHook(viaArray.win, { timeoutMs: 20 });
  await viaArray.win.fetch('https://pds.example.com/xrpc/app.bsky.actor.getPrefs', {
    headers: [['Authorization', 'Bearer t']],
  });
  assert.equal(hookStatus(viaArray.win.document), 'active');

  const viaRequest = makeWindow();
  installPageHook(viaRequest.win, { timeoutMs: 20 });
  await viaRequest.win.fetch(
    new Request('https://pds.example.com/xrpc/app.bsky.actor.getPrefs', {
      headers: { Authorization: 'Bearer t' },
    })
  );
  assert.equal(hookStatus(viaRequest.win.document), 'active');
});

test('unauthenticated or non-XRPC requests leave the hook pending', async () => {
  const { win } = makeWindow();
  installPageHook(win, { timeoutMs: 20 });
  await win.fetch('https://pds.example.com/xrpc/_health');
  await win.fetch('https://cdn.example.com/img.png', { headers: { Authorization: 'Bearer t' } });
  assert.equal(hookStatus(win.document), 'pending');
});

test('hookStatus is missing when no hook ran', () => {
  const { win } = makeWindow();
  assert.equal(hookStatus(win.document), 'missing');
});

test('installing twice does not wrap fetch twice', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 1000 });
  const first = win.fetch;
  installPageHook(win, { timeoutMs: 1000 });
  assert.equal(win.fetch, first);
  const seen = recordRequests(win.document);
  startBridge(win.document, async (body) => ({ body }));
  await win.fetch(APPLY_WRITES, { method: 'POST', body: 'b', headers });
  assert.equal(seen.length, 1);
  assert.equal(calls.length, 1);
});

test('injectPageHook runs a self-contained hook and removes the script element', () => {
  const { win } = makeWindow();
  const appended = [];
  const removed = [];
  const doc = {
    head: null,
    documentElement: {
      appendChild(el) {
        appended.push(el);
      },
    },
    createElement(tag) {
      return {
        tag,
        textContent: '',
        remove() {
          removed.push(this);
        },
      };
    },
  };
  injectPageHook(doc);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].tag, 'script');
  assert.deepEqual(removed, appended);
  // Run the injected text with only `window` in scope to prove it has no outer references
  new Function('window', appended[0].textContent)(win);
  assert.equal(win.document.documentElement.dataset.bskyNavMdHook, 'pending');
});

// Builds the request the original fetch would actually send from the recorded arguments.
function effectiveRequest(call) {
  return new Request(call[0], call[1]);
}

test('a Request object carrying its own body is read and rewritten', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 1000 });
  const seen = recordRequests(win.document);
  startBridge(win.document, async () => ({ body: 'X' }));
  const request = new Request(APPLY_WRITES, { method: 'POST', body: '{"orig":true}', headers });
  await win.fetch(request);
  assert.equal(JSON.parse(seen[0]).body, '{"orig":true}');
  assert.equal(calls.length, 1);
  const sent = effectiveRequest(calls[0]);
  assert.equal(sent.method, 'POST');
  assert.equal(sent.headers.get('authorization'), 'Bearer t');
  assert.equal(await sent.text(), 'X');
});

test('a Request object with markup and no bridge is rejected', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 20 });
  const body = JSON.stringify({ text: 'see [a](example.com/a/very/...)' });
  const request = new Request(APPLY_WRITES, { method: 'POST', body, headers });
  await assert.rejects(win.fetch(request));
  assert.equal(calls.length, 0);
});

test('a Request object without markup and no bridge is sent as is', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 20 });
  const request = new Request(APPLY_WRITES, { method: 'POST', body: '{"text":"hi"}', headers });
  await win.fetch(request);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], request);
  assert.equal(await calls[0][0].text(), '{"text":"hi"}');
});

test('a non-string body is read as text and rewritten', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 1000 });
  const seen = recordRequests(win.document);
  startBridge(win.document, async () => ({ body: 'X' }));
  const bytes = new TextEncoder().encode('{"bytes":true}');
  await win.fetch(APPLY_WRITES, { method: 'POST', body: bytes, headers });
  assert.equal(JSON.parse(seen[0]).body, '{"bytes":true}');
  assert.equal(calls[0][1].body, 'X');
  assert.equal(calls[0][1].headers, headers);
});

test('a Blob body with markup and no bridge is rejected', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 20 });
  const body = new Blob([JSON.stringify({ text: '[a](example.com/x)' })]);
  await assert.rejects(win.fetch(APPLY_WRITES, { method: 'POST', body, headers }));
  assert.equal(calls.length, 0);
});

test('a body that cannot be read fails closed', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 20 });
  const body = new ReadableStream({
    start(controller) {
      controller.error(new Error('broken stream'));
    },
  });
  await assert.rejects(win.fetch(APPLY_WRITES, { method: 'POST', body, headers, duplex: 'half' }), {
    message: /could not read/,
  });
  assert.equal(calls.length, 0);
});

test('concurrent requests get distinct ids and resolve independently', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 1000 });
  const seen = recordRequests(win.document);
  // The first request is answered after the second one
  startBridge(win.document, async (body) => {
    if (body === 'first') await new Promise((resolve) => setTimeout(resolve, 30));
    return { body: body + '-done' };
  });
  const first = win.fetch(APPLY_WRITES, { method: 'POST', body: 'first', headers });
  const second = win.fetch(APPLY_WRITES, { method: 'POST', body: 'second', headers });
  const [a, b] = await Promise.all([first, second]);
  const ids = seen.map((detail) => JSON.parse(detail).id);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
  assert.equal(a.args[1].body, 'first-done');
  assert.equal(b.args[1].body, 'second-done');
  assert.deepEqual(
    calls.map((call) => call[1].body),
    ['second-done', 'first-done']
  );
});

const UPLOAD_URL = 'https://pds.example.com/xrpc/com.atproto.repo.uploadBlob';
const JPEG_URI = 'data:image/jpeg;base64,/9j/';
const BLOB_REF = { $type: 'blob', ref: { $link: 'bafk' }, mimeType: 'image/jpeg', size: 3 };

function uploadResponder(uploadAnswer) {
  return (input) => {
    const url = typeof input === 'string' ? input : input.href || input.url;
    if (url === UPLOAD_URL) return Promise.resolve(uploadAnswer());
    return Promise.resolve({ ok: true, args: [input] });
  };
}

test('an extended request waits past the timeout and sends the answered body', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 20 });
  startBridge(win.document, async (body, ctx) => {
    ctx.extend(500);
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { body: 'X' };
  });
  const body = JSON.stringify({ text: 'see [a](example.com/x)' });
  await win.fetch(APPLY_WRITES, { method: 'POST', body, headers });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].body, 'X');
});

test('a handler that never answers or extends still times out and rejects markup', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 20 });
  startBridge(win.document, () => new Promise(() => {}));
  const body = JSON.stringify({ text: 'see [a](example.com/x)' });
  await assert.rejects(win.fetch(APPLY_WRITES, { method: 'POST', body, headers }));
  assert.equal(calls.length, 0);
});

test('uploadBlob posts the image with the request authorization and resolves the blob', async () => {
  const { win, calls } = makeWindow({
    respond: uploadResponder(() => ({ ok: true, status: 200, json: () => ({ blob: BLOB_REF }) })),
  });
  installPageHook(win, { timeoutMs: 1000 });
  let uploaded;
  startBridge(win.document, async (body, ctx) => {
    uploaded = await ctx.uploadBlob(JPEG_URI, 'image/jpeg');
    return { body: 'X' };
  });
  await win.fetch(APPLY_WRITES, {
    method: 'POST',
    body: '{}',
    headers: new Headers({ authorization: 'Bearer t' }),
  });
  assert.deepEqual(uploaded, { blob: BLOB_REF });
  assert.equal(calls.length, 2);
  const [url, init] = calls[0];
  assert.equal(url, UPLOAD_URL);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer t');
  assert.equal(init.headers['Content-Type'], 'image/jpeg');
  assert.ok(init.body instanceof Blob);
  assert.equal(init.body.size, 3);
  assert.equal(init.body.type, 'image/jpeg');
  assert.equal(calls[1][1].body, 'X');
});

test('a rejected upload resolves an error with the status', async () => {
  const { win } = makeWindow({
    respond: uploadResponder(() => ({
      ok: false,
      status: 401,
      json: () => ({ error: 'AuthRequired', message: 'Token expired' }),
    })),
  });
  installPageHook(win, { timeoutMs: 1000 });
  let uploaded;
  startBridge(win.document, async (body, ctx) => {
    uploaded = await ctx.uploadBlob(JPEG_URI, 'image/jpeg');
    return { body: 'X' };
  });
  await win.fetch(APPLY_WRITES, { method: 'POST', body: '{}', headers });
  assert.equal(uploaded.status, 401);
  assert.equal(typeof uploaded.error, 'string');
  assert.equal(uploaded.blob, undefined);
});

test('a network error during upload resolves status 0', async () => {
  const { win } = makeWindow({
    respond: uploadResponder(() => {
      throw new TypeError('Failed to fetch');
    }),
  });
  installPageHook(win, { timeoutMs: 1000 });
  let uploaded;
  startBridge(win.document, async (body, ctx) => {
    uploaded = await ctx.uploadBlob(JPEG_URI, 'image/jpeg');
    return { body: 'X' };
  });
  await win.fetch(APPLY_WRITES, { method: 'POST', body: '{}', headers });
  assert.equal(uploaded.status, 0);
  assert.equal(typeof uploaded.error, 'string');
});

test('an upload for an unknown request is refused without fetching', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 1000 });
  const results = [];
  win.document.addEventListener('bsky-nav-md:upload-result', (event) =>
    results.push(JSON.parse(event.detail))
  );
  win.document.dispatchEvent(
    new CustomEvent('bsky-nav-md:upload', {
      detail: JSON.stringify({
        id: 'md-99',
        uploadId: 'u1',
        dataUri: JPEG_URI,
        mime: 'image/jpeg',
      }),
    })
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(calls.length, 0);
  assert.equal(results.length, 1);
  assert.equal(results[0].uploadId, 'u1');
  assert.equal(results[0].status, 401);
  assert.equal(results[0].error, 'no authorization');
});

test('an upload for a request without authorization is refused without fetching', async () => {
  const { win, calls } = makeWindow();
  installPageHook(win, { timeoutMs: 1000 });
  let uploaded;
  startBridge(win.document, async (body, ctx) => {
    uploaded = await ctx.uploadBlob(JPEG_URI, 'image/jpeg');
    return { body: 'X' };
  });
  await win.fetch(APPLY_WRITES, {
    method: 'POST',
    body: '{}',
    headers: { 'Content-Type': 'application/json' },
  });
  assert.deepEqual(uploaded, { error: 'no authorization', status: 401 });
  assert.equal(calls.length, 1);
});

test('upload events never carry the authorization token', async () => {
  const { win } = makeWindow({
    respond: uploadResponder(() => ({ ok: true, status: 200, json: () => ({ blob: BLOB_REF }) })),
  });
  installPageHook(win, { timeoutMs: 1000 });
  const details = [];
  for (const name of ['bsky-nav-md:request', 'bsky-nav-md:upload', 'bsky-nav-md:upload-result']) {
    win.document.addEventListener(name, (event) => details.push(event.detail));
  }
  startBridge(win.document, async (body, ctx) => {
    await ctx.uploadBlob(JPEG_URI, 'image/jpeg');
    return { body: 'X' };
  });
  await win.fetch(APPLY_WRITES, {
    method: 'POST',
    body: '{}',
    headers: { Authorization: 'Bearer secret-token' },
  });
  assert.equal(details.length, 3);
  assert.ok(details.every((detail) => !detail.includes('secret-token')));
});
