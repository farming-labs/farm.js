import type { EnvironmentOptions, UserConfig, ViteDevServer } from "vite";

/**
 * The options of a server environment in development. Vite compiles the imports of a module ahead
 * of their use for the browser only, so a server module's imports compiled one after another, each
 * when it was reached. The app's own setting wins.
 */
export function getRscDevEnvironmentOptions(
  userConfig: UserConfig,
  environment: "rsc" | "ssr",
): EnvironmentOptions {
  const preTransformRequests =
    userConfig.environments?.[environment]?.dev?.preTransformRequests ??
    userConfig.server?.preTransformRequests ??
    true;
  return { dev: { preTransformRequests } };
}

/**
 * Compiles the server entries as the dev server starts, while the browser is still opening. They
 * import some 190 modules, React's Flight runtimes among them, which the first page otherwise waits
 * for. This only compiles: the app's modules run once a request needs them.
 */
export function warmUpRscDevEntries(
  server: ViteDevServer,
  resolveEntries: Record<"rsc" | "ssr", () => Promise<string | undefined>>,
): void {
  const environments = (["rsc", "ssr"] as const).flatMap((name) => {
    const environment = server.environments?.[name];
    return environment ? [{ environment, resolveEntry: resolveEntries[name] }] : [];
  });
  for (const { environment } of environments) {
    // A module that fails to compile is reported by the request that imports it. Vite would log it
    // here too, before any page asked for it.
    environment.warmupRequest = async (url) => {
      // The module runner takes a compiled module for one that has not changed since it ran it, so
      // it has to be the one that compiles a changed module.
      const known = await environment.moduleGraph.getModuleByUrl(url).catch(() => undefined);
      if (known?.lastInvalidationTimestamp) return;
      await environment.transformRequest(url).catch(() => {});
    };
  }
  server.httpServer?.once("listening", async () => {
    for (const { environment, resolveEntry } of environments) {
      const entry = await resolveEntry().catch(() => undefined);
      if (entry) await environment.warmupRequest(entry);
    }
  });
}
