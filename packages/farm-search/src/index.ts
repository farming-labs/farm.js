import { definePlugin } from "@farm.js/core/plugin";
import { isFarmRendererDisabled } from "@farm.js/core/renderer";
import { normalizeBasePath, withBasePath, writeSearchIndex } from "./build.js";
import { resolveSearchOptions, type SearchOptions } from "./config.js";
import type { FarmSearchPublicConfig } from "./types.js";

export type { ResolvedSearchOptions, SearchOptions } from "./config.js";
export type {
  FarmSearchClient,
  SearchClientOptions,
  SearchFilterCounts,
  SearchFilterExpression,
  SearchFilterPrimitive,
  SearchFilters,
  SearchQueryOptions,
  SearchResponse,
  SearchResult,
  SearchSort,
  SearchSubResult,
  SearchTimings,
} from "./types.js";

/** Build a static Pagefind index from Farm's emitted HTML pages. */
export function search(options: SearchOptions = {}) {
  const resolved = resolveSearchOptions(options);
  let configuredBasePath = "/";
  let htmlBasePath = "/";
  let generated = false;
  let publicDir: string | undefined;
  const publicConfig: FarmSearchPublicConfig = {
    available: false,
    bundlePath: `/${resolved.output}/`,
    excerptLength: resolved.excerptLength,
    ...(resolved.highlightParam ? { highlightParam: resolved.highlightParam } : {}),
  };

  return definePlugin<undefined, Record<string, never>, void, FarmSearchPublicConfig>({
    name: "farm:search",
    enforce: "post",

    configure(config) {
      // A backend-only app has no pages to index.
      if (isFarmRendererDisabled(config.renderer)) {
        throw new Error(
          "[farm:search] Search indexes static pages, but this app sets `renderer: false` and has no pages. " +
            "Remove search(), or remove `renderer: false` to render pages.",
        );
      }
      if (
        (config.plugins ?? []).filter((candidate) => candidate.name === "farm:search").length > 1
      ) {
        throw new Error("[farm:search] Configure search in one search() plugin instance");
      }
      configuredBasePath = normalizeBasePath(config.basePath);
      // RouteManager emits ordinary SSG paths relative to the app, while its
      // localized SSG paths already include basePath. Do not infer this from
      // folder names: an application route can have the same name as basePath.
      const i18n = config.i18n;
      htmlBasePath =
        i18n && typeof i18n === "object" && "enabled" in i18n && i18n.enabled
          ? configuredBasePath
          : "/";
      publicConfig.bundlePath = `${withBasePath(`/${resolved.output}`, configuredBasePath)}/`;
    },

    build: {
      before() {
        generated = false;
      },

      configure(nitroConfig) {
        publicDir = nitroConfig.output?.publicDir;
        const hooks = nitroConfig.hooks ?? {};
        const previousPrerenderDone = hooks["prerender:done"];
        const generate = async () => {
          if (generated) return;
          const result = await writeSearchIndex({
            outputDir: nitroConfig.output?.dir ?? ".farm/.output",
            publicDir,
            preset: nitroConfig.preset ?? "node-server",
            basePath: configuredBasePath,
            htmlBasePath,
            options: resolved,
          });
          generated = true;
          console.info(
            `[farm:search] Indexed ${result.indexedRoutes.length} static page${
              result.indexedRoutes.length === 1 ? "" : "s"
            } at ${result.bundlePath}`,
          );
        };

        return {
          ...nitroConfig,
          modules: [
            ...(nitroConfig.modules ?? []),
            readPublicDir((directory) => {
              publicDir = directory;
            }),
          ],
          hooks: {
            ...hooks,
            "prerender:done": async (...args: unknown[]) => {
              await callConfiguredHooks(previousPrerenderDone, args);
              await generate();
            },
          },
        };
      },

      async after(result) {
        if (!result.success || generated) return;
        const built = await writeSearchIndex({
          outputDir: result.outputDir ?? `${result.root}/.farm/.output`,
          publicDir,
          preset: result.preset,
          basePath: configuredBasePath,
          htmlBasePath,
          options: resolved,
        });
        generated = true;
        console.info(
          `[farm:search] Indexed ${built.indexedRoutes.length} static page${
            built.indexedRoutes.length === 1 ? "" : "s"
          } at ${built.bundlePath}`,
        );
      },
    },

    client: {
      public: publicConfig,
      async setup({ public: config, isProd }) {
        const runtime = await import("@farm.js/search/client");
        runtime.configureFarmSearch({ ...config, available: isProd });
      },
    },
  });
}

async function callConfiguredHooks(value: unknown, args: unknown[]): Promise<void> {
  const hooks = Array.isArray(value) ? value : [value];
  for (const hook of hooks) {
    if (typeof hook === "function") await hook(...args);
  }
}

/** The public directory is the preset's own, such as `dist` on Netlify. Nitro knows it by now. */
function readPublicDir(onRead: (publicDir: string) => void) {
  return (nitro: { options: { preset?: string; output: { publicDir: string } } }) => {
    if (!isNitroPrerenderBuild(nitro)) onRead(nitro.options.output.publicDir);
  };
}

function isNitroPrerenderBuild(nitro: { options: { preset?: string } }): boolean {
  return nitro.options.preset === "nitro-prerender";
}
