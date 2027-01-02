// A topic's post as the one line the topics bar has for it. No DOM access; the text is raw.

/** The most of a post's text that is shown, in characters as readers count them. */
const MAX_CHARACTERS = 200;

/**
 * The start of a text, in one line.
 * @param {string} text
 * @returns {string}
 */
export function shortText(text) {
  const line = text.replace(/\s+/g, ' ').trim();
  // No text has more characters than units
  if (line.length <= MAX_CHARACTERS) return line;
  const characters = [];
  for (const { segment } of new Intl.Segmenter().segment(line)) {
    if (characters.length === MAX_CHARACTERS) return `${characters.join('').trimEnd()}…`;
    characters.push(segment);
  }
  return line;
}
