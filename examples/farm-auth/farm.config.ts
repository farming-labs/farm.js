import { defineConfig } from "@farm.js/core";

export default defineConfig({
  auth: true,
  serverComponents: true,
  deploy: {
    target: "vercel",
  },
});
