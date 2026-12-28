import { checkFarmCliBuildCacheHit } from "@farm.js/core/internal/build-cache";
import { withProductionNodeEnv } from "@farm.js/core/internal/production-node-env";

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
  let logError: ((message: string) => void) | undefined;

  try {
    await withProductionNodeEnv(async () => {
      const fastHit = checkFarmCliBuildCacheHit(root, {
        preset: options.preset,
        target: options.target,
      });
      if (fastHit) {
        console.log(
          `[info] ⚡ Reused the previous build: nothing it read has changed (preset: ${fastHit.preset}). ` +
            "Set FARM_BUILD_CACHE=0 to build anyway.",
        );
        console.log(`[success] ✅ Build completed successfully! (preset: ${fastHit.preset})`);
        console.log(`[info] 📁 Output directory: ${fastHit.deployOutputDir}`);
        return;
      }

      const {
        finalizeFarmCliBuildCache,
        formatMissingFarmConfigMessage,
        loadConfig,
        loadFarmProductionVite,
        logger,
        resolveConfig,
        resolveDeployConfig,
        validateFarmDesktopConfig,
      } = await import("@farm.js/core/internal/config-runtime");
      logError = logger.error;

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
        throw new Error(formatMissingFarmConfigMessage(root));
      }

      // A web build still catches a malformed static `desktop` block; a function-valued block
      // is only called by --desktop.
      if (typeof userConfig.desktop !== "function") validateFarmDesktopConfig(userConfig.desktop);

      const buildRuntime = buildRuntimeResult.value;
      // serverComponents: load the package installer, and the CommonJS copy of core it reads, only
      // when an RSC option is present and a package it needs is missing.
      if (
        process.env.FARM_SKIP_RSC_INSTALL !== "1" &&
        (userConfig.serverComponents !== undefined ||
          userConfig.experimental?.serverComponents !== undefined) &&
        buildRuntime.inspectFarmServerComponents(userConfig, root).missingPackages.length > 0
      ) {
        const { ensureFarmRscPackages } = await import("./rsc-packages");
        await ensureFarmRscPackages(userConfig, root);
      }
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
    // Core rethrows a build failure without logging it, so this is its only report.
    const name = error?.name && error.name !== "Error" ? `${error.name}: ` : "";
    const message = `Build failed: ${name}${error?.message ?? error}`;
    if (logError) {
      logError(message);
    } else {
      console.error(`❌ ${message}`);
    }
    // The stack opens with the message just printed; show only its frames.
    const stack = typeof error?.stack === "string" ? error.stack : "";
    const frames = stack.indexOf("\n    at ");
    if (frames !== -1) console.error(stack.slice(frames + 1));
    process.exit(1);
  }
}
