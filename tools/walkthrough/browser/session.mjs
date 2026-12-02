import { createFakeBluesky } from '../fake/xrpc.mjs';

/** The fake PDS every authenticated bsky.app call goes to. */
export const FAKE_PDS = 'https://pds.walkthrough.test';

/**
 * An init script that seeds bsky.app's stored session (`localStorage.BSKY_STORAGE`, see
 * ENDPOINTS.md, "How bsky.app stores the logged-in session") so it starts logged in as
 * `demo.test` on the fake PDS. It only writes when nothing is stored yet, so a reload keeps
 * whatever bsky.app saved since.
 */
export function sessionInitScript(world) {
  // The tokens come from the fake's own createSession, so they match what it would hand out.
  const { json } = createFakeBluesky(world).handle({
    method: 'POST',
    nsid: 'com.atproto.server.createSession',
    params: {},
    body: { identifier: 'demo.test', password: 'walkthrough-not-a-password' },
  });
  const account = {
    service: `${FAKE_PDS}/`,
    pdsUrl: FAKE_PDS,
    did: json.did,
    handle: json.handle,
    email: json.email,
    emailConfirmed: true,
    emailAuthFactor: false,
    accessJwt: json.accessJwt,
    refreshJwt: json.refreshJwt,
    active: true,
    signupQueued: false,
    isSelfHosted: false,
  };
  const storage = {
    colorMode: 'light',
    darkTheme: 'dim',
    disableAutoplay: true,
    disableHaptics: false,
    externalEmbeds: {},
    hasCheckedForStarterPack: true,
    hiddenPosts: [],
    invites: { copiedInvites: [] },
    kawaii: false,
    languagePrefs: {
      appLanguage: 'en',
      contentLanguages: ['en'],
      postLanguage: 'en',
      postLanguageHistory: ['en'],
      primaryLanguage: 'en',
    },
    largeAltBadgeEnabled: false,
    mutedThreads: [],
    onboarding: { step: 'Home' },
    pdsAddressHistory: [],
    reminders: {},
    requireAltTextEnabled: false,
    session: { accounts: [account], currentAccount: account },
    subtitlesEnabled: true,
    trendingDisabled: true,
    trendingVideoDisabled: true,
  };
  return `
if (location.hostname === 'bsky.app' && localStorage.getItem('BSKY_STORAGE') === null) {
  localStorage.setItem('BSKY_STORAGE', ${JSON.stringify(JSON.stringify(storage))});
  localStorage.setItem('welcomeModalShown', 'true');
}`;
}
