// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  generatesFarmVercelDeploymentId,
  resolveFarmVercelSkewProtection,
} from "../nitro/vercel-skew-protection";

describe("resolveFarmVercelSkewProtection", () => {
  it("leaves Nitro's preset to follow the project when unset or not on Vercel", () => {
    expect(resolveFarmVercelSkewProtection("vercel", undefined, {})).toBeUndefined();
    expect(resolveFarmVercelSkewProtection("node-server", true, {})).toBeUndefined();
    expect(resolveFarmVercelSkewProtection(undefined, true, {})).toBeUndefined();
  });

  it("uses Vercel's deployment ID when Vercel builds the deployment", () => {
    expect(
      resolveFarmVercelSkewProtection("vercel", true, { VERCEL_DEPLOYMENT_ID: "dpl_A" }),
    ).toEqual({ vercel: { skewProtection: true } });
    expect(generatesFarmVercelDeploymentId("vercel", true, { VERCEL_DEPLOYMENT_ID: "dpl_A" })).toBe(
      false,
    );
  });

  it("gives each prebuilt build a new custom deployment ID in Vercel's format", () => {
    const first = resolveFarmVercelSkewProtection("vercel", true, {});
    const second = resolveFarmVercelSkewProtection("vercel", true, {});
    const id = first?.manifest?.deploymentId;

    expect(id).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
    expect(id).not.toMatch(/^dpl_/);
    expect(second?.manifest?.deploymentId).not.toBe(id);
    expect(first).toEqual({
      manifest: { deploymentId: id },
      vercel: { skewProtection: true, config: { version: 3, deploymentId: id } },
    });
    expect(generatesFarmVercelDeploymentId("vercel", true, {})).toBe(true);
  });

  it("turns it off even when the project enables it", () => {
    const env = { VERCEL_SKEW_PROTECTION_ENABLED: "1", VERCEL_DEPLOYMENT_ID: "dpl_A" };
    expect(resolveFarmVercelSkewProtection("vercel", false, env)).toEqual({
      vercel: { skewProtection: false },
    });
    expect(generatesFarmVercelDeploymentId("vercel", false, {})).toBe(false);
  });

  it("rejects a value that is not a boolean", () => {
    expect(() => resolveFarmVercelSkewProtection("vercel", "true", {})).toThrow(
      'Set `deploy.vercel.skewProtection` to true or false, not "true".',
    );
  });
});
