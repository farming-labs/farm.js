import { appFactory } from "./app.js";
import { loadJsWriter } from "./js-writer.js";
export { defineConfig, escapeHtml, MiniError } from "./app.js";
export type {
  FarmApp,
  FarmConfig,
  FarmRenderer,
  Metadata,
  MiniRenderer,
  RouteModule,
  SiteMetadata,
} from "./app.js";

export const createApp = appFactory(loadJsWriter);
