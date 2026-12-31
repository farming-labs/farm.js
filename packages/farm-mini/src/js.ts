import { appFactory, escapeText } from "./app.js";
export { defineConfig, escapeHtml, MiniError } from "./app.js";
export type {
  FarmApp,
  FarmConfig,
  FarmRenderer,
  Metadata,
  MiniRenderer,
  RouteModule,
} from "./app.js";

export const createApp = appFactory<string>(
  () => (lang, title, description, head, body, trusted) => {
    const meta =
      description === null ? "" : `<meta name="description" content="${escapeText(description)}">`;
    return `<!doctype html><html lang="${escapeText(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeText(title)}</title>${meta}${head}</head><body>${trusted ? body : escapeText(body)}</body></html>`;
  },
);
