import { readFileSync, writeFileSync } from "node:fs";
import type { Plugin } from "vite";
import * as productionNodeEnv from "@farm.js/core/internal/production-node-env";

/**
 * The modules only a Cloudflare Worker has, such as `cloudflare:workers`, with what Node.js runs in
 * their place. Older versions of @farm.js/core have no such list.
 */
const NODE_STAND_INS = productionNodeEnv.CLOUDFLARE_NODE_STAND_INS ?? {};

/** Leaves their imports to the Worker. */
export function createWorkerModulesPlugin(): Plugin {
  return {
    name: "@farm.js/plugin/rsc:workers-modules",
    enforce: "pre",
    applyToEnvironment: (environment) => environment.name !== "client",
    resolveId: {
      filter: { id: /^cloudflare:/ },
      handler: (id) => (Object.hasOwn(NODE_STAND_INS, id) ? { id, external: true } : null),
    },
  };
}

const dataModule = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;

const RESOLVE_HOOK = `((urls) => (specifier, context, next) =>
  Object.hasOwn(urls, specifier) ? { url: urls[specifier], shortCircuit: true } : next(specifier, context)
)(${JSON.stringify(
  Object.fromEntries(Object.entries(NODE_STAND_INS).map(([id, code]) => [id, dataModule(code)])),
)})`;

// Node.js before 22.15 has no registerHooks.
const REGISTER_STAND_INS = `import * as nodeModule from "node:module";
if (nodeModule.registerHooks) nodeModule.registerHooks({ resolve: ${RESOLVE_HOOK} });
else nodeModule.register(${JSON.stringify(dataModule(`export const resolve = ${RESOLVE_HOOK};`))});`;

/**
 * Lets the prerender server, which runs in Node.js, load a Worker's bundles. Node.js refuses to load
 * a `cloudflare:` module, and one import of it would leave every page without its static file.
 * The server loads the bundles on its first request, after its entry has run.
 */
export function standInForWorkerModules(prerenderServerEntry: string): void {
  const entry = readFileSync(prerenderServerEntry, "utf8");
  writeFileSync(
    prerenderServerEntry,
    `import ${JSON.stringify(dataModule(REGISTER_STAND_INS))};\n${entry}`,
  );
}
