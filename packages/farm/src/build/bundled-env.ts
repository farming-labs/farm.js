import { createBundledEnv, type ResolvedFarmEnv } from "../env";
import { logger } from "../utils";

export function getBundledServerEnvKeys(
  env: ResolvedFarmEnv,
  source: Record<string, string | undefined>,
): string[] {
  const { server } = createBundledEnv(env, source);
  // Defaults also stay in the bundle, but have no source variable to rotate.
  return Object.keys(server).filter((key) => source[key] !== undefined);
}

/** Warn about server env values a build has to store, because the server cannot parse them again. */
export function warnFarmBundledServerEnv(env: Parameters<typeof getBundledServerEnvKeys>[0]): void {
  const bundledKeys = getBundledServerEnvKeys(env, process.env);
  if (bundledKeys.length === 0) return;
  logger.warn(
    `Farm.js stores the parsed server env values for ${bundledKeys.join(", ")} in the build output. ` +
      "The server won't pick up rotated values for these keys. " +
      "Return the raw string from the parser and transform it where you use it.",
  );
}
