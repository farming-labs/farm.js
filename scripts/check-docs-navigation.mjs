import { existsSync, globSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const docsRoot = path.join(repositoryRoot, "docs", "src", "app", "docs");
const configPath = path.join(repositoryRoot, "docs", "docs.config.ts");
const packagesRoot = path.join(repositoryRoot, "packages");

const pages = collectDocsPages(docsRoot);
const { slugs: navigation, sections: sectionLinks } = readNavigationSlugs(configPath);
const visiblePages = new Set(pages.filter((page) => !page.hidden).map((page) => page.slug));
const hiddenPages = new Set(pages.filter((page) => page.hidden).map((page) => page.slug));
const officialPluginSlugs = collectOfficialPluginSlugs(packagesRoot);
const exampleFolders = collectExampleFolders(path.join(repositoryRoot, "examples"));
const listedExamples = readExampleCatalog(path.join(docsRoot, "examples", "page.md"));

const missing = [...visiblePages].filter((slug) => !navigation.has(slug)).sort();
const unknown = [...navigation]
  .filter((slug) => !visiblePages.has(slug) && !hiddenPages.has(slug))
  .sort();
const missingPluginPages = officialPluginSlugs.filter(
  (slug) => !visiblePages.has(slug) && !hiddenPages.has(slug),
);
const missingPluginNavigation = officialPluginSlugs.filter((slug) => !navigation.has(slug));
const missingExamples = exampleFolders.filter((name) => !listedExamples.has(`examples/${name}`));
// A section link (`slug: "cron#run-by-farmjs-infra"`) must name a visible page and a heading on it.
const anchorsBySlug = new Map(pages.map((page) => [page.slug, page.anchors]));
const brokenSections = sectionLinks
  .filter(
    ({ slug, fragment }) => !visiblePages.has(slug) || !anchorsBySlug.get(slug)?.has(fragment),
  )
  .map(({ slug, fragment }) => `${slug}#${fragment}`)
  .sort();

if (
  missing.length ||
  unknown.length ||
  missingPluginPages.length ||
  missingPluginNavigation.length ||
  missingExamples.length ||
  brokenSections.length
) {
  const messages = ["Farm docs navigation coverage failed."];
  if (missing.length) {
    messages.push(
      "",
      "Pages missing from navigation (add them or set hidden: true in frontmatter):",
      ...missing.map((slug) => `  - /docs/${slug}`.replace(/\/$/, "")),
    );
  }
  if (unknown.length) {
    messages.push(
      "",
      "Navigation entries without a matching docs page:",
      ...unknown.map((slug) => `  - ${slug || "<docs index>"}`),
    );
  }
  if (missingPluginPages.length) {
    messages.push(
      "",
      "Official plugin packages missing a docs page:",
      ...missingPluginPages.map((slug) => `  - /docs/${slug}`),
    );
  }
  if (missingPluginNavigation.length) {
    messages.push(
      "",
      "Official plugin docs missing from the sidebar:",
      ...missingPluginNavigation.map((slug) => `  - /docs/${slug}`),
    );
  }
  if (missingExamples.length) {
    messages.push(
      "",
      `Example folders missing from /docs/examples (${missingExamples.length}):`,
      ...missingExamples.map((name) => `  - examples/${name}`),
    );
  }
  if (brokenSections.length) {
    messages.push(
      "",
      "Section links without a matching visible page and heading:",
      ...brokenSections.map((link) => `  - /docs/${link}`),
    );
  }
  console.error(messages.join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `Docs navigation covers ${visiblePages.size} visible pages, ${sectionLinks.length} section links, and ${officialPluginSlugs.length} official plugins (${hiddenPages.size} explicitly hidden).`,
  );
  console.log(`The examples catalog covers ${exampleFolders.length} public example folders.`);
}

function collectExampleFolders(directory) {
  const manifests = globSync(["*/package.json", "*/*/package.json"], {
    cwd: directory,
    exclude: (name) => path.basename(name) === "node_modules",
  });
  const folders = new Set(manifests.map((file) => file.split(path.sep)[0]));
  folders.delete("simple-demo"); // React 18 test fixture.
  folders.delete("react-compiler-js-framework-benchmark"); // Upstream benchmark adapter.
  return [...folders].sort();
}

function readExampleCatalog(filePath) {
  const source = readFileSync(filePath, "utf8")
    .replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*\r?$/gm, "\n\n")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const catalog = source.split(/^## /m).find((section) => /^Example apps\r?\n/.test(section));
  if (!catalog) throw new Error(`Could not locate the Example apps section in ${filePath}.`);

  const listed = new Set();
  const lines = catalog.split(/\r?\n/);
  let inTable = false;
  for (const [index, line] of lines.entries()) {
    if (!line.startsWith("|")) {
      inTable = false;
      continue;
    }
    if (!inTable) {
      inTable =
        /^\|(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*$/.test(line) && lines[index - 1]?.startsWith("|");
      continue;
    }
    const firstCell = line.split("|", 2)[1];
    const label = firstCell.trim().replace(/^\[([^\]]+)\]\([^)]+\)$/, "$1");
    listed.add(label.replace(/\/\\?\*$/, ""));
  }
  return listed;
}

