import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import viteRsc from "@vitejs/plugin-rsc";
import { init, parse } from "es-module-lexer";
import { createServer } from "vite";
import { describe, expect, it } from "vitest";
import farmRsc from "./index.js";
import { FARM_CORE_NATIVE_IMPORTS } from "./native-core.js";
import { linkRscFixtureDependencies } from "./test-fixture-dependencies.js";

const coreRoot = realpathSync(
  path.join(path.dirname(createRequire(import.meta.url).resolve("@farm.js/core")), ".."),
);

function createFixture(files: Record<string, string>, { installCore = true } = {}): string {
  const root = mkdtempSync(path.join(tmpdir(), "farm-rsc-native-core-"));
  linkRscFixtureDependencies(root);
  if (installCore) {
    mkdirSync(path.join(root, "node_modules/@farm.js"), { recursive: true });
    symlinkSync(
      coreRoot,
      path.join(root, "node_modules/@farm.js/core"),
      process.platform === "win32" ? "junction" : "dir",
    );
  }
  for (const [file, source] of Object.entries({
    "package.json": '{"private":true,"type":"module"}',
    ...files,
  })) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), source);
  }
  return root;
}

describe("@farm.js/core in rsc development", () => {
  it("leaves to Node only entries that import no React", async () => {
    await init;
    const { exports } = JSON.parse(readFileSync(path.join(coreRoot, "package.json"), "utf8"));
    const importsOf = (file: string) =>
      parse(readFileSync(file, "utf8"))[0].filter(({ n, d }) => n !== undefined && d === -1);
    for (const specifier of FARM_CORE_NATIVE_IMPORTS) {
      const files = [path.join(coreRoot, exports[specifier.replace("@farm.js/core", ".")].import)];
      const packages = new Set<string>();
      for (const file of files) {
        for (const { n: imported } of importsOf(file)) {
          if (!imported!.startsWith(".")) packages.add(imported!);
          const target = path.resolve(path.dirname(file), imported!);
          if (imported!.startsWith(".") && !files.includes(target)) files.push(target);
        }
      }
      const react = [...packages].filter((name) => /(?:^|\/)react(?:$|[/-])/.test(name));
      expect(react, specifier).toEqual([]);
    }
  }, 30_000);

  it("compiles none of its server code, and shares the request with the app", async () => {
    const root = createFixture({
      "src/app/layout.tsx":
        "export default function Layout({ children }) { return <html><body>{children}</body></html>; }",
      "src/app/page.tsx": `import { after, getCurrentRequest } from "@farm.js/core";
import { headers } from "@farm.js/core/headers";
export default async function Page() {
  after(() => { globalThis.__FARM_NATIVE_CORE_TEST__ = "ran"; });
  const visitor = (await headers()).get("x-visitor");
  return <main>{getCurrentRequest()?.headers.get("x-visitor")} is {visitor}</main>;
}`,
    });
    const state = globalThis as { __FARM_NATIVE_CORE_TEST__?: string };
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
      const response = await fetch(`http://127.0.0.1:${address.port}/`, {
        headers: { "x-visitor": "ada" },
      });
      expect((await response.text()).replace(/<!-- -->/g, "")).toContain("<main>ada is ada</main>");
      await expect.poll(() => state.__FARM_NATIVE_CORE_TEST__).toBe("ran");

      const compiled = ["rsc", "ssr"].flatMap((name) =>
        [...server.environments[name]!.moduleGraph.idToModuleMap.values()].flatMap(({ file }) =>
          file && realpath(file).startsWith(coreRoot + path.sep) ? [path.basename(file)] : [],
        ),
      );
      expect(compiled).toEqual([]);
    } finally {
      delete state.__FARM_NATIVE_CORE_TEST__;
      await server.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("keeps compiling it when the app does not find the plugin's copy", async () => {
    const external = async (installCore: boolean) => {
      const root = createFixture({}, { installCore });
      try {
        const plugin = farmRsc().find(({ name }) => name === "@farm.js/plugin/rsc:config") as any;
        const { ssr, environments, resolve } = await plugin.config(
          { root, experimental: { serverComponents: true } },
          { command: "serve", mode: "development" },
        );
        const has = (list: string[]) => list.includes("@farm.js/core/headers");
        const isAliased = resolve.alias.some(
          ({ find }: { find: string | RegExp }) =>
            find instanceof RegExp && find.test("@farm.js/core/headers"),
        );
        return [has(ssr.external), has(environments.rsc.resolve.external), isAliased];
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    };
    expect(await external(true)).toEqual([true, true, false]);
    expect(await external(false)).toEqual([false, false, true]);
  });
});

function realpath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}
