import { createHash } from "node:crypto";
import path from "node:path";
import type { Plugin } from "vite";
import { toPosixPath } from "../utils";

/** A CSS module file, without a query. */
const CSS_MODULE_FILE = /\.module\.(?:css|less|sass|scss|styl|stylus|pcss|postcss|sss)$/;

/**
 * Sent to the dev client with `{ id, css }`: the new rules of a CSS module, or with `linked` of a
 * stylesheet the document links, whose link Vite cannot update.
 */
export const FARM_DEV_CSS_MODULE_EVENT = "farm:css-module";

/**
 * Applies an edit to a CSS module without a page reload.
 *
 * Vite names the classes of a CSS module after its whole content, so an edit renames them all.
 * HTML the server rendered has the old names, and nothing in the browser accepts the edit for the
 * stylesheet a document links, so Vite reloads the page. In development the names come from the
 * file's path here. An edit that keeps them then changes only rules, and only those are sent.
 */
export function farmDevCssModulesPlugin(): Plugin {
  /** The class names each CSS module exported when the server last compiled it, as code. */
  const exportedNames = new Map<string, string>();

  return {
    name: "farm:dev-css-modules",
    apply: "serve",

    config(config) {
      const modules = config.css?.modules;
      if (modules === false || modules?.generateScopedName) return;
      const root = path.resolve(config.root ?? process.cwd());
      return {
        css: {
          modules: {
            generateScopedName(name, id) {
              // `?inline` returns the same stylesheet as text. A Vue file's style blocks are each
              // a module of their own, told apart by the query, which a link adds `direct` to.
              const file = id.split("?", 1)[0]!;
              const source = toPosixPath(
                path.relative(
                  root,
                  CSS_MODULE_FILE.test(file) ? file : id.replace(/([?&])direct&/, "$1"),
                ),
              );
              const hash = createHash("sha256")
                .update(`${modules?.hashPrefix ?? ""}${source}`)
                .digest("hex");
              return `_${name}_${hash.slice(0, 8)}`;
            },
          },
        },
      };
    },

    transform: {
      // After Vite's CSS plugins: the server gets a CSS module's class names and none of its rules.
      order: "post",
      filter: { id: CSS_MODULE_FILE },
      handler(code, id) {
        if (this.environment.name === "ssr") exportedNames.set(id, code);
        return null;
      },
    },

    async handleHotUpdate({ file, server, timestamp, read }) {
      if (!CSS_MODULE_FILE.test(file)) return;
      const { client, ssr } = server.environments;

      // Each use of the file has to be one that is updated below. Vite handles the others: the
      // file as text (`?inline`), and a stylesheet that composes classes from it.
      const serverModules = [...(ssr.moduleGraph.getModulesByFile(file) ?? [])];
      const clientModules = [...(client.moduleGraph.getModulesByFile(file) ?? [])];
      const linked = clientModules.find(({ id }) => id === `${file}?direct`);
      const imported = clientModules.find(({ id }) => id === file);
      const names = exportedNames.get(file);
      if (
        names === undefined ||
        serverModules.length !== 1 ||
        serverModules[0]!.id !== file ||
        clientModules.some((mod) => mod !== linked && mod !== imported)
      ) {
        return;
      }

      try {
        // An editor can empty the file before it writes the new content.
        await read();
        const { url } = serverModules[0]!;
        await ssr.transformRequest(url);
        if (exportedNames.get(file) !== names) return;
        if (imported) {
          // An in-app navigation or a lazy import adds the stylesheet as a <style> element.
          const css = (await client.transformRequest(`${url}?direct`))?.code;
          if (css === undefined) return;
          client.hot.send(FARM_DEV_CSS_MODULE_EVENT, { id: file, css });
        }
        if (linked) {
          client.hot.send({
            type: "update",
            updates: [
              { type: "css-update", path: linked.url, acceptedPath: linked.url, timestamp },
            ],
          });
        }
      } catch {
        // CSS that does not compile: Vite's own update shows the error, and the edit that fixes it
        // has to reload the page the error replaced.
        exportedNames.delete(file);
        return;
      }
      return [];
    },
  };
}
