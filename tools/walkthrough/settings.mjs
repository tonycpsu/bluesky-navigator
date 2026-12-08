import { scriptSettings } from '../fake-bluesky/index.mjs';

/**
 * The GM values the script reads at start, the same for every scene: the shared ones
 * (`scriptSettings`: the script's own defaults plus what the harness needs to run) plus the
 * most-blocked lists off and the two the owner asked for in every scene (the keys below).
 * Anything else the script ships turned off stays off; a scene turns on the features it shows
 * through its own `settings` export. Keys are the script's own config keys (src/components/ConfigModal.js, CONFIG_SCHEMA).
 * `overrides` are one scene's own settings (its `settings` export); they win over the shared ones.
 */
export function walkthroughSettings(overrides = {}) {
  return scriptSettings({
    overrides: {
      // The most-blocked lists (on by default) are fetched from skylens.redflag.ps. The fake
      // answers them (fake-bluesky/fake/skylens.mjs), but only the clearsky scene shows the
      // feature, so it turns it back on; elsewhere it stays off.
      clearskyEnabled: false,
      // The owner asked for both of these in every scene (not script defaults). 01-navigation
      // names Smooth scrolling in its caption; 03-feed-map names Position.
      enableSmoothScrolling: true,
      feedMapPosition: 'Top toolbar',
      ...overrides,
    },
  });
}
