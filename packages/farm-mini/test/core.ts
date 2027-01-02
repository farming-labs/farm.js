import type { Metadata as CoreMetadata } from "@farm.js/core";
import { createFarmRouter } from "@farm.js/core/router";
import type { Metadata, SiteMetadata } from "@farm.js/mini";

export const fromCore = (metadata: CoreMetadata): Metadata => metadata;
export const fromCoreLayout = (metadata: CoreMetadata): SiteMetadata => metadata;
export const toCore = (metadata: Metadata): CoreMetadata => metadata;
export const router: typeof import("../src/router.js").createFarmRouter = createFarmRouter;
