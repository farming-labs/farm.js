import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { PublicPage, SiteOptions } from "./site.js";
import { MiniError } from "./text.js";

export async function loadPages(
  source: string | URL,
  root = ".",
  notFound: SiteOptions["notFound"],
  checkPaths: (paths: string[]) => Promise<void>,
) {
  const files = new Map<string, string>();
  function walk(dir: string, path: string) {
    const entries = readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const { name } = entry;
      if (name.startsWith(".") || name.startsWith("_") || name === "node_modules") continue;
      const file = join(dir, name);
      if (entry.isDirectory()) {
        walk(file, name.startsWith("(") && name.endsWith(")") ? path : path + "/" + name);
      } else if (entry.isFile() && /^(page|not-found)\.(?:[jt]sx?|m[jt]s)$/.test(name)) {
        const key = name.startsWith("not-found.") ? "notFound" : path || "/";
        if (key === "notFound") {
          if (dir !== directory || notFound !== undefined) {
            throw new MiniError(
              "INVALID_OPTIONS",
              `Use only one \`notFound\` option or a root not-found file. Check ${file}.`,
            );
          }
        }
        const previous = files.get(key);
        if (previous) {
          throw new MiniError(
            "INVALID_INPUT",
            `Both ${previous} and ${file} define ${key}. Rename one.`,
          );
        }
        files.set(key, file);
      }
    }
  }

  let directory: string;
  try {
    if (typeof source === "string" && !source.trim()) {
      throw new MiniError("INVALID_OPTIONS", "Set `pages` to a nonempty directory path.");
    }
    directory = typeof source === "string" ? resolve(root, source) : fileURLToPath(source);
    walk(directory, "");
  } catch (cause) {
    if (cause instanceof MiniError) throw cause;
    throw new MiniError(
      "INVALID_OPTIONS",
      `Point \`pages\` to a readable local directory. Check ${source}.`,
      { cause },
    );
  }
  if (!files.size || (files.size === 1 && files.has("notFound"))) {
    throw new MiniError(
      "INVALID_OPTIONS",
      `Add a page module such as page.tsx to the \`pages\` directory ${directory}.`,
    );
  }

  const pages: Record<string, PublicPage<unknown>> = {};
  await checkPaths([...files.keys()].filter((path) => path !== "notFound"));
  // Route groups must not change the order of the sitemap and Markdown indexes.
  for (const path of [...files.keys()].sort()) {
    const file = files.get(path)!;
    try {
      const page = await import(pathToFileURL(file).href);
      if (path === "notFound") notFound = page;
      else pages[path] = page;
    } catch (cause) {
      const hint =
        (cause as NodeJS.ErrnoException)?.code === "ERR_UNKNOWN_FILE_EXTENSION"
          ? "Run the app with tsx or compile the pages to JavaScript first."
          : "Check the module and its imports.";
      throw new MiniError("INVALID_INPUT", `Cannot load ${file}. ${hint}`, { cause });
    }
  }
  return { pages, notFound };
}
