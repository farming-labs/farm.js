import { readFileSync } from "node:fs";
import type { SiteOptions } from "@farm.js/mini/node";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

export const site = {
  pages: new URL("./app/", import.meta.url),
  renderer: { createElement, renderToString },
  shell: readFileSync(new URL("./shell.html", import.meta.url), "utf8"),
  metadata: {
    url: "https://example.org",
    title: { default: "Farm.js Mini", template: "%s | Farm.js Mini" },
    description: "Explore file-based routing with React and Farm.js Mini.",
    twitter: { card: "summary" },
  },
} satisfies SiteOptions;
