// The filmed overlays every scene uses: captions, spotlights, a cursor dot and key badges.
//
// Ported to JS from frontline-presence's frontend/e2e/walkthrough-helpers.ts (annotation,
// highlight, hoverAndClick and smoothScroll helpers). The Signal, bot, mobile and theme helpers
// were dropped. Nothing here uses the wall clock or Math.random, so frames repeat across runs.
//
// `record.mjs` hands this whole module to scenes as `ov`.

/* global process */

/** Playback speed, video-player style: 1 is realtime, 2 is twice as fast, 0.5 half speed. */
export const SPEED = (() => {
  const speed = parseFloat(process.env.WALKTHROUGH_SPEED || '1');
  return Number.isFinite(speed) && speed > 0 ? speed : 1;
})();

/** Scales a dwell time in milliseconds by `SPEED`. */
export const wait = (ms) => ms / SPEED;

/** How long a viewer needs to read `text`: 250 words per minute, at least 2500 ms. */
export function readTime(text) {
  const words = String(text).trim().split(/\s+/).filter(Boolean).length;
  return Math.max(2500, (words / 250) * 60_000);
}

/** A small seeded generator (mulberry32): the same seed gives the same sequence. */
export function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const JITTER_SEED = 20261201;
let jitter = createRng(JITTER_SEED);

/** Restarts the click jitter, so each scene's clicks land the same way on every run. */
export function resetJitter() {
  jitter = createRng(JITTER_SEED);
}

const ORANGE = '#f26a2f';

const OVERLAY_CSS = `
  #walkthrough-annotation {
    position: fixed; bottom: 28px; left: 50%; transform: translateX(-50%);
    background: rgba(17, 24, 39, 0.94); color: #fff;
    padding: 14px 28px; border-radius: 10px; font: 500 24px/1.3 system-ui, sans-serif;
    z-index: 2147483000; box-shadow: 0 4px 20px rgba(0, 0, 0, 0.35);
    text-align: center; max-width: 80%; border-bottom: 3px solid ${ORANGE};
    /* Without it, a box at left: 50% wraps at half the viewport, well short of max-width. */
    width: max-content; box-sizing: border-box; pointer-events: none;
  }
  #walkthrough-dim { position: fixed; inset: 0; z-index: 2147482990; pointer-events: none;
    background: rgba(0, 0, 0, 0.35); }
  #walkthrough-highlight {
    position: fixed; z-index: 2147482995; pointer-events: none; border-radius: 8px;
    border: 3px solid ${ORANGE};
    box-shadow: 0 0 0 4px rgba(242, 106, 47, 0.25), 0 0 20px rgba(242, 106, 47, 0.3);
  }
  #walkthrough-highlight .wt-label {
    position: absolute; left: 50%; transform: translateX(-50%);
    background: rgba(17, 24, 39, 0.92); color: #fff; padding: 2px 10px; border-radius: 4px;
    font: 500 15px system-ui, sans-serif; white-space: nowrap;
  }
  #walkthrough-key {
    position: fixed; bottom: 100px; left: 50%; transform: translateX(-50%);
    min-width: 64px; padding: 8px 20px; border-radius: 10px; text-align: center;
    background: #f8fafc; color: #111827; font: 700 32px/1.2 ui-monospace, Menlo, monospace;
    border: 2px solid #94a3b8; border-bottom-width: 6px;
    z-index: 2147483000; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35); pointer-events: none;
  }
  #walkthrough-intro {
    position: fixed; inset: 0; z-index: 2147483100; pointer-events: none;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 20px; padding: 0 80px; box-sizing: border-box; text-align: center;
    background: rgba(11, 18, 32, 0.93); color: #fff; font-family: system-ui, sans-serif;
    text-shadow: 0 2px 12px rgba(0, 0, 0, 0.6);
    opacity: 0; transition: opacity var(--wt-fade, 300ms) ease;
  }
  #walkthrough-intro.wt-in { opacity: 1; }
  #walkthrough-intro h1 { margin: 0; font-size: 56px; font-weight: 700; letter-spacing: -1px; }
  #walkthrough-intro .wt-bar { width: 120px; height: 5px; border-radius: 3px; background: ${ORANGE}; }
  #walkthrough-intro .wt-line { margin: 0; font-size: 30px; line-height: 1.35; color: #cbd5e1;
    max-width: 900px; }
  #walkthrough-intro .wt-note { margin: 4px 0 0; font-size: 22px; color: #fdba74; }
  #walkthrough-cursor {
    position: fixed; left: 0; top: 0; width: 22px; height: 22px; margin: -11px 0 0 -11px;
    border-radius: 50%; background: rgba(242, 106, 47, 0.55); border: 2px solid #fff;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.4); z-index: 2147483647; pointer-events: none;
    display: none; transition: transform 0.12s ease-out;
  }
  #walkthrough-cursor.wt-down { transform: scale(0.7); }
  /* Hidden pending a fix to the script, not part of the video. The userscript shows this
     "New posts" pill (src/handlers/ItemHandler.js showNewPostsPill, triggered from the
     loadNewerButton observer) whenever bsky.app mounts its scroll-to-top button, which
     bsky.app now does on any scroll, so the pill appears with nothing new. */
  #bsky-navigator-new-posts-pill { display: none !important; }
`;

