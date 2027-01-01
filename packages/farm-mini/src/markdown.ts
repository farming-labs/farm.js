/** Authored Markdown with its own public URL. */
export interface Markdown {
  path: string;
  url: string;
  content: string;
}

const FRONT_MATTER = /^\uFEFF?---\r?\n[^]*?\r?\n---[ \t]*(?:\r?\n|$)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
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

/** Every heading, with its text up to the next heading at the same or a higher level. */
function readSections(content: string) {
  const lines = withoutFrontMatter(content).split(/\r\n?|\n/);
  const headings: { id: string; level: number; title: string; start: number }[] = [];
  const repeats = new Map<string, number>();
  let fence = "";
  for (const [start, line] of lines.entries()) {
    const marker = FENCE.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = "";
      continue;
    }
    const heading = fence ? null : HEADING.exec(line);
    if (!heading) continue;
    const title = heading[2]!.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*_~]/g, "");
    // GitHub's anchors, as in @farm.js/core. A repeated heading gets a number.
    const slug = title
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .trim()
      .replace(/\s/g, "-");
    const repeat = repeats.get(slug) ?? 0;
    repeats.set(slug, repeat + 1);
    const id = (slug || "section") + (repeat ? "-" + repeat : "");
    headings.push({ id, level: heading[1]!.length, title, start });
  }
  return headings.map(({ id, level, title, start }, index) => {
    const next = headings.slice(index + 1).find((heading) => heading.level <= level);
    return { id, level, title, text: lines.slice(start, next?.start).join("\n").trim() };
  });
}

const tokens = (text: string) => Math.ceil(text.length / 4);

/**
 * Answer `?outline` with the headings and `?section=<id>` with the text under one of them, like
 * the Markdown in @farm.js/core. Any other query reads the whole page.
 */
export function readPart({ path, content }: Markdown, query: string) {
  const params = new URLSearchParams(query);
  const wanted = params.get("section");
  if (wanted === null && !params.has("outline")) return;
  const sections = readSections(content);
  if (wanted !== null) {
    const section = sections.find(({ id }) => id === wanted);
    if (section) return { status: 200, text: section.text + "\n" };
  }
  const top = Math.min(...sections.map(({ level }) => level));
  const list =
    wanted === null
      ? sections.map(({ id, level, title, text }) => {
          const link = `[${linkText(title)}](${path}?section=${encodeURIComponent(id)})`;
          return `${"  ".repeat(level - top)}- ${link} ~${tokens(text)} tokens`;
        })
      : sections.map(({ id }) => `- \`${id}\``);
  const intro =
    wanted === null
      ? `# Outline of ${path}\n\nAbout ${tokens(content)} tokens in total. Request one section with \`?section=<id>\`.`
      : `# Section not found\n\nRequest one of these from ${path} with \`?section=<id>\`.`;
  return {
    status: wanted === null ? 200 : 404,
    text: `${intro}\n\n${list.join("\n") || "This page has no headings."}\n`,
  };
}
