import { defineConfig, type Project } from "@playwright/test";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Playwright Test configuration for Bluesky Navigator E2E tests
 *
 * Projects:
 *   fake          tests/e2e-fake in Chromium against the fake Bluesky (tools/fake-bluesky), the
 *                 userscript injected directly; no network login, no Tampermonkey (npm test)
 *   fake-firefox  the same specs in Firefox (advisory)
 *   real          tests/e2e in Firefox + Tampermonkey against bsky.app with a real account
 *                 (needs tests/.env). It and its `setup` project exist only with BSKY_REAL=1,
 *                 which npm run test:real sets, so no other run can reach bsky.app by accident.
 *
 * Environment variables:
 *   BSKY_IDENTIFIER - Bluesky handle or email
 *   BSKY_APP_PASSWORD - Bluesky app password
 *   DEBUG_PAUSE - Set to 'true' to pause after each test
 *   SKIP_SETUP - Set to 'true' to skip setup project (for re-runs)
 */
// Real bsky.app, Firefox + Tampermonkey. `setup` logs in and installs the extension and script;
// `real` runs serially (the extension context is shared), with --workers=1 from test:real.
const realProjects: Project[] = [
  {
    name: "setup",
    testDir: "./e2e",
    testMatch: "**/auth.setup.ts",
    // Same reason as the `real` project below: no traces or videos with credentials in them.
    use: { trace: "off", video: "off" },
  },
  {
    name: "real",
    testDir: "./e2e",
    testIgnore: "**/auth.setup.ts",
    fullyParallel: false,
    dependencies: process.env.SKIP_SETUP ? [] : ["setup"],
    use: {
      headless: false,
      // The real runs type the account password and the App Password into forms, and the
      // script's settings modal renders the stored App Password into the DOM
      // (<input type="password" value=...>). A trace records both (typed text, DOM snapshots),
      // and a video could show them, so neither is kept for these projects. Screenshots are
      // fine: password fields render as dots.
      trace: "off",
      video: "off",
    },
  },
];

export default defineConfig({
  // Output directories
  outputDir: process.env.PLAYWRIGHT_OUTPUT_DIR || "./test-results",

  // Reporter configuration
  reporter: [
    ["html", { outputFolder: "./playwright-report", open: "never" }],
    ["json", { outputFile: "./test-results/results.json" }],
    ["list"],
  ],

  // Test execution settings
  timeout: 60000, // 1 minute per test (reduced from 2)
  expect: {
    timeout: 10000,
  },

  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,

  // Shared settings for all projects
  use: {
    baseURL: "https://bsky.app",
    viewport: { width: 1280, height: 720 },
    actionTimeout: 10000,

    // Only capture artifacts on failure (faster)
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    trace: "retain-on-failure",
  },

  projects: [
    {
      name: "fake",
      testDir: "./e2e-fake",
      fullyParallel: true,
      use: { browserName: "chromium", headless: true },
    },
    {
      name: "fake-firefox",
      testDir: "./e2e-fake",
      use: { browserName: "firefox", headless: true },
    },
    ...(process.env.BSKY_REAL === "1" ? realProjects : []),
  ],

  // The fake build, then (only with BSKY_REAL=1) the credential and extension checks.
  globalSetup: [path.join(__dirname, "fake-setup.mjs"), path.join(__dirname, "global-setup.js")],
});
