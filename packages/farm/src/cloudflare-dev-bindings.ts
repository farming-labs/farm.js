import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** In the order Wrangler looks for them. */
const WRANGLER_CONFIG_FILES = ["wrangler.json", "wrangler.jsonc", "wrangler.toml"];

interface PlatformProxy {
  env: Record<string, unknown>;
  dispose(): Promise<void>;
}

export interface FarmCloudflareDevBindings {
  /** The Wrangler config the bindings come from, if the app has one. */
  configFile: string | undefined;
  /** The bindings, vars and secrets the Worker would have. Undefined without Wrangler. */
  load(): Promise<Record<string, unknown> | undefined>;
  dispose(): Promise<void>;
}

/**
 * The app's bindings in `farm dev`: Wrangler runs them on this machine, with the data its own
 * `--local` commands use. It starts on the first load, and again when the Wrangler config changed.
 */
export function createFarmCloudflareDevBindings(root: string): FarmCloudflareDevBindings {
  let running: { config: string; proxy: Promise<PlatformProxy> } | undefined;
  const configFile = findWranglerConfig(root);
  const dispose = async () => {
    const proxy = running?.proxy;
    running = undefined;
    await (await proxy?.catch(() => undefined))?.dispose();
  };
  return {
    configFile,
    dispose,
    async load() {
      if (!configFile) return undefined;
      const config = readFileSync(configFile, "utf8");
      if (running?.config !== config) {
        await dispose();
        let wrangler: string;
        try {
          wrangler = createRequire(path.join(root, "package.json")).resolve("wrangler");
        } catch {
          console.warn(
            `[Farm.js] The bindings in ${path.basename(configFile)} are undefined in \`farm dev\`: ` +
              "install wrangler in this app to run them on this machine.",
          );
          return undefined;
        }
        running = { config, proxy: startPlatformProxy(wrangler, configFile) };
      }
      return (await running.proxy).env;
    },
  };
}

/** The nearest one, in the app or a folder above it, as Wrangler and the build find it. */
function findWranglerConfig(directory: string): string | undefined {
  const file = WRANGLER_CONFIG_FILES.map((name) => path.join(directory, name)).find(existsSync);
  const parent = path.dirname(directory);
  return file ?? (parent === directory ? undefined : findWranglerConfig(parent));
}

async function startPlatformProxy(wrangler: string, configPath: string): Promise<PlatformProxy> {
  const { getPlatformProxy } = await import(pathToFileURL(wrangler).href);
  return getPlatformProxy({ configPath, environment: process.env.CLOUDFLARE_ENV });
}
