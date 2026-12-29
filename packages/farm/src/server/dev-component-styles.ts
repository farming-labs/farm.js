import type { Plugin, ViteDevServer } from "vite";
import { FARM_DEV_CSS_MODULE_EVENT } from "./dev-css-modules";

/** A `<style>` block of a Vue or Svelte component, as its compiler imports it. */
const STYLE_BLOCK = /[?&]type=style(?:&|$)/;
const SVELTE_STYLE_BLOCK = /[?&]svelte&type=style&lang\.css$/;
const DIRECT = /[?&]direct\b/;

/** Whether `id` is a component's style block, `Card.vue?vue&type=style&index=0&lang.css`. */
export function isFarmDevStyleBlock(id: string): boolean {
  return STYLE_BLOCK.test(id);
}

/** Whether `id` is a style block as a `<link>` loads it, rather than the component's JavaScript. */
export function isFarmDevLinkedStyleBlock(id: string | null | undefined): boolean {
  return id != null && STYLE_BLOCK.test(id) && DIRECT.test(id);
}

/**
 * Serves and updates the `<style>` blocks that development documents link.
 *
 * The browser never loads a server-only component, which would bring its styles, so the document
 * links each block by the URL its compiler imports (`collectDevStylesheets`).
 */
export function farmDevComponentStylesPlugin(): Plugin {
  let server: ViteDevServer | undefined;

  return {
    name: "farm:dev-component-styles",
    apply: "serve",
    applyToEnvironment: (environment) => environment.name === "client",

    configureServer(devServer) {
      server = devServer;
    },

    load: {
      // Ahead of vite-plugin-svelte, which has the CSS only of components the browser loaded.
      order: "pre",
      filter: { id: SVELTE_STYLE_BLOCK },
      handler(id) {
        const component = id.split("?", 1)[0]!;
        const compiled = [server?.environments.client, server?.environments.ssr].flatMap(
          (environment) => {
            const css = (
              environment?.pluginContainer.getModuleInfo(component)?.meta as SvelteMeta | undefined
            )?.svelte?.css;
            const current = environment?.moduleGraph.getModuleById(component)?.transformResult;
            return css ? [{ css, current: current != null }] : [];
          },
        );
        // After an edit, only the side that rendered the component since has its new CSS.
        const css = (compiled.find(({ current }) => current) ?? compiled[0])?.css;
        return css ? { code: css.code, map: css.map ?? null, moduleType: "css" } : null;
      },
    },

    handleHotUpdate: {
      // After the renderer's plugin, which has the edited component by then.
      order: "post",
      async handler({ file, modules, server: { environments } }) {
        const { client } = environments;
        const linked = [...(client.moduleGraph.getModulesByFile(file) ?? [])].filter(({ id }) =>
          isFarmDevLinkedStyleBlock(id),
        );
        if (linked.length === 0) return;
        // Vite's update of a link drops the query, so the browser would ask for the component
        // itself as a stylesheet, and lose the styles it had.
        const updated = modules.filter(({ id }) => !isFarmDevLinkedStyleBlock(id));
        // With nothing left to update, the page reloads.
        if (updated.length === 0) return updated;
        try {
          // Svelte compiles a component's CSS with the component.
          const component = client.moduleGraph.getModuleById(file);
          if (component) await client.transformRequest(component.url);
          for (const block of linked) {
            const css = (await client.transformRequest(block.url))?.code;
            const id = block.id!.replace(/([?&])direct&/, "$1");
            if (css !== undefined) {
              client.hot.send(FARM_DEV_CSS_MODULE_EVENT, { id, css, linked: true });
            }
          }
        } catch {
          // Vite's own update shows an error in the edit.
        }
        return updated;
      },
    },
  };
}

/** What vite-plugin-svelte keeps with a module it compiled. */
interface SvelteMeta {
  svelte?: { css?: { code: string; map?: string } | null };
}