// Runs in the page; serialized with toString(), so it can't close over anything.
function pageSetup(css) {
  const mount = () => {
    const style = document.createElement('style');
    style.id = 'walkthrough-style';
    style.textContent = css;
    document.documentElement.appendChild(style);
    const cursor = document.createElement('div');
    cursor.id = 'walkthrough-cursor';
    document.documentElement.appendChild(cursor);
    window.addEventListener(
      'mousemove',
      (event) => {
        cursor.style.display = 'block';
        cursor.style.left = `${event.clientX}px`;
        cursor.style.top = `${event.clientY}px`;
      },
      true
    );
    window.addEventListener('mousedown', () => cursor.classList.add('wt-down'), true);
    window.addEventListener('mouseup', () => cursor.classList.remove('wt-down'), true);
  };
  if (document.documentElement) mount();
  else document.addEventListener('readystatechange', mount, { once: true });
}

/**
 * Gives every page in `context` the overlay styles, the cursor dot (it follows the mouse, and
 * shrinks while a button is down) and the rule that hides the "New posts" pill.
 */
export async function installCursor(context) {
  await context.addInitScript({
    content: `(${pageSetup.toString()})(${JSON.stringify(OVERLAY_CSS)});`,
  });
}

const CAPTION_MARGIN = 16;

/**
 * Where a caption goes while the script's replies sidecar is open on the right, so the caption
 * stays off it: centered in the space left of the panel (`panelLeft`, viewport pixels) and no
 * wider than that space. `undefined` when no panel is open (the caption is centered as usual).
 */
export function captionPlacement(panelLeft) {
  if (!(panelLeft > 0)) return undefined;
  const space = panelLeft - CAPTION_MARGIN;
  return { center: space / 2, maxWidth: space - CAPTION_MARGIN };
}

/** `captionPlacement` for the page as it is now. */
async function currentCaptionPlacement(page) {
  const panelLeft = await page.evaluate(() => {
    const panel = document.querySelector('#fixed-sidecar-panel.visible');
    return panel ? panel.getBoundingClientRect().left : undefined;
  });
  return captionPlacement(panelLeft);
}

/** Shows a caption box for `ms` (default: long enough to read), then returns. It stays up. */
export async function showAnnotation(page, text, ms = readTime(text)) {
  await page.evaluate(
    ({ message, place }) => {
      document.getElementById('walkthrough-annotation')?.remove();
      const box = document.createElement('div');
      box.id = 'walkthrough-annotation';
      box.textContent = message;
      if (place) {
        box.style.left = `${place.center}px`;
        box.style.maxWidth = `${place.maxWidth}px`;
      }
      document.documentElement.appendChild(box);
    },
    { message: text, place: await currentCaptionPlacement(page) }
  );
  if (ms > 0) await page.waitForTimeout(wait(ms));
}

export async function hideAnnotation(page) {
  await page.evaluate(() => document.getElementById('walkthrough-annotation')?.remove());
}

const CAPTION_ZONE = 170;
const LABEL_HEIGHT = 26;
const LABEL_GAP = 6;

/**
 * Where a spotlight label goes: `{top}` in viewport pixels. Tries below the ring, then above
 * it, then inside its top edge, taking the first that fits between the top of the frame and the
 * caption zone (the bottom 170 px); if none does, clamps into that band.
 */
export function labelPosition(box, viewportHeight) {
  const limit = viewportHeight - CAPTION_ZONE - LABEL_HEIGHT;
  const ringTop = box.y - 4;
  const ringBottom = box.y + box.height + 4;
  const candidates = [ringBottom + LABEL_GAP, ringTop - LABEL_GAP - LABEL_HEIGHT, ringTop + 10];
  const fits = candidates.find((top) => top >= 0 && top <= limit);
  return { top: fits ?? Math.min(Math.max(candidates[2], 0), limit) };
}

/**
 * Dims the page except for `locator`, and rings it, with an optional label under the ring.
 * Stays up until `clearHighlight`. With `{ scrim: false }` only the ring and label are drawn,
 * so the element keeps its own look (for showing a dimmed or faded state).
 */
