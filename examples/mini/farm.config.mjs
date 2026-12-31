import { defineConfig } from "@farm.js/mini/config";
import { escapeHtml } from "@farm.js/mini";

export default defineConfig({
  renderer: {
    renderToString({ title, steps }) {
      const items = steps.map((step) => `<li><code>${escapeHtml(step)}</code></li>`).join("");
      return `<main><article><h1>${escapeHtml(title)}</h1><ol>${items}</ol></article></main>`;
    },
  },
});
