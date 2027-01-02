import { defineConfig } from "@farm.js/mini";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

export const config = defineConfig({
  metadata: { url: "https://example.org" },
  renderer: { createElement, renderToString },
});

export const site = {
  ...config,
  metadata: {
    ...config.metadata,
    title: { default: "Example docs", template: "%s | Example docs" },
    description: "Build and run a Farm.js app.",
    twitter: { card: "summary" },
  },
  pages: new URL("./app/", import.meta.url),
} as const;
