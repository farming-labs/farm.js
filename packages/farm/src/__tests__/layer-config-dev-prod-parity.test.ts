// @vitest-environment node

import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { build } from "../build";
import { loadConfig, resolveConfig } from "../config";
import { createServer } from "../server/create-server";
import { getAvailablePort } from "./dev-server-port";
import { createProductionFixture } from "./production-prebuilt-ssr-fixture";
import { startProductionServer } from "./production-server";

const directory = (root: string, name: string) => JSON.stringify(path.join(root, "data", name));

const files = (root: string, appOptions: string) => {
  // Development runs in this process, so each app counts its own.
  const state = `(globalThis[${JSON.stringify(root)}] ??= { events: 0, keys: [] })`;
  return {
    "layers/base/farm.config.ts": `
import { createElement } from "react";
const entries = new Map();
export default {
  cache: {
    adapter: {
      name: "layer-adapter",
      async get(key) { return entries.get(key) ?? null; },
      async set(key, entry) { ${state}.keys.push(key); entries.set(key, entry); },
      async delete(key) { entries.delete(key); },
    },
  },
  mdx: { components: { strong: (props) => createElement("strong", { ...props, title: "layer" }) } },
  storage: { mounts: { layer: { driver: "fs-lite", base: ${directory(root, "layer")} } } },
};`,
    "layers/observed/farm.config.ts": `
export default { observability: { onEvent: () => { ${state}.events++; } } };`,
    "farm.config.ts": `
export default {
  images: { provider: "none" },
  telemetry: false,
  ${appOptions}
};`,
    "src/app/layout.tsx": `export default function Layout({ children }) {
  return <html lang="en"><body>{children}</body></html>;
}`,
    "src/app/notes/page.mdx": "**Hello**\n",
    "src/app/api/state/route.ts": `
import { getFarmDataCache, unstable_cache } from "@farm.js/core/cache";
import { getStorage } from "@farm.js/core/storage";
const load = unstable_cache(async () => "value", ["value"]);
export async function GET() {
  await load();
  for (const name of ["layer", "app"]) await getStorage(name).setItem("key", name);
  return Response.json({ ...${state}, adapter: getFarmDataCache().adapterName });
}`,
  };
};

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function serve(mode: "development" | "production", appOptions: (root: string) => string) {
  const root = await createProductionFixture("layer-config");
  closers.push(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  for (const [file, source] of Object.entries(files(root, appOptions(root)))) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), source);
  }
  const options = { ...(await loadConfig(root, undefined, mode)), root };
  if (mode === "development") {
    const server = await createServer(options);
    closers.push(() => server.close());
    const port = await getAvailablePort();
    await server.listen(port);
    return { root, origin: `http://localhost:${port}` };
  }
  await build(await resolveConfig(options, "production"), { root, preset: "node-server" });
  const server = await startProductionServer(path.join(root, ".farm", ".output", "server"));
  closers.push(() => server.stop());
  return { root, origin: server.origin };
}

describe.each(["development", "production"] as const)("the config of a layer in %s", (mode) => {
  it("keeps what the app does not replace", async () => {
    // Another value of each option that the layer sets.
    const { root, origin } = await serve(
      mode,
      (root) => `extends: ["./layers/base", "./layers/observed"],
  cache: { namespace: "app" },
  mdx: { className: "app-markdown" },
  observability: { logs: false },
  storage: { mounts: { app: { driver: "fs-lite", base: ${directory(root, "app")} } } },`,
    );

    const state = await (await fetch(`${origin}/api/state`)).json();
    expect(state.adapter).toBe("layer-adapter");
    expect(state.keys).toEqual([expect.stringContaining("app")]);
    expect(state.events).toBeGreaterThan(0);
    expect((await fs.readdir(path.join(root, "data"))).sort()).toEqual(["app", "layer"]);

    const notes = await (await fetch(`${origin}/notes`)).text();
    expect(notes).toContain('<strong title="layer">Hello</strong>');
    expect(notes).toContain("app-markdown");
  });

  it("loses what the app turns off", async () => {
    const { origin } = await serve(
      mode,
      () => `extends: ["./layers/observed"], observability: false,`,
    );

    expect(await (await fetch(`${origin}/api/state`)).json()).toMatchObject({ events: 0 });
  });
});
