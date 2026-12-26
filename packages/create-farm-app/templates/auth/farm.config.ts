import { defineConfig } from "@farm.js/core";
import { devtools } from "@farm.js/devtools";

export default defineConfig({
  plugins: [devtools()],
  auth: true,
  theme: {
    default: "dark",
  },
  // Docs are powered by the @farming-labs/farmjs framework. Farm.js auto-detects
  // the installed adapter and reads docs.config.ts (docs.json is kept as a
  // language-agnostic fallback/manifest); content lives in src/app/docs.
  docs: {
    enabled: true,
    // Docs change only with a deploy, so the build renders each page once.
    prerender: true,
  },
  // The docs framework's /sitemap.xml lists only the docs. This one lists every public page.
  agent: {
    sitemap: true,
  },
});
