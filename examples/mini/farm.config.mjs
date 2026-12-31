import { defineConfig } from "@farm.js/mini/config";
import { escapeHtml } from "@farm.js/mini/js";

export default defineConfig({
  shell: `<!doctype html>
<html lang="{{farm:lang}}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>{{farm:title}}</title>
    <meta property="og:title" content="{{farm:title}}">
    <meta name="description" content="{{farm:description}}">
    {{farm:headHtml}}
  </head>
  <body>{{farm:bodyHtml}}</body>
</html>`,
  renderer: {
    renderToString({ title, steps }) {
      const items = steps.map((step) => `<li><code>${escapeHtml(step)}</code></li>`).join("");
      return `<main><article><h1>${escapeHtml(title)}</h1><ol>${items}</ol></article></main>`;
    },
  },
});
