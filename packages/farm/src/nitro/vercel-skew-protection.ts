import { randomBytes } from "node:crypto";
import type { NitroConfig } from "nitro/types";

/** The Nitro options `deploy.vercel.skewProtection` sets. */
export type FarmVercelSkewProtectionNitroOptions = Pick<NitroConfig, "manifest" | "vercel">;

type VercelBuildOutputConfig = NonNullable<NonNullable<NitroConfig["vercel"]>["config"]>;

/**
 * The Nitro options for `deploy.vercel.skewProtection` (https://vercel.com/docs/skew-protection).
 *
 * Unset, Nitro's Vercel preset follows the project: a build on Vercel has
 * `VERCEL_SKEW_PROTECTION_ENABLED` and `VERCEL_DEPLOYMENT_ID`, and each document response sets the
 * `__vdpl` cookie that sends the page's later requests to the deployment that rendered it.
 *
 * A prebuilt upload (`vercel deploy --prebuilt`, which `farm deploy` runs) builds before Vercel
 * assigns a deployment ID, so Vercel takes one from the Build Output config instead. Each such
 * build generates a new one: Vercel fails a deployment whose ID the project has already used.
 */
export function resolveFarmVercelSkewProtection(
  preset: string | undefined,
  skewProtection: unknown,
  env: Record<string, string | undefined> = process.env,
): FarmVercelSkewProtectionNitroOptions | undefined {
  if (preset !== "vercel" || skewProtection === undefined) return undefined;
  if (typeof skewProtection !== "boolean") {
    throw new TypeError(
      `Set \`deploy.vercel.skewProtection\` to true or false, not ${JSON.stringify(skewProtection)}.`,
    );
  }
  if (!skewProtection) return { vercel: { skewProtection: false } };
  if (!generatesFarmVercelDeploymentId(preset, skewProtection, env)) {
    return { vercel: { skewProtection: true } };
  }
  const deploymentId = createFarmVercelDeploymentId();
  return {
    manifest: { deploymentId },
    // Nitro merges `vercel.config` into config.json; its type does not list `deploymentId` yet.
    vercel: {
      skewProtection: true,
      config: { version: 3, deploymentId } as VercelBuildOutputConfig,
    },
  };
}

/** Whether this build writes a new deployment ID, so its output must never be reused. */
export function generatesFarmVercelDeploymentId(
  preset: string | undefined,
  skewProtection: unknown,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return preset === "vercel" && skewProtection === true && !env.VERCEL_DEPLOYMENT_ID;
}

/**
 * Vercel's custom deployment ID: at most 32 letters, digits, hyphens, or underscores, not starting
 * with `dpl_`, and unique in the project.
 */
function createFarmVercelDeploymentId(): string {
  return `farm-${Date.now().toString(36)}-${randomBytes(6).toString("hex")}`;
}