function collectOfficialPluginSlugs(directory) {
  const slugs = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const packageRoot = path.join(directory, entry.name);
    const manifestPath = path.join(packageRoot, "package.json");
    const indexPath = path.join(packageRoot, "src", "index.ts");
    if (!existsSync(manifestPath) || !existsSync(indexPath)) continue;

    const source = readFileSync(indexPath, "utf8");
    if (!/\bname\s*:\s*["'`]farm:[^"'`]+["'`]/.test(source)) continue;

    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (manifest.private || typeof manifest.name !== "string") continue;
    if (!manifest.name.startsWith("@farm.js/")) continue;
    slugs.push(`plugins/${manifest.name.slice("@farm.js/".length)}`);
  }
  return slugs.sort();
}

function collectDocsPages(directory) {
  const pages = [];
  const pending = [directory];

  while (pending.length) {
    const current = pending.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(entryPath);
        continue;
      }
      if (entry.name !== "page.md" && entry.name !== "page.mdx") continue;

      const relativeDirectory = path.relative(directory, path.dirname(entryPath));
      const slug = relativeDirectory === "" ? "" : relativeDirectory.replaceAll(path.sep, "/");
      const source = readFileSync(entryPath, "utf8");
      pages.push({ slug, hidden: readHiddenFrontmatter(source), anchors: readAnchors(source) });
    }
  }

  return pages;
}

function readHiddenFrontmatter(source) {
  const frontmatter = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] || "";
  const value = frontmatter.match(
    /^\s*hidden\s*:\s*(?:"([^"]*)"|'([^']*)'|([^\s#]+))\s*(?:#.*)?$/im,
  );
  return (value?.[1] || value?.[2] || value?.[3] || "").toLowerCase() === "true";
}

// Heading ids as the docs engine writes them ("Run by Farm.js Infra" is #run-by-farmjs-infra),
// plus explicit id attributes.
function readAnchors(source) {
  const anchors = new Set();
  const body = source.replace(/^```[\s\S]*?^```/gm, "");
  for (const [, heading] of body.matchAll(/^#{2,6}\s+(.+?)\s*$/gm)) {
    anchors.add(
      heading
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, "")
        .replace(/\s/g, "-"),
    );
  }
  for (const [, id] of body.matchAll(/\bid="([^"]+)"/g)) anchors.add(id);
  return anchors;
}

function readNavigationSlugs(filePath) {
  const source = readFileSync(filePath, "utf8");
  const declaration = /\bconst\s+sidebar\s*=\s*\[/.exec(source);
  const end = declaration
    ? /\]\s+satisfies\s+FarmDocsSidebarItem\s*\[\s*\]\s*;?/.exec(source.slice(declaration.index))
    : null;
  if (!declaration || !end) {
    throw new Error(`Could not locate the static sidebar declaration in ${filePath}.`);
  }

  const sidebarSource = source.slice(declaration.index, declaration.index + end.index);
  const slugs = new Set();
  const sections = [];
  for (const match of sidebarSource.matchAll(/\bslug\s*:\s*["']([^"']*)["']/g)) {
    const hash = match[1].indexOf("#");
    if (hash !== -1) {
      sections.push({ slug: match[1].slice(0, hash), fragment: match[1].slice(hash + 1) });
      continue;
    }
    if (slugs.has(match[1])) {
      throw new Error(`Duplicate docs navigation slug: ${match[1] || "<docs index>"}`);
    }
    slugs.add(match[1]);
  }
  return { slugs, sections };
}
