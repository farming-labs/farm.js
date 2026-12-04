import { defineConfig } from "@farm.js/core";
import { appIntegrations } from "./src/lib/integrations.ts";

export default defineConfig({
  serverComponents: true,
  vite: {
    server: {
      port: 3002,
    },
  },
  integrations: appIntegrations,
});
