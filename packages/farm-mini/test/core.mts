import type { Metadata as CoreMetadata } from "@farm.js/core";
import type { Metadata, SiteMetadata } from "@farm.js/mini";

export const fromCore = (metadata: CoreMetadata): Metadata => metadata;
export const fromCoreLayout = (metadata: CoreMetadata): SiteMetadata => metadata;
export const toCore = (metadata: Metadata): CoreMetadata => metadata;
