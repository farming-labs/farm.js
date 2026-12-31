import { definePlugin, type FarmPlugin } from "@farm.js/core/plugin";
import { isFarmRendererDisabled } from "@farm.js/core/renderer";
import type { UserOptions } from "@stylexjs/unplugin";
import { resolveStylexOptions, type StyleXOptions } from "./config.js";
import { injectStylexDevelopmentAssets, stripStylexDevelopmentBasePath } from "./html.js";

export type { StyleXOptions };

/** Compile StyleX and connect its extracted CSS to Farm development and production builds. */
export function stylex(options: StyleXOptions = {}) {
  const resolved = resolveStylexOptions(options);
  let configuredBasePath = "/";
  const render: NonNullable<FarmPlugin["render"]> = {
    html(html, _render, context) {
      return injectStylexDevelopmentAssets(
        html,
        readBasePath(context.config.basePath) ?? configuredBasePath,
      );
    },
  };

  const plugin = definePlugin({
    name: "farm:stylex",
    enforce: "pre",

    configure(config, context) {
      // A backend-only app renders no components to style.
      if (isFarmRendererDisabled(config.renderer)) {
        throw new Error(
          "[farm:stylex] StyleX styles rendered components, but this app sets `renderer: false` and has no pages. " +
            "Remove stylex(), or remove `renderer: false` to render pages.",
        );
      }
      if (
        (config.plugins ?? []).filter((candidate) => candidate.name === "farm:stylex").length > 1
      ) {
        throw new Error("[farm:stylex] Configure StyleX in one stylex() plugin instance");
      }

      // The production server never runs `configure`, so it sees no `render.html` and keeps
      // streaming HTML instead of buffering every page for a development-only transform.
      if (context.isDev) plugin.render = render;
      else delete plugin.render;
      configuredBasePath = readBasePath(config.basePath) ?? "/";
      // @stylexjs/unplugin documents and implements externalPackages, but its
      // 0.19.0 UserOptions declaration does not include the property yet.
      const compilerOptions: Partial<UserOptions> & { externalPackages: string[] } = {
        ...resolved,
        externalPackages: [...resolved.externalPackages],
        dev: context.isDev,
        devMode: context.isDev ? "full" : "off",
        // Every page links farm-client.css. A production build splits other CSS per page, and
        // StyleX would otherwise append its rules to whichever stylesheet the bundle lists first.
        cssInjectionTarget:
          resolved.cssInjectionTarget ?? ((fileName: string) => fileName === "farm-client.css"),
      };
      const basePathPlugin =
        context.isDev && hasBasePath(configuredBasePath)
          ? createStylexBasePathVitePlugin(configuredBasePath)
          : undefined;

      // Loaded here rather than at the top: a server bundle that imports the app config
      // would otherwise load the compiler (and lightningcss, which a deployed server
      // doesn't have) every time the server starts.
      return import("@stylexjs/unplugin").then(({ default: stylexUnplugin }) => ({
        ...config,
        vite: {
          ...config.vite,
          plugins: [
            ...(basePathPlugin ? [basePathPlugin] : []),
            createStylexVitePlugin(stylexUnplugin, compilerOptions, context.isDev),
            ...(config.vite?.plugins ?? []),
          ],
        },
      }));
    },
  });
  return plugin;
}

function readBasePath(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function hasBasePath(value: string): boolean {
  return value.replace(/^\/+|\/+$/g, "").length > 0;
}

function createStylexBasePathVitePlugin(basePath: string) {
  return {
    name: "farm:stylex-base-path",
    enforce: "pre" as const,
    configureServer(server: {
      middlewares: {
        use(
          middleware: (request: { url?: string }, response: unknown, next: () => void) => void,
        ): void;
      };
    }) {
      server.middlewares.use((request, _response, next) => {
        if (request.url) {
          request.url = stripStylexDevelopmentBasePath(request.url, basePath);
        }
        next();
      });
    },
  };
}

function createStylexVitePlugin(
  stylexUnplugin: typeof import("@stylexjs/unplugin").default,
  options: Partial<UserOptions> & { externalPackages: string[] },
  development: boolean,
): unknown {
  const plugins = stylexUnplugin.vite(options);
  if (development) return plugins;

  // StyleX notes on the plugin that a build has its rules, and would skip the client when the server
  // finished first. So each build writes them with a plugin of its own. The rules are shared.
  const writers = new WeakMap<object, Record<string, unknown>>();
  const writeRules = (hook: "generateBundle" | "writeBundle"): BundleHook =>
    async function (this: unknown, outputOptions, bundle) {
      const { environment } = this as { environment: ViteBuildEnvironment };
      let writer = writers.get(environment);
      if (!writer) {
        writer = [stylexUnplugin.vite(options)].flat()[0] as unknown as Record<string, unknown>;
        writers.set(environment, writer);
      }
      await waitForServerBundle(environment);
      return (writer[hook] as BundleHook).call(this, outputOptions, bundle);
    };

  const keepProductionTransforms = (plugin: Record<string, unknown>) => ({
    ...plugin,
    // Farm evaluates routes through an internal Vite server during builds.
    // Keep compiler transforms active there without starting StyleX's dev
    // middleware, HMR interval, or HTML injection hooks.
    apply: () => true,
    configureServer: undefined,
    handleHotUpdate: undefined,
    transformIndexHtml: undefined,
    ...(typeof plugin.generateBundle === "function"
      ? { generateBundle: appendToAppStylesheetOnWrite(writeRules("generateBundle")) }
      : {}),
    ...(typeof plugin.writeBundle === "function" ? { writeBundle: writeRules("writeBundle") } : {}),
  });

  return Array.isArray(plugins)
    ? plugins.map((plugin) => keepProductionTransforms(plugin as Record<string, unknown>))
    : keepProductionTransforms(plugins as Record<string, unknown>);
}

type BundleHook = (this: unknown, options: unknown, bundle: Record<string, unknown>) => unknown;

interface ViteBuildEnvironment {
  config: { plugins: readonly { name: string; api?: unknown }[] };
}

/**
 * Farm.js builds the client and the server at the same time, and StyleX writes the rules it has
 * collected so far. Those of components that only render on the server come from the server's
 * modules, so the client waits for them. The server build never waits for the client's.
 */
async function waitForServerBundle(environment: ViteBuildEnvironment): Promise<void> {
  const serverBundle = environment.config.plugins.find(
    (plugin) => plugin.name === "farm:server-bundle",
  )?.api as { settled: Promise<void> } | undefined;
  await serverBundle?.settled;
}

/**
 * StyleX adds its rules in `generateBundle` by re-emitting the stylesheet it picks under a new
 * name, or, when the bundle has none yet, by appending to it on disk in `writeBundle`. The web
 * client's `farm-client.css` must keep its name, which documents link, so StyleX appends to it
 * in `writeBundle` there, as it does when the client build keeps CSS in one file.
 */
function appendToAppStylesheetOnWrite(generateBundle: BundleHook): BundleHook {
  return function (this: unknown, options, bundle) {
    if (Object.prototype.hasOwnProperty.call(bundle, "farm-client.css")) return;
    return generateBundle.call(this, options, bundle);
  };
}
