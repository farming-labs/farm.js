import { statSync } from "node:fs";
import path from "node:path";

const FARM_PUBLIC_FAVICON_FILES = ["favicon.svg", "favicon.ico", "favicon.png"];

/**
 * The URL of the app's own favicon, the first of `favicon.svg`, `favicon.ico` and `favicon.png`
 * in its public directory, or `undefined` when it has none. Public files answer at the origin
 * root, with or without a `basePath`.
 */
export function findFarmPublicFavicon(
  root: string,
  options: { publicDir?: string } = {},
): string | undefined {
  const publicDir = path.resolve(root, options.publicDir || "public");
  const fileName = FARM_PUBLIC_FAVICON_FILES.find((name) =>
    statSync(path.join(publicDir, name), { throwIfNoEntry: false })?.isFile(),
  );
  return fileName && `/${fileName}`;
}

/**
 * The icon link of a page whose metadata names no icon: the app's own favicon, or an empty one
 * that keeps the browser from requesting a missing /favicon.ico.
 */
export function renderFarmFallbackIconLink(config: { root?: string; publicDir?: string }): string {
  const href = findFarmPublicFavicon(config.root || process.cwd(), config) ?? "data:,";
  return `<link rel="icon" href="${href}">`;
}
