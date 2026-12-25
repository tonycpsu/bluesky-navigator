import test from 'node:test';
import assert from 'node:assert/strict';

// Listeners on a stand-in for the page's window; loaded after it, as the module keeps one state
globalThis.window = new globalThis.EventTarget();
const { guardButtonKeys, ignoreHeldKey } = await import('../../src/buttonKeys.js');

/** What reached the listeners that come after the module's own, as the page's do. */
let reached = [];
const isOn = (selector) => ({ closest: (wanted) => (wanted === selector ? {} : null) });
function send(type, key, { repeat = false, on = '' } = {}) {
  const event = new globalThis.Event(type, { cancelable: true });
  Object.defineProperties(event, {
    key: { value: key },
    repeat: { value: repeat },
    target: { value: isOn(on) },
  });
  window.dispatchEvent(event);
  return event;
}
const press = (key, on) => send('keydown', key, { on });
const repeat = (key, on) => send('keydown', key, { repeat: true, on });

ignoreHeldKey('none');
window.addEventListener('keydown', (event) => reached.push(event.key + (event.repeat ? '+' : '')));
const pageGot = (act) => {
  reached = [];
  act();
  return reached;
};

test('a held key is ignored until it is let go, others are not', () => {
  press('Enter');
  ignoreHeldKey('Enter');
  assert.deepEqual(
    pageGot(() => {
      assert.equal(repeat('Enter').defaultPrevented, true);
      press('j');
      repeat('Enter');
      send('keyup', 'Enter');
      press('Enter');
      repeat('Enter');
    }),
    ['j', 'Enter', 'Enter+']
  );
});

test('a new press counts also if the keyup was lost', () => {
  ignoreHeldKey('Enter');
  assert.deepEqual(
    pageGot(() => {
      assert.equal(press('Enter').defaultPrevented, false);
      repeat('Enter');
    }),
    ['Enter', 'Enter+']
  );
  send('keyup', 'Enter');
});

test('a button guarded with once is pressed once, wherever the focus goes', () => {
  guardButtonKeys('.once', { once: true });
  guardButtonKeys('.often');
  for (let i = 0; i < 2; i++) {
    assert.equal(press(' ', '.once').defaultPrevented, false);
    assert.equal(repeat(' ', '.once').defaultPrevented, true);
    assert.equal(repeat(' ', '.often').defaultPrevented, true);
    assert.equal(repeat(' ').defaultPrevented, true);
    send('keyup', ' ');
  }
  // Held since before the button got the focus
  assert.equal(repeat('Enter', '.once').defaultPrevented, true);
  press('Enter', '.often');
  assert.equal(repeat('Enter', '.often').defaultPrevented, false);
});
