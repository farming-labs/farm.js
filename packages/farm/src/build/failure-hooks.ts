import { logger } from "../utils";

/**
 * Run plugin hooks while a build is failing. The build's own error is the one the CLI reports,
 * so a hook that throws here (an upload in `build.after` that expects output, say) is logged
 * instead of replacing it.
 */
export async function runFarmBuildFailureHook(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (hookError) {
    logger.error(
      `A plugin hook failed while handling the build failure: ${
        hookError instanceof Error ? (hookError.stack ?? hookError.message) : String(hookError)
      }`,
    );
  }
}
