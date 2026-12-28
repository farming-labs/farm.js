/**
 * What `serverComponents` does for an app: whether `farm dev` and `farm build` run the
 * RSC pipeline, and what stands in the way. Shared by the pipeline and `farm doctor`, so both
 * answer the same way. No Vite or React imports: the CLI loads this for `farm doctor`.
 */
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import {
  isExplicitFarmServerComponentsMode,
  normalizeFarmServerComponentsConfig,
  readFarmServerComponentsConfig,
  resolveFarmServerComponentsMode,
  type FarmServerComponentsMode,
} from "./server-components-mode";
import { logger } from "./utils";

type FarmConfigInput = Record<string, any>;

export const FARM_RSC_PACKAGES = [
  "@farm.js/plugin",
  "@vitejs/plugin-rsc",
  "react-server-dom-webpack",
];

export const FARM_RSC_INSTALL_HINT = `pnpm add ${FARM_RSC_PACKAGES.join(" ")}`;

/**
 * Config the RSC pipeline does not run yet and that decides what a request may see or receive.
 * Serving the app without it could expose pages it protects, so RSC refuses to start.
 */
const FARM_RSC_BLOCKING_KEYS = [
  "auth",
  "integrations",
  "routeRules",
  "context",
  // A Content Security Policy the RSC pipeline would not send.
  "security",
] as const;

/** Config the RSC pipeline does not run yet and ignores with a warning. */
const FARM_RSC_IGNORED_KEYS = [
  "plugins",
  "storage",
  "schema",
  "cron",
  "workflows",
  "docs",
  "openapi",
  "observability",
  // The page of an `app/not-found` file is served.
  "notFound",
] as const;

export interface FarmServerComponentsStatus {
  /** The engine the config asks for, or `undefined` when server components are off. */
  mode: FarmServerComponentsMode | undefined;
  /** `serverComponents` asks for the RSC pipeline. */
  enabled: boolean;
  /** Picked with `{ mode }` rather than `true`; never falls back. */
  explicit: boolean;
  /** RSC packages the app does not resolve. */
  missingPackages: string[];
  /**
   * `true` without the packages: the app runs without RSC, as before the flag loaded the pipeline.
   * A future release makes `true` always run RSC.
   */
  fallback: boolean;
  /** Set config that stops RSC from starting. */
  blockingKeys: string[];
  /** Set config that RSC ignores. */
  ignoredKeys: string[];
}

/** Whether the app opted in to React Server Components in farm.config. */
export function farmConfigUsesServerComponents(
  config: FarmConfigInput | null | undefined,
): boolean {
  return resolveFarmServerComponentsMode(readFarmServerComponentsConfig(config)) === "rsc";
}

export function findFarmAppPackageDir(root: string, packageName: string): string | undefined {
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", packageName);
    if (existsSync(path.join(candidate, "package.json"))) return realpathSync(candidate);
    if (path.dirname(dir) === dir) return undefined;
  }
}

function isSet(value: unknown, key?: string): boolean {
  // `security` has one option, and `csp: false` turns it off.
  if (key === "security") {
    const csp = (value as { csp?: unknown } | null | undefined)?.csp;
    return csp !== undefined && csp !== false && csp !== null;
  }
  if (key === "openapi") return (value as { enabled?: unknown } | undefined)?.enabled === true;
  if (key === "notFound") return Boolean((value as { component?: unknown } | undefined)?.component);
  if (value === undefined || value === false || value === null) return false;
  if (Array.isArray(value)) return value.length > 0;
  return typeof value !== "object" || Object.keys(value).length > 0;
}

export function inspectFarmServerComponents(
  config: FarmConfigInput | null | undefined,
  root: string,
): FarmServerComponentsStatus {
  const value = readFarmServerComponentsConfig(config);
  const mode = resolveFarmServerComponentsMode(value);
  const enabled = mode === "rsc";
  const explicit = enabled && isExplicitFarmServerComponentsMode(value);
  const missingPackages = enabled
    ? FARM_RSC_PACKAGES.filter((name) => !findFarmAppPackageDir(root, name))
    : [];
  return {
    mode,
    enabled,
    explicit,
    missingPackages,
    // `true` predates the pipeline; `{ mode: "rsc" }` is new and fails with the install command.
    fallback: enabled && !explicit && missingPackages.length > 0,
    blockingKeys: enabled
      ? FARM_RSC_BLOCKING_KEYS.filter((key) => isSet(config?.[key], key)).map((key) =>
          key === "security" ? "security.csp" : key,
        )
      : [],
    ignoredKeys: enabled
      ? FARM_RSC_IGNORED_KEYS.filter((key) => isSet(config?.[key], key)).map((key) =>
          key === "notFound" ? "notFound.component" : key,
        )
      : [],
  };
}

