import { defineConfig } from "@farm.js/core";
import { appIntegrations } from "./src/lib/integrations.ts";

export default defineConfig({
  serverComponents: true,
  integrations: appIntegrations,
});
