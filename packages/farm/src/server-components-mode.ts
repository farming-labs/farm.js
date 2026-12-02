/**
 * `serverComponents`: which engine renders server components. `experimental.serverComponents` is
 * its deprecated spelling.
 *
 * - `"islands"`: Farm's own engine (RFC 0003), on Farm's pipeline. The default. On a
 *   renderer besides React, that renderer's islands (`capabilities.islands`), without the engine.
 * - `"rsc"`: React's Flight pipeline (`@farm.js/plugin/rsc` on `@vitejs/plugin-rsc`).
 *
 * `true` means `{ mode: "islands" }`; `{ mode: "rsc" }` opts into React's pipeline. Both modes share
 * one authoring contract.
 */
export type FarmServerComponentsMode = "rsc" | "islands";

export interface FarmServerComponentsOptions {
  mode: FarmServerComponentsMode;
}

export type FarmServerComponentsConfig = boolean | FarmServerComponentsOptions;

type FarmServerComponentsSource = {
  serverComponents?: unknown;
  experimental?: { serverComponents?: unknown };
};

const CONFLICTING_SPELLINGS =
  "`serverComponents` and the deprecated `experimental.serverComponents` ask for different " +
  "engines. Remove `experimental.serverComponents` and keep `serverComponents`.";

/**
 * The app's `serverComponents` value. The top-level key wins; `experimental.serverComponents` is
 * its deprecated spelling, still read so a config or tool on the old spelling keeps its engine.
 * Both set to different engines throws, on every path, including the ones that skip
 * `resolveConfig`. A resolved config carries both with the same value.
 */
export function readFarmServerComponentsConfig(config: object | null | undefined): unknown {
  const source = config as FarmServerComponentsSource | null | undefined;
  const value = source?.serverComponents;
  const legacy = source?.experimental?.serverComponents;
  if (value === undefined) return legacy;
  if (
    legacy !== undefined &&
    resolveFarmServerComponentsMode(value) !== resolveFarmServerComponentsMode(legacy)
  ) {
    throw new TypeError(CONFLICTING_SPELLINGS);
  }
  return value;
}

let warnedDeprecatedSpelling = false;

/**
 * Moves the deprecated `experimental.serverComponents` of one config, the app's or a layer's, to
 * the top-level `serverComponents` before layers merge, so each config keeps its precedence. Calls
 * `warn` once per process for a config that uses only the old spelling.
 */
export function normalizeFarmServerComponentsConfig<T extends object>(
  config: T,
  warn?: (message: string) => void,
): T {
  const source = config as FarmServerComponentsSource;
  const legacy = source.experimental?.serverComponents;
  if (legacy === undefined) return config;
  resolveFarmServerComponentsMode(legacy);
  const value = readFarmServerComponentsConfig(config);
  if (source.serverComponents === undefined && warn && !warnedDeprecatedSpelling) {
    warnedDeprecatedSpelling = true;
    warn(
      "`experimental.serverComponents` is deprecated. Move the same value to the top-level " +
        "`serverComponents` in farm.config.",
    );
  }
  const { serverComponents: _moved, ...experimental } = source.experimental ?? {};
  return { ...config, serverComponents: value, experimental } as T;
}

/** The engine the config asks for, or `undefined` when server components are off. */
export function resolveFarmServerComponentsMode(
  value: unknown,
): FarmServerComponentsMode | undefined {
  if (value === undefined || value === null || value === false) return undefined;
  if (value === true) return "islands";
  const mode = typeof value === "object" ? (value as { mode?: unknown }).mode : undefined;
  if (mode === "rsc" || mode === "islands") return mode;
  throw new TypeError(
    '`serverComponents` must be true, false, { mode: "rsc" } or { mode: "islands" }.',
  );
}

/** Whether the app picked the engine explicitly (`{ mode }`), rather than with `true`. */
export function isExplicitFarmServerComponentsMode(value: unknown): boolean {
  return typeof value === "object" && value !== null;
}
