import config from "./farm.config.mjs";
import * as start from "./src/app/docs/start/page.mjs";
import * as notFound from "./src/app/not-found.mjs";

// The same pages for a Node.js server and for a static host.
export const site = {
  ...config,
  metadata: {
    metadataBase: new URL("https://example.org"),
    title: { default: "Example docs", template: "%s | Example docs" },
    description: "Build and run a Farm.js app.",
    twitter: { card: "summary" },
  },
  pages: { "/docs/start": start },
  notFound,
};
