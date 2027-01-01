import { appFactory } from "./app.js";
import { loadWriter } from "./native.js";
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

export const createApp = appFactory((shell) => loadWriter("blood", shell));
