// The ffmetadata file that gives the overview video its chapters.

/** Escapes the characters ffmetadata treats specially in a value: = ; # \ and newlines. */
function escapeValue(value) {
  return String(value).replace(/[=;#\\\n]/g, (c) => (c === '\n' ? '\\\n' : `\\${c}`));
}

/**
 * The chapters laid end to end: each entry as given, plus its `startMs` and `endMs` in the
 * overview. The overview's ffmetadata and the site's chapter list both come from this.
 * @template {{durationMs: number}} T
 * @param {T[]} chapters
 * @returns {(T & {startMs: number, endMs: number})[]}
 */
export function layChapters(chapters) {
  let start = 0;
  return chapters.map((chapter) => {
    const laid = { ...chapter, startMs: start, endMs: start + chapter.durationMs };
    start = laid.endMs;
    return laid;
  });
}

/**
 * `;FFMETADATA1` text with one [CHAPTER] per entry, laid end to end in a millisecond timebase.
 * @param {{title: string, durationMs: number}[]} chapters
 */
export function ffmetadata(chapters) {
  const blocks = layChapters(chapters).map(
    ({ title, startMs, endMs }) =>
      `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${startMs}\nEND=${endMs}\ntitle=${escapeValue(title)}\n`
  );
  return `;FFMETADATA1\n${blocks.join('')}`;
}

/**
 * Overview order: the title first, the outro last, everything else by its NN prefix and then id.
 * @param {{id: string, base: string}[]} scenes `base` is the NN-<id> file stem.
 */
export function orderScenes(scenes) {
  const rank = (s) => (s.id === 'title' ? 0 : s.id === 'outro' ? 2 : 1);
  const nn = (s) => Number.parseInt(s.base, 10);
  return [...scenes].sort(
    (a, b) => rank(a) - rank(b) || nn(a) - nn(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}
