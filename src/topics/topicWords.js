// Which words tell a trending topic from the others, for choosing its posts (topicPicks.js). How
// common a word is elsewhere comes from the topics read before and the names and descriptions of
// all that trend, so that no other topic has to be read for it. No DOM access.

/** Common words, which say nothing about a topic. Those under 4 letters never count. */
const COMMON = new Set(
  (
    "about actually after again against ain't almost already also always another anyone anything " +
    "aren't around away back because been before being best better between both came can't cannot " +
    "come could couldn't didn't does doesn't doing don't done down each either else even ever every " +
    "everyone everything feel find first from getting give goes going gonna good great hadn't " +
    "happen hasn't have haven't having he's here hers herself himself http https i'll i'm i've into isn't " +
    "it's itself just keep know last least less let's like literally little long look looks lots made " +
    'make makes making many maybe mean might more most much must myself need never next nothing now ' +
    'okay once only other others ours over people please pretty probably quite rather really right ' +
    "said same says seem seems seen shall she's should shouldn't since some someone something " +
    "still stop such sure take than thank thanks that that's their theirs them themselves then " +
    "there there's these they they're they've thing things think this those though through time " +
    "today together told tomorrow tonight took under until upon used very want wants wasn't " +
    "we'll we're we've well went were weren't what what's when where which while who's whole whom " +
    "whose will wish with within without won't would wouldn't yeah year years yesterday you're " +
    "you've your yours yourself"
  ).split(' ')
);
/** Addresses, and words cut off in the middle as those shown for long ones are. */
const ADDRESSES =
  /https?:\/\/\S+|\S+\.(?:com|org|net|gov|edu|co|uk|app|io|social)(?:\/\S*)?|\S+…/giu;
const WORD = /[\p{L}\p{M}\p{N}']{4,}/gu;

/** How many topics read before are kept to compare with. */
const MAX_TOPICS = 25;
/** What shares are turned into counts of, whatever was read: posts of about 25 topics. */
const ALL_POSTS = 2500;
/** The share of other posts with a word before any are read, and how many read ones that counts as. */
const PRIOR_SHARE = 0.004;
const PRIOR_POSTS = 200;
/** A word stands for a topic only if this many of its posts have it, and this much of its use is there. */
const MIN_POSTS = 4;
const MIN_SHARE_HERE = 0.25;
/**
 * What a word of the topic's own name and description is worth besides, once this part of its posts
 * have it, and less before: Bluesky renames topics while most posts are still about what it was.
 */
const NAMED_WEIGHT = 0.8;
const NAMED_PART = 0.1;

/** A text without addresses. */
export function plainText(text) {
  return String(text ?? '').replace(ADDRESSES, ' ');
}

/**
 * The words of a text that can say something about its topic, each once. They are only compared: an
 * `s` at the end is left out, so that a plural matches its singular.
 * @param {string} text
 * @returns {string[]}
 */
export function wordsOf(text) {
  const words = plainText(text).toLowerCase().replace(/’/g, "'").match(WORD) ?? [];
  const telling = words.filter((word) => !COMMON.has(word));
  return [
    ...new Set(
      telling.map((word) => word.replace(/'s?$/, '').replace(/(?<=\p{L}{4})(?<!s)s$/u, ''))
    ),
  ];
}

/** In how many of these lists of words each word is. */
function countWords(docs) {
  const counts = new Map();
  for (const word of docs.flat()) counts.set(word, (counts.get(word) ?? 0) + 1);
  return counts;
}

/** What has been read of all topics, to tell how common a word is. */
export class WordBackground {
  constructor() {
    // By topic id, read longest ago first: `counts` of its words, and of how many posts
    this.topics = new Map();
  }

  /**
   * @param {string} topicId
   * @param {string[][]} docs the words of each of its posts
   */
  note(topicId, docs) {
    this.topics.delete(topicId);
    this.topics.set(topicId, { counts: countWords(docs), total: docs.length });
    for (const oldest of this.topics.keys()) {
      if (this.topics.size <= MAX_TOPICS) break;
      this.topics.delete(oldest);
    }
  }

  /**
   * How common a word is outside a topic.
   * @param {string} topicId
   * @param {object[]} trends all Trends now
   * @returns {(word: string) => number} its share of the posts there, from 0 to 1
   */
  outside(topicId, trends) {
    const others = [...this.topics].filter(([id]) => id !== topicId).map(([, topic]) => topic);
    const named = trends.filter((trend) => trend.topicId !== topicId).map(namedWords);
    others.push({ counts: countWords(named), total: named.length });
    const total = others.reduce((sum, topic) => sum + topic.total, 0);
    return (word) => {
      const count = others.reduce((sum, { counts }) => sum + (counts.get(word) ?? 0), 0);
      return (count + PRIOR_SHARE * PRIOR_POSTS) / (total + PRIOR_POSTS);
    };
  }
}

/** The words of a topic's name and description. */
export function namedWords({ name, description }) {
  return wordsOf(`${name} ${description ?? ''}`);
}

/**
 * The words that stand for a topic, and how much each says: one that many of its posts have and few
 * others. Those of its name and description count more, as far as its posts have them.
 * @param {object} trend Trend
 * @param {string[][]} docs the words of each of its posts
 * @param {(word: string) => number} outside from `WordBackground.outside`
 * @returns {Map<string, number>}
 */
export function keywordsOf(trend, docs, outside) {
  const keywords = new Map();
  const counts = countWords(docs);
  for (const [word, count] of counts) {
    const everywhere = count + outside(word) * ALL_POSTS;
    if (count < MIN_POSTS || count / everywhere <= MIN_SHARE_HERE) continue;
    const weight = (count / docs.length) * Math.log(ALL_POSTS / everywhere);
    if (weight > 0) keywords.set(word, weight);
  }
  for (const word of namedWords(trend)) {
    const part = (counts.get(word) ?? 0) / docs.length;
    const weight = NAMED_WEIGHT * Math.min(1, part / NAMED_PART);
    if (weight > 0) keywords.set(word, (keywords.get(word) ?? 0) + weight);
  }
  return keywords;
}
