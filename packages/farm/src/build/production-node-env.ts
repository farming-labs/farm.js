export { CLOUDFLARE_NODE_STAND_INS } from "../cloudflare-modules";
export { FARM_NODE_ENV_MODULE_FILE, FARM_NODE_ENV_MODULE_SOURCE } from "../nitro/node-server-entry";
// The RSC build writes the same Azure function entry as Farm.js's own build.
export {
  AZURE_API_RUNTIME,
  AZURE_PRESET,
  createFarmAzureEntry,
  resolveNitroAzureUtils,
} from "../nitro/azure-entry";
export { routeFarmAzureActions } from "../nitro/azure-routes";
// It serves static files from the server as Farm.js's own build does, too.
export { createNitroStaticRangePlugin } from "../nitro/static-range";
export { startFarmClientBrotliAssets } from "../nitro/client-brotli-assets";
export { nameCodeSplittingGroups } from "../nitro/code-splitting-groups";
export {
  createPrerenderCompressionQueue,
  type PrerenderCompressionQueue,
} from "../nitro/prerender-optimization";
// Its Cloudflare Pages worker answers prerendered pages, and its servers read them for their
// Markdown, as Farm.js's own build's do.
export {
  FARM_CLOUDFLARE_HEADER_RULE_LIMIT,
  FARM_CLOUDFLARE_PAGES_HANDLER_SOURCE,
  fitFarmCloudflareOutput,
} from "../nitro/cloudflare-pages";
// Its Wrangler config is for one environment of the app's, too.
export { writeFarmCloudflareEnvironment } from "../cloudflare-environment";
// It tells the pages that post server actions apart from its own client build.
export {
  createFarmActionPageTest,
  type FarmActionCallers,
  findFarmActionCallers,
  readFarmActionCallers,
  writeFarmActionCallers,
} from "../nitro/action-pages";
// It names the pages and layouts that have nothing to render, too.
export {
  describeRouteFilesWithoutComponent,
  findRouteFilesWithoutComponent,
} from "../nitro/route-components";
export {
  createFarmPrerenderedPagesModule,
  FARM_PRERENDERED_PAGES_MODULE_FILE,
  needsFarmPrerenderedPageCopies,
  writeFarmPrerenderedPageCopies,
} from "../nitro/prerendered-pages";
// Its Node server starts from V8's code cache, as Farm.js's own build's does.
export { installFarmCompileCacheLauncher, prewarmFarmCompileCache } from "../nitro/compile-cache";
export {
  createFarmVercelActionRoutes,
  createFarmVercelCanonicalSlashRoutes,
  createFarmVercelMarkdownRoutes,
  orderFarmVercelSourceRoutes,
} from "../nitro/vercel-assets";

const productionNodeEnvStateKey = Symbol.for("@farm.js/core/production-node-env-state");

interface ProductionNodeEnvState {
  depth: number;
  original: string | undefined;
}

function getProductionNodeEnvState(): ProductionNodeEnvState | undefined {
  return Reflect.get(globalThis, productionNodeEnvStateKey) as ProductionNodeEnvState | undefined;
}

/**
 * Keep overlapping production operations on the production condition.
 *
 * The state lives on `globalThis` so independently loaded CJS/ESM copies of
 * Farm share one refcount. The first entrant captures the caller's value and
 * only the last operation to settle restores it.
 *
 * @internal
 */
export async function withProductionNodeEnv<T>(operation: () => T | PromiseLike<T>): Promise<T> {
  let state = getProductionNodeEnvState();

  if (state) {
    state.depth += 1;
  } else {
    state = {
      depth: 1,
      original: process.env.NODE_ENV,
    };
    Reflect.set(globalThis, productionNodeEnvStateKey, state);
  }

  process.env.NODE_ENV = "production";

  try {
    return await operation();
  } finally {
    state.depth -= 1;

    if (state.depth > 0) {
      // A nested operation may have changed NODE_ENV. Keep the remaining
      // production scopes pinned until the final scope settles.
      process.env.NODE_ENV = "production";
    } else {
      Reflect.deleteProperty(globalThis, productionNodeEnvStateKey);
      if (state.original === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = state.original;
      }
    }
  }
}

// React's packages, and the copy of React's Flight runtime that @vitejs/plugin-rsc vendors.
const REACT_RUNTIME_DIRECTORIES = [
  "/node_modules/react/",
  "/node_modules/react-dom/",
  "/node_modules/react-server-dom-webpack/",
  "/node_modules/@vitejs/plugin-rsc/dist/vendor/react-server-dom/",
];

/**
 * Replaces React's `process.env.NODE_ENV` checks with "production", so a bundle
 * that includes React keeps only its production builds. React's entry files pick
 * the development or production build at runtime from that check; left in place,
 * both builds ship.
 *
 * @internal
 */
export function createReactProductionModePlugin() {
  const nodeEnvExpression = ["process", "env", "NODE_ENV"].join(".");
  return {
    name: "farm-react-production-mode",
    transform: {
      filter: {
        id: /\/node_modules\/(?:react(?:-dom|-server-dom-webpack)?|@vitejs\/plugin-rsc\/dist\/vendor\/react-server-dom)\//,
        code: new RegExp(nodeEnvExpression.replace(/\./g, "\\.")),
      },
      handler(code: string, id: string) {
        const normalizedId = id.replace(/\\/g, "/");
        const isReactRuntime = REACT_RUNTIME_DIRECTORIES.some((directory) =>
          normalizedId.includes(directory),
        );
        if (!isReactRuntime || !code.includes(nodeEnvExpression)) return null;
        return { code: code.split(nodeEnvExpression).join('"production"'), map: null };
      },
    },
  };
}

/**
 * Gives a CommonJS package that requires `process` the global one. Workers can import the module,
 * but `require("process")` throws "No such module" there at every compatibility date.
 *
 * @internal
 */
export function createWorkerProcessRequirePlugin() {
  return {
    name: "farm-worker-process-require",
    transform: {
      filter: {
        id: /[\\/]node_modules[\\/]/,
        code: /\brequire\(\s*["'](?:node:)?process["']\s*\)/,
      },
      handler(code: string) {
        const replaced = code.replace(
          /\brequire\(\s*(["'])(?:node:)?process\1\s*\)/g,
          "globalThis.process",
        );
        return replaced === code ? null : { code: replaced, map: null };
      },
    },
  };
}
