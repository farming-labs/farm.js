import type { DevEnvironment, EnvironmentOptions, UserConfig } from "vite";

/**
 * The SSR environment of the build's project module server, which loads route modules for the
 * route runtime manifest and SSG while the production bundles build.
 *
 * Its module runner runs in this process and talks to the server over an in-process channel, so
 * a request cannot be lost. Vite's default 60 s RPC timeout can only fire when the event loop is
 * busy for that long, which the concurrent production build does on a small machine (Tailwind
 * scanning a large site on a 2-core CI runner kept a route module waiting past it, failing the
 * build).
 *
 * Its stack traces are mapped when read, as in the dev server: Vite's default "node" interceptor
 * turns on Node's source map support for the whole process, which then reads the source map of
 * every package file the build loads. Everything else matches Vite's default server module runner.
 */
export async function createFarmProjectModuleSsrEnvironment(
  config: UserConfig = {},
): Promise<EnvironmentOptions> {
  const vite = await import("vite");
  const { ModuleRunner, createNodeImportMeta } = await import("vite/module-runner");
  return {
    dev: {
      // Compile a module's imports together: the runner asks for them one at a time.
      preTransformRequests:
        config.environments?.ssr?.dev?.preTransformRequests ??
        config.server?.preTransformRequests ??
        true,
      createEnvironment(name, config) {
        const environment = vite.createRunnableDevEnvironment(name, config, {
          runner: (environment: DevEnvironment) =>
            new ModuleRunner({
              transport: {
                ...vite.createServerModuleRunnerTransport({ channel: environment.hot }),
                timeout: 0,
              },
              hmr: false,
              createImportMeta: createNodeImportMeta,
              sourcemapInterceptor: "prepareStackTrace",
            }),
        });
        // The load that imports a broken module reports it. Vite would log it here as well.
        environment.warmupRequest = async (url) => {
          await environment.transformRequest(url).catch(() => {});
        };
        return environment;
      },
    },
  };
}
