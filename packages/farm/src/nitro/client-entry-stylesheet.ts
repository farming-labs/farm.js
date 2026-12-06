/**
 * The web client build splits CSS by chunk, so a page gets the stylesheets of the modules it loads
 * rather than every route's. The CSS of the chunks the entry loads on every page (the entry, and
 * its static imports: the client entry's code, `globals.css`, the root layout and what they share
 * with routes) still belongs in one stylesheet, `farm-client.css`, which every document links and
 * which fonts are merged into.
 *
 * This plugin merges those chunks' stylesheets into `farm-client.css` and takes them out of each
 * chunk's `importedCss`. Vite's preload helper adds a dynamically imported chunk's `importedCss`
 * before running it, so a route that shares a chunk with the entry would otherwise load a second
 * copy of the global CSS, after the route's own, on a client navigation.
 *
 * It runs before Vite's import analysis writes the preload lists (`enforce: "pre"`), after Vite's
 * CSS plugin has emitted each chunk's stylesheet.
 */
export const FARM_CLIENT_STYLESHEET_FILE = "farm-client.css";

interface ClientBundleChunk {
  type: "chunk";
  fileName: string;
  name?: string;
  isEntry?: boolean;
  facadeModuleId?: string | null;
  moduleIds?: string[];
  imports?: string[];
  viteMetadata?: { importedCss?: Set<string> };
}

interface ClientBundleAsset {
  type: "asset";
  fileName: string;
  source: string | Uint8Array;
}

/**
 * Merge the stylesheets of the entry's chunks, in cascade order (a chunk's static imports run before
 * it, so their CSS comes first), into the entry's own `farm-client.css` when it has one. Otherwise
 * they are taken out of `bundle` and `emitted` is true: the caller emits `farm-client.css` with
 * `source`. Returns null when the entry has no CSS.
 */
export function mergeFarmClientEntryStylesheets(
  bundle: Record<string, { type: string; fileName: string }>,
  entryName: string,
  /**
   * The client entry module. A plugin such as module federation can load it with a dynamic import
   * from a bootstrap entry, which puts it, and `globals.css`, outside the entry's static imports;
   * its chunk still loads on every page.
   */
  entryModule?: string,
): { files: string[]; source: string; emitted: boolean } | null {
  const chunks = Object.values(bundle).filter(
    (output): output is ClientBundleChunk => output.type === "chunk",
  );
  const entry = chunks.find((chunk) => chunk.isEntry && chunk.name === entryName);
  if (!entry) return null;
  const byFile = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));

  const visited = new Set<string>();
  const ordered: ClientBundleChunk[] = [];
  const visit = (chunk: ClientBundleChunk) => {
    if (visited.has(chunk.fileName)) return;
    visited.add(chunk.fileName);
    for (const fileName of chunk.imports ?? []) {
      const imported = byFile.get(fileName);
      if (imported) visit(imported);
    }
    ordered.push(chunk);
  };
  visit(entry);
  if (entryModule) {
    // Federation keeps a stub of the entry module in the entry and moves its code to the same file
    // with a query (`?mf-entry-bootstrap`), so match the path without one, in every chunk.
    const isEntryModule = (id: string | null | undefined) => id?.split("?")[0] === entryModule;
    for (const chunk of chunks) {
      if (isEntryModule(chunk.facadeModuleId) || chunk.moduleIds?.some(isEntryModule)) visit(chunk);
    }
  }

  const styles: string[] = [];
  for (const chunk of ordered) {
    for (const style of chunk.viteMetadata?.importedCss ?? []) {
      if (!styles.includes(style)) styles.push(style);
    }
  }
  const merged = new Set(styles);
  if (merged.size === 0) return null;
  for (const chunk of chunks) {
    const importedCss = chunk.viteMetadata?.importedCss;
    if (!importedCss) continue;
    for (const style of merged) importedCss.delete(style);
  }

  const decoder = new TextDecoder();
  const source = styles
    .map((style) => {
      const asset = bundle[style] as ClientBundleAsset | undefined;
      if (!asset || asset.type !== "asset") return "";
      return typeof asset.source === "string" ? asset.source : decoder.decode(asset.source);
    })
    .filter((css) => css.length > 0)
    .join("\n");
  // The entry chunk's own stylesheet is already named farm-client.css (see assetFileNames): keep
  // that asset with the merged source. Rolldown reserves a deleted asset's name, so emitting it
  // again would write farm-client2.css.
  const existing = bundle[FARM_CLIENT_STYLESHEET_FILE] as ClientBundleAsset | undefined;
  for (const style of merged) {
    if (style !== FARM_CLIENT_STYLESHEET_FILE) delete bundle[style];
  }
  if (existing?.type === "asset" && merged.has(FARM_CLIENT_STYLESHEET_FILE)) {
    existing.source = source;
    return { files: styles, source, emitted: false };
  }
  return { files: styles, source, emitted: true };
}

export function createFarmClientEntryStylesheetPlugin(options: {
  entryName: string;
  entryModule?: string;
}) {
  return {
    name: "farm-client-entry-stylesheet",
    enforce: "pre" as const,
    generateBundle(
      this: { emitFile(file: { type: "asset"; fileName: string; source: string }): string },
      _output: unknown,
      bundle: Record<string, { type: string; fileName: string }>,
    ) {
      const merged = mergeFarmClientEntryStylesheets(
        bundle,
        options.entryName,
        options.entryModule,
      );
      if (merged?.emitted) {
        this.emitFile({
          type: "asset",
          fileName: FARM_CLIENT_STYLESHEET_FILE,
          source: merged.source,
        });
      }
    },
  };
}
