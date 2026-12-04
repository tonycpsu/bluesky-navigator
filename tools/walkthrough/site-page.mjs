// The walkthrough site's page (index.html), built from the overview's chapters (out/chapters.json,
// written by assemble.mjs) and the scenes' titles and intro lines. Pure: site.mjs does the files.

export const REPO_URL = 'https://github.com/tonycpsu/bluesky-navigator';
// The outro card's "Install: github.com/tonycpsu/bluesky-navigator", at the README's install steps.
export const INSTALL_URL = `${REPO_URL}#usage`;
export const ASSETS_MANIFEST_URL = `${REPO_URL}/blob/main/tools/fake-bluesky/assets/manifest.json`;
export const TITLE_ID = 'title';
// Element ids the page uses itself; a feature anchor (its scene id) must not take one.
const RESERVED_IDS = new Set(['overview', 'chapters', 'features']);

/** Escapes text for HTML content and double-quoted attribute values. */
export function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
}

/** A start time for display: m:ss, or h:mm:ss from an hour on. Rounds down to whole seconds. */
export function formatTime(ms) {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Seconds, as the page seeks to them (and a media fragment `#t=` reads them). */
export function seconds(ms) {
  return String(Math.round(ms) / 1000);
}

/**
 * The page's features: every chapter but the title card, in chapter order, with the scene's intro
 * line and the clip and poster paths in the site.
 * @param {{id: string, base: string, title: string, startMs: number}[]} chapters
 * @param {Record<string, string>} intros scene id to its `intro`
 */
export function siteFeatures(chapters, intros) {
  return chapters
    .filter((c) => c.id !== TITLE_ID)
    .map((c) => {
      const intro = intros[c.id];
      if (!intro) throw new Error(`scene "${c.id}" has no intro line`);
      if (RESERVED_IDS.has(c.id)) throw new Error(`scene id "${c.id}" is reserved by the page`);
      return {
        id: c.id,
        title: c.title,
        intro,
        startMs: c.startMs,
        clip: `clips/${c.base}.mp4`,
        poster: `posters/${c.base}.jpg`,
      };
    });
}

const STYLE = `
  :root {
    color-scheme: light dark;
    --bg: #f8fafc; --fg: #0f172a; --muted: #475569; --card: #ffffff; --line: #e2e8f0;
    --accent: #c2410c; --bar: #f26a2f; --hover: #fff7ed;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0b1220; --fg: #e2e8f0; --muted: #94a3b8; --card: #111a2e; --line: #1e293b;
      --accent: #fb923c; --hover: #1c2438;
    }
  }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0; background: var(--bg); color: var(--fg);
    font: 16px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  }
  main { max-width: 1040px; margin: 0 auto; padding: 32px 16px 48px; }
  a { color: var(--accent); }
  header h1 { margin: 0; font-size: clamp(28px, 5vw, 40px); line-height: 1.15; letter-spacing: -0.5px; }
  header .bar { width: 72px; height: 4px; border-radius: 2px; background: var(--bar); margin: 14px 0; }
  header p { margin: 0 0 6px; color: var(--muted); font-size: 18px; }
  .links { display: flex; flex-wrap: wrap; gap: 8px 20px; margin: 12px 0 0; padding: 0; list-style: none; }
  .links a { font-weight: 600; }
  video {
    display: block; width: 100%; height: auto; aspect-ratio: 1280 / 800;
    background: #000; border-radius: 10px; border: 1px solid var(--line);
  }
  #overview { margin: 28px 0 0; }
  h2 { font-size: 22px; margin: 40px 0 12px; }
  #chapters ol {
    list-style: none; margin: 0; padding: 0;
    display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 4px 16px;
  }
  #chapters a {
    display: flex; gap: 12px; align-items: baseline; padding: 6px 10px; border-radius: 6px;
    color: var(--fg); text-decoration: none;
  }
  #chapters a:hover, #chapters a:focus-visible { background: var(--hover); }
  #chapters a[aria-current="true"] { background: var(--hover); box-shadow: inset 3px 0 0 var(--bar); }
  #chapters time { color: var(--muted); font-variant-numeric: tabular-nums; min-width: 3.2em; }
  .feature {
    margin: 0 0 28px; padding: 20px; background: var(--card);
    border: 1px solid var(--line); border-radius: 12px; scroll-margin-top: 16px;
  }
  .feature h3 { margin: 0; font-size: 20px; }
  .feature h3 a { color: inherit; text-decoration: none; }
  .feature h3 a:hover { text-decoration: underline; }
  .feature p { margin: 4px 0 14px; color: var(--muted); }
  .feature .seek { display: inline-block; margin-top: 10px; font-size: 14px; }
  footer { margin-top: 40px; padding-top: 16px; border-top: 1px solid var(--line); color: var(--muted); font-size: 14px; }
  footer p { margin: 0 0 8px; }
  @media (max-width: 600px) {
    main { padding-top: 20px; }
    .feature { padding: 14px; border-radius: 10px; }
    #chapters ol { grid-template-columns: 1fr; }
  }
`;

// Chapter links seek the overview and play it; without the script they open the overview at that
// time (a media fragment). The chapter being played is marked.
const SCRIPT = `
  const video = document.querySelector('#overview video');
  const links = [...document.querySelectorAll('a[data-start]')];
  for (const link of links) {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      video.currentTime = Number(link.dataset.start);
      video.play().catch(() => {});
      video.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }
  const marks = links.filter((a) => a.closest('#chapters'));
  video.addEventListener('timeupdate', () => {
    let current;
    for (const a of marks) if (video.currentTime + 0.25 >= Number(a.dataset.start)) current = a;
    for (const a of marks) a.setAttribute('aria-current', String(a === current));
  });
`;

/**
 * The page's HTML.
 * @param {object} options
 * @param {{title: string, startMs: number}[]} options.chapters the overview's chapters, in order
 * @param {ReturnType<typeof siteFeatures>} options.features
 * @param {string} [options.build] a line on where the build came from (a commit), shown last
 */
export function renderPage({ chapters, features, build }) {
  const seekLink = (startMs, text) =>
    `<a href="overview.mp4#t=${seconds(startMs)}" data-start="${seconds(startMs)}">${text}</a>`;
  const chapterItems = chapters
    .map(
      (c) =>
        `      <li>${seekLink(c.startMs, `<time>${formatTime(c.startMs)}</time><span>${escapeHtml(c.title)}</span>`)}</li>`
    )
    .join('\n');
  const featureSections = features
    .map(
      (f) => `    <section class="feature" id="${escapeHtml(f.id)}">
      <h3><a href="#${escapeHtml(f.id)}">${escapeHtml(f.title)}</a></h3>
      <p>${escapeHtml(f.intro)}</p>
      <video controls preload="none" playsinline poster="${escapeHtml(f.poster)}" src="${escapeHtml(f.clip)}"></video>
      ${seekLink(f.startMs, `In the full walkthrough at ${formatTime(f.startMs)}`).replace('<a ', '<a class="seek" ')}
    </section>`
    )
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Bluesky Navigator walkthrough</title>
  <meta name="description" content="Video walkthrough of Bluesky Navigator, a userscript that adds keyboard navigation, read tracking and more to bsky.app.">
  <meta property="og:title" content="Bluesky Navigator walkthrough">
  <meta property="og:image" content="poster.jpg">
  <style>${STYLE}</style>
</head>
<body>
<main>
  <header>
    <h1>Bluesky Navigator walkthrough</h1>
    <div class="bar"></div>
    <p>Keyboard navigation, read tracking and more for bsky.app, in a userscript.</p>
    <ul class="links">
      <li><a href="${INSTALL_URL}">Install</a></li>
      <li><a href="${REPO_URL}">GitHub repository</a></li>
      <li><a href="#features">Feature clips</a></li>
    </ul>
  </header>

  <section id="overview" aria-label="Full walkthrough">
    <video controls preload="metadata" playsinline poster="poster.jpg" src="overview.mp4"></video>
  </section>

  <section id="chapters">
    <h2>Chapters</h2>
    <ol>
${chapterItems}
    </ol>
  </section>

  <section id="features">
    <h2>Features, one clip each</h2>
${featureSections}
  </section>

  <footer>
    <p>Everything shown is invented: the accounts, posts and replies come from a made-up world served
    by a fake Bluesky API in place of the real one, and nothing was posted anywhere. The photos are public domain or CC0,
    from Wikimedia Commons (<a href="${ASSETS_MANIFEST_URL}">sources and licenses</a>).</p>
    <p>The videos are recorded and rebuilt automatically after each change to the
    <a href="${REPO_URL}">repository</a>'s main branch.${build ? ` ${escapeHtml(build)}` : ''}</p>
  </footer>
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
