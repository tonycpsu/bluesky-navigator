import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { PERSISTED_GM_KEY, userscriptInitScript } from '../browser/userscript.mjs';

const SCRIPT_HEADER =
  '// ==UserScript==\n// @name        demo\n// @version     1.2.3\n// ==/UserScript==\n';

function run(options, hostname = 'bsky.app') {
  const appended = [];
  const sandbox = {
    location: { hostname },
    document: {
      head: null,
      documentElement: { appendChild: (el) => appended.push(el) },
      createElement: (tag) => ({ tagName: tag, textContent: '' }),
    },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    userscriptInitScript({
      scriptSource: SCRIPT_HEADER,
      jquerySource: '',
      jqueryUiSource: '',
      gmValues: {},
      ...options,
    }),
    sandbox
  );
  return { sandbox, appended };
}

test('defines every GM function the script grants', () => {
  const { sandbox } = run({});
  for (const name of [
    'GM_getValue',
    'GM_setValue',
    'GM_listValues',
    'GM_addStyle',
    'GM_xmlhttpRequest',
  ]) {
    assert.equal(typeof sandbox[name], 'function', name);
  }
  for (const name of ['getValue', 'setValue', 'xmlhttpRequest']) {
    assert.equal(typeof sandbox.GM[name], 'function', `GM.${name}`);
  }
  assert.equal(vm.runInContext('unsafeWindow === window', sandbox), true);
  assert.equal(sandbox.GM_info.script.name, 'demo');
  assert.equal(sandbox.GM_info.script.version, '1.2.3');
});

test('GM_getValue returns seeded values and GM_setValue round-trips', async () => {
  const { sandbox } = run({ gmValues: { a: 'one', cfg: { x: 1 } } });
  assert.equal(sandbox.GM_getValue('a'), 'one');
  assert.equal(sandbox.GM_getValue('missing', 'fallback'), 'fallback');
  sandbox.GM_setValue('b', 'two');
  assert.equal(sandbox.GM_getValue('b'), 'two');
  assert.deepEqual([...sandbox.GM_listValues()].sort(), ['a', 'b', 'cfg']);
  await sandbox.GM.setValue('c', 3);
  assert.equal(await sandbox.GM.getValue('c'), 3);
  // Stored objects are copies, as in a real userscript manager.
  sandbox.GM_getValue('cfg').x = 2;
  assert.equal(sandbox.GM_getValue('cfg').x, 1);
});

test('GM_addStyle appends a style element', () => {
  const { sandbox, appended } = run({});
  const el = sandbox.GM_addStyle('body { color: red }');
  assert.equal(el.tagName, 'style');
  assert.equal(appended[0], el);
  assert.equal(el.textContent, 'body { color: red }');
});

test('runs jQuery, then jQuery UI, then the script', () => {
  const { sandbox } = run({
    jquerySource: 'window.order = ["jq"]; window.jQuery = {};',
    jqueryUiSource: 'window.order.push(jQuery ? "ui" : "no-jq");',
    scriptSource:
      SCRIPT_HEADER + 'window.order.push(typeof GM_getValue === "function" ? "script" : "no-gm");',
  });
  assert.deepEqual([...sandbox.order], ['jq', 'ui', 'script']);
});

test('waits for the <html> element before running the scripts', () => {
  const observers = [];
  const sandbox = {
    location: { hostname: 'bsky.app' },
    document: { documentElement: null },
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback;
        observers.push(this);
      }
      observe() {}
      disconnect() {
        this.disconnected = true;
      }
    },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    userscriptInitScript({
      scriptSource: SCRIPT_HEADER + 'window.ran = true;',
      jquerySource: '',
      jqueryUiSource: '',
      gmValues: {},
    }),
    sandbox
  );
  assert.equal(sandbox.ran, undefined);
  assert.equal(typeof sandbox.GM_getValue, 'function');
  sandbox.document.documentElement = {};
  observers[0].callback([], observers[0]);
  assert.equal(sandbox.ran, true);
  assert.equal(observers[0].disconnected, true);
});

test('does nothing outside bsky.app', () => {
  const { sandbox } = run({ scriptSource: SCRIPT_HEADER + 'window.ran = true;' }, 'example.org');
  assert.equal(sandbox.ran, undefined);
  assert.equal(sandbox.GM_getValue, undefined);
});

/** A sessionStorage stand-in shared by the "page loads" of one tab (or a localStorage, by tabs). */
function fakeSessionStorage() {
  const items = new Map();
  return {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
    key: (i) => [...items.keys()][i] ?? null,
    get length() {
      return items.size;
    },
  };
}

function load(options, sessionStorage, localStorage) {
  const sandbox = {
    location: { hostname: 'bsky.app' },
    document: { head: null, documentElement: { appendChild: () => {} } },
    sessionStorage,
    localStorage,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    userscriptInitScript({
      scriptSource: SCRIPT_HEADER,
      jquerySource: '',
      jqueryUiSource: '',
      gmValues: { seeded: 1 },
      ...options,
    }),
    sandbox
  );
  return sandbox;
}

test('persistGm keeps the GM values across page loads of the tab', () => {
  const tab = fakeSessionStorage();
  const first = load({ persistGm: true }, tab);
  first.GM_setValue('kept', 'yes');
  first.GM_deleteValue('seeded');
  assert.ok(tab.getItem(PERSISTED_GM_KEY));
  const second = load({ persistGm: true }, tab);
  assert.equal(second.GM_getValue('kept'), 'yes');
  // The seed is only the first load's
  assert.equal(second.GM_getValue('seeded', 'gone'), 'gone');
});

test('sharedGm shares the GM values between tabs as they change', () => {
  const localStorage = fakeSessionStorage();
  const a = load({ sharedGm: true }, fakeSessionStorage(), localStorage);
  const b = load({ sharedGm: true, gmValues: { seeded: 2 } }, fakeSessionStorage(), localStorage);
  // The seed is only the first tab's
  assert.equal(b.GM_getValue('seeded'), 1);
  a.GM_setValue('from a', { n: 1 });
  assert.deepEqual({ ...b.GM_getValue('from a') }, { n: 1 });
  b.GM_deleteValue('seeded');
  assert.equal(a.GM_getValue('seeded', 'gone'), 'gone');
  assert.deepEqual([...a.GM_listValues()], ['from a']);
  assert.equal(JSON.stringify(a.__fakeGm.dump()), '{"from a":{"n":1}}');
});

test('without persistGm every load starts from the seed', () => {
  const tab = fakeSessionStorage();
  const first = load({}, tab);
  first.GM_setValue('kept', 'yes');
  assert.equal(tab.getItem(PERSISTED_GM_KEY), null);
  const second = load({}, tab);
  assert.equal(second.GM_getValue('kept', 'gone'), 'gone');
  assert.equal(second.GM_getValue('seeded'), 1);
});