export async function highlight(page, locator, label, ms = 2000, { scrim = true } = {}) {
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  // Smooth scrolling may still be moving the element: read until two reads agree.
  let box = await locator.boundingBox();
  for (let i = 0; i < 20 && box; i += 1) {
    await page.waitForTimeout(50);
    const next = await locator.boundingBox();
    const settled = next && next.x === box.x && next.y === box.y;
    box = next;
    if (settled) break;
  }
  if (!box) return;
  await page.evaluate(
    ({ box, label, labelTop, scrim }) => {
      document.getElementById('walkthrough-highlight')?.remove();
      document.getElementById('walkthrough-dim')?.remove();
      const svg =
        `<svg xmlns='http://www.w3.org/2000/svg' width='100%' height='100%'>` +
        `<defs><mask id='m'><rect width='100%' height='100%' fill='white'/>` +
        `<rect x='${box.x - 6}' y='${box.y - 6}' width='${box.width + 12}' ` +
        `height='${box.height + 12}' rx='10' fill='black'/></mask></defs>` +
        `<rect width='100%' height='100%' mask='url(#m)' fill='white'/></svg>`;
      const mask = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
      if (scrim) {
        const dim = document.createElement('div');
        dim.id = 'walkthrough-dim';
        dim.style.maskImage = mask;
        dim.style.webkitMaskImage = mask;
        document.documentElement.appendChild(dim);
      }

      const ring = document.createElement('div');
      ring.id = 'walkthrough-highlight';
      ring.style.cssText =
        `left: ${box.x - 4}px; top: ${box.y - 4}px; ` +
        `width: ${box.width + 8}px; height: ${box.height + 8}px;`;
      if (label) {
        const tag = document.createElement('div');
        tag.className = 'wt-label';
        tag.textContent = label;
        tag.style.top = `${labelTop - (box.y - 4)}px`;
        ring.appendChild(tag);
      }
      document.documentElement.appendChild(ring);
    },
    { box, label, labelTop: labelPosition(box, page.viewportSize().height).top, scrim }
  );
  if (ms > 0) await page.waitForTimeout(wait(ms));
}

export async function clearHighlight(page) {
  await page.evaluate(() => {
    document.getElementById('walkthrough-highlight')?.remove();
    document.getElementById('walkthrough-dim')?.remove();
  });
}

/**
 * Spotlights `locator` with a caption for `ms` (default: long enough to read), then clears both.
 * `{ scrim: false }` rings it without dimming the rest of the page.
 */
export async function spotlightWith(page, locator, text, ms = readTime(text), options) {
  await highlight(page, locator, undefined, 0, options);
  await showAnnotation(page, text, ms);
  await clearHighlight(page);
  await hideAnnotation(page);
}

/** Moves the mouse to `locator`, pauses, and clicks, a few pixels off center (seeded jitter). */
export async function hoverAndClick(page, locator, pause = 400) {
  await locator.scrollIntoViewIfNeeded();
  await page.waitForTimeout(wait(200));
  const box = await locator.boundingBox();
  if (!box) return locator.click();
  const x = box.x + box.width / 2 + (jitter() - 0.5) * 4;
  const y = box.y + box.height / 2 + (jitter() - 0.5) * 4;
  await page.mouse.move(x, y, { steps: 8 });
  await page.waitForTimeout(wait(pause));
  await page.mouse.click(x, y);
}

/** Scrolls the wheel by `deltaY` pixels in `steps` small steps. */
export async function smoothScroll(page, deltaY, steps = 4) {
  const step = deltaY / steps;
  for (let i = 0; i < steps; i += 1) {
    await page.mouse.wheel(0, step);
    await page.waitForTimeout(wait(80));
  }
}

// Badge text for keys whose Playwright names are words, written as the README writes them.
const KEY_LABELS = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Escape: 'Esc',
  // ? pressed the way a keyboard sends it, with Shift held (see 12-shortcuts), shown as ?.
  'Shift+?': '?',
};

/** The text of the badge for `key`, a Playwright key name: arrows as ← → ↑ ↓, Shift+? as ?. */
export function keyLabel(key) {
  return KEY_LABELS[key] ?? key;
}

// Space between a key badge and the caption under it, in pixels.
const KEY_GAP = 14;

/**
 * Shows `caption` (format `j / k: next / previous post`) and a badge for `key`, presses the key,
 * and holds long enough to read the caption. Both are removed afterwards.
 */
