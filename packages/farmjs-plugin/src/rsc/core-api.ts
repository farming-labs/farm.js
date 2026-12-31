import { createRequire } from "node:module";
import * as productionRuntime from "@farm.js/core/internal/production-runtime";

type CoreAPI = Pick<
  typeof import("@farm.js/core/api") & typeof import("@farm.js/core/api/runtime"),
  | "FARM_INTERNAL_SERVER_ERROR_BODY"
  | "isFarmAPIPathname"
  | "resolveFarmAPIConfig"
  | "resolveFarmAPIServerBasePath"
>;

function requireCoreAPI(): CoreAPI {
  const require_ = createRequire(import.meta.url);
  return { ...require_("@farm.js/core/api"), ...require_("@farm.js/core/api/runtime") };
}

/**
 * Core's API path helpers. Older versions of @farm.js/core export them only beside the endpoint
 * builders, which load better-call and zod.
 */
export const coreAPI: CoreAPI =
  "isFarmAPIPathname" in productionRuntime ? productionRuntime : requireCoreAPI();
