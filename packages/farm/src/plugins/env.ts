import type { FarmPlugin, FarmPluginContext } from "../plugin";
import type { FarmRequest, FarmResponse } from "../types";

export function createEnvPlugin(
  env: Record<string, string>,
  {
    beforeRequest: overrideBeforeRequest,
    afterResponse: overrideAfterResponse,
  }: {
    /**
     * Registers the flat `beforeRequest` hook, which only `farm dev` calls; production never runs
     * it. Use `runtime.before` in a plugin of your own for work that must also run in production.
     */
    beforeRequest?: (
      req: FarmRequest,
      res: FarmResponse,
      context: FarmPluginContext,
    ) => void | Promise<void>;
    /**
     * Registers the flat `afterResponse` hook, which only `farm dev` calls; production never runs
     * it. Use `runtime.after` in a plugin of your own for work that must also run in production.
     */
    afterResponse?: (
      req: FarmRequest,
      res: FarmResponse,
      context: FarmPluginContext,
    ) => void | Promise<void>;
  } = {},
): FarmPlugin {
  return {
    name: "farm:env",

    configResolved(config, context) {
      for (const [key, value] of Object.entries(env)) {
        process.env[key] = value;
      }
    },

    async beforeRequest(req, res, context) {
      if (overrideBeforeRequest) {
        await overrideBeforeRequest(req, res, context);
      }
    },

    async afterResponse(req, res, context) {
      if (overrideAfterResponse) {
        await overrideAfterResponse(req, res, context);
      }
    },
  };
}
