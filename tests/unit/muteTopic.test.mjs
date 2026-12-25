import test from 'node:test';
import assert from 'node:assert/strict';
import { mutedMessage } from '../../src/topics/muteTopic.js';

test('the message names the topic, and how many posts went once that is known', () => {
  const name = 'Kerch Bridge attack';
  assert.equal(mutedMessage(name), 'Muted Kerch Bridge attack');
  assert.equal(mutedMessage(name, { count: 0 }), 'Muted Kerch Bridge attack');
  assert.equal(mutedMessage(name, { count: 1 }), 'Muted Kerch Bridge attack: 1 post hidden');
  assert.equal(mutedMessage(name, { count: 6 }), 'Muted Kerch Bridge attack: 6 posts hidden');
  assert.equal(
    mutedMessage(name, { count: 6, collapsed: true }),
    'Muted Kerch Bridge attack: 6 posts collapsed'
  );
});
