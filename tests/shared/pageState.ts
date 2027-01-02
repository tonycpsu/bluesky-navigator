import type { Page, TestInfo } from '@playwright/test';

/**
 * What has the page's attention, for the log of a failed real-server test: the open dialogs and
 * menus, whether they keep clicks from the page, the focused element, and what the script is doing. That workflow's log is public and it keeps no
 * screenshots, so this must never include page text or anything typed: only element types,
 * dialog labels, the script's own classes, and counts.
 */
export function describePageState(page: Page): Promise<string> {
  return page.evaluate(() => {
    const dialogSelector =
      '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]';
    const kindOf = (el: Element | null) =>
      el && {
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role'),
        // Without the author's handle some end with (feedItem-by-alice.test)
        testId: el.getAttribute('data-testid')?.replace(/-by-.*/, '-by-') ?? null,
      };
    const shown = (el: Element) => el.getClientRects().length > 0;
    const active = document.activeElement;
    const testIdsIn = (el: Element) =>
      [...el.querySelectorAll('[data-testid]')].slice(0, 10).map((inner) => kindOf(inner)!.testId);
    const center = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    const panel = document.querySelector('#fixed-sidecar-panel');
    const count = (selector: string, root: ParentNode = document) =>
      root.querySelectorAll(selector).length;
    return JSON.stringify(
      {
        path: location.pathname,
        dialogs: [...document.querySelectorAll(dialogSelector)].map((el) => ({
          ...kindOf(el),
          modal: el.getAttribute('aria-modal'),
          label: el.getAttribute('aria-label'),
          shown: shown(el),
          // Which one it is, for those without a label
          testIds: testIdsIn(el),
          hasFocus: el.contains(active),
        })),
        menus: [...document.querySelectorAll('[role="menu"], [role="listbox"]')].map((el) => ({
          ...kindOf(el),
          shown: shown(el),
          testIds: testIdsIn(el),
        })),
        // bsky.app's dialogs and menus turn clicks off for the page below: they hit <html> then
        pointerEvents: {
          html: getComputedStyle(document.documentElement).pointerEvents,
          body: getComputedStyle(document.body).pointerEvents,
        },
        atCenter: kindOf(center),
        focus: kindOf(active),
        documentHasFocus: document.hasFocus(),
        scriptClasses: [...document.body.classList].filter((name) => name.startsWith('bsky-nav')),
        loadingCover: count('#feedLoadingIndicator'),
        items: count('.item'),
        selected: [...document.querySelectorAll('.item-selection-active')].map((el) =>
          el.getAttribute('data-bsky-navigator-item-index')
        ),
        sidecar: panel && {
          visible: panel.classList.contains('visible'),
          posts: count('.sidecar-post', panel),
          none: count('.sidecar-replies-none', panel),
          skeletons: count('.sidecar-skeleton', panel),
        },
      },
      null,
      2
    );
  });
}

/**
 * For `test.afterEach`: log the page's state if the test failed. The real-server job keeps no
 * screenshots, as they could show login values.
 */
export async function logPageStateOnFailure(page: Page, testInfo: TestInfo): Promise<void> {
  if (testInfo.status === testInfo.expectedStatus) return;
  const state = await describePageState(page).catch((error: Error) => error.message);
  console.log(`[Page state after "${testInfo.title}" failed]\n${state}`);
}
