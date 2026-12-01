// pageHook.js
// A fetch wrapper that runs in the page's own context (injected as an inline <script>), so it
// sees bsky.app's post sends regardless of the script manager's sandbox. It hands each
// applyWrites body to the userscript over DOM events and sends whatever comes back.

export const HOOK_REQUEST_EVENT = 'bsky-nav-md:request';
export const HOOK_RESPONSE_EVENT = 'bsky-nav-md:response';
export const HOOK_TIMEOUT_MS = 3000;

// Must stay fully self-contained: it is serialized with toString() and run in the page, so it
// may use only its arguments and browser globals. Keep the syntax plain (no imports, no
// references to anything in this module).
export function installPageHook(win, opts) {
  const REQUEST_EVENT = 'bsky-nav-md:request';
  const RESPONSE_EVENT = 'bsky-nav-md:response';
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
    const settle = pending[msg.id];
    delete pending[msg.id];
    settle(msg);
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

  function askBridge(body) {
    return new Promise(function (resolve) {
      seq += 1;
      const id = 'md-' + seq;
      const timer = setTimeout(function () {
        delete pending[id];
        resolve({ timeout: true });
      }, timeoutMs);
      pending[id] = function (msg) {
        clearTimeout(timer);
        resolve(msg);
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

  function headersHaveAuthorization(headers) {
    if (!headers) return false;
    if (typeof headers.get === 'function') return !!headers.get('authorization');
    if (Array.isArray(headers)) {
      return headers.some(function (pair) {
        return !!pair && String(pair[0]).toLowerCase() === 'authorization' && !!pair[1];
      });
    }
    if (typeof headers === 'object') {
      return Object.keys(headers).some(function (key) {
        return key.toLowerCase() === 'authorization' && !!headers[key];
      });
    }
    return false;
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
          return askBridge(body).then(function (msg) {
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
