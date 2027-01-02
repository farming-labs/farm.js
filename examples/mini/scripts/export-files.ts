import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { renderFiles } from "@farm.js/mini/node";
import { createElement, type ComponentType } from "react";
import { site } from "../src/site.ts";

// Tell the example pages to omit links that need a running server.
const files = await renderFiles({
  ...site,
  renderer: {
    ...site.renderer,
    createElement(Page: ComponentType<{ exporting: boolean }>, props: object) {
      return createElement(Page, { ...props, exporting: true });
    },
  },
});

const output = join(import.meta.dirname, "..", ".farm", "site");
await rm(output, { recursive: true, force: true });
for (const [name, body] of files) {
  const file = join(output, name);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, body);
}
console.log(output);
