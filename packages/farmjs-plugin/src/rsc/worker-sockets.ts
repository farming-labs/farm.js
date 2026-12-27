import { readFileSync, writeFileSync } from "node:fs";
import type { Plugin } from "vite";

/** Cloudflare's TCP sockets. Only a Worker has the module; postgres's build for Workers imports it. */
const WORKER_SOCKETS = "cloudflare:sockets";

/** Leaves the import to the Worker. */
export function createWorkerSocketsPlugin(): Plugin {
  return {
    name: "@farm.js/plugin/rsc:workers-sockets",
    enforce: "pre",
    applyToEnvironment: (environment) => environment.name !== "client",
    resolveId: {
      filter: { id: new RegExp(`^${WORKER_SOCKETS}$`) },
      // Older builders ignore the filter and call the handler even for the entry module.
      handler: (id) => (id === WORKER_SOCKETS ? { id, external: true } : null),
    },
  };
}

const dataModule = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;

const SOCKETS_IN_NODE = dataModule(`export function connect() {
  throw new Error(
    "${WORKER_SOCKETS} connects in a Worker only, not while the build prerenders a page. " +
      'Render the page on each request: export const dynamic = "force-dynamic".',
  );
}`);

const RESOLVE_HOOK = `(specifier, context, next) =>
  specifier === ${JSON.stringify(WORKER_SOCKETS)}
    ? { url: ${JSON.stringify(SOCKETS_IN_NODE)}, shortCircuit: true }
    : next(specifier, context)`;

// Node.js before 22.15 has no registerHooks.
const REGISTER_SOCKETS = `import * as nodeModule from "node:module";
if (nodeModule.registerHooks) nodeModule.registerHooks({ resolve: ${RESOLVE_HOOK} });
else nodeModule.register(${JSON.stringify(dataModule(`export const resolve = ${RESOLVE_HOOK};`))});`;

/**
 * Lets the prerender server, which runs in Node.js, load a Worker's bundles. Node.js refuses to load
 * a `cloudflare:` module, and one import of it would leave every page without its static file.
 * The server loads the bundles on its first request, after its entry has run.
 */
export function standInForWorkerSockets(prerenderServerEntry: string): void {
  const entry = readFileSync(prerenderServerEntry, "utf8");
  writeFileSync(
    prerenderServerEntry,
    `import ${JSON.stringify(dataModule(REGISTER_SOCKETS))};\n${entry}`,
  );
}
