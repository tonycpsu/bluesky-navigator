import { FAKE_PDS } from './session.mjs';

/** Where the script keeps its settings (src/ConfigWrapper.js, STORAGE_KEY). */
export const CONFIG_KEY = 'bluesky_navigator_config';

/**
 * The GM values the script reads at start, as `{[GM key]: value}` for `userscriptInitScript`'s
 * `gmValues`: the script's own defaults plus what it needs to run against the fake (a login to
 * the fake PDS, no migration of legacy settings, no remote state sync). Anything else stays at
 * the script's default. Keys are the script's own config keys (src/components/ConfigModal.js,
 * CONFIG_SCHEMA). `overrides` win over the ones here. `pds` is the service the script's own API
 * client logs in to (default: the fake's, `FAKE_PDS`).
 */
export function scriptSettings({ pds = FAKE_PDS, overrides = {} } = {}) {
  const config = {
    // Already on the current storage format; skip the legacy GM_config migration.
    _migrationComplete: true,
    // The script's own API client logs in to the fake PDS.
    atprotoService: pds,
    atprotoIdentifier: 'demo.test',
    atprotoPassword: 'walkthrough-not-a-password',
    // Remote state sync talks to a real server (surreal.cloud); keep it off.
    stateSyncEnabled: false,
    ...overrides,
  };
  return { [CONFIG_KEY]: JSON.stringify(config) };
}
