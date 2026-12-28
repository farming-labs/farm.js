import path from "node:path";

/** `with { type: "text" }` or `"bytes"`, in every form Rolldown prints it. */
const TYPED_IMPORT_RE = /\bwith["']?\s*:?\s*\{[^{}]*\btype["']?\s*:\s*["'`](?:bytes|text)["'`]/;

interface TransformPlugin {
  name?: string;
  transform?: { handler?: (this: unknown, code: string, id: string) => unknown };
}

/**
 * Nitro's `nitro:import-attributes` plugin compiles imports such as
 * `import page from "./page.txt" with { type: "text" }`. It parses every file that has
 * `type: "text"` anywhere in it, which any server bundle with a text input or a JSON schema does.
 * The SSR bundle in `bundleDir` is Rolldown's own output, where such an import has a known form, so
 * parse a file there only when it has one. Every other file is left to the plugin.
 */
export function skipImportAttributesParse(plugins: unknown, bundleDir: string): void {
  if (Array.isArray(plugins)) {
    for (const plugin of plugins) skipImportAttributesParse(plugin, bundleDir);
    return;
  }
  const plugin = plugins as TransformPlugin | null | undefined | false;
  if (!plugin || plugin.name !== "nitro:import-attributes") return;
  const { transform } = plugin;
  const handler = transform?.handler;
  if (!handler) return;

  const bundlePrefix = path.resolve(bundleDir) + path.sep;
  plugin.transform = {
    ...transform,
    handler(code, id) {
      if (path.resolve(id).startsWith(bundlePrefix) && !TYPED_IMPORT_RE.test(code)) return;
      return handler.call(this, code, id);
    },
  };
}
