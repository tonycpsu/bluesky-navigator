// bskyFeatureOverride.js
// Turns off bsky.app features the script can't work with, by rewriting bsky.app's GrowthBook
// feature definitions before its app reads them. Today that is only its virtualized web list
// (`web_list:virtualization:enable`, on for its beta channel): it renders only the feed rows near
// the viewport, so posts the script hides, moves to, or loads with U may not exist in the page.
// bsky.app's other beta features stay as they are.
//
// bsky.app gets its feature definitions two ways (src/analytics/features in its public source
// map): a snapshot in the page's <script id="bsky-app-config" type="application/json">, read
// once when its deferred bundle starts, and a refresh fetched from events.bsky.app/gb/... that it
// waits for (up to 2 s) before rendering. The page function below rewrites both, so it must run
// at document-start, before either is read. A script manager may run the script later than that
// (seen on Android): then the snapshot has been read already, and GrowthBook has kept its own
// reference to the page's original fetch, so only the refresh can still be caught, by reading
// /gb/ response bodies through Response.prototype. If that is too late as well, the feed handler
// reloads the page once (FeedItemHandler.warnIfVirtualizedList).

/** bsky.app's GrowthBook feature for its virtualized web list. */
export const VIRTUALIZATION_FEATURE = 'web_list:virtualization:enable';

/**
 * Turn off GrowthBook features in a JSON text holding feature definitions: the page's bootstrap
 * (`{payload: {features}}`), a /gb/ response (`{features}`), or GrowthBook's localStorage cache
 * (`[[url, {data: {features}}], ...]`). Each named feature gets `defaultValue: false` and every
 * rule that would turn it on is made to turn it off (`force: false`, experiment variations all
 * false). The rules themselves are kept, so bsky.app's Settings > Beta features (which lists the
 * features with a rule on `isBetaUser`) still lists them.
 *
 * Returns the rewritten JSON text, or null when nothing changed (not JSON, unknown shape, or none
 * of the features present). Never throws.
 *
 * Must stay self-contained: it is serialized with toString() and run in the page.
 * @param {string} text
 * @param {string[]} keys feature keys to turn off
 * @returns {string|null}
 */
export function disableFeaturesInJson(text, keys) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  let changed = false;

  function disableFeature(feature) {
    if (!feature || typeof feature !== 'object' || Array.isArray(feature)) return;
    if (feature.defaultValue !== false) {
      feature.defaultValue = false;
      changed = true;
    }
    if (!Array.isArray(feature.rules)) return;
    for (const rule of feature.rules) {
      if (!rule || typeof rule !== 'object') continue;
      if ('force' in rule && rule.force !== false) {
        rule.force = false;
        changed = true;
      }
      if (Array.isArray(rule.variations) && rule.variations.some((v) => v !== false)) {
        rule.variations = rule.variations.map(() => false);
        changed = true;
      }
    }
  }

  // Look for `features` objects a few levels down: the shapes above, and any wrapper around them
  function visit(node, depth) {
    if (!node || typeof node !== 'object' || depth > 4) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
      return;
    }
    const features = node.features;
    if (features && typeof features === 'object' && !Array.isArray(features)) {
      for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(features, key)) disableFeature(features[key]);
      }
    }
    for (const name of ['payload', 'data']) {
      if (node[name] && typeof node[name] === 'object') visit(node[name], depth + 1);
    }
  }

  visit(data, 0);
  return changed ? JSON.stringify(data) : null;
}

/**
 * Install the override in the page (`win`): rewrite the bootstrap snapshot (now, or as soon as
 * the parser adds it), GrowthBook's localStorage cache, and every /gb/ response fetched through
 * `win.fetch`. `rewrite` is `disableFeaturesInJson`, passed in because this function is
 * serialized on its own.
 *
 * Must stay self-contained: it is serialized with toString() and run in the page, so it may use
 * only its arguments and browser globals.
 * @param {Window} win
 * @param {{features: string[]}} opts
 * @param {(text: string, keys: string[]) => string|null} rewrite
 */
