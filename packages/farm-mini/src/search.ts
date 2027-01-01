import { oneLine, outlineOf, type Section } from "./markdown.js";
import type { ReadableListing } from "./site.js";

export interface Match {
  page: ReadableListing;
  /** The heading to read first, unless the whole page is about the query. */
  section?: string | undefined;
  /** Only the best pages have these two. */
  excerpt?: string | undefined;
}

/** Words with how much each says about a text. */
type Words = Map<string, number>;

interface Index {
  pages: ReadableListing[];
  sizes: number[];
  average: number;
  /** Each word with its weight on every page that has it. */
  postings: Map<string, Map<number, number>>;
}

// A word in the title says more about a page than one in the text.
const TITLE = 8;
const HEADING = 3;
const SUMMARY = 3;
// Okapi BM25's usual constants: how soon a repeated word stops counting, and how much length does.
const REPEATS = 1.2;
const LENGTH = 0.75;
// Another form of the word, such as "permission" for "permissions", or a longer word around it.
const FORM = 0.6;
const INSIDE = 0.15;
// The endpoint is public. These bound what one query can cost, whatever letters it is made of.
const MAX_WORDS = 16;
const MAX_ALIKE = 16;
const MAX_EXCERPTS = 10;
const EXCERPT = 200;
// Questions are full of these. In a small site they look rarer, and so more telling, than they are.
const FILLER = new Set(
  (
    "a an and are as at be but by can cant could did do does dont for from had has have how i if in " +
    "into is it its me my of on or our should so that the their them then there these they this to " +
    "us was we were what whats when where which who why will with wont would you your"
  ).split(" "),
);

function split(text: string): string[] {
  const words = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’]/g, "");
  return words.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

/** Leave out where links go. Their addresses are full of words about other pages. */
const plain = (text: string) => text.replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, "$1");

function count(words: Words, found: string[], weight: number) {
  for (const word of found) words.set(word, (words.get(word) ?? 0) + weight);
}

interface Text {
  text: string;
  words: Set<string>;
}

/** The text from one heading to the next. Any text before the first heading has no section. */
interface Part {
  section: Section | undefined;
  title: Set<string>;
  words: Set<string>;
  source: string[];
  /** Split on first use. Most parts are never the best answer to anything. */
  lines?: Text[];
}

interface Entry {
  words: Words;
  size: number;
  parts: Part[];
}

// Reading a guide costs more than searching it, so keep its words until the page changes.
const entries = new WeakMap<ReadableListing, Entry>();

function readEntry(page: ReadableListing) {
  let entry = entries.get(page);
  if (entry) return entry;
  const { lines, sections } = outlineOf(page.markdown);
  const words: Words = new Map();
  let size = 0;
  function readPart(from: number, to: number, section?: Section): Part {
    const source = lines.slice(from, to);
    const found = split(plain(source.join("\n")));
    const title = section ? split(section.title) : [];
    size += found.length;
    count(words, found, 1);
    count(words, title, HEADING);
    return { section, title: new Set(title), words: new Set(found), source };
  }
  const parts = [readPart(0, sections[0]?.start ?? lines.length)];
  for (const [i, section] of sections.entries()) {
    parts.push(readPart(section.start + 1, sections[i + 1]?.start ?? lines.length, section));
  }
  count(words, split(`${page.description ?? ""} ${page.path}`), SUMMARY);
  count(words, split(page.title), TITLE);
  entry = { words, size, parts };
  entries.set(page, entry);
  return entry;
}

function createIndex(pages: ReadableListing[]): Index {
  const postings: Index["postings"] = new Map();
  const sizes = pages.map((page, i) => {
    const { words, size } = readEntry(page);
    for (const [word, weight] of words) {
      const found = postings.get(word);
      if (found) found.set(i, weight);
      else postings.set(word, new Map([[i, weight]]));
    }
    return size;
  });
  const average = sizes.reduce((total, size) => total + size, 0) / (pages.length || 1) || 1;
  return { pages, sizes, average, postings };
}

/** How well a word on a page answers a word of the query, from 0 to 1. */
function likeness(word: string, wanted: string, short: boolean) {
  const extra = word.length - wanted.length;
  if (extra <= 0) {
    if (word === wanted) return 1;
    return extra > -4 && word.length > 2 && wanted.startsWith(word) ? FORM : 0;
  }
  // Without spaces between words, a whole sentence is one word.
  if (short || !word.includes(wanted)) return 0;
  return extra < 4 && wanted.length > 2 && word.startsWith(wanted) ? FORM : INSIDE;
}

