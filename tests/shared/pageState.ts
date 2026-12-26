import type { Page } from '@playwright/test';

/**
 * What has the page's attention, for the log of a failed real-server test: the open dialogs, the
 * focused element, and what the script is doing. That workflow's log is public and it keeps no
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
    const active = document.activeElement;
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
          shown: el.getClientRects().length > 0,
          hasFocus: el.contains(active),
        })),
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
