// @vitest-environment node

import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { build, type PluginOption, type Rolldown } from "vite";
import { createFarmRendererPlugin as createSveltePlugin } from "../../../farm-svelte/src/vite";
import { createFarmRendererPlugin as createVuePlugin } from "../../../farm-vue/src/vite";
import { farmComponentStylesPlugin } from "../nitro/component-styles";
import { collectFarmServerStylesheets } from "../utils/client-component";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function app(files: Record<string, string>): string {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(tmpdir(), "farm-component-styles-")),
  );
  roots.push(root);
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  return root;
}

function pageStylesheets(root: string, page: string): string[] {
  return collectFarmServerStylesheets([path.join(root, page)], root);
}

const relative = (root: string, files: string[]) =>
  files.map((file) => path.relative(root, file).split(path.sep).join("/"));

async function bundle(root: string, input: string, plugins: PluginOption[], ssr = false) {
  const { output } = (await build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins,
    build: {
      write: false,
      minify: false,
      cssMinify: false,
      ssr,
      rolldownOptions: { input: path.join(root, input), external: [/^(?:vue|svelte)(?:\/|$)/] },
    },
  })) as Rolldown.RolldownOutput;
  let css = "";
  let code = "";
  for (const file of output) {
    if (file.type === "chunk") code += file.code;
    else if (file.fileName.endsWith(".css")) css += String(file.source);
  }
  return { css, code };
}

const SERVER_ONLY = {
  "src/theme.css": ".theme { color: red; }",
  "src/secret.ts":
    'import { readFileSync } from "node:fs";\nexport const secret: string = `server only ${readFileSync("/x")}`;\n',
};

const renderers = [
  {
    name: "vue",
    plugin: createVuePlugin,
    scope: /data-v-[0-9a-f]{8}/,
    files: {
      ...SERVER_ONLY,
      "src/lib/index.ts": 'export { default as Card } from "./Card.vue";\n',
      "src/lib/Card.vue": `<script setup lang="ts" generic="T extends Array<string>">
import { secret } from "../secret";
const text: string = secret;
</script>
<template><p class="card">{{ text }}</p></template>
<style scoped>.card { color: green; }</style>
<style>.card-global { color: green; }</style>`,
      "src/app/page.vue": `<script setup lang="ts">
import "../theme.css";
import { Card } from "../lib";
</script>
<template><Card /></template>
<style module>.box { color: blue; }</style>`,
    },
    live: '<script>export const hydrate = true;</script>\n<script setup>import Card from "../lib/Card.vue";</script>\n<template><Card /></template>',
  },
  {
    name: "svelte",
    plugin: createSveltePlugin,
    scope: /svelte-[0-9a-z]+/,
    files: {
      ...SERVER_ONLY,
      "src/lib/index.ts": 'export { default as Card } from "./Card.svelte";\n',
      "src/lib/Card.svelte": `<script lang="ts">
import { secret } from "../secret";
const text: string = secret;
</script>
<p class="card">{text}</p>
<style>.card { color: green; } :global(.card-global) { color: green; }</style>`,
      "src/app/page.svelte": `<script lang="ts">
import "../theme.css";
import { Card } from "../lib";
</script>
<div class="box"><Card /></div>
<style>.box { color: blue; }</style>`,
    },
    live: '<script module>export const hydrate = true;</script>\n<script>import Card from "../lib/Card.svelte";</script>\n<Card />',
  },
] as const;

describe.each(renderers)("the styles of server-only $name components", (renderer) => {
  const { name, files, plugin, scope } = renderer;
  const page = `src/app/page.${name}`;

  it("are collected after what each component imports", () => {
    const root = app(files);
    expect(relative(root, pageStylesheets(root, page))).toEqual([
      "src/theme.css",
      `src/lib/Card.${name}?farm-styles`,
      `src/app/page.${name}?farm-styles`,
    ]);
  });

  it("include those of the package components a script imports by name", () => {
    const root = app({
      ...files,
      "node_modules/ui/package.json":
        '{"name":"ui","type":"module","sideEffects":["*.css"],"exports":"./index.js"}',
      "node_modules/ui/index.js":
        'export { Tag } from "./tag.js";\nexport { Menu } from "./menu.js";\n',
      "node_modules/ui/tag.js": 'import "./tag.css";\nexport const Tag = 1;\n',
      "node_modules/ui/tag.css": "",
      "node_modules/ui/menu.js": 'import "./menu.css";\nexport const Menu = 1;\n',
      "node_modules/ui/menu.css": "",
      [`src/lib/Card.${name}`]: '<script>\nimport { Tag } from "ui";\n</script>\n<p>card</p>',
    });
    expect(relative(root, pageStylesheets(root, page))).toEqual([
      "src/theme.css",
      "node_modules/ui/tag.css",
      `src/app/page.${name}?farm-styles`,
    ]);
  });

  /** A client entry that imports the page's styles, as Farm.js generates it. */
  async function buildClient(root: string, more = "") {
    const stylesheets = pageStylesheets(root, page);
    const imports = stylesheets.map(
      (file) => `import ${JSON.stringify(file.replace(/\\/g, "/"))};`,
    );
    fs.writeFileSync(path.join(root, "src/entry.ts"), `${imports.join("\n")}\n${more}`);
    return bundle(root, "src/entry.ts", [plugin(), farmComponentStylesPlugin(stylesheets)]);
  }

  it("are in the client build without the components' code", async () => {
    const root = app(files);
    const { css, code } = await buildClient(root);
    const order = ["theme", "card", "card-global", "box"].map((rule) =>
      css.search(new RegExp(`\\._?${rule}(?![\\w-]*-global)`)),
    );
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(code).not.toContain("server only");
    expect(code).not.toContain("node:fs");
    expect(code).not.toMatch(/from "(?:vue|svelte)/);

    // The server's markup has the scope that the rules ask for.
    const server = await bundle(root, page, [plugin()], true);
    expect(css).toContain(scope.exec(server.code)![0]);
  });

  it("come once when a page that hydrates renders the component too", async () => {
    const root = app({
      ...files,
      "src/secret.ts": 'export const secret = "shared";\n',
      [`src/app/live.${name}`]: renderer.live,
    });
    const { css, code } = await buildClient(root, `import("./app/live.${name}");\n`);
    expect(css.match(/\.card(?!-)/g)).toHaveLength(1);
    expect(css.match(/\.card-global/g)).toHaveLength(1);
    expect(code).toContain("shared");
  });

  it("leave out a component without a style block", () => {
    const root = app({
      ...files,
      [`src/lib/Card.${name}`]: name === "vue" ? "<template><p>card</p></template>" : "<p>card</p>",
    });
    expect(relative(root, pageStylesheets(root, page))).toEqual([
      "src/theme.css",
      `src/app/page.${name}?farm-styles`,
    ]);
  });
});