function formatKeys(keys: readonly string[]): string {
  return keys.map((key) => `\`${key}\``).join(", ");
}

export function formatFarmRscFallbackMessage(
  missingPackages: readonly string[],
  blockingKeys: readonly string[] = [],
): string {
  if (blockingKeys.length > 0) {
    return `serverComponents is true, but this app uses ${formatKeys(
      blockingKeys,
    )}, which the RSC pipeline does not run yet, so it runs without React Server Components. Remove the flag, or move ${
      blockingKeys.length === 1 ? "that feature" : "those features"
    } out of farm.config to turn RSC on.`;
  }
  return `serverComponents is true, but ${missingPackages.join(", ")} ${
    missingPackages.length === 1 ? "is" : "are"
  } not installed, so the app runs without React Server Components. \`farm dev\` and \`farm build\` install them outside CI; in CI or with another tool, run ${FARM_RSC_INSTALL_HINT}.`;
}

export function formatFarmRscBlockingMessage(blockingKeys: readonly string[]): string {
  return `serverComponents runs on the RSC pipeline, which does not run ${formatKeys(
    blockingKeys,
  )} yet. Serving the app without ${
    blockingKeys.length === 1 ? "it" : "them"
  } could expose what ${blockingKeys.length === 1 ? "it protects" : "they protect"}, so RSC does not start. Remove serverComponents (or experimental.serverComponents) to keep ${
    blockingKeys.length === 1 ? "it" : "them"
  }.`;
}

let warnedFallback = false;

/**
 * The config `farmAppUsesRscPipeline` must read: the project's merged with its layers (`extends`).
 * A layer can bring auth, headers or route rules the RSC pipeline does not run either.
 */
export async function resolveFarmRscCheckConfig(
  config: FarmConfigInput | null | undefined,
  root: string,
  mode: "development" | "production",
): Promise<FarmConfigInput | null | undefined> {
  // Moved up before merging, as `resolveConfig` does, so the app's value wins over a layer's. The
  // RSC pipeline runs without `resolveConfig`, so its deprecation warning comes from here.
  const project =
    config && normalizeFarmServerComponentsConfig(config, (message) => logger.warn(message));
  if (!project?.extends) return project;
  const { resolveFarmLayers } = await import("./layers");
  return (await resolveFarmLayers(project, { root, mode })).config;
}

/**
 * Whether `farm dev` and `farm build` run the RSC pipeline. Pass the config through
 * `resolveFarmRscCheckConfig` first. Apps set the flag before it loaded the
 * pipeline (it only switched off isolated hydration), so one without the RSC packages keeps running
 * as before, with a warning. An app whose config RSC cannot honor safely fails here.
 */
export function farmAppUsesRscPipeline(
  config: FarmConfigInput | null | undefined,
  root: string,
): boolean {
  const status = inspectFarmServerComponents(config, root);
  // Islands mode runs on Farm's own pipeline (RFC 0003), never the RSC one.
  if (status.mode === "islands") return false;
  if (!status.enabled) return false;
  if (status.fallback) {
    if (!warnedFallback) {
      warnedFallback = true;
      logger.warn(
        `[Farm.js] ${formatFarmRscFallbackMessage(status.missingPackages, status.blockingKeys)}`,
      );
    }
    return false;
  }
  if (status.blockingKeys.length > 0) {
    throw new Error(`[Farm.js] ${formatFarmRscBlockingMessage(status.blockingKeys)}`);
  }
  if (status.ignoredKeys.length > 0) {
    logger.warn(`[Farm.js] ${formatFarmRscIgnoredMessage(status.ignoredKeys)}`);
  }
  return true;
}

/** Of the config RSC ignores, `plugins` is the one it runs part of: `configure` and `client`. */
function formatFarmRscIgnoredMessage(ignoredKeys: readonly string[]): string {
  const others = ignoredKeys.filter((key) => key !== "plugins");
  const clauses: string[] = [];
  if (others.length > 0) {
    clauses.push(
      `does not run ${formatKeys(others)} yet. ${others.length === 1 ? "It is" : "They are"} ignored.`,
    );
  }
  if (others.length < ignoredKeys.length) {
    clauses.push(
      "runs only the `configure` and browser `client` hooks of `plugins` and ignores their other hooks.",
    );
  }
  return `serverComponents runs on the RSC pipeline, which ${clauses.join(" It also ")}`;
}
