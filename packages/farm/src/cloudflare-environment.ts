import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

type WranglerConfig = Record<string, unknown>;

/**
 * The keys an environment of a Wrangler config takes from the top level when it doesn't set them,
 * and those only the top level has. Wrangler wants every other key, such as `vars` and each kind
 * of binding, set again for each environment.
 */
const INHERITED_KEYS = new Set(
  (
    "access account_id assets base_dir build cache compatibility_date compatibility_flags " +
    "compliance_region exports find_additional_modules first_party_worker jsx_factory " +
    "jsx_fragment keep_names limits logfwdr logpush main migrations minify name no_bundle " +
    "observability placement preserve_file_names preview_urls previews python_modules route " +
    "routes rules triggers tsconfig upload_source_maps workers_dev " +
    "$schema addresses alias data_blobs dependencies_instrumentation dev keep_vars " +
    "pages_build_output_dir send_metrics site text_blobs wasm_modules"
  ).split(" "),
);

export interface FarmCloudflareEnvironmentOptions {
  /** The environment the build is for, from `CLOUDFLARE_ENV`, as for Wrangler. */
  environment?: string;
  /** What `farm.config.ts` and Farm.js add to the Wrangler config. Every environment gets it. */
  added?: WranglerConfig;
  /** Cron schedules of the app's tasks. */
  crons?: string[];
  logger: { info(message: string): void; warn(message: string): void };
}

const isRecord = (value: unknown): value is WranglerConfig =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Merges as Nitro merges the app's Wrangler config with what the build adds. */
function mergeConfig(added: unknown, own: unknown): unknown {
  if (own === undefined) return added;
  if (Array.isArray(added) && Array.isArray(own)) return [...added, ...own];
  if (!isRecord(added) || !isRecord(own)) return added;
  const merged = { ...own };
  for (const [key, value] of Object.entries(added)) merged[key] = mergeConfig(value, own[key]);
  return merged;
}

/**
 * The Wrangler config for one environment, from the one Nitro generates.
 *
 * Nitro copies the app's `env` into it, and Wrangler refuses to deploy a generated config with
 * environments. The build has to be for one of them, which `CLOUDFLARE_ENV` names.
 */
export function selectFarmCloudflareEnvironment(
  config: WranglerConfig,
  { environment, added = {}, crons = [], logger }: FarmCloudflareEnvironmentOptions,
): WranglerConfig {
  const { env, ...topLevel } = config;
  const environments = isRecord(env) ? env : {};
  const names = Object.keys(environments);
  if (names.length === 0) return config;
  const isPages = "pages_build_output_dir" in topLevel;

  if (!environment) {
    if (isPages) {
      // Which one a deployment is for depends on its branch, so the top level could be wrong.
      logger.warn(
        `The Wrangler config has environments (${names.join(", ")}). Set CLOUDFLARE_ENV to the ` +
          "one this build is for. Wrangler refuses to deploy it without.",
      );
      return config;
    }
    logger.info(
      "Built for the top level of the Wrangler config. To build for one of its environments " +
        `(${names.join(", ")}), set CLOUDFLARE_ENV.`,
    );
    // Without a target, `wrangler deploy --env staging` deploys this build over the top level's
    // worker. With one, Wrangler says to build again for the environment.
    return { ...topLevel, targetEnvironment: "top-level" };
  }

  const selected = environments[environment];
  if (!isRecord(selected)) {
    // As Wrangler does for a Pages environment that the config leaves out.
    if (isPages && ["preview", "production"].includes(environment)) return topLevel;
    throw new Error(
      `CLOUDFLARE_ENV is "${environment}", which the Wrangler config has no environment for. ` +
        `It has: ${names.join(", ")}.`,
    );
  }

  const result: WranglerConfig = {};
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(topLevel)) {
    if (INHERITED_KEYS.has(key)) result[key] = value;
    else if (!(key in selected) && !(key in added)) dropped.push(key);
  }
  if (dropped.length > 0) {
    logger.warn(
      `The Wrangler config sets ${dropped.join(", ")} at the top level and not in ` +
        `env.${environment}, which doesn't inherit them.`,
    );
  }
  if ("route" in selected || "routes" in selected) {
    delete result.route;
    delete result.routes;
  }
  Object.assign(result, selected);
  for (const [key, value] of Object.entries(added)) {
    if (key in selected || !INHERITED_KEYS.has(key))
      result[key] = mergeConfig(value, selected[key]);
  }

  // What the build generated is for every environment.
  if (topLevel.main !== undefined) result.main = topLevel.main;
  if (isRecord(selected.assets) && isRecord(topLevel.assets)) {
    const { binding, directory } = topLevel.assets;
    result.assets = { ...selected.assets, binding, directory };
  }
  if (Array.isArray(selected.rules) && Array.isArray(topLevel.rules)) {
    result.rules = [...selected.rules, ...topLevel.rules];
  }
  const flags = result.compatibility_flags;
  if (
    Array.isArray(flags) &&
    !flags.includes("nodejs_compat") &&
    Array.isArray(topLevel.compatibility_flags) &&
    topLevel.compatibility_flags.includes("nodejs_compat")
  ) {
    result.compatibility_flags = [...flags, "nodejs_compat"];
  }
  if (isRecord(selected.triggers) && isRecord(result.triggers)) {
    const own = Array.isArray(result.triggers.crons) ? result.triggers.crons : [];
    result.triggers = { ...result.triggers, crons: [...new Set([...own, ...crons])] };
  }

  if (isPages) return { ...result, name: topLevel.name };
  return {
    ...result,
    name: selected.name ?? `${topLevel.name}-${environment}`,
    // Wrangler groups the environments of a worker in the dashboard by these.
    topLevelName: topLevel.name,
    definedEnvironments: names,
    targetEnvironment: environment,
  };
}

/** Makes the Wrangler config in Nitro's output one for the environment the build is for. */
export async function writeFarmCloudflareEnvironment(
  nitro: {
    output: { serverDir: string };
    cloudflare?: { wrangler?: object };
    experimental?: { tasks?: boolean };
    scheduledTasks?: Record<string, unknown>;
  },
  logger: FarmCloudflareEnvironmentOptions["logger"],
): Promise<void> {
  const file = path.join(nitro.output.serverDir, "wrangler.json");
  let source: string;
  try {
    source = await readFile(file, "utf8");
  } catch (error) {
    // `cloudflare.deployConfig: false` writes no Wrangler config.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const config = JSON.parse(source) as WranglerConfig;
  const selected = selectFarmCloudflareEnvironment(config, {
    environment: process.env.CLOUDFLARE_ENV,
    added: nitro.cloudflare?.wrangler as WranglerConfig | undefined,
    crons: nitro.experimental?.tasks ? Object.keys(nitro.scheduledTasks ?? {}) : [],
    logger,
  });
  if (selected !== config) await writeFile(file, JSON.stringify(selected, null, 2));
}
