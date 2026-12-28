import path from "node:path";

/**
 * Page, layout and slot files that compile to an ES module without a default export. Development
 * fails such a route by name; production has nothing to render and answers a page with a 404. A
 * module the bundler cannot describe, such as CommonJS, is left out.
 */
export function findRouteFilesWithoutComponent(
  modulePaths: readonly string[],
  getModuleInfo: (id: string) => { exports?: string[] | null; inputFormat?: string } | null,
): string[] {
  return [...new Set(modulePaths)].filter((modulePath) => {
    const info = getModuleInfo(modulePath.replace(/\\/g, "/"));
    if (!info?.exports || info.exports.includes("default")) return false;
    // An empty file has no format of its own, and no exports either.
    return info.exports.length > 0 || info.inputFormat === "es" || info.inputFormat === "unknown";
  });
}

/** The build warning for files found by `findRouteFilesWithoutComponent`. */
export function describeRouteFilesWithoutComponent(files: readonly string[], root: string): string {
  return (
    `${files.length} route file${files.length === 1 ? " has" : "s have"} no default export, ` +
    `so there is no component to render:\n${files
      .map((file) => `  ${path.relative(root, file)}`)
      .join("\n")}`
  );
}
