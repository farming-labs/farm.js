import {
  checkFarmCliBuildCacheHit,
  finalizeFarmCliBuildCache,
  loadConfig,
  loadFarmProductionVite,
  logger,
  resolveConfig,
  resolveDeployConfig,
  validateFarmDesktopConfig,
} from "@farm.js/core/internal/config-runtime";
import { withProductionNodeEnv } from "@farm.js/core/internal/production-node-env";
import { ensureFarmRscPackages } from "./rsc-packages";

export { withProductionNodeEnv };

export interface BuildFarmOptions {
  root?: string;
  preset?: string;
  /** Deployment platform the build serves. Wins over the preset-derived target. */
  target?: string;
}

/**
 * Build Farm.js application
 */
export async function buildFarm(options: BuildFarmOptions = {}) {
  const root = options.root || process.cwd();
  const hasDeployOverride = options.preset !== undefined || options.target !== undefined;

  try {
    await withProductionNodeEnv(async () => {
      const fastHit = checkFarmCliBuildCacheHit(root, {
        preset: options.preset,
        target: options.target,
      });
      if (fastHit) {
        logger.info(
          `⚡ Build cache hit — inputs and outputs unchanged (preset: ${fastHit.preset})`,
        );
        logger.success(`✅ Build completed successfully! (preset: ${fastHit.preset})`);
        logger.info(`📁 Output directory: ${fastHit.deployOutputDir}`);
        return;
      }

      const mode = "production";
      const productionVitePromise = loadFarmProductionVite();
      const [userConfigResult, buildRuntimeResult, productionViteResult] = await Promise.allSettled(
        [
          loadConfig(root, undefined, mode),
          import("@farm.js/core/internal/build-runtime"),
          productionVitePromise,
        ],
      );

      if (userConfigResult.status === "rejected") throw userConfigResult.reason;
      if (buildRuntimeResult.status === "rejected") throw buildRuntimeResult.reason;
      if (productionViteResult.status === "rejected") throw productionViteResult.reason;

      const userConfig = userConfigResult.value;

      if (!userConfig) {
        throw new Error("No Farm config found. Please create farm.config.ts or config.ts.");
      }

      // A web build still catches a malformed static `desktop` block; a function-valued block
      // is only called by --desktop.
      if (typeof userConfig.desktop !== "function") validateFarmDesktopConfig(userConfig.desktop);

      // serverComponents: the RSC pipeline builds the app for the deploy preset.
      await ensureFarmRscPackages(userConfig, root);
      const buildRuntime = buildRuntimeResult.value;
      if (
        buildRuntime.farmAppUsesRscPipeline(
          await buildRuntime.resolveFarmRscCheckConfig(userConfig, root, mode),
          root,
        )
      ) {
        const deploy = resolveDeployConfig(userConfig, {
          preset: options.preset as any,
          target: options.target,
        });
        await buildRuntimeResult.value.buildFarmRsc(userConfig, {
          root,
          preset: deploy.preset,
          outputDir: deploy.outputDir,
        });
        const { writeFarmStartManifest } = await import("@farm.js/core/internal/start-manifest");
        await writeFarmStartManifest(root, deploy);
        return;
      }

      const config = await resolveConfig(userConfig, mode);

      // Override preset/target if provided via CLI
      if (hasDeployOverride) {
        const deploy = resolveDeployConfig(userConfig, {
          preset: options.preset as any,
          target: options.target,
        });
        config.preset = deploy.preset;
        config.deploy = deploy;
      }

      // Build. Completion is reported by the build pipeline itself, which
      // also knows the preset and output directory; a second banner here
      // would only repeat it.
      await buildRuntimeResult.value.build(config, {
        preset: hasDeployOverride ? config.preset : undefined,
        root,
        productionVite: productionViteResult.value,
      });
      // Written here rather than in core's build, which `--desktop` and `--mobile` also call
      // for output `farm start` must not serve.
      const { writeFarmStartManifest } = await import("@farm.js/core/internal/start-manifest");
      await writeFarmStartManifest(root, config.deploy);
      await finalizeFarmCliBuildCache(root, config.distDir || ".farm", {
        preset: options.preset,
        target: options.target,
      });
    });
  } catch (error: any) {
    logger.error(`❌ Build failed: ${error.message}`);
    if (error.stack) {
      console.error(error.stack);
    }
    process.exit(1);
  }
}
