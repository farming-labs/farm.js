import { defineConfig } from "@farm.js/core";
import { devtools } from "@farm.js/devtools";
import { betterAuth } from "@farm.js/better-auth";
import { auth } from "./src/lib/auth.ts";

export default defineConfig({
  plugins: [devtools()],
  srcDir: "src",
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
  migrations: {
    commands: [
      {
        name: "Better Auth schema",
        command: "pnpm auth:migrate",
      },
    ],
  },
  vite: {
    server: {
      port: 3000,
      strictPort: true,
    },
  },
  integrations: {
    auth: betterAuth({
      instance: auth,
      log(event) {
        if (process.env.NODE_ENV !== "production") {
          console.log("[better-auth]", event.phase, event.route?.path ?? "request");
        }
      },
    }),
  },
});