export async function pressKey(page, key, caption) {
  const label = keyLabel(key);
  await page.evaluate(
    ({ label, caption, place, gap }) => {
      document.getElementById('walkthrough-annotation')?.remove();
      document.getElementById('walkthrough-key')?.remove();
      const box = document.createElement('div');
      box.id = 'walkthrough-annotation';
      box.textContent = caption;
      const badge = document.createElement('div');
      badge.id = 'walkthrough-key';
      badge.textContent = label;
      if (place) {
        box.style.left = `${place.center}px`;
        box.style.maxWidth = `${place.maxWidth}px`;
        badge.style.left = `${place.center}px`;
      }
      document.documentElement.append(box, badge);
      // Just above the caption, however many lines it wraps to.
      badge.style.bottom = `${window.innerHeight - box.getBoundingClientRect().top + gap}px`;
    },
    { label, caption, place: await currentCaptionPlacement(page), gap: KEY_GAP }
  );
  try {
    await page.keyboard.press(key);
    await page.waitForTimeout(wait(readTime(caption)));
  } finally {
    // Cleanup must not replace an error from the key press.
    try {
      await page.evaluate(() => document.getElementById('walkthrough-key')?.remove());
      await hideAnnotation(page);
    } catch {
      // The page is gone or navigating; there is nothing left to clean.
    }
  }
}

/** The note shown wherever a feature needs the script's own API login (an App Password). */
export const APP_PASSWORD_NOTE = 'needs an App Password';
/** That note on its own line of an intro card, with where the setting is. */
export const APP_PASSWORD_INTRO_NOTE = 'Needs an App Password (AT Protocol settings)';

/** The scenes that get no intro card: the opening and closing cards and the harness check. */
export const NO_INTRO_SCENES = new Set(['title', 'outro', 'smoke']);
/** The longest intro line, in characters: one line at the card's 30 px. */
export const INTRO_MAX_LENGTH = 90;

/**
 * Why `scene` can't be recorded as it is (a feature scene needs a one-line `intro` next to its
 * `title`), or `undefined` when it is fine.
 */
export function introProblem(scene) {
  if (NO_INTRO_SCENES.has(scene.id)) return undefined;
  const { intro } = scene;
  if (typeof intro !== 'string' || !intro.trim()) {
    return `scene "${scene.id}" has no intro (a one-sentence \`intro\` next to its title)`;
  }
  if (intro.length > INTRO_MAX_LENGTH || intro.includes('\n')) {
    return `scene "${scene.id}" intro is longer than one line (${INTRO_MAX_LENGTH} characters)`;
  }
  return undefined;
}

/**
 * How long an intro card stays up, in milliseconds at speed 1: the line's reading time, kept
 * between 2500 and 3500, and a second more for a note.
 */
export function introHoldTime(line, note) {
  return Math.min(3500, readTime(line)) + (note ? 1000 : 0);
}

const INTRO_FADE_MS = 300;

/**
 * Shows a scene's intro card over the page as it is: `title` large, `line` under it and an
 * optional `note` under that, on a scrim. Fades in, holds for `introHoldTime`, fades out and is
 * removed before it returns.
 */
export async function showIntro(page, title, line, note) {
  const fade = wait(INTRO_FADE_MS);
  await page.evaluate(
    ({ title, line, note, fade }) => {
      document.getElementById('walkthrough-intro')?.remove();
      const card = document.createElement('div');
      card.id = 'walkthrough-intro';
      card.style.setProperty('--wt-fade', `${fade}ms`);
      const h1 = document.createElement('h1');
      h1.textContent = title;
      const bar = document.createElement('div');
      bar.className = 'wt-bar';
      const p = document.createElement('p');
      p.className = 'wt-line';
      p.textContent = line;
      card.append(h1, bar, p);
      if (note) {
        const n = document.createElement('p');
        n.className = 'wt-note';
        n.textContent = note;
        card.append(n);
      }
      document.documentElement.appendChild(card);
      // Start the transition from opacity 0 once the card has been laid out.
      void card.offsetWidth;
      card.classList.add('wt-in');
    },
    { title, line, note, fade }
  );
  await page.waitForTimeout(fade + wait(introHoldTime(line, note)));
  await page.evaluate(() =>
    document.getElementById('walkthrough-intro')?.classList.remove('wt-in')
  );
  await page.waitForTimeout(fade);
  await page.evaluate(() => document.getElementById('walkthrough-intro')?.remove());
}

// The overlay calls that put something in front of the viewer. The intro goes before the first.
const FIRST_VISIBLE = ['showAnnotation', 'highlight', 'spotlightWith', 'hoverAndClick', 'pressKey'];

/**
 * The overlay a feature scene gets: `overlay` (this module), except that the scene's first
 * caption, spotlight, click or key press first shows its intro card. So the card comes once the
 * scene has waited for its page to be ready, and no scene can skip it. `introShown()` tells the
 * harness whether it ran.
 */
export function withIntro(overlay, scene) {
  let shown;
  const note = scene.requiresAppPassword ? APP_PASSWORD_INTRO_NOTE : undefined;
  const wrapped = { ...overlay, introShown: () => shown !== undefined };
  for (const name of FIRST_VISIBLE) {
    wrapped[name] = async (page, ...rest) => {
      shown ??= overlay.showIntro(page, scene.title, scene.intro, note);
      await shown;
      return overlay[name](page, ...rest);
    };
  }
  return wrapped;
}
