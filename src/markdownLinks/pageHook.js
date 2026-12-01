// pageHook.js
// A fetch wrapper that runs in the page's own context (injected as an inline <script>), so it
// sees bsky.app's post sends regardless of the script manager's sandbox. It hands each
// applyWrites body to the userscript over DOM events and sends whatever comes back. While a
// request waits, the userscript may extend the wait and ask the page to upload a link card
// thumbnail with that request's own authorization, which never leaves the page.

export const HOOK_REQUEST_EVENT = 'bsky-nav-md:request';
export const HOOK_RESPONSE_EVENT = 'bsky-nav-md:response';
export const HOOK_UPLOAD_EVENT = 'bsky-nav-md:upload';
export const HOOK_UPLOAD_RESULT_EVENT = 'bsky-nav-md:upload-result';
export const HOOK_TIMEOUT_MS = 3000;
export const HOOK_MAX_EXTEND_MS = 60000;

// Must stay fully self-contained: it is serialized with toString() and run in the page, so it
// may use only its arguments and browser globals. Keep the syntax plain (no imports, no
// references to anything in this module).
export function installPageHook(win, opts) {
  const REQUEST_EVENT = 'bsky-nav-md:request';
  const RESPONSE_EVENT = 'bsky-nav-md:response';
  const UPLOAD_EVENT = 'bsky-nav-md:upload';
  const UPLOAD_RESULT_EVENT = 'bsky-nav-md:upload-result';
  const MAX_EXTEND_MS = 60000;
  const UPLOAD_PATH = '/xrpc/com.atproto.repo.uploadBlob';
  const TARGET_PATH = '/xrpc/com.atproto.repo.applyWrites';
  const MARKUP_RE = /\[[^\]\n]+\]\(/;
  const doc = win.document;
  const timeoutMs = opts && typeof opts.timeoutMs === 'number' ? opts.timeoutMs : 3000;

  if (win.fetch && win.fetch.__bskyNavMdHook) return;

  // 'pending' until the wrapper sees an authenticated XRPC request, which proves bsky.app's
  // agent fetches through it (readyState at install time is no proof either way: bsky.app's
  // module bundles run after 'interactive')
  doc.documentElement.dataset.bskyNavMdHook = 'pending';
  let active = false;

  const originalFetch = win.fetch;
  const pending = {};
  let seq = 0;

  doc.addEventListener(RESPONSE_EVENT, function (event) {
    let msg;
    try {
      msg = JSON.parse(event.detail);
    } catch {
      return;
    }
    if (!msg || !Object.prototype.hasOwnProperty.call(pending, msg.id)) return;
    const entry = pending[msg.id];
    // {id, extendMs} with no answer restarts the wait instead of settling it
    if (
      typeof msg.extendMs === 'number' &&
      typeof msg.body !== 'string' &&
      typeof msg.error !== 'string'
    ) {
      entry.restart(msg.extendMs);
      return;
    }
    delete pending[msg.id];
    entry.settle(msg);
  });

  function answerUpload(uploadId, result) {
    const reply = Object.assign({ uploadId: uploadId }, result);
    doc.dispatchEvent(new win.CustomEvent(UPLOAD_RESULT_EVENT, { detail: JSON.stringify(reply) }));
  }

  function dataUriToBlob(dataUri, mime) {
    const comma = dataUri.indexOf(',');
    if (dataUri.slice(0, 5) !== 'data:' || comma === -1) throw new Error('not a data URI');
    // Canvas always produces base64 data URIs; nothing else is expected here
    if (!/;base64$/i.test(dataUri.slice(5, comma))) throw new Error('not a base64 data URI');
    const binary = win.atob(dataUri.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i) & 0xff;
    return new win.Blob([bytes], { type: mime });
  }

  function uploadBlob(entry, dataUri, mime) {
    let body;
    try {
      body = dataUriToBlob(String(dataUri), mime);
    } catch {
      return Promise.resolve({ error: 'could not read the image', status: 0 });
    }
    return Promise.resolve()
      .then(function () {
        return originalFetch.call(win, entry.base + UPLOAD_PATH, {
          method: 'POST',
          headers: { Authorization: entry.auth, 'Content-Type': mime },
          body: body,
        });
      })
      .then(
        function (res) {
          return Promise.resolve()
            .then(function () {
              return res.json();
            })
            .catch(function () {
              return null;
            })
            .then(function (json) {
              const ok = res.ok && res.status >= 200 && res.status < 300;
              if (ok && json && json.blob) return { blob: json.blob };
              const reason =
                json && typeof json.message === 'string'
                  ? json.message
                  : json && typeof json.error === 'string'
                    ? json.error
                    : 'upload failed';
              return { error: reason, status: ok ? 0 : res.status };
            });
        },
        function () {
          return { error: 'network error', status: 0 };
        }
      );
  }

  doc.addEventListener(UPLOAD_EVENT, function (event) {
    let msg;
    try {
      msg = JSON.parse(event.detail);
    } catch {
      return;
    }
    if (!msg || msg.uploadId === undefined) return;
    const entry = Object.prototype.hasOwnProperty.call(pending, msg.id) ? pending[msg.id] : null;
    if (!entry || !entry.auth || !entry.base) {
      answerUpload(msg.uploadId, { error: 'no authorization', status: 401 });
      return;
    }
    const mime = typeof msg.mime === 'string' && msg.mime ? msg.mime : 'image/jpeg';
    uploadBlob(entry, msg.dataUri, mime).then(function (result) {
      answerUpload(msg.uploadId, result);
    });
  });

  function requestUrl(input) {
    if (typeof input === 'string') return input;
    if (input && typeof input.href === 'string') return input.href;
    if (input && typeof input.url === 'string') return input.url;
    return String(input);
  }

  function requestMethod(input, init) {
    if (init && init.method) return String(init.method).toUpperCase();
    if (input && typeof input === 'object' && typeof input.method === 'string') {
      return input.method.toUpperCase();
    }
    return 'GET';
  }

  function isApplyWrites(url) {
    const path = url.split('#')[0].split('?')[0];
    return path.slice(-TARGET_PATH.length) === TARGET_PATH;
  }

  function xrpcBase(url) {
    const at = url.indexOf('/xrpc/');
    return at === -1 ? null : url.slice(0, at);
  }

  function askBridge(body, auth, base) {
    return new Promise(function (resolve) {
      seq += 1;
      const id = 'md-' + seq;
      let timer = null;
      function startTimer(ms) {
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(function () {
          delete pending[id];
          resolve({ timeout: true });
        }, ms);
      }
      startTimer(timeoutMs);
      pending[id] = {
        settle: function (msg) {
          clearTimeout(timer);
          resolve(msg);
        },
        restart: function (ms) {
          if (!(ms >= 0)) return;
          startTimer(Math.min(ms, MAX_EXTEND_MS));
        },
        auth: auth,
        base: base,
      };
      doc.dispatchEvent(
        new win.CustomEvent(REQUEST_EVENT, { detail: JSON.stringify({ id: id, body: body }) })
      );
    });
  }

  function hasInitBody(init) {
    return !!init && init.body !== undefined && init.body !== null;
  }

  function isRequestLike(input) {
    return !!input && typeof input === 'object' && typeof input.clone === 'function';
  }

  // Resolves to the body as text, or null when the request has no body. Rejects when the body
  // cannot be read, so the caller fails closed.
  function readBodyText(input, init) {
    if (hasInitBody(init)) {
      if (typeof init.body === 'string') return Promise.resolve(init.body);
      return new win.Response(init.body).text();
    }
    if (isRequestLike(input)) return input.clone().text();
    return Promise.resolve(null);
  }

  // The Authorization value from any form fetch accepts for headers, or null
  function authorizationOf(headers) {
    if (!headers) return null;
    if (typeof headers.get === 'function') return headers.get('authorization') || null;
    if (Array.isArray(headers)) {
      for (let i = 0; i < headers.length; i += 1) {
        const pair = headers[i];
        if (pair && String(pair[0]).toLowerCase() === 'authorization' && pair[1]) {
          return String(pair[1]);
        }
      }
      return null;
    }
    if (typeof headers === 'object') {
      const keys = Object.keys(headers);
      for (let i = 0; i < keys.length; i += 1) {
        if (keys[i].toLowerCase() === 'authorization' && headers[keys[i]]) {
          return String(headers[keys[i]]);
        }
      }
    }
    return null;
  }

  function requestAuthorization(input, init) {
    return (
      authorizationOf(init && init.headers) ||
      (isRequestLike(input) ? authorizationOf(input.headers) : null)
    );
  }

  function headersHaveAuthorization(headers) {
    return !!authorizationOf(headers);
  }

  function markActiveIfAuthenticated(input, init) {
    if (active) return;
    if (requestUrl(input).indexOf('/xrpc/') === -1) return;
    const authorized =
      headersHaveAuthorization(init && init.headers) ||
      (isRequestLike(input) && headersHaveAuthorization(input.headers));
    if (!authorized) return;
    active = true;
    doc.documentElement.dataset.bskyNavMdHook = 'active';
  }

  const wrappedFetch = function (input, init) {
    const args = arguments;
    try {
      markActiveIfAuthenticated(input, init);
    } catch {
      // Status tracking must never get in the way of a request
    }
    let intercept = false;
    try {
      intercept = requestMethod(input, init) === 'POST' && isApplyWrites(requestUrl(input));
    } catch {
      intercept = false;
    }
    if (!intercept) return originalFetch.apply(win, args);

    function sendWithBody(text) {
      // fetch(input, init) lets init.body replace a Request's own body; method, headers and
      // the other init fields are kept
      return originalFetch.call(win, input, Object.assign({}, init, { body: text }));
    }

    return Promise.resolve()
      .then(function () {
        return readBodyText(input, init);
      })
      .then(
        function (body) {
          if (body === null) return originalFetch.apply(win, args);
          let auth = null;
          let base = null;
          try {
            auth = requestAuthorization(input, init);
            base = xrpcBase(requestUrl(input));
          } catch {
            auth = null;
          }
          return askBridge(body, auth, base).then(function (msg) {
            if (msg && typeof msg.error === 'string') throw new Error(msg.error);
            if (msg && typeof msg.body === 'string') return sendWithBody(msg.body);
            // No usable answer (timeout or a malformed reply): never send markup unconverted
            if (MARKUP_RE.test(body)) {
              throw new Error(
                'Bluesky Navigator could not convert the Markdown links in this post'
              );
            }
            // Reading a stream body consumed it, so send the text; otherwise send the original
            const streamBody =
              hasInitBody(init) &&
              typeof init.body === 'object' &&
              typeof init.body.getReader === 'function';
            return streamBody ? sendWithBody(body) : originalFetch.apply(win, args);
          });
        },
        function () {
          throw new Error('Bluesky Navigator could not read this post to check for Markdown links');
        }
      );
  };
  wrappedFetch.__bskyNavMdHook = true;
  win.fetch = wrappedFetch;
}

export function injectPageHook(doc) {
  const script = doc.createElement('script');
  script.textContent = `(${installPageHook.toString()})(window, {timeoutMs: ${HOOK_TIMEOUT_MS}});`;
  (doc.head || doc.documentElement).appendChild(script);
  script.remove();
}

export function hookStatus(doc) {
  const value = doc.documentElement?.dataset?.bskyNavMdHook;
  return value === 'active' || value === 'pending' ? value : 'missing';
}
