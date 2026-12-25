import { createBundledEnv, type ResolvedFarmEnv } from "../env";

export function getBundledServerEnvKeys(
  env: ResolvedFarmEnv,
  source: Record<string, string | undefined>,
): string[] {
  const { server } = createBundledEnv(env, source);
  // Defaults also stay in the bundle, but have no source variable to rotate.
  return Object.keys(server).filter((key) => source[key] !== undefined);
}
