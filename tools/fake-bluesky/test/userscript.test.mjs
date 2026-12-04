import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { userscriptInitScript } from '../browser/userscript.mjs';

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
