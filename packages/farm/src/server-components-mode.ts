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

/**
 * The app's `serverComponents` value. The top-level key wins; `experimental.serverComponents` is
 * its deprecated spelling, still read so a config or tool on the old spelling keeps its engine.
 */
export function readFarmServerComponentsConfig(config: object | null | undefined): unknown {
  const source = config as
    | { serverComponents?: unknown; experimental?: { serverComponents?: unknown } }
    | null
    | undefined;
  if (source?.serverComponents !== undefined) return source.serverComponents;
  return source?.experimental?.serverComponents;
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
