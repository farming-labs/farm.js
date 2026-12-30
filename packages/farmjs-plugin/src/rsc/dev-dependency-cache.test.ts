import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer, type InlineConfig, type RunnableDevEnvironment } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reuseCompiledDependencies } from "./dev-dependency-cache.js";

describe("a server environment's pre-bundled packages", () => {
  let root: string;
  const cacheFile = () => path.join(root, "node_modules/.vite/farm-compiled-deps-ssr.json");
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "farm-rsc-dependency-cache-")));
    write("package.json", '{"type":"module"}');
    write("node_modules/.package-lock.json", "{}");
    write("node_modules/runtime/package.json", '{"name":"runtime","main":"index.cjs"}');
    write("node_modules/runtime/index.cjs", 'exports.render = () => "rendered by " + __NAME__;');
    write("entry.js", 'import { render } from "runtime"; export const page = render();');
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  /** Runs the entry in a new dev server. Returns its page and the modules Vite compiled for it. */
  async function start(config: InlineConfig = {}) {
    const compiled: string[] = [];
    const server = await createServer({
      root,
      configFile: false,
      logLevel: "silent",
      server: { middlewareMode: true, ws: false, watch: null },
      define: { __NAME__: '"one"' },
      ssr: {
        noExternal: true,
        optimizeDeps: { include: ["runtime"], noDiscovery: true },
      },
      plugins: [
        {
          name: "test:compiled",
          transform(_code, id) {
            compiled.push(path.basename(id.split("?")[0]!));
          },
        },
      ],
      ...config,
    });
    try {
      const environment = server.environments.ssr as RunnableDevEnvironment;
      reuseCompiledDependencies(environment);
      const { page } = await environment.runner.import<{ page: string }>("/entry.js");
      if (compiled.includes("runtime.js")) {
        const since = Date.now();
        await vi.waitFor(() => expect(fs.statSync(cacheFile()).mtimeMs).toBeGreaterThan(since), {
          timeout: 10_000,
        });
      }
      return { page, compiled };
    } finally {
      await server.close();
    }
  }

  it("are compiled by the first start and reused by the next", async () => {
    expect(await start()).toEqual({
      page: "rendered by one",
      compiled: ["entry.js", "runtime.js"],
    });
    expect(await start()).toEqual({ page: "rendered by one", compiled: ["entry.js"] });

    // The app's own modules are always compiled.
    write("entry.js", 'import { render } from "runtime"; export const page = render() + "!";');
    expect(await start()).toEqual({ page: "rendered by one!", compiled: ["entry.js"] });

    // Its stack traces still name the package's own files.
    const [kept] = Object.values<any>(JSON.parse(fs.readFileSync(cacheFile(), "utf8")).modules);
    expect(kept.result.map.sources).toEqual(["../../runtime/index.cjs"]);
  }, 60_000);

  it("are compiled again when they are bundled again or `define` changes", async () => {
    await start();
    expect(await start({ define: { __NAME__: '"two"' } })).toEqual({
      page: "rendered by two",
      compiled: ["entry.js", "runtime.js"],
    });

    // As an install that changes the lockfile does.
    write("node_modules/runtime/index.cjs", 'exports.render = () => "a new version";');
    write("node_modules/.package-lock.json", '{"changed":true}');
    expect(await start({ define: { __NAME__: '"two"' } })).toEqual({
      page: "a new version",
      compiled: ["entry.js", "runtime.js"],
    });
  }, 60_000);

  it("are compiled again after a start with `optimizeDeps.force`", async () => {
    await start();
    // Not a change Vite looks for, so only a forced start bundles it.
    write("node_modules/runtime/index.cjs", 'exports.render = () => "edited";');
    expect((await start()).page).toBe("rendered by one");
    const ssr = { noExternal: true as const };
    const optimizeDeps = { include: ["runtime"], noDiscovery: true, force: true };
    expect(await start({ ssr: { ...ssr, optimizeDeps } })).toEqual({
      page: "edited",
      compiled: ["entry.js", "runtime.js"],
    });
    expect(await start()).toEqual({ page: "edited", compiled: ["entry.js"] });
  }, 60_000);

  it("are compiled as before when what was kept cannot be read", async () => {
    await start();
    fs.writeFileSync(cacheFile(), '{"key":');
    expect(await start()).toEqual({
      page: "rendered by one",
      compiled: ["entry.js", "runtime.js"],
    });
  }, 60_000);
});
