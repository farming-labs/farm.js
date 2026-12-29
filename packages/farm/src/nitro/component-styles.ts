import fs from "node:fs";
import type { Plugin } from "vite";
import { toPosixPath } from "../utils";
import { FARM_COMPONENT_STYLES_QUERY } from "../utils/client-component";

/** A `<style>` block, as the Vue and Svelte compilers import it. */
const STYLE_BLOCK = /[?&]type=style(?:&|$)/;
const SVELTE_STYLE_BLOCK = /^(.+\.svelte)\?svelte&type=style&lang\.css$/;
/** A block whose import gives class names. */
const STYLE_BLOCK_MODULE = /\.module\.\w+$/;
const COMPONENT_STYLES = /\?farm-styles$/;

/** What vite-plugin-svelte keeps with a module it compiled. */
interface SvelteMeta {
  svelte?: { css?: { code: string; map?: string } | null };
}

/**
 * Compiles server-only Vue and Svelte components for their `<style>` blocks alone.
 *
 * The browser never loads such a component, so the client entry imports `Card.vue?farm-styles`
 * (`stylesheets`, from `collectFarmServerStylesheets`). The renderer's own plugin compiles that as
 * it compiles the component, with the same scope ids and class names, and only the imports of its
 * style blocks are kept: its script and template, and what they import, stay out of the bundle.
 */
export function farmComponentStylesPlugin(stylesheets: readonly string[]): Plugin {
  const components = new Set<string>();
  for (const stylesheet of stylesheets) {
    if (!stylesheet.endsWith(FARM_COMPONENT_STYLES_QUERY)) continue;
    const component = stylesheet.slice(0, -FARM_COMPONENT_STYLES_QUERY.length);
    components.add(toPosixPath(component));
    // The bundler names a linked file by its real path.
    components.add(toPosixPath(fs.realpathSync.native(component)));
  }

  return {
    name: "farm:component-styles",

    load: {
      // Ahead of vite-plugin-svelte, which looks for this CSS on the component's own module.
      order: "pre",
      filter: { id: SVELTE_STYLE_BLOCK },
      handler(id) {
        const component = SVELTE_STYLE_BLOCK.exec(id)![1]!;
        const compiled = this.getModuleInfo(`${component}${FARM_COMPONENT_STYLES_QUERY}`);
        const css = (compiled?.meta as SvelteMeta | undefined)?.svelte?.css;
        return css ? { code: css.code, map: css.map ?? null, moduleType: "css" } : null;
      },
    },

    transform: {
      order: "post",
      filter: { id: [COMPONENT_STYLES, STYLE_BLOCK] },
      handler(code, id) {
        if (!COMPONENT_STYLES.test(id)) {
          // The compilers tie a scoped block to its component, and Vite drops the CSS of a
          // component that no chunk renders.
          const vite = this.getModuleInfo(id)?.meta.vite;
          if (!vite?.cssScopeTo || !components.has(vite.cssScopeTo[0])) return null;
          return { code, map: null, meta: { vite: { ...vite, cssScopeTo: undefined } } };
        }
        const imports: string[] = [];
        const classNames: string[] = [];
        for (const statement of this.parse(code).body) {
          if (statement.type !== "ImportDeclaration") continue;
          const block = String(statement.source.value);
          if (!STYLE_BLOCK.test(block)) continue;
          if (!STYLE_BLOCK_MODULE.test(block)) {
            imports.push(`import ${JSON.stringify(block)};`);
            continue;
          }
          // Vite drops the CSS of class names nothing reads.
          imports.push(`import * as names${classNames.length} from ${JSON.stringify(block)};`);
          classNames.push(`names${classNames.length}`);
        }
        if (classNames.length > 0) {
          imports.push(`(globalThis.__FARM_COMPONENT_STYLES__ ||= []).push(${classNames});`);
        }
        return { code: imports.join("\n"), map: null, moduleSideEffects: true };
      },
    },
  };
}
