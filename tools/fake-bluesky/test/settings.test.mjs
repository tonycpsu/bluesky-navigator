import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FAKE_PDS } from '../browser/session.mjs';
import { scriptSettings } from '../browser/settings.mjs';

const configOf = (values) => JSON.parse(Object.values(values)[0]);

test('scriptSettings logs the script in to the fake PDS and keeps remote sync off', () => {
  const config = configOf(scriptSettings());
  assert.equal(config.atprotoService, FAKE_PDS);
  assert.equal(config.atprotoIdentifier, 'demo.test');
  assert.equal(config._migrationComplete, true);
  assert.equal(config.stateSyncEnabled, false);
});

test('scriptSettings sets nothing else, so every other setting stays the script default', () => {
  assert.deepEqual(Object.keys(configOf(scriptSettings())).sort(), [
    '_migrationComplete',
    'atprotoIdentifier',
    'atprotoPassword',
    'atprotoService',
    'stateSyncEnabled',
  ]);
});

test('scriptSettings takes the PDS and overrides, which win', () => {
  const config = configOf(
    scriptSettings({ pds: 'https://pds.example.test', overrides: { stateSyncEnabled: true, x: 1 } })
  );
  assert.equal(config.atprotoService, 'https://pds.example.test');
  assert.equal(config.stateSyncEnabled, true);
  assert.equal(config.x, 1);
});
