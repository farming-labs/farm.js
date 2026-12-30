import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import viteRsc from "@vitejs/plugin-rsc";
import { createServer, type TransformResult } from "vite";
import { describe, expect, it } from "vitest";
import { dropReactSourceMap } from "./dev-source-maps.js";
import farmRsc from "./index.js";
import { linkRscFixtureDependencies } from "./test-fixture-dependencies.js";

const sourcesOf = (result: TransformResult | null | undefined) =>
  result?.map && "sources" in result.map ? result.map.sources : [];

describe("source maps of server modules in development", () => {
  it("are replaced by a file name for React's own files only", () => {
    const compiled = (file: string, sources: string[]) => {
      const result = { code: "code", map: { sources, version: 3 } } as unknown as TransformResult;
      dropReactSourceMap(result, file);
      return result;
    };
    const file = "/app/node_modules/.vite/deps_rsc/bundle.js";
    const pnpm = "../../.pnpm/react-dom@19.2.0_react@19.2.0/node_modules/react-dom";
    for (const sources of [
      ["../../react/cjs/react.development.js", "../../react/index.js"],
      [`${pnpm}/cjs/react-dom.development.js`],
      ["../../@vitejs/plugin-rsc/dist/vendor/react-server-dom/client.edge.js"],
    ]) {
      expect(compiled(file, sources)).toEqual({ code: `code\n//# sourceURL=${file}`, map: null });
    }
    for (const sources of [
      ["../../zustand/react/shallow.js"],
      ["../../react-icons/index.js"],
      ["../../react/index.js", "../../scheduler/index.js"],
      ["../../../src/react/index.ts"],
      [],
    ]) {
      expect(compiled(file, sources)).toEqual({ code: "code", map: { sources, version: 3 } });
    }
    // Whitespace would end the name.
    expect(compiled("/my app/node_modules/.vite/deps/a.js", ["../../react/index.js"]).code).toBe(
      "code\n//# sourceURL=/my%20app/node_modules/.vite/deps/a.js",
    );
    // Stack traces leave out React's frames by the `node_modules` in their file name.
    const sources = ["../../node_modules/react/index.js"];
    expect(sourcesOf(compiled("/app/.cache/deps_rsc/bundle.js", sources))).toEqual(sources);
  });

  it("are kept for the app's files and left out for the generated entries", async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "farm-rsc-dev-source-maps-")));
    linkRscFixtureDependencies(root);
    const core = path.dirname(createRequire(import.meta.url).resolve("@farm.js/core"));
    mkdirSync(path.join(root, "node_modules/@farm.js"), { recursive: true });
    symlinkSync(
      realpathSync(path.join(core, "..")),
      path.join(root, "node_modules/@farm.js/core"),
      process.platform === "win32" ? "junction" : "dir",
    );
    mkdirSync(path.join(root, "src/app"), { recursive: true });
    writeFileSync(path.join(root, "package.json"), '{"private":true,"type":"module"}');
    writeFileSync(
      path.join(root, "src/app/layout.tsx"),
      "export default ({ children }) => <html><body>{children}</body></html>;",
    );
    writeFileSync(
      path.join(root, "src/app/page.tsx"),
      "export default function Page() { return <main>mapped</main>; }",
    );
    const server = await createServer({
      root,
      configFile: false,
      logLevel: "silent",
      experimental: { serverComponents: true },
      server: { host: "127.0.0.1", port: 0, strictPort: false },
      plugins: [
        ...farmRsc().filter(({ name }) => name !== "@farm.js/plugin/rsc:nitro-build"),
        ...viteRsc({
          serverHandler: false,
          entries: {
            rsc: "./.farm/rsc-entries/entry.rsc.tsx",
            ssr: "./.farm/rsc-entries/entry.ssr.tsx",
            client: "./.farm/rsc-entries/entry.browser.tsx",
          },
        }),
      ],
    } as never);
    try {
      await server.listen();
      const address = server.httpServer?.address();
      if (!address || typeof address !== "object") throw new Error("Dev server did not listen");
      const page = await (await fetch(`http://127.0.0.1:${address.port}/`)).text();
      expect(page).toContain("<main>mapped</main>");

      for (const name of ["rsc", "ssr"]) {
        const modules = [...server.environments[name]!.moduleGraph.idToModuleMap.values()];
        const compiled = modules.filter(({ transformResult }) => transformResult);
        const entry = compiled.find(({ id }) => id === `\0virtual:@farm.js/rsc/entry-${name}`);
        expect(entry?.transformResult?.map, name).toEqual({ mappings: "" });
        expect(entry?.transformResult?.code).toContain(`//# sourceURL=${entry?.id?.slice(1)}`);
      }
      const app = await server.environments.rsc!.moduleGraph.getModuleByUrl("/src/app/page.tsx");
      expect(sourcesOf(app?.transformResult)).toEqual(["page.tsx"]);
    } finally {
      await server.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