export function installFeatureOverride(win, opts, rewrite) {
  const BOOTSTRAP_ID = 'bsky-app-config';
  const GB_HOST = 'events.bsky.app';
  const GB_PATH = '/gb/';
  const CACHE_KEY = 'gbFeaturesCache';
  const keys = (opts && opts.features) || [];
  const doc = win.document;
  if (!keys.length || win.__bskyNavFeatureOverride) return;
  // What a console check can read: `inTime` is false when the script ran after the page was
  // parsed, which may be after bsky.app read its feature config
  win.__bskyNavFeatureOverride = {
    features: keys.slice(),
    readyState: doc.readyState,
    inTime: doc.readyState === 'loading',
    at: win.performance ? Math.round(win.performance.now()) : null,
  };

  function warn(what, error) {
    try {
      win.console.warn('[BskyNav] feature override: ' + what, error);
    } catch {
      // nothing to do
    }
  }

  // The bootstrap snapshot. The parser may add the element before its text, so an attempt that
  // finds no complete JSON yet just waits for the next one.
  let bootstrapDone = false;
  function rewriteBootstrap() {
    if (bootstrapDone) return;
    try {
      const el = doc.getElementById(BOOTSTRAP_ID);
      if (!el) return;
      const text = el.textContent;
      if (!text) return;
      try {
        JSON.parse(text);
      } catch {
        return; // not all parsed yet
      }
      bootstrapDone = true;
      const next = rewrite(text, keys);
      if (next !== null) el.textContent = next;
    } catch (error) {
      bootstrapDone = true;
      warn('bootstrap rewrite failed', error);
    }
  }

  rewriteBootstrap();
  if (!bootstrapDone && win.MutationObserver) {
    const observer = new win.MutationObserver(() => {
      rewriteBootstrap();
      if (bootstrapDone) observer.disconnect();
    });
    observer.observe(doc, { childList: true, subtree: true, characterData: true });
    // The document is parsed (readyState 'interactive') before deferred bundles run: a last try,
    // then stop watching
    const onReady = () => {
      if (doc.readyState === 'loading') return;
      rewriteBootstrap();
      observer.disconnect();
      doc.removeEventListener('readystatechange', onReady);
    };
    doc.addEventListener('readystatechange', onReady);
  }

  // GrowthBook's own cache of earlier /gb/ answers (used when there is no bootstrap). bsky.app
  // keeps it in localStorage under its storage's prefix (`bsky_features_cache\gbFeaturesCache`)
  try {
    const storage = win.localStorage;
    for (let i = 0; storage && i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key || key.slice(-CACHE_KEY.length) !== CACHE_KEY) continue;
      const cached = storage.getItem(key);
      const next = cached ? rewrite(cached, keys) : null;
      if (next !== null) storage.setItem(key, next);
    }
  } catch (error) {
    warn('cache rewrite failed', error);
  }

  function isGrowthBookUrl(input) {
    try {
      const href =
        typeof input === 'string' ? input : input && (input.url || (input.href ? input.href : ''));
      if (!href) return false;
      const url = new win.URL(String(href), win.location.href);
      return url.hostname === GB_HOST && url.pathname.indexOf(GB_PATH) === 0;
    } catch {
      return false;
    }
  }

  async function rewriteResponse(response) {
    try {
      if (!response || !response.ok) return response;
      const copy = response.clone();
      // The body as sent (Response.prototype.text, patched above, would rewrite it already)
      const text = await (originalText ? originalText.call(copy) : copy.text());
      const next = rewrite(text, keys);
      if (next === null) return response;
      const headers = new win.Headers(response.headers);
      headers.delete('content-length');
      headers.delete('content-encoding');
      return new win.Response(next, {
        status: response.status,
        statusText: response.statusText,
        headers: headers,
      });
    } catch (error) {
      warn('response rewrite failed', error);
      return response;
    }
  }

  // /gb/ response bodies, however they were fetched: GrowthBook calls the fetch it saw when
  // bsky.app's bundle started (which, if the script ran late, is not the wrapper below) and reads
  // the answer with json()
  const proto = win.Response && win.Response.prototype;
  const originalText = proto && typeof proto.text === 'function' ? proto.text : null;
  if (originalText && typeof proto.json === 'function') {
    const originalJson = proto.json;
    const isGrowthBookResponse = (response) => {
      try {
        return Boolean(response && response.ok && response.url && isGrowthBookUrl(response.url));
      } catch {
        return false;
      }
    };
    const rewriteText = (text) => {
      try {
        const next = rewrite(text, keys);
        return next === null ? text : next;
      } catch (error) {
        warn('response rewrite failed', error);
        return text;
      }
    };
    proto.text = function () {
      const result = originalText.apply(this, arguments);
      return isGrowthBookResponse(this) ? result.then(rewriteText) : result;
    };
    proto.json = function () {
      if (!isGrowthBookResponse(this)) return originalJson.apply(this, arguments);
      return originalText.call(this).then((text) => JSON.parse(rewriteText(text)));
    };
  }

  // /gb/ responses fetched through the page's fetch
  const originalFetch = win.fetch;
  if (typeof originalFetch !== 'function') return;

  win.fetch = function (input) {
    const result = originalFetch.apply(this, arguments);
    if (!isGrowthBookUrl(input)) return result;
    return result.then(rewriteResponse);
  };
}

/**
 * Inject the override into the page as an inline script (so it patches the page's own fetch and
 * DOM, whatever the script manager's sandbox), turning off `features`.
 * @param {Document} doc
 * @param {string[]} [features]
 */
export function injectFeatureOverride(doc, features = [VIRTUALIZATION_FEATURE]) {
  const script = doc.createElement('script');
  script.textContent =
    `(${installFeatureOverride.toString()})(window, ${JSON.stringify({ features })}, ` +
    `${disableFeaturesInJson.toString()});`;
  (doc.head || doc.documentElement).appendChild(script);
  script.remove();
}

/**
 * Whether bsky.app's virtualized list is rendering in the page: its findable placeholders
 * (`hidden="until-found"`) stand next to the list's rows for the rows outside the window.
 * (Browsers without find-in-page get plain spacers instead, which this doesn't see.)
 * @param {ParentNode} root
 */
export function virtualizedListActive(root) {
  return Boolean(
    root.querySelector(
      '[data-list-row] ~ [hidden="until-found"], [hidden="until-found"] ~ [data-list-row]'
    )
  );
}
