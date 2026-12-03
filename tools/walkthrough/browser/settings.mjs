import { FAKE_PDS } from './session.mjs';

/** Where the script keeps its settings (src/ConfigWrapper.js, STORAGE_KEY). */
const CONFIG_KEY = 'bluesky_navigator_config';

/**
 * The GM values the script reads at start, the same for every scene: the script's own defaults
 * plus what the harness needs to run and the two the owner asked for in every scene (the keys below). Anything else the script ships turned off
 * stays off; a scene turns on the features it shows through its own `settings` export. Keys are the script's
 * own config keys (src/components/ConfigModal.js, CONFIG_SCHEMA). `overrides` are one scene's
 * own settings (its `settings` export); they win over the shared ones.
 */
export function walkthroughSettings(overrides = {}) {
  const config = {
    // Already on the current storage format; skip the legacy GM_config migration.
    _migrationComplete: true,
    // The script's own API client logs in to the fake PDS.
    atprotoService: FAKE_PDS,
    atprotoIdentifier: 'demo.test',
    atprotoPassword: 'walkthrough-not-a-password',
    // Remote state sync talks to a real server (surreal.cloud); keep it off.
    stateSyncEnabled: false,
    // Clearsky (on by default) fetches block lists from api.clearsky.services. The fake answers
    // them (fake/clearsky.mjs), but only the clearsky scene shows the feature, so it turns it back
    // on; elsewhere it stays off.
    clearskyEnabled: false,
    // The owner asked for both of these in every scene (not script defaults). 01-navigation names
    // Smooth scrolling in its caption; 03-feed-map names Position.
    enableSmoothScrolling: true,
    feedMapPosition: 'Top toolbar',
    ...overrides,
  };
  return { [CONFIG_KEY]: JSON.stringify(config) };
}
