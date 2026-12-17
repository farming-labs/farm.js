import { defineConfig } from "@farm.js/core";
import { appIntegrations } from "./src/lib/integrations.ts";

export default defineConfig({
  serverComponents: true,
  integrations: appIntegrations,
  storage: {
    mounts: {
      webhooks: { driver: "local", base: ".data/webhooks" },
    },
  },
  cron: {
    webhookRetries: {
      schedule: "* * * * *",
      path: "/api/webhooks/retry",
    },
  },
});
