import type { Plugin } from "vite";
import { createFarmCloudflareDevBindings } from "./cloudflare-dev-bindings";

/** Where `farm dev` keeps the bindings it runs, for the stand-in below. */
const DEV_ENV_KEY = "farm.cloudflareDevEnv";

const inWorkerOnly = (name: string, id: string) =>
  `() => { throw new Error(${JSON.stringify(`${name}() from "${id}" works in a Cloudflare Worker only, and this is Node.js. A page that needs it can't be static: export const dynamic = "force-dynamic".`)}); }`;

/**
 * What Node.js runs in place of the modules only a Cloudflare Worker has: in `farm dev`, while the
 * build reads route modules, and while it prerenders pages. App modules load there as they are, so
 * every export exists and a class can be extended.
 */
export const CLOUDFLARE_NODE_STAND_INS: Record<string, string> = {
  // Without the bindings of `farm dev`, `env` has the vars and secrets this process has.
  "cloudflare:workers": `export const env = globalThis[Symbol.for("${DEV_ENV_KEY}")] ?? process.env;
class WithEnv { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }
export class DurableObject extends WithEnv {}
export class WorkerEntrypoint extends WithEnv {}
export class WorkflowEntrypoint extends WithEnv {}
export class RpcTarget {}
export class RpcStub {}
export class RpcPromise {}
export class RpcProperty {}
export class ServiceStub {}
export const cache = {};
export const tracing = {};
export const restore = Symbol("restore");
const workerExports = {};
export { workerExports as exports };
export const waitUntil = (promise) => { Promise.resolve(promise).catch(console.error); };
export const withEnv = ${inWorkerOnly("withEnv", "cloudflare:workers")};
export const withExports = ${inWorkerOnly("withExports", "cloudflare:workers")};
export const withEnvAndExports = ${inWorkerOnly("withEnvAndExports", "cloudflare:workers")};
export const abortIsolate = ${inWorkerOnly("abortIsolate", "cloudflare:workers")};`,
  "cloudflare:sockets": `export const connect = ${inWorkerOnly("connect", "cloudflare:sockets")};`,
  "cloudflare:email": `export class EmailMessage {
  constructor(from, to, raw) { this.from = from; this.to = to; this.raw = raw; }
}`,
  "cloudflare:workflows": `export class NonRetryableError extends Error {
  constructor(message, name = "NonRetryableError") { super(message); this.name = name; }
}`,
};

const CLOUDFLARE_MODULE = new RegExp(`^(?:${Object.keys(CLOUDFLARE_NODE_STAND_INS).join("|")})$`);
const STAND_IN_PREFIX = "\0farm-node-stand-in:";

/**
 * Resolves `cloudflare:workers` and the other modules of a Cloudflare Worker in server code.
 * `runtime` is where the code runs: a Worker imports them itself, and Node.js gets a stand-in.
 * `farm dev` passes the app's root, where the bindings of its Wrangler config run.
 */
export function farmCloudflareModulesPlugin(
  runtime: "worker" | "node",
  { devRoot }: { devRoot?: string } = {},
): Plugin {
  const bindings = devRoot ? createFarmCloudflareDevBindings(devRoot) : undefined;
  return {
    name: "farm-cloudflare-modules",
    enforce: "pre",
    // The dependency scan of `farm dev` reads server modules too, and gives up at an unknown one.
    config: () => ({ optimizeDeps: { exclude: Object.keys(CLOUDFLARE_NODE_STAND_INS) } }),
    applyToEnvironment: (environment) => environment.config.consumer === "server",
    resolveId: {
      order: "pre",
      filter: { id: CLOUDFLARE_MODULE },
      handler: (id) => (runtime === "worker" ? { id, external: true } : STAND_IN_PREFIX + id),
    },
    load: {
      filter: { id: new RegExp(`^${STAND_IN_PREFIX}`) },
      async handler(id) {
        const name = id.slice(STAND_IN_PREFIX.length);
        if (bindings?.configFile && name === "cloudflare:workers") {
          this.addWatchFile(bindings.configFile);
          (globalThis as Record<symbol, unknown>)[Symbol.for(DEV_ENV_KEY)] = await bindings.load();
        }
        return { code: CLOUDFLARE_NODE_STAND_INS[name]!, map: null };
      },
    },
    // The dev server closes.
    closeBundle: () => bindings?.dispose(),
  };
}
