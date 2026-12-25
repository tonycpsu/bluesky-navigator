/**
 * The userscript-manager stand-in. `userscriptInitScript` returns one init script that, on
 * bsky.app pages only (the script's `@match`), defines the GM_* functions the script grants,
 * then runs jQuery, jQuery UI and the script at document start (once `<html>` exists), the way
 * Tampermonkey runs `@require`s before the script. Values live in memory, seeded from `gmValues`, and last as
 * long as the page; with `persistGm` they also last across the tab's page loads (kept in its
 * sessionStorage), as a real script manager's do. With `sharedGm` every tab of the context shares
 * them (kept in localStorage), so one tab reads what another has just written.
 */

/** sessionStorage key where `persistGm` keeps the GM values across the tab's page loads. */
export const PERSISTED_GM_KEY = '__fakeGmValues';
/** Prefix of the localStorage keys where `sharedGm` keeps the GM values, one key each. */
export const SHARED_GM_PREFIX = '__fakeGm:';

/** `@name`, `@version` and `@require` lines from a userscript's header. */
export function parseHeader(scriptSource) {
  const header = scriptSource.match(/==UserScript==([\s\S]*?)==\/UserScript==/)?.[1] ?? '';
  const values = (key) =>
    [...header.matchAll(new RegExp(`^//\\s*@${key}\\s+(.+?)\\s*$`, 'gm'))].map((m) => m[1]);
  return {
    name: values('name')[0] ?? '',
    version: values('version')[0] ?? '',
    requires: values('require'),
  };
}

// Runs in the page. Kept as a function so it is real, lintable code; serialized with
// toString() below. It must not close over anything from this module.
/* global fetch, AbortController, Headers */
function defineGmApi(window, seed, info, persistKey, sharedPrefix) {
  const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  let initial = seed;
  if (persistKey) {
    try {
      const saved = window.sessionStorage.getItem(persistKey);
      if (saved) initial = JSON.parse(saved);
    } catch {
      // No sessionStorage (or a bad value): start from the seed
    }
  }
  /** The part of a Map's interface used here, over the localStorage that every tab shares. */
  function sharedStore() {
    const { localStorage } = window;
    const keys = () =>
      Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
        .filter((key) => key.startsWith(sharedPrefix))
        .map((key) => key.slice(sharedPrefix.length));
    const store = {
      has: (key) => localStorage.getItem(sharedPrefix + key) !== null,
      get: (key) => JSON.parse(localStorage.getItem(sharedPrefix + key)),
      set: (key, value) =>
        localStorage.setItem(
          sharedPrefix + key,
          JSON.stringify(value === undefined ? null : value)
        ),
      delete: (key) => localStorage.removeItem(sharedPrefix + key),
      keys,
      *[Symbol.iterator]() {
        for (const key of keys()) yield [key, store.get(key)];
      },
    };
    // Only the first tab's first load seeds them; the mark is outside the prefix
    if (localStorage.getItem('__fakeGmSeeded') === null) {
      localStorage.setItem('__fakeGmSeeded', '1');
      for (const [key, value] of Object.entries(seed)) store.set(key, value);
    }
    return store;
  }
  const store = sharedPrefix ? sharedStore() : new Map(Object.entries(initial));
  function persist() {
    if (!persistKey) return;
    try {
      window.sessionStorage.setItem(persistKey, JSON.stringify(Object.fromEntries(store)));
    } catch {
      // Values stay in memory for this page
    }
  }

  function GM_getValue(key, fallback) {
    return store.has(key) ? clone(store.get(key)) : fallback;
  }
  function GM_setValue(key, value) {
    store.set(key, clone(value));
    persist();
  }
  function GM_deleteValue(key) {
    store.delete(key);
    persist();
  }
  function GM_listValues() {
    return [...store.keys()];
  }
  function GM_addStyle(css) {
    const style = window.document.createElement('style');
    style.textContent = css;
    (window.document.head || window.document.documentElement).appendChild(style);
    return style;
  }

  // GM_xmlhttpRequest through the page's fetch, so the harness's routes answer it. Requests
  // to hosts the routes don't know are aborted there and land in `onerror`.
  function GM_xmlhttpRequest(details) {
    const controller = new AbortController();
    let timer;
    if (details.timeout) {
      timer = setTimeout(() => {
        controller.abort();
        details.ontimeout?.({});
      }, details.timeout);
    }
    fetch(details.url, {
      method: details.method || 'GET',
      headers: new Headers(details.headers || {}),
      body: details.data,
      signal: controller.signal,
    })
      .then(async (res) => {
        const binary = details.responseType === 'blob' || details.responseType === 'arraybuffer';
        const raw = binary
          ? details.responseType === 'blob'
            ? await res.blob()
            : await res.arrayBuffer()
          : await res.text();
        let response = raw;
        if (details.responseType === 'json') {
          try {
            response = JSON.parse(raw);
          } catch {
            response = null;
          }
        }
        const responseHeaders = [...res.headers].map(([k, v]) => `${k}: ${v}`).join('\r\n');
        clearTimeout(timer);
        details.onload?.({
          readyState: 4,
          status: res.status,
          statusText: res.statusText,
          finalUrl: res.url,
          responseHeaders,
          response,
          responseText: typeof raw === 'string' ? raw : undefined,
        });
      })
      .catch((error) => {
        clearTimeout(timer);
        if (controller.signal.aborted) return;
        details.onerror?.({ readyState: 4, status: 0, statusText: '', error: String(error) });
      });
    return { abort: () => controller.abort() };
  }

  const GM = {
    getValue: async (key, fallback) => GM_getValue(key, fallback),
    setValue: async (key, value) => GM_setValue(key, value),
    deleteValue: async (key) => GM_deleteValue(key),
    listValues: async () => GM_listValues(),
    xmlhttpRequest: (details) =>
      new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
          ...details,
          onload: (r) => {
            details.onload?.(r);
            resolve(r);
          },
          onerror: (e) => {
            details.onerror?.(e);
            reject(e);
          },
          ontimeout: (e) => {
            details.ontimeout?.(e);
            reject(e);
          },
        });
      }),
  };

  Object.assign(window, {
    GM_getValue,
    GM_setValue,
    GM_deleteValue,
    GM_listValues,
    GM_addStyle,
    GM_xmlhttpRequest,
    GM,
    GM_info: {
      script: { name: info.name, version: info.version },
      scriptHandler: 'walkthrough',
      version: '1',
    },
    unsafeWindow: window,
  });
  // A test hook, not part of the GM API: a read-only copy of every stored value, so a test can
  // check what the script saved. Only the injected harness defines it; the script never sees it.
  Object.defineProperty(window, '__fakeGm', {
    value: Object.freeze({
      dump: () => Object.fromEntries([...store].map(([key, value]) => [key, clone(value)])),
    }),
  });
}