/** For each word of the query, the words that answer it with what they are worth, best first. */
type Worth = [word: string, value: number][][];

function rate(words: Set<string>, worth: Worth) {
  let score = 0;
  for (const answers of worth) {
    for (const [word, value] of answers) {
      if (!words.has(word)) continue;
      score += value;
      break;
    }
  }
  return score;
}

/** The part of a page that answers the query best, with the line to show for it. */
function locate(page: ReadableListing, worth: Worth) {
  let best: Part | undefined;
  let top = 0;
  for (const part of readEntry(page).parts) {
    const score = rate(part.words, worth) + 2 * rate(part.title, worth);
    if (score > top) [top, best] = [score, part];
  }
  if (!best) return { section: undefined, excerpt: undefined };
  best.lines ??= best.source.map((line) => {
    const text = plain(line);
    return { text, words: new Set(split(text)) };
  });
  // When only the heading matches, show how its text starts.
  let excerpt = best.lines.find(({ text, words }) => words.size && !/^\s*[`~<]/.test(text))?.text;
  top = 0;
  for (const { text, words } of best.lines) {
    const score = rate(words, worth);
    if (score > top) [top, excerpt] = [score, text];
  }
  const { section } = best;
  // The page's own heading covers the whole page.
  const whole = section?.start === 0 && section.end === outlineOf(page.markdown).lines.length;
  return { section: whole ? undefined : section?.id, excerpt: excerpt && shorten(excerpt) };
}

function shorten(line: string) {
  const text = oneLine(line.replace(/^[\s>*+|-]+|[`*|]+/g, ""));
  if (text.length <= EXCERPT) return text;
  const end = text.lastIndexOf(" ", EXCERPT);
  return text.slice(0, end > 0 ? end : EXCERPT).toWellFormed() + "…";
}

/** Rank pages by the words they share with a query or a question. A rare word counts for more. */
export function createSearch(readable: () => ReadableListing[]) {
  let index: Index | undefined;

  return function search(query: string, limit: number): Match[] {
    const pages = readable();
    if (index?.pages.length !== pages.length || pages.some((page, i) => page !== index!.pages[i])) {
      index = createIndex(pages);
    }
    const { postings, sizes, average } = index;
    const scores = new Map<number, number>();
    const worth: Worth = [];
    const words = [...new Set(split(query))];
    const telling = words.filter((word) => !FILLER.has(word));
    for (const wanted of (telling.length ? telling : words).slice(0, MAX_WORDS)) {
      // "ai" is inside "email". A short word counts only where a script has no spaces.
      const short = wanted.length < 3 && !/\P{ASCII}/u.test(wanted);
      const found: { word: string; like: number; on: Map<number, number> }[] = [];
      for (const [word, on] of postings) {
        const like = likeness(word, wanted, short);
        if (like) found.push({ word, like, on });
      }
      // The closest words first. Of two that contain it, the shorter is closer.
      found.sort((a, b) => b.like - a.like || a.word.length - b.word.length);
      const alike = found.slice(0, MAX_ALIKE);
      const weights = new Map<number, number>();
      const named = new Set<number>();
      for (const { like, on } of alike) {
        for (const [i, weight] of on) {
          weights.set(i, (weights.get(i) ?? 0) + weight * like);
          if (like > INSIDE) named.add(i);
        }
      }
      if (!weights.size) continue;
      const pagesWith = named.size || weights.size;
      const rare = Math.log(1 + (pages.length - pagesWith + 0.5) / (pagesWith + 0.5));
      worth.push(alike.map(({ word, like }) => [word, like * rare]));
      for (const [i, weight] of weights) {
        const length = REPEATS * (1 - LENGTH + (LENGTH * sizes[i]!) / average);
        scores.set(i, (scores.get(i) ?? 0) + (rare * weight * (REPEATS + 1)) / (weight + length));
      }
    }
    return [...scores]
      .sort(([a, first], [b, second]) => second - first || a - b)
      .slice(0, limit)
      .map(([i], rank) => ({
        page: pages[i]!,
        ...(rank < MAX_EXCERPTS && locate(pages[i]!, worth)),
      }));
  };
}
