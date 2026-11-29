// Freezes the docs of an older release line as their own docs root, so farmjs.dev serves them
// under /docs/<line> beside the current docs:
//
//   node docs/scripts/snapshot-docs-version.mjs v0.1.87 0.1
//
// It copies docs/src/app/docs from the release tag into docs/versions/<line>, rewrites the pages'
// Markdown links from /docs/... to /docs/<line>/... so readers stay on that line, and writes the
// list of page slugs the version selector checks before it links to the same page. Code samples
// keep their /docs paths. Running it again for the same line replaces that snapshot.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const SOURCE_DIR = "docs/src/app/docs";
const [tag, line] = process.argv.slice(2);

if (!tag || !line || !/^\d+\.\d+$/.test(line)) {
  console.error("Usage: node docs/scripts/snapshot-docs-version.mjs <release-tag> <line>");
  console.error("Example: node docs/scripts/snapshot-docs-version.mjs v0.1.87 0.1");
  process.exit(2);
}

const git = (...args) => execFileSync("git", args, { maxBuffer: 64 * 1024 * 1024 });
const repoRoot = git("rev-parse", "--show-toplevel").toString().trim();

try {
  git("-C", repoRoot, "rev-parse", "--verify", "--quiet", `${tag}^{commit}`);
} catch {
  console.error(`Tag ${tag} is not in this clone. Fetch it first: git fetch origin tag ${tag}`);
  process.exit(1);
}

const files = git("-C", repoRoot, "ls-tree", "-r", "-z", "--name-only", tag, "--", SOURCE_DIR)
  .toString()
  .split("\0")
  .filter(Boolean);
if (files.length === 0) {
  console.error(`${tag} has no ${SOURCE_DIR}.`);
  process.exit(1);
}

const targetDir = path.join(repoRoot, "docs", "versions", line);
rmSync(targetDir, { recursive: true, force: true });

// `](/docs)`, `](/docs/...)`, `](/docs#...)` and `](/docs.md)`, but not `](/docsearch)`.
const docsLink = /\]\(\/docs(?=[/#).])/g;
const pages = [];
for (const file of files) {
  const relative = path.posix.relative(SOURCE_DIR, file);
  let content = git("-C", repoRoot, "show", `${tag}:${file}`);
  if (/\.mdx?$/.test(relative)) {
    content = Buffer.from(content.toString("utf8").replace(docsLink, `](/docs/${line}`));
  }
  if (/(^|\/)page\.mdx?$/.test(relative)) {
    pages.push(path.posix.dirname(relative) === "." ? "" : path.posix.dirname(relative));
  }
  const target = path.join(targetDir, ...relative.split("/"));
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
}

pages.sort();
writeFileSync(
  path.join(targetDir, "pages.json"),
  `${JSON.stringify({ release: tag.replace(/^v/, ""), pages }, null, 2)}\n`,
);
console.log(`Froze ${pages.length} pages from ${tag} in docs/versions/${line}.`);
