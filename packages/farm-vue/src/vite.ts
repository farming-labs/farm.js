import vuePlugin from "@vitejs/plugin-vue";
import type { Plugin, PluginOption } from "vite";

type VuePlugin = ReturnType<typeof vuePlugin>;
type HookContext = ThisParameterType<Extract<Plugin["transform"], (...args: never[]) => unknown>>;
type HookOptions = { ssr?: boolean } | undefined;
type HookHandler = (this: HookContext, ...args: unknown[]) => unknown;

/** The settings plugin-vue last read each file with, in any of its instances. */
const lastReadWith = new Map<string, string>();

/**
 * plugin-vue keeps one copy of each file for the whole process: the last one that any instance read.
 * The parts of a file (`?vue&type=script`, its styles) come from that copy. `farm build` also loads
 * the app's modules through a development server, which compiles files differently. When the server
 * read a file after a bundle did, the bundle got a script without its default export, or styles for
 * another scope id. So before a part is read, this makes the copy this instance's own again.
 */
function keepOwnFiles(plugin: VuePlugin): void {
  const transform = plugin.transform as unknown as { handler: HookHandler };
  const load = plugin.load as unknown as { handler: HookHandler };
  const readFile = transform.handler;
  const loadPart = load.handler;
  const sources = new Map<string, unknown>();
  const isPart = (id: string) => /[?&]vue\b/.test(id);
  const fileOf = (id: string) => id.split("?", 1)[0]!;
  const settings = () => {
    const { isProduction, sourceMap, devToolsEnabled, devServer } = plugin.api!.options;
    return [isProduction, sourceMap, devToolsEnabled, Boolean(devServer)].join();
  };
  const useOwnFile = (context: HookContext, id: string, options: HookOptions) => {
    const file = fileOf(id);
    const current = settings();
    if (!sources.has(file) || lastReadWith.get(file) === current) return;
    lastReadWith.set(file, current);
    // plugin-vue sets its copy before it first waits. The bundle has the result already.
    void Promise.resolve(readFile.call(context, sources.get(file), file, options)).catch(() => {});
  };

  transform.handler = function (code, id, options) {
    if (isPart(id as string)) {
      useOwnFile(this, id as string, options as HookOptions);
    } else if (!/[?&](?:raw|url)\b/.test(id as string)) {
      const file = fileOf(id as string);
      sources.set(file, code);
      lastReadWith.set(file, settings());
    }
    return readFile.call(this, code, id, options);
  };
  load.handler = function (id, options) {
    if (isPart(id as string)) useOwnFile(this, id as string, options as HookOptions);
    return loadPart.call(this, id, options);
  };
}

export function createFarmRendererPlugin(): PluginOption {
  const plugin = vuePlugin();
  keepOwnFiles(plugin);
  const handleHotUpdate = plugin.handleHotUpdate;
  if (typeof handleHotUpdate === "function") {
    // plugin-vue resolves its compiler in buildStart, but Farm refreshes generated types
    // (src/farm.d.ts) while the dev server starts, before listen() runs buildStart. No browser
    // has loaded a module yet, so skip those early changes instead of crashing on a null compiler.
    plugin.handleHotUpdate = function (context) {
      if (!plugin.api?.options.compiler) return;
      return handleHotUpdate.call(this, context);
    };
  }
  return plugin;
}
