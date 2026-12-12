// The `agents-md` treatment: this checkout's Farm.js docs, copied into the app under `.farm-docs/`,
// and an AGENTS.md that indexes them. Next.js ships its docs inside the `next` package and points
// AGENTS.md at them; @farm.js/core does not ship docs yet, so the eval copies them in to measure
// what shipping them would change.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { REPOSITORY_ROOT } from "./packages.mjs";

export const DOCS_ROOT = join(REPOSITORY_ROOT, "docs", "src", "app", "docs");
export const APP_DOCS_DIR = ".farm-docs";
const BEGIN = "<!-- BEGIN:farmjs-agent-rules -->";
const END = "<!-- END:farmjs-agent-rules -->";

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walk(path);
    return entry.name === "page.md" || entry.name === "page.mdx" ? [path] : [];
  });
}

function titleOf(source, fallback) {
  const match = /^title:\s*["']?(.+?)["']?\s*$/m.exec(source.split(/^---\s*$/m)[1] ?? "");
  return match?.[1] ?? fallback;
}

/**
 * Every docs page as `{ path, title, content }`, where `path` is where it lands in the app:
 * `docs/src/app/docs/routing/page.md` becomes `.farm-docs/routing.md`.
 *
 * @returns {{ path: string, title: string, content: string }[]}
 */
export function collectDocs(root = DOCS_ROOT) {
  if (!existsSync(root)) {
    throw new Error(`No Farm.js docs at ${root}. Run the evals from a Farm.js checkout.`);
  }
  return walk(root)
    .map((file) => {
      const dir = relative(root, join(file, "..")).split(/[\\/]/).filter(Boolean).join("/");
      const content = readFileSync(file, "utf8");
      return {
        path: `${APP_DOCS_DIR}/${dir || "index"}.md`,
        title: titleOf(content, dir || "Farm.js"),
        content,
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** The AGENTS.md block, merged into any instructions the fixture already has. */
export function renderAgentsMd(docs, existing = "") {
  const block = [
    BEGIN,
    "# This app uses Farm.js",
    "",
    "Farm.js looks like Next.js in places, but its file conventions and APIs differ, and it is newer than most training data. Before you write code, find the guide for the task in the index below and read it from `.farm-docs/`.",
    "",
    "## Docs index",
    "",
    ...docs.map((doc) => `- \`${doc.path}\`: ${doc.title}`),
    END,
  ].join("\n");
  const start = existing.indexOf(BEGIN);
  const end = existing.indexOf(END);
  if (start !== -1 && end > start) {
    return `${existing.slice(0, start)}${block}${existing.slice(end + END.length)}`;
  }
  return existing.trim() ? `${existing.trimEnd()}\n\n${block}\n` : `${block}\n`;
}
