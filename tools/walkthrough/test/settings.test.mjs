import assert from 'node:assert/strict';
import { test } from 'node:test';
import { walkthroughSettings } from '../browser/settings.mjs';

const configOf = (values) => JSON.parse(Object.values(values)[0]);

test('the shared settings put the feed map in the top toolbar and turn on smooth scrolling', () => {
  const config = configOf(walkthroughSettings());
  assert.equal(config.feedMapPosition, 'Top toolbar');
  assert.equal(config.enableSmoothScrolling, true);
  assert.equal('feedMapStyle' in config, false);
});

test('the shared settings turn on no default-off feature', () => {
  const config = configOf(walkthroughSettings());
  for (const key of [
    'showReplySidecar',
    'unrollThreads',
    'unrolledPostSelection',
    'timestampAgeHighlight',
  ]) {
    assert.equal(key in config, false, `${key} must stay at the script default`);
  }
  assert.equal(config.stateSyncEnabled, false);
  assert.equal(config.clearskyEnabled, false);
});

test('a scene override wins over the shared settings and leaves the rest alone', () => {
  const shared = configOf(walkthroughSettings());
  const config = configOf(walkthroughSettings({ feedMapStyle: 'Advanced', unrollThreads: true }));
  assert.equal(config.feedMapStyle, 'Advanced');
  assert.equal(config.unrollThreads, true);
  assert.equal(config.atprotoIdentifier, shared.atprotoIdentifier);
});