/** Wraps a source so it runs as its own function body with `this === window`. */
function part(source) {
  return `(function () {\n${source}\n}).call(window);\n`;
}

/**
 * The init script for `context.addInitScript`.
 *
 * `lateInjection` stands in for a script manager that runs the script after bsky.app has started
 * (as one may on a cold start, e.g. on Android), not at document-start: the script waits until
 * bsky.app has rendered a feed item. 'always' does that on every load, 'first-load' only on the
 * tab's first load (a reload runs it at document-start again); the default, 'none', never.
 *
 * `persistGm` keeps the GM values across the tab's page loads (reloads and full navigations, in
 * its sessionStorage under PERSISTED_GM_KEY), seeded from `gmValues` on the tab's first load
 * only. Off (the default), every load starts again from `gmValues`.
 *
 * `sharedGm` keeps them in localStorage instead (under SHARED_GM_PREFIX), so they also last across
 * page loads and every tab of the context reads and writes the same ones.
 */
export function userscriptInitScript({
  scriptSource,
  jquerySource,
  jqueryUiSource,
  gmValues,
  lateInjection = 'none',
  persistGm = false,
  sharedGm = false,
}) {
  const { name, version } = parseHeader(scriptSource);
  // Chromium runs init scripts before `<html>` exists, but jQuery needs a documentElement at
  // load (as it has under Tampermonkey's document-start), so the scripts wait for it.
  return [
    `if (location.hostname === 'bsky.app') {`,
    `(${defineGmApi.toString()})(window, ${JSON.stringify(gmValues)}, ${JSON.stringify({ name, version })}, ${JSON.stringify(persistGm && !sharedGm ? PERSISTED_GM_KEY : null)}, ${JSON.stringify(sharedGm ? SHARED_GM_PREFIX : null)});`,
    `const runScripts = () => {`,
    part(jquerySource),
    part(jqueryUiSource),
    part(scriptSource),
    `};`,
    `const lateInjection = ${JSON.stringify(lateInjection)};`,
    `let late = lateInjection === 'always';`,
    `if (lateInjection === 'first-load') {`,
    `  try {`,
    `    late = !sessionStorage.getItem('__fakeLateInjected');`,
    `    sessionStorage.setItem('__fakeLateInjected', '1');`,
    `  } catch (e) {}`,
    `}`,
    `if (late) {`,
    `  const runOnFeed = () => {`,
    `    if (!document.querySelector('[data-testid^="feedItem-by-"]')) return false;`,
    `    runScripts();`,
    `    return true;`,
    `  };`,
    `  new MutationObserver((_, observer) => {`,
    `    if (runOnFeed()) observer.disconnect();`,
    `  }).observe(document, { childList: true, subtree: true });`,
    `} else if (document.documentElement) {`,
    `  runScripts();`,
    `} else {`,
    `  new MutationObserver((_, observer) => {`,
    `    if (!document.documentElement) return;`,
    `    observer.disconnect();`,
    `    runScripts();`,
    `  }).observe(document, { childList: true });`,
    `}`,
    `}`,
  ].join('\n');
}
