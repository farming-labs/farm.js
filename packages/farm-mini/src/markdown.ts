/** Authored Markdown with its own public URL. */
export interface Markdown {
  path: string;
  url: string;
  content: string;
}

const FRONT_MATTER = /^\uFEFF?---\r?\n[^]*?\r?\n---[ \t]*(?:\r?\n|$)/;
const OPENING_FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})/;
const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;

export function withoutFrontMatter(content: string) {
  return content.replace(FRONT_MATTER, "");
}

export function oneLine(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

export function linkText(value: string) {
  return oneLine(value).replace(/[\\[\]()<>*_~`]/g, "\\$&");
}

export interface Section {
  id: string;
  level: number;
  title: string;
  /** The heading's line, and the line of the next heading at the same or a higher level. */
  start: number;
  end: number;
}

interface Outline {
  lines: string[];
  sections: Section[];
}

// A page is read many times between edits. An edit brings a new object.
const outlines = new WeakMap<Markdown, Outline>();

export function outlineOf(markdown: Markdown): Outline {
  let outline = outlines.get(markdown);
  if (!outline) {
    const lines = withoutFrontMatter(markdown.content).split(/\r\n?|\n/);
    outline = { lines, sections: readSections(lines) };
    outlines.set(markdown, outline);
  }
  return outline;
}

function readSections(lines: string[]) {
  const sections: Section[] = [];
  const open: Section[] = [];
  const repeats = new Map<string, number>();
  let fence = "";
  for (const [start, line] of lines.entries()) {
    if (fence) {
      if (CLOSING_FENCE.exec(line)?.[1]!.startsWith(fence)) fence = "";
      continue;
    }
    fence = OPENING_FENCE.exec(line)?.[1] ?? "";
    const heading = fence ? null : HEADING.exec(line);
    if (!heading) continue;
    const level = heading[1]!.length;
    const title = heading[2]!.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*_~]/g, "");
    // GitHub's anchors, as in @farm.js/core. A repeated heading gets the next free number.
    const slug =
      title
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, "")
        .trim()
        .replace(/\s/g, "-") || "section";
    let repeat = repeats.get(slug) ?? 0;
    let id = slug;
    while (repeats.has(id)) id = slug + "-" + ++repeat;
    repeats.set(id, 0).set(slug, repeat);
    const section = { id, level, title, start, end: lines.length };
    while (open.length && open.at(-1)!.level >= level) open.pop()!.end = start;
    open.push(section);
    sections.push(section);
  }
  return sections;
}

const tokens = (text: string) => Math.ceil(text.length / 4);
const loosen = (id: string) => id.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * The section with this id. A site can make its own heading ids, so `what-s-new` and `What's new`
 * also find `whats-new`, unless they fit more than one heading.
 */
function findSection(sections: Section[], wanted: string) {
  const exact = sections.find(({ id }) => id === wanted);
  const loose = loosen(wanted);
  if (exact || !loose) return exact;
  const close = sections.filter(({ id }) => loosen(id) === loose);
  return close.length === 1 ? close[0] : undefined;
}

/** How a reader asks for a part: in a URL's query, or as an argument of the MCP tool. */
interface Style {
  ask: string;
  item(section: Section): string;
}

const inTool: Style = {
  ask: "Set `section` to one of these ids to read that part.",
  item: ({ id, title }) => `\`${id}\` ${oneLine(title)}`,
};

/** The headings with their sizes, or the text under the one that `wanted` names. */
export function readSection(markdown: Markdown, wanted: string | null, style = inTool) {
  const { lines, sections } = outlineOf(markdown);
  const read = ({ start, end }: Section) => lines.slice(start, end).join("\n").trim();
  const found = wanted === null ? undefined : findSection(sections, wanted);
  if (found) return { status: 200, text: read(found) + "\n" };
  const top = sections.reduce((top, { level }) => Math.min(top, level), 6);
  const list = sections.map((section) =>
    wanted === null
      ? `${"  ".repeat(section.level - top)}- ${style.item(section)} ~${tokens(read(section))} tokens`
      : `- \`${section.id}\``,
  );
  const { path, content } = markdown;
  const intro =
    wanted === null
      ? `# Outline of ${path}\n\nAbout ${tokens(content)} tokens in total. ${style.ask}`
      : `# Section not found\n\nRequest one of these from ${path}${style === inTool ? "" : " with `?section=<id>`"}.`;
  return {
    status: wanted === null ? 200 : 404,
    text: `${intro}\n\n${list.join("\n") || "This page has no headings."}\n`,
  };
}

/**
 * Answer `?outline` with the headings and `?section=<id>` with the text under one of them, like
 * the Markdown in @farm.js/core. Any other query reads the whole page.
 */
export function readPart(markdown: Markdown, query: string) {
  const params = new URLSearchParams(query);
  const wanted = params.get("section");
  if (wanted === null && !params.has("outline")) return;
  return readSection(markdown, wanted, {
    ask: "Request one section with `?section=<id>`.",
    item: ({ id, title }) =>
      `[${linkText(title)}](${markdown.path}?section=${encodeURIComponent(id)})`,
  });
}
