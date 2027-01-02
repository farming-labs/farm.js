import { hasManagedMountSchema } from "./storage/mount-schema";

const LAYER_LOCAL_CONFIG_KEYS = new Set([
  "root",
  "srcDir",
  "outDir",
  "distDir",
  "deploy",
  "output",
  "preset",
  "publicDir",
  "generateBuildId",
]);

/**
 * The config an app and its layers make together: the layers in order, then the app. Loading the
 * config and the built server, which imports each config file again for its functions, both use it.
 */
export function mergeFarmLayerConfigs(
  layers: readonly Record<string, any>[],
  project: Record<string, any>,
): Record<string, any> {
  return [...layers.map(getLayerDefaults), project].reduce(mergeFarmLayerConfig, {});
}

function getLayerDefaults(config: Record<string, any>): Record<string, any> {
  return Object.fromEntries(
    Object.entries(config).filter(
      ([key, value]) =>
        key !== "extends" && value !== undefined && !LAYER_LOCAL_CONFIG_KEYS.has(key),
    ),
  );
}

function mergeFarmLayerConfig(
  base: Record<string, any>,
  override: Record<string, any>,
): Record<string, any> {
  const output: Record<string, any> = { ...base };

  for (const [key, value] of Object.entries(override)) {
    if (value === undefined || key === "layers") continue;

    if (key === "plugins") {
      output[key] = [...toArray(output[key]), ...toArray(value)];
      continue;
    }

    if (key === "middleware" && output[key] !== undefined) {
      output[key] = [...toArray(output[key]), ...toArray(value)];
      continue;
    }

    if ((key === "redirects" || key === "rewrites" || key === "headers") && output[key]) {
      output[key] = mergeConfigListResolvers(output[key], value);
      continue;
    }

    if (isPlainObject(output[key]) && isPlainObject(value)) {
      const merged = mergePlainObjects(
        output[key],
        value,
        // A later integration, cache adapter or storage driver replaces an earlier one. With the
        // methods that only the earlier one has, it would be a mix of two providers.
        key === "integrations"
          ? () => false
          : key === "cache" || key === "storage"
            ? (value) => !Object.values(value).some((member) => typeof member === "function")
            : undefined,
      );
      if (key === "storage" && isPlainObject(value.mounts) && isPlainObject(output[key].mounts)) {
        for (const [name, mount] of Object.entries(value.mounts)) {
          const previous = output[key].mounts[name];
          // A mount owns its ORM schema. Replacing it must not inherit another driver's models.
          if (
            mount !== undefined &&
            (hasManagedMountSchema(previous) || hasManagedMountSchema(mount))
          ) {
            merged.mounts[name] = mount;
          }
        }
      }
      if (key === "env") keepEnvParseOverrides(output[key], value, merged);
      output[key] = merged;
      continue;
    }

    output[key] = value;
  }

  return output;
}

/**
 * Env resolution prefers a parser's Standard Schema `~standard` over its `parse()`. When an app
 * overrides a layer's plain-object parser with a parse-only one, the deep merge would otherwise
 * keep the layer's `~standard` and skip the app's `parse()`.
 */
function keepEnvParseOverrides(
  base: Record<string, any>,
  override: Record<string, any>,
  merged: Record<string, any>,
): void {
  for (const scope of ["server", "public"] as const) {
    if (!isPlainObject(base[scope]) || !isPlainObject(override[scope])) continue;
    for (const [name, parser] of Object.entries(override[scope])) {
      if (
        isPlainObject(parser) &&
        isPlainObject(base[scope][name]) &&
        typeof parser.parse === "function" &&
        !("~standard" in parser)
      ) {
        delete merged[scope][name]["~standard"];
      }
    }
  }
}

function mergePlainObjects(
  base: Record<string, any>,
  override: Record<string, any>,
  canMerge: (value: Record<string, any>) => boolean = () => true,
) {
  const output: Record<string, any> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    output[key] =
      isPlainObject(output[key]) && isPlainObject(value) && canMerge(output[key]) && canMerge(value)
        ? mergePlainObjects(output[key], value, canMerge)
        : value;
  }
  return output;
}

function mergeConfigListResolvers(base: unknown, override: unknown) {
  return async () => [...(await resolveConfigList(base)), ...(await resolveConfigList(override))];
}

async function resolveConfigList(value: unknown): Promise<any[]> {
  const resolved = typeof value === "function" ? await value() : value;
  return toArray(resolved);
}

function toArray(value: unknown): any[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function isPlainObject(value: unknown): value is Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
