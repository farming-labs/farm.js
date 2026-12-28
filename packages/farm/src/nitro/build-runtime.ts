export { loadConfig, resolveConfig, resolveDeployConfig } from "../config";
export { logger } from "../utils";
export {
  farmAppUsesRscPipeline,
  inspectFarmServerComponents,
  resolveFarmRscCheckConfig,
} from "../server-components-status";

export async function build(
  ...args: Parameters<(typeof import("../build/index"))["build"]>
): ReturnType<(typeof import("../build/index"))["build"]> {
  const { build: runBuild } = await import("../build/index");
  return runBuild(...args);
}

export async function buildFarmRsc(
  ...args: Parameters<(typeof import("../rsc-pipeline"))["buildFarmRsc"]>
): ReturnType<(typeof import("../rsc-pipeline"))["buildFarmRsc"]> {
  const { buildFarmRsc: runBuildFarmRsc } = await import("../rsc-pipeline");
  return runBuildFarmRsc(...args);
}
